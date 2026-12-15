import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import claude from '../runtime/agents/claude.mjs';
import { agents } from '../runtime/agents/meta.mjs';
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

const dirs = [{ name: 'alpha', dir: '/skills/alpha', file: '/skills/alpha/SKILL.md' }, { name: 'beta', dir: '/skills/b eta', file: '/skills/b eta/SKILL.md' }];

test('OMP is given the SKILL.md file of each selected skill and turns discovery off only outside auto mode', () => {
  const skillArgs = skills => {
    const { args } = omp.prepare(spec('reviewer', { skills }), ctx);
    return args.slice(args.indexOf('--thinking') + 2, args.indexOf('--approval-mode'));
  };
  assert.deepEqual(skillArgs({ mode: 'pick', dirs }), ['--no-skills', '--skill', '/skills/alpha/SKILL.md', '--skill', '/skills/b eta/SKILL.md']);
  assert.deepEqual(skillArgs({ mode: 'auto', dirs }), ['--skill', '/skills/alpha/SKILL.md', '--skill', '/skills/b eta/SKILL.md']);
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

const cc = (role, changes = {}) => spec(role, { agent: 'claude', model: 'fable', ...changes });
// Claude Code 2.1.325 switches TodoWrite off by default in favour of the task tools.
const todo = 'TodoWrite,TaskCreate,TaskGet,TaskUpdate,TaskList';
const file = (result, path) => result.files.find(f => f.path === path);
const parsed = (result, path) => JSON.parse(file(result, path).text);
const value = (args, flag) => args[args.indexOf(flag) + 1];

test('Claude Code reader with a job: argument order, MCP server, Stop hook and role text', () => {
  const result = claude.prepare(cc('reviewer', { job: 'job12345' }), ctx);
  assert.deepEqual(result.args, [
    '--model', 'fable', '--effort', 'high', '--permission-mode', 'default', '--tools', 'Read,Grep,Glob,Skill',
    '--strict-mcp-config', '--mcp-config', `${ctx.dir}/mcp.json`, '--allowedTools', 'mcp__octopus__octopus_git',
    '--append-system-prompt-file', `${ctx.dir}/role.md`, '--settings', `${ctx.dir}/settings.json`,
  ]);
  assert.deepEqual(result.env, {});
  assert.deepEqual(result.promptArgs, ['--']);
  assert.deepEqual(result.files.map(f => f.path), ['role.md', 'mcp.json', 'settings.json']);
  assert.equal(file(result, 'role.md').text, roles.reviewer.system);
  assert.deepEqual(parsed(result, 'mcp.json'), { mcpServers: { octopus: {
    command: ctx.node, args: [`${runtime}/mcp.mjs`, '--cwd', '/work/my app', '--git'],
  } } });
  const { hooks, permissions } = parsed(result, 'settings.json');
  assert.equal(permissions, undefined);
  assert.equal(hooks.Stop.length, 1);
  const [{ type, command }] = hooks.Stop[0].hooks;
  assert.equal(type, 'command');
  assert.equal(command, `'/opt/node 22/bin/node' '/Users/o'"'"'neil/Octopus Home/.herdr/octopus/report.mjs' claude job12345`);
  // A shell must split the command back into the original words.
  const words = execFileSync('/bin/sh', ['-c', `printf '%s\\n' ${command}`], { encoding: 'utf8' });
  assert.deepEqual(words.split('\n').slice(0, -1), [ctx.node, `${runtime}/report.mjs`, 'claude', 'job12345']);
});

// Command-line settings rank above project settings, and an ask rule beats an allow rule,
// so a project's own Claude Code settings cannot remove these prompts.
test('Claude Code writer asks before Edit, Write and Bash even when the project allows them', () => {
  const result = claude.prepare(cc('developer'), ctx);
  assert.equal(value(result.args, '--tools'), `Read,Grep,Glob,Edit,Write,Bash,LSP,${todo},AskUserQuestion,Skill`);
  assert.equal(value(result.args, '--settings'), `${ctx.dir}/settings.json`);
  assert.deepEqual(result.files.map(f => f.path), ['role.md', 'mcp.json', 'settings.json']);
  assert.deepEqual(parsed(result, 'settings.json'), { permissions: { ask: ['Edit', 'Write', 'Bash'] } });
  const web = claude.prepare(cc('reviewer', { tools: ['read', 'web_search'], job: 'job12345' }), ctx);
  const settings = parsed(web, 'settings.json');
  assert.deepEqual(settings.permissions, { ask: ['WebSearch', 'WebFetch'] });
  assert.equal(settings.hooks.Stop.length, 1);
});

test('Claude Code reader without a job or a tool that changes things gets no settings file', () => {
  const result = claude.prepare(cc('reviewer'), ctx);
  assert.ok(!result.args.includes('--settings'));
  assert.deepEqual(result.files.map(f => f.path), ['role.md', 'mcp.json']);
});

test('Claude Code always-ask approves nothing in advance and asks for every tool', () => {
  const result = claude.prepare(cc('developer', { approval: 'always-ask', tools: ['read', 'web_search', 'bash', 'octopus_git'] }), ctx);
  assert.ok(!result.args.includes('--allowedTools'));
  assert.equal(value(result.args, '--settings'), `${ctx.dir}/settings.json`);
  assert.deepEqual(parsed(result, 'settings.json'), { permissions: { ask: ['Read', 'WebSearch', 'WebFetch', 'Bash', 'Skill', 'mcp__octopus'] } });
});

test('Claude Code manager reaches the team through the Octopus MCP server', () => {
  const tools = [...roles.manager.tools, 'team'];
  const result = claude.prepare(cc('manager', { tools, team }), ctx);
  assert.equal(value(result.args, '--tools'), `Read,Grep,Glob,${todo},AskUserQuestion,Skill`);
  assert.equal(value(result.args, '--allowedTools'), 'mcp__octopus__octopus_git,mcp__octopus__team');
  assert.deepEqual(parsed(result, 'mcp.json').mcpServers.octopus.args, [
    `${runtime}/mcp.mjs`, '--cwd', '/work/my app', '--git', '--team', team.id, '--members', JSON.stringify(team.members),
  ]);
});

test('Claude Code MCP access: all keeps the user servers, off without Octopus tools loads no server', () => {
  assert.ok(!claude.prepare(cc('reviewer', { mcp: 'all' }), ctx).args.includes('--strict-mcp-config'));
  const result = claude.prepare(cc('reviewer', { tools: ['read', 'grep'] }), ctx);
  assert.ok(result.args.includes('--strict-mcp-config'));
  assert.ok(!result.args.includes('--mcp-config'));
  assert.ok(!result.args.includes('--allowedTools'));
  assert.deepEqual(result.files.map(f => f.path), ['role.md']);
});

test('Claude Code skills: a staged folder with one link per skill folder, and Skill only when skills are on', () => {
  const result = claude.prepare(cc('reviewer', { skills: { mode: 'auto', dirs } }), ctx);
  assert.deepEqual(result.args.slice(-2), ['--add-dir', `${ctx.dir}/skills`]);
  assert.deepEqual(result.files.filter(f => f.link), [
    { path: 'skills/.claude/skills/alpha', link: '/skills/alpha' },
    { path: 'skills/.claude/skills/beta', link: '/skills/b eta' },
  ]);
  assert.ok(value(result.args, '--tools').split(',').includes('Skill'));
  const off = claude.prepare(cc('reviewer', { skills: { mode: 'none', dirs: [] } }), ctx);
  assert.equal(value(off.args, '--tools'), 'Read,Grep,Glob');
  assert.ok(!off.args.includes('--add-dir'));
});

test('Claude Code Second Opinion and a Git-only role get exact built-in tool lists', () => {
  assert.equal(value(claude.prepare(cc('opinion'), ctx).args, '--tools'), todo);
  const git = claude.prepare(cc('reviewer', { tools: ['octopus_git'], skills: { mode: 'none', dirs: [] } }), ctx);
  assert.equal(value(git.args, '--tools'), '');
  assert.equal(value(git.args, '--allowedTools'), 'mcp__octopus__octopus_git');
});

test('Claude Code offers its aliases without running the executable', () => {
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
  assert.deepEqual(claude.models('/opt/claude', () => assert.fail('Claude Code has no catalog command.')), { open: true, list: [
    { id: 'fable', name: 'Fable', provider: 'anthropic', efforts, context: 0, vision: true },
    { id: 'opus', name: 'Opus', provider: 'anthropic', efforts, context: 0, vision: true },
    { id: 'sonnet', name: 'Sonnet', provider: 'anthropic', efforts, context: 0, vision: true },
    { id: 'haiku', name: 'Haiku', provider: 'anthropic', efforts, context: 0, vision: true },
  ] });
});

test('Claude Code templates: reviewer reads Git through a static MCP file, Second Opinion needs none', () => {
  const tctx = { node: ctx.node, runtime, quote };
  const reviewer = claude.template('reviewer', roles.reviewer, { model: 'fable', effort: 'high' }, tctx);
  assert.equal(reviewer.tail, '--model "fable" --effort "high" --permission-mode default --tools Read,Grep,Glob,Skill ' +
    `--strict-mcp-config --mcp-config ${quote(`${runtime}/static/claude-mcp.json`)} --allowedTools mcp__octopus__octopus_git`);
  assert.deepEqual(reviewer.files.map(f => f.path), ['static/claude-mcp.json']);
  assert.deepEqual(JSON.parse(reviewer.files[0].text), { mcpServers: { octopus: { command: ctx.node, args: [`${runtime}/mcp.mjs`, '--git'] } } });
  const shared = claude.template('reviewer', roles.reviewer, { model: 'opus', effort: '', mcp: true }, tctx);
  assert.equal(shared.tail, `--model "opus" --permission-mode default --tools Read,Grep,Glob,Skill --mcp-config ${quote(`${runtime}/static/claude-mcp.json`)} --allowedTools mcp__octopus__octopus_git`);
  assert.deepEqual(claude.template('opinion', roles.opinion, { model: 'opus', effort: '' }, tctx),
    { tail: `--model "opus" --permission-mode default --tools ${todo} --strict-mcp-config`, files: [] });
});

// Templates have no session folder, so one static file asks before every tool a session with approval 'write'
// asks before. Asking about a tool the role does not have changes nothing.
test('Claude Code templates keep the approval prompts of roles that change things, even when the project allows them', () => {
  const tctx = { node: ctx.node, runtime, quote };
  const mcp = `--mcp-config ${quote(`${runtime}/static/claude-mcp.json`)} --allowedTools mcp__octopus__octopus_git`;
  const settings = `--settings ${quote(`${runtime}/static/claude-settings.json`)}`;
  const developer = claude.template('developer', roles.developer, { model: 'fable', effort: 'high' }, tctx);
  assert.equal(developer.tail, `--model "fable" --effort "high" --permission-mode default ` +
    `--tools Read,Grep,Glob,Edit,Write,Bash,LSP,${todo},AskUserQuestion,Skill --strict-mcp-config ${mcp} ${settings}`);
  const lead = claude.template('lead', roles.lead, { model: 'opus', effort: '', mcp: true }, tctx);
  assert.equal(lead.tail, `--model "opus" --permission-mode default --tools Read,Grep,Glob,Bash,${todo},AskUserQuestion,Skill ${mcp} ${settings}`);
  for (const result of [developer, lead]) {
    assert.deepEqual(result.files.map(f => f.path), ['static/claude-mcp.json', 'static/claude-settings.json']);
  }
  assert.equal(file(lead, 'static/claude-settings.json').text, file(developer, 'static/claude-settings.json').text);
  const { ask } = parsed(developer, 'static/claude-settings.json').permissions;
  assert.deepEqual(parsed(developer, 'static/claude-settings.json'), { permissions: { ask: ['Edit', 'Write', 'Bash', 'WebFetch', 'WebSearch'] } });
  // The same tools a session asks before when it has every Claude Code tool.
  const every = claude.prepare(cc('developer', { tools: [...agents.claude.tools] }), ctx);
  assert.deepEqual([...ask].sort(), [...parsed(every, 'settings.json').permissions.ask].sort());
  for (const role of ['reviewer', 'opinion']) {
    const { tail, files } = claude.template(role, roles[role], { model: 'opus', effort: '' }, tctx);
    assert.ok(!tail.includes('--settings'), role);
    assert.ok(!files.some(f => f.path === 'static/claude-settings.json'), role);
  }
});
