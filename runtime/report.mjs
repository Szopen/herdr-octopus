import { existsSync, mkdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Where each agent's turn-complete hook payload carries the final answer.
// OMP is not listed: bridge.ts writes its reports from inside the agent.
const finalText = {
  claude: payload => payload.last_assistant_message,
};

export function extract(agent, payload) {
  if (!Object.hasOwn(finalText, agent) || !payload || typeof payload !== 'object') return '';
  const text = finalText[agent](payload);
  return typeof text === 'string' ? text.trim() : '';
}

// Same file, cap and atomic write as bridge.ts. A later turn never replaces the first report.
export function save(dir, job, text) {
  if (typeof job !== 'string' || !/^[a-z0-9]{8,32}$/.test(job) || typeof text !== 'string' || !text.trim()) return false;
  const file = join(dir, `${job}.json`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (existsSync(file)) return false;
  const tmp = join(dir, `${job}.${process.pid}.tmp`);
  writeFileSync(tmp, JSON.stringify({ job, text: text.length > 5000 ? text.slice(0, 5000) + '\n[See terminal for the rest.]' : text }), { mode: 0o600 });
  renameSync(tmp, file);
  return true;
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
  try {
    const [agent, job] = process.argv.slice(2);
    let input = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) input += chunk;
    save(join(dirname(filename), 'reports'), job, extract(agent, JSON.parse(input)));
  } catch (error) {
    console.error(`Octopus report: ${error.message}`);
  }
}
