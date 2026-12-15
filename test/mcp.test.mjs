import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
  const s = server({ runGit: (args, cwd) => { calls.push([args, cwd]); return output; } });
  const view = async name => (await call(s, 'octopus_git', { view: name })).content[0].text;
  output = ' M README.md\n';
  assert.deepEqual(await call(s, 'octopus_git', { view: 'status' }), { content: [{ type: 'text', text: ' M README.md\n' }] });
  output = '';
  assert.equal(await view('log'), '(empty)');
  output = 'x'.repeat(30000);
  assert.equal(await view('diff'), output);
  output = 'y'.repeat(30001);
  assert.equal(await view('staged'), 'y'.repeat(30000) + '\n[truncated]');
  const safe = ['--no-optional-locks', '-c', 'core.fsmonitor=false'];
  assert.deepEqual(calls, [
    [[...safe, 'status', '--short', '--branch', '--untracked-files=normal'], '/work'],
    [[...safe, 'log', '-8', '--no-show-signature', '--oneline', '--no-color'], '/work'],
    [[...safe, 'diff', '--no-ext-diff', '--no-textconv', '--no-color'], '/work'],
    [[...safe, 'diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color'], '/work'],
  ]);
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
