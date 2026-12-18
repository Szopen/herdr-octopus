import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as install from '../install.mjs';
import { adapters } from '../runtime/agents/index.mjs';
import { agentIds, agents } from '../runtime/agents/meta.mjs';
import { roleIds, roles } from '../runtime/roles.mjs';

// A namespace import: a function that a later step exports is undefined until then, so only its tests fail.
const { parseArgs, settings, template, makePlan, applyPlan, localInfo, remoteInfo, executable } = install;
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

// A test folder for the remote probe, with spaces in the home folder. Its node prints what the probe's Node.js
// program reports, which keeps these tests fast; the end-to-end tests below run the probe with Node.js itself.
// It sits in its own folder because that folder joins the probe's PATH.
function probeHost() {
  const dir = folder();
  const home = path.join(dir, 'home dir');
  const node = path.join(dir, 'node', 'node');
  fs.mkdirSync(path.dirname(node));
  fs.writeFileSync(node, `#!/bin/sh
shift 2
printf '{"home":"%s","platform":"linux","version":"22.0.0","path":"%s","node":"%s","omp":"%s","hc":"%s","claude":"%s"}\\n' "$HOME" "$PATH" "$1" "$2" "$3" "$4"
`, { mode: 0o755 });
  const bin = name => {
    const file = path.join(home, name);
    fs.mkdirSync(file, { recursive: true });
    return file;
  };
  return { dir, home, node, local: bin('.local/bin'), opt: bin('opt'), system: bin('system'), tools: bin('my tools') };
}

// Runs the remote probe here under the given shell, in place of hc exec. The probe also searches fixed folders
// such as /opt/homebrew/bin; they are pointed into the test folder, so this computer's tools cannot change the result.
function probe(shell, host, PATH, opts = {}) {
  const fixed = { '/opt/homebrew/bin:/usr/local/bin:': `${host.opt}:`, '/usr/bin:/bin:/usr/sbin:/sbin"': `${host.system}"` };
  const remoteExec = (localHC, on, argv) => {
    assert.deepEqual(argv.slice(0, 2), ['/bin/sh', '-c']);
    let script = argv[2];
    for (const [text, dirs] of Object.entries(fixed)) {
      assert.equal(script.split(text).length, 2, `The probe searches ${text} once.`);
      script = script.replace(text, () => dirs);
    }
    const result = spawnSync(shell, ['-c', script, ...argv.slice(3)], { encoding: 'utf8', env: { HOME: host.home, PATH } });
    if (result.status !== 0) throw new Error(`${on}: ${result.stderr.trim()}`);
    return result.stdout;
  };
  return remoteInfo('/usr/bin/hc', { on: 'studio', projects: [], node: host.node, ...opts }, { remoteExec });
}

// dash is /bin/sh on Debian and Ubuntu.
for (const shell of ['/bin/sh', '/bin/dash'].filter(file => fs.existsSync(file))) {
  test(`the remote probe under ${shell} finds each agent and treats it as optional`, { skip: process.platform === 'win32' }, () => {
    const host = probeHost();
    const { omp } = tools(host.local, 'omp');
    const { claude } = tools(host.opt, 'claude');
    const { hc } = tools(host.tools, 'hc');
    const both = probe(shell, host, host.tools);
    assert.deepEqual([both.node, both.hc, both.omp, both.claude, both.home], [host.node, hc, omp, claude, host.home]);
    assert.ok(both.path.startsWith(`${path.dirname(host.node)}:${host.home}/.bun/bin:${host.local}:${host.opt}:${host.tools}:`), both.path);
    const agentsFound = () => {
      const found = probe(shell, host, host.tools);
      return [found.omp, found.claude];
    };
    fs.rmSync(claude);
    assert.deepEqual(agentsFound(), [omp, '']);
    fs.rmSync(omp);
    assert.deepEqual(agentsFound(), ['', '']);
    fs.rmSync(hc);
    assert.throws(() => probe(shell, host, host.tools), { message: 'studio: Tool not found: hc (set --hc)' });
  });

  test(`the remote probe under ${shell} checks overrides, also with spaces in the path`, { skip: process.platform === 'win32' }, () => {
    const host = probeHost();
    const { hc, 'claude code': spaced } = tools(host.tools, 'hc', 'claude code');
    const missing = path.join(host.dir, 'missing');
    assert.throws(() => probe(shell, host, host.tools, { omp: missing }), { message: `studio: Not executable: ${missing}` });
    assert.throws(() => probe(shell, host, host.tools, { claude: 'claude' }), { message: 'studio: Use an absolute path for --claude' });
    const found = probe(shell, host, '/nowhere', { hc, claude: spaced, omp: '~/my tools/hc' });
    assert.deepEqual([found.hc, found.claude, found.omp], [hc, spaced, hc]);
  });

  test(`the remote probe under ${shell} skips a file named like an agent that cannot run`, { skip: process.platform === 'win32' }, () => {
    const host = probeHost();
    const { hc } = tools(host.tools, 'hc');
    const plain = path.join(host.dir, 'plain');
    fs.mkdirSync(path.join(plain, 'omp'), { recursive: true });
    fs.writeFileSync(path.join(plain, 'claude'), '#!/bin/sh\n', { mode: 0o644 });
    const found = () => {
      const info = probe(shell, host, `${plain}:${host.tools}`);
      return [info.hc, info.omp, info.claude];
    };
    assert.deepEqual(found(), [hc, '', '']);
    const later = tools(host.tools, 'claude', 'omp');
    assert.deepEqual(found(), [hc, later.omp, later.claude]);
  });
}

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
    '--version': bin => (/\/omp(?:\.exe)?$/.test(bin) ? version('OMP', omp, `omp/${omp}`) : version('Claude Code', claude, `${claude} (Claude Code)`)),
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
  const tooOld = { message: `Local: Claude Code 2.0.76 at ${bins.claude} is older than 2.1.112. Update Claude Code and run the installer again.` };
  assert.throws(() => local(['--claude', bins.claude], undefined, old()), tooOld);
  assert.throws(() => local(['--agent', 'claude', '--model', 'sonnet'], undefined, old()), tooOld);
  assert.throws(() => local(['--agent', 'claude', '--model', 'sonnet'], undefined, machine({ claude: 'unknown' })),
    { message: `Local: cannot read the Claude Code version from ${bins.claude}. Update Claude Code and run the installer again.` });
  assert.throws(() => local(['--omp', bins.omp], undefined, machine({ omp: '18.2.0' })),
    { message: `Local: OMP 18.2.0 at ${bins.omp} is older than 19.0.0. Update OMP and run the installer again.` });
  // A failing --version keeps its own error, which names the executable.
  const failing = machine({ claude: null });
  failing.invoke = (bin, args, { label }) => { throw new Error(`${label}: exit 1`); };
  assert.throws(() => local(['--claude', bins.claude], undefined, failing),
    { message: `Reading the Claude Code version from ${bins.claude}: exit 1` });
});

test('an agent only found on PATH is left out with a warning when its version is too old or unreadable', () => {
  const old = machine({ claude: '2.0.76' });
  const host = local([], undefined, old);
  assert.deepEqual([host.agent, host.agents], ['omp', { omp: { bin: bins.omp, version: '19.6.1' } }]);
  assert.deepEqual(old.warnings, [`Local: Claude Code 2.0.76 at ${bins.claude} is older than 2.1.112 and will not be offered. Update it and run the installer again.`]);
  for (const claude of ['unknown', null]) {
    const sys = machine({ claude });
    assert.deepEqual(Object.keys(local([], undefined, sys).agents), ['omp']);
    assert.deepEqual(sys.warnings, [`Local: cannot read the Claude Code version from ${bins.claude}; it will not be offered.`]);
  }
  // With --agent claude, OMP is no longer the preferred agent, so an outdated OMP only warns.
  const flipped = machine({ omp: '18.2.0' });
  const claude = local(['--agent', 'claude', '--model', 'sonnet'], undefined, flipped);
  assert.deepEqual([claude.agent, Object.keys(claude.agents), claude.omp], ['claude', ['claude'], undefined]);
  assert.deepEqual(flipped.warnings, [`Local: OMP 18.2.0 at ${bins.omp} is older than 19.0.0 and will not be offered. Update it and run the installer again.`]);
});

test('an outdated or unreadable OMP stops the install instead of making Claude Code the default', () => {
  const studio = args => settings(parseArgs(['--remote', 'studio', ...args]).hosts[1], info(), bins.hc, machine({ omp: '18.2.0' }));
  for (const args of [[], ['--model', 'sonnet'], ['--claude', bins.claude, '--model', 'sonnet']]) {
    const sys = machine({ omp: '18.2.0' });
    assert.throws(() => local(args, undefined, sys),
      { message: `Local: OMP 18.2.0 at ${bins.omp} is older than 19.0.0. Update OMP, or pass --agent claude to make Claude Code the default agent.` });
    assert.deepEqual(sys.warnings, []);
    // Nothing runs after the version checks: no model is read and no default is chosen.
    assert.deepEqual(sys.calls.map(call => call.argv.at(-1)), ['--version', '--version']);
  }
  assert.throws(() => studio(['--model', 'sonnet']),
    { message: `studio: OMP 18.2.0 at ${bins.omp} is older than 19.0.0. Update OMP, or pass --remote studio --agent claude to make Claude Code the default agent.` });
  assert.throws(() => local([], undefined, machine({ omp: null })),
    { message: `Local: cannot read the OMP version from ${bins.omp}. Update OMP, or pass --agent claude to make Claude Code the default agent.` });
  // Without another usable agent there is nothing to switch to.
  for (const found of [{ omp: bins.omp }, undefined]) {
    const sys = machine({ omp: '18.2.0', claude: '2.0.76' });
    assert.throws(() => local([], found, sys),
      { message: `Local: OMP 18.2.0 at ${bins.omp} is older than 19.0.0. Update OMP and run the installer again.` });
    assert.deepEqual(sys.warnings, []);
  }
  const alone = machine({ claude: '2.0.76' });
  assert.throws(() => local(['--model', 'sonnet'], { claude: bins.claude }, alone),
    { message: `Local: Claude Code 2.0.76 at ${bins.claude} is older than 2.1.112. Update Claude Code and run the installer again.` });
});

test('several agents without OMP stop and ask for --agent', () => {
  // Only two agents exist today. Register a third for this test so the rule can be reached.
  agents.codex = { ...agents.claude, id: 'codex', title: 'Codex', bin: 'codex' };
  agentIds.push('codex');
  try {
    const found = { claude: bins.claude, codex: '/opt/bin/codex' };
    const sys = machine();
    assert.throws(() => local(['--model', 'sonnet'], found, sys),
      { message: 'Local: found Claude Code at /opt/bin/claude, Codex at /opt/bin/codex. Pass --agent with one of claude, codex to choose the default agent.' });
    assert.deepEqual(sys.calls, []);
    assert.throws(() => settings(parseArgs(['--remote', 'studio']).hosts[1], info(found), bins.hc, machine()),
      { message: 'studio: found Claude Code at /opt/bin/claude, Codex at /opt/bin/codex. Pass --remote studio --agent with one of claude, codex to choose the default agent.' });
    assert.equal(local(['--agent', 'claude', '--model', 'sonnet'], found).agent, 'claude');
    assert.equal(local([], { ...found, omp: bins.omp }).agent, 'omp');
  } finally {
    delete agents.codex;
    agentIds.splice(agentIds.indexOf('codex'), 1);
  }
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
  assert.throws(() => settings(parseArgs(['--remote', 'studio']).hosts[1], info({ claude: bins.claude }), bins.hc, machine()),
    { message: 'studio: specify --remote studio --model for Claude Code, for example --remote studio --model sonnet.' });
});

test('a line break or other control character in a remote PATH is rejected before it reaches a template', () => {
  for (const reported of ['/usr/bin\n---\n/bin', '/usr/bin:/opt/a\rb', '/usr/bin:/opt/\u001b[31m', '/usr/bin:/opt/\u007f']) {
    const sys = machine();
    assert.throws(() => settings(parseArgs(['--remote', 'studio']).hosts[1], { ...info(), path: reported }, bins.hc, sys),
      { message: 'studio: the remote PATH contains a line break or another control character. Fix PATH in the shell startup files on studio and run the installer again.' });
    assert.deepEqual(sys.calls, []);
  }
});

test('on Windows a .cmd or .bat wrapper gets a message that a native .exe is required', () => {
  const present = new Set(['C:\\tools\\claude.cmd', 'C:\\npm\\omp.bat', 'D:\\later\\omp.exe', 'C:\\npm\\node.cmd', 'C:\\bin\\hc.exe']);
  const files = {
    accessSync(file) { if (!present.has(file)) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' }); },
    statSync: () => ({ isFile: () => true }),
  };
  const warnings = [];
  const windows = PATH => ({ platform: 'win32', PATH, files, warn: message => warnings.push(message) });
  const home = 'C:/Users/ada';
  assert.equal(executable('claude', undefined, home, true, windows('C:\\tools;C:\\bin')), null);
  assert.deepEqual(warnings, ['Skipping C:/tools/claude.cmd: a native claude.exe is required, not a .cmd or .bat wrapper. Put claude.exe on PATH or pass --claude with its absolute path.']);
  // A native executable later on PATH wins over a wrapper.
  assert.equal(executable('omp', undefined, home, true, windows('C:\\npm;D:\\later')), 'D:/later/omp.exe');
  assert.throws(() => executable('node', undefined, home, false, windows('C:\\npm')),
    { message: "Can't use C:/npm/node.cmd: a native node.exe is required, not a .cmd or .bat wrapper. Put node.exe on PATH or supply --node with its absolute path." });
  assert.throws(() => executable('claude', 'C:\\tools\\claude.cmd', home, true, windows('')),
    { message: "Can't use --claude C:/tools/claude.cmd: a native claude.exe is required, not a .cmd or .bat wrapper. Pass the absolute path of claude.exe." });
  assert.throws(() => executable('omp', '~/AppData/npm/omp.BAT', home, true, windows('')),
    { message: "Can't use --omp C:/Users/ada/AppData/npm/omp.BAT: a native omp.exe is required, not a .cmd or .bat wrapper. Pass the absolute path of omp.exe." });
  assert.equal(executable('hc', undefined, home, false, windows('C:\\bin')), 'C:/bin/hc.exe');
  assert.throws(() => executable('hc', undefined, home, false, windows('C:\\tools')),
    { message: "Can't find an executable hc. Put it on PATH or supply --hc with its absolute path." });
  assert.equal(warnings.length, 1);
});

// Discovery on a faked Windows computer with these files, then the host's settings. Node.js runs this test, so its
// own path is no Windows path: discovery gets a native node.exe in its place. localInfo() reads the home folder and
// platform from this process, so settings() is given Windows ones.
function windowsHost(args, present, sys = machine()) {
  const files = {
    accessSync(file) { if (!present.includes(file)) throw Object.assign(new Error(`ENOENT: ${file}`), { code: 'ENOENT' }); },
    statSync: () => ({ isFile: () => true }),
  };
  const PATH = [...new Set(present.map(file => path.win32.dirname(file)))].join(';');
  sys.executable = (name, override, home, optional, env) => (name === 'node' ? 'C:/node/node.exe' :
    executable(name, override, 'C:/Users/ada', optional, { platform: 'win32', PATH, files, warn: sys.warn, ...env }));
  const opts = parseArgs(args).hosts[0];
  const found = localInfo(opts, sys);
  return settings(opts, { ...found, home: 'C:/Users/ada', platform: 'win32' }, found.hc, sys);
}
const native = name => `a native ${name}.exe is required, not a .cmd or .bat wrapper.`;

test('on Windows a .cmd wrapper stops the install when the default rule would have chosen that agent', () => {
  const hc = 'C:\\bin\\hc.exe';
  const sys = machine();
  assert.throws(() => windowsHost(['--model', 'sonnet'], ['C:\\npm\\omp.cmd', 'C:\\bin\\claude.exe', hc], sys),
    { message: `Local: Can't use C:/npm/omp.cmd: ${native('omp')} Install the native omp.exe, or pass --agent claude to make Claude Code the default agent.` });
  assert.deepEqual(sys.warnings, []);
  // Without another usable agent there is nothing to switch to.
  const old = machine({ claude: '2.0.76' });
  assert.throws(() => windowsHost(['--model', 'sonnet'], ['C:\\npm\\omp.cmd', 'C:\\bin\\claude.exe', hc], old),
    { message: `Local: Can't use C:/npm/omp.cmd: ${native('omp')} Install the native omp.exe and run the installer again.` });
  assert.deepEqual(old.warnings, []);
  const wrappers = machine();
  assert.throws(() => windowsHost([], ['C:\\npm\\omp.cmd', 'C:\\npm\\claude.cmd', hc], wrappers),
    { message: `Local: Can't use C:/npm/omp.cmd: ${native('omp')} Install the native omp.exe and run the installer again.` });
  assert.deepEqual(wrappers.warnings, [`Skipping C:/npm/claude.cmd: ${native('claude')} Put claude.exe on PATH or pass --claude with its absolute path.`]);
  assert.throws(() => windowsHost(['--model', 'sonnet'], ['C:\\npm\\claude.cmd', hc]),
    { message: `Local: Can't use C:/npm/claude.cmd: ${native('claude')} Install the native claude.exe and run the installer again.` });
});

test('on Windows a .cmd wrapper of an agent that is not the default only warns', () => {
  const hc = 'C:\\bin\\hc.exe';
  const skipped = name => `Skipping C:/npm/${name}.cmd: ${native(name)} Put ${name}.exe on PATH or pass --${name} with its absolute path.`;
  const ompWrapper = machine();
  const claude = windowsHost(['--agent', 'claude', '--model', 'sonnet'], ['C:\\npm\\omp.cmd', 'C:\\bin\\claude.exe', hc], ompWrapper);
  assert.deepEqual([claude.agent, claude.agents], ['claude', { claude: { bin: 'C:/bin/claude.exe', version: '2.1.325' } }]);
  assert.deepEqual(ompWrapper.warnings, [skipped('omp')]);
  const claudeWrapper = machine();
  const omp = windowsHost([], ['C:\\bin\\omp.exe', 'C:\\npm\\claude.cmd', hc], claudeWrapper);
  assert.deepEqual([omp.agent, omp.agents], ['omp', { omp: { bin: 'C:/bin/omp.exe', version: '19.6.1' } }]);
  assert.deepEqual(claudeWrapper.warnings, [skipped('claude')]);
  // With --agent the wrapper is not the default rule's choice: the agent is missing, as before.
  const asked = machine();
  assert.throws(() => windowsHost(['--agent', 'omp'], ['C:\\npm\\omp.cmd', 'C:\\bin\\claude.exe', hc], asked),
    { message: 'Local: OMP is not installed. Install it or pass --omp with its absolute path.' });
  assert.deepEqual(asked.warnings, [skipped('omp')]);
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

test('an interrupted install can be repeated after a pulled change to a file it already wrote', () => {
  const home = folder();
  const host = settings(parseArgs([]).hosts[0], { ...info(), home }, bins.hc, machine());
  const plan = makePlan(host, { hosts: [host], projects: [] }, path.join(home, 'app'), {});
  const planned = new Set(plan.files.map(file => file.dest));
  let writes = 0;
  // Fails like a full disk on the second installer file, after the first one is on disk.
  const failing = { ...fs, writeFileSync(file, ...rest) {
    if (planned.has(file) && writes++ === 1) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
    return fs.writeFileSync(file, ...rest);
  } };
  assert.throws(() => applyPlan(plan, false, failing, path), /ENOSPC/);
  const [first] = plan.files;
  assert.equal(fs.readFileSync(first.dest, 'utf8'), first.text);
  const pulled = { ...plan, files: plan.files.map(file => (file === first ? { ...file, text: `${file.text}// A pulled fix.\n` } : file)) };
  const { backup } = applyPlan(pulled, false, fs, path);
  for (const file of pulled.files) assert.equal(fs.readFileSync(file.dest, 'utf8'), file.text, file.key);
  assert.equal(fs.readFileSync(path.join(backup, first.key), 'utf8'), first.text);
  const manifest = JSON.parse(fs.readFileSync(path.join(plan.dir, '.install-manifest.json'), 'utf8'));
  assert.deepEqual(manifest.files, [...planned].sort());
});

test('the manifest owns every planned file before the first one is written and is replaced atomically', () => {
  const home = folder();
  const host = settings(parseArgs([]).hosts[0], { ...info(), home }, bins.hc, machine());
  const plan = makePlan(host, { hosts: [host], projects: [] }, null, {});
  const manifest = path.join(plan.dir, '.install-manifest.json');
  const order = [];
  const watched = { ...fs,
    writeFileSync(file, ...rest) { order.push(['write', file]); return fs.writeFileSync(file, ...rest); },
    renameSync(from, to) { order.push(['rename', to]); return fs.renameSync(from, to); } };
  applyPlan(plan, false, watched, path);
  assert.deepEqual(order[0], ['write', manifest]);
  assert.equal(order.filter(([, file]) => file === manifest).length, 1);
  // A second install with a changed file replaces the existing manifest through a rename, before any file.
  order.length = 0;
  const extra = { ...plan, files: [...plan.files, { dest: `${plan.dir}/static/extra.txt`, key: 'runtime/static/extra.txt', text: 'x\n' }] };
  applyPlan(extra, false, watched, path);
  assert.deepEqual(order.slice(0, 2).map(([kind, file]) => [kind, path.basename(file)]), [['write', 'file'], ['rename', '.install-manifest.json']]);
  assert.ok(JSON.parse(fs.readFileSync(manifest, 'utf8')).files.includes(`${plan.dir}/static/extra.txt`));
});

// How install.mjs quoted template arguments before templates came from roles.mjs.
const quote = text => `"${text.replace(/[\\"$`]/g, '\\$&')}"`;
const fixtures = new URL('./fixtures/templates/', import.meta.url);
const fixture = role => fs.readFileSync(new URL(`octopus-${role}.md`, fixtures), 'utf8');
const fixtureRoles = fs.readdirSync(fixtures).map(name => name.match(/^octopus-(.+)\.md$/)[1]);

test('templates for a local OMP host are byte for byte the templates installed before agents', () => {
  assert.equal(fixtureRoles.length, 8);
  const home = '/home/a "b"/$x';
  const ompHost = args => settings(parseArgs(args).hosts[0], { ...info({ omp: bins.omp }), home }, bins.hc, machine());
  for (const host of [ompHost([]), { ...ompHost(['--effort', 'none']), mcp: true }]) {
    const bridge = `${host.home}/.herdr/octopus/bridge.ts`;
    const command = `${quote(host.omp)} --no-extensions -e ${quote(bridge)}${host.mcp ? ' --octopus-mcp=all' : ''} --model ${quote(host.model)}${host.effort ? ` --thinking ${quote(host.effort)}` : ''}`;
    for (const role of fixtureRoles) {
      assert.equal(template(role, host), fixture(role).replace('omp --no-extensions -e "{{BRIDGE}}"', () => command), role);
    }
  }
});

test('a remote template starts the agent through /usr/bin/env and the launch PATH', () => {
  const host = settings(parseArgs(['--remote', 'studio']).hosts[1], info(), bins.hc, machine());
  for (const role of fixtureRoles) {
    const command = template(role, host).split('\n')[2];
    assert.ok(command.startsWith(`command: "/usr/bin/env" "PATH=${host.path}" "${bins.omp}" --no-extensions -e "/home/ada/.herdr/octopus/bridge.ts" --model "lab/fast"`), command);
  }
});

test('a Claude Code host renders Claude Code commands and installs their MCP and settings files once', () => {
  const home = folder();
  const host = settings(parseArgs(['--agent', 'claude', '--model', 'sonnet', '--effort', 'high']).hosts[0], { ...info(), home }, bins.hc, machine());
  const ctx = { node: host.node, runtime: `${home}/.herdr/octopus`, quote };
  const expected = new Map();
  for (const role of fixtureRoles) {
    const { tail, files } = adapters.claude.template(role, roles[role], host, ctx);
    const text = template(role, host);
    assert.match(text, /^---\ndescription: .*\ncommand: "\/opt\/bin\/claude" --model "sonnet" --effort "high" /);
    assert.equal(text, fixture(role).replace(/^command: .*$/m, () => `command: ${quote(bins.claude)} ${tail}`), role);
    for (const file of files) expected.set(file.path, file.text);
  }
  assert.deepEqual([...expected.keys()], ['static/claude-mcp.json', 'static/claude-settings.json']);
  const plan = makePlan(host, { hosts: [host], projects: [] }, null, {});
  for (const [name, text] of expected) {
    assert.deepEqual(plan.files.filter(file => file.key === `runtime/${name}`), [{ dest: `${ctx.runtime}/${name}`, key: `runtime/${name}`, text }], name);
  }
  const destinations = plan.files.map(file => file.dest);
  assert.equal(new Set(destinations).size, destinations.length);
  assert.deepEqual(applyPlan(plan, true, fs, path), { warnings: [] });
});

const runtimeFiles = ['bridge.ts', 'access.mjs', 'team.ts', 'dispatch.mjs', 'sync.mjs', 'agent.mjs', 'mcp.mjs', 'git.mjs', 'report.mjs', 'roles.mjs',
  'agents/meta.mjs', 'agents/index.mjs', 'agents/omp.mjs', 'agents/claude.mjs', 'wand.mjs', 'outputs.mjs', 'model-studio.mjs', 'studio-export.mjs', 'rig.mjs', 'batch.mjs'];
const repoText = name => fs.readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

test('the plan installs every runtime file and gives each mod its generated modules', () => {
  const home = folder();
  const app = path.join(home, 'app');
  const host = settings(parseArgs([]).hosts[0], { ...info(), home }, bins.hc, machine());
  const plan = makePlan(host, { hosts: [host], projects: [] }, app, {});
  const dir = `${home}/.herdr/octopus`;
  const entry = key => plan.files.find(file => file.key === key);
  for (const name of runtimeFiles) assert.deepEqual(entry(`runtime/${name}`), { dest: `${dir}/${name}`, key: `runtime/${name}`, text: repoText(`runtime/${name}`) });
  for (const name of ['opinion', 'reports', 'agents', 'sessions', 'static']) assert.ok(plan.directories.includes(`${dir}/${name}`), name);
  for (const mod of ['octopus', 'octopus-fleet', 'octopus-overview']) {
    assert.equal(entry(`mods/${mod}/agents.js`).text, repoText('runtime/agents/meta.mjs'));
    assert.equal(entry(`mods/${mod}/agents.js`).dest, `${app}/mods/${mod}/agents.js`);
    assert.match(entry(`mods/${mod}/hosts.js`).text, /^\/\/ Generated by install\.mjs/);
  }
  assert.equal(entry('mods/octopus/roles.js').text, repoText('runtime/roles.mjs'));
  assert.equal(entry('mods/octopus-overview/roles.js').text, repoText('runtime/roles.mjs'));
  for (const file of ['ui.js', 'roster.js', 'stages.js', 'models.js', 'runner.js', 'flow.js', 'profiles.js', 'batch.js']) assert.equal(entry(`mods/octopus-overview/${file}`).text, repoText(`mods/octopus/${file}`));
  assert.equal(plan.files.some(file => file.key.startsWith('runtime/static/')), false);
  const destinations = plan.files.map(file => file.dest);
  assert.equal(new Set(destinations).size, destinations.length);
  assert.deepEqual(applyPlan(plan, true, fs, path), { warnings: [] });
});

test('--help explains the agent options and that OMP is optional', () => {
  const result = spawnSync(process.execPath, [installer, '--help'], { encoding: 'utf8', env: isolated() });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /^Each host needs Herdr Core and at least one agent:$/m);
  for (const id of agentIds) {
    const { title, min } = agents[id];
    assert.ok(result.stdout.includes(`\n  ${title} ${min} or newer\n`), `${title} ${min}`);
  }
  assert.match(result.stdout, /^ {2}--agent ID {11}Default agent: omp or claude\./m);
  assert.match(result.stdout, /^ {2}--claude PATH {8}Override the Claude Code executable\.$/m);
});

// End to end: the real installer runs in a child process. A temporary folder holds this computer's home and the
// home of one remote, studio. PATH holds only fake hc, omp and claude; Node.js starts by its absolute path. The fake
// hc runs each command here with studio's home, as hc exec would there. Nothing reaches the network, a real agent or
// the real home folder.
let fakes;
// The fake tools are shared, because some systems check each new executable on its first run.
function fakeTools() {
  if (fakes) return fakes;
  const root = folder();
  const bin = path.join(root, 'bin');
  const node = path.join(root, 'node', 'node');
  for (const dir of [bin, path.dirname(node)]) fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(process.execPath, node);
  // The agents answer only what the installer asks. A .fake-<agent>-version file in a home sets that machine's version.
  const omp = `#!/bin/sh
v=19.6.1; [ -f "$HOME/.fake-omp-version" ] && read -r v < "$HOME/.fake-omp-version"
case "$*" in
  --version) echo "omp/$v" ;;
  'config get modelRoles --json') echo '{"value":{"default":"lab/fast"}}' ;;
  'config get defaultThinkingLevel --json') echo '{"value":"high"}' ;;
  'models --json --no-extensions') echo '{"models":[{"kind":"chat","provider":"lab","id":"fast","selector":"lab/fast","thinking":["low","high"]}]}' ;;
  *) echo "fake omp: unexpected $*" >&2; exit 64 ;;
esac
`;
  const claude = `#!/bin/sh
v=2.1.325; [ -f "$HOME/.fake-claude-version" ] && read -r v < "$HOME/.fake-claude-version"
[ "$*" = --version ] || { echo "fake claude: unexpected $*" >&2; exit 64; }
echo "$v (Claude Code)"
`;
  // Node.js rather than sh: a shell that starts Node.js is slow on some systems. studio's home must be a test folder.
  const hc = `#!${node}
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const args = process.argv.slice(2);
const home = process.env.FAKE_STUDIO_HOME ?? '';
if (args[0] !== 'exec' || args[1] !== '--on=studio' || !home.startsWith(${JSON.stringify(`${path.dirname(root)}${path.sep}octopus-install-`)})) {
  console.error('fake hc: unexpected ' + args.join(' '));
  process.exit(64);
}
const argv = args.slice(args.indexOf('--') + 1);
const input = args.includes('-i') ? fs.readFileSync(0) : '';
const result = spawnSync(argv[0], argv.slice(1), { input, stdio: ['pipe', 'inherit', 'inherit'], env: { HOME: home, PATH: '/usr/bin:/bin' } });
if (result.error) console.error(result.error.message);
// FAKE_AFTER_STUDIO_INSTALL names a file to create once studio is installed, so that a later step fails.
const after = process.env.FAKE_AFTER_STUDIO_INSTALL;
if (after && result.status === 0 && argv.some(arg => arg.includes(', false, fs, '))) {
  fs.mkdirSync(require('node:path').dirname(after), { recursive: true });
  fs.writeFileSync(after, '// Another program\\n');
}
process.exit(result.status ?? 1);
`;
  for (const [name, text] of Object.entries({ omp, claude, hc })) fs.writeFileSync(path.join(bin, name), text, { mode: 0o755 });
  return fakes = { bin, names: ['omp', 'claude', 'hc'] };
}

function world() {
  const { bin, names } = fakeTools();
  const root = folder();
  const home = path.join(root, 'home');
  const studio = path.join(root, 'studio');
  const studioBin = path.join(studio, '.local', 'bin');
  for (const dir of [home, studioBin]) fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(process.execPath, path.join(studioBin, 'node'));
  for (const name of names) fs.symlinkSync(path.join(bin, name), path.join(studioBin, name));
  const env = { HOME: home, HERDR_APP_HOME: path.join(home, 'app'), XDG_CONFIG_HOME: path.join(home, 'config'), PATH: bin, FAKE_STUDIO_HOME: studio };
  const run = (args, extra = {}) => spawnSync(process.execPath, [installer, ...args],
    { cwd: root, encoding: 'utf8', timeout: 60_000, env: { ...env, ...extra } });
  return { root, home, studio, bin, studioBin, env, run, app: env.HERDR_APP_HOME,
    templates: path.join(env.XDG_CONFIG_HOME, 'herdr-core', 'templates'), studioTemplates: path.join(studio, '.config', 'herdr-core', 'templates') };
}
const inside = (w, dir) => dir.startsWith(w.root + path.sep);
const read = file => fs.readFileSync(file, 'utf8');

// Every folder and file under dir with its content, to compare a machine before and after a run.
function snapshot(dir) {
  const entries = {};
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      entries[path.relative(dir, file)] = entry.isDirectory() ? 'folder' : entry.isSymbolicLink() ? `link ${fs.readlinkSync(file)}` : read(file);
      if (entry.isDirectory()) walk(file);
    }
  };
  walk(dir);
  return entries;
}

test('end to end: a clean install sets up this computer and a remote', { skip: process.platform === 'win32' }, () => {
  const w = world();
  assert.ok(inside(w, w.env.HOME), w.env.HOME);
  const result = w.run(['--root', '~/Projects', '--remote', 'studio', '--project', 'Game=~/game']);
  assert.equal(result.stderr, '');
  assert.equal(result.status, 0);
  assert.equal(result.stdout, 'Installed Octopus on this computer and 1 remote(s). Open Octopus from the Herdr command palette.\n');
  const local = JSON.parse(read(path.join(w.home, '.herdr', 'octopus', 'hosts.json')));
  const studio = JSON.parse(read(path.join(w.studio, '.herdr', 'octopus', 'hosts.json')));
  const found = dir => ({ omp: { bin: `${dir}/omp`, version: '19.6.1' }, claude: { bin: `${dir}/claude`, version: '2.1.325' } });
  assert.deepEqual(local.hosts.map(h => [h.title, h.on, h.home, h.root, h.agent, h.agents, h.model, h.effort]), [
    ['Local', null, w.home, `${w.home}/Projects`, 'omp', found(w.bin), 'lab/fast', 'high'],
    ['studio', 'studio', w.studio, w.studio, 'omp', found(w.studioBin), 'lab/fast', 'high'],
  ]);
  assert.deepEqual(local.projects, [{ name: 'Game', host: 1, path: `${w.studio}/game` }]);
  assert.deepEqual(studio, { hosts: [{ ...local.hosts[1], on: null }], projects: [{ name: 'Game', host: 0, path: `${w.studio}/game` }] });
  // Each machine holds exactly the plan the installer builds from its hosts.json, and the manifest owns all of it.
  for (const plan of [makePlan(local.hosts[0], local, w.app, {}), makePlan(local.hosts[1], studio, null, {})]) {
    for (const file of plan.files) assert.equal(read(file.dest), file.text, file.dest);
    assert.deepEqual(JSON.parse(read(path.join(plan.dir, '.install-manifest.json'))).files, plan.files.map(file => file.dest).sort());
  }
  for (const home of [w.home, w.studio]) {
    for (const name of runtimeFiles) assert.equal(read(path.join(home, '.herdr', 'octopus', name)), repoText(`runtime/${name}`), name);
  }
  for (const role of roleIds) {
    assert.ok(read(path.join(w.templates, `octopus-${role}.md`)).includes(`\ncommand: ${quote(`${w.bin}/omp`)} --no-extensions `), role);
    assert.ok(read(path.join(w.studioTemplates, `octopus-${role}.md`))
      .includes(`\ncommand: "/usr/bin/env" ${quote(`PATH=${local.hosts[1].path}`)} ${quote(`${w.studioBin}/omp`)} --no-extensions `), role);
  }
  for (const mod of ['octopus', 'octopus-fleet', 'octopus-overview']) {
    assert.equal(read(path.join(w.app, 'mods', mod, 'agents.js')), repoText('runtime/agents/meta.mjs'), mod);
    assert.match(read(path.join(w.app, 'mods', mod, 'hosts.js')), /^\/\/ Generated by install\.mjs/, mod);
  }
  assert.equal(read(path.join(w.app, 'mods', 'octopus', 'roles.js')), repoText('runtime/roles.mjs'));
  assert.equal(fs.existsSync(path.join(w.studio, '.config', 'herdr-app')), false);
});

// What the installer from before agents (ab2e7b1) left behind, listed in its manifest.
const beforeAgents = {
  runtime: ['bridge.ts', 'access.mjs', 'team.ts', 'dispatch.mjs', 'sync.mjs'],
  mods: {
    octopus: ['mod.json', 'main.js', 'flow.js', 'models.js', 'team.js', 'ui.js', 'model-picker.js', 'profile-editor.js',
      'profiles.js', 'role-editor.js', 'roster.js', 'stages.js', 'sync.js', 'hosts.js'],
    'octopus-fleet': ['mod.json', 'main.js', 'hosts.js'],
    'octopus-overview': ['mod.json', 'main.js', 'graph.js', 'spinner.svg', 'ui.js', 'roster.js', 'stages.js', 'hosts.js'],
  },
};

test('end to end: an install from before agents upgrades without refusals, with backups and the same OMP templates', { skip: process.platform === 'win32' }, () => {
  const w = world();
  assert.ok(inside(w, w.env.HOME), w.env.HOME);
  const stale = name => `// ${name} from before agents\n`;
  const ompHost = (title, on, home, bin, templates, root, launchPath) => ({ title, on, home, omp: `${bin}/omp`, hc: `${bin}/hc`,
    node: on ? `${bin}/node` : process.execPath, templates, root, path: launchPath, model: 'lab/fast', effort: 'high', platform: process.platform });
  const localHost = ompHost('Local', null, w.home, w.bin, w.templates, `${w.home}/Projects`, '');
  const studioHost = ompHost('studio', 'studio', w.studio, w.studioBin, w.studioTemplates, w.studio, '/usr/bin:/bin');
  const hostsJSON = hosts => `${JSON.stringify({ hosts, projects: [] }, null, 2)}\n`;
  // key → [destination, old text], per machine.
  const machine = (home, hosts, templates, templateText) => {
    const dir = path.join(home, '.herdr', 'octopus');
    const files = { 'runtime/hosts.json': [path.join(dir, 'hosts.json'), hostsJSON(hosts)] };
    for (const name of beforeAgents.runtime) files[`runtime/${name}`] = [path.join(dir, name), stale(name)];
    for (const role of fixtureRoles) files[`templates/octopus-${role}.md`] = [path.join(templates, `octopus-${role}.md`), templateText(role)];
    return files;
  };
  const ompCommand = `${quote(`${w.bin}/omp`)} --no-extensions -e ${quote(`${w.home}/.herdr/octopus/bridge.ts`)} --model "lab/fast" --thinking "high"`;
  const old = {
    Local: machine(w.home, [localHost, studioHost], w.templates, role => fixture(role).replace('omp --no-extensions -e "{{BRIDGE}}"', () => ompCommand)),
    studio: machine(w.studio, [{ ...studioHost, on: null }], w.studioTemplates, stale),
  };
  for (const [mod, names] of Object.entries(beforeAgents.mods)) {
    for (const name of names) old.Local[`mods/${mod}/${name}`] = [path.join(w.app, 'mods', mod, name), stale(name)];
  }
  for (const [title, home] of [['Local', w.home], ['studio', w.studio]]) {
    const dir = path.join(home, '.herdr', 'octopus');
    for (const sub of ['opinion', 'reports']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
    for (const [dest, text] of Object.values(old[title])) {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, text);
    }
    const files = Object.values(old[title]).map(([dest]) => dest).sort();
    fs.writeFileSync(path.join(dir, '.install-manifest.json'), `${JSON.stringify({ plugin: 'herdr-octopus', version: 1, files }, null, 2)}\n`);
  }

  const result = w.run(['--root', '~/Projects', '--remote', 'studio']);
  assert.equal(result.stderr, '');
  assert.equal(result.status, 0);
  const backups = Object.fromEntries([...result.stdout.matchAll(/^(\S+): replaced files backed up in (.+)$/gm)].map(([, title, dir]) => [title, dir]));
  assert.deepEqual(Object.keys(backups).sort(), ['Local', 'studio']);
  for (const [title, files] of Object.entries(old)) {
    assert.ok(inside(w, backups[title]), backups[title]);
    for (const [key, [dest, text]] of Object.entries(files)) {
      const backup = path.join(backups[title], key);
      if (read(dest) === text) assert.equal(fs.existsSync(backup), false, `${title} ${key}`);
      else assert.equal(read(backup), text, `${title} ${key}`);
    }
    assert.equal(read(path.join(backups[title], 'runtime', 'bridge.ts')), stale('bridge.ts'));
  }
  // OMP stays the default agent, so this computer's templates are byte for byte the same.
  for (const role of fixtureRoles) assert.equal(read(path.join(w.templates, `octopus-${role}.md`)), old.Local[`templates/octopus-${role}.md`][1], role);
  const hosts = JSON.parse(read(path.join(w.home, '.herdr', 'octopus', 'hosts.json'))).hosts;
  assert.deepEqual(hosts.map(h => [h.agent, Object.keys(h.agents), h.omp]), [['omp', ['omp', 'claude'], `${w.bin}/omp`], ['omp', ['omp', 'claude'], `${w.studioBin}/omp`]]);
  for (const mod of ['octopus', 'octopus-fleet', 'octopus-overview']) assert.equal(read(path.join(w.app, 'mods', mod, 'agents.js')), repoText('runtime/agents/meta.mjs'));
});

test('end to end: a remote whose version check fails leaves both machines untouched', { skip: process.platform === 'win32' }, () => {
  const w = world();
  assert.ok(inside(w, w.env.HOME), w.env.HOME);
  fs.writeFileSync(path.join(w.studio, '.fake-omp-version'), '18.2.0\n');
  const before = [snapshot(w.home), snapshot(w.studio)];
  const result = w.run(['--remote', 'studio']);
  assert.equal(result.stderr,
    `Octopus install: studio: OMP 18.2.0 at ${w.studioBin}/omp is older than 19.0.0. Update OMP, or pass --remote studio --agent claude to make Claude Code the default agent.\n`);
  assert.equal(result.status, 1);
  assert.deepEqual([snapshot(w.home), snapshot(w.studio)], before);
});

test('end to end: a file collision on a remote leaves both machines untouched', { skip: process.platform === 'win32' }, () => {
  const w = world();
  assert.ok(inside(w, w.env.HOME), w.env.HOME);
  const other = path.join(w.studio, '.herdr', 'octopus', 'agent.mjs');
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.writeFileSync(other, '// Another program\n');
  const before = [snapshot(w.home), snapshot(w.studio)];
  const result = w.run(['--remote', 'studio']);
  assert.equal(result.stderr, `Octopus install: studio: Checking installation destinations: Refusing to overwrite an unrelated file: ${other}\n`);
  assert.equal(result.status, 1);
  assert.deepEqual([snapshot(w.home), snapshot(w.studio)], before);
});

test('end to end: when this computer fails after a remote was updated, the error names it and a repeat completes', { skip: process.platform === 'win32' }, () => {
  const w = world();
  assert.ok(inside(w, w.env.HOME), w.env.HOME);
  // The fake hc creates this file once studio is installed, so this computer refuses to overwrite it.
  const blocker = path.join(w.home, '.herdr', 'octopus', 'agent.mjs');
  const first = w.run(['--remote', 'studio'], { FAKE_AFTER_STUDIO_INSTALL: blocker });
  assert.equal(first.stderr, `Octopus install: Refusing to overwrite an unrelated file: ${blocker}\n` +
    'Octopus is already updated on studio. Fix the problem and run the same command again; it is safe to repeat.\n');
  assert.equal(first.status, 1);
  assert.ok(fs.existsSync(path.join(w.studio, '.herdr', 'octopus', 'hosts.json')));
  assert.equal(fs.existsSync(path.join(w.home, '.herdr', 'octopus', 'hosts.json')), false);
  fs.rmSync(blocker);
  const second = w.run(['--remote', 'studio']);
  assert.equal(second.stderr, '');
  assert.equal(second.status, 0);
  assert.equal(second.stdout, 'Installed Octopus on this computer and 1 remote(s). Open Octopus from the Herdr command palette.\n');
});
