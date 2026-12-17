import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rewrite } from '../runtime/wand.mjs';

const result = (stdout, status = 0, stderr = '') => ({ status, stdout, stderr });
function fixture(t, agent, fields = {}) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'octopus-wand-test-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const bin = path.join(base, agent);
  fs.writeFileSync(path.join(base, 'hosts.json'), JSON.stringify({ hosts: [{ agents: { [agent]: { bin } } }] }));
  const request = JSON.stringify({ agent, model: agent === 'omp' ? 'x/model' : 'claude-exact-id', effort: 'low',
    kind: 'step', limit: 100, text: 'Vérifier ${status} et noter les écarts.', ...fields });
  return run => rewrite(request, { base, run });
}

test('OMP refuses versions that can start MCP with --no-tools', t => {
  const wand = fixture(t, 'omp');
  assert.throws(() => wand((_, args) => {
    if (args[0] === '--version') return result('19.1.0');
    assert.fail('A non-isolated process was about to start.');
  }), /19\.2\.0 or newer/);
});

test('OMP does not send a draft to a similarly named model when the exact model disappears', t => {
  const wand = fixture(t, 'omp');
  assert.throws(() => wand((_, args) => {
    if (args[0] === '--version') return result('19.2.0');
    if (args[0] === 'models') return result(JSON.stringify({ models: [
      { kind: 'chat', provider: 'x', id: 'model-latest', selector: 'x/model-latest' },
      { kind: 'chat', provider: 'y', id: 'model', selector: 'y/model' },
    ] }));
    assert.fail('The draft would be sent to a different model.');
  }), /selected OMP model is unavailable/);
});

test('Claude rewrites multiline Unicode text, and the temporary workspace is removed', t => {
  const wand = fixture(t, 'claude');
  let work;
  const expected = 'Vérifier ${status}.\nNoter les écarts.';
  const reply = wand((_, args, { cwd }) => {
    if (args[0] === '--version') return result('2.1.286 (Claude Code)');
    work = cwd;
    assert.deepEqual(fs.readdirSync(work), []);
    return result(JSON.stringify({ is_error: false, result: '```json\n' + JSON.stringify({ text: expected }) + '\n```' }));
  });
  assert.deepEqual(reply, { text: expected });
  assert.equal(fs.existsSync(work), false);
});

test('Claude failures and oversized suggestions are never returned as field text', t => {
  const wand = fixture(t, 'claude', { limit: 50 });
  const respond = payload => (_, args) => result(args[0] === '--version' ? '2.1.296' : JSON.stringify(payload));
  assert.throws(() => wand(respond({ is_error: true, result: 'Not logged in: hidden diagnostic' })),
    { message: 'Claude Code needs ANTHROPIC_API_KEY or configured cloud-provider credentials on this host. Isolated rewrites cannot use subscription login.' });
  assert.throws(() => wand(respond({ is_error: false, result: JSON.stringify({ text: 'α'.repeat(51) }) })), /exceeded 50 characters/);
});
