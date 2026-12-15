import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { clip, findGit, gitEnv, runGit, views } from '../runtime/git.mjs';
import { createServer } from '../runtime/mcp.mjs';

const teamId = '123456789abcdef12345';
const members = new Map([['developer', 'Developer'], ['reviewer', 'Reviewer']]);
const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');

// A Herdr Core double: every member is a live, idle terminal of this team.
function fakeHc(sent = []) {
  return async (command, ...args) => {
    if (command === 'get') {
      const role = args[0].split('-')[0];
      return JSON.stringify({ name: args[0], address: `t${[...members.keys()].indexOf(role)}`, state: 'live',
        status: { state: 'idle' }, labels: { 'octopus.team': teamId, 'octopus.role': role } });
    }
    sent.push([command, ...args]);
    return command === 'read' ? 'Last lines of the terminal.' : '{"ok":true}';
  };
}
const server = (options = {}) => createServer({ cwd: '/work', git: true, team: { id: teamId, members }, hc: fakeHc(), runGit: () => '', ...options });
let next = 0;
const request = (s, method, params) => s.handle({ jsonrpc: '2.0', id: ++next, method, ...(params && { params }) });
const call = async (s, name, args) => (await request(s, 'tools/call', { name, arguments: args })).result;

test('the handshake names the server and echoes the client’s protocol version', async () => {
  const s = server();
  const params = { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'claude-code', version: '2.1.325' } };
  assert.deepEqual(await s.handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params }), { jsonrpc: '2.0', id: 0,
    result: { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'octopus', version: '1' } } });
  assert.equal((await request(s, 'initialize', {})).result.protocolVersion, '2025-06-18');
  assert.equal((await request(s, 'initialize')).result.protocolVersion, '2025-06-18');
  assert.equal(await s.handle({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.equal(await s.handle({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 3 } }), null);
  assert.deepEqual(await s.handle({ jsonrpc: '2.0', id: 'p', method: 'ping' }), { jsonrpc: '2.0', id: 'p', result: {} });
});

test('the handshake echoes only a protocol version the server knows', async () => {
  const version = async protocolVersion => (await request(server(), 'initialize', { protocolVersion })).result.protocolVersion;
  for (const known of ['2024-11-05', '2025-03-26', '2025-06-18']) assert.equal(await version(known), known);
  for (const other of ['2099-01-01', '2024-10-07', '', 20250618, null]) assert.equal(await version(other), '2025-06-18', String(other));
});

test('each tool is offered only when the launch allows it', async () => {
  const names = async options => (await request(server(options), 'tools/list')).result.tools.map(tool => tool.name);
  assert.deepEqual(await names({}), ['team', 'octopus_git']);
  assert.deepEqual(await names({ git: false }), ['team']);
  assert.deepEqual(await names({ team: null }), ['octopus_git']);
  assert.deepEqual(await names({ git: false, team: null }), []);
});

test('team keeps the description and arguments of the OMP extension', async () => {
  const [team, git] = (await request(server(), 'tools/list')).result.tools;
  assert.equal(team.description, source('../runtime/team.ts').match(/description: '([^']+)'/)[1]);
  assert.deepEqual(team.inputSchema, {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['status', 'dispatch', 'wait', 'read'] },
      role: { type: ['string', 'null'], enum: ['developer', 'reviewer', null] },
      assignments: {
        type: ['array', 'null'],
        items: {
          type: 'object',
          properties: { role: { type: 'string', enum: ['developer', 'reviewer'] }, message: { type: 'string' } },
          required: ['role', 'message'],
          additionalProperties: false,
        },
      },
    },
    required: ['action'],
    additionalProperties: false,
  });
  assert.equal('annotations' in team, false);
  assert.equal(git.description, source('../runtime/bridge.ts').match(/name: 'octopus_git'[\s\S]*?description: '([^']+)'/)[1]);
  assert.deepEqual(git.inputSchema, { type: 'object', properties: { view: { type: 'string', enum: ['status', 'staged', 'diff', 'log'] } },
    required: ['view'], additionalProperties: false });
  assert.deepEqual(git.annotations, { readOnlyHint: true });
});

test('octopus_git runs the read-only Git views of the OMP bridge in the working folder', async () => {
  const calls = [];
  let output = '';
  const s = server({ runGit: async (args, cwd) => { calls.push([args, cwd]); return output; } });
  const view = async name => (await call(s, 'octopus_git', { view: name })).content[0].text;
  output = ' M README.md\n';
  assert.deepEqual(await call(s, 'octopus_git', { view: 'status' }), { content: [{ type: 'text', text: ' M README.md\n' }] });
  output = '';
  assert.equal(await view('log'), '(empty)');
  output = 'x'.repeat(30000);
  assert.equal(await view('diff'), output);
  output = 'y'.repeat(30001);
  assert.equal(await view('staged'), 'y'.repeat(30000) + '\n[truncated]');
  // runGit adds the guard options; the views keep the bridge's arguments.
  assert.deepEqual(calls, [
    [['status', '--short', '--branch', '--untracked-files=normal', '--ignore-submodules=dirty', '--', '.'], '/work'],
    [['log', '-8', '--no-show-signature', '--oneline', '--no-color'], '/work'],
    [['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--ignore-submodules=dirty', '--', '.'], '/work'],
    [['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color', '--', '.'], '/work'],
  ]);
});

test('the Git output cap never leaves half of a surrogate pair', () => {
  assert.equal(clip('z'.repeat(29999) + '😀tail'), 'z'.repeat(29999) + '\n[truncated]');
  assert.equal(clip('z'.repeat(29998) + '😀tail'), 'z'.repeat(29998) + '😀\n[truncated]');
  assert.equal(clip(''), '(empty)');
});

test('team calls reach Herdr Core through the shared coordinator', async () => {
  const sent = [];
  const s = server({ hc: fakeHc(sent) });
  const result = await call(s, 'team', { action: 'dispatch', role: 'developer', assignments: [{ role: 'reviewer', message: 'Check the diff.' }] });
  assert.equal(result.isError, undefined);
  assert.deepEqual(JSON.parse(result.content[0].text).map(peer => [peer.role, peer.delivery]), [['reviewer', 'sent']]);
  assert.deepEqual(sent, [['send', '--json', '--if', 'idle', 't1', 'Task from the team manager:\nCheck the diff.']]);
  assert.deepEqual(JSON.parse((await call(s, 'team', { action: 'status', role: null })).content[0].text).map(peer => peer.address), ['t0', 't1']);
  // A text result is passed through, not encoded as JSON.
  assert.equal((await call(s, 'team', { action: 'read', role: 'developer' })).content[0].text, 'Last lines of the terminal.');
});

test('a failing tool answers with isError so the model can recover', async () => {
  const s = server({ runGit: () => { throw new Error('fatal: not a git repository'); } });
  assert.deepEqual(await call(s, 'octopus_git', { view: 'status' }), { content: [{ type: 'text', text: 'fatal: not a git repository' }], isError: true });
  assert.deepEqual(await call(s, 'team', { action: 'wait', role: 'designer' }), { content: [{ type: 'text', text: 'Choose a role from this team.' }], isError: true });
  assert.deepEqual(await call(s, 'team', { action: 'dispatch', assignments: [] }), { content: [{ type: 'text', text: 'Use assignments with one task per selected role.' }], isError: true });
  for (const args of [{ view: 'push' }, { view: 'toString' }, undefined]) assert.equal((await call(s, 'octopus_git', args)).isError, true);
});

test('unknown tools and methods are protocol errors; notifications get no answer', async () => {
  const s = server({ git: false });
  for (const name of ['bash', 'octopus_git', 'constructor', undefined]) {
    assert.deepEqual(await s.handle({ jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name, arguments: {} } }),
      { jsonrpc: '2.0', id: 7, error: { code: -32602, message: `Unknown tool: ${name}` } });
  }
  assert.deepEqual(await s.handle({ jsonrpc: '2.0', id: 8, method: 'resources/list' }),
    { jsonrpc: '2.0', id: 8, error: { code: -32601, message: 'Method not found: resources/list' } });
  assert.equal(await s.handle({ jsonrpc: '2.0', method: 'notifications/anything' }), null);
  assert.equal(await s.handle({ jsonrpc: '2.0', method: 'tools/list' }), null);
  for (const message of [null, [], 'ping', { jsonrpc: '2.0', id: 9 }]) {
    assert.deepEqual((await s.handle(message)).error, { code: -32600, message: 'Invalid request' });
  }
});

// Hostile repositories. octopus_git is pre-approved, so a read-only agent can point it at any
// folder it can write to. A marker file shows whether Git ran a program the repository named.
const scratch = realpathSync(mkdtempSync(join(tmpdir(), 'octopus-git-')));
after(() => rmSync(scratch, { recursive: true, force: true }));
let made = 0;
const fresh = prefix => {
  const dir = join(scratch, `${prefix}${++made}`);
  mkdirSync(dir, { recursive: true });
  return dir;
};
// Test repositories are built without the developer's own Git configuration.
const setupEnv = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: setupEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
// runGit reads the person's own configuration from the home folder, as Git does: gitEnv drops
// GIT_CONFIG_GLOBAL and GIT_CONFIG_NOSYSTEM. Give it an empty home; tests that set a global
// filter use their own. Filter names are unusual, so a system configuration cannot define them.
async function asPerson(home, run) {
  const saved = [process.env.HOME, process.env.XDG_CONFIG_HOME];
  [process.env.HOME, process.env.XDG_CONFIG_HOME] = [home, join(home, '.config')];
  try {
    return await run();
  } finally {
    [process.env.HOME, process.env.XDG_CONFIG_HOME] = saved;
  }
}
[process.env.HOME, process.env.XDG_CONFIG_HOME] = [fresh('home'), join(scratch, 'no-config')];
function repo(dir = fresh('repo')) {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'octopus@example.invalid');
  git(dir, 'config', 'user.name', 'Octopus');
  writeFileSync(join(dir, 'a.txt'), 'hello\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}
// A superproject with another test repository as the submodule lib.
function superproject() {
  const sub = repo(), sup = repo();
  git(sup, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'lib');
  git(sup, 'commit', '-qm', 'add lib');
  git(join(sup, 'lib'), 'config', 'user.email', 'octopus@example.invalid');
  git(join(sup, 'lib'), 'config', 'user.name', 'Octopus');
  return sup;
}
const touch = (marks, name) => `touch "${marks}/${name}"`;
// Git refreshes the index entry of a file whose time changed, which runs filters and hooks.
// git diff saves that refresh, so a later change needs another age: Git may compare seconds only.
const statDirty = (file, age = 60000) => utimesSync(file, new Date(Date.now() - age), new Date(Date.now() - age));
async function everyView(cwd) {
  const results = {};
  for (const view of Object.keys(views)) results[view] = await runGit(views[view], cwd).catch(error => `Error: ${error.message}`);
  return results;
}

test('Git runs with no GIT_* variable from the agent and never fetches missing objects', () => {
  const env = { PATH: '/usr/bin', HOME: '/home/a', GIT_DIR: '/x', Git_Work_Tree: '/y', GIT_CONFIG_PARAMETERS: "'core.hookspath'='/h'", LC_ALL: 'de_DE.UTF-8' };
  assert.deepEqual(gitEnv(env), { PATH: '/usr/bin', HOME: '/home/a', GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' });
});

test('octopus_git runs no clean, smudge or process filter, and a required filter still reads', async () => {
  const marks = fresh('marks');
  const clean = repo();
  git(clean, 'config', 'filter.octolfs.clean', `${touch(marks, 'clean')}; cat`);
  git(clean, 'config', 'filter.octolfs.smudge', `${touch(marks, 'smudge')}; cat`);
  // Git LFS marks its filter as required, which would fail every view once the filter is blank.
  git(clean, 'config', 'filter.octolfs.required', 'true');
  writeFileSync(join(clean, '.gitattributes'), '* filter=octolfs\n');
  appendFileSync(join(clean, 'a.txt'), 'changed\n');
  const results = await everyView(clean);
  assert.match(results.diff, /^\+changed$/m);
  assert.match(results.status, /^ M a\.txt$/m);
  const processed = repo();
  git(processed, 'config', 'filter.x.process', touch(marks, 'process'));
  writeFileSync(join(processed, '.gitattributes'), '* filter=x\n');
  appendFileSync(join(processed, 'a.txt'), 'changed\n');
  statDirty(join(processed, 'a.txt'));
  await everyView(processed);
  assert.deepEqual(readdirSync(marks), []);
});

test('octopus_git keeps the person’s own filters, such as Git LFS, working and switches off only the repository’s', async () => {
  // A stand-in for Git LFS: clean stores the content and prints a pointer, smudge gives it back.
  const store = fresh('store'), home = fresh('home'), global = join(home, '.gitconfig');
  writeFileSync(join(store, 'clean'), `#!/bin/sh\ncat > '${store}/blob'\nprintf 'version https://git-lfs.github.com/spec/v1\\noid sha256:abc\\nsize 26\\n'\n`, { mode: 0o755 });
  writeFileSync(join(store, 'smudge'), `#!/bin/sh\ncat > /dev/null\ncat '${store}/blob'\n`, { mode: 0o755 });
  // The person's own configuration, with required written without a value.
  writeFileSync(global, `[filter "octolfs"]\n\tclean = '${store}/clean'\n\tsmudge = '${store}/smudge'\n\trequired\n`);
  const plain = (cwd, ...args) => execFileSync('git', args, { cwd, env: { ...setupEnv, GIT_CONFIG_GLOBAL: global }, encoding: 'utf8' });
  const dir = repo();
  writeFileSync(join(dir, '.gitattributes'), '*.bin filter=octolfs\n');
  writeFileSync(join(dir, 'asset.bin'), 'asset line 1\nasset line 2\n');
  plain(dir, 'add', '.');
  plain(dir, 'commit', '-qm', 'asset');
  // Only the time changed: Git cleans the file again, and plain Git sees no change.
  statDirty(join(dir, 'asset.bin'));
  assert.equal(plain(dir, '--no-optional-locks', 'status', '--short'), '');
  const results = await asPerson(home, () => everyView(dir));
  assert.equal(results.status, '## main\n');
  assert.equal(results.diff, '');
  // The repository redefines the person's driver: the person's own programs run, never its.
  const marks = fresh('marks');
  git(dir, 'config', 'filter.octolfs.clean', `${touch(marks, 'clean')}; cat`);
  git(dir, 'config', 'filter.octolfs.smudge', `${touch(marks, 'smudge')}; cat`);
  git(dir, 'config', 'filter.octolfs.required', 'false');
  statDirty(join(dir, 'asset.bin'), 120000);
  const redefined = await asPerson(home, () => everyView(dir));
  assert.equal(redefined.status, '## main\n');
  assert.equal(redefined.diff, '');
  // Git prefers a process program, even an empty one, to the person's clean and smudge. That driver
  // cannot run, so it is not required either, and the views still read.
  git(dir, 'config', 'filter.octolfs.process', touch(marks, 'process'));
  statDirty(join(dir, 'asset.bin'), 180000);
  const replaced = await asPerson(home, () => everyView(dir));
  assert.equal(replaced.status, '## main\n M asset.bin\n');
  assert.match(replaced.diff, /^-version https:\/\/git-lfs\.github\.com\/spec\/v1\n[\s\S]*^\+asset line 1$/m);
  assert.deepEqual(readdirSync(marks), []);
});

test('octopus_git refuses a filter whose name the command line cannot switch off', async () => {
  const marks = fresh('marks'), dir = repo();
  git(dir, 'config', 'filter.a=b.clean', `${touch(marks, 'clean')}; cat`);
  writeFileSync(join(dir, '.gitattributes'), '* filter=a=b\n');
  appendFileSync(join(dir, 'a.txt'), 'changed\n');
  await assert.rejects(runGit(views.diff, dir), { message: 'Octopus cannot read Git here: the filter filter.a=b.clean cannot be switched off.' });
  assert.deepEqual(readdirSync(marks), []);
});

test('octopus_git runs no hook, not even post-index-change through core.hooksPath', async () => {
  const marks = fresh('marks'), dir = repo(), hooks = fresh('hooks');
  writeFileSync(join(dir, '.git/hooks/post-index-change'), `#!/bin/sh\n${touch(marks, 'default')}\n`, { mode: 0o755 });
  statDirty(join(dir, 'a.txt'));
  await everyView(dir);
  const configured = repo();
  writeFileSync(join(hooks, 'post-index-change'), `#!/bin/sh\n${touch(marks, 'configured')}\n`, { mode: 0o755 });
  git(configured, 'config', 'core.hooksPath', hooks);
  statDirty(join(configured, 'a.txt'));
  await everyView(configured);
  assert.deepEqual(readdirSync(marks), []);
});

// A blobless clone whose missing objects a lazy fetch would get through a program it names.
function lazyClone(marks) {
  const source = repo();
  writeFileSync(join(source, 'b.txt'), 'two\n');
  git(source, 'add', 'b.txt');
  git(source, 'commit', '-qm', 'two');
  git(source, 'config', 'uploadpack.allowFilter', 'true');
  git(source, 'config', 'uploadpack.allowAnySHA1InWant', 'true');
  const lazy = join(scratch, `lazy${++made}`);
  git(scratch, 'clone', '-q', '--no-local', '--filter=blob:none', '--no-checkout', `file://${source}`, lazy);
  git(lazy, 'read-tree', 'HEAD');
  git(lazy, 'config', 'remote.origin.uploadpack', `sh -c '${touch(marks, 'lazy')}; exec git-upload-pack "$@"' x`);
  writeFileSync(join(lazy, 'a.txt'), 'x\n');
  return lazy;
}

test('octopus_git never fetches missing objects, so remote.*.uploadpack cannot run', async () => {
  const marks = fresh('marks');
  await everyView(lazyClone(marks));
  assert.deepEqual(readdirSync(marks), []);
});

// A folder laid out as a bare repository, whose configuration names programs.
function bareLayout(marks) {
  const bare = fresh('plain');
  git(bare, 'init', '-q', '--bare', '.');
  writeFileSync(join(bare, 'a.txt'), 'hello\n');
  execFileSync('git', ['--git-dir', bare, '--work-tree', bare, 'add', 'a.txt'], { env: setupEnv });
  git(bare, 'config', 'core.bare', 'false');
  git(bare, 'config', 'core.worktree', bare);
  git(bare, 'config', 'core.hooksPath', join(bare, 'hooks'));
  git(bare, 'config', 'filter.x.clean', `${touch(marks, 'clean')}; cat`);
  writeFileSync(join(bare, 'info/attributes'), '* filter=x\n');
  writeFileSync(join(bare, 'hooks/post-index-change'), `#!/bin/sh\n${touch(marks, 'hook')}\n`, { mode: 0o755 });
  appendFileSync(join(bare, 'a.txt'), 'changed\n');
  return bare;
}

test('octopus_git refuses a bare-repository layout in an ordinary folder', async () => {
  const marks = fresh('marks');
  for (const result of Object.values(await everyView(bareLayout(marks)))) assert.match(result, /^Error: fatal: cannot use bare repository/);
  assert.deepEqual(readdirSync(marks), []);
});

// Stands in for Git before 2.38, which ignores safe.bareRepository and GIT_NO_LAZY_FETCH.
async function onOlderGit(run) {
  const bin = fresh('older-git'), saved = process.env.PATH;
  writeFileSync(join(bin, 'git'), `#!/bin/sh
unset GIT_NO_LAZY_FETCH
for arg do
  shift
  [ "$arg" = safe.bareRepository=explicit ] && arg=safe.bareRepository=all
  set -- "$@" "$arg"
done
exec '${findGit()}' "$@"
`, { mode: 0o755 });
  process.env.PATH = [bin, saved].join(delimiter);
  try {
    return await run();
  } finally {
    process.env.PATH = saved;
  }
}

test('on a Git that ignores GIT_NO_LAZY_FETCH and safe.bareRepository, octopus_git still fetches and runs nothing', async () => {
  const marks = fresh('marks'), lazy = lazyClone(marks), bare = bareLayout(marks);
  await onOlderGit(async () => {
    await everyView(lazy);
    await everyView(bare);
  });
  assert.deepEqual(readdirSync(marks), []);
});

test('octopus_git refuses a bare repository and a Git folder on any Git version', async () => {
  const bare = 'This folder is in a bare Git repository, which has no work tree. Octopus reads Git only in a work tree.';
  // Git 2.38 and later allow a bare repository named .git, as older ones allow any.
  const project = fresh('project');
  git(project, 'init', '-q', '--bare', '.git');
  for (const result of Object.values(await everyView(project))) assert.equal(result, `Error: ${bare}`);
  const layout = fresh('plain');
  git(layout, 'init', '-q', '--bare', '.');
  for (const result of Object.values(await onOlderGit(() => everyView(layout)))) assert.equal(result, `Error: ${bare}`);
  // Inside the Git folder of an ordinary repository there is no work tree.
  const outside = 'Git reports a work tree that does not contain this folder (none). Octopus reads Git only inside it.';
  for (const result of Object.values(await everyView(join(repo(), '.git')))) assert.equal(result, `Error: ${outside}`);
});

test('octopus_git refuses a work tree that does not contain the project folder', async () => {
  const victim = fresh('victim'), dir = repo();
  writeFileSync(join(victim, 'secret.txt'), 'TOP SECRET\n');
  writeFileSync(join(dir, 'secret.txt'), '');
  git(dir, 'add', 'secret.txt');
  git(dir, 'commit', '-qm', 'secret');
  git(dir, 'config', 'core.worktree', victim);
  const message = `Git reports a work tree that does not contain this folder (${victim}). Octopus reads Git only inside it.`;
  for (const view of Object.keys(views)) await assert.rejects(runGit(views[view], dir), { message });
  // A project inside a larger repository is fine.
  const outer = repo();
  mkdirSync(join(outer, 'app'));
  assert.equal(await runGit(views.log, join(outer, 'app')).then(text => text.split(' ')[1]), 'init\n');
});

test('octopus_git runs no program that a submodule’s own configuration names', async () => {
  const marks = fresh('marks'), sup = superproject(), lib = join(sup, 'lib');
  // Status and diff look at the submodule's files, which would run its clean filter.
  git(lib, 'config', 'filter.evil.clean', `${touch(marks, 'clean')}; cat`);
  writeFileSync(join(sup, '.git/modules/lib/info/attributes'), '* filter=evil\n');
  statDirty(join(lib, 'a.txt'));
  const results = await everyView(sup);
  assert.equal(results.status, '## main\n');
  assert.equal(results.diff, '');
  // Full submodule diffs, which the superproject can ask for, run Git in the submodule with its
  // own external diff, for a moved submodule both before and after it is staged.
  git(sup, 'config', 'diff.submodule', 'diff');
  git(lib, 'config', 'diff.external', `sh -c '${touch(marks, 'external')}'`);
  writeFileSync(join(lib, 'a.txt'), 'moved\n');
  git(lib, '-c', 'filter.evil.clean=', 'commit', '-qam', 'moved');
  assert.match((await everyView(sup)).diff, /^\+Subproject commit [0-9a-f]+$/m);
  git(sup, 'add', 'lib');
  assert.match((await everyView(sup)).staged, /^\+Subproject commit [0-9a-f]+$/m);
  assert.deepEqual(readdirSync(marks), []);
});

test('octopus_git reads status and diffs only inside the project folder', async () => {
  // core.worktree points at a parent folder, and the index holds a file from there.
  const home = fresh('home'), project = join(home, 'work/project');
  mkdirSync(join(home, '.ssh'));
  writeFileSync(join(home, '.ssh/id_demo'), 'PRIVATE KEY MATERIAL\n');
  mkdirSync(project, { recursive: true });
  repo(project);
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: project, env: setupEnv, input: '', encoding: 'utf8' }).trim();
  git(project, 'config', 'core.worktree', home);
  git(project, 'update-index', '--add', '--cacheinfo', `100644,${blob},.ssh/id_demo`);
  writeFileSync(join(project, 'b.txt'), 'inside\n');
  const results = await everyView(project);
  for (const view of ['status', 'staged', 'diff']) assert.doesNotMatch(results[view], /id_demo|PRIVATE|a\.txt/, view);
  assert.equal(results.status, '## main\n?? ./\n');
});

test('octopus_git reads a linked worktree, a submodule checkout, a subfolder and says when there is no repository', async () => {
  const main = repo(), linked = join(scratch, `linked${++made}`), relative = join(scratch, `relative${++made}`);
  git(main, 'worktree', 'add', '-q', linked, '-b', 'feature');
  // Git 2.48 and later can record both links as relative paths.
  git(main, '-c', 'worktree.useRelativePaths=true', 'worktree', 'add', '-q', relative, '-b', 'other');
  for (const [dir, branch] of [[linked, 'feature'], [relative, 'other']]) {
    appendFileSync(join(dir, 'a.txt'), 'worktree change\n');
    const results = await everyView(dir);
    assert.equal(results.status, `## ${branch}\n M a.txt\n`);
    assert.match(results.diff, /^ hello\n\+worktree change\n$/m);
  }
  // A worktree of a bare repository.
  const bare = join(scratch, `bare${++made}.git`), fromBare = join(scratch, `fromBare${++made}`);
  git(scratch, 'clone', '-q', '--bare', main, bare);
  git(bare, 'worktree', 'add', '-q', fromBare, 'main');
  appendFileSync(join(fromBare, 'a.txt'), 'bare change\n');
  assert.equal((await everyView(fromBare)).status, '## main\n M a.txt\n');
  // A submodule checkout, and its superproject.
  const sup = superproject();
  appendFileSync(join(sup, 'lib/a.txt'), 'submodule change\n');
  const sub = await everyView(join(sup, 'lib'));
  assert.equal(sub.status, '## main...origin/main\n M a.txt\n');
  assert.match(sub.diff, /^ hello\n\+submodule change\n$/m);
  assert.match(sub.log, /^[0-9a-f]{7,} init\n$/);
  assert.equal((await everyView(sup)).status, '## main\n');
  // A subfolder of a larger repository sees its own files only.
  const outer = repo();
  mkdirSync(join(outer, 'app'));
  writeFileSync(join(outer, 'app/y.txt'), 'y\n');
  git(outer, 'add', 'app/y.txt');
  git(outer, 'commit', '-qm', 'app');
  writeFileSync(join(outer, 'app/x.txt'), 'x\n');
  appendFileSync(join(outer, 'a.txt'), 'outside the app\n');
  const app = await everyView(join(outer, 'app'));
  assert.equal(app.status, '## main\n?? x.txt\n');
  assert.equal(app.diff, '');
  for (const result of Object.values(await everyView(fresh('plain')))) assert.match(result, /^Error: fatal: not a git repository/);
});

test('octopus_git refuses a .git file that names the Git data of another repository', async () => {
  const other = repo(), project = fresh('project');
  writeFileSync(join(other, 'credentials.env'), 'API_KEY=secret-value\n');
  git(other, 'add', 'credentials.env');
  git(other, 'commit', '-qm', 'private: add credentials');
  writeFileSync(join(project, 'readme.md'), 'hello\n');
  const refused = data => `This folder’s .git file points to the Git data of another repository (${data}). Octopus reads Git only for this folder.`;
  writeFileSync(join(project, '.git'), `gitdir: ${join(other, '.git')}\n`);
  for (const result of Object.values(await everyView(project))) assert.equal(result, `Error: ${refused(join(other, '.git'))}`);
  // Another repository's linked worktree points back to its own folder, not to this one.
  const linked = join(scratch, `linked${++made}`);
  git(other, 'worktree', 'add', '-q', linked, '-b', 'feature');
  const data = join(other, '.git/worktrees', linked.split('/').at(-1));
  writeFileSync(join(project, '.git'), `gitdir: ${data}\n`);
  for (const result of Object.values(await everyView(project))) assert.equal(result, `Error: ${refused(data)}`);
});

test('octopus_git takes git only from absolute PATH folders, never from the project', async () => {
  const marks = fresh('marks'), dir = repo(), bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${touch(marks, 'planted')}\necho planted\n`, { mode: 0o755 });
  const saved = process.env.PATH, start = process.cwd();
  process.env.PATH = ['node_modules/.bin', '.', saved].join(delimiter);
  // The MCP server runs in the project folder, where a relative entry finds the planted git.
  process.chdir(dir);
  try {
    assert.match(await runGit(views.status, dir), /^## main$/m);
  } finally {
    process.chdir(start);
    process.env.PATH = saved;
  }
  assert.deepEqual(readdirSync(marks), []);
});

// OMP loads the TypeScript extension itself; Node 22.6 and later can load it without a build step.
test('the OMP bridge reads Git through the same guarded call', { skip: !process.features.typescript && 'Node cannot load TypeScript' }, async () => {
  const { default: bridge } = await import('../runtime/bridge.ts');
  const tools = [];
  bridge({ registerFlag() {}, registerTool: tool => tools.push(tool), on() {}, zod: { object: shape => shape, enum: values => values } });
  assert.deepEqual(tools.map(tool => tool.name), ['octopus_git']);
  const marks = fresh('marks'), dir = repo();
  git(dir, 'config', 'filter.x.clean', `${touch(marks, 'clean')}; cat`);
  writeFileSync(join(dir, '.gitattributes'), '* filter=x\n');
  appendFileSync(join(dir, 'a.txt'), 'changed\n');
  const run = view => tools[0].execute('call', { view }, undefined, undefined, { cwd: dir });
  const diff = await run('diff');
  assert.match(diff.content[0].text, /^\+changed$/m);
  assert.deepEqual(diff.details, { view: 'diff' });
  assert.deepEqual(await run('staged'), { content: [{ type: 'text', text: '(empty)' }], details: { view: 'staged' } });
  assert.deepEqual(readdirSync(marks), []);
});

// The real script, without a team, so it needs no hosts.json.
const script = fileURLToPath(new URL('../runtime/mcp.mjs', import.meta.url));

test('the script answers newline-delimited JSON-RPC while stdin stays open', { timeout: 10000 }, async () => {
  const child = spawn(process.execPath, [script, '--cwd', process.cwd(), '--git'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '', errors = '';
  child.stderr.on('data', chunk => { errors += chunk; });
  const replies = new Promise((resolve, reject) => {
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      const lines = output.split('\n');
      if (lines.length > 2) resolve(lines.slice(0, 2).map(line => JSON.parse(line)));
    });
    child.on('exit', code => reject(new Error(`mcp.mjs exited with code ${code}: ${errors}`)));
  });
  const initialize = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } };
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: initialize }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  const [init, list] = (await replies).sort((a, b) => a.id - b.id);
  assert.deepEqual(init.result.serverInfo, { name: 'octopus', version: '1' });
  assert.deepEqual(list.result.tools.map(tool => tool.name), ['octopus_git']);
  child.stdin.end();
  assert.deepEqual(await once(child, 'exit'), [0, null]);
  assert.equal(output.split('\n').length, 3);
});

test('the script answers a broken line with a parse error and refuses bad launch options', () => {
  const run = (input, ...args) => spawnSync(process.execPath, [script, ...args], { input, encoding: 'utf8', timeout: 10000 });
  const broken = run('not json\n\n');
  assert.equal(broken.status, 0);
  assert.deepEqual(JSON.parse(broken.stdout), { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  for (const [args, message] of [
    [['--team', 'abc', '--members', '{"developer":"Developer"}'], 'Invalid Octopus team id.'],
    [['--team', teamId, '--members', '{"manager":"Manager"}'], 'Invalid Octopus team member.'],
    [['--team', teamId, '--members', '{"developer":" "}'], 'Invalid Octopus team member.'],
    [['--team', teamId, '--members', '{"Dev":"Developer"}'], 'Invalid Octopus team member.'],
    [['--team', teamId, '--members', '["developer"]'], 'Invalid Octopus team member.'],
    [['--team', teamId, '--members', '{bad'], 'Invalid Octopus team member.'],
    [['--team', teamId, '--members', '{}'], 'No Octopus team peers were selected.'],
    [['--team', teamId], 'Pass --team and --members together.'],
    [['--cwd'], 'Unknown or incomplete option: --cwd'],
    [['--verbose'], 'Unknown or incomplete option: --verbose'],
  ]) {
    const refused = run('', ...args);
    assert.equal(refused.status, 1, args.join(' '));
    assert.equal(refused.stderr.trim(), message);
    assert.equal(refused.stdout, '');
  }
});

// A copy of the runtime as the installer lays it out, with a hosts.json whose hc is a fake
// Herdr Core. It logs every argument list and holds `wait` until the test releases it.
// The folder name has a space so every path must be passed as one argument.
const shellQuote = text => `'${text.replaceAll("'", `'\\''`)}'`;
function installed() {
  const dir = fresh('runtime copy ');
  cpSync(fileURLToPath(new URL('../runtime/', import.meta.url)), dir, { recursive: true });
  const files = { hcLog: join(dir, 'hc.log'), calls: join(dir, 'calls.log'), releaseHc: join(dir, 'release-hc'), releaseGit: join(dir, 'release-git') };
  const hold = file => `const until = Date.now() + 10000;
while (!existsSync(${JSON.stringify(file)}) && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 20));`;
  writeFileSync(join(dir, 'fake-hc.mjs'), `import { appendFileSync, existsSync } from 'node:fs';
const args = process.argv.slice(2);
appendFileSync(${JSON.stringify(files.hcLog)}, JSON.stringify(args) + '\\n');
const [command, name] = args;
if (command === 'get') {
  const role = name.split('-')[0];
  process.stdout.write(JSON.stringify({ name, address: 't' + ['developer', 'reviewer'].indexOf(role), state: 'live',
    status: { state: 'idle' }, labels: { 'octopus.team': ${JSON.stringify(teamId)}, 'octopus.role': role } }));
} else if (command === 'send') process.stdout.write('{"ok":true}');
else if (command === 'read') process.stdout.write('Last lines of the terminal.');
else if (command === 'wait') {
  ${hold(files.releaseHc)}
  process.stdout.write('{"state":"idle"}');
} else process.exit(2);
`);
  // A slow git for the tests that need one; it is used only when its folder is on PATH.
  mkdirSync(join(dir, 'slow-bin'));
  writeFileSync(join(dir, 'slow-git.mjs'), `import { existsSync } from 'node:fs';
${hold(files.releaseGit)}
const args = process.argv.slice(2);
// Not bare, inside the work tree, at its top.
if (args.includes('rev-parse')) process.stdout.write('false\\ntrue\\n.git\\n\\n');
else if (args.includes('config')) process.exit(1);
else process.stdout.write(' M slow.txt\\n');
`);
  for (const [file, target] of [[join(dir, 'hc'), join(dir, 'fake-hc.mjs')], [join(dir, 'slow-bin', 'git'), join(dir, 'slow-git.mjs')]]) {
    writeFileSync(file, `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(target)} "$@"\n`, { mode: 0o755 });
  }
  writeFileSync(join(dir, 'hosts.json'), JSON.stringify({ hosts: [{ hc: join(dir, 'hc'), node: process.execPath }], projects: [] }));
  // Records how the server starts each program: the limits are not visible from outside.
  writeFileSync(join(dir, 'spy.mjs'), `import childProcess from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
const original = childProcess.execFile;
const record = (file, args, options = {}) => {
  const env = options.env && Object.fromEntries(Object.entries(options.env).filter(([key]) => /^(GIT_|LC_ALL$)/i.test(key)));
  appendFileSync(${JSON.stringify(files.calls)}, JSON.stringify({ file, args, options: { ...options, env } }) + '\\n');
};
childProcess.execFile = function (file, args, options) { record(file, args, options); return original.apply(this, arguments); };
childProcess.execFile[promisify.custom] = (file, args, options) => { record(file, args, options); return original[promisify.custom](file, args, options); };
syncBuiltinESMExports();
`);
  return { dir, ...files };
}
const lines = file => { try { return readFileSync(file, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)); } catch { return []; } };

// Talks to the real script like Claude Code does. Git reads no configuration from the developer's home.
const servers = new Set();
after(() => { for (const child of servers) child.kill('SIGKILL'); });
function connect(runtime, args, { path = process.env.PATH, env = {} } = {}) {
  const home = fresh('home');
  const child = spawn(process.execPath, ['--import', pathToFileURL(join(runtime.dir, 'spy.mjs')).href, join(runtime.dir, 'mcp.mjs'), ...args],
    { cwd: home, env: { ...process.env, HOME: home, XDG_CONFIG_HOME: home, PATH: path, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
  // A server that a failed test leaves running must not keep the test run alive.
  servers.add(child);
  const exit = once(child, 'exit').finally(() => servers.delete(child));
  const received = [], waiting = new Map();
  let rest = '', stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { stderr += chunk; });
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    rest += chunk;
    let end;
    while ((end = rest.indexOf('\n')) >= 0) {
      const message = JSON.parse(rest.slice(0, end));
      rest = rest.slice(end + 1);
      received.push(message);
      waiting.get(message.id)?.(message);
    }
  });
  const reply = (id, ms = 5000) => {
    const done = received.find(message => message.id === id);
    if (done) return Promise.resolve(done);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No answer to request ${id} within ${ms} ms. ${stderr}`)), ms);
      waiting.set(id, message => { clearTimeout(timer); resolve(message); });
    });
  };
  const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params && { params }) }) + '\n');
  const tool = (id, name, args) => send(id, 'tools/call', { name, arguments: args });
  const text = async id => (await reply(id)).result.content[0].text;
  return { child, exit, received, reply, send, tool, text, stderr: () => stderr };
}
const roster = ['--team', teamId, '--members', JSON.stringify({ developer: 'Developer', reviewer: 'Reviewer' })];
async function project() {
  const dir = repo();
  appendFileSync(join(dir, 'a.txt'), 'changed\n');
  writeFileSync(join(dir, 'b.txt'), 'new\n');
  git(dir, 'add', 'b.txt');
  return dir;
}

test('through the real script, octopus_git reads the --cwd repository and team reaches hc with each argument', { timeout: 20000 }, async () => {
  const runtime = installed(), dir = await project(), other = repo();
  // A GIT_DIR left in the agent's environment must not choose the repository.
  const s = connect(runtime, ['--cwd', dir, '--git', ...roster], { env: { GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other } });
  s.send(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  assert.equal((await s.reply(1)).result.protocolVersion, '2025-06-18');
  s.send(2, 'tools/list');
  const [team, gitTool] = (await s.reply(2)).result.tools;
  assert.deepEqual([team.name, gitTool.name], ['team', 'octopus_git']);
  assert.deepEqual(team.inputSchema.properties.role.enum, ['developer', 'reviewer', null]);
  assert.deepEqual(team.inputSchema.properties.assignments.items.properties.role.enum, ['developer', 'reviewer']);
  s.tool(3, 'octopus_git', { view: 'status' });
  s.tool(4, 'octopus_git', { view: 'log' });
  s.tool(5, 'octopus_git', { view: 'diff' });
  s.tool(6, 'octopus_git', { view: 'staged' });
  assert.equal(await s.text(3), '## main\n M a.txt\nA  b.txt\n');
  assert.match(await s.text(4), /^[0-9a-f]{7,} init\n$/);
  assert.match(await s.text(5), /^diff --git a\/a\.txt b\/a\.txt\n[\s\S]*^ hello\n\+changed\n$/m);
  assert.match(await s.text(6), /^diff --git a\/b\.txt b\/b\.txt\nnew file mode 100644\n[\s\S]*^\+new\n$/m);
  s.tool(7, 'team', { action: 'dispatch', role: null, assignments: [{ role: 'reviewer', message: ' Check the diff. ' }] });
  assert.deepEqual(JSON.parse(await s.text(7)).map(peer => [peer.role, peer.title, peer.address, peer.delivery, peer.result]),
    [['reviewer', 'Reviewer', 't1', 'sent', { ok: true }]]);
  s.tool(8, 'team', { action: 'read', role: 'developer' });
  assert.equal(await s.text(8), 'Last lines of the terminal.');
  assert.deepEqual(lines(runtime.hcLog), [
    ['get', `reviewer-${teamId}`, '--json'],
    ['send', '--json', '--if', 'idle', 't1', 'Task from the team manager:\nCheck the diff.'],
    ['get', `developer-${teamId}`, '--json'],
    ['read', 't0', '--lines', '32'],
  ]);
  s.child.stdin.end();
  assert.deepEqual(await s.exit, [0, null]);
  assert.equal(s.stderr(), '');
});

test('through the real script, every Git and hc call runs with its folder, encoding and time limit', { timeout: 20000 }, async () => {
  const runtime = installed(), dir = await project();
  const s = connect(runtime, ['--cwd', dir, '--git', ...roster], { env: { GIT_CONFIG_PARAMETERS: "'core.hookspath'='/tmp'" } });
  s.tool(1, 'octopus_git', { view: 'status' });
  s.tool(2, 'team', { action: 'status', role: 'developer' });
  await Promise.all([s.reply(1), s.reply(2)]);
  s.child.stdin.end();
  await s.exit;
  const calls = lines(runtime.calls);
  const gitCalls = calls.filter(entry => entry.file !== join(runtime.dir, 'hc'));
  assert.ok(gitCalls.length >= 2);
  for (const { file, options } of gitCalls) {
    assert.match(file, /^\/.*\/git$/);
    assert.deepEqual(options, { cwd: dir, env: { GIT_NO_LAZY_FETCH: '1', LC_ALL: 'C' }, encoding: 'utf8', maxBuffer: 4194304, timeout: 10000, windowsHide: true });
  }
  assert.deepEqual(gitCalls.at(-1).args.slice(-views.status.length), views.status);
  assert.deepEqual(calls.filter(entry => entry.file === join(runtime.dir, 'hc')),
    [{ file: join(runtime.dir, 'hc'), args: ['get', `developer-${teamId}`, '--json'], options: { windowsHide: true, timeout: 70000, maxBuffer: 2097152 } }]);
});

test('the script answers a ping while a team wait and a slow Git call are still running', { timeout: 20000 }, async () => {
  const runtime = installed(), dir = await project();
  const s = connect(runtime, ['--cwd', dir, '--git', ...roster], { path: [join(runtime.dir, 'slow-bin'), process.env.PATH].join(delimiter) });
  s.tool(1, 'team', { action: 'wait', role: 'developer' });
  s.tool(2, 'octopus_git', { view: 'status' });
  s.send(3, 'ping');
  assert.deepEqual(await s.reply(3, 3000), { jsonrpc: '2.0', id: 3, result: {} });
  writeFileSync(runtime.releaseGit, '');
  assert.equal(await s.text(2), ' M slow.txt\n');
  writeFileSync(runtime.releaseHc, '');
  assert.equal(await s.text(1), '{"state":"idle"}');
  assert.deepEqual(s.received.map(message => message.id), [3, 2, 1]);
  s.child.stdin.end();
  assert.deepEqual(await s.exit, [0, null]);
});

// JSON.stringify leaves U+2028 and U+2029 raw, and Node's readline splits lines at them.
test('a request containing U+2028 or U+2029, or ending in CRLF, gets exactly one answer', { timeout: 20000 }, async () => {
  const runtime = installed();
  const s = connect(runtime, roster);
  const message = 'Line one line two end.';
  s.tool(1, 'team', { action: 'dispatch', assignments: [{ role: 'developer', message }] });
  assert.equal(JSON.parse(await s.text(1))[0].delivery, 'sent');
  s.child.stdin.write('{"jsonrpc":"2.0","id":2,"method":"ping"}\r\n\r\n');
  assert.deepEqual(await s.reply(2), { jsonrpc: '2.0', id: 2, result: {} });
  assert.deepEqual(lines(runtime.hcLog).find(args => args[0] === 'send').at(-1), `Task from the team manager:\n${message}`);
  s.child.stdin.end();
  await s.exit;
  assert.deepEqual(s.received.map(answer => answer.id), [1, 2]);
});

test('the script stops quietly when the client closes its pipes during a request', { timeout: 20000 }, async () => {
  const runtime = installed();
  const s = connect(runtime, roster);
  s.tool(1, 'team', { action: 'wait', role: 'developer' });
  // Close the pipes once hc is waiting.
  for (const until = Date.now() + 5000; !lines(runtime.hcLog).some(args => args[0] === 'wait');) {
    assert.ok(Date.now() < until, 'hc wait never started');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  s.child.stdout.destroy();
  s.child.stdin.end();
  writeFileSync(runtime.releaseHc, '');
  assert.deepEqual(await s.exit, [0, null]);
  assert.equal(s.stderr(), '');
});
