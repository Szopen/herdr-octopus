import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { agents, agentIds, agentOf, agentTitle, normalizeTools, validModel, validEffort, parseVersion, compareVersions } from '../runtime/agents/meta.mjs';
import { roles, roleIds } from '../runtime/roles.mjs';

const source = path => readFileSync(new URL(path, import.meta.url), 'utf8');

test('meta.mjs imports nothing, so the installer can copy it into each mod', () => {
  assert.doesNotMatch(source('../runtime/agents/meta.mjs'), /^\s*import\b|\bimport\(|\brequire\(/m);
});

test('the registry lists OMP and Claude Code and rejects any other agent', () => {
  assert.deepEqual(agentIds, ['omp', 'claude']);
  for (const id of agentIds) assert.equal(agentOf(id), agents[id]);
  assert.deepEqual(agentIds.map(id => agents[id].id), agentIds);
  for (const id of ['codex', 'toString', '', undefined]) assert.throws(() => agentOf(id), { message: `Unknown agent: ${id}` });
  assert.equal(agentTitle('omp'), 'OMP');
  assert.equal(agentTitle('claude'), 'Claude Code');
  assert.equal(agentTitle('gemini'), 'gemini');
  assert.deepEqual(agents.omp.tools, ['read', 'grep', 'glob', 'octopus_git', 'todo', 'ask', 'web_search', 'team', 'lsp', 'edit', 'write', 'bash', 'ast_edit']);
  assert.deepEqual(agents.claude.tools, agents.omp.tools.filter(key => key !== 'ast_edit'));
  assert.deepEqual(agents.claude.mcp, ['off', 'all']);
  assert.deepEqual(agents.claude.skills, ['auto', 'none']);
  assert.equal(agents.omp.efforts, null);
  assert.equal(agents.claude.openModels, true);
});

test('plain launch arguments use each agent’s own effort flag', () => {
  assert.deepEqual(agents.omp.plain({ model: 'lab/fast', effort: 'high' }), ['--model', 'lab/fast', '--thinking', 'high']);
  assert.deepEqual(agents.omp.plain({ model: 'lab/fast', effort: '' }), ['--model', 'lab/fast']);
  assert.deepEqual(agents.claude.plain({ model: 'opus', effort: 'xhigh' }), ['--model', 'opus', '--effort', 'xhigh']);
  assert.deepEqual(agents.claude.plain({ model: 'opus' }), ['--model', 'opus']);
});

test('tools the agent lacks are dropped without reordering the rest', () => {
  assert.deepEqual(normalizeTools('claude', ['bash', 'ast_edit', 'read', 'team']), ['bash', 'read', 'team']);
  assert.deepEqual(normalizeTools('omp', ['ast_edit', 'read']), ['ast_edit', 'read']);
  assert.deepEqual(normalizeTools('claude', ['shell', 'read']), ['read']);
  assert.throws(() => normalizeTools('codex', ['read']), /Unknown agent: codex/);
});

test('model IDs follow each agent’s pattern and must be strings', () => {
  for (const model of ['lab/fast', 'openai/gpt-5.1-codex', 'anthropic/claude-opus-4-1', '0lab/x']) assert.equal(validModel('omp', model), true, model);
  for (const model of ['fast', 'lab/', '/fast', 'lab/fa st', 'lab/a,b', '', undefined]) assert.equal(validModel('omp', model), false, String(model));
  for (const model of ['opus', 'claude-fable-5-2', 'sonnet[1m]', 'claude-opus-4.1', 'a'.repeat(80)]) assert.equal(validModel('claude', model), true, model);
  for (const model of ['-opus', 'opus 4', 'opus,haiku', '', 42, null]) assert.equal(validModel('claude', model), false, String(model));
  assert.throws(() => validModel('codex', 'x'), /Unknown agent/);
});

// Claude Code takes provider model IDs too: Bedrock, Vertex and inference profile ARNs.
test('Claude Code accepts Bedrock and Vertex model IDs up to 120 characters', () => {
  for (const model of ['us.anthropic.claude-sonnet-4-5-20250929-v1:0', 'claude-sonnet-4-5@20250929', 'lab/opus',
    'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/a1b2c3', 'a'.repeat(120)]) {
    assert.equal(validModel('claude', model), true, model);
  }
  for (const model of ['a'.repeat(121), ':opus', '@20250929', '/opus', 'opus\n', 'opus\0']) assert.equal(validModel('claude', model), false, model);
});

// A model ID becomes a command-line argument, so it must never look like an option.
test('no agent accepts a model that starts with anything but a letter or digit', () => {
  for (const model of ['-x/--y', '--model/x', '.lab/x', '_lab/x']) assert.equal(validModel('omp', model), false, model);
  for (const model of ['-opus', '--help', '.opus', '_opus', '[1m]']) assert.equal(validModel('claude', model), false, model);
});

test('an effort is lowercase letters or nothing for every agent, before any list is checked', () => {
  for (const effort of ['--help', '-x', 'x\ny', 'High', 'x-high', ' high', 'high ', 'é']) {
    assert.equal(validEffort('omp', effort), false, effort);
    assert.equal(validEffort('omp', effort, [effort]), false, effort);
    assert.equal(validEffort('claude', effort, [effort]), false, effort);
  }
  // OMP has no list of its own, so any word passes until the catalog says otherwise.
  assert.equal(validEffort('omp', 'minimal'), true);
});

test('agent facts: approvals, the auto effort, approval of MCP tools and skill names', () => {
  assert.deepEqual(agents.omp.approvals, ['write', 'always-ask']);
  assert.deepEqual(agents.claude.approvals, ['write', 'always-ask']);
  assert.deepEqual([agents.omp.autoEffort, agents.claude.autoEffort], [true, false]);
  // OMP's always-ask also asks before tools from the user's own MCP servers; Claude Code's cannot.
  assert.deepEqual([agents.omp.askCoversMcp, agents.claude.askCoversMcp], [true, false]);
  // Claude Code links each skill folder under its name; OMP is given each SKILL.md file.
  assert.deepEqual([agents.omp.skillsByName, agents.claude.skillsByName], [false, true]);
  // The auto effort comes from the agent's entry, not from its ID.
  agents.claude.autoEffort = true;
  try {
    assert.equal(validEffort('claude', 'auto'), true);
  } finally {
    agents.claude.autoEffort = false;
  }
});

test('an effort is checked against the model’s list, then the agent’s list, or accepted when neither exists', () => {
  assert.equal(validEffort('omp', ''), true);
  assert.equal(validEffort('claude', ''), true);
  assert.equal(validEffort('omp', 'high'), true);
  assert.equal(validEffort('omp', 'high', ['low', 'high']), true);
  assert.equal(validEffort('omp', 'xhigh', ['low', 'high']), false);
  assert.equal(validEffort('omp', 'auto', ['low']), true);
  assert.equal(validEffort('omp', 'auto', []), true);
  assert.equal(validEffort('claude', 'auto'), false);
  assert.equal(validEffort('claude', 'max'), true);
  assert.equal(validEffort('claude', 'ultra'), false);
  assert.equal(validEffort('claude', 'max', ['low', 'medium']), false);
  assert.equal(validEffort('claude', 'medium', null), true);
  assert.equal(validEffort('claude', 'ultra', null), false);
  assert.equal(validEffort('omp', undefined), false);
  assert.equal(validEffort('claude', 3), false);
});

test('versions are read from free text and compared numerically', () => {
  assert.equal(parseVersion('2.1.325 (Claude Code)'), '2.1.325');
  assert.equal(parseVersion('omp/19.6.1 darwin-arm64 node-v24.6.0\n'), '19.6.1');
  assert.equal(parseVersion('v19.10.0-beta.2'), '19.10.0');
  for (const text of ['version 2.1', '', undefined, null, 42]) assert.equal(parseVersion(text), null);
  assert.equal(compareVersions('19.6.1', '19.0.0'), 1);
  assert.equal(compareVersions('19.10.0', '19.9.0'), 1);
  assert.equal(compareVersions('2.0.9', '2.1.0'), -1);
  assert.equal(compareVersions('2.1.0', '2.1.0'), 0);
  assert.equal(compareVersions('2.1', '2.1.0'), 0);
  assert.equal(compareVersions('2.1.0.1', '2.1.0'), 1);
});

// Golden copies of the templates that roles.mjs replaces. Never read templates/ here.
const fixtures = new URL('fixtures/templates/', import.meta.url);
function template(role) {
  const text = readFileSync(new URL(`octopus-${role}.md`, fixtures), 'utf8').replace(/\r\n/g, '\n');
  const [, head, body] = text.match(/^---\n([\s\S]+?)\n---\n([\s\S]*)$/);
  const command = head.match(/^command: (.*)$/m)[1];
  return {
    description: head.match(/^description: (.*)$/m)[1],
    tools: command.match(/--tools ([\w,]+)/)[1].split(','),
    approval: command.includes('--approval-mode write'),
    context: !command.includes('--no-context-files'),
    system: body.replace(/\n$/, ''),
  };
}
const builtIn = ['manager', 'designer', 'developer', 'reviewer', 'plan', 'test', 'opinion', 'lead'];

test('roles.mjs imports nothing and lists the eight built-in roles in order', () => {
  assert.doesNotMatch(source('../runtime/roles.mjs'), /^\s*import\b|\bimport\(|\brequire\(/m);
  assert.deepEqual(roleIds, builtIn);
  assert.deepEqual(readdirSync(fixtures).sort(), builtIn.map(role => `octopus-${role}.md`).sort());
});

for (const role of builtIn) {
  test(`the ${role} defaults match its original template field by field`, () => {
    const expected = template(role);
    assert.deepEqual(Object.keys(roles[role]), ['description', 'tools', 'approval', 'context', 'system']);
    for (const field of Object.keys(expected)) assert.deepEqual(roles[role][field], expected[field], field);
  });
}

test('only Developer and Lead ask before writing, and only Second Opinion runs without context', () => {
  assert.deepEqual(roleIds.filter(role => roles[role].approval), ['developer', 'lead']);
  assert.deepEqual(roleIds.filter(role => !roles[role].context), ['opinion']);
  for (const role of roleIds) assert.deepEqual(normalizeTools('omp', roles[role].tools), roles[role].tools, role);
});

test('role defaults are shared, so callers cannot change them', () => {
  assert.ok(Object.isFrozen(roles));
  for (const role of roleIds) {
    assert.ok(Object.isFrozen(roles[role]), role);
    assert.throws(() => roles[role].tools.push('team'), TypeError);
  }
  assert.deepEqual(roles.manager.tools, ['read', 'grep', 'glob', 'octopus_git', 'todo', 'ask']);
});
