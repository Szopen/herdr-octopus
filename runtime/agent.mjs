import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adapters } from './agents/index.mjs';
import { agentIds, agentOf, agents, compareVersions, parseVersion, validEffort, validModel } from './agents/meta.mjs';

const filename = fileURLToPath(import.meta.url);
const execute = (bin, args, { cwd, timeout = 20000 } = {}) => execFileSync(bin, args,
  { cwd, timeout, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

export async function main(args, options = {}) {
  const base = options.base ?? path.dirname(filename);
  const config = options.config ?? JSON.parse(fs.readFileSync(path.join(base, 'hosts.json'), 'utf8'));
  const run = options.run ?? execute;
  const now = options.now ?? Date.now;
  const host = config.hosts[0];
  const [action, value] = args;
  if (action === 'detect' && args.length === 1) return detect(host, run);
  if (action === 'models' && args.length === 2) return models(host, value, run);
  if (action === 'skills' && args.length <= 2) return discover(host.home, path.resolve(value ?? process.cwd()));
  if (action === 'prepare' && args.length === 2) return prepare(request(value), { base, host, run, now });
  throw new Error('Usage: agent.mjs detect | models <agent> | skills [cwd] | prepare <spec JSON>');
}

function installed(host, id) {
  const { title } = agentOf(id);
  const bin = host.agents?.[id]?.bin;
  if (!bin) throw new Error(`${title} is not installed on this machine. Install it and run the Octopus installer again.`);
  return bin;
}

function detect(host, run) {
  const result = {};
  for (const [id, { bin }] of Object.entries(host.agents ?? {})) {
    const { min } = agentOf(id);
    let version = null;
    try {
      version = parseVersion(run(bin, ['--version'], { timeout: 10000 }));
    } catch { /* An executable that fails is reported, not fatal. */ }
    result[id] = { bin, version, min, ok: version !== null && compareVersions(version, min) >= 0 };
  }
  return { agents: result };
}

function models(host, id, run) {
  const bin = installed(host, id);
  return adapters[id].models(bin, (file, args) => run(file, args, { timeout: 18000 }));
}

const roots = {
  '.': ['.omp/skills', '.agents/skills', '.claude/skills', '.codex/skills'],
  '~': ['.omp/agent/skills', '.agents/skills', '.claude/skills', '.codex/skills'],
};

// Same roots, IDs, depth and de-duplication as the discovery script the mod ran before adapters.
function discover(home, cwd) {
  const list = [], seen = new Set();
  function scan(dir, key, depth) {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.') || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
      const folder = path.join(dir, entry.name), id = `${key}/${entry.name}`, file = path.join(folder, 'SKILL.md');
      if (fs.existsSync(file)) {
        const real = fs.realpathSync(file);
        if (seen.has(real)) continue;
        seen.add(real);
        list.push({ id, name: entry.name, file, dir: folder });
      } else if (depth && entry.isDirectory()) scan(folder, id, depth - 1);
    }
  }
  for (const [dir, base] of [[cwd, '.'], [home, '~']]) {
    for (const rel of roots[base]) scan(path.join(dir, rel), `${base}/${rel}`, 3);
  }
  return list.sort((a, b) => a.name.localeCompare(b.name));
}

const known = field => new Set(agentIds.flatMap(id => agents[id][field]));
const toolKeys = known('tools'), approvals = known('approvals'), mcpModes = known('mcp'), skillModes = known('skills');
const text = value => typeof value === 'string';
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const invalid = field => new Error(`Invalid launch request: ${field}.`);

function request(json) {
  let spec = null;
  try {
    spec = JSON.parse(json);
  } catch { /* Reported below. */ }
  if (!record(spec)) throw invalid('spec');
  return spec;
}

function validTeam(team) {
  if (!record(team) || !text(team.id) || !/^[a-f0-9]{20}$/.test(team.id) || !record(team.members)) return false;
  const members = Object.entries(team.members);
  return members.length > 0 && members.every(([key, title]) =>
    /^[a-z][a-z0-9]{0,10}$/.test(key) && key !== 'manager' && text(title) && title.trim() !== '');
}

// A value no agent knows is a bad request; a value another agent supports gets the reason.
function validate(spec) {
  const entry = agentOf(spec.agent);
  const { title } = entry;
  const check = (ok, field) => { if (!ok) throw invalid(field); };
  check(text(spec.session) && /^[a-z0-9]{8,40}$/.test(spec.session), 'session');
  check(text(spec.model) && validModel(spec.agent, spec.model), 'model');
  check(text(spec.effort) && validEffort(spec.agent, spec.effort), 'effort');
  check(text(spec.cwd) && path.isAbsolute(spec.cwd) && !spec.cwd.includes('\0'), 'cwd');
  check(text(spec.role), 'role');
  check(text(spec.system) && spec.system.length >= 1 && spec.system.length <= 12000, 'system');
  const { tools, skills } = spec;
  check(Array.isArray(tools) && tools.length > 0 && new Set(tools).size === tools.length && tools.every(key => toolKeys.has(key)), 'tools');
  const missing = tools.find(key => !entry.tools.includes(key));
  if (missing) throw new Error(`${title} has no ${missing} tool.`);
  check(approvals.has(spec.approval), 'approval');
  if (!entry.approvals.includes(spec.approval)) throw new Error(`${title} cannot ask for approval on every tool.`);
  check(mcpModes.has(spec.mcp), 'mcp');
  if (!entry.mcp.includes(spec.mcp)) throw new Error(`${title} cannot limit MCP servers to read-only tools.`);
  if (spec.approval === 'always-ask' && spec.mcp !== 'off' && !entry.askCoversMcp) {
    throw new Error(`${title} cannot ask for approval on tools from your own MCP servers. Switch MCP access off or choose approval for writes.`);
  }
  check(record(skills) && skillModes.has(skills.mode) && Array.isArray(skills.ids) && skills.ids.every(text) &&
    new Set(skills.ids).size === skills.ids.length && !(skills.mode === 'none' && skills.ids.length), 'skills');
  if (!entry.skills.includes(skills.mode)) throw new Error(`${title} cannot load only selected skills. Use discovery or switch skills off.`);
  check(typeof spec.context === 'boolean', 'context');
  check(spec.job === null || (text(spec.job) && /^[a-z0-9]{8,32}$/.test(spec.job)), 'job');
  // The team tool and its roster travel together.
  check((spec.team === null || validTeam(spec.team)) && tools.includes('team') === (spec.team !== null), 'team');
}

function resolveSkills(spec, home) {
  if (!spec.skills.ids.length) return [];
  const found = new Map(discover(home, spec.cwd).map(skill => [skill.id, skill]));
  const names = new Set();
  return spec.skills.ids.map(id => {
    const skill = found.get(id);
    if (!skill) throw new Error(`Skill not found: ${id}. Choose it again in the agent’s profile.`);
    if (names.has(skill.name)) throw new Error(`Two selected skills are both named ${skill.name}.`);
    names.add(skill.name);
    return { name: skill.name, dir: skill.dir, file: skill.file };
  });
}

function prepare(spec, { base, host, run, now }) {
  validate(spec);
  const bin = installed(host, spec.agent);
  const dirs = resolveSkills(spec, host.home);
  const ctx = { bin, node: host.node, runtime: base, dir: path.join(base, 'sessions', spec.session) };
  const { args, env, files, promptArgs } = adapters[spec.agent].prepare({ ...spec, skills: { mode: spec.skills.mode, dirs } }, ctx);
  writeSession(ctx.dir, files);
  prune(path.dirname(ctx.dir), spec.session, host, run, now);
  const vars = Object.entries(env).map(([key, value]) => `${key}=${value}`);
  if (vars.length && process.platform === 'win32') {
    throw new Error(`${agentOf(spec.agent).title} needs environment variables, which Herdr cannot pass on Windows.`);
  }
  const prefix = [...(host.path ? [`PATH=${host.path}`] : []), ...vars];
  return { argv: prefix.length ? ['/usr/bin/env', ...prefix, bin, ...args] : [bin, ...args], promptArgs, warnings: [] };
}

const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

// The folder is recreated for each launch. No entry may sit inside another,
// so no write can pass through a link written by the same launch.
export function writeSession(dir, files) {
  const targets = files.map(file => path.resolve(dir, String(file.path)));
  targets.forEach((target, i) => {
    if (!inside(dir, target) || targets.indexOf(target) !== i || targets.some(other => inside(other, target))) {
      throw new Error(`Invalid session file: ${files[i].path}.`);
    }
  });
  fs.rmSync(dir, { recursive: true, force: true });
  if (!files.length) return;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  files.forEach((file, i) => {
    fs.mkdirSync(path.dirname(targets[i]), { recursive: true, mode: 0o700 });
    // Junctions need no privilege on Windows; the type is ignored elsewhere.
    if (file.link !== undefined) fs.symlinkSync(file.link, targets[i], 'junction');
    else fs.writeFileSync(targets[i], file.text, { mode: 0o600, flag: 'wx' });
  });
}

const day = 24 * 60 * 60 * 1000;

// hc ls --json prints no labels, so ask about each stale folder by its label.
function prune(root, current, host, run, now) {
  try {
    for (const name of fs.readdirSync(root)) {
      const dir = path.join(root, name);
      if (name === current || !/^[a-z0-9]{8,40}$/.test(name) || now() - fs.lstatSync(dir).mtimeMs < day) continue;
      const { terminals } = JSON.parse(run(host.hc, ['ls', '--json', '--label', `octopus.session=${name}`], { timeout: 10000 }));
      if (Array.isArray(terminals) && terminals.length === 0) fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch { /* Keep every remaining folder when Herdr cannot answer. */ }
}

// Compare real paths: Node resolves symbolic links in import.meta.url but not in argv.
function isScript() {
  try {
    return fs.realpathSync(process.argv[1]) === filename;
  } catch {
    return false;
  }
}

if (isScript()) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2))));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
