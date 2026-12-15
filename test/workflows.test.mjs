import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { coordinator } from '../runtime/dispatch.mjs';
import { bindRoleTools } from '../runtime/access.mjs';
import { main as runtimeMain } from '../runtime/agent.mjs';

// Each install generates this module. Do not depend on a developer's Herdr home.
const dir = await mkdtemp(join(tmpdir(), 'octopus tests '));
after(() => rm(dir, {recursive:true,force:true}));
const host = (on, model) => ({on, title:on || 'Local', agent:'omp', model, effort:'', home:dir, platform:process.platform,
  omp:'omp', hc:'hc', node:'node', path:on ? '/usr/bin:/bin' : '', templates:join(dir,'templates'),
  agents:{omp:{bin:'omp',version:'19.6.1'},claude:{bin:'claude',version:'2.1.325'}}});
const inventory = [host(null,'local/chat'), host('studio','lab/fast'), host('build','lab/deep')];
const runtime = join(dir,'.herdr','octopus');
const ompModels = JSON.stringify({models:[
  {kind:'chat',provider:'local',id:'chat',selector:'local/chat',name:'Local Chat',thinking:['low','high'],contextWindow:128000,input:['text']},
  {kind:'chat',provider:'lab',id:'fast',selector:'lab/fast',name:'Lab Fast',thinking:[],contextWindow:32000,input:['text']},
  {kind:'chat',provider:'lab',id:'deep',selector:'lab/deep',name:'Lab Deep',thinking:['low','high'],contextWindow:200000,input:['text','image']},
  {kind:'chat',provider:'lab',id:'chosen',selector:'lab/chosen',name:'Lab Chosen',thinking:['low'],contextWindow:64000,input:['text']},
  {kind:'embedding',provider:'lab',id:'embed',selector:'lab/embed',name:'Lab Embed'},
]});
// No agent or model runs in tests: OMP's catalog is canned and every other program fails.
const run = (bin, args) => {
  if (bin === 'omp' && args.join(' ') === 'models --json --no-extensions') return ompModels;
  throw new Error(`Not run in tests: ${bin} ${args.join(' ')}`);
};
// Stands in for Herdr's exec: runs agent.mjs in-process as the machine named by options.on.
async function exec(bin, argv, options = {}) {
  const call = [bin, ...argv], at = call.findIndex(a => a.endsWith('/agent.mjs'));
  if (at < 0) throw new Error(`Unexpected command in tests: ${call.join(' ')}`);
  const h = inventory.find(h => h.on === (options.on ?? null));
  try {
    const result = await runtimeMain(call.slice(at + 1), {base:runtime, config:{hosts:[{...h,on:null}]}, run});
    return {code:0, stdout:JSON.stringify(result), stderr:''};
  } catch (e) { return {code:1, stdout:'', stderr:e.message}; }
}
async function fixture(count) {
  const mod = join(dir,String(count));
  await cp(new URL('../mods/octopus/',import.meta.url),mod,{recursive:true});
  // The installer copies the shared agent facts and role defaults into each mod.
  await cp(new URL('../runtime/agents/meta.mjs',import.meta.url),join(mod,'agents.js'));
  await cp(new URL('../runtime/roles.mjs',import.meta.url),join(mod,'roles.js'));
  await writeFile(join(mod,'package.json'),'{"type":"module"}');
  await writeFile(join(mod,'hosts.js'),`export const hosts=${JSON.stringify(inventory.slice(0,count))}, projects=[];`);
  return pathToFileURL(mod+'/');
}
const mod = await fixture(3);
const { hosts, recipes, step, route, validate, launchArgs, folder, collect } = await import(new URL('flow.js',mod));
const { stages } = await import(new URL('stages.js',mod));
await cp(new URL('../mods/octopus-overview/graph.js',import.meta.url),new URL('graph.js',mod));
const { snapshot } = await import(new URL('graph.js',mod));
const { teamArgs, openTeam, projectTeam } = await import(new URL('team.js',mod));
const { defaultTeam, initialTypes, asMember, roleDraft, roster, customProfile } = await import(new URL('roster.js',mod));
const { agentCommand, baseProfile, validateProfile } = await import(new URL('profiles.js',mod));
const { callRuntime, defaultModel, listModels, plainCommand, requireModel, runtimeCall, selection } = await import(new URL('models.js',mod));
const { ready } = await import(new URL('sync.js',mod));
const story = initialTypes.find(t=>t.id==='storyteller');
const author = roleDraft({id:'r1234567890',title:'  World   Writer ',brief:'Own quest text.',access:'read'},initialTypes);
const paths = hosts.map(()=>dir);
const read = path => readFile(path,'utf8');
const id = '123456789abcdef12345';
await cp(new URL('../templates/',import.meta.url),hosts[0].templates,{recursive:true});

test('one machine can run a four-step recipe without any remote config', async () => {
  const local = await import(new URL('flow.js',await fixture(1)));
  for (const r of local.recipes) {
    local.validate(r.steps);
    assert.deepEqual([...new Set(r.steps.map(s=>s.host))],[0]);
  }
  assert.deepEqual(stages(local.recipes[0].steps).map(g=>g.length),[3,1]);
});

test('routing to either local or a single remote preserves the distributed recipe', () => {
  const steps = recipes[0].steps;
  for (const machine of [0,1,2]) assert.deepEqual(route(steps,machine).map(s=>s.host),Array(4).fill(machine));
  assert.deepEqual(route(steps,'all').map(s=>s.host),[0,1,2,0]);
  assert.throws(()=>route(steps,3));
  assert.throws(()=>folder(step(1,'plan'),['','relative']));
  assert.equal(folder(step(2,'opinion'),[]),hosts[2].home+'/.herdr/octopus/opinion');
});

test('Storyteller can be a fifth member or replace Designer, never a mandatory member', () => {
  assert.equal(defaultTeam.includes(story.id),false);
  const extended = roster([...defaultTeam,story.id],initialTypes);
  assert.equal(extended[4].title,'Storyteller');
  const replaced = roster(defaultTeam.map(r=>r==='designer'?story.id:r),initialTypes);
  assert.deepEqual(replaced.map(m=>m.role),['manager','storyteller','developer','reviewer']);
  assert.throws(()=>roster([],initialTypes));
  assert.throws(()=>roster(['manager','manager'],initialTypes));
  assert.throws(()=>roster(['opinion'],initialTypes));
  assert.throws(()=>roster(['deleted'],initialTypes));
});

test('renaming a type preserves saved step instructions and rejects ambiguous names', () => {
  const saved = asMember(author);
  const edited = roleDraft({...author,title:'Quest writer',brief:'New brief.'},[author]);
  assert.equal(edited.id,saved.role);
  assert.equal(saved.type.brief,'Own quest text.');
  assert.equal(saved.type.title,'World Writer');
  for (const title of ['STORYTELLER','Reviewer','', 'Bad/name','x'.repeat(33)]) assert.throws(()=>roleDraft({...author,title},initialTypes));
  assert.throws(()=>roleDraft({...author,access:'admin'},[]));
});

test('a custom writer or elevated step must run alone, including after an override', () => {
  const writer = {...step(0,story.id),type:story};
  const reader = {...step(0,author.id),type:author};
  const parallel = step(0,'plan','',true);
  assert.throws(()=>validate([writer,parallel]));
  assert.throws(()=>validate([reader,...Array(4).fill(parallel)]));
  for (const tool of ['write','bash','edit','lsp','ast_edit']) {
    const profile = {...customProfile(author),tools:[tool]};
    assert.throws(()=>validate([{...reader,profile},parallel]));
  }
  assert.deepEqual(stages([reader,parallel,writer]).map(g=>g.length),[2,1]);
  assert.throws(()=>validateProfile({...customProfile(author),tools:['team']},author.id,true));
  assert.throws(()=>validateProfile({...customProfile(author),mode:'pick',skills:[]},author.id,true));
});

test('manager sees only active peers and initial tasks require approval before starting any agent', async () => {
  const members=roster(['manager',story.id,author.id],[story,author]);
  const manager = await baseProfile(hosts[0],'manager',true,read);
  manager.first='Check the team status.';
  const args=await teamArgs(0,dir,id,members[0],manager,null,null,members);
  const prompt = args[args.indexOf('--append-system-prompt')+1];
  assert.deepEqual(JSON.parse(prompt.match(/^OCTOPUS_MEMBERS=(.*)$/m)[1]),{storyteller:'Storyteller',[author.id]:'World Writer'});
  assert.ok(args[args.indexOf('--tools')+1].split(',').includes('team'));
  const solo = await teamArgs(0,dir,id,members[0],manager,null,null,[members[0]]);
  assert.ok(!solo[solo.indexOf('--tools')+1].split(',').includes('team'));
  const result=await openTeam(0,paths,[],id,null,read,{manager},null,members,initial=>{
    assert.deepEqual(initial.map(m=>m.role),['manager']); return false;
  });
  assert.equal(result,null);
});

test('convert eight steps to a single-host team without broadcasting the goal or changing the flow', async () => {
  const types = [story,author];
  const roles = ['manager','reviewer',story.id,'test','designer',author.id,'plan','developer'];
  const steps = roles.map(role=>({...step(2,role,`Own ${role}`),type:types.find(t=>t.id===role)}));
  steps[0].profile = await baseProfile(hosts[2],'manager',false,read);
  steps[2].profile = {...customProfile(story),model:'lab/deep',effort:'high',mode:'none'};
  const original = structuredClone(steps);
  const {ids,profiles} = await projectTeam(2,steps,types,read);
  assert.deepEqual(steps,original);
  assert.deepEqual(ids,roles);
  assert.deepEqual(profiles[story.id],{...steps[2].profile,system:steps[2].profile.system+'\nProject responsibility: Own storyteller'});
  const members=roster(ids,types);
  const goal='Give the parallel work to the appropriate people.';
  const commands=await Promise.all(members.map(m=>teamArgs(2,dir,id,m,profiles[m.role],null,null,members,goal)));
  for (const [i,cmd] of commands.entries()) {
    assert.equal(cmd[cmd.indexOf('--on')+1],'build');
    assert.equal(cmd.at(-1).includes(goal),i===0);
    assert.equal(cmd[cmd.indexOf('--tools')+1].split(',').includes('team'),i===0);
  }
  const prompt=commands[0][commands[0].indexOf('--append-system-prompt')+1];
  assert.deepEqual(Object.keys(JSON.parse(prompt.match(/^OCTOPUS_MEMBERS=(.*)$/m)[1])),roles.slice(1));
  await assert.rejects(projectTeam(2,[steps[0],steps[1],steps[1]],types,read),/distinct/);
  await assert.rejects(projectTeam(2,steps.slice(1),types,read),/Manager/);
  await assert.rejects(projectTeam('all',steps,types,read),/one machine/);
});

test('strict OMP inputs use only assignment roles, even with a top-level role',async()=>{
  const sent=[];
  const members=new Map([['developer','Developer'],['designer','Designer'],['reviewer','Reviewer']]);
  const run=coordinator(id,members,async (command,...args)=>{
    if (command==='get') {
      const role=args[0].split('-')[0];
      return JSON.stringify({name:args[0],address:`t${[...members.keys()].indexOf(role)}`,status:{state:'idle'},state:'live',
        labels:{'octopus.team':id,'octopus.role':role}});
    }
    assert.equal(command,'send');
    sent.push([args.at(-2),args.at(-1)]);
    return '{"started":true}';
  });
  const role='developer';
  assert.equal((await run({action:'status',role,assignments:[]})).status,'idle');
  assert.deepEqual((await run({action:'status',role:null,assignments:null})).map(p=>p.role),[...members.keys()]);
  const dev={role,message:'Build the menu.'}, design={role:'designer',message:'Sketch the layout.'};
  const dispatch=assignments=>run({action:'dispatch',role,assignments});
  await assert.rejects(dispatch([]),/assignments/);
  await assert.rejects(dispatch([dev,dev]),/distinct/);
  await assert.rejects(dispatch([dev,{...design,role:'outside'}]),/distinct/);
  assert.deepEqual(sent,[]);
  assert.equal((await dispatch([dev]))[0].delivery,'sent');
  assert.deepEqual(sent,[['t0','Task from the team manager:\nBuild the menu.']]);
  await dispatch([design,dev]);
  await dispatch([design,{role:'reviewer',message:'Check the layout.'}]);
  assert.deepEqual(sent.slice(1).map(([address])=>address),['t1','t0','t1','t2']);
});

test('dispatch starts every eligible role without waiting on a stage; busy and foreign terminals receive nothing', async () => {
  const roles=['designer','reviewer','developer',story.id,author.id,'test','plan'];
  const peers=new Map(roles.map(role=>[role,role]));
  const sent=[];
  const unavailable=new Map();
  let hold;
  const first=new Promise(resolve=>{hold=resolve;});
  const run=coordinator(id,peers,async (cmd,...args)=>{
    if (cmd==='get') {
      const name=args[0],role=name.split('-')[0];
      const t={name,address:`t${roles.indexOf(role)}`,state:'live',labels:{'octopus.team':id,'octopus.role':role},status:{state:'idle'}};
      return JSON.stringify({...t,...unavailable.get(role)});
    }
    assert.equal(cmd,'send');
    assert.ok(!args.includes('--force'));
    sent.push([args.at(-2),args.at(-1)]);
    if (sent.length===1) await first;
    return JSON.stringify({ok:true});
  });
  const work=roles.toReversed().map(role=>({role,message:`Deliver ${role}`}));
  const dispatch=assignments=>run({action:'dispatch',assignments});
  await assert.rejects(dispatch([work[0],work[0]]));
  await assert.rejects(dispatch([work[0],{role:'stranger',message:'No'}]));
  await assert.rejects(dispatch([work[0],{role:'designer',message:' '}]));
  assert.equal(sent.length,0);
  const batch=dispatch(work);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sent,work.map(({role,message})=>[`t${roles.indexOf(role)}`,'Task from the team manager:\n'+message]));
  hold();
  assert.ok((await batch).every(r=>r.delivery==='sent'));
  sent.length=0;
  unavailable.set('test',{status:{state:'blocked'}});
  unavailable.set('developer',{status:{state:'working'}});
  unavailable.set('plan',{address:'elsewhere/t7'});
  unavailable.set('reviewer',{labels:{'octopus.team':'other','octopus.role':'reviewer'}});
  unavailable.set(author.id,{state:'finished'});
  unavailable.set('designer',{status:{state:'done'}});
  const result=await dispatch(work);
  assert.deepEqual(result.filter(r=>r.delivery==='sent').map(r=>r.role),[story.id,'designer']);
  assert.deepEqual(sent.map(([address])=>address),['t3','t0']);
  const status=await run({action:'status'});
  assert.equal(status.find(p=>p.role==='developer').status,'working');
  assert.ok(status.find(p=>p.role==='plan').error);
  assert.equal((await dispatch([{role:story.id,message:'Revise'}]))[0].delivery,'sent');
});

test('a follow-up goes only to the live manager, never to a blocked manager or a reused address',async()=>{
  const members=roster(['manager',story.id],initialTypes);
  const current=members.map((m,i)=>({address:`build/t${i}`,state:'live',cwd:dir,labels:{'octopus.team':id,
    'octopus.role':m.role,'octopus.dispatch':'on','octopus.roster':JSON.stringify(members.map(p=>[p.key,p.title]))}}));
  let manager={...current[0],status:{state:'idle'}};
  const sent=[];
  const exec=async (_bin,args)=>{
    if (args[0]==='get') return {code:0,stdout:JSON.stringify(manager)};
    sent.push(args);return {code:0};
  };
  const assign=()=>openTeam(2,paths,current,'unused',exec,read,{},null,members,null,'New objective');
  await assign();
  assert.deepEqual(sent,[['send','--json','--if','idle','build/t0','Team goal:\nNew objective']]);
  manager.status.state='blocked';
  await assert.rejects(assign(),/busy/);
  manager.status.state='idle';manager.labels={...manager.labels,'octopus.team':'changed'};
  await assert.rejects(assign(),/unavailable/);
  assert.equal(sent.length,1);
});

test('a running team with a different roster is never silently repurposed', async () => {
  const members=roster(['manager',story.id],initialTypes);
  const current = members.map((m,i)=>({address:`t${i}`,state:'live',cwd:dir,labels:{'octopus.team':id,'octopus.role':m.key,'octopus.roster':JSON.stringify(members.map(p=>[p.key,p.title]))}}));
  const resumed=await openTeam(0,paths,current,'other',null,read,{},null,members);
  assert.equal(resumed.space,'sp'+id);
  await assert.rejects(openTeam(0,paths,current,'other',null,read,{},null,roster(defaultTeam,initialTypes)),/New team/);
});

test('exact per-agent model and prompt reach only the selected target; no fallback on mismatch', async () => {
  const profile = {...customProfile(author),model:'lab/chosen',effort:'low',first:'Use short lines.',mode:'none'};
  const project = {model:'other/model',effort:'high'};
  const h = hosts[1], choice=selection(h,profile,project);
  assert.equal(selection(h,null,null).model,h.model);
  assert.equal(selection(h,null,project).model,project.model);
  assert.deepEqual(choice,{agent:'omp',model:'lab/chosen',effort:'low'});
  assert.throws(()=>requireModel(h,{list:[{id:'lab/other',name:'Other',efforts:[]}],open:false},choice),/lab\/chosen is unavailable/);
  assert.throws(()=>requireModel(h,{list:[{id:choice.model,name:'Chosen',efforts:['high']}],open:false},choice),/Chosen does not support low reasoning/);
  const command = await agentCommand(h,dir,author.id,profile,null,{project,type:author});
  const job = {id,step:{...step(1,author.id),type:author,profile}};
  const args = launchArgs(job,{id,paths,task:'Write a greeting.'},'Use the door sign.',command);
  for (const [flag,value] of [['--model',choice.model],['--thinking','low'],['--on','studio']]) assert.equal(args[args.indexOf(flag)+1],value);
  assert.match(args.at(-1),/Use short lines\.[\s\S]*Write a greeting\.[\s\S]*Use the door sign\./);
  assert.ok(args.includes('--no-skills'));
  assert.ok(!args[args.indexOf('--tools')+1].split(',').includes('write'));
  assert.throws(()=>launchArgs(job,{id,paths,task:'x'},'x'.repeat(22000),command));
});

test('a selection keeps its agent with its model; data saved before agents existed stays on OMP', () => {
  const h = {...hosts[0], agent:'claude', model:'opus', effort:'high'};
  assert.deepEqual(defaultModel(h),{agent:'claude',model:'opus',effort:'high'});
  assert.deepEqual(selection(h,null,null),{agent:'claude',model:'opus',effort:'high'});
  assert.deepEqual(selection(h,{agent:'',model:'',effort:'low'},null),{agent:'claude',model:'opus',effort:'low'});
  assert.deepEqual(selection(h,{agent:'omp',model:'lab/deep',effort:''},null),{agent:'omp',model:'lab/deep',effort:''});
  assert.deepEqual(selection(h,{agent:'',model:'haiku',effort:''},{agent:'claude',model:'sonnet',effort:''}),{agent:'claude',model:'haiku',effort:''});
  // Legacy projects and profiles have no agent field.
  assert.deepEqual(selection(h,null,{model:'lab/fast',effort:''}),{agent:'omp',model:'lab/fast',effort:''});
  assert.deepEqual(selection(h,{model:'lab/deep',effort:'high'},{agent:'claude',model:'sonnet',effort:''}),{agent:'omp',model:'lab/deep',effort:'high'});
  assert.equal(selection({...h,agents:{claude:h.agents.claude}},null,{model:'sonnet',effort:''}).agent,'claude');
});

test('models come from the agent on the target; only an open catalog accepts an unlisted ID', async () => {
  const h = hosts[1];
  const omp = await listModels(h,'omp',dir,exec);
  assert.equal(omp.open,false);
  assert.deepEqual(omp.list.map(m=>m.id),['local/chat','lab/fast','lab/deep','lab/chosen']);
  assert.equal(requireModel(h,omp,{agent:'omp',model:'lab/deep',effort:'high'}).name,'Lab Deep');
  assert.equal(requireModel(h,omp,{agent:'omp',model:'lab/fast',effort:'auto'}).id,'lab/fast');
  assert.throws(()=>requireModel(h,omp,{agent:'omp',model:'lab/other',effort:''}),/studio · lab\/other is unavailable\. Select another model\./);
  assert.throws(()=>requireModel(h,omp,{agent:'omp',model:'lab/fast',effort:'high'}),/studio · Lab Fast does not support high reasoning\./);
  const claude = await listModels(h,'claude',dir,exec);
  assert.equal(claude.open,true);
  assert.equal(requireModel(h,claude,{agent:'claude',model:'opus',effort:'max'}).id,'opus');
  assert.equal(requireModel(h,claude,{agent:'claude',model:'claude-fable-5-2',effort:'high'}).name,'claude-fable-5-2');
  assert.throws(()=>requireModel(h,claude,{agent:'claude',model:'lab/deep',effort:''}),/unavailable/);
  assert.throws(()=>requireModel(h,claude,{agent:'claude',model:'claude-fable-5-2',effort:'auto'}),/does not support auto reasoning/);
  await assert.rejects(listModels(h,'gemini',dir,exec),/Unknown agent: gemini/);
  await assert.rejects(callRuntime(h,dir,async()=>({code:1,stdout:'',stderr:''}),['models','omp']),/studio · The Octopus runtime failed\./);
});

test('agent.mjs and plain sessions run with the target machine’s paths', () => {
  const agent = dir+'/.herdr/octopus/agent.mjs';
  assert.deepEqual(runtimeCall(hosts[0],'models','omp'),['node',[agent,'models','omp']]);
  assert.deepEqual(runtimeCall(hosts[2],'skills'),['/usr/bin/env',['PATH=/usr/bin:/bin','node',agent,'skills']]);
  assert.deepEqual(plainCommand(hosts[0],{agent:'omp',model:'local/chat',effort:'high'}),['omp','--model','local/chat','--thinking','high']);
  assert.deepEqual(plainCommand(hosts[1],{agent:'claude',model:'opus',effort:''}),['/usr/bin/env','PATH=/usr/bin:/bin','claude','--model','opus']);
  assert.throws(()=>plainCommand(hosts[0],{agent:'claude',model:'',effort:''}),/Select a model before starting an agent\./);
  assert.throws(()=>plainCommand({...hosts[0],agents:{omp:hosts[0].agents.omp}},{agent:'claude',model:'opus',effort:''}),/Claude Code is not installed on Local\./);
});

test('MCP defaults reach every team member; per-profile opt-out and parallel read-only permissions win',async()=>{
  const h={...hosts[2],mcp:true};
  const members=roster([...defaultTeam,story.id],initialTypes);
  for (const m of members) {
    const profile=await baseProfile(h,m.role,true,read,m.type);
    const command=await agentCommand(h,dir,m.role,profile,null,{teamId:id,members,type:m.type});
    assert.ok(command.includes('--octopus-mcp=all'));
    assert.equal(command[command.indexOf('--tools')+1],profile.tools.join(','));
  }
  const profile=customProfile(story);
  const flags=async(host,p,parallel=false)=>(await agentCommand(host,dir,story.id,p,null,{type:story,parallel})).filter(s=>s.startsWith('--octopus-mcp'));
  assert.deepEqual(await flags(hosts[0],profile),[]);
  assert.deepEqual(await flags(h,{...profile,mcp:false}),[]);
  assert.deepEqual(await flags(hosts[0],{...profile,mcp:true}),['--octopus-mcp=all']);
  assert.deepEqual(await flags(h,profile,true),['--octopus-mcp=read']);
  assert.throws(()=>validateProfile({...profile,mcp:'yes'},story.id,false),/MCP/);
});

test('MCP discovered after startup is callable only under the selected policy and cannot grant other tools',async()=>{
  const search={name:'mcp__cortex_knowledge_search',mcpServerName:'cortex',mcpToolName:'knowledge_search',mcpReadOnlyHint:true};
  const list={name:'mcp__cortex_domain_list',mcpServerName:'cortex',mcpToolName:'domain_list'};
  const write={name:'mcp__studio_save',mcpServerName:'studio',mcpToolName:'save',mcpReadOnlyHint:false};
  for (const access of ['off','read','all']) {
    const events={},registry=[{name:'read'},{name:'team'},{name:'bash'},{name:'mcp__spoof'}];
    let active=registry.map(t=>t.name);
    bindRoleTools({getFlag:()=>access,getAllTools:()=>registry,getActiveTools:()=>active,
      setActiveTools:names=>{active=names;},on:(event,handler)=>{events[event]=handler;}},new Set(['read','team']));
    const allowed=toolName=>!events.tool_call({toolName})?.block;
    await events.session_start();
    assert.deepEqual(active,['read','team']);
    registry.push(search,list,write);
    active.push(write.name);
    await events.before_agent_start();
    assert.equal(allowed('team'),true);
    assert.equal(allowed('bash'),false);
    assert.equal(allowed('mcp__spoof'),false);
    for (const tool of [search,list,write]) {
      const expected=access==='all'||(access==='read'&&tool===search);
      assert.equal(allowed(tool.name),expected);
      assert.equal(active.includes(tool.name),expected);
    }
    registry.splice(registry.indexOf(search),1);
    assert.equal(allowed(search.name),false);
    await events.turn_start();
    assert.ok(!active.includes(search.name));
  }
});

test('a stale or empty report cannot be handed off to the next stage',async()=>{
  const reports=join(dir,'.herdr/octopus/reports');
  await mkdir(reports,{recursive:true});
  const file=join(reports,id+'.json');
  const job={id,step:{...step(0,story.id),type:story}};
  for (const data of [{job:'other',text:'wrong'},{job:id,text:' '}]) {
    await writeFile(file,JSON.stringify(data));
    await assert.rejects(collect([job],read),/invalid report/);
  }
  await writeFile(file,JSON.stringify({job:id,text:'A new story.'}));
  assert.equal(await collect([job],read),'Local / Storyteller\nA new story.');
});

test('overview joins parallel branches and follows status changes without reusing a stale terminal address',()=>{
  const steps=[step(0,'plan'),step(1,'designer','',true),step(1,'reviewer'),step(2,'test')];
  const jobs=steps.slice(0,2).map((step,i)=>({id:'a1234567'+i,step,address:i?'studio/t2':'t1'}));
  const run={id,name:'Review',steps,rounds:[jobs]};
  const terminals=[
    {state:'live',address:'t1',name:'oct-'+jobs[0].id,status:'working'},
    {state:'live',address:'studio/t2',labels:{'octopus.job':jobs[1].id},status:'blocked'},
    {state:'live',address:'build/t1',name:'oct-'+jobs[0].id,status:'idle'},
  ];
  const graph=()=>snapshot(hosts,[run],terminals,[],[]);
  const live=graph();
  assert.deepEqual(live.flows[0].columns.map(group=>group.map(n=>n.state)),[['working','blocked'],['queued'],['queued']]);
  assert.equal(live.flows[0].columns[0][1].address,'studio/t2');
  assert.deepEqual(live.independent.map(n=>n.address),['build/t1']);
  terminals[0].status='done'; terminals[1].name='unrelated'; delete terminals[1].labels;
  const updated=graph().flows[0].columns[0];
  assert.equal(updated[0].state,'done');
  assert.equal(updated[1].state,'closed');
  assert.equal(updated[1].address,undefined);
  run.rounds.push([{id:'failed123',step:steps[2],error:'Missing credentials'}]);
  assert.equal(graph().flows[0].columns[0][1].state,'handedOff');
  assert.equal(graph().flows[0].columns[1][0].state,'error');
  const draft=snapshot(hosts,[],[],[],[],{steps,rounds:[]}).preview;
  assert.deepEqual(draft.columns.map(group=>group.map(n=>n.state)),[['planned','planned'],['planned'],['planned']]);
});

test('overview isolates teams by host, keeps custom titles and excludes unrelated shells',()=>{
  const terms=[
    {state:'live',address:'t1',name:'manager-'+id,status:'working'},
    {state:'live',address:'t2',name:story.id+'-'+id,status:'idle'},
    {state:'live',address:'studio/t2',name:'reviewer-'+id,status:'idle'},
    {state:'live',address:'t3',name:'designer-'+id,status:'idle'},
    {state:'live',address:'t4',name:'shell'},
    {state:'live',address:'other/t1',status:'working'},
  ];
  const agents=terms.slice(0,4).map(({address,status},index)=>({
    address,status,space:index===3?'unrelated':(index===2?'studio/':'')+'sp'+id,tab_name:index===1?story.title:'1',tab_index:1,
  }));
  const g=snapshot(hosts,[],terms,agents,[]);
  assert.equal(g.teams[0].manager.address,'t1');
  assert.deepEqual(g.teams[0].members.map(n=>n.name),['Storyteller']);
  assert.equal(g.teams[1].manager,undefined);
  assert.equal(g.teams[1].members[0].address,'studio/t2');
  assert.deepEqual(g.independent.map(n=>n.address),['t3']);
  assert.equal(g.counts.working,1);
});

test('incomplete or conflicting sync groups cannot replace project paths',()=>{
  const group={links:2,issues:[],conflicts:0,paths};
  assert.ok(ready(group));
  for (const issue of [{links:1},{paths:[dir,dir,null]},{issues:['offline']},{conflicts:1}]) assert.ok(!ready({...group,...issue}));
});
