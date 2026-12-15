import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extract, save } from '../runtime/report.mjs';

const dir = mkdtempSync(join(tmpdir(), 'octopus reports '));
after(() => rmSync(dir, { recursive: true, force: true }));
let count = 0;
const fresh = () => join(dir, String(++count));
const job = 'a1b2c3d4e5';
// The Stop hook payload of Claude Code 2.1, trimmed to the fields Octopus reads.
const stop = text => ({ session_id: 'x', hook_event_name: 'Stop', stop_hook_active: false, last_assistant_message: text });

test('the final text of a Claude Code turn comes from last_assistant_message', () => {
  assert.equal(extract('claude', stop('Review done.\nNo issues.')), 'Review done.\nNo issues.');
  assert.equal(extract('claude', stop('  Padded.\n')), 'Padded.');
  for (const payload of [stop(''), stop(' \n '), stop(42), stop(null), {}, null, 'text', []]) {
    assert.equal(extract('claude', payload), '');
  }
});

test('an agent without a report hook gives no text', () => {
  for (const agent of ['omp', 'codex', 'constructor', '__proto__', undefined]) {
    assert.equal(extract(agent, stop('Done.')), '');
  }
});

test('a report holds exactly the job and its text, which is what collect() reads', () => {
  const reports = fresh();
  assert.equal(save(reports, job, 'All checks pass.'), true);
  const file = join(reports, `${job}.json`);
  assert.equal(readFileSync(file, 'utf8'), JSON.stringify({ job, text: 'All checks pass.' }));
  assert.deepEqual(readdirSync(reports), [`${job}.json`]);
  if (process.platform !== 'win32') {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(reports).mode & 0o777, 0o700);
  }
});

test('long text is cut at 5,000 characters and points to the terminal', () => {
  const reports = fresh();
  assert.equal(save(reports, 'exact5000', 'x'.repeat(5000)), true);
  assert.equal(JSON.parse(readFileSync(join(reports, 'exact5000.json'), 'utf8')).text, 'x'.repeat(5000));
  assert.equal(save(reports, 'over5000', 'y'.repeat(5001)), true);
  assert.equal(JSON.parse(readFileSync(join(reports, 'over5000.json'), 'utf8')).text, 'y'.repeat(5000) + '\n[See terminal for the rest.]');
});

test('only the first turn of a job writes its report', () => {
  const reports = fresh();
  assert.equal(save(reports, job, 'First answer.'), true);
  assert.equal(save(reports, job, 'A later follow-up.'), false);
  assert.equal(JSON.parse(readFileSync(join(reports, `${job}.json`), 'utf8')).text, 'First answer.');
});

test('empty text or an invalid job ID writes nothing', () => {
  const reports = fresh();
  for (const text of ['', ' \n', undefined]) assert.equal(save(reports, job, text), false);
  // undefined must not pass as the nine letters 'undefined'.
  for (const id of ['short', 'ABCDEFGH12', '../../outside', 'a'.repeat(33), 'job id 123', undefined, null, 123456789]) {
    assert.equal(save(reports, id, 'Text.'), false, String(id));
  }
  assert.equal(existsSync(reports), false);
});

// The script saves into reports/ beside itself, so run a copy. On macOS the temporary
// folder is reached through a symbolic link, which the script check must accept.
test('the hook script saves the first report and exits 0 even on bad input', () => {
  const home = fresh();
  mkdirSync(home);
  const script = join(home, 'report.mjs');
  copyFileSync(new URL('../runtime/report.mjs', import.meta.url), script);
  const hook = (input, ...args) => spawnSync(process.execPath, [script, ...args], { input, encoding: 'utf8', timeout: 10000 });
  for (const [input, args] of [['not json', ['claude', job]], [JSON.stringify(stop('Done.')), ['omp', job]],
    [JSON.stringify(stop('Done.')), ['claude', 'BAD']], ['', []]]) {
    const run = hook(input, ...args);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, '');
  }
  assert.equal(existsSync(join(home, 'reports')), false);
  for (const text of ['Done.', 'Changed my mind.']) assert.equal(hook(JSON.stringify(stop(text)), 'claude', job).status, 0);
  assert.deepEqual(JSON.parse(readFileSync(join(home, 'reports', `${job}.json`), 'utf8')), { job, text: 'Done.' });
});
