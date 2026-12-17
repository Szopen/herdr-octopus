import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adapters } from './agents/index.mjs';
import { agentIds, agentOf, agents, compareVersions, parseVersion, validEffort, validModel } from './agents/meta.mjs';

const filename = fileURLToPath(import.meta.url);
const execute = (bin, args, { cwd, timeout = 20000 } = {}) => execFileSync(bin, args,
  { cwd, timeout, encoding: 'utf8', windowsHide: true, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });

function readConfig(base) {
  try {
    return JSON.parse(fs.readFileSync(path.join(base, 'hosts.json'), 'utf8'));
  } catch {
    return null;
  }
}

export async function main(args, options = {}) {
  const base = options.base ?? path.dirname(filename);
  const config = options.config ?? readConfig(base);
  const run = options.run ?? execute;
  const now = options.now ?? Date.now;
  const host = Array.isArray(config?.hosts) ? config.hosts[0] : null;
  if (!record(host)) throw new Error('Octopus is not installed on this machine. Run the installer.');
  const [action, value] = args;
  if (action === 'detect' && args.length === 1) return detect(host, run);
  if (action === 'models' && args.length === 2) return models(host, value, run);
  if (action === 'skills') return listSkills(host.home, args.slice(1));
  if (action === 'prepare' && args.length === 2) return prepare(request(value), { base, host, run, now });
  throw new Error('Usage: agent.mjs detect | models <agent> | skills [--hub] [--assigned <IDs JSON>] [cwd] | prepare <spec JSON>');
}

function installed(host, id) {
  const { title } = agentOf(id);
  const bin = host.agents?.[id]?.bin;
  if (!bin) throw new Error(`${title} is not installed on this machine. Install it and run the Octopus installer again.`);
  return bin;
}

function detect(host, run) {
  const result = {};
  for (const [id, entry] of Object.entries(host.agents ?? {})) {
    const bin = entry?.bin;
    // An agent added by a newer installer is listed, never run.
    if (!agentIds.includes(id)) {
      result[id] = { bin, version: null, min: null, ok: false };
      continue;
    }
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
const hubPath = '.skills-manager/skills', hubKey = `~/${hubPath}`;
const hubId = id => id.startsWith(hubKey + '/');
const skillDepth = 4;
const skillSegment = name => name !== '' && !name.startsWith('.') && !/[\\/\x00-\x1f\x7f-\x9f]/.test(name) &&
  (process.platform !== 'win32' || !/:|[ .]$/.test(name));

const realOrNull = target => {
  try {
    return fs.realpathSync.native(target);
  } catch {
    return null;
  }
};

function skillRoots(home, cwd, hub) {
  const result = [];
  for (const [dir, base] of [[cwd, '.'], [home, '~']]) {
    for (const rel of roots[base]) result.push({ dir: path.join(dir, rel), key: `${base}/${rel}` });
  }
  if (hub) {
    const dir = path.join(home, hubPath), boundary = realOrNull(dir), realHome = realOrNull(home);
    if (boundary !== null && realHome !== null && inside(realHome, boundary)) result.push({ dir, key: hubKey, boundary });
  }
  return result;
}

function skillAt(dir, id, boundary) {
  const file = path.join(dir, 'SKILL.md');
  try {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return null;
    const real = realOrNull(file);
    if (real === null) return null;
    // The Hub is an inventory, not another directory of discovery symlinks. Do not let a
    // selection from it turn into access to a folder or SKILL.md outside that inventory entry.
    const realDir = boundary ? realOrNull(dir) : null;
    if (boundary && (!realDir || !inside(boundary, realDir) || !inside(realDir, real))) return null;
    return { id, name: path.basename(dir), file, dir, real, realDir };
  } catch {
    return null;
  }
}

// A saved selection identifies the original allowed entry, even if a new discovery
// symlink now wins deduplication. Resolve exact IDs without searching the Hub.
function findSkill(scopes, id) {
  const scope = scopes.find(({ key }) => id.startsWith(key + '/'));
  if (!scope) return null;
  const parts = id.slice(scope.key.length + 1).split('/');
  if (parts.length > skillDepth || !parts.every(skillSegment)) return null;
  let { dir, key } = scope;
  for (let i = 0; i < parts.length - 1; i++) {
    dir = path.join(dir, parts[i]);
    key += '/' + parts[i];
    if (!lstatOrNull(dir)?.isDirectory() || skillAt(dir, key, scope.boundary)) return null;
  }
  return skillAt(path.join(dir, parts.at(-1)), id, scope.boundary);
}

const skillFileKey = real => process.platform === 'win32' ? real.toLowerCase() : real;

function listSkills(home, options) {
  const browseHub = options[0] === '--hub';
  if (browseHub) options.shift();
  let assigned = [];
  if (options[0] === '--assigned') {
    try { assigned = JSON.parse(options[1]); }
    catch { throw new Error('Invalid assigned skill IDs.'); }
    if (!Array.isArray(assigned) || !assigned.every(text)) throw new Error('Invalid assigned skill IDs.');
    options.splice(0, 2);
  }
  if (options.length > 1) throw new Error('Supply at most one project folder for skill discovery.');
  const scopes = skillRoots(home, path.resolve(options[0] ?? process.cwd()), browseHub || assigned.some(hubId));
  const byFile = new Map(), ids = new Set();
  function include(skill) {
    const key = skillFileKey(skill.real), same = byFile.get(key);
    if (!same) {
      const { id, name, file, dir } = skill;
      byFile.set(key, { id, name, file, dir });
      ids.add(id);
    }
    return same;
  }
  function scan(dir, key, depth, boundary) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!skillSegment(entry.name) || (!entry.isDirectory() && !entry.isSymbolicLink())) continue;
      const folder = path.join(dir, entry.name), id = `${key}/${entry.name}`;
      const skill = skillAt(folder, id, boundary);
      if (skill) include(skill);
      else if (depth > 1 && entry.isDirectory()) scan(folder, id, depth - 1, boundary);
    }
  }
  // Project and home discovery retain their precedence. The opt-in Hub is last, so it adds
  // only skills not already listed through a discovery symlink.
  for (const { dir, key, boundary } of scopes) {
    if (key !== hubKey || browseHub) scan(dir, key, skillDepth, boundary);
  }
  for (const id of assigned) {
    if (ids.has(id)) continue;
    const skill = findSkill(scopes, id);
    if (!skill) continue;
    const same = include(skill);
    if (same) {
      (same.aliases ??= []).push(id);
      ids.add(id);
    }
  }
  return [...byFile.values()].sort((a, b) => a.name.localeCompare(b.name));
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
    /^[a-z][a-z0-9]{0,10}$/.test(key) && key !== 'manager' && text(title) && title.trim() !== '' && !/[\x00-\x1f\x7f-\x9f]/.test(title));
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
  check(text(spec.system) && spec.system.trim() !== '' && spec.system.length <= 12000 && !spec.system.includes('\0'), 'system');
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
  check(typeof spec.context === 'boolean' && (spec.role !== 'opinion' || !spec.context), 'context');
  check((spec.context || skills.mode === 'none') && (skills.mode !== 'pick' || skills.ids.length > 0) &&
    (!skills.ids.length || tools.includes('read')), 'skills');
  check(spec.job === null || (text(spec.job) && /^[a-z0-9]{8,32}$/.test(spec.job)), 'job');
  // The team tool and its roster travel together.
  check((spec.team === null || validTeam(spec.team)) && tools.includes('team') === (spec.team !== null), 'team');
}

function resolveSkills(spec, home) {
  if (!spec.skills.ids.length) return [];
  const scopes = skillRoots(home, spec.cwd, spec.skills.ids.some(hubId));
  // An agent that links skills by folder name cannot hold two with one name. macOS and
  // Windows compare file names without case, so Review and review collide too.
  const { skillsByName, title } = agentOf(spec.agent);
  const project = skillsByName && spec.skills.ids.some(id => id.startsWith('./')) ? realOrNull(spec.cwd) : null;
  const names = skillsByName ? new Set() : null, files = new Set();
  return spec.skills.ids.map(id => {
    const skill = findSkill(scopes, id);
    if (!skill) throw new Error(`Skill not found: ${id}. Choose it again in the agent’s profile.`);
    // Such an agent is given access to each skill's folder, so a project skill that links
    // elsewhere would open that folder to it. Home skills may link anywhere, as the skills tool links them.
    if (skillsByName && id.startsWith('./') && (!within(project, realOrNull(skill.dir)) || !within(project, skill.real))) {
      throw new Error(`Skill ${id} links outside the project, and ${title} would be given access to that folder. Copy the skill into the project or choose it from your home folder.`);
    }
    if (names) {
      const name = skill.name.toLowerCase();
      if (names.has(name)) throw new Error(`Two selected skills are both named ${skill.name}.`);
      names.add(name);
    }
    const fileKey = skillFileKey(skill.real);
    if (files.has(fileKey)) throw new Error(`Skill ${id} is already selected through another path.`);
    files.add(fileKey);
    return skill.realDir ? { name: skill.name, dir: skill.realDir, file: skill.real } : { name: skill.name, dir: skill.dir, file: skill.file };
  });
}

function prepare(spec, { base, host, run, now }) {
  validate(spec);
  const bin = installed(host, spec.agent);
  const dirs = resolveSkills(spec, host.home);
  const ctx = { bin, node: host.node, runtime: base, dir: path.join(base, 'sessions', spec.session) };
  const { args, env, files, promptArgs } = adapters[spec.agent].prepare({ ...spec, skills: { mode: spec.skills.mode, dirs } }, ctx);
  const vars = Object.entries(env).map(([key, value]) => `${key}=${value}`);
  // Checked before any file is written, so a refused launch leaves the session folder alone.
  if (vars.length && process.platform === 'win32') {
    throw new Error(`${agentOf(spec.agent).title} needs environment variables, which Herdr cannot pass on Windows.`);
  }
  writeSession(ctx.dir, files);
  prune(path.dirname(ctx.dir), spec.session, host, run, now);
  const prefix = [...(host.path ? [`PATH=${host.path}`] : []), ...vars];
  return { argv: prefix.length ? ['/usr/bin/env', ...prefix, bin, ...args] : [bin, ...args], promptArgs, warnings: [] };
}

const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};
const within = (root, target) => root !== null && target !== null && (target === root || inside(root, target));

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

const unchanged = (before, after) => after !== null && before.dev === after.dev && before.ino === after.ino &&
  before.mtimeMs === after.mtimeMs && before.ctimeMs === after.ctimeMs;
const lstatOrNull = target => {
  try {
    return fs.lstatSync(target);
  } catch {
    return null;
  }
};

// hc ls --json prints no labels, so ask about each stale folder by its label.
function prune(root, current, host, run, now) {
  try {
    for (const name of fs.readdirSync(root)) {
      const dir = path.join(root, name);
      if (name === current || !/^[a-z0-9]{8,40}$/.test(name)) continue;
      const before = fs.lstatSync(dir);
      if (now() - before.mtimeMs < day) continue;
      const { terminals } = JSON.parse(run(host.hc, ['ls', '--json', '--label', `octopus.session=${name}`], { timeout: 10000 }));
      // A concurrent prepare may have written this session again while hc answered.
      if (Array.isArray(terminals) && terminals.length === 0 && unchanged(before, lstatOrNull(dir))) fs.rmSync(dir, { recursive: true, force: true });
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
