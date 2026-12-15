import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// The read-only views of octopus_git, shared by mcp.mjs and bridge.ts.
export const views = {
  status: ['status', '--short', '--branch', '--untracked-files=normal'],
  staged: ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color'],
  diff: ['diff', '--no-ext-diff', '--no-textconv', '--no-color'],
  log: ['log', '-8', '--no-show-signature', '--oneline', '--no-color'],
};

// A repository's own configuration can name programs for Git to run. A read-only
// agent may call octopus_git without approval, so none of them may run here.
const guard = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-c', 'safe.bareRepository=explicit'];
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

export async function runGit(args, cwd) {
  const git = findGit();
  const folder = fs.realpathSync.native(cwd);
  const options = { cwd, env: gitEnv(), encoding: 'utf8', maxBuffer: 4194304, timeout: 10000, windowsHide: true };
  const run = extra => call(git, [...guard, ...extra], options).catch(error => { throw failure(error); });
  // core.worktree can point anywhere. Read only a work tree that holds this folder.
  const top = (await run(['rev-parse', '--show-toplevel'])).trim();
  if (!top || !inside(fs.realpathSync.native(top), folder)) {
    throw new Error(`Git reports a work tree that does not contain this folder (${top || 'none'}). Octopus reads Git only inside it.`);
  }
  let names = '';
  try {
    names = await call(git, [...guard, 'config', '-z', '--name-only', '--get-regexp', filters], options);
  } catch (error) {
    // Exit code 1 means no filter is configured.
    if (error.code !== 1) throw failure(error);
  }
  const blank = names.split('\0').filter(Boolean).flatMap(key => {
    // -c splits at the first '=', so such a name cannot be switched off.
    if (key.includes('=')) throw new Error(`Octopus cannot read Git here: the filter ${key} cannot be switched off.`);
    return ['-c', `${key}=${key.endsWith('.required') ? 'false' : ''}`];
  });
  return run([...blank, ...args]);
}

// Same cap as the OMP bridge, without splitting a surrogate pair.
export function clip(text) {
  if (text.length <= 30000) return text || '(empty)';
  return text.slice(0, /[\ud800-\udbff]/.test(text[29999]) ? 29999 : 30000) + '\n[truncated]';
}
