import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// The read-only views of octopus_git, shared by mcp.mjs and bridge.ts. Status and diffs stay
// inside the project folder (-- .) and never read a submodule's files, which Git would do
// with that submodule's own configuration.
export const views = {
  status: ['status', '--short', '--branch', '--untracked-files=normal', '--ignore-submodules=dirty', '--', '.'],
  staged: ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color', '--', '.'],
  diff: ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=dirty', '--', '.'],
  log: ['log', '-8', '--no-show-signature', '--oneline', '--no-color'],
};

// A repository's own configuration can name programs for Git to run. A read-only
// agent may call octopus_git without approval, so none of them may run here.
// diff.submodule=short: a full submodule diff runs Git in the submodule, with its programs.
// protocol.allow=never: no transport starts, even on a Git too old for GIT_NO_LAZY_FETCH.
const guard = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'safe.bareRepository=explicit',
  '-c', 'diff.submodule=short', '-c', 'protocol.allow=never'];
const filters = '^filter\\..+\\.(clean|smudge|process|required)$';

// Only absolute PATH entries: a relative one is resolved in the project, which may hold its own git.
export function findGit(env = process.env, platform = process.platform) {
  const key = Object.keys(env).find(name => name.toUpperCase() === 'PATH');
  const name = platform === 'win32' ? 'git.exe' : 'git';
  for (const dir of String(env[key] ?? '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, name);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) return file;
    } catch { /* Try the next folder. */ }
  }
  throw new Error('Git was not found in any absolute PATH folder.');
}

// No GIT_* variable may choose the repository, its configuration or its programs.
export function gitEnv(env = process.env) {
  const result = Object.fromEntries(Object.entries(env).filter(([key]) => !/^GIT_/i.test(key)));
  return { ...result, GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' };
}

function call(file, args, options) {
  return new Promise((resolve, reject) => {
    execFile(file, args, options, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      error.stderr = stderr;
      reject(error);
    });
  });
}

const failure = error => new Error(error.killed ? 'Git did not answer within 10 seconds.' : String(error.stderr || '').trim() || error.message);
const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};
const real = target => {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return null;
  }
};
const isFile = target => {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
};

// A .git file names the Git data to use. Git data that is this folder's own points back here:
// a linked worktree's records this .git file, and a submodule's has this folder as core.worktree.
async function pointsBack(data, top, worktree) {
  let recorded = null;
  try {
    recorded = fs.readFileSync(path.join(data, 'gitdir'), 'utf8').trim();
  } catch { /* Not a linked worktree. */ }
  if (recorded && real(path.resolve(data, recorded)) === real(path.join(top, '.git'))) return true;
  const value = (await worktree()).trim();
  return value !== '' && real(path.resolve(data, value)) === real(top);
}

export async function runGit(args, cwd) {
  const git = findGit();
  const folder = fs.realpathSync.native(cwd);
  const options = { cwd, env: gitEnv(), encoding: 'utf8', maxBuffer: 4194304, timeout: 10000, windowsHide: true };
  const run = extra => call(git, [...guard, ...extra], options).catch(error => { throw failure(error); });
  // Exit code 1 means Git found no such key.
  const lookup = extra => call(git, [...guard, ...extra], options).catch(error => {
    if (error.code === 1) return '';
    throw failure(error);
  });
  // Checks that hold on any Git version: Git before 2.38 ignores safe.bareRepository.
  const [bare, inTree, gitDir, cdup = ''] = (await run(['rev-parse', '--is-bare-repository', '--is-inside-work-tree', '--git-dir', '--show-cdup'])).split('\n');
  if (bare !== 'false') throw new Error('This folder is in a bare Git repository, which has no work tree. Octopus reads Git only in a work tree.');
  // core.worktree can point anywhere. Read only a work tree that holds this folder.
  // Outside its work tree, Git prints the work tree itself for --show-cdup.
  const top = inTree === 'true' ? path.resolve(folder, cdup) : cdup;
  if (inTree !== 'true' || !inside(fs.realpathSync.native(top), folder)) {
    throw new Error(`Git reports a work tree that does not contain this folder (${top || 'none'}). Octopus reads Git only inside it.`);
  }
  const data = path.resolve(folder, gitDir);
  if (isFile(path.join(top, '.git')) && !await pointsBack(data, top, () => lookup(['config', '--local', '--get', 'core.worktree']))) {
    throw new Error(`This folder’s .git file points to the Git data of another repository (${data}). Octopus reads Git only for this folder.`);
  }
  // Filters the repository configures are switched off. The person's own, from the system and
  // global files, keep working: each filter key gets the person's value, or none.
  const filtersIn = async scope => entries(await lookup(['config', '-z', ...scope, '--get-regexp', filters]));
  const all = await filtersIn([]);
  const person = new Map(all.length ? [...await filtersIn(['--system', '--includes']), ...await filtersIn(['--global', '--includes'])] : []);
  const keys = [...new Set(all.map(([key]) => key))];
  const driver = key => key.slice(0, key.lastIndexOf('.'));
  // A driver with a program switched off may not run at all (Git prefers even an empty process
  // to clean and smudge), so it is not required either: every view still reads.
  const off = new Set(keys.filter(key => !key.endsWith('.required') && !person.has(key)).map(driver));
  const switches = keys.flatMap(key => {
    // -c splits at the first '=', so such a name cannot be switched off.
    if (key.includes('=')) throw new Error(`Octopus cannot read Git here: the filter ${key} cannot be switched off.`);
    if (key.endsWith('.required') && off.has(driver(key))) return ['-c', `${key}=false`];
    if (person.has(key)) return ['-c', person.get(key) === null ? key : `${key}=${person.get(key)}`];
    return ['-c', `${key}=${key.endsWith('.required') ? 'false' : ''}`];
  });
  return run([...switches, ...args]);
}

// [key, value] for each entry of git config -z --get-regexp, in Git's order. A key written
// without a value is true, which -c expresses as the key alone.
function entries(text) {
  return text.split('\0').filter(Boolean).map(entry => {
    const end = entry.indexOf('\n');
    return end < 0 ? [entry, null] : [entry.slice(0, end), entry.slice(end + 1)];
  });
}

// Same cap as the OMP bridge, without splitting a surrogate pair.
export function clip(text) {
  if (text.length <= 30000) return text || '(empty)';
  return text.slice(0, /[\ud800-\udbff]/.test(text[29999]) ? 29999 : 30000) + '\n[truncated]';
}
