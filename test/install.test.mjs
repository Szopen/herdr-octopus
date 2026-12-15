import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as install from '../install.mjs';

// A namespace import: a function that a later step exports is undefined until then, so only its tests fail.
const { parseArgs, settings, template, makePlan, applyPlan, localInfo, remoteInfo } = install;
const installer = fileURLToPath(new URL('../install.mjs', import.meta.url));
const folders = [];
after(() => { for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true }); });
function folder() {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'octopus-install-'));
  folders.push(dir);
  return dir;
}
// For child processes: nothing on PATH and an empty home, so an installer run could find no tool and change nothing.
const isolated = () => ({ PATH: '', HOME: folder() });

test('importing the installer runs nothing', () => {
  const code = `const m = await import(${JSON.stringify(pathToFileURL(installer).href)}); console.log(Object.keys(m).join(' '));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: isolated() });
  assert.equal(result.stderr, '');
  assert.equal(result.status, 0);
  const names = result.stdout.trim().split(' ');
  for (const name of ['parseArgs', 'settings', 'template', 'makePlan', 'applyPlan']) assert.ok(names.includes(name), name);
});

test('the installer still runs as a script, also through a symbolic link', { skip: process.platform === 'win32' }, () => {
  const link = path.join(folder(), 'install.mjs');
  fs.symlinkSync(installer, link);
  for (const file of [installer, link]) {
    const result = spawnSync(process.execPath, [file, '--help'], { encoding: 'utf8', env: isolated() });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /^Install Herdr Octopus/);
  }
});

test('each host can name its default agent and override the agent executables', () => {
  const { hosts } = parseArgs(['--agent', 'claude', '--claude', '~/bin/claude', '--remote', 'studio', '--omp', '/opt/omp', '--agent', 'omp']);
  assert.deepEqual(hosts, [
    { on: null, projects: [], agent: 'claude', claude: '~/bin/claude' },
    { on: 'studio', projects: [], omp: '/opt/omp', agent: 'omp' },
  ]);
  assert.throws(() => parseArgs(['--agent', 'codex']), { message: 'Unknown agent codex. Choose one of: omp, claude.' });
  assert.throws(() => parseArgs(['--agent', 'omp', '--agent', 'claude']), { message: '--agent is set twice for this computer.' });
  assert.throws(() => parseArgs(['--remote', 'studio', '--claude', '/a', '--claude', '/b']), { message: '--claude is set twice for studio.' });
  assert.throws(() => parseArgs(['--claude']), { message: '--claude needs a value. See --help.' });
  assert.throws(() => parseArgs(['--codex', '/bin/codex']), { message: 'Unknown option --codex. See --help.' });
});

// Executable files that discovery finds but never runs.
function tools(dir, ...names) {
  return Object.fromEntries(names.map(name => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    return [name, file];
  }));
}

test('this computer needs Node.js and Herdr Core, while each agent is optional', { skip: process.platform === 'win32' }, () => {
  const dir = folder();
  const found = tools(dir, 'hc', 'claude');
  const saved = process.env.PATH;
  process.env.PATH = dir;
  try {
    const info = localInfo({});
    assert.equal(info.omp, null);
    assert.equal(info.claude, found.claude);
    assert.equal(info.hc, found.hc);
    assert.throws(() => localInfo({ omp: path.join(dir, 'missing') }),
      { message: "Can't find an executable omp. Put it on PATH or supply --omp with its absolute path." });
    fs.rmSync(found.hc);
    assert.throws(() => localInfo({}), { message: "Can't find an executable hc. Put it on PATH or supply --hc with its absolute path." });
  } finally {
    process.env.PATH = saved;
  }
});

// Runs the remote probe on this computer in place of hc exec. The probe only looks for files and runs Node.js.
function probeHere(localHC, on, argv) {
  const result = spawnSync(argv[0], argv.slice(1), { encoding: 'utf8', env: { HOME: folder(), PATH: '/usr/bin:/bin' } });
  if (result.status !== 0) throw new Error(`${on}: ${result.stderr.trim()}`);
  return result.stdout;
}

test('the remote probe treats each agent as optional but checks an override', { skip: process.platform === 'win32' }, () => {
  const dir = folder();
  const found = tools(dir, 'hc', 'claude');
  const opts = { on: 'studio', projects: [], node: process.execPath, hc: found.hc, claude: found.claude };
  const info = remoteInfo('/usr/bin/hc', opts, { remoteExec: probeHere });
  assert.equal(info.node, process.execPath);
  assert.equal(info.hc, found.hc);
  assert.equal(info.claude, found.claude);
  assert.equal(typeof info.omp, 'string'); // Empty unless this computer has OMP in a standard folder.
  const missing = path.join(dir, 'missing');
  assert.throws(() => remoteInfo('/usr/bin/hc', { ...opts, omp: missing }, { remoteExec: probeHere }),
    { message: `studio: Not executable: ${missing}` });
});

const bins = { node: '/usr/bin/node', hc: '/usr/bin/hc', omp: '/opt/bin/omp', claude: '/opt/bin/claude' };
// What discovery reports for a host. Pass the agents it found.
const info = (found = { omp: bins.omp, claude: bins.claude }) =>
  ({ home: '/home/ada', platform: 'linux', node: bins.node, hc: bins.hc, path: '/usr/local/bin:/usr/bin:/bin', ...found });

// A host that answers the installer's commands from a script. Nothing is run.
// A version of null makes --version fail.
function machine({ omp = '19.6.1', claude = '2.1.325' } = {}) {
  const calls = [];
  const warnings = [];
  const version = (name, value, text) => {
    if (value === null) throw new Error(`Reading the ${name} version: exit 1`);
    return text;
  };
  const replies = {
    '--version': bin => (bin.endsWith('/omp') ? version('OMP', omp, `omp/${omp}`) : version('Claude Code', claude, `${claude} (Claude Code)`)),
    'config get modelRoles --json': () => JSON.stringify({ value: { default: 'lab/fast' } }),
    'config get defaultThinkingLevel --json': () => JSON.stringify({ value: 'high' }),
    'models --json --no-extensions': () => JSON.stringify({ models: [
      { kind: 'chat', provider: 'lab', id: 'fast', selector: 'lab/fast', thinking: ['low', 'high'] },
      { kind: 'chat', provider: 'lab', id: 'deep', selector: 'lab/deep', thinking: [] },
    ] }),
  };
  const reply = (on, argv) => {
    calls.push({ on, argv });
    const [bin, ...args] = on ? argv.slice(2) : argv;
    const answer = replies[args.join(' ')];
    if (!answer) throw new Error(`Unexpected command: ${argv.join(' ')}`);
    return answer(bin);
  };
  return {
    calls,
    warnings,
    invoke: (bin, args) => reply(null, [bin, ...args]),
    remoteExec: (localHC, on, argv) => reply(on, argv),
    warn: message => warnings.push(message),
  };
}
const local = (args, found, sys = machine()) => settings(parseArgs(args).hosts[0], info(found), bins.hc, sys);

test('the default agent is the --agent value, else OMP, else the only agent found', () => {
  assert.equal(local(['--agent', 'claude', '--model', 'sonnet']).agent, 'claude');
  assert.equal(local([]).agent, 'omp');
  assert.equal(local(['--model', 'sonnet'], { claude: bins.claude }).agent, 'claude');
  assert.throws(() => local([], {}),
    { message: 'Local: no supported agent found. Install OMP or Claude Code, or pass --omp or --claude.' });
  assert.throws(() => local(['--agent', 'omp'], { claude: bins.claude }),
    { message: 'Local: OMP is not installed. Install it or pass --omp with its absolute path.' });
});

test('an agent the user asked for must pass its version check', () => {
  const old = () => machine({ claude: '2.0.76' });
  assert.throws(() => local(['--claude', bins.claude], undefined, old()), { message: 'Local: Claude Code 2.0.76 is older than 2.1.112.' });
  assert.throws(() => local(['--agent', 'claude', '--model', 'sonnet'], undefined, old()), { message: 'Local: Claude Code 2.0.76 is older than 2.1.112.' });
  assert.throws(() => local(['--agent', 'claude', '--model', 'sonnet'], undefined, machine({ claude: 'unknown' })),
    { message: 'Local: cannot read the Claude Code version.' });
  assert.throws(() => local(['--omp', bins.omp], undefined, machine({ omp: '18.2.0' })), { message: 'Local: OMP 18.2.0 is older than 19.0.0.' });
});

test('an agent only found on PATH is left out with a warning when its version is too old or unreadable', () => {
  const old = machine({ claude: '2.0.76' });
  const host = local([], undefined, old);
  assert.deepEqual([host.agent, host.agents], ['omp', { omp: { bin: bins.omp, version: '19.6.1' } }]);
  assert.deepEqual(old.warnings, ['Local: Claude Code 2.0.76 is older than 2.1.112 and will not be offered. Update it and run the installer again.']);
  for (const claude of ['unknown', null]) {
    const sys = machine({ claude });
    assert.deepEqual(Object.keys(local([], undefined, sys).agents), ['omp']);
    assert.deepEqual(sys.warnings, ['Local: cannot read the Claude Code version; it will not be offered.']);
  }
  const alone = machine({ omp: '18.2.0' });
  assert.throws(() => local([], { omp: bins.omp }, alone),
    { message: 'Local: no supported agent found. Install OMP or Claude Code, or pass --omp or --claude.' });
  assert.deepEqual(alone.warnings, ['Local: OMP 18.2.0 is older than 19.0.0 and will not be offered. Update it and run the installer again.']);
});

test('Claude Code needs an explicit model and an effort level it knows', () => {
  const claude = args => local(args, { claude: bins.claude });
  assert.throws(() => claude([]), { message: 'Local: specify --model for Claude Code, for example --model sonnet.' });
  assert.throws(() => claude(['--model', 'not a model']),
    { message: 'Local: --model not a model is not a Claude Code model. Use an alias such as sonnet or a full model ID.' });
  assert.throws(() => claude(['--model', 'sonnet', '--effort', 'auto']),
    { message: 'Local: Claude Code does not support --effort auto. Available levels: none, low, medium, high, xhigh, max' });
  const host = claude(['--model', 'claude-opus-4-5[1m]', '--effort', 'none']);
  assert.deepEqual([host.model, host.effort], ['claude-opus-4-5[1m]', '']);
});

test('a host entry records each installed agent and the default agent’s model', () => {
  const sys = machine();
  assert.deepEqual(local([], undefined, sys), {
    title: 'Local', on: null, home: '/home/ada', omp: bins.omp, hc: bins.hc, node: bins.node,
    templates: '/home/ada/.config/herdr-core/templates', root: '/home/ada', path: '',
    agent: 'omp', agents: { omp: { bin: bins.omp, version: '19.6.1' }, claude: { bin: bins.claude, version: '2.1.325' } },
    model: 'lab/fast', effort: 'high', platform: 'linux',
  });
  const opts = parseArgs(['--remote', 'studio', '--model', 'sonnet', '--effort', 'high']).hosts[1];
  const studio = settings(opts, info({ claude: bins.claude }), bins.hc, sys);
  assert.deepEqual(studio, {
    title: 'studio', on: 'studio', home: '/home/ada', hc: bins.hc, node: bins.node,
    templates: '/home/ada/.config/herdr-core/templates', root: '/home/ada', path: '/usr/bin:/opt/bin:/usr/local/bin:/bin',
    agent: 'claude', agents: { claude: { bin: bins.claude, version: '2.1.325' } },
    model: 'sonnet', effort: 'high', platform: 'linux',
  });
  assert.deepEqual(sys.calls.at(-1), { on: 'studio', argv: ['/usr/bin/env', `PATH=${studio.path}`, bins.claude, '--version'] });
});

test('an install from before agents existed upgrades in place', () => {
  const home = folder();
  const host = settings(parseArgs([]).hosts[0], { ...info(), home }, bins.hc, machine());
  const dir = path.join(home, '.herdr', 'octopus');
  const config = path.join(dir, 'hosts.json');
  const { agent, agents, ...before } = host;
  const old = `${JSON.stringify({ hosts: [before], projects: [] }, null, 2)}\n`;
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(config, old);
  fs.writeFileSync(path.join(dir, '.install-manifest.json'), JSON.stringify({ plugin: 'herdr-octopus', version: 1, files: [config] }));
  const { backup } = applyPlan(makePlan(host, { hosts: [host], projects: [] }, null, {}), false, fs, path);
  const installed = JSON.parse(fs.readFileSync(config, 'utf8')).hosts[0];
  assert.deepEqual([installed.agent, installed.agents], [agent, agents]);
  assert.equal(fs.readFileSync(path.join(backup, 'runtime', 'hosts.json'), 'utf8'), old);
  const moved = { ...host, root: path.join(home, 'Projects') };
  assert.throws(() => applyPlan(makePlan(moved, { hosts: [moved], projects: [] }, null, {}), true, fs, path),
    /Keep the installed hosts, order and project roots/);
});
