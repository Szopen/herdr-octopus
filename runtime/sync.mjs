import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import nativePath, { delimiter, dirname, isAbsolute, join, posix, resolve, win32 } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const filename = fileURLToPath(import.meta.url);
const base = dirname(filename);
const state = join(base, 'sync-state');
const groupLabel = 'octopus.sync';
const groupIdPattern = /^[0-9a-f]{18}$/;
const invoke = promisify(execFile);
const ignores = ['.*', 'node_modules', 'build', 'dist', 'coverage', '__pycache__', 'target', 'DerivedData', 'Library', 'Temp', 'obj', '*.pem', '*.key', '*.p12', '*.pfx', '*.jks', '*.keystore', '*.mobileprovision', 'credentials*.json', 'secrets*', 'id_rsa*', 'id_ed25519*', 'local.properties', 'google-services.json', 'GoogleService-Info.plist', 'export_credentials.cfg'];
export const syncOptions = ['--no-global-configuration', '--mode', 'two-way-safe', '--ignore-vcs', '--symlink-mode', 'ignore', ...ignores.flatMap(pattern => ['--ignore', pattern])];

const hash = (...fields) => createHash('sha256').update(JSON.stringify(fields)).digest('hex').slice(0, 32);
const selector = id => ['--label-selector', id ? `${groupLabel}=${id}` : groupLabel];
const cleanText = value => typeof value === 'string' && value.length > 0 && !/[\x00-\x1f\x7f]/.test(value);
const describe = error => (error.stderr?.trim() || error.message).slice(-1200);

async function call(bin, args, context, { timeout = 30000, env = process.env } = {}) {
  try {
    const { stdout } = await invoke(bin, args, { env, timeout, windowsHide: true, maxBuffer: 4194304 });
    return stdout.trim();
  } catch (error) {
    const reason = error.killed ? 'The command timed out.' : describe(error);
    throw new Error(`${context}: ${reason}`, { cause: error });
  }
}

function absolutePath(value, platform) {
  if (!cleanText(value)) return null;
  let root = '/';
  if (platform === 'win32') {
    value = value.replaceAll('\\', '/');
    const drive = /^[A-Za-z]:\//.exec(value);
    const share = /^\/\/([^/]+)\/([^/]+)(?:\/|$)/.exec(value);
    if (/[<>:"|?*]/.test(drive ? value.slice(2) : value)) return null;
    if (drive) root = drive[0];
    else if (share && !/[. ]$/.test(share[1]) && !/[. ]$/.test(share[2])) root = share[0];
    else return null;
  } else if (!value.startsWith('/') || value.includes('\\')) return null;
  const rest = value.slice(root.length).replace(/\/+$/, '');
  if (rest && rest.split('/').some(part => !part || part === '.' || part === '..' ||
      (platform === 'win32' && /[. ]$/.test(part)))) return null;
  return `${root.endsWith('/') ? root : `${root}/`}${rest}`;
}

function readHosts() {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(join(base, 'hosts.json'), 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read the Octopus hosts.json configuration: ${describe(error)}`, { cause: error });
  }
  if (!Array.isArray(config?.hosts) || !config.hosts.length) throw new Error('hosts.json must contain the local host first.');
  const names = new Set();
  return config.hosts.map((host, index) => {
    const { on, platform, node, path, hc } = host ?? {};
    const home = absolutePath(host?.home, platform);
    const root = absolutePath(host?.root, platform);
    if (!(index ? (platform === 'darwin' || platform === 'linux') : platform === process.platform) ||
        (index ? !cleanText(on) || on.startsWith('-') || names.has(on) : on !== null) ||
        !home || !root ||
        (index ? !absolutePath(node, platform) || !cleanText(path) : !absolutePath(hc, platform))) {
      throw new Error(`Invalid synchronization configuration for host ${index}.`);
    }
    names.add(on);
    return { ...host, index, key: hash(on, platform, home, root), home, root };
  });
}

function absoluteExecutablePath(path) {
  return process.platform === 'win32' ? absolutePath(path, 'win32') !== null : isAbsolute(path);
}

function executable(path) {
  try {
    fs.accessSync(path, fs.constants.X_OK);
    return fs.statSync(path).isFile();
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return false;
    throw error;
  }
}

function findOnPath(name) {
  const file = name + (process.platform === 'win32' ? '.exe' : '');
  for (const directory of (process.env.PATH ?? '').split(delimiter)) {
    if (!absoluteExecutablePath(directory)) continue;
    const path = join(directory, file);
    if (executable(path)) return path;
  }
  return null;
}

function engine(local) {
  const override = process.env.MUTAGEN_PATH ?? local.mutagen;
  if (override !== undefined && (!absoluteExecutablePath(override) || !executable(override) ||
      (process.platform === 'win32' && !/\.exe$/i.test(override)))) {
    throw new Error('Use an absolute path to the Mutagen executable in MUTAGEN_PATH or --mutagen.');
  }
  const bin = override ?? findOnPath('mutagen');
  if (!bin) throw new Error('Install Mutagen and put it on PATH, or set MUTAGEN_PATH to its absolute executable path.');
  const env = { ...process.env, MUTAGEN_DATA_DIRECTORY: state, LC_ALL: 'C' };
  const ssh = sshExecutable(env);
  if (ssh) env.MUTAGEN_SSH_PATH = dirname(ssh);
  return {
    env,
    ssh,
    sync: (action, ...args) => call(bin, ['sync', action, ...args], `Mutagen ${action} failed`, { env, timeout: 85000 }),
  };
}

function sshExecutable(env) {
  const file = process.platform === 'win32' ? 'ssh.exe' : 'ssh';
  const stock = process.platform === 'win32' && process.env.SystemRoot
    ? join(process.env.SystemRoot, 'System32', 'OpenSSH', file) : null;
  const configured = env.MUTAGEN_SSH_PATH;
  if (stock && executable(stock)) return stock;
  if (!configured) return findOnPath('ssh');
  const bin = absoluteExecutablePath(configured) && join(configured, file);
  return bin && executable(bin) ? bin : null;
}

// Mutagen uses SCP-style addresses, with an optional port before the absolute path.
function parseTarget(value) {
  if (!cleanText(value)) return null;
  const match = /^(?:([a-zA-Z0-9_][a-zA-Z0-9_.-]*)@)?([a-zA-Z0-9][a-zA-Z0-9_.-]*)(?::([0-9]{1,5}))?$/.exec(value);
  if (!match || match[2].includes('..')) return null;
  const [, user = '', hostname, rawPort] = match;
  const port = Number(rawPort ?? 0);
  if (rawPort !== undefined && (port < 1 || port > 65535)) return null;
  return { user, hostname, port, login: user ? `${user}@${hostname}` : hostname };
}

async function registeredTargets(hosts, env) {
  const output = await call(hosts[0].hc, ['machine', 'ls', '--json'], 'Cannot look up Herdr machines', { env });
  const { machines } = JSON.parse(output);
  if (!Array.isArray(machines)) throw new Error('Herdr did not return a machine list.');
  return hosts.map(host => {
    if (!host.on) return null;
    const machine = machines.find(machine => machine.name === host.on);
    const target = machine?.state === 'connected' && !machine.temporary && !machine.via && parseTarget(machine.target);
    if (!target) throw new Error(`“${host.on}” must be connected through a direct SSH target (an SSH name or [user@]host[:port]).`);
    return target;
  });
}

// This same dependency-free probe runs locally, through Herdr, and over direct SSH.
function inspectEndpoint({ action, platform, home, root, project, slug }, fs, os, p, execFileSync) {
  const slash = path => process.platform === 'win32' ? path.replaceAll('\\', '/') : path;
  const same = (left, right) => p.relative(left, right) === '';
  function directory(path) {
    const entry = fs.lstatSync(path, { bigint: true });
    if (entry.isSymbolicLink() || !entry.isDirectory() || !same(fs.realpathSync.native(path), path)) {
      throw new Error(`Expected a real directory with no symlink components: ${path}`);
    }
    return `${entry.dev}:${entry.ino}`;
  }
  function git(...args) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
    return execFileSync('git', args, { env: { ...env, LC_ALL: 'C' }, encoding: 'utf8', timeout: 10000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  }
  if (process.platform !== platform || !same(fs.realpathSync.native(os.homedir()), fs.realpathSync.native(home))) {
    throw new Error('The machine operating system or home does not match the installed host configuration.');
  }
  const rootIdentity = directory(root);
  if (action === 'identify') {
    const account = [platform, os.hostname(), process.getuid?.() ?? null, directory(slash(fs.realpathSync.native(home)))];
    return { account, rootIdentity };
  }
  if (action === 'source') {
    const identity = directory(project);
    let top;
    try {
      top = git('--no-optional-locks', '-C', project, 'rev-parse', '--show-toplevel').replace(/\r?\n$/, '');
    } catch (error) {
      throw new Error(`Select a Git working-tree root. ${error.stderr?.trim() || error.message}`);
    }
    if (!same(project, top)) throw new Error('Select a Git working-tree root, not a subfolder of a repository.');
    return identity;
  }
  const parent = p.join(root, 'Herdr-Sync');
  try {
    fs.mkdirSync(parent, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  directory(parent);
  const destination = p.join(parent, slug);
  // A directory that already exists is never accepted, even if it is empty.
  fs.mkdirSync(destination, { mode: 0o700 });
  directory(destination);
  git('init', '--quiet', '--template=', '--', destination);
  return slash(destination);
}

const probeScript = `try { console.log(JSON.stringify((${inspectEndpoint})(JSON.parse(process.argv[1]),
  require('node:fs'), require('node:os'), require('node:path'), require('node:child_process').execFileSync))); }
catch (error) { console.error(error.stderr?.trim() || error.message); process.exitCode = 1; }`;
const shellQuote = value => `'${value.replaceAll("'", "'\"'\"'")}'`;

async function probe(host, action, options, { hc, env, ssh, target } = {}) {
  const request = { action, platform: host.platform, home: host.home, root: host.root, ...options };
  const context = `Cannot ${action === 'identify' ? 'verify' : action === 'source' ? 'validate the project on' : 'reserve a fresh destination on'} ${host.on ? `“${host.on}”` : 'this machine'}`;
  if (!host.on) {
    try {
      return inspectEndpoint(request, fs, os, nativePath, execFileSync);
    } catch (error) {
      throw new Error(`${context}: ${describe(error)}`, { cause: error });
    }
  }
  const args = ['/usr/bin/env', `PATH=${host.path}`, 'LC_ALL=C', host.node, '--input-type=commonjs', '-e', probeScript, JSON.stringify(request)];
  const output = ssh
    ? await call(ssh, ['-T', '-oBatchMode=yes', '-oStrictHostKeyChecking=yes', '-oConnectTimeout=8',
        ...(target.port ? ['-p', String(target.port)] : []), '--', target.login, args.map(shellQuote).join(' ')], `${context} over SSH`, { env })
    : await call(hc, ['exec', '--on', host.on, '--timeout', '25', '--', ...args], `${context} through Herdr`, { env });
  return JSON.parse(output);
}

function samePath(left, right, platform) {
  return (platform === 'win32' ? win32 : posix).relative(left, right) === '';
}

function sessionFilesExist() {
  try {
    // Mutagen leaves the daemon and data directories behind after all sessions stop.
    return fs.readdirSync(join(state, 'sessions')).some(name => !name.startsWith('.'));
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

async function sessions(sync) {
  if (!sessionFilesExist()) return [];
  const result = JSON.parse(await sync('list', ...selector(), '--template', '{{json .}}'));
  if (!Array.isArray(result) || result.some(session => !groupIdPattern.test(session.labels?.[groupLabel]))) {
    throw new Error('Mutagen returned an invalid Octopus session list.');
  }
  return result;
}

function groups(records, hosts) {
  const indexes = new Map(hosts.map(({ key, index }) => [key, index]));
  const result = new Map();
  for (const session of records) {
    const { alpha, beta, labels } = session;
    const id = labels[groupLabel];
    const source = indexes.get(labels['octopus.source']);
    const peer = indexes.get(labels['octopus.peer']);
    const group = result.get(id) ?? { id, host: source ?? -1, paths: Array(hosts.length).fill(null), links: 0, conflicts: 0, issues: [] };
    if (source === undefined || peer === undefined) {
      const issue = 'An endpoint no longer matches the installed configuration. Stop this group before starting another.';
      if (!group.issues.includes(issue)) group.issues.push(issue);
    }
    if (source !== undefined) group.paths[source] = absolutePath(alpha.path, hosts[source].platform);
    if (peer !== undefined) group.paths[peer] = absolutePath(beta.path, hosts[peer].platform);
    group.links++;
    group.conflicts += (session.conflicts?.length ?? 0) + (session.excludedConflicts ?? 0);
    if (session.lastError || session.paused || !alpha.connected || !beta.connected || !session.successfulCycles || session.status?.startsWith('halted-')) {
      group.issues.push(session.lastError || (session.paused ? 'Paused' : session.status) || 'Waiting for synchronization.');
    }
    for (const endpoint of [alpha, beta]) {
      for (const problem of [endpoint.scanProblems?.[0], endpoint.transitionProblems?.[0]]) {
        if (problem) group.issues.push(`${problem.path}: ${problem.error}`);
      }
    }
    result.set(id, group);
  }
  for (const session of records) {
    const group = result.get(session.labels[groupLabel]);
    if (group.links !== Number(session.labels['octopus.peers'])) {
      const issue = 'This synchronization group does not have all of its links. Stop it and start again.';
      if (!group.issues.includes(issue)) group.issues.push(issue);
    }
  }
  return [...result.values()];
}

function verifyExistingEndpoints(records, live) {
  for (const { alpha, beta, labels } of records) {
    for (const [endpoint, role] of [[alpha, 'source'], [beta, 'peer']]) {
      const host = live.get(labels[`octopus.${role}`]);
      const target = host?.target;
      if (!host || labels[`octopus.${role}-identity`] !== host.identity || (target
        ? endpoint.protocol !== 'ssh' || (endpoint.user ?? '') !== target.user || endpoint.host !== target.hostname || (endpoint.port ?? 0) !== target.port
        : endpoint.protocol !== 'local')) {
        throw new Error(`The endpoints for synchronization group ${labels[groupLabel]} have changed. Stop it before starting a new group.`);
      }
    }
  }
}

function endpointURL(target, path) {
  return target ? `${target.login}:${target.port ? `${target.port}:` : ''}${path}` : path;
}

async function changeSync(operation) {
  const lock = join(base, 'sync.lock');
  try {
    fs.closeSync(fs.openSync(lock, 'wx', 0o600));
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Another synchronization change is in progress. If it was interrupted, remove sync.lock from the Octopus runtime folder after that command has ended.');
    throw error;
  }
  try {
    return await operation();
  } finally {
    fs.unlinkSync(lock);
  }
}

async function start(hosts, selected, input) {
  if (hosts.length < 2) throw new Error('Configure at least one remote host before starting synchronization.');
  const source = hosts[selected];
  if (!source) throw new Error('Select a configured synchronization host.');
  const path = absolutePath(input, source.platform);
  const pathAPI = source.platform === 'win32' ? win32 : posix;
  const name = path && pathAPI.basename(path);
  if (!name || name.startsWith('.') || name.toLowerCase() === 'herdr-sync' ||
      !samePath(pathAPI.dirname(path), source.root, source.platform)) {
    throw new Error('Select one non-hidden Git working-tree root directly under the configured project root, outside Herdr-Sync.');
  }

  return changeSync(async () => {
    const { sync, env, ssh } = engine(hosts[0]);
    if (!ssh) throw new Error('OpenSSH is required for synchronization. Add ssh and scp to PATH.');
    const hc = hosts[0].hc;
    const viaHerdr = { hc, env };
    const targets = await registeredTargets(hosts, env);
    const live = new Map(await Promise.all(hosts.map(async host => {
      const target = targets[host.index];
      const identity = await probe(host, 'identify', {}, viaHerdr);
      if (target) {
        const direct = await probe(host, 'identify', {}, { env, ssh, target });
        if (JSON.stringify(direct) !== JSON.stringify(identity)) {
          throw new Error(`The direct SSH target for “${host.on}” is not the same account and project root as its Herdr connection.`);
        }
      }
      return [host.key, { target, account: hash(identity.account), identity: hash(identity) }];
    })));
    if (new Set([...live.values()].map(host => host.account)).size !== hosts.length) {
      throw new Error('Configured synchronization hosts must identify different machine accounts.');
    }
    const project = hash(live.get(source.key).account, await probe(source, 'source', { project: path }, viaHerdr));
    const current = await sessions(sync);
    verifyExistingEndpoints(current, live);
    if (current.some(({ alpha, labels }) => labels['octopus.project'] === project ||
        (labels['octopus.source'] === source.key && samePath(alpha.path, path, source.platform)))) {
      throw new Error('This project already has an active synchronization group.');
    }

    const id = randomBytes(9).toString('hex');
    const slug = `${name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 40)}-${id}`;
    const peers = hosts.filter(host => host.index !== selected);
    const reservations = await Promise.allSettled(peers.map(host => probe(host, 'reserve', { slug }, viaHerdr)));
    const failedReservation = reservations.find(result => result.status === 'rejected');
    if (failedReservation) throw failedReservation.reason;
    const alpha = endpointURL(targets[selected], path);
    try {
      // Register every link before letting any of them copy or delete files.
      for (const [i, peer] of peers.entries()) {
        const labels = [
          `${groupLabel}=${id}`, `octopus.project=${project}`, `octopus.peers=${peers.length}`,
          `octopus.source=${source.key}`, `octopus.source-identity=${live.get(source.key).identity}`,
          `octopus.peer=${peer.key}`, `octopus.peer-identity=${live.get(peer.key).identity}`,
        ];
        await sync('create', ...syncOptions, '--paused', '--name', `octopus-${id}-${i + 1}`, '--label', labels.join(','),
          alpha, endpointURL(targets[peer.index], reservations[i].value));
      }
      await sync('resume', ...selector(id));
      const result = groups(await sessions(sync), hosts);
      if (!result.some(group => group.id === id && group.links === peers.length)) {
        throw new Error('Mutagen did not report all newly created links.');
      }
      return result;
    } catch (error) {
      try {
        // The create or resume client may fail after Mutagen has accepted the request.
        await sync('terminate', ...selector(id));
      } catch (rollbackError) {
        throw new Error(`${describe(error)}\nCould not roll back synchronization group ${id}: ${describe(rollbackError)}. Refresh and stop the group before trying again.`, { cause: error });
      }
      throw error;
    }
  });
}

async function main(args) {
  const [action, arg, path] = args;
  if (action === 'list' && args.length === 1) {
    if (!sessionFilesExist()) return [];
    const hosts = readHosts();
    return groups(await sessions(engine(hosts[0]).sync), hosts);
  }
  if (action === 'stop' && args.length === 2 && groupIdPattern.test(arg)) {
    if (!sessionFilesExist()) return [];
    return changeSync(async () => {
      const hosts = readHosts();
      const { sync } = engine(hosts[0]);
      await sync('terminate', ...selector(arg));
      const remaining = await sessions(sync);
      return remaining.length ? groups(remaining, hosts) : [];
    });
  }
  if (action === 'start' && args.length === 3 && /^(?:0|[1-9][0-9]*)$/.test(arg)) {
    return start(readHosts(), Number(arg), path);
  }
  throw new Error('Usage: sync.mjs list | start <host index> <absolute project path> | stop <group id>');
}

if (resolve(process.argv[1] || '') === filename) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2))));
  } catch (error) {
    console.error(describe(error));
    process.exitCode = 1;
  }
}
