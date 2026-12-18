import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { adapters } from './runtime/agents/index.mjs';
import { agentIds, agents, compareVersions, parseVersion, validEffort, validModel } from './runtime/agents/meta.mjs';
import { roleIds, roles } from './runtime/roles.mjs';

const source = path.dirname(fileURLToPath(import.meta.url));
const runtimeFiles = ['bridge.ts', 'access.mjs', 'team.ts', 'dispatch.mjs', 'sync.mjs', 'agent.mjs', 'mcp.mjs', 'git.mjs', 'report.mjs',
  'roles.mjs', 'agents/meta.mjs', 'agents/index.mjs', 'agents/omp.mjs', 'agents/claude.mjs', 'wand.mjs',
  'outputs.mjs', 'model-studio.mjs', 'studio-export.mjs', 'rig.mjs', 'batch.mjs'];
const automations = ['octopus-daily.md', 'octopus-review.md', 'octopus-test-plan.md'];
const mods = {
  octopus: ['mod.json', 'main.js', 'flow.js', 'models.js', 'team.js', 'ui.js', 'model-picker.js',
    'profile-editor.js', 'profiles.js', 'role-editor.js', 'roster.js', 'stages.js', 'sync.js', 'runner.js', 'wand.js',
    'external.js', 'cli-editor.js', 'batch.js', 'step-editor.js', 'pipeline.js'],
  'octopus-fleet': ['mod.json', 'main.js'],
  'octopus-overview': ['mod.json', 'main.js', 'graph.js', 'spinner.svg'],
};
const subdirs = ['opinion', 'reports', 'agents', 'sessions', 'static'];
const usage = `Install Herdr Octopus (Node.js 22+).

  node install.mjs [local options] [--remote HC_NAME [remote options]] ...

Each host needs Herdr Core and at least one agent:
${agentIds.map(id => `  ${agents[id].title} ${agents[id].min} or newer`).join('\n')}

Global options:
  --help         Show this help without discovering tools or writing files.
  --keys         Add Ctrl+Shift+Y (Octopus), Ctrl+Shift+J (Fleet) and
                 Ctrl+Shift+H (Overview) only where free in an existing
                 Herdr keys.json (Cmd on macOS).
  --automations  Copy the three disabled starter automations on this computer.
  --mcp          Let agents on all hosts use the MCP servers configured in
                 that agent by default. Profiles can opt out. Parallel flow
                 steps get only read-only MCP tools, or none on Claude Code.
  --mutagen PATH Use this local Mutagen executable for optional sync.

Per-host options (before --remote: local; after: the last named remote):
  --agent ID           Default agent: omp or claude. Without this, use OMP when
                       installed, otherwise the only agent found.
  --model MODEL        Model for the default agent. OMP: an exact PROVIDER/ID
                       from that host's catalog; without this, use its
                       configured default or its only available model.
                       Claude Code: required, e.g. sonnet or a full model ID.
  --effort LEVEL       Reasoning level, e.g. high; auto works with OMP only;
                       none omits the flag.
  --root PATH          Project root (default: the host's home directory).
  --project [NAME=]PATH  Add a favorite project; repeat for more favorites.
  --omp PATH           Override the OMP executable.
  --claude PATH        Override the Claude Code executable.
  --hc PATH            Override the Herdr Core executable.
  --node PATH          Override the Node.js executable.
  --templates PATH     Override the Herdr Core templates directory.

Paths must be absolute or start with ~/ (resolved on the selected host).
Local app home: HERDR_APP_HOME or ~/.config/herdr-app. Core templates:
%APPDATA%/herdr-core/templates on Windows, otherwise
$XDG_CONFIG_HOME/herdr-core/templates or ~/.config/herdr-core/templates.
Remotes must already be registered in hc and run macOS or Linux with Node.js 18+.
On reinstall, repeat the existing hosts in the same order; new hosts can be
appended. The installer backs up replaced files it owns and refuses unrelated
file collisions. It never launches agents or starts sync.
`;

export function parseArgs(args) {
  const local = { on: null, projects: [] };
  const options = { hosts: [local], keys: false, automations: false };
  let host = local;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--keys' || flag === '--automations' || flag === '--mcp') {
      options[flag.slice(2)] = true;
      continue;
    }
    if (!['--remote', '--model', '--effort', '--root', '--project', '--agent', ...agentIds.map(id => `--${id}`), '--hc', '--node', '--templates', '--mutagen'].includes(flag)) {
      throw new Error(`Unknown option ${flag}. See --help.`);
    }
    const value = args[++i];
    if (!value?.trim() || value.startsWith('--')) throw new Error(`${flag} needs a value. See --help.`);
    if (flag === '--mutagen') {
      if (options.mutagen) throw new Error('--mutagen is set twice.');
      options.mutagen = value;
    } else if (flag === '--remote') {
      if (options.hosts.some(h => h.on === value)) throw new Error(`Remote ${value} is listed twice.`);
      host = { on: value, projects: [] };
      options.hosts.push(host);
    } else if (flag === '--project') {
      host.projects.push(value);
    } else {
      const name = flag.slice(2);
      if (host[name] !== undefined) throw new Error(`${flag} is set twice for ${host.on ?? 'this computer'}.`);
      if (name === 'agent' && !agentIds.includes(value)) throw new Error(`Unknown agent ${value}. Choose one of: ${agentIds.join(', ')}.`);
      host[name] = value;
    }
  }
  return options;
}

function absolute(value, home, platform, label) {
  const flavor = platform === 'win32' ? path.win32 : path.posix;
  if (value === '~') value = home;
  else if (value.startsWith('~/')) value = `${home}/${value.slice(2)}`;
  const valid = platform === 'win32' ? /^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/.test(value) : value.startsWith('/');
  if (!valid || /[\u0000-\u001f\u007f]/.test(value)) throw new Error(`${label} needs an absolute path: ${value}`);
  const normalized = flavor.normalize(value);
  const portable = platform === 'win32' ? normalized.replaceAll('\\', '/') : normalized;
  return normalized === flavor.parse(normalized).root ? portable : portable.replace(/\/$/, '');
}

// Windows runs .cmd and .bat files only through cmd.exe, which Octopus does not use, so a wrapper gets its own message.
const nativeOnly = name => `a native ${name}.exe is required, not a .cmd or .bat wrapper.`;

// The tool's absolute path, or null for an optional tool that is not installed. An optional tool found only as a
// wrapper is skipped with a warning, and warn also receives the wrapper's path. Tests pass the environment.
export function executable(name, override, home, optional = false,
  { platform = process.platform, PATH = process.env.PATH ?? '', files = fs, warn = system.warn } = {}) {
  const windows = platform === 'win32';
  const flavor = windows ? path.win32 : path.posix;
  const usable = file => {
    try {
      files.accessSync(file, fs.constants.X_OK);
      return files.statSync(file).isFile();
    } catch (error) {
      if (!['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) throw error;
      return false;
    }
  };
  const wrapper = nativeOnly(name);
  if (override) {
    const file = absolute(override, home, platform, `--${name}`);
    if (windows && /\.(?:cmd|bat)$/i.test(file)) throw new Error(`Can't use --${name} ${file}: ${wrapper} Pass the absolute path of ${name}.exe.`);
    if ((!windows || /\.(?:exe|com)$/i.test(file)) && usable(file)) return file;
  } else {
    const dirs = PATH.split(flavor.delimiter).filter(dir => flavor.isAbsolute(dir));
    const first = exts => dirs.flatMap(dir => exts.map(ext => flavor.join(dir, name + ext))).find(usable);
    const found = first(windows ? ['.exe', '.com'] : ['']);
    if (found) return absolute(found, home, platform, name);
    const script = windows ? first(['.cmd', '.bat']) : null;
    if (script) {
      const file = absolute(script, home, platform, name);
      const next = `Put ${name}.exe on PATH or ${optional ? 'pass' : 'supply'} --${name} with its absolute path.`;
      if (!optional) throw new Error(`Can't use ${file}: ${wrapper} ${next}`);
      warn(`Skipping ${file}: ${wrapper} ${next}`, file);
      return null;
    }
    if (optional) return null;
  }
  throw new Error(`Can't find an executable ${name}. Put it on PATH or supply --${name} with its absolute path.`);
}

function invoke(bin, args, { label, cwd, input } = {}) {
  const result = spawnSync(bin, args, { cwd, input, encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
  if (result.error || result.status !== 0) {
    const detail = result.stderr?.trim() || result.error?.message || `exit ${result.status ?? result.signal}`;
    throw new Error(`${label}: ${detail}`);
  }
  return result.stdout;
}

function remoteExec(hc, on, argv, label, input) {
  return invoke(hc, ['exec', `--on=${on}`, '--timeout', '25', ...(input === undefined ? [] : ['-i']), '--', ...argv],
    { label: `${on}: ${label}`, input });
}

// Everything that reaches outside this process. Tests pass fakes in its place.
const system = { executable, invoke, remoteExec, warn: message => console.warn(message) };

// Runs a program on the host: here in its home folder, or through hc exec with the host's launch PATH.
function runOn(host, localHC, sys, bin, args, label) {
  return host.on ? sys.remoteExec(localHC, host.on, ['/usr/bin/env', `PATH=${host.path}`, bin, ...args], label) :
    sys.invoke(bin, args, { label, cwd: host.home });
}

// Use a clean /bin/sh only to find the tools, not to interpolate user arguments.
const remoteProbe = `set -eu
export PATH="$HOME/.bun/bin:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:\${PATH:+$PATH:}/usr/bin:/bin:/usr/sbin:/sbin"
# The first regular executable file on PATH. dash's command -v also reports files that cannot run.
on_path() {
  IFS=:; set -f
  for dir in $PATH; do
    case "$dir" in /*) [ -f "$dir/$1" ] && [ -x "$dir/$1" ] && { printf '%s\\n' "$dir/$1"; return; } ;; esac
  done
  return 1
}
find_tool() {
  case "$2" in
    '') tool=$(on_path "$1") || { [ "\${3-}" = optional ] && return; printf 'Tool not found: %s (set --%s)\\n' "$1" "$1" >&2; exit 1; } ;;
    '~/'*) tool="$HOME/\${2#??}" ;;
    /*) tool="$2" ;;
    *) printf 'Use an absolute path for --%s\\n' "$1" >&2; exit 1 ;;
  esac
  [ -f "$tool" ] && [ -x "$tool" ] || { printf 'Not executable: %s\\n' "$tool" >&2; exit 1; }
  printf '%s\\n' "$tool"
}
node=$(find_tool node "$1")
export PATH="\${node%/*}:$PATH"
omp=$(find_tool omp "$2" optional)
hc=$(find_tool hc "$3")
claude=$(find_tool claude "$4" optional)
exec "$node" -e 'console.log(JSON.stringify({ home: require("node:os").homedir(), platform: process.platform, version: process.versions.node, path: process.env.PATH, xdg: process.env.XDG_CONFIG_HOME, node: process.argv[1], omp: process.argv[2], hc: process.argv[3], claude: process.argv[4] }))' "$node" "$omp" "$hc" "$claude"
`;

export function localInfo(opts, sys = system) {
  const platform = process.platform;
  const home = absolute(homedir(), '', platform, 'Home');
  const node = sys.executable('node', opts.node ?? process.execPath, home);
  if (opts.node) {
    const version = sys.invoke(node, ['--version'], { label: 'Node.js version' }).trim();
    if (!(Number(version.match(/^v(\d+)\./)?.[1]) >= 22)) throw new Error('Local Node.js 22 or newer is required.');
  }
  // Agents are optional here; settings() stops when a host has none. An agent found only as a Windows wrapper is kept
  // with its warning, because settings() stops instead when the default rule would have chosen that agent.
  const wrappers = {};
  const found = Object.fromEntries(agentIds.map(id => [id, sys.executable(agents[id].bin, opts[id], home, true,
    { warn: (warning, file) => { wrappers[id] = { file, warning }; } })]));
  return { home, platform, node, ...found, wrappers, hc: sys.executable('hc', opts.hc, home),
    appdata: process.env.APPDATA, xdg: process.env.XDG_CONFIG_HOME };
}

export function remoteInfo(localHC, opts, sys = system) {
  const info = JSON.parse(sys.remoteExec(localHC, opts.on, ['/bin/sh', '-c', remoteProbe, 'octopus',
    opts.node ?? '', opts.omp ?? '', opts.hc ?? '', opts.claude ?? ''], 'Discovering Node.js, Herdr Core and agents'));
  if (!['darwin', 'linux'].includes(info.platform)) throw new Error(`${opts.on}: only macOS and Linux remotes are supported.`);
  if (Number(info.version.split('.')[0]) < 18) throw new Error(`${opts.on}: Node.js 18 or newer is required.`);
  return info;
}

// localHC reaches a remote host through hc exec. Versions and the model are read on the host itself.
export function settings(opts, info, localHC = info.hc, sys = system) {
  const { platform } = info;
  const title = opts.on ?? 'Local';
  const home = absolute(info.home, '', platform, 'Home');
  const file = (value, label) => absolute(value, home, platform, label);
  const node = file(info.node, 'Node.js');
  const hc = file(info.hc, 'Herdr Core');
  const bins = Object.fromEntries(agentIds.filter(id => info[id]).map(id => [id, file(info[id], agents[id].title)]));
  // Agents this computer has only as a Windows .cmd or .bat wrapper. Remotes run macOS or Linux and have none.
  const wrappers = info.wrappers ?? {};
  const found = agentIds.filter(id => bins[id] || wrappers[id]);
  const flag = opts.on ? `--remote ${opts.on} --agent` : '--agent';
  // The --agent value, otherwise OMP when found, otherwise the only agent found. Neither versions nor wrappers change this choice.
  const agent = opts.agent ?? (found.includes('omp') ? 'omp' : found.length === 1 ? found[0] : null);
  // A wrapper is left out with a warning, unless the default rule chose its agent: then the install stops below.
  for (const [id, { warning }] of Object.entries(wrappers)) if (opts.agent || id !== agent) sys.warn(warning);
  if (opts.agent && !bins[opts.agent]) {
    throw new Error(`${title}: ${agents[opts.agent].title} is not installed. Install it or pass --${opts.agent} with its absolute path.`);
  }
  if (!found.length) {
    throw new Error(`${title}: no supported agent found. Install ${agentIds.map(id => agents[id].title).join(' or ')}, or pass ${agentIds.map(id => `--${id}`).join(' or ')}.`);
  }
  if (!agent) {
    throw new Error(`${title}: found ${found.map(id => `${agents[id].title} at ${bins[id] ?? wrappers[id].file}`).join(', ')}. Pass ${flag} with one of ${found.join(', ')} to choose the default agent.`);
  }
  const config = platform === 'win32' ? (info.appdata || `${home}/AppData/Roaming`) :
    (path.posix.isAbsolute(info.xdg ?? '') ? info.xdg : `${home}/.config`);
  const templates = file(opts.templates ?? `${config}/herdr-core/templates`, '--templates');
  const root = file(opts.root ?? home, '--root');
  // The launch PATH goes into every template command, where a line break would end the frontmatter line.
  if (opts.on && /[\u0000-\u001f\u007f]/.test(info.path)) {
    throw new Error(`${title}: the remote PATH contains a line break or another control character. Fix PATH in the shell startup files on ${opts.on} and run the installer again.`);
  }
  const launchPath = opts.on ? [...new Set([node, ...Object.values(bins), hc].map(p => path.posix.dirname(p))
    .concat(info.path.split(':').filter(p => p.startsWith('/'))))].join(':') : '';
  const installed = {};
  const skipped = {};
  for (const [id, bin] of Object.entries(bins)) {
    // The user asked for an agent by naming it with --agent or giving its path; that one must work.
    const asked = id === opts.agent || opts[id] !== undefined;
    const result = agentVersion({ title, on: opts.on, home, path: launchPath }, id, bin, asked, localHC, sys);
    if (result.version) installed[id] = { bin, version: result.version };
    else skipped[id] = result;
  }
  // An outdated default, or one found only as a wrapper, must not hand the host to another agent: that would change
  // hosts.json and every template.
  if (skipped[agent] || wrappers[agent]) {
    const others = Object.keys(installed);
    const next = others.length ? `, or pass ${others.map(id => `${flag} ${id}`).join(' or ')} to make ${others.map(id => agents[id].title).join(' or ')} the default agent` :
      ' and run the installer again';
    const { bin } = agents[agent];
    throw new Error(skipped[agent] ? `${title}: ${skipped[agent].problem}. Update ${agents[agent].title}${next}.` :
      `${title}: Can't use ${wrappers[agent].file}: ${nativeOnly(bin)} Install the native ${bin}.exe${next}.`);
  }
  for (const { problem, old } of Object.values(skipped)) {
    sys.warn(old ? `${title}: ${problem} and will not be offered. Update it and run the installer again.` : `${title}: ${problem}; it will not be offered.`);
  }
  const host = { title, on: opts.on, home, ...(installed.omp && { omp: installed.omp.bin }), hc, node, templates, root, path: launchPath,
    agent, agents: installed, model: '', effort: '', platform };
  selectModel(opts, host, localHC, sys);
  return host;
}

// { version } for an agent that passes its check. An agent the user asked for must pass. Any other agent that is
// outdated or unreadable gets { problem, old }, and settings() decides whether that stops the install.
function agentVersion(host, id, bin, asked, localHC, sys) {
  const { title, min } = agents[id];
  let output = '';
  try { output = runOn(host, localHC, sys, bin, ['--version'], `Reading the ${title} version from ${bin}`); }
  catch (error) { if (asked) throw error; }
  const version = parseVersion(output);
  if (version && compareVersions(version, min) >= 0) return { version };
  const problem = version ? `${title} ${version} at ${bin} is older than ${min}` : `cannot read the ${title} version from ${bin}`;
  if (asked) throw new Error(`${host.title}: ${problem}. Update ${title} and run the installer again.`);
  return { problem, old: Boolean(version) };
}

function projectEntries(opts, host, index) {
  const isPath = value => value.startsWith('/') || value.startsWith('~/') || value === '~' ||
    (host.platform === 'win32' && /^(?:[A-Za-z]:[\\/]|\\\\)/.test(value));
  return opts.projects.map(value => {
    const split = isPath(value) ? -1 : value.indexOf('=');
    const file = absolute(split < 0 ? value : value.slice(split + 1), host.home, host.platform, '--project');
    const name = split < 0 ? path.posix.basename(file) : value.slice(0, split).trim();
    if (!name || /[\u0000-\u001f\u007f]/.test(name)) throw new Error(`Invalid favorite name in --project ${value}.`);
    return { name, host: index, path: file };
  });
}

function selectModel(opts, host, localHC, sys) {
  if (host.agent === 'claude') return selectClaudeModel(opts, host);
  const omp = (args, label) => JSON.parse(runOn(host, localHC, sys, host.omp, args, label));
  const config = key => omp(['config', 'get', key, '--json'], `Reading OMP ${key}`).value;
  const catalog = omp(['models', '--json', '--no-extensions'], 'Listing OMP models');
  const models = new Map(catalog.models.filter(m => m.kind === 'chat' && m.selector === `${m.provider}/${m.id}`)
    .map(m => [m.selector, m]));
  if (!models.size) throw new Error(`${host.title}: no OMP chat models available. Configure a provider in OMP first.`);
  let model = opts.model;
  let effort = opts.effort === 'none' ? '' : opts.effort;
  if (!model) {
    const configured = config('modelRoles')?.default;
    if (typeof configured === 'string') {
      const colon = configured.lastIndexOf(':');
      if (models.has(configured)) model = configured;
      else if (colon !== -1 && models.has(configured.slice(0, colon))) {
        model = configured.slice(0, colon);
        effort ??= configured.slice(colon + 1);
      }
    }
    if (!model && models.size === 1) model = models.keys().next().value;
    if (!model) {
      const flag = host.on ? `--remote ${host.on} --model` : '--model';
      throw new Error(`${host.title}: specify ${flag} PROVIDER/ID. Available models: ${[...models.keys()].join(', ')}`);
    }
  }
  if (!models.has(model)) throw new Error(`${host.title}: --model ${model} is not an exact available OMP model. Run omp models to list models.`);
  const levels = models.get(model).thinking ?? [];
  if (effort === undefined && levels.length) {
    const configured = config('defaultThinkingLevel');
    if (configured === 'auto' || levels.includes(configured)) effort = configured;
  }
  if (effort && effort !== 'auto' && !levels.includes(effort)) {
    throw new Error(`${host.title}: ${model} does not support --effort ${effort}. Available levels: ${['none', 'auto', ...levels].join(', ')}`);
  }
  host.model = model;
  host.effort = effort ?? '';
}

// Claude Code has no model catalog, so the model must be given and can only be checked for shape.
function selectClaudeModel(opts, host) {
  const { model } = opts;
  const effort = opts.effort === 'none' ? '' : opts.effort ?? '';
  const flag = host.on ? `--remote ${host.on} --model` : '--model';
  if (!model) throw new Error(`${host.title}: specify ${flag} for Claude Code, for example ${flag} sonnet.`);
  if (!validModel('claude', model)) throw new Error(`${host.title}: --model ${model} is not a Claude Code model. Use an alias such as sonnet or a full model ID.`);
  if (!validEffort('claude', effort)) {
    throw new Error(`${host.title}: Claude Code does not support --effort ${effort}. Available levels: ${['none', ...agents.claude.efforts].join(', ')}`);
  }
  host.model = model;
  host.effort = effort;
}

const json = value => `${JSON.stringify(value, null, 2)}\n`;
const assets = new Map();
function repoFile(name) {
  if (!assets.has(name)) assets.set(name, fs.readFileSync(path.join(source, name), 'utf8'));
  return assets.get(name);
}
const runtime = host => `${host.home}/.herdr/octopus`;
const templateArg = text => `"${text.replace(/[\\"$`]/g, '\\$&')}"`;

// A built-in role's Herdr Core template, run by the host's default agent, and the runtime files that command needs.
function render(role, host) {
  const def = roles[role];
  const { tail, files } = adapters[host.agent].template(role, def, host, { node: host.node, runtime: runtime(host), quote: templateArg });
  const command = [...(host.on ? ['/usr/bin/env', `PATH=${host.path}`] : []), host.agents[host.agent].bin].map(templateArg).join(' ');
  return { text: `---\ndescription: ${def.description}\ncommand: ${command} ${tail}\n---\n${def.system}`, files };
}

export function template(role, host) {
  return render(role, host).text;
}

export function makePlan(host, data, appHome, options) {
  const dir = runtime(host);
  const directories = [dir, ...subdirs.map(d => `${dir}/${d}`)];
  const files = [];
  const add = (dest, key, text = repoFile(key)) => files.push({ dest, key, text });
  const hostConfig = `${dir}/hosts.json`;
  for (const file of runtimeFiles) add(`${dir}/${file}`, `runtime/${file}`);
  add(hostConfig, 'runtime/hosts.json', json(data));
  for (const role of roleIds) {
    const file = `octopus-${role}.md`;
    const rendered = render(role, host);
    add(`${host.templates}/${file}`, `templates/${file}`, rendered.text);
    // Roles share these files. Two different texts for one path stay as two entries, which applyPlan rejects.
    for (const { path: name, text } of rendered.files) {
      if (!files.some(f => f.key === `runtime/${name}` && f.text === text)) add(`${dir}/${name}`, `runtime/${name}`, text);
    }
  }
  let shortcuts;
  if (appHome) {
    const hostsJS = `// Generated by install.mjs. Reinstall to update.\nexport const hosts = ${json(data.hosts).trimEnd()};\nexport const projects = ${json(data.projects).trimEnd()};\n`;
    for (const [mod, entries] of Object.entries(mods)) {
      const dir = `${appHome}/mods/${mod}`;
      directories.push(dir);
      for (const file of entries) add(`${dir}/${file}`, `mods/${mod}/${file}`);
      // Herdr gives each mod its own import root.
      if (mod === 'octopus-overview') for (const file of ['ui.js','roster.js','stages.js','models.js','runner.js','flow.js','profiles.js','batch.js']) {
        add(`${dir}/${file}`, `mods/${mod}/${file}`, repoFile(`mods/octopus/${file}`));
      }
      add(`${dir}/hosts.js`, `mods/${mod}/hosts.js`, hostsJS);
      add(`${dir}/agents.js`, `mods/${mod}/agents.js`, repoFile('runtime/agents/meta.mjs'));
      if (mod !== 'octopus-fleet') add(`${dir}/roles.js`, `mods/${mod}/roles.js`, repoFile('runtime/roles.mjs'));
    }
    if (options.automations) for (const file of automations) {
      const key = `automations/${file}`;
      const text = repoFile(key);
      if (!/^enabled:\s*false[ \t]*\r?$/m.test(text.split(/^---\s*$/m)[1] ?? '')) {
        throw new Error(`${key} must be disabled before installation.`);
      }
      add(`${host.home}/.herdr/${key}`, key, text);
    }
    if (options.keys) shortcuts = { dest: `${appHome}/keys.json`, modifier: host.platform === 'darwin' ? 'cmd' : 'ctrl' };
  }
  return { dir, directories, files, hostConfig, shortcuts, outside: appHome ? source : null };
}

// This function also runs under Node on registered remotes. Keep it self-contained.
export function applyPlan(plan, dry, fs, path) {
  const manifest = path.join(plan.dir, '.install-manifest.json');
  const warnings = [];
  const changes = [];
  const id = value => process.platform === 'win32' ? path.resolve(value).toLowerCase() : path.resolve(value);
  function stat(file) {
    try { return fs.lstatSync(file); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  function read(file) {
    const entry = stat(file);
    if (!entry) return null;
    if (!entry.isFile()) throw new Error(`Not a regular file: ${file}`);
    return fs.readFileSync(file);
  }
  function protectCheckout(file) {
    if (!plan.outside) return;
    const repo = id(fs.realpathSync(plan.outside));
    let real;
    let ancestor = file;
    while (!real) {
      if (stat(ancestor)) real = path.join(fs.realpathSync(ancestor), path.relative(ancestor, file));
      else ancestor = path.dirname(ancestor);
    }
    const resolved = id(real);
    if (resolved === repo || resolved.startsWith(repo + path.sep)) throw new Error(`Refusing to install inside the plugin checkout: ${file}`);
  }
  for (const dir of plan.directories) {
    protectCheckout(dir);
    const entry = stat(dir);
    if (entry && !entry.isDirectory()) throw new Error(`Not a directory: ${dir}`);
  }
  protectCheckout(manifest);
  const installed = read(manifest);
  let prior = [];
  if (installed) {
    const value = JSON.parse(installed);
    if (value.plugin !== 'herdr-octopus' || value.version !== 1 || !Array.isArray(value.files) ||
        !value.files.every(file => typeof file === 'string' && path.isAbsolute(file))) {
      throw new Error(`Unrecognized install manifest: ${manifest}`);
    }
    prior = value.files;
  }
  const owners = new Set(prior.map(id));
  const planned = new Set();
  for (const { dest, key, text } of plan.files) {
    protectCheckout(dest);
    const resolved = id(dest);
    if (planned.has(resolved) || resolved === id(manifest)) throw new Error(`Multiple installer files target ${dest}.`);
    planned.add(resolved);
    const old = read(dest);
    const next = Buffer.from(text);
    if (old?.equals(next)) continue;
    if (old && !owners.has(resolved)) throw new Error(`Refusing to overwrite an unrelated file: ${dest}`);
    if (old && dest === plan.hostConfig) {
      const previous = JSON.parse(old).hosts;
      const incoming = JSON.parse(text).hosts;
      if (!Array.isArray(previous) || previous.some((h, i) =>
        !incoming[i] || ['on', 'home', 'root'].some(field => incoming[i][field] !== h[field]))) {
        throw new Error(`Keep the installed hosts, order and project roots from ${dest}. New remotes may be appended.`);
      }
    }
    changes.push({ dest, key, old, next });
  }
  if (plan.shortcuts) {
    const { dest, modifier } = plan.shortcuts;
    protectCheckout(dest);
    if (planned.has(id(dest))) throw new Error(`An installer file conflicts with ${dest}.`);
    const old = stat(dest)?.isFile() ? read(dest) : null;
    let bindings;
    try { bindings = old && JSON.parse(old); } catch { /* Leave unrecognized keys files alone. */ }
    const record = value => value && typeof value === 'object' && !Array.isArray(value);
    if (!record(bindings) || !Object.values(bindings).every(record)) {
      warnings.push(`Skipping shortcuts: no supported keys.json at ${dest}. Use the Octopus palette entries.`);
    } else {
      const normalizeKey = key => key.toLowerCase().split('-').sort().join('-');
      const used = new Set(Object.values(bindings).flatMap(section => Object.keys(section).map(normalizeKey)));
      let changed = false;
      for (const [letter, mod] of [['y', 'octopus'], ['j', 'octopus-fleet'], ['h', 'octopus-overview']]) {
        const key = `${modifier}-shift-${letter}`;
        const command = `mod.open:${mod}`;
        if (bindings.global?.[key] === command) continue;
        if (used.has(normalizeKey(key))) {
          warnings.push(`Skipping ${key}: already bound. Use the ${mod} palette entry.`);
          continue;
        }
        (bindings.global ??= {})[key] = command;
        changed = true;
      }
      if (changed) changes.push({ dest, key: 'app/keys.json', old, next: Buffer.from(JSON.stringify(bindings, null, 2) + '\n') });
    }
  }
  if (dry) return { warnings };

  function write({ dest, old, next }) {
    const current = read(dest);
    if (old ? !current?.equals(old) : current) throw new Error(`File changed during installation: ${dest}`);
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    if (old) {
      const staging = fs.mkdtempSync(path.join(path.dirname(dest), '.octopus-install-'));
      try {
        const file = path.join(staging, 'file');
        fs.writeFileSync(file, next, { mode: 0o600 });
        fs.renameSync(file, dest);
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    } else {
      fs.writeFileSync(dest, next, { flag: 'wx', mode: 0o600 });
    }
  }
  for (const dir of plan.directories) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Own every planned file before writing any, so a run that stops partway can always be repeated.
  const files = [...new Set([...prior, ...plan.files.map(file => file.dest)])].sort();
  const nextManifest = Buffer.from(JSON.stringify({ plugin: 'herdr-octopus', version: 1, files }, null, 2) + '\n');
  if (!installed?.equals(nextManifest)) write({ dest: manifest, old: installed, next: nextManifest });
  let backup;
  for (const { key, old } of changes) {
    if (!old) continue;
    backup ??= fs.mkdtempSync(path.join(plan.dir, 'backup-'));
    const file = path.join(backup, key);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, old, { flag: 'wx', mode: 0o600 });
  }
  for (const change of changes) write(change);
  return { warnings, backup };
}

function main(args) {
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage.trimEnd());
    return;
  }
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Run this installer with Node.js 22 or newer.');
  const options = parseArgs(args);
  const [local, ...remotes] = options.hosts;
  const info = localInfo(local);
  const hosts = [settings(local, info), ...remotes.map(opts => settings(opts, remoteInfo(info.hc, opts), info.hc))];
  if (options.mcp) for (const host of hosts) host.mcp = true;
  if (options.mutagen) hosts[0].mutagen = executable('mutagen', options.mutagen, info.home);
  const projects = options.hosts.flatMap((opts, i) => projectEntries(opts, hosts[i], i));
  const appHome = absolute(process.env.HERDR_APP_HOME || `${info.home}/.config/herdr-app`, info.home, info.platform, 'HERDR_APP_HOME');
  const localPlan = makePlan(hosts[0], { hosts, projects }, appHome, options);
  const remotePlans = hosts.slice(1).map((host, i) => makePlan(host, {
    hosts: [{ ...host, on: null }],
    projects: projects.filter(p => p.host === i + 1).map(p => ({ ...p, host: 0 })),
  }));
  const installOnRemote = (host, plan, dry) => JSON.parse(remoteExec(info.hc, host.on,
    ['/usr/bin/env', `PATH=${host.path}`, host.node, '-e',
      `const fs = require('node:fs'); try { console.log(JSON.stringify((${applyPlan.toString()})(JSON.parse(fs.readFileSync(0, 'utf8')), ${dry}, fs, require('node:path')))); } catch (e) { console.error(e.message); process.exitCode = 1; }`],
    dry ? 'Checking installation destinations' : 'Installing Octopus', JSON.stringify(plan)));
  // Preflight all destinations before modifying any host.
  applyPlan(localPlan, true, fs, path);
  remotePlans.forEach((plan, i) => installOnRemote(hosts[i + 1], plan, true));
  const report = (host, { backup, warnings }) => {
    if (backup) console.log(`${host.title}: replaced files backed up in ${backup}`);
    for (const warning of warnings) console.warn(warning);
  };
  // Remotes are updated first. If a later step fails, say where Octopus is already updated.
  const updated = [];
  try {
    remotePlans.forEach((plan, i) => {
      const result = installOnRemote(hosts[i + 1], plan, false);
      updated.push(hosts[i + 1].title);
      report(hosts[i + 1], result);
    });
    report(hosts[0], applyPlan(localPlan, false, fs, path));
  } catch (error) {
    const done = updated.length ? `Octopus is already updated on ${updated.join(', ')}. ` : '';
    error.message += `\n${done}Fix the problem and run the same command again; it is safe to repeat.`;
    throw error;
  }
  console.log(`Installed Octopus on this computer${remotes.length ? ` and ${remotes.length} remote(s)` : ''}. Open Octopus from the Herdr command palette.`);
}

// Run only as a script, so tests can import the functions. Node resolves the entry file's links, so compare real paths.
let entry = '';
try { entry = fs.realpathSync(process.argv[1]); } catch { /* Imported, or run with node -e. */ }
if (entry === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    console.error(`Octopus install: ${error.message}`);
    process.exitCode = 1;
  }
}
