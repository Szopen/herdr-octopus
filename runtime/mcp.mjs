import { execFile } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { coordinator } from './dispatch.mjs';
import { clip, runGit as guardedGit, views } from './git.mjs';

// Octopus's own tools for agents without OMP extensions. The tool names, arguments
// and limits match team.ts and bridge.ts, so every agent sees the same team.

function teamTool(team, hc) {
  const roles = [...team.members.keys()];
  const run = coordinator(team.id, team.members, hc);
  return {
    description: 'Coordinate your project team. For dispatch only assignments [{role,message}] select recipients; the top-level role is ignored. For status use role=null to list everyone. For wait and read choose one role. Never bypass approvals.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['status', 'dispatch', 'wait', 'read'] },
        role: { type: ['string', 'null'], enum: [...roles, null] },
        assignments: {
          type: ['array', 'null'],
          items: {
            type: 'object',
            properties: { role: { type: 'string', enum: roles }, message: { type: 'string' } },
            required: ['role', 'message'],
            additionalProperties: false,
          },
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    async call(args) {
      const result = await run(args);
      return typeof result === 'string' ? result : JSON.stringify(result);
    },
  };
}

function gitTool(cwd, runGit) {
  return {
    description: 'Read Git status, staged or unstaged diff, or recent commits in the working folder. No writes.',
    inputSchema: {
      type: 'object',
      properties: { view: { type: 'string', enum: Object.keys(views) } },
      required: ['view'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    async call({ view }) {
      if (!Object.hasOwn(views, view)) throw new Error('Choose one view: status, staged, diff or log.');
      return clip(await runGit(views[view], cwd));
    },
  };
}

const success = (id, result) => ({ jsonrpc: '2.0', id, result });
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
// Echo the client's version only when this server speaks it.
const versions = ['2024-11-05', '2025-03-26', '2025-06-18'];

export function createServer({ cwd, git, team, hc, runGit }) {
  const tools = new Map();
  if (team) tools.set('team', teamTool(team, hc));
  if (git) tools.set('octopus_git', gitTool(cwd, runGit));

  async function handle(message) {
    if (!message || typeof message !== 'object' || Array.isArray(message)) return failure(null, -32600, 'Invalid request');
    const { id, method, params } = message;
    // Notifications, and anything else without an ID, are never answered.
    if (id === undefined || (typeof method === 'string' && method.startsWith('notifications/'))) return null;
    if (typeof method !== 'string') return failure(id, -32600, 'Invalid request');
    if (method === 'initialize') {
      const protocolVersion = versions.includes(params?.protocolVersion) ? params.protocolVersion : '2025-06-18';
      return success(id, { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'octopus', version: '1' } });
    }
    if (method === 'ping') return success(id, {});
    if (method === 'tools/list') {
      return success(id, { tools: [...tools].map(([name, { description, inputSchema, annotations }]) =>
        ({ name, description, inputSchema, ...(annotations && { annotations }) })) });
    }
    if (method === 'tools/call') {
      const tool = tools.get(params?.name);
      if (!tool) return failure(id, -32602, `Unknown tool: ${params?.name}`);
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      try {
        return success(id, { content: [{ type: 'text', text: await tool.call(args) }] });
      } catch (error) {
        // A tool failure is a result the model can read, not a protocol error.
        return success(id, { content: [{ type: 'text', text: String(error?.message ?? error) }], isError: true });
      }
    }
    return failure(id, -32601, `Method not found: ${method}`);
  }

  return { handle };
}

// Validates the launch flags exactly as team.ts validates the roster in the system prompt.
function parseOptions(argv) {
  const values = { cwd: process.cwd(), git: false, team: null, members: null };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--git') values.git = true;
    else if (['--cwd', '--team', '--members'].includes(flag) && i + 1 < argv.length) values[flag.slice(2)] = argv[++i];
    else throw new Error(`Unknown or incomplete option: ${flag}`);
  }
  if ((values.team === null) !== (values.members === null)) throw new Error('Pass --team and --members together.');
  if (values.team === null) return { cwd: values.cwd, git: values.git, team: null };
  if (!/^[a-f0-9]{20}$/.test(values.team)) throw new Error('Invalid Octopus team id.');
  let roster;
  try {
    roster = JSON.parse(values.members);
  } catch {
    roster = null;
  }
  if (!roster || typeof roster !== 'object' || Array.isArray(roster)) throw new Error('Invalid Octopus team member.');
  const members = new Map();
  for (const [key, title] of Object.entries(roster)) {
    if (!/^[a-z][a-z0-9]{0,10}$/.test(key) || key === 'manager' || typeof title !== 'string' || !title.trim()) throw new Error('Invalid Octopus team member.');
    members.set(key, title);
  }
  if (!members.size) throw new Error('No Octopus team peers were selected.');
  return { cwd: values.cwd, git: values.git, team: { id: values.team, members } };
}

const filename = fileURLToPath(import.meta.url);

function serve(argv) {
  const { cwd, git, team } = parseOptions(argv);
  let hc = null;
  if (team) {
    const { hosts: [{ hc: executable }] } = JSON.parse(readFileSync(join(dirname(filename), 'hosts.json'), 'utf8'));
    const call = promisify(execFile);
    hc = async (...args) => (await call(executable, args, { windowsHide: true, timeout: 70000, maxBuffer: 2097152 })).stdout;
  }
  const server = createServer({ cwd, git, team, hc, runGit: guardedGit });
  // A client that closed a pipe can read no answer: stop without an error.
  const stop = () => process.exit(0);
  process.stdout.on('error', stop);
  process.stdin.on('error', stop);
  // stdout carries protocol messages only; diagnostics go to stderr.
  const send = message => process.stdout.write(JSON.stringify(message) + '\n');
  function receive(line) {
    // JSON allows a trailing \r, so CRLF line ends need nothing more.
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      send(failure(null, -32700, 'Parse error'));
      return;
    }
    // Answer each request when it is ready, so a long team wait never delays a ping.
    server.handle(message).then(reply => reply && send(reply), error => console.error(error));
  }
  // Messages end at \n only. readline also ends a line at U+2028 and U+2029,
  // which JSON.stringify leaves raw inside strings.
  const parts = [];
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    let start = 0;
    for (let end = chunk.indexOf('\n'); end >= 0; end = chunk.indexOf('\n', start)) {
      parts.push(chunk.slice(start, end));
      receive(parts.join(''));
      parts.length = 0;
      start = end + 1;
    }
    if (start < chunk.length) parts.push(chunk.slice(start));
  });
  // Pending requests still answer; the process ends when the last one has.
  process.stdin.on('end', () => receive(parts.splice(0).join('')));
}

// Compare real paths: Node resolves symbolic links in import.meta.url but not in argv.
function isScript() {
  try {
    return realpathSync(process.argv[1]) === filename;
  } catch {
    return false;
  }
}

if (isScript()) {
  try {
    serve(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
