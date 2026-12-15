import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import omp from '../runtime/agents/omp.mjs';
import { roleIds, roles } from '../runtime/roles.mjs';

// The installer's quoting for Herdr Core template commands.
const quote = text => `"${text.replace(/[\\"$`]/g, '\\$&')}"`;
// Spaces and a quote in every path catch missing quoting.
const runtime = "/Users/o'neil/Octopus Home/.herdr/octopus";
const ctx = { bin: '/opt/homebrew/bin/omp', node: '/opt/node 22/bin/node', runtime, dir: `${runtime}/sessions/s1234567` };
const bridge = ['--no-extensions', '-e', `${runtime}/bridge.ts`];
const team = { id: '0123456789abcdef0123', members: { developer: 'Developer', r1234567890: 'World Writer' } };
// The spec as agent.mjs hands it to an adapter: skill IDs already resolved to folders.
const spec = (role, changes = {}) => ({
  session: 's1234567', agent: 'omp', model: 'lab/deep', effort: 'high', cwd: '/work/my app', role,
  system: roles[role].system, tools: [...roles[role].tools], approval: 'write', mcp: 'off',
  skills: { mode: role === 'opinion' ? 'none' : 'auto', dirs: [] }, context: roles[role].context, job: null, team: null,
  ...changes,
});

test('OMP reader and writer commands keep the arguments the mod builds today', () => {
  assert.deepEqual(omp.prepare(spec('reviewer'), ctx), {
    args: [...bridge, '--no-lsp', '--model', 'lab/deep', '--thinking', 'high', '--approval-mode', 'write',
      '--tools', 'read,grep,glob,octopus_git', '--append-system-prompt', roles.reviewer.system],
    env: {}, files: [], promptArgs: [],
  });
  assert.deepEqual(omp.prepare(spec('developer', { effort: '', approval: 'always-ask' }), ctx).args, [
    ...bridge, '--model', 'lab/deep', '--approval-mode', 'always-ask',
    '--tools', 'read,grep,glob,octopus_git,edit,write,bash,lsp,todo,ask', '--append-system-prompt', roles.developer.system,
  ]);
});

test('OMP Second Opinion loads no context files, rules or skills', () => {
  assert.deepEqual(omp.prepare(spec('opinion'), ctx).args, [
    ...bridge, '--no-lsp', '--no-context-files', '--no-rules', '--model', 'lab/deep', '--thinking', 'high',
    '--no-skills', '--approval-mode', 'write', '--tools', 'todo', '--append-system-prompt', roles.opinion.system,
  ]);
});

test('OMP manager loads team.ts with a roster header that team.ts can parse', () => {
  const tools = [...roles.manager.tools, 'team'];
  const { args } = omp.prepare(spec('manager', { tools, team, mcp: 'all', system: 'Lead the team.' }), ctx);
  assert.deepEqual(args.slice(0, 6), [...bridge, '--octopus-mcp=all', '-e', `${runtime}/team.ts`]);
  assert.equal(args[args.indexOf('--tools') + 1], tools.join(','));
  const prompt = args[args.indexOf('--append-system-prompt') + 1];
  // The same expression runtime/team.ts uses.
  const tag = prompt.match(/^OCTOPUS_TEAM=([a-f0-9]{20})\nOCTOPUS_MEMBERS=(\{[^\n]*\})\n/);
  assert.equal(tag[1], team.id);
  assert.deepEqual(JSON.parse(tag[2]), team.members);
  assert.equal(prompt.slice(tag[0].length), 'Lead the team.');
});

test('OMP MCP access maps off, read and all to the bridge flag', () => {
  const flags = mcp => omp.prepare(spec('plan', { mcp }), ctx).args.filter(arg => arg.startsWith('--octopus-mcp'));
  assert.deepEqual(flags('off'), []);
  assert.deepEqual(flags('read'), ['--octopus-mcp=read']);
  assert.deepEqual(flags('all'), ['--octopus-mcp=all']);
  assert.equal(omp.prepare(spec('plan', { mcp: 'read' }), ctx).args[3], '--octopus-mcp=read');
});

test('OMP loads selected skill folders and turns discovery off only outside auto mode', () => {
  const dirs = [{ name: 'alpha', dir: '/skills/alpha' }, { name: 'beta', dir: '/skills/b eta' }];
  const skillArgs = skills => {
    const { args } = omp.prepare(spec('reviewer', { skills }), ctx);
    return args.slice(args.indexOf('--thinking') + 2, args.indexOf('--approval-mode'));
  };
  assert.deepEqual(skillArgs({ mode: 'pick', dirs }), ['--no-skills', '--skill', '/skills/alpha', '--skill', '/skills/b eta']);
  assert.deepEqual(skillArgs({ mode: 'auto', dirs }), ['--skill', '/skills/alpha', '--skill', '/skills/b eta']);
  assert.deepEqual(skillArgs({ mode: 'none', dirs: [] }), ['--no-skills']);
  assert.deepEqual(skillArgs({ mode: 'auto', dirs: [] }), []);
});

test('OMP models keep exact chat selectors with efforts, context and vision', () => {
  const calls = [];
  const run = (bin, args) => {
    calls.push([bin, ...args]);
    return JSON.stringify({ models: [
      { kind: 'chat', provider: 'lab', id: 'deep', selector: 'lab/deep', name: 'Deep', thinking: ['low', 'high'], contextWindow: 200000, input: ['text', 'image'] },
      { kind: 'chat', provider: 'lab', id: 'fast', selector: 'lab/fast', name: 'Fast', input: ['text'] },
      { kind: 'chat', provider: 'proxy', id: 'deep', selector: 'lab/deep-alias', name: 'Alias' },
      { kind: 'embedding', provider: 'lab', id: 'embed', selector: 'lab/embed', name: 'Embed' },
    ] });
  };
  assert.deepEqual(omp.models('/opt/homebrew/bin/omp', run), { open: false, list: [
    { id: 'lab/deep', name: 'Deep', provider: 'lab', efforts: ['low', 'high'], context: 200000, vision: true },
    { id: 'lab/fast', name: 'Fast', provider: 'lab', efforts: [], context: 0, vision: false },
  ] });
  assert.deepEqual(calls, [['/opt/homebrew/bin/omp', 'models', '--json', '--no-extensions']]);
  assert.throws(() => omp.models('omp', () => '{"models":[]}'), { message: 'No chat models available. Check your OMP sign-in.' });
});

test('OMP templates render the command line the installer writes today', async () => {
  const bin = '/opt/homebrew/bin/omp';
  const hosts = [{ model: 'lab/deep', effort: 'high' }, { model: 'lab/fast', effort: '' }, { model: 'lab/deep', effort: 'auto', mcp: true }];
  for (const role of roleIds) {
    const text = await readFile(new URL(`fixtures/templates/octopus-${role}.md`, import.meta.url), 'utf8');
    const line = text.match(/^command: (.*)$/m)[1];
    for (const host of hosts) {
      const prefix = `${quote(bin)} --no-extensions -e ${quote(`${runtime}/bridge.ts`)}${host.mcp ? ' --octopus-mcp=all' : ''}` +
        ` --model ${quote(host.model)}${host.effort ? ` --thinking ${quote(host.effort)}` : ''}`;
      const { tail, files } = omp.template(role, roles[role], host, { node: ctx.node, runtime, quote });
      assert.equal(`${quote(bin)} ${tail}`, line.replace('omp --no-extensions -e "{{BRIDGE}}"', () => prefix), `${role} ${JSON.stringify(host)}`);
      assert.deepEqual(files, []);
    }
  }
});
