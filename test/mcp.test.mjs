import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { clip, gitEnv, runGit, views } from '../runtime/git.mjs';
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
    [['status', '--short', '--branch', '--untracked-files=normal'], '/work'],
    [['log', '-8', '--no-show-signature', '--oneline', '--no-color'], '/work'],
    [['diff', '--no-ext-diff', '--no-textconv', '--no-color'], '/work'],
    [['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color'], '/work'],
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
function repo(dir = fresh('repo')) {
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'octopus@example.invalid');
  git(dir, 'config', 'user.name', 'Octopus');
  writeFileSync(join(dir, 'a.txt'), 'hello\n');
  git(dir, 'add', 'a.txt');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}
const touch = (marks, name) => `touch "${marks}/${name}"`;
// Git refreshes the index entry of a file whose time changed, which runs filters and hooks.
const statDirty = file => utimesSync(file, new Date(Date.now() - 60000), new Date(Date.now() - 60000));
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
  git(clean, 'config', 'filter.lfs.clean', `${touch(marks, 'clean')}; cat`);
  git(clean, 'config', 'filter.lfs.smudge', `${touch(marks, 'smudge')}; cat`);
  // Git LFS marks its filter as required, which would fail every view once the filter is blank.
  git(clean, 'config', 'filter.lfs.required', 'true');
  writeFileSync(join(clean, '.gitattributes'), '* filter=lfs\n');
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

test('octopus_git never fetches missing objects, so remote.*.uploadpack cannot run', async () => {
  const marks = fresh('marks'), source = repo();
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
  await everyView(lazy);
  assert.deepEqual(readdirSync(marks), []);
});

test('octopus_git refuses a bare-repository layout in an ordinary folder', async () => {
  const marks = fresh('marks'), bare = fresh('plain');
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
  for (const result of Object.values(await everyView(bare))) assert.match(result, /^Error: fatal: cannot use bare repository/);
  assert.deepEqual(readdirSync(marks), []);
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

test('octopus_git takes git only from absolute PATH folders, never from the project', async () => {
  const marks = fresh('marks'), dir = repo(), bin = join(dir, 'node_modules/.bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'git'), `#!/bin/sh\n${touch(marks, 'planted')}\necho planted\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = ['node_modules/.bin', '.', saved].join(delimiter);
  try {
    assert.match(await runGit(views.status, dir), /^## main$/m);
  } finally {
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
