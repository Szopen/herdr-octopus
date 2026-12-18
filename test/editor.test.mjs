import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { adapters } from '../runtime/agents/index.mjs';

// The mods run in Herdr, which provides gpui-kit, gpui-base and herdr. These stand-ins record what a render
// shows (text, tooltips, checkboxes, opacity) and the click handler of each element id.
const stubs = {
  'gpui-kit': `export const screen = { texts: [], tips: new Map(), handlers: new Map(), checked: new Map(), opacity: new Map() };
export function reset() { screen.texts.length = 0; for (const m of [screen.tips, screen.handlers, screen.checked, screen.opacity]) m.clear(); }
export function el(id = null) {
  const proxy = new Proxy(function () {}, { get(_, prop) {
    if (prop === 'then') return undefined;
    if (prop === 'id') return v => { id = v; return proxy; };
    if (prop === 'when') return (c, fn) => { if (c) fn(proxy); return proxy; };
    if (prop === 'hover') return fn => { fn(el()); return proxy; };
    if (prop === 'on_click' || prop === 'on_change') return fn => { if (id !== null) screen.handlers.set(id, fn); return proxy; };
    if (prop === 'checked') return v => { if (id !== null) screen.checked.set(id, v); return proxy; };
    if (prop === 'opacity') return v => { if (id !== null) screen.opacity.set(id, v); return proxy; };
    if (prop === 'tooltip') return v => { if (id !== null) screen.tips.set(id, v); screen.texts.push(v); return proxy; };
    if (prop === 'child') return v => { if (typeof v === 'string') screen.texts.push(v); return proxy; };
    if (prop === 'children') return list => { for (const v of list) if (typeof v === 'string') screen.texts.push(v); return proxy; };
    return () => proxy;
  } });
  return proxy;
}
export class View {}
export const div = () => el(), svg = () => el();
export const PathBuilder = { stroke: () => el() };`,
  'gpui-base': `import { el } from 'gpui-kit';
export const v_flex = () => el(), h_flex = () => el();
const state = ({ value = '' } = {}) => { let v = value; const on = {};
  return { value: () => v, set_value: x => { v = x; }, on: (e, f) => { on[e] = f; }, emit: (e, cx) => on[e]?.(null, cx), release() {} }; };
export const InputState = { new: state }, TextareaState = { new: state };
export const Input = { new: () => el() }, Textarea = { new: () => el() }, Checkbox = { new: id => el(id) };`,
  herdr: `export const world = { shared: new Map(), exec: null, machines: [], spaces: [], terminals: [], agents: [], known: [], runs: [] };
export const checking = () => false;
export const theme = () => new Proxy({}, { get: (_, key) => String(key) });
export const shared = key => world.shared.get(key);
export const setShared = (key, value) => { world.shared.set(key, structuredClone(value)); };
export const exec = (bin,args,...rest) => {
  if (args.at(-2)==='reserve' && !world.realReserve) return {code:0,stdout:JSON.stringify({folder:JSON.parse(args.at(-1)).folder})};
  return world.exec(bin,args,...rest);
};
export const knownAgents = async () => world.known;
export const focused = () => null, spaces = () => world.spaces, terminals = () => world.terminals, machines = () => world.machines;
export const agents = () => world.agents, panes = () => world.panes || [], props = () => world.props || {};
export const closeOverlay = () => {}, openOverlay = () => {}, run = (name, args) => { world.runs.push([name, args]); };
export const readTextFile = async file => world.read?.(file) ?? null, pickFolder = async () => null;`,
};

const dir = await realpath(await mkdtemp(join(tmpdir(), 'octopus editor ')));
after(() => rm(dir, {recursive:true,force:true}));
for (const [name, code] of Object.entries(stubs)) {
  await mkdir(join(dir,'node_modules',name),{recursive:true});
  await writeFile(join(dir,'node_modules',name,'package.json'),JSON.stringify({name,type:'module',exports:'./index.js'}));
  await writeFile(join(dir,'node_modules',name,'index.js'),code);
}
const host = {title:'Local', on:null, home:dir, root:dir, node:'node', hc:'hc', path:'', mcp:false, platform:process.platform,
  templates:join(dir,'templates'), agent:'omp', model:'lab/fast', effort:'high', omp:'omp',
  agents:{omp:{bin:'omp',version:'19.6.1'},claude:{bin:'claude',version:'2.1.325'}}};
const meta = await readFile(new URL('../runtime/agents/meta.mjs',import.meta.url),'utf8');
// Each mod gets what the installer gives it. The Octopus copy also knows Lite, a stand-in for an agent
// that can ask only before writes and cannot load selected skills only.
const octopus = join(dir,'octopus'), fleet = join(dir,'fleet');
await cp(new URL('../mods/octopus/',import.meta.url),octopus,{recursive:true});
await cp(new URL('../mods/octopus-overview/main.js',import.meta.url),join(octopus,'overview.js'));
await cp(new URL('../mods/octopus-overview/graph.js',import.meta.url),join(octopus,'graph.js'));
await writeFile(join(octopus,'agents.js'),meta+`\nagents.lite = {...agents.claude, id:'lite', title:'Lite', approvals:['write']};\nagentIds.push('lite');\n`);
await cp(new URL('../runtime/roles.mjs',import.meta.url),join(octopus,'roles.js'));
await mkdir(fleet);
await cp(new URL('../mods/octopus-fleet/main.js',import.meta.url),join(fleet,'main.js'));
await writeFile(join(fleet,'agents.js'),meta);
for (const folder of [octopus, fleet]) {
  await writeFile(join(folder,'package.json'),'{"type":"module"}');
  await writeFile(join(folder,'hosts.js'),`export const hosts=${JSON.stringify([host])}, projects=[];`);
}
const load = (folder, file) => import(pathToFileURL(join(folder,file)).href);
const { screen, reset, el:screenElement } = await import(pathToFileURL(join(dir,'node_modules','gpui-kit','index.js')).href);
const { world } = await import(pathToFileURL(join(dir,'node_modules','herdr','index.js')).href);
const { hosts } = await load(octopus,'hosts.js');
const { roles } = await load(octopus,'roles.js');
const { step } = await load(octopus,'flow.js');
const { startController, pauseRun, runById } = await load(octopus,'runner.js');
const models = await load(octopus,'models.js');
const profiles = await load(octopus,'profiles.js');
const { ModelPicker } = await load(octopus,'model-picker.js');
const { ProfileEditor } = await load(octopus,'profile-editor.js');
const { default: Workshop } = await load(octopus,'main.js');
const { default: Overview } = await load(octopus,'overview.js');
const { openWorkshop } = await load(octopus,'ui.js');
const fleetMod = await load(fleet,'main.js');

const catalogs = {
  omp:{list:[{id:'lab/fast',name:'Lab Fast',provider:'lab',efforts:['low','high'],context:200000,vision:true},
    {id:'lab/deep',name:'Lab Deep',provider:'lab',efforts:[],context:100000,vision:false}],open:false},
  claude:adapters.claude.models(),
};
const skills = ['a','b'].map(name => ({id:`~/.claude/skills/${name}`,name,file:`${dir}/${name}/SKILL.md`,dir:`${dir}/${name}`}));
const reply = value => ({code:0,stdout:JSON.stringify(value),stderr:''});
// Answers agent.mjs at once: the model lists, the skill list and launch preparation.
const runtime = (more = () => { throw new Error('Not run in tests'); }) => async (bin, argv) => {
  const at = argv.indexOf('models');
  if (at >= 0) return reply(catalogs[argv[at+1]]);
  if (argv.includes('skills')) return reply(skills);
  if (argv.includes('prepare')) return reply({argv:[JSON.parse(argv.at(-1)).agent],promptArgs:['--'],warnings:[]});
  return more(bin, argv);
};
const pending = [];
const cx = {notify() {}, spawn(fn) { const p = Promise.resolve().then(() => fn(cx)); pending.push(p); return p; }, timer:{after() {}}};
const settle = async () => { while (pending.length) await pending.shift(); };
const tick = () => new Promise(resolve => setImmediate(resolve));
const render = view => { reset(); view.render(); return screen; };
const shows = (view, text) => render(view).texts.includes(text);
async function click(view, id, value = null, wait = settle) {
  const handler = render(view).handlers.get(id);
  assert.ok(handler, `${id} is not on the screen`);
  handler(value, cx);
  await wait();
}

const ompDefault = {agent:'omp',model:'lab/fast',effort:'high'}, claudeDefault = {agent:'claude',model:'opus',effort:''};
const freeze = p => Object.freeze({...p, tools:Object.freeze([...p.tools]), skills:Object.freeze([...p.skills])});
// An OMP profile from the editor: every-tool approval, ast_edit and two selected skills only.
const stored = freeze({system:roles.developer.system, first:'', agent:'', model:'', effort:'', approval:'always-ask',
  tools:[...roles.developer.tools,'ast_edit'], mode:'pick', skills:skills.map(s => s.id)});
function open(profile, project, role = 'developer', team = true) {
  const out = {};
  const editor = new ProfileEditor(hosts[0],dir,role,team,profile,p => { out.saved = p; },() => { out.cancelled = true; },project);
  editor.openModel(cx);
  return {editor, out};
}

test('choice titles capitalise Claude Code aliases and keep exact IDs as typed', () => {
  const title = models.choiceTitle;
  assert.equal(title({agent:'claude',model:'opus',effort:''}),'Claude Code · Opus');
  assert.equal(title({agent:'claude',model:'sonnet',effort:'high'},true),'Claude Code · Sonnet · high');
  assert.deepEqual(['fable','haiku'].map(model => title({agent:'claude',model,effort:''})),['Claude Code · Fable','Claude Code · Haiku']);
  assert.equal(title({agent:'claude',model:'claude-opus-4-1',effort:''}),'Claude Code · claude-opus-4-1');
  assert.equal(title({agent:'claude',model:'us.anthropic.claude-opus-4-1-20250805-v1:0',effort:'max'},true),
    'Claude Code · us.anthropic.claude-opus-4-1-20250805-v1:0 · max');
  assert.equal(title({agent:'claude',model:'',effort:''}),'Claude Code · No model');
  // OMP catalog IDs are shortened as before.
  assert.equal(title({agent:'omp',model:'lab/fast',effort:'high'},true),'OMP · '+models.modelTitle({model:'lab/fast',effort:'high'},true));
});

test('a typed model ID resolves to a listed model or, where the list is open, to that exact ID', () => {
  const typed = models.typedChoice;
  assert.deepEqual(typed(catalogs.claude,'claude','opus','max'),{agent:'claude',model:'opus',effort:'max'});
  for (const id of ['claude-opus-4-1','us.anthropic.claude-opus-4-1-20250805-v1:0','claude-opus-4-1@20250805',
    'arn:aws:bedrock:us-east-1:123456789012:application-inference-profile/a1b2c3']) {
    assert.deepEqual(typed(catalogs.claude,'claude',id,'xhigh'),{agent:'claude',model:id,effort:'xhigh'},id);
  }
  assert.throws(() => typed(catalogs.claude,'claude','bad id!','high'),{message:'Enter a valid Claude Code model ID.'});
  assert.deepEqual(typed(catalogs.omp,'omp','lab/fast','high'),{agent:'omp',model:'lab/fast',effort:'high'});
  assert.deepEqual(typed(catalogs.omp,'omp','lab/deep','high'),{agent:'omp',model:'lab/deep',effort:''});
  assert.throws(() => typed(catalogs.omp,'omp','lab/unlisted',''),{message:'Enter a valid OMP model ID.'});
});

test('only the latest of overlapping catalog loads may show its result', () => {
  const begin = models.latestOnly();
  const first = begin(), second = begin();
  assert.deepEqual([first(),second()],[false,true]);
  const third = begin();
  assert.deepEqual([first(),second(),third()],[false,false,true]);
});

test('fitting a profile to an agent leaves out tools it lacks and names settings to choose again, never substituting', () => {
  const p = profiles.openProfile(stored);
  assert.deepEqual(p,{...stored});
  assert.deepEqual(profiles.fitProfile(p,'omp'),{profile:p,hidden:[],choose:[]});
  const claude = profiles.fitProfile(p,'claude');
  assert.deepEqual(claude,{profile:{...p,tools:roles.developer.tools,mode:null},hidden:['ast_edit'],choose:['mode']});
  assert.equal(profiles.chooseAgain(p,'claude','mode'),'Choose a skill setting: Claude Code has no “Selected only” option.');
  const lite = profiles.fitProfile(p,'lite');
  assert.deepEqual([lite.profile.approval,lite.profile.mode,lite.choose],[null,null,['approval','mode']]);
  assert.throws(() => profiles.fitForSave(p,'lite',{}),{message:'Choose an approval setting: Lite has no “Every tool” option. '+
    'Choose a skill setting: Lite has no “Selected only” option.'});
  // Fitting never changes the working copy, so the original agent gets everything back.
  assert.deepEqual(p,{...stored});
  // Once the person picks the agent's own settings, the copy saves without the missing tool.
  const picked = {...p,approval:'write',mode:'none'};
  assert.deepEqual(profiles.fitForSave(picked,'lite',{agent:'lite',model:'sonnet'}),
    {...picked,tools:roles.developer.tools,skills:[],agent:'lite',model:'sonnet'});
  assert.deepEqual(profiles.fitForSave(p,'omp',{system:'Build.'}),{...p,system:'Build.'});
});

test('a profile saved before agents existed opens without the skills its launch ignored', () => {
  const legacy = {system:'Review.',first:'',model:'',effort:'',approval:'write',tools:['read'],mode:'auto',skills:['~/.claude/skills/a']};
  assert.deepEqual(profiles.openProfile(legacy),{...legacy,skills:[]});
  assert.deepEqual(profiles.openProfile({...legacy,mode:'pick'}),{...legacy,mode:'pick'});
  assert.deepEqual(profiles.openProfile({...legacy,agent:''}),{...legacy,agent:''});
  assert.deepEqual(profiles.openProfile({system:'x',first:'',mode:'none'}),{system:'x',first:'',mode:'none',tools:[],skills:[]});
});

test('Fleet’s agent line shows versions, marks an agent below its minimum and asks for a reinstall when the check fails', () => {
  const {agentLine} = fleetMod, h = {title:'studio',agents:{omp:{bin:'/opt/omp',version:'19.6.1'},claude:{bin:'/opt/claude',version:'2.1.325'}}};
  const rows = line => line.items.map(a => [a.text,a.below]);
  assert.deepEqual(rows(agentLine(h,undefined)),[['OMP 19.6.1',false],['Claude Code 2.1.325',false]]);
  const found = {omp:{bin:'/opt/omp',version:'19.7.0',min:'19.0.0',ok:true},claude:{bin:'/opt/claude',version:'2.0.9',min:'2.1.112',ok:false}};
  const line = agentLine(h,found);
  assert.deepEqual(rows(line),[['OMP 19.7.0',false],['Claude Code 2.0.9 · needs 2.1.112+',true]]);
  assert.equal(line.note,'');
  assert.equal(line.items[1].why,'Claude Code 2.0.9 on studio is older than 2.1.112. Update it and run the Octopus installer again.');
  assert.equal(line.items[0].why,'');
  const silent = agentLine(h,{...found,omp:{bin:'/opt/omp',version:null,min:'19.0.0',ok:false}});
  assert.deepEqual(rows(silent)[0],['OMP unavailable · needs 19.0.0+',true]);
  assert.equal(silent.items[0].why,'OMP on studio did not report its version. Check that it starts, then run the Octopus installer again.');
  const failed = agentLine(h,null);
  assert.deepEqual(rows(failed),[['OMP 19.6.1',false],['Claude Code 2.1.325',false]]);
  assert.equal(failed.note,'Run the Octopus installer again to list agents.');
});

test('Fleet counts detect output that is not a list of agents as a failed check', () => {
  const {readDetect} = fleetMod, agents = {omp:{bin:'omp',version:'19.6.1',min:'19.0.0',ok:true}};
  assert.deepEqual(readDetect(reply({agents})),agents);
  for (const r of [{code:1,stdout:'',stderr:'node:internal/modules/cjs/loader:1404\n  throw err;'},{code:0,stdout:'usage',stderr:''},
    {code:0,stdout:'{}',stderr:''},{code:0,stdout:'',stderr:''},reply({agents:[]})]) assert.equal(readDetect(r),null,JSON.stringify(r));
});

test('the model picker applies a typed model ID on save, refuses one it cannot use and clears it when a row is chosen', async () => {
  world.exec = runtime();
  const picker = new ModelPicker(hosts[0],dir,{agent:'claude',model:'sonnet',effort:'high'},ompDefault,'Machine default');
  picker.load(cx); await settle();
  picker.exact.set_value('claude-opus-4-1');
  assert.deepEqual(picker.validate(),{agent:'claude',model:'claude-opus-4-1',effort:'high'});
  picker.exact.set_value('bad id!');
  assert.throws(() => picker.validate(),{message:'Enter a valid Claude Code model ID.'});
  assert.equal(picker.current().model,'claude-opus-4-1');
  await click(picker,'m-haiku');
  assert.equal(picker.exact.value(),'');
  assert.deepEqual(picker.validate(),{agent:'claude',model:'haiku',effort:'high'});
  picker.exact.set_value('claude-sonnet-4-5'); picker.exact.emit('submit',cx);
  assert.deepEqual(picker.choice,{agent:'claude',model:'claude-sonnet-4-5',effort:'high'});
  // Dropping the override also drops the typed ID, so saving cannot bring it back.
  await click(picker,'inherit-model');
  assert.equal(picker.exact.value(),'');
  assert.equal(picker.validate(),null);
  assert.deepEqual(picker.current(),ompDefault);
});

test('a late catalog from an earlier load never replaces a later one', async () => {
  const calls = [];
  world.exec = (bin, argv) => new Promise(resolve => calls.push(fail => resolve(fail ? {code:1,stdout:'',stderr:fail} : reply(catalogs[argv.at(-1)]))));
  const picker = new ModelPicker(hosts[0],dir,null,ompDefault,'Machine default');
  try {
    picker.load(cx); await tick();
    await click(picker,'agent-claude',null,tick);
    await click(picker,'agent-omp',null,tick);
    calls[2](); await tick();
    assert.deepEqual([picker.loaded,picker.loading,picker.catalog.list.length],['omp',false,2]);
    await click(picker,'models-refresh',null,tick);
    assert.equal(picker.loading,'omp');
    calls[0]('The first OMP list failed.'); await tick();
    calls[1](); await tick();
    assert.deepEqual([picker.error,picker.loading,picker.catalog],['','omp',null]);
    calls[3](); await tick();
    assert.deepEqual([picker.error,picker.loading,picker.loaded,picker.catalog.list.map(m => m.id)],['',false,'omp',['lab/fast','lab/deep']]);
  } finally {
    // Answer every load, so no later test waits on one.
    for (const answer of calls) answer();
    await settle();
  }
});

test('switching a profile to another agent and back keeps everything the other agent could not show', async () => {
  world.exec = runtime();
  const {editor, out} = open(stored,ompDefault); await settle();
  await click(editor,'agent-claude');
  editor.page = 2;
  assert.ok(shows(editor,'Not available on Claude Code: ast_edit'));
  assert.equal(screen.checked.get('tool-ast_edit'),undefined);
  editor.page = 1;
  assert.ok(shows(editor,'Choose a skill setting: Claude Code has no “Selected only” option.'));
  editor.page = 3;
  await click(editor,'inherit-model');
  editor.page = 2;
  assert.equal(shows(editor,'Not available on Claude Code: ast_edit'),false);
  assert.equal(screen.checked.get('tool-ast_edit'),true);
  await click(editor,'save-profile');
  assert.equal(editor.error,'');
  assert.deepEqual(out.saved,stored);
});

test('opening and cancelling changes nothing, and saving without edits stores the same profile', async () => {
  world.exec = runtime();
  for (const project of [ompDefault,claudeDefault]) {
    const {editor, out} = open(stored,project); await settle();
    for (const page of [0,1,2,3]) { editor.page = page; render(editor); }
    await click(editor,'cancel-profile');
    assert.deepEqual(out,{cancelled:true});
  }
  const own = freeze({...stored,agent:'claude',model:'sonnet',effort:'high',approval:'write',tools:roles.developer.tools,mode:'auto'});
  const {editor, out} = open(own,ompDefault); await settle();
  await click(editor,'save-profile');
  assert.equal(editor.error,'');
  assert.deepEqual(out.saved,own);
});

test('under a Claude Code project default, a Selected only profile is saved only after a skill setting is chosen', async () => {
  world.exec = runtime();
  const {editor, out} = open(stored,claudeDefault); await settle();
  await click(editor,'page-0');
  await click(editor,'save-profile');
  assert.equal(editor.error,'Choose a skill setting: Claude Code has no “Selected only” option.');
  assert.equal(out.saved,undefined);
  await click(editor,'page-1');
  await click(editor,'mode-auto');
  await click(editor,'save-profile');
  assert.equal(editor.error,'');
  assert.deepEqual(out.saved,{...stored,tools:roles.developer.tools,mode:'auto'});
  // The editor checks the profile as the launch does, with the machine's MCP default.
  const mcp = open(freeze({...stored,mode:'auto',mcp:true}),claudeDefault); await settle();
  await click(mcp.editor,'save-profile');
  assert.equal(mcp.editor.error,'Claude Code cannot ask for approval on tools from your own MCP servers. Switch MCP access off or choose approval for writes.');
  assert.equal(mcp.out.saved,undefined);
});

test('a profile saved before agents existed is saved with agent \'\' and without the skills its launch ignored', async () => {
  world.exec = runtime();
  const legacy = freeze({system:'Review the change.',first:'',model:'',effort:'',approval:'write',tools:['read','grep'],mode:'auto',skills:[skills[0].id]});
  for (const [profile, saved] of [[legacy,{...legacy,agent:'',skills:[]}],[freeze({...legacy,mode:'pick'}),{...legacy,mode:'pick',agent:''}]]) {
    const {editor, out} = open(profile,ompDefault,'reviewer',false); await settle();
    await click(editor,'save-profile');
    assert.equal(editor.error,'');
    assert.deepEqual(out.saved,saved);
  }
});

test('a Fleet card keeps its projects, Git status and buttons when the agent check fails', async () => {
  const repo = join(dir,'game');
  const stack = 'node:internal/modules/cjs/loader:1404\n  throw err;\n  ^\n\nError: Cannot find module';
  world.machines = [{name:null,layout:'ready'}];
  const machine = detect => async (bin, argv) => argv.includes('-e') ? reply({repos:[repo],free:8,total:32}) :
    argv.some(a => String(a).endsWith('agent.mjs')) ? detect() : {code:0,stdout:argv.includes('rev-parse') ? 'abc1234\n' : '## main\n',stderr:''};
  for (const detect of [async () => { throw new Error('exec timed out after 20000 ms'); }, async () => ({code:1,stdout:'',stderr:stack})]) {
    world.exec = machine(detect);
    const card = new fleetMod.default(); card.init({},cx); await settle();
    render(card);
    assert.ok(screen.texts.includes('Run the Octopus installer again to list agents.'));
    assert.equal(screen.texts.some(text => text.includes('node:internal')),false);
    assert.ok(screen.texts.includes('main · abc1234 · 0 tracked changes'));
    for (const id of ['p0-0','launch-omp-0','launch-claude-0','sh0','team0']) assert.ok(screen.handlers.has(id),id);
    assert.equal(screen.tips.get('launch-claude-0'),'Start Claude Code in game. You choose its model first.');
  }
  world.exec = machine(async () => reply({agents:{omp:{bin:'omp',version:'19.6.1',min:'19.0.0',ok:true},claude:{bin:'claude',version:'2.0.9',min:'2.1.112',ok:false}}}));
  const card = new fleetMod.default(); card.init({},cx); await settle();
  render(card);
  assert.ok(screen.texts.includes('Claude Code 2.0.9 · needs 2.1.112+'));
  assert.equal(screen.handlers.has('launch-claude-0'),false);
  assert.ok(screen.opacity.get('launch-claude-0') < 1);
  assert.equal(screen.tips.get('launch-claude-0'),'Claude Code 2.0.9 on Local is older than 2.1.112. Update it and run the Octopus installer again.');
  assert.ok(screen.handlers.has('launch-omp-0'));
  for (const id of ['sh0','team0']) assert.ok(screen.tips.get(id),id);
});

test('a launch note is in the message after a stage starts and stays on its job in the run monitor', async () => {
  hosts[0].mcp = true;
  try {
    world.shared = new Map([['octopus.models',{[profiles.projectKey(0,dir)]:claudeDefault}]]);
    let terminal = 0;
    world.exec = runtime((bin, argv) => {
      if (bin === 'hc' && argv[0] === 'run') return reply({address:'t'+(++terminal),state:'live'});
      throw new Error(`Not run in tests: ${bin} ${argv.join(' ')}`);
    });
    const workshop = new Workshop(); workshop.init({},cx); await settle();
    workshop.load({name:'Parallel check',host:0,steps:[step(0,'plan','Plan it.'),step(0,'reviewer','Review it.',true)]});
    workshop.dirs[0].set_value(dir); workshop.task.set_value('Check the change.');
    await click(workshop,'run');
    const note = 'MCP is off for this parallel step: Claude Code cannot limit your MCP servers to read-only tools.';
    assert.ok(workshop.message.includes(`Local · Planner: ${note} Local · Reviewer: ${note}`));
    const [run] = world.shared.get('octopus.history');
    assert.deepEqual(run.rounds[0].map(job => [job.address,job.note]),[['t1',note],['t2',note]]);
    workshop.load({name:'Other',steps:[step(0,'plan')]});
    workshop.showRun(world.shared.get('octopus.history')[0]);
    assert.equal(render(workshop).texts.filter(text => text === note).length,4);
  } finally { hosts[0].mcp = false; world.shared = new Map(); }
});

test('AGY sends a multiline brief as one interactive argument, never storing it in a reusable preset', async t=>{
  const {editor}=flowFixture(t);
  editor.teamMode=true;
  const brief='A brass compass\n--model other $(echo surprise)';
  world.exec=async (bin,argv)=>argv[0]==='-e' ? {code:0,stdout:'/tools/agy'} :
    {code:0,stdout:'gemini-test\tGemini Test\n'};
  await click(editor,'cli-launch');
  await click(editor,'cli-models');
  await click(editor,'cli-model0');
  editor.cli.task.set_value(brief);
  await click(editor,'cli-save');
  await click(editor,'cli-use');
  const [action,launch]=world.runs.at(-1);
  assert.equal(action,'space.new');
  assert.equal(launch.folder,dir);
  assert.deepEqual(launch.argv.slice(0,-1),['/tools/agy','--model','gemini-test','--prompt-interactive']);
  assert.match(launch.argv.at(-1),/image generation/);
  assert.ok(launch.argv.at(-1).endsWith(brief));
  assert.ok(!JSON.stringify([...world.shared]).includes('brass compass'));
});

test('external team assignments require confirmation, preserve the managed profile and cannot replace the manager',async t=>{
  const {editor}=flowFixture(t);
  editor.teamMode=true;
  const key=profiles.projectKey(0,dir);
  const managed={...await profiles.baseProfile(hosts[0],'designer',true),first:'Private initial message'};
  world.shared.set('octopus.profiles',{[key]:{designer:managed}});
  assert.ok(!render(editor).handlers.has('cli-manager'));
  await click(editor,'cli-designer');
  await click(editor,'cli-new');
  editor.cli.name.set_value('Illustrator');
  editor.cli.bin.set_value('/tools/artist');
  editor.cli.args.set_value('["{prompt}","{prompt}"]');
  await click(editor,'cli-use');
  assert.match(editor.cli.message,/exactly one/);
  editor.cli.args.set_value('["-i","{prompt}"]');
  await click(editor,'cli-use');
  const launched=[];
  world.exec=runtime((bin,args)=>{
    if (args[0]==='-e') return {code:0,stdout:'/tools/artist'};
    launched.push(args);
    return reply({state:'live'});
  });
  await click(editor,'open-team');
  assert.match(editor.message,/Illustrator/);
  assert.deepEqual(launched,[]);
  await click(editor,'open-team');
  const peer=launched.find(a=>a.includes('octopus.role=designer'));
  assert.deepEqual(peer.slice(peer.indexOf('--')+1,-1),['/tools/artist','-i']);
  assert.match(peer.at(-1),/Designer/);
  assert.doesNotMatch(peer.at(-1),/Private initial message/);
  await click(editor,'member-designer');
  await click(editor,'cli-restore');
  assert.deepEqual(world.shared.get('octopus.profiles')[key].designer,managed);
});

function flowFixture(t) {
  const original = {...world};
  const reports = new Map(), launches = [];
  Object.assign(world,{shared:new Map(),runs:[],terminals:[],read:file=>reports.get(file.split('/').pop().slice(0,-5))});
  world.exec = runtime((bin, argv) => {
    assert.equal(bin,'hc');
    assert.equal(argv[0],'run');
    launches.push(argv.at(-1));
    const address='t'+launches.length;
    world.terminals.push({name:argv[argv.indexOf('--name')+1],address,state:'live',status:'done'});
    return reply({address,state:'live'});
  });
  const editor = new Workshop();
  editor.init({},cx);
  editor.load({name:'Review',host:0,steps:[step(0,'plan'),step(0,'reviewer','Check',true),step(0,'test')]});
  editor.dirs[0].set_value(dir);
  editor.task.set_value('Review the release.');
  let timer;
  const controller=startController({timer:{every(_,cb) { timer=()=>cb(cx); }}});
  t.after(()=>{controller.stop();editor.close();Object.assign(world,original);world.read=original.read;world.props=original.props;});
  const current=()=>runById(editor.current);
  const report=(i,text,extra={})=>{
    const job=current().rounds.at(-1)[i].id;
    reports.set(job,JSON.stringify({job,text,...extra}));
  };
  return {editor,launches,current,report,timer,advance:async()=>{timer();await settle();}};
}

function mission(t,id) {
  const window=globalThis.window;
  globalThis.window={paint_path:()=>screenElement()};
  const deck=new Overview();
  world.props={overlay:'preview',flowId:id};
  deck.init({},cx);
  world.props={};
  t.after(()=>{deck.close();if (window===undefined) delete globalThis.window;else globalThis.window=window;});
  return deck;
}

test('history actions preserve selection, separate archives and never resume Auto on restore',async t=>{
  const {editor,current,advance,launches,report}=flowFixture(t);
  await click(editor,'run');
  const original=current(),id=original.id;
  const other={...original,id:'another',task:'A different prompt',finished:true};
  const older=Array.from({length:13},(_,i)=>({...other,id:'saved-'+i,closed:true}));
  world.shared.set('octopus.history',[other,original,...older]);
  const deck=mission(t,id);
  await click(deck,'toggle-runs');
  assert.ok(!render(deck).handlers.has('run-another'));
  assert.ok(shows(deck,original.task));
  await click(deck,'toggle-runs');
  await click(deck,'run-another');
  assert.ok(shows(deck,other.task));
  await click(deck,'delete-another');
  await click(deck,'run-'+id);
  assert.ok(!render(deck).handlers.has('confirm-another'));
  assert.ok(!render(deck).handlers.has('delete-'+id));
  await click(deck,'archive-'+id);
  await click(deck,'cancel-'+id);
  assert.ok(!current().closed);
  await click(deck,'archive-'+id);
  await click(deck,'confirm-'+id);
  assert.ok(current().closed);
  assert.ok(!render(deck).handlers.has('run-'+id));
  await click(deck,'archived-runs');
  assert.ok(render(deck).handlers.has('run-saved-12'));
  await click(deck,'restore-'+id);
  report(0,'One');report(1,'Two');await advance();
  assert.equal(launches.length,2);
  assert.ok(!current().closed && current().paused);
  await click(deck,'run-another');
  await click(deck,'delete-another');
  await click(deck,'confirm-another');
  assert.equal(runById(other.id),undefined);
  assert.equal(current().id,id);
  assert.ok(shows(deck,original.task));
});

for (const pipeline of [false,true]) test(`rerun a ${pipeline?'pipeline':'flow'} from a frozen run without editing the original or auto-launching`,async t=>{
  const {editor,current,launches}=flowFixture(t);
  if (pipeline) {
    await click(editor,'pipelines');
    await click(editor,'pipeline-empty');
    editor.name.set_value('Two workflows');
    editor.pipeline.add({name:'First',steps:[step(0,'plan')]});
    editor.pipeline.add({name:'Second',steps:[step(0,'reviewer')]});
  } else {
    await click(editor,'expand-note1');
    editor.lines[1].note.set_value('Read all changes.\nReport issues.');
    await click(editor,'text-done');
  }
  const prompt='First line\n\n  Keep formatting <asset> & ölçü.';
  editor.task.set_value(prompt);
  await click(editor,'save');
  await click(editor,'run');
  const original=structuredClone(current()),id=original.id,started=launches.length;
  const deck=mission(t,id);
  let copied;
  render(deck).handlers.get('copy-prompt-'+id)(null,{...cx,write_to_clipboard:value=>{copied=value;}});
  assert.equal(copied,prompt);
  world.shared.set(pipeline?'octopus.pipelines':'octopus.recipes',[]);
  await click(deck,'rerun-'+id);
  world.props=world.runs.at(-1)[1].props;
  const copy=new Workshop();copy.init({},cx);await settle();t.after(()=>copy.close());
  assert.equal(copy.task.value(),prompt);
  assert.equal(copy.runName.value(),'');
  assert.equal(copy.current,null);
  assert.ok(!copy.source);
  assert.deepEqual(copy.config().steps,original.steps);
  if (pipeline) assert.deepEqual(copy.config().pipeline.nodes,original.pipeline.nodes);
  else assert.equal(copy.lines[1].note.value(),'Read all changes.\nReport issues.');
  await click(copy,'expand-task');
  copy.task.set_value('New task only');
  await click(copy,'text-done');
  assert.equal(launches.length,started);
  await click(copy,'run');
  assert.notEqual(copy.current,id);
  assert.equal(runById(copy.current).task,'New task only');
  assert.match(launches.at(-1),/Task: New task only/);
  assert.deepEqual(runById(id),original);
});

test('studio presets retain edits and independent copies without saving the per-run brief',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'new-studio');
  editor.dirs[0].set_value(dir);
  editor.task.set_value('One-off private brief');
  editor.lines[1].note.set_value('Use a three-quarter view');
  await click(editor,'save');
  const original=world.shared.get('octopus.recipes')[0];
  assert.equal(original.autoAdvance,true);
  assert.equal(original.paths[0],dir);
  assert.ok(!JSON.stringify(original).includes('One-off private brief'));
  editor.lines[2].note.set_value('Under 200 triangles');
  await click(editor,'save');
  editor.name.set_value('Variation');
  editor.lines[1].note.set_value('Front view');
  await click(editor,'copy');
  const [copy,updated]=world.shared.get('octopus.recipes');
  assert.notEqual(copy.id,updated.id);
  assert.equal(updated.id,original.id);
  assert.equal(updated.steps[1].note,'Use a three-quarter view');
  assert.equal(updated.steps[2].note,'Under 200 triangles');
  await click(editor,'r'+copy.id);
  assert.equal(editor.lines[1].note.value(),'Front view');
  assert.equal(editor.task.value(),'');
});

test('editing a studio preset as ordinary stages leaves its original and task separate',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'new-studio');
  editor.task.set_value('One-off brief');
  editor.lines[1].note.set_value('New angle');
  await click(editor,'save');
  const original=world.shared.get('octopus.recipes')[0];
  await click(editor,'as-staged');
  assert.equal(editor.task.value(),'One-off brief');
  assert.equal(editor.source,undefined);
  assert.equal(editor.lines[1].note.value(),'New angle');
  await click(editor,'agent1');
  world.exec=()=>reply(['image-host-model']);
  await click(editor,'step-models');
  await click(editor,'step-model-0');
  editor.stepEditor.note.set_value('Front and side views');
  await click(editor,'step-save');
  await click(editor,'serial');
  await click(editor,'agent3');
  await click(editor,'step-agent-custom');
  editor.stepEditor.name.set_value('GLB inspector');
  editor.stepEditor.bin.set_value('inspector');
  editor.stepEditor.args.set_value('["{input}","{prompt}"]');
  await click(editor,'step-save');
  assert.match(editor.stepEditor.error,/requires a file input/);
  await click(editor,'step-input-glb');
  editor.stepEditor.args.set_value('["{input}","{file}","{prompt}"]');
  editor.stepEditor.file.set_value('../outside.zip');
  await click(editor,'step-save');
  assert.match(editor.stepEditor.error,/project-relative reference file/);
  editor.stepEditor.file.set_value('animations/My Game.zip');
  await click(editor,'step-save');
  await click(editor,'save');
  const [staged,legacy]=world.shared.get('octopus.recipes');
  assert.equal(staged.steps[3].cli.file,'animations/My Game.zip');
  assert.deepEqual(legacy,original);
  assert.notEqual(staged.id,legacy.id);
  assert.equal(staged.steps.some(s=>s.studio),false);
  assert.equal(staged.steps[1].cli.model,'image-host-model');
  assert.equal(staged.steps[1].note,'Front and side views');
  assert.equal(staged.steps[3].io.input,'glb');
  assert.equal(staged.steps[3].cli.bin,'inspector');
  await click(editor,'r'+staged.id);
  assert.equal(editor.task.value(),'');
  await click(editor,'agent1');
  await click(editor,'step-agent-managed');
  await click(editor,'step-cancel');
  assert.equal(editor.lines[1].cli.agent,'agy');
  await click(editor,'agent3');
  await click(editor,'step-agent-managed');
  await click(editor,'step-save');
  assert.equal(editor.lines[3].cli,undefined);
  assert.equal(editor.lines[3].io.input,'glb');
});

test('Auto binds the real preceding job, not a reported path, and respects task-only input',async t=>{
  const {editor,current,report,advance}=flowFixture(t);
  const calls=[];
  world.exec=async (bin,args)=>{
    if (args.at(-2)==='check') return {code:0,stdout:'Available'};
    assert.equal(bin,'hc');
    calls.push({spec:JSON.parse(args.at(-2)),prompt:args.at(-1)});
    return reply({address:'t'+calls.length,state:'live'});
  };
  await click(editor,'rmodel');
  editor.dirs[0].set_value(dir);
  editor.task.set_value('A telescope');
  await click(editor,'agent1');
  await click(editor,'step-input-task');
  await click(editor,'step-save');
  await click(editor,'run');
  report(0,'Excluded report');
  await advance();
  assert.doesNotMatch(calls[1].prompt,/Excluded report/);
  const reference=current().rounds[1][0].id;
  report(0,'Reference: /somewhere/other.jpg');
  await advance();
  assert.equal(calls[2].spec.source.job,reference);
  assert.equal(calls[2].spec.source.io.output,'image');
  assert.equal(calls[2].spec.io.three,true);
  assert.equal(calls[2].spec.cli.model,'gpt-6.3-astra');
  assert.match(calls[2].prompt,/A telescope/);
  assert.doesNotMatch(JSON.stringify(calls[2].spec),/other.jpg/);
  report(0,'GLB export failed',{error:'No mesh'});
  await advance();
  assert.equal(current().paused,true);
  assert.match(current().issue,/No mesh/);
});

test('a managed file output must exist before Auto sends it to the CLI',async t=>{
  const {editor,current,report,advance,launches}=flowFixture(t);
  const original=world.exec;
  world.exec=(bin,args)=>{
    if (!args[0].endsWith('/batch.mjs')) return original(bin,args);
    if (args[1]==='check') return {code:0,stdout:'available'};
    if (args[1]==='prepare') return reply({instructions:'Write the code to output.js'});
    if (args[1]==='verify') return {code:1,stderr:'Missing output.js'};
    throw new Error('Unexpected launch');
  };
  editor.load({name:'Code review',host:0,autoAdvance:true,steps:[
    {...step(0,'developer'),io:{input:'previous',output:'code',filename:'output.js',value:'',three:false}},
    {...step(0,'reviewer'),cli:{agent:'codex',model:'selected'},io:{input:'code',output:'text',filename:'',value:'',three:false}},
  ]});
  editor.task.set_value('Implement and review');
  await click(editor,'run');
  assert.match(launches[0],/Write the code to output.js/);
  report(0,'Done');
  await advance();
  assert.equal(current().paused,true);
  assert.match(current().issue,/Missing output.js/);
  assert.equal(launches.length,1);
});

test('auto studio waits for each report, uses the same artifact folder and stops on image failure',async t=>{
  const {editor,current,advance,report}=flowFixture(t);
  const calls=[];
  world.exec=async (bin,args)=>{
    if (args.at(-1)==='check') return {code:0,stdout:'Available'};
    calls.push(args.slice(args.indexOf('--')+1));
    return reply({address:'t'+calls.length,state:'live'});
  };
  await click(editor,'new-studio');
  editor.dirs[0].set_value(dir);
  await click(editor,'probe');
  assert.equal(calls.length,0);
  editor.task.set_value('A brass compass');
  await click(editor,'run');
  const folder=current().rounds[0][0].id;
  await advance();
  assert.equal(calls.length,1);
  report(0,'Turquoise needle');
  await advance();
  assert.match(calls[1].at(-1),/Turquoise needle/);
  report(0,'',{error:'Missing image'});
  await advance();
  assert.equal(current().paused,true);
  assert.match(current().issue,/Missing image/);
  assert.equal(calls.length,2);
  report(0,'Reference: reference.png');
  await click(editor,'pause-auto');
  await advance();
  assert.deepEqual(calls.map(a=>a.slice(2,4)),[['plan',folder],['designer',folder],['developer',folder]]);
  const workspace={folder:'brass_compass_'+current().id,stage:'01_studio_'+folder};
  for (const args of calls) assert.deepEqual(JSON.parse(args.at(-2)),workspace);
  assert.ok(calls[2].at(-1).endsWith('Reference: reference.png'));
  report(0,'model.glb');
  await advance();
  assert.equal(current().finished,true);
});

test('opting out of Auto survives saving a flow and requires reviewed text for each loop',async t=>{
  const {editor,launches,advance,current,report}=flowFixture(t);
  await click(editor,'auto-advance',false);
  assert.equal(editor.config().loop,false);
  await click(editor,'loop',true);
  editor.cycles.set_value('1');
  assert.throws(()=>editor.config(),/cycles/);
  editor.cycles.set_value('');
  await click(editor,'save');
  editor.load(world.shared.get('octopus.recipes')[0]);
  assert.deepEqual([editor.loop,editor.autoAdvance,editor.cycles.value()],[true,false,'']);
  editor.task.set_value('Review the release.');
  await click(editor,'run');
  report(0,'One'); report(1,'Two');
  await advance();
  await click(editor,'advance');
  assert.equal(launches.length,2);
  await click(editor,'read');
  editor.output.set_value('Edited handoff');
  await click(editor,'advance');
  assert.match(launches[2],/Approved handoff.*\nEdited handoff$/);
  report(0,'Final');
  await advance();
  assert.equal(current().cycle,1);
  await click(editor,'read');
  await click(editor,'advance');
  assert.equal(current().cycle,2);
  assert.equal(current().rounds.length,1);
  assert.match(launches[3],/Final$/);
  await click(editor,'stop-loop');
  assert.equal(current().loop,false);
});

test('flows automatically join final reports, loop to fresh jobs and stop at the requested cycle',async t=>{
  const {editor,launches,current,report,advance,timer}=flowFixture(t);
  await click(editor,'loop',true); editor.cycles.set_value('2');
  await click(editor,'run');
  assert.equal(world.runs.at(-1)[1].mod,'octopus-overview');
  const first=current().rounds[0][0].id;
  report(0,'Planner');
  await advance();
  report(1,'Draft',{provisional:true});
  await advance();
  report(1,'Reviewer');
  world.terminals[1].status='blocked';
  await advance();
  assert.equal(launches.length,2);
  world.terminals[1].status='idle';
  timer();timer();await settle();
  assert.equal(launches.length,3);
  assert.match(launches[2],/Automatic handoff \(not reviewed by a person\):[\s\S]*Planner[\s\S]*Reviewer$/);
  report(0,'Cycle one done');
  await advance();
  assert.equal(current().cycle,2);
  assert.notEqual(current().rounds[0][0].id,first);
  assert.ok(launches.slice(3).every(x=>x.endsWith('Cycle one done')));
  report(0,'Again'); report(1,'Ready');
  await advance(); report(0,'All done');
  await advance(); await advance();
  assert.equal(launches.length,6);
  assert.equal(current().finished,true);
  await click(editor,'read');
  assert.match(editor.output.value(),/All done$/);
});

test('Pause invalidates pending Auto reads; bad job reports pause without dispatch, archive prevents resume',async t=>{
  const {editor,current,report,launches,timer,advance}=flowFixture(t);
  await click(editor,'auto-advance',true);
  await click(editor,'run');
  report(0,'Ready'); report(1,'Reviewed');
  const read=world.read;
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  world.read=async file=>{await wait;return read(file);};
  timer();await tick();pauseRun(current().id);release();await settle();
  assert.equal(launches.length,2);
  report(0,'Wrong',{job:'someoneelse'});
  await click(editor,'pause-auto');
  await advance();
  assert.equal(current().paused,true);
  assert.match(current().issue,/invalid report/);
  report(0,'Ready');
  await click(editor,'pause-auto');
  await click(editor,'archive');await click(editor,'archive');
  await advance();
  assert.equal(launches.length,2);
});

test('opening Workshop again focuses the existing tab without losing an agent draft',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'team-mode');
  editor.goal.set_value('Review the model');
  await click(editor,'new-agent');
  editor.roleEditor.name.set_value('Animator');
  editor.roleEditor.brief.set_value('Plan short, repeatable movements for the character.');
  assert.ok(!render(editor).handlers.has('pipelines'));
  assert.ok(!screen.handlers.has('new-agent'));
  world.panes=[{pane:'existing',mod:'octopus'}];
  t.after(()=>{delete world.panes;});
  world.props={overlay:'shortcut'};
  const shortcut=new Workshop(); shortcut.init({},cx); await settle(); shortcut.close();
  assert.deepEqual(world.runs.at(-1),['pane.focus',{pane:'existing'}]);
  world.props={};
  await click(editor,'save-type');
  assert.equal(world.shared.get('octopus.types')[0].title,'Animator');
  await click(editor,'exit-types');
  assert.equal(editor.goal.value(),'Review the model');
  assert.equal(editor.dirs[0].value(),dir);
  assert.ok(render(editor).handlers.has('edit-team'));
});

test('the Fleet shortcut opens a project in a tab without replaying its launch on restore',async t=>{
  flowFixture(t);
  world.props={overlay:'fleet'};
  world.shared.set('octopus.paths',[dir+'/project']);
  world.shared.set('octopus.fromFleet',{host:0,launch:'omp'});
  const shortcut=new Workshop(); shortcut.init({},cx); await settle(); shortcut.close();
  const [action,tab]=world.runs.at(-1);
  assert.equal(action,'tab.new');
  assert.equal(tab.mod,'octopus');
  assert.ok(!JSON.stringify(tab.props).includes(dir));
  world.props=tab.props;
  const editor=new Workshop(); editor.init({},cx); await settle();
  assert.equal(editor.picker.cwd,dir+'/project');
  assert.ok(render(editor).texts.includes('Launch OMP'));
  editor.close();
  const restored=new Workshop(); restored.init({},cx); await settle();
  assert.ok(render(restored).handlers.has('edit-team'));
  assert.ok(!screen.handlers.has('apply-model'));
  restored.close();
});

test('preview edits go back to the selected workflow step in the originating tab',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'pipelines');
  const other=new Workshop(); other.init({},cx); await settle();
  world.shared.set('octopus.inspect',{origin:editor.origin,stepIndex:3});
  other.render(cx); editor.render(cx); await settle();
  assert.ok(!other.stepEditor);
  assert.equal(editor.stepEditor.rig,true);
  editor.stepEditor.note.set_value('Keep the root at ground level.');
  await click(editor,'step-save');
  assert.equal(editor.pipeline.nodes[1].steps[0].note,'Keep the root at ground level.');
  other.close();
});

test('tabs separate libraries and keep incomplete graphs, team goals and unsaved flow edits independent',async t=>{
  const {editor}=flowFixture(t);
  editor.task.set_value('Create a bronze dragon. Do not use textures.');
  editor.lines[0].note.set_value('Check the horns');
  assert.ok(render(editor).texts.includes('Bronze Dragon'));
  assert.ok(!screen.handlers.has('role-library'));
  assert.ok(!screen.handlers.has('pipeline-empty'));
  await click(editor,'pipelines');
  await click(editor,'pipeline-empty');
  await click(editor,'pipeline-recipe0');
  editor.name.set_value('A draft chain');
  editor.runName.set_value('Özel Şema / 3D');
  assert.ok(render(editor).texts.includes('Özel Şema 3D'));
  assert.ok(!screen.handlers.has('rmodel'));
  await click(editor,'team-mode');
  editor.goal.set_value('Review the concept');
  assert.ok(render(editor).handlers.has('role-library'));
  assert.ok(!screen.handlers.has('new'));
  assert.ok(!screen.handlers.has('pipeline-empty'));
  await click(editor,'flow-mode');
  assert.equal(editor.lines[0].note.value(),'Check the horns');
  assert.equal(editor.task.value(),'Create a bronze dragon. Do not use textures.');
  assert.equal(editor.runName.value(),'');
  await click(editor,'pipelines');
  assert.equal(editor.name.value(),'A draft chain');
  assert.equal(editor.runName.value(),'Özel Şema / 3D');
  assert.equal(editor.pipeline.nodes[0].name,'Game asset · Image to GLB');
  await click(editor,'team-mode');
  assert.equal(editor.goal.value(),'Review the concept');
});

test('pipeline snapshots keep workflow boundaries, exclude the brief and do not rewrite source recipes',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'rrig');
  await click(editor,'rig-input');
  editor.stepEditor.path.set_value('example/hero.glb');
  await click(editor,'step-save');
  await click(editor,'save');
  const source=structuredClone(world.shared.get('octopus.recipes'));
  await click(editor,'pipelines');
  await click(editor,'pipeline-empty');
  editor.name.set_value('Hero pipeline');
  editor.task.set_value('Private brief');
  await click(editor,'pipeline-recipe0');
  await click(editor,'pipeline-add');
  await click(editor,'pipeline-recipe2');
  await click(editor,'pipeline-step0');
  assert.equal(editor.stepEditor.path.value(),'');
  assert.equal(editor.stepEditor.rig,true);
  editor.stepEditor.note.set_value('Place joints at the armor seams.');
  await click(editor,'step-save');
  await click(editor,'save');
  const saved=world.shared.get('octopus.pipelines')[0];
  assert.deepEqual(saved.pipeline.nodes.map(n=>[n.start,n.count,n.input,n.output]),[[0,3,'task','glb'],[3,1,'glb','glb']]);
  assert.equal(saved.steps[3].io.value,'');
  assert.equal(saved.steps[3].note,'Place joints at the armor seams.');
  assert.equal(saved.task,undefined);
  assert.deepEqual(world.shared.get('octopus.recipes'),source);
  await click(editor,'workflow-left');
  assert.throws(()=>editor.config(),/preceding stage/);
  await click(editor,'pipeline-'+saved.id);
  assert.equal(editor.task.value(),'');
  assert.deepEqual(editor.config().steps,saved.steps);
  await click(editor,'workflow-1');
  await click(editor,'workflow-refresh');
  assert.equal(editor.config().steps[3].note,source[0].steps[0].note);
  assert.equal(editor.config().steps[3].io.value,'');
  editor.name.set_value('Copy');
  await click(editor,'copy');
  const [copy,original]=world.shared.get('octopus.pipelines');
  assert.notEqual(copy.pipeline.id,original.pipeline.id);
  assert.equal(copy.pipeline.id,copy.id);
  await click(editor,'workflow-1');
  await click(editor,'workflow-remove');
  await click(editor,'save');
  assert.match(editor.message,/two workflows/);
  assert.equal(world.shared.get('octopus.pipelines')[0].pipeline.nodes.length,2);
});

test('updating a rig flow adds its new agent to saved pipelines and the open draft without restoring the standalone GLB path',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'rrig');
  await click(editor,'rig-input');
  editor.stepEditor.path.set_value('example/hero.glb');
  await click(editor,'step-save');
  await click(editor,'serial');
  await click(editor,'save');
  await click(editor,'pipelines');
  await click(editor,'pipeline-empty');
  editor.name.set_value('Hero pipeline');
  await click(editor,'pipeline-recipe0');
  await click(editor,'pipeline-add');
  await click(editor,'pipeline-recipe2');
  editor.pipeline.add({name:'Final review',steps:[step(0,'reviewer')]});
  await click(editor,'save');
  const before=world.shared.get('octopus.pipelines')[0];
  editor.task.set_value('Keep this brief.');
  await click(editor,'flow-mode');
  await click(editor,'serial');
  editor.lines[2].note.set_value('Review the motion');
  assert.ok(shows(editor,'3 in draft · 2 saved'));
  await click(editor,'save');
  await click(editor,'pipelines');
  assert.equal(editor.task.value(),'Keep this brief.');
  assert.equal(editor.pipeline.nodes[1].steps[2].note,'Review the motion');
  assert.equal(before.steps.length,6);
  await click(editor,'pipeline-'+before.id);
  const reopened=editor.config();
  assert.equal(reopened.steps[3].io.value,'');
  assert.equal(reopened.steps[5].note,'Review the motion');
  assert.deepEqual(reopened.pipeline.nodes.map(n=>[n.start,n.count]),[[0,3],[3,3],[6,1]]);
});

test('customized pipeline nodes keep local edits and show the new saved count until explicitly reloaded',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'save');
  await click(editor,'pipelines');
  await click(editor,'pipeline-empty');
  editor.name.set_value('Custom review');
  editor.pipeline.add({name:'First',steps:[step(0,'plan')]});
  await click(editor,'pipeline-add');
  await click(editor,'pipeline-recipe2');
  await click(editor,'pipeline-step0');
  editor.stepEditor.note.set_value('Review local requirements.');
  await click(editor,'step-save');
  await click(editor,'save');
  const id=editor.source;
  await click(editor,'flow-mode');
  await click(editor,'serial');
  await click(editor,'save');
  await click(editor,'pipelines');
  assert.ok(shows(editor,'3 here · 4 in saved flow'));
  await click(editor,'pipeline-'+id);
  assert.equal(editor.config().steps[1].note,'Review local requirements.');
  await click(editor,'workflow-1');
  await click(editor,'workflow-refresh');
  assert.equal(editor.config().steps.length,5);
  assert.equal(editor.config().steps[1].note,'');
});

test('a text-only pipeline records the expanded task before dispatch and leaves it intact on retry',async t=>{
  const {editor,current,launches}=flowFixture(t);
  const task='Çizim için plan hazırla.\\n\\n**Ölçü:** 128 × 128';
  await click(editor,'pipelines');
  await click(editor,'pipeline-empty');
  editor.dirs[0].set_value(dir);
  editor.name.set_value('Concept review');
  editor.runName.set_value('Private title');
  editor.pipeline.add({name:'First',steps:[step(0,'plan')]});
  editor.pipeline.add({name:'Second',steps:[step(0,'reviewer')]});
  editor.task.set_value('Plan hazırla');
  const exec=world.exec;
  world.exec=()=>reply({text:task});
  await click(editor,'task');
  world.realReserve=true;
  t.after(()=>{delete world.realReserve;});
  const batch=fileURLToPath(new URL('../runtime/batch.mjs',import.meta.url));
  world.exec=(bin,args,opts)=>args.at(-2)==='reserve'
    ? {code:0,stdout:execFileSync(process.execPath,[batch,...args.slice(-2)],{cwd:opts.cwd,encoding:'utf8'})}
    : exec(bin,args,opts);
  await click(editor,'run');
  const flow=current();
  const file=join(dir,'octopus-output',flow.outputs[0].folder,'prompt.md');
  assert.equal(await readFile(file,'utf8'),task);
  await click(editor,'pause-auto');
  await click(editor,'retry-'+flow.rounds[0][0].id);
  assert.equal(launches.length,2);
  assert.equal(await readFile(file,'utf8'),task);
});

test('a paused pipeline from before retry support can rerun AGY and switch generators without repeating the planner',async t=>{
  const {editor,report,advance,current}=flowFixture(t);
  const calls=[];
  world.exec=(bin,args)=>{
    if (args.at(-2)==='check') return JSON.parse(args.at(-1)).cli.model==='unavailable'
      ? {code:1,stderr:'Model unavailable'} : {code:0,stdout:'Ready'};
    assert.equal(bin,'hc');
    calls.push({spec:JSON.parse(args.at(-2)),prompt:args.at(-1)});
    return reply({address:'t'+calls.length,state:'live'});
  };
  await click(editor,'pipelines');
  editor.task.set_value('Pirate in a T-pose');
  await click(editor,'save');
  await click(editor,'run');
  report(0,'Keep the hat separate');await advance();
  report(0,'',{error:'No fresh image'});await advance();
  const paused=current(), [planner,designer]=paused.rounds;
  delete paused.stageInput;
  const before=structuredClone(paused);
  assert.equal(render(editor).handlers.has('retry-'+planner[0].id),false);
  await click(editor,'generator-'+designer[0].id);
  editor.stepEditor.model.set_value('unavailable');
  await click(editor,'step-save');
  assert.match(editor.message,/Model unavailable/);
  await click(editor,'step-cancel');
  assert.deepEqual(current(),before);
  await click(editor,'retry-'+designer[0].id);
  const retry=current().rounds[1][0];
  assert.notEqual(retry.id,designer[0].id);
  assert.equal(retry.step.cli.agent,'agy');
  assert.match(calls[2].prompt,/Keep the hat separate/);
  report(0,'',{error:'Image quota'});await advance();
  await click(editor,'generator-'+retry.id);
  await click(editor,'step-agent-codex');
  await click(editor,'step-save');
  const replacement=current().rounds[1][0];
  assert.equal(current().id,before.id);
  assert.deepEqual(current().rounds[0],planner);
  assert.equal(current().paused,false);
  assert.equal(current().issue,'');
  assert.equal(calls[3].spec.cli.agent,'codex');
  assert.equal(calls[3].spec.io.filename,'reference.png');
  assert.match(calls[3].prompt,/Pirate in a T-pose[\s\S]*Show the complete object[\s\S]*Keep the hat separate/);
  assert.doesNotMatch(calls[3].prompt,/Nano Banana/);
  assert.equal(replacement.output.stage,'02_designer_'+replacement.id);
  assert.equal(replacement.output.folder,designer[0].output.folder);
  assert.equal(world.shared.get('octopus.pipelines')[0].steps[1].cli.agent,'agy');
  report(0,'New reference');await advance();
  assert.equal(calls[4].spec.source.job,replacement.id);
  assert.deepEqual(calls[4].spec.source.output,replacement.output);
  assert.equal(calls[4].spec.source.io.filename,'reference.png');
  assert.match(calls[4].prompt,/New reference/);
});

test('retry preserves parallel results and edited handoffs, including a failed last stage',async t=>{
  const {editor,report,current,launches}=flowFixture(t);
  await click(editor,'auto-advance',false);
  await click(editor,'run');
  const [first,second]=current().rounds[0];
  report(0,'Plan');
  world.terminals[1].status='working';
  assert.equal(render(editor).handlers.has('retry-'+second.id),false);
  world.terminals[1].status='error';
  await click(editor,'retry-'+second.id);
  assert.deepEqual(current().rounds[0][0],first);
  assert.notEqual(current().rounds[0][1].id,second.id);
  report(1,'Review');
  await click(editor,'read');
  assert.match(editor.output.value(),/Plan[\s\S]*Review/);
  editor.output.set_value('Run only the approved tests');
  await click(editor,'advance');
  const last=current().rounds[1][0];
  await click(editor,'retry-'+last.id);
  assert.equal(launches.length,5);
  assert.match(launches.at(-1),/Approved handoff.*\nRun only the approved tests$/);
  assert.equal(current().rounds.length,2);
  assert.equal(current().cycle,1);
  assert.equal(current().autoAdvance,false);
});

test('resuming in another tab invalidates a retry still checking the model',async t=>{
  const {editor,current,launches}=flowFixture(t);
  await click(editor,'run');
  await click(editor,'pause-auto');
  const original=world.exec,job=current().rounds[0][0];
  let release;
  const wait=new Promise(resolve=>{release=resolve;});
  world.exec=async (...args)=>{await wait;return original(...args);};
  await click(editor,'retry-'+job.id,null,tick);
  const other=new Workshop();other.init({},cx);other.showRun(current());
  await click(other,'pause-auto',null,tick);
  release();await settle();other.close();
  assert.equal(launches.length,2);
  assert.equal(current().rounds[0][0].id,job.id);
  assert.match(editor.message,/Run changed/);
});

test('Prompt to Rig goes directly from text to the generated Three.js GLB to skinning without an image or local input',async t=>{
  const {editor,current,report,advance}=flowFixture(t);
  const calls=[];
  world.exec=(bin,args)=>{
    if(args.at(-2)==='check') return {code:0,stdout:'Ready'};
    calls.push({spec:JSON.parse(args.at(-2)),prompt:args.at(-1)});
    return reply({address:'t'+calls.length,state:'live'});
  };
  await click(editor,'rprompt-rig');
  editor.task.set_value('A modular scout in a rest pose.');
  await click(editor,'save');
  await click(editor,'run');
  assert.equal(calls[0].spec.io.three,true);
  assert.equal(calls[0].spec.io.input,'task');
  assert.match(calls[0].prompt,/modular scout/);
  report(0,'Pivots at shoulders and knees');await advance();
  assert.equal(calls[1].spec.source.job,calls[0].spec.job);
  assert.equal(calls[1].spec.source.io.filename,'model.glb');
  assert.equal(calls[1].spec.io.value,'');
  assert.equal(calls[1].spec.io.rig,true);
  assert.equal(calls[1].spec.io.filename,'rigged.glb');
  assert.match(calls[1].prompt,/Pivots at shoulders/);
  report(0,'Rig ready');await advance();
  assert.equal(current().finished,true);
  assert.equal(calls.length,2);
});

test('Auto sends the actual output of the last modeling job to the rig workflow only after success',async t=>{
  const {editor,current,report,advance}=flowFixture(t);
  const calls=[];
  world.exec=(bin,args)=>{
    if (args.at(-2)==='check') return {code:0,stdout:'Ready'};
    calls.push(JSON.parse(args.at(-2)));
    return reply({address:'t'+calls.length,state:'live'});
  };
  await click(editor,'pipelines');
  editor.task.set_value('Articulated robot');
  await click(editor,'run');
  report(0,'Planned');await advance();
  report(0,'Image ready');await advance();
  const actual=current().rounds[2][0].id;
  await advance();
  assert.equal(calls.length,3);
  report(0,'Missing mesh',{error:'No model.glb'});await advance();
  assert.equal(current().paused,true);
  assert.equal(calls.length,3);
  report(0,'Ignore this text path: somewhere/other.glb');
  await click(editor,'pause-auto');await advance();
  assert.equal(calls[3].source.job,actual);
  assert.equal(current().title,'Articulated Robot');
  assert.deepEqual(calls.map(c=>c.output.folder),Array(4).fill('articulated_robot_'+current().id));
  assert.deepEqual(calls.map(c=>c.output.stage),['01_planner','02_designer','03_developer','04_rigger'].map((name,i)=>name+'_'+calls[i].job));
  assert.deepEqual(calls[3].source.output,calls[2].output);
  assert.equal(calls[3].io.rig,true);
  assert.equal(calls[3].source.io.filename,'model.glb');
  assert.equal(current().pipeline.nodes.length,2);
  report(0,'Rig built');await advance();
  assert.equal(current().finished,true);
  assert.equal(render(editor).handlers.has('rig-result'),false);
  await click(editor,'clone');
  assert.equal(editor.pipeline.nodes[1].steps[0].io.rig,true);
});

test('a new flow and a blank pipeline advance without manual collection or inheriting the previous opt-out',async t=>{
  const {editor,launches,report,advance,current}=flowFixture(t);
  await click(editor,'auto-advance',false);
  await click(editor,'new');
  editor.name.set_value('First flow');
  editor.task.set_value('Inspect changes');
  await click(editor,'serial');
  await click(editor,'run');
  report(0,'Flow plan');await advance();
  assert.match(launches[1],/Automatic handoff[\s\S]*Flow plan$/);
  report(0,'Done');await advance();
  assert.equal(current().finished,true);
  await click(editor,'pipelines');
  await click(editor,'pipeline-auto',false);
  await click(editor,'pipeline-empty');
  editor.name.set_value('Review pipeline');
  editor.task.set_value('Review changes');
  editor.pipeline.add({name:'First',steps:[step(0,'plan')]});
  editor.pipeline.add({name:'Second',steps:[step(0,'reviewer')]});
  await click(editor,'run');
  report(0,'Pipeline plan');await advance();
  assert.match(launches[3],/Automatic handoff[\s\S]*Pipeline plan$/);
  report(0,'Reviewed');await advance();
  assert.equal(current().finished,true);
});

test('flow input edits validate names and types, persist defaults and restore typed run overrides',async t=>{
  const {editor,launches,current}=flowFixture(t);
  await click(editor,'edit-inputs');
  const add=async (name,value)=>{
    await click(editor,'input-add');
    const field=editor.inputEditor.fields.at(-1);
    field.key.set_value(name);
    field.state.set_value(value);
    return field;
  };
  const topic=await add('Topic','Design');
  const scale=await add(' topic ','1.5');
  await click(editor,'input-number-1');
  await click(editor,'input-apply');
  assert.match(editor.inputEditor.error,/Duplicate/);
  scale.key.set_value('Scale');
  scale.state.set_value('NaN');
  await click(editor,'input-apply');
  assert.match(editor.inputEditor.error,/Scale/);
  scale.state.set_value('-1.25');
  topic.key.set_value('Subject');
  await add('Review','');
  await click(editor,'input-toggle-2');
  await click(editor,'input-up-2');
  await click(editor,'input-apply');
  await click(editor,'save');
  const saved=world.shared.get('octopus.recipes')[0];
  assert.deepEqual(saved.inputs.map(f=>[f.name,f.value]),[['Subject','Design'],['Review',false],['Scale',-1.25]]);
  await click(editor,'r'+saved.id);
  await click(editor,'edit-inputs');
  await click(editor,'input-remove-1');
  await click(editor,'input-cancel');
  assert.deepEqual(editor.config().inputs,saved.inputs);
  await click(editor,'input-toggle-1',true);
  editor.runInputs.fields[0].state.set_value('UI "review"');
  editor.task.set_value('Check the results');
  await click(editor,'run');
  const data={Subject:'UI "review"',Review:true,Scale:-1.25};
  assert.equal(current().task,`Run inputs: ${JSON.stringify(data)}\n\nCheck the results`);
  assert.ok(launches.every(prompt=>prompt.includes(current().task)));
  await click(editor,'clone');
  assert.equal(editor.task.value(),'Check the results');
  assert.equal(editor.config().inputs[1].value,true);
  assert.equal(saved.inputs[1].value,false);
});

test('connected flows copy fields once and allow independent pipeline changes and removal',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'edit-inputs');
  await click(editor,'input-add');
  await click(editor,'input-count-0');
  editor.inputEditor.fields[0].key.set_value('Versions');
  editor.inputEditor.fields[0].state.set_value('2');
  await click(editor,'input-apply');
  await click(editor,'save');
  await click(editor,'pipelines');
  await click(editor,'pipeline-empty');
  editor.name.set_value('Combined');
  await click(editor,'pipeline-recipe2');
  editor.runInputs.fields[0].state.set_value('7');
  await click(editor,'pipeline-add');
  await click(editor,'pipeline-recipe2');
  assert.deepEqual(editor.config().inputs,[{name:'Versions',value:7}]);
  await click(editor,'edit-inputs');
  editor.inputEditor.fields[0].key.set_value('Options');
  await click(editor,'input-apply');
  await click(editor,'save');
  const id=editor.source;
  await click(editor,'pipeline-'+id);
  assert.deepEqual(editor.config().inputs,[{name:'Options',value:7}]);
  await click(editor,'edit-inputs');
  await click(editor,'input-remove-0');
  await click(editor,'input-apply');
  await click(editor,'save');
  await click(editor,'pipeline-'+id);
  assert.equal(editor.config().inputs,undefined);
  assert.deepEqual(world.shared.get('octopus.recipes')[0].inputs,[{name:'Versions',value:2}]);
});

test('per-run quantities stay frozen across handoffs, drafts and reruns',async t=>{
  const {editor,launches,current,report,advance}=flowFixture(t);
  editor.openPipeline({name:'Kit',host:0,paths:[dir],inputs:[
    {name:'Helmets',value:3},{name:'Armor',value:2},{name:'Pants',value:1},{name:'Boots',value:4}
  ],nodes:[{name:'Plan',steps:[step(0,'manager')]},{name:'Animate',steps:[step(0,'developer')]}]});
  await click(editor,'save');
  const saved=world.shared.get('octopus.pipelines')[0];
  editor.task.set_value('Create a mountain scout');
  for (const bad of ['','0','-1','2.5']) {
    editor.runInputs.fields[0].state.set_value(bad);
    await click(editor,'run');
    assert.match(editor.message,/Helmets/);
  }
  assert.equal(launches.length,0);
  editor.runInputs.fields[0].state.set_value('5');
  await click(editor,'flow-mode');await click(editor,'pipelines');
  await click(editor,'run');
  const task='Run inputs: {"Helmets":5,"Armor":2,"Pants":1,"Boots":4}\n\nCreate a mountain scout';
  assert.equal(current().task,task);
  assert.match(current().title,/Mountain Scout/);
  report(0,'Proceed');await advance();
  assert.equal(launches.length,2);
  assert.ok(launches.every(prompt=>prompt.includes(task)));
  assert.equal(saved.inputs[0].value,3);
  await click(editor,'clone');
  assert.equal(editor.task.value(),'Create a mountain scout');
  assert.equal(editor.runInputs.fields[0].state.value(),'5');
  editor.task.set_value('New scout');
  await click(editor,'run');
  assert.equal(current().task.split('Run inputs:').length,2);
  assert.match(current().task,/"Helmets":5/);
  assert.doesNotMatch(current().task,/mountain/);
});

test('a manual pipeline keeps its final node open until every report is final',async t=>{
  const {editor,current,report}=flowFixture(t);
  await click(editor,'pipelines');
  await click(editor,'pipeline-empty');
  editor.name.set_value('Review chain');
  await click(editor,'pipeline-auto',false);
  editor.pipeline.add({name:'First',steps:[step(0,'plan'),step(0,'reviewer','',true)]});
  editor.pipeline.add({name:'Second',steps:[step(0,'test')]});
  await click(editor,'save');
  await click(editor,'pipeline-'+world.shared.get('octopus.pipelines')[0].id);
  editor.task.set_value('Compare the proposals');
  await click(editor,'run');
  assert.deepEqual(current().pipeline.nodes.map(n=>n.start),[0,1]);
  report(0,'Plan');report(1,'Review');
  await click(editor,'read');
  await click(editor,'advance');
  report(0,'Interim',{provisional:true});
  await click(editor,'read');
  assert.match(editor.message,/Waiting for final/);
  assert.ok(!current().finished);
  report(0,'Tests complete');
  await click(editor,'read');
  assert.equal(current().finished,true);
  assert.match(editor.output.value(),/Tests complete/);
});

test('project and role slugs transliterate Turkish, collapse separators and keep the original IDs across cycles',async t=>{
  const {editor,current,report,advance}=flowFixture(t);
  world.exec=(bin,args)=>args.at(-2)==='check' ? {code:0,stdout:'Ready'} : reply({address:'t1',state:'live'});
  await click(editor,'rrig');
  editor.lines[0].type={...editor.lines[0].type,title:'3D  Animatör'};
  editor.runName.set_value('İÇ__DÜNYA - Kılıçlı Şövalye');
  editor.task.set_value('Prepare character');
  await click(editor,'loop',true);
  editor.cycles.set_value('2');
  await click(editor,'run');
  const first=current().rounds[0][0], folder='ic_dunya_kilicli_sovalye_'+current().id;
  assert.deepEqual(first.output,{folder,stage:'01_3d_animator_'+first.id});
  report(0,'Ready');await advance();
  const next=current().rounds[0][0];
  assert.notEqual(first.id,next.id);
  assert.deepEqual(next.output,{folder,stage:'01_3d_animator_cycle_2_'+next.id});
});

test('Rig this model targets the exact completed GLB without dispatching another job',async t=>{
  const {editor,current,report,advance}=flowFixture(t);
  const calls=[];
  world.exec=(bin,args)=>{
    if (args.at(-2)==='check') return {code:0,stdout:'Ready'};
    calls.push(JSON.parse(args.at(-2)));
    return reply({address:'t'+calls.length,state:'live'});
  };
  await click(editor,'rmodel');
  editor.task.set_value('Crane');
  await click(editor,'run');
  assert.equal(render(editor).handlers.has('rig-result'),false);
  for(const text of ['Plan','Drawing','Model']) { report(0,text);await advance(); }
  await click(editor,'rig-result');
  const path=`octopus-output/crane_${world.shared.get('octopus.history')[0].id}/03_developer_${calls[2].job}/model.glb`;
  assert.equal(editor.config().steps[0].io.value,path);
  await click(editor,'rrig');
  await click(editor,'rig-latest');
  assert.equal(editor.config().steps[0].io.value,path);
  assert.equal(calls.length,3);
});

test('Mission Control can change a queued CLI without touching the current launch or saved recipe',async t=>{
  const {editor,current,report,advance}=flowFixture(t);
  const launches=[];
  world.exec=(bin,args)=>{
    if (args.at(-2)==='check') return {code:0,stdout:'ready'};
    launches.push(JSON.parse(args.at(-2)));
    return reply({address:'t'+launches.length,state:'live'});
  };
  await click(editor,'rmodel');
  editor.dirs[0].set_value(dir);
  editor.task.set_value('A train');
  await click(editor,'save');
  await click(editor,'run');
  const before=current();
  openWorkshop({flowId:before.id,stepIndex:1});
  world.props=world.runs.at(-1)[1].props;
  const edit=new Workshop(); edit.init({},cx); await settle();
  t.after(()=>edit.close());
  edit.stepEditor.model.set_value('new-image-model');
  await click(edit,'step-save');
  assert.equal(current().paused,true);
  assert.deepEqual(current().rounds,before.rounds);
  assert.equal(world.shared.get('octopus.recipes')[0].steps[1].cli.model,'');
  report(0,'Plan');
  await advance();
  assert.equal(launches.length,1);
  await click(edit,'pause-auto');
  await advance();
  assert.equal(launches[1].cli.model,'new-image-model');
});

test('Mission Control edits only the queued profile, pauses Auto and sends assigned skills on resume',async t=>{
  const {editor,current,report,advance}=flowFixture(t);
  await click(editor,'auto-advance',true);
  await click(editor,'run'); report(0,'Plan');report(1,'Checked');
  const flow=current();
  openWorkshop({flowId:flow.id,stepIndex:2,skills:true});
  world.props=world.runs.at(-1)[1].props;
  const edit=new Workshop(); edit.init({},cx); await settle();
  assert.equal(edit.profile.page,1);
  await click(edit,'skill-'+skills[0].id,true);
  await click(edit,'save-profile');
  assert.equal(current().paused,true);
  assert.deepEqual(current().steps[2].profile.skills,[skills[0].id]);
  assert.deepEqual(current().rounds,flow.rounds);
  await advance();
  assert.equal(current().rounds.length,1);
  const exec=world.exec;let spec;
  world.exec=(bin,argv)=>{if(argv.includes('prepare')) spec=JSON.parse(argv.at(-1));return exec(bin,argv);};
  await click(edit,'pause-auto'); await advance();
  assert.deepEqual(spec.skills.ids,[skills[0].id]);
  edit.close();
});

test('Team Skills shortcut and preview edit target a single project member',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'team-mode');
  await click(editor,'skills-developer');
  await click(editor,'skill-'+skills[0].id,true);
  await click(editor,'save-profile');
  const key=profiles.projectKey(0,dir);
  const saved=()=>world.shared.get('octopus.profiles')[key];
  assert.deepEqual(Object.keys(saved()),['developer']);
  assert.deepEqual(saved().developer.skills,[skills[0].id]);
  world.shared.set('octopus.inspect',{origin:editor.origin,role:'developer',skills:true});
  editor.render(cx);await settle();
  assert.equal(editor.profile.page,1);
  await click(editor,'remove-skill-'+skills[0].id);
  await click(editor,'save-profile');
  assert.deepEqual(saved().developer.skills,[]);
});

test('CLI step descriptions expand in place without executing the workflow or replacing newer edits',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'rmodel');
  const draft='apply mixamo animations walk and idle';
  const expanded='Apply the Mixamo Walk and Idle animations to the supplied rig and check both clips.';
  const note=editor.lines[2].note, other=editor.lines[1].note.value();
  note.set_value(draft);
  let finish;
  world.exec=(bin,argv)=>new Promise(resolve=>{
    const request=JSON.parse(argv.at(-1));
    assert.equal(request.kind,'step');
    assert.equal(request.text,draft);
    assert.equal(request.model,'lab/fast');
    finish=()=>resolve(reply({text:expanded}));
  });
  await click(editor,'note2',null,tick);
  finish(); await settle();
  assert.equal(note.value(),expanded);
  assert.equal(editor.lines[1].note.value(),other);
  assert.equal(world.runs.length,0);
  await click(editor,'note2');
  assert.equal(note.value(),draft);
  await click(editor,'agent2');
  await click(editor,'step-rewrite',null,tick);
  editor.stepEditor.note.set_value('Only use Idle');
  finish(); await settle();
  assert.equal(editor.stepEditor.note.value(),'Only use Idle');
  await click(editor,'step-cancel');
  assert.equal(note.value(),draft);
  await click(editor,'agent2');
  await click(editor,'step-rewrite',null,tick);
  finish(); await settle();
  await click(editor,'step-save');
  assert.equal(note.value(),expanded);
  assert.equal(editor.lines[2].cli.agent,'codex');
});

test('pipeline task rewrite uses the selected project model, keeps the title and never starts or edits a saved pipeline',async t=>{
  const {editor}=flowFixture(t);
  await click(editor,'pipelines');
  editor.dirs[0].set_value(dir);
  world.shared.set('octopus.models',{[profiles.projectKey(0,dir)]:claudeDefault});
  editor.runName.set_value('Dragon');
  await click(editor,'save');
  const saved=structuredClone(world.shared.get('octopus.pipelines'));
  assert.equal(saved.length,1);
  const draft='Ejderha modeli yap',expanded='Animasyona uygun bir ejderha modeli oluştur.';
  editor.task.set_value(draft);
  let request;
  world.exec=async (_,args)=>{request=JSON.parse(args.at(-1));return reply({text:expanded});};
  await click(editor,'task');
  assert.equal(request.model,claudeDefault.model);
  assert.equal(request.kind,'task');
  assert.equal(request.text,draft);
  assert.equal(editor.task.value(),expanded);
  assert.equal(editor.taskTitle(),'Dragon');
  assert.deepEqual(world.shared.get('octopus.pipelines'),saved);
  assert.equal(world.runs.length,0);
  await click(editor,'task');
  assert.equal(editor.task.value(),draft);
});

test('wand fills just the task, allows undo and rejects a late result after typing',async t=>{
  const {editor}=flowFixture(t);
  const original=editor.task.value(), note=editor.lines[1].note.value();
  let finish;
  world.exec=(bin,argv)=>new Promise(resolve=>{
    const request=JSON.parse(argv.at(-1));
    assert.equal(request.text,original);
    assert.equal(request.model,'lab/fast');
    assert.equal(request.kind,'task');
    finish=()=>resolve(reply({text:'Review the release for regressions.'}));
  });
  await click(editor,'task',null,tick);
  finish(); await settle();
  assert.equal(editor.task.value(),'Review the release for regressions.');
  assert.equal(editor.lines[1].note.value(),note);
  await click(editor,'task');
  assert.equal(editor.task.value(),original);
  await click(editor,'task',null,tick);
  editor.task.set_value('My newer text');
  finish(); await settle();
  assert.equal(editor.task.value(),'My newer text');
});

test('two deck tabs cannot dispatch the same stage twice; a failed launch stops Auto',async t=>{
  const {editor,report,current,launches,timer,advance}=flowFixture(t);
  await click(editor,'auto-advance',true);await click(editor,'run');
  report(0,'Plan');report(1,'Checked');
  let second;
  const controller=startController({timer:{every(_,cb){second=()=>cb(cx);}}});
  t.after(()=>controller.stop());
  const exec=world.exec;
  world.exec=async(bin,argv)=>{
    const result=await exec(bin,argv);
    return bin==='hc'?{code:1,stderr:'Target unavailable'}:result;
  };
  timer();second();await settle();
  assert.equal(launches.length,3);
  assert.equal(current().paused,true);
  assert.match(current().rounds[1][0].error,/Target unavailable/);
  await advance();
  assert.equal(launches.length,3);
});
