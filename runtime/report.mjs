import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Where each agent's turn-complete hook payload carries the final answer.
// OMP is not listed: bridge.ts writes its reports from inside the agent.
const finalText = {
  claude: payload => payload.last_assistant_message,
};

// When each agent's hook fires although the turn is not over. Claude Code stops with
// background_tasks while background work still runs; its text is only an interim note.
const pauses = {
  claude: payload => Array.isArray(payload.background_tasks) && payload.background_tasks.length > 0,
};

const validJob = job => typeof job === 'string' && /^[a-z0-9]{8,32}$/.test(job);

export function extract(agent, payload) {
  if (!Object.hasOwn(finalText, agent) || !payload || typeof payload !== 'object') return '';
  const text = finalText[agent](payload);
  return typeof text === 'string' ? text.trim() : '';
}

export function isProvisional(agent, payload) {
  if (!Object.hasOwn(pauses, agent) || !payload || typeof payload !== 'object') return false;
  return pauses[agent](payload) === true;
}

// Never end on the first half of a surrogate pair.
const cut = (text, max) => text.slice(0, /[\ud800-\udbff]/.test(text[max - 1]) ? max - 1 : max);

function replaceable(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8')).provisional === true;
  } catch {
    return false;
  }
}

// Same file, cap and atomic write as bridge.ts. A final report is written once and never
// replaced; a provisional one gives way to any later report of the same job.
export function save(dir, job, text, { provisional = false } = {}) {
  if (!validJob(job) || typeof text !== 'string' || !text.trim()) return false;
  const file = join(dir, `${job}.json`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(file) && !replaceable(file)) return false;
  const tmp = join(dir, `${job}.${process.pid}.tmp`);
  const report = { job, text: text.length > 5000 ? cut(text, 5000) + '\n[See terminal for the rest.]' : text };
  if (provisional) report.provisional = true;
  writeFileSync(tmp, JSON.stringify(report), { mode: 0o600 });
  renameSync(tmp, file);
  return true;
}

// Claude Code hides a hook's stderr, so failures also go to a log beside the reports.
function logFailure(dir, agent, job, message) {
  const field = value => String(value ?? '-').replace(/[\x00-\x1f\x7f]+/g, ' ').slice(0, 1000) || '-';
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    appendFileSync(join(dir, 'hook-errors.log'), `${new Date().toISOString()} ${field(agent)} ${field(job)} ${field(message)}\n`, { mode: 0o600 });
  } catch { /* Nothing else can record it. */ }
}

const filename = fileURLToPath(import.meta.url);

// Compare real paths: Node resolves symbolic links in import.meta.url but not in argv.
function isScript() {
  try {
    return realpathSync(process.argv[1]) === filename;
  } catch {
    return false;
  }
}

if (isScript()) {
  // Exit 0 whatever happens, so a failed report never holds up the agent.
  const [agent, job] = process.argv.slice(2);
  const reports = join(dirname(filename), 'reports');
  try {
    // Read the payload first, so the agent never writes into a closed pipe.
    let input = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) input += chunk;
    if (!Object.hasOwn(finalText, agent)) throw new Error(`Unknown agent: ${agent}`);
    if (!validJob(job)) throw new Error('Invalid job ID.');
    const payload = JSON.parse(input);
    save(reports, job, extract(agent, payload), { provisional: isProvisional(agent, payload) });
  } catch (error) {
    console.error(`Octopus report: ${error.message}`);
    logFailure(reports, agent, job, error.message);
  }
}
