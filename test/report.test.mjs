import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extract, isProvisional, save } from '../runtime/report.mjs';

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

test('the cut never leaves half of a character that needs two code units', () => {
  const reports = fresh();
  assert.equal(save(reports, job, 'x'.repeat(4999) + '😀 tail'), true);
  assert.equal(JSON.parse(readFileSync(join(reports, `${job}.json`), 'utf8')).text, 'x'.repeat(4999) + '\n[See terminal for the rest.]');
  assert.equal(save(reports, 'pair5000', 'x'.repeat(4998) + '😀 tail'), true);
  assert.equal(JSON.parse(readFileSync(join(reports, 'pair5000.json'), 'utf8')).text, 'x'.repeat(4998) + '😀\n[See terminal for the rest.]');
});

test('only the first turn of a job writes its report', () => {
  const reports = fresh();
  assert.equal(save(reports, job, 'First answer.'), true);
  assert.equal(save(reports, job, 'A later follow-up.'), false);
  assert.equal(JSON.parse(readFileSync(join(reports, `${job}.json`), 'utf8')).text, 'First answer.');
});

test('a Claude Code turn that only pauses for background work is provisional', () => {
  assert.equal(isProvisional('claude', { ...stop('Waiting for the build.'), background_tasks: [{ id: 'b1', type: 'bash' }] }), true);
  for (const payload of [stop('Done.'), { ...stop('Done.'), background_tasks: [] }, { ...stop('Done.'), background_tasks: 'b1' }, null, 'text', []]) {
    assert.equal(isProvisional('claude', payload), false, JSON.stringify(payload));
  }
  for (const agent of ['omp', 'constructor', '__proto__', undefined]) {
    assert.equal(isProvisional(agent, { background_tasks: [{ id: 'b1' }] }), false, String(agent));
  }
});

test('a provisional report gives way to any later report; a final one is never replaced', () => {
  const reports = fresh();
  const read = () => JSON.parse(readFileSync(join(reports, `${job}.json`), 'utf8'));
  assert.equal(save(reports, job, 'Waiting for the tests.', { provisional: true }), true);
  assert.deepEqual(read(), { job, text: 'Waiting for the tests.', provisional: true });
  assert.equal(save(reports, job, 'Still waiting.', { provisional: true }), true);
  assert.deepEqual(read(), { job, text: 'Still waiting.', provisional: true });
  assert.equal(save(reports, job, 'All tests pass.'), true);
  assert.deepEqual(read(), { job, text: 'All tests pass.' });
  assert.equal(save(reports, job, 'A later pause.', { provisional: true }), false);
  assert.equal(save(reports, job, 'A later answer.'), false);
  assert.deepEqual(read(), { job, text: 'All tests pass.' });
  assert.deepEqual(readdirSync(reports), [`${job}.json`]);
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
function copyScript() {
  const home = fresh();
  mkdirSync(home);
  const script = join(home, 'report.mjs');
  copyFileSync(new URL('../runtime/report.mjs', import.meta.url), script);
  const hook = (input, ...args) => spawnSync(process.execPath, [script, ...args], { input, encoding: 'utf8', timeout: 10000 });
  return { home, reports: join(home, 'reports'), hook };
}
const report = (reports, id = job) => JSON.parse(readFileSync(join(reports, `${id}.json`), 'utf8'));
const logged = reports => readFileSync(join(reports, 'hook-errors.log'), 'utf8').split('\n').slice(0, -1);

test('the hook script saves the first report and exits 0 even on bad input', () => {
  const { reports, hook } = copyScript();
  for (const [input, args] of [['not json', ['claude', job]], [JSON.stringify(stop('Done.')), ['omp', job]],
    [JSON.stringify(stop('Done.')), ['claude', 'BAD']], ['', []]]) {
    const run = hook(input, ...args);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout, '');
  }
  assert.deepEqual(readdirSync(reports), ['hook-errors.log']);
  for (const text of ['Done.', 'Changed my mind.']) assert.equal(hook(JSON.stringify(stop(text)), 'claude', job).status, 0);
  assert.deepEqual(report(reports), { job, text: 'Done.' });
});

// Claude Code hides a hook's stderr, so a failed report must leave a trace on disk.
test('each failure of the hook script adds one line to reports/hook-errors.log', () => {
  const { reports, hook } = copyScript();
  for (const [input, args] of [['not json', ['claude', job]], [JSON.stringify(stop('Done.')), ['omp', job]],
    [JSON.stringify(stop('Done.')), ['claude', 'bad\njob']], ['', []]]) {
    assert.equal(hook(input, ...args).status, 0);
  }
  const lines = logged(reports);
  assert.equal(lines.length, 4);
  const time = '\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z';
  assert.match(lines[0], new RegExp(`^${time} claude ${job} .*JSON`));
  assert.match(lines[1], new RegExp(`^${time} omp ${job} Unknown agent: omp$`));
  assert.match(lines[2], new RegExp(`^${time} claude bad job Invalid job ID\\.$`));
  assert.match(lines[3], new RegExp(`^${time} - - Unknown agent: undefined$`));
  if (process.platform !== 'win32') assert.equal(statSync(join(reports, 'hook-errors.log')).mode & 0o777, 0o600);
  // Nothing to report is not a failure.
  assert.equal(hook(JSON.stringify(stop('')), 'claude', job).status, 0);
  assert.equal(logged(reports).length, 4);
});

test('the hook script exits 0 when it can write neither the report nor the log', () => {
  const { reports, hook } = copyScript();
  writeFileSync(reports, 'not a folder');
  const run = hook(JSON.stringify(stop('Done.')), 'claude', job);
  assert.equal(run.status, 0);
  assert.match(run.stderr, /^Octopus report: /);
  assert.equal(readFileSync(reports, 'utf8'), 'not a folder');
});

test('the hook script reads a payload larger than one pipe chunk', () => {
  const { reports, hook } = copyScript();
  const payload = JSON.stringify({ ...stop('Done after a long session.'), transcript: 'x'.repeat(300000) });
  assert.equal(hook(payload, 'claude', job).status, 0);
  assert.deepEqual(report(reports), { job, text: 'Done after a long session.' });
});

test('the hook script keeps a pause provisional until the turn really ends', () => {
  const { reports, hook } = copyScript();
  const pause = text => JSON.stringify({ ...stop(text), background_tasks: [{ id: 'b1', type: 'bash', status: 'running' }] });
  assert.equal(hook(pause('Waiting for the build.'), 'claude', job).status, 0);
  assert.deepEqual(report(reports), { job, text: 'Waiting for the build.', provisional: true });
  assert.equal(hook(pause('Build still running.'), 'claude', job).status, 0);
  assert.deepEqual(report(reports), { job, text: 'Build still running.', provisional: true });
  assert.equal(hook(JSON.stringify(stop('Build passed.')), 'claude', job).status, 0);
  assert.deepEqual(report(reports), { job, text: 'Build passed.' });
  assert.equal(hook(pause('A later pause.'), 'claude', job).status, 0);
  assert.equal(hook(JSON.stringify(stop('A follow-up.')), 'claude', job).status, 0);
  assert.deepEqual(report(reports), { job, text: 'Build passed.' });
});
