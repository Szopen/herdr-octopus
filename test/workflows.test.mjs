import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { coordinator } from '../runtime/dispatch.mjs';
import { bindRoleTools } from '../runtime/access.mjs';
import { main as runtimeMain } from '../runtime/agent.mjs';
import { save } from '../runtime/report.mjs';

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
// fail: reject as Herdr's exec does on a timeout, a missing folder or an unreachable machine.
// config: the target's own hosts.json entry, which can differ from the controller's hosts.js.
const target = ({fail, config = h => h} = {}) => async (bin, argv, options = {}) => {
  const call = [bin, ...argv], at = call.findIndex(a => a.endsWith('/agent.mjs'));
  if (at < 0) throw new Error(`Unexpected command in tests: ${call.join(' ')}`);
  if (fail) throw new Error(fail);
  const h = inventory.find(h => h.on === (options.on ?? null));
  try {
    const result = await runtimeMain(call.slice(at + 1), {base:runtime, config:{hosts:[config({...h,on:null})]}, run});
    return {code:0, stdout:JSON.stringify(result), stderr:''};
  } catch (e) { return {code:1, stdout:'', stderr:e.message}; }
};
const exec = target();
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
const { hosts, recipes, step, route, validate, preflight, launchArgs, folder, collect } = await import(new URL('flow.js',mod));
const { stages } = await import(new URL('stages.js',mod));
await cp(new URL('../mods/octopus-overview/graph.js',import.meta.url),new URL('graph.js',mod));
const { snapshot } = await import(new URL('graph.js',mod));
const { teamArgs, openTeam, projectTeam } = await import(new URL('team.js',mod));
const { defaultTeam, initialTypes, asMember, roleDraft, roster, customProfile, teamGuide } = await import(new URL('roster.js',mod));
const { agentCommand, availableTools, baseProfile, buildSpec, catalog, validateProfile } = await import(new URL('profiles.js',mod));
const { roles } = await import(new URL('roles.js',mod));
const { agents } = await import(new URL('agents.js',mod));
const { callRuntime, defaultModel, listModels, plainCommand, requireModel, runtimeCall, selection } = await import(new URL('models.js',mod));
const { ready } = await import(new URL('sync.js',mod));
const story = initialTypes.find(t=>t.id==='storyteller');
const author = roleDraft({id:'r1234567890',title:'  World   Writer ',brief:'Own quest text.',access:'read'},initialTypes);
const paths = hosts.map(()=>dir);
const read = path => readFile(path,'utf8');
const id = '123456789abcdef12345';
// What main.js's uid() gives each openTeam call: the per-launch part of a team member's session.
const launch = '19b2c3d4e5f6a7b8c9';

test('one machine can run a four-step recipe without any remote config', async () => {
  const local = await import(new URL('flow.js',await fixture(1)));
  for (const r of local.recipes) {
    local.validate(r.steps);
    assert.deepEqual([...new Set(r.steps.map(s=>s.host))],[0]);
  }
  assert.deepEqual(stages(local.recipes[0].steps).map(g=>g.length),[3,1]);
});

test('file inputs cannot silently bind across hosts, types or stage boundaries',()=>{
  const producer={...step(0,'designer'),cli:{agent:'agy',model:''},io:{input:'previous',output:'image',filename:'',value:'',three:false}};
  const consumer={...step(1,'developer'),cli:{agent:'codex',model:'vision'},io:{input:'image',output:'text',filename:'',value:'',three:false}};
  assert.throws(()=>validate([producer,consumer]),/preceding stage on this machine/);
  consumer.host=0;
  assert.throws(()=>validate([producer,step(0,'plan'),consumer]),/preceding stage/);
  assert.throws(()=>validate([producer,{...consumer,io:{...consumer.io,input:'code'}}]),/code from the preceding stage/);
  assert.throws(()=>validate([consumer]),/preceding stage/);
  assert.throws(()=>validate([producer,{...consumer,parallel:true}]),/own stage/);
  for (const value of ['../outside.jpg','/other/image.jpg','x\\\\..\\\\other.jpg','C:\\\\other.jpg']) {
    assert.throws(()=>validate([{...consumer,io:{...consumer.io,value}}]),/project-relative/);
  }
  consumer.io.value='references/telescope.jpg';
  validate([consumer]);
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

test('role defaults come from roles.js and a new profile inherits its agent', async () => {
  for (const role of ['manager','designer','developer','reviewer','plan','test','opinion']) {
    assert.deepEqual(await baseProfile(hosts[1],role,false,read),{system:roles[role].system,first:'',agent:'',model:'',effort:'',
      approval:'write',tools:roles[role].tools,mode:role==='opinion'?'none':'auto',skills:[]});
  }
  assert.deepEqual((await baseProfile(hosts[1],'manager',true,read)).tools,[...roles.manager.tools,'team']);
  // The defaults are frozen and shared; the editor changes its own copy.
  (await baseProfile(hosts[1],'plan',false,read)).tools.push('bash');
  assert.deepEqual(roles.plan.tools,['read','grep','glob','octopus_git']);
  await assert.rejects(baseProfile(hosts[1],'lead',false,read),/Role not found/);
});

test('a profile is checked against the agent that runs it', async () => {
  const p = customProfile(author), skill = ['./.claude/skills/demo'];
  assert.deepEqual(availableTools(author.id,false,'claude'),['read','grep','glob','octopus_git','todo','ask','web_search','lsp','edit','write','bash']);
  assert.ok(availableTools('manager',true,'claude').includes('team'));
  assert.deepEqual(availableTools('opinion',false,'claude'),['todo','ask']);
  validateProfile({...p,tools:['read','ast_edit']},author.id,false);
  assert.throws(()=>validateProfile({...p,tools:['read','ast_edit']},author.id,false,'claude'),/Claude Code has no ast_edit tool\./);
  assert.throws(()=>validateProfile({...p,agent:'claude',model:'sonnet',tools:['ast_edit']},author.id,false),/Claude Code has no ast_edit tool\./);
  validateProfile({...p,mode:'pick',skills:skill},author.id,false);
  assert.throws(()=>validateProfile({...p,mode:'pick',skills:skill},author.id,false,'claude'),/Claude Code cannot load only selected skills\./);
  validateProfile({...p,mode:'auto',skills:skill},author.id,false,'claude');
  assert.throws(()=>validateProfile({...p,mode:'auto',skills:skill,tools:['grep']},author.id,false,'claude'),/allow the read tool/);
  assert.throws(()=>validateProfile({...p,model:'opus'},author.id,false),/Choose a provider and model from the list\./);
  validateProfile({...p,model:'opus'},author.id,false,'claude');
  assert.throws(()=>validateProfile({...p,agent:'claude',model:'-lab'},author.id,false),/exact ID/);
  const { mcp } = agents.claude;
  try {
    agents.claude.mcp = ['off'];
    assert.throws(()=>validateProfile({...p,mcp:true},author.id,false,'claude'),/Claude Code cannot use MCP servers\./);
    validateProfile({...p,mcp:false},author.id,false,'claude');
  } finally { agents.claude.mcp = mcp; }
  const calls = [];
  assert.deepEqual(await catalog(hosts[2],dir,async (...call)=>{ calls.push(call); return {code:0,stdout:'[]',stderr:''}; }),[]);
  assert.deepEqual(calls,[['/usr/bin/env',['PATH=/usr/bin:/bin','node',dir+'/.herdr/octopus/agent.mjs','skills'],{on:'build',cwd:dir,timeout:20000}]]);
});

test('a profile is validated against the agent its launch resolves, not the one it names', async () => {
  // Without a model, a profile inherits the project's agent together with its model.
  const claude = {agent:'claude',model:'sonnet',effort:''}, omp = {agent:'omp',model:'local/chat',effort:''};
  const p = {...customProfile(author),agent:'omp',model:'',tools:['read','ast_edit']};
  assert.equal(selection(hosts[0],p,claude).agent,'claude');
  assert.throws(()=>validateProfile(p,author.id,false,'claude'),/Claude Code has no ast_edit tool\./);
  assert.throws(()=>validate([{...step(0,author.id),type:author,profile:p}],false,[claude]),/Claude Code has no ast_edit tool\./);
  assert.throws(()=>buildSpec(hosts[0],dir,author.id,p,{type:author,project:claude,session:id}),/Claude Code has no ast_edit tool\./);
  // The other way round: a Claude Code profile without a model runs on OMP, which can load only selected skills.
  const q = {...customProfile(author),agent:'claude',model:'',mode:'pick',skills:['./.claude/skills/demo']};
  validateProfile(q,author.id,false,'omp');
  validate([{...step(0,author.id),type:author,profile:q}],false,[omp]);
  assert.equal(buildSpec(hosts[0],dir,author.id,q,{type:author,project:omp,session:id}).agent,'omp');
});

test('approval on every tool with MCP on is refused when saved or checked if the agent cannot ask before MCP tools', async () => {
  const ask = {...customProfile(author),approval:'always-ask'}, on = {...hosts[0],mcp:true};
  const refusal = 'Claude Code cannot ask for approval on tools from your own MCP servers. Switch MCP access off or choose approval for writes.';
  assert.throws(()=>validateProfile({...ask,mcp:true},author.id,false,'claude'),{message:refusal});
  assert.throws(()=>validateProfile(ask,author.id,false,'claude',on),{message:refusal});
  validateProfile(ask,author.id,false,'claude',hosts[0]);
  validateProfile({...ask,mcp:false},author.id,false,'claude',on);
  validateProfile({...ask,mcp:true},author.id,false,'omp',on);
  const claude = {...ask,agent:'claude',model:'sonnet'}, flow = profile => [{...step(0,author.id),type:author,profile}];
  assert.throws(()=>validate(flow({...claude,mcp:true})),{message:'Local · World Writer: '+refusal});
  try {
    hosts[0].mcp = true;
    assert.throws(()=>validate(flow(claude)),{message:'Local · World Writer: '+refusal});
    // The agent's fact decides, not its ID.
    agents.claude.askCoversMcp = true;
    validate(flow(claude));
  } finally { delete hosts[0].mcp; agents.claude.askCoversMcp = false; }
  // The same sentence as the runtime's refusal at launch.
  const spec = {...buildSpec(hosts[0],dir,author.id,{...claude,approval:'write',mcp:true},{type:author,job:id,session:id}),approval:'always-ask'};
  await assert.rejects(runtimeMain(['prepare',JSON.stringify(spec)],{base:runtime,config:{hosts:[hosts[0]]},run}),{message:refusal});
});

test('manager sees only active peers and initial tasks require approval before starting any agent', async () => {
  const members=roster(['manager',story.id,author.id],[story,author]);
  const manager = await baseProfile(hosts[0],'manager',true,read);
  manager.first='Check the team status.';
  const args=await teamArgs(0,dir,id,members[0],manager,exec,null,members,launch);
  const prompt = args[args.indexOf('--append-system-prompt')+1];
  assert.deepEqual(JSON.parse(prompt.match(/^OCTOPUS_MEMBERS=(.*)$/m)[1]),{storyteller:'Storyteller',[author.id]:'World Writer'});
  assert.ok(args[args.indexOf('--tools')+1].split(',').includes('team'));
  const solo = await teamArgs(0,dir,id,members[0],manager,exec,null,[members[0]],launch);
  assert.ok(!solo[solo.indexOf('--tools')+1].split(',').includes('team'));
  const result=await openTeam(0,paths,[],id,exec,read,{manager},null,members,initial=>{
    assert.deepEqual(initial.map(m=>m.role),['manager']); return false;
  });
  assert.equal(result,null);
});

test('an OMP manager keeps today’s roster header and prompt, so team.ts can read it', async () => {
  const members=roster(['manager',story.id,author.id],[story,author]);
  const manager=await baseProfile(hosts[0],'manager',true,read);
  const {argv}=await agentCommand(hosts[0],dir,'manager',manager,exec,{teamId:id,members,session:'s'+id+'0'});
  const prompt=argv[argv.indexOf('--append-system-prompt')+1];
  assert.equal(prompt,`OCTOPUS_TEAM=${id}\nOCTOPUS_MEMBERS={"storyteller":"Storyteller","${author.id}":"World Writer"}\n`+teamGuide(members)+
    'Role instructions:\n'+manager.system+'\nWork only with this project team on this machine. Wait if no task is assigned. Preserve others’ changes, respect approvals, and do not share secrets. Reply in the user’s language.');
  assert.match(prompt,/^OCTOPUS_TEAM=[a-f0-9]{20}\nOCTOPUS_MEMBERS=\{[^\n]*\}\nThis is a live team, NOT a staged flow\./);
  assert.deepEqual([argv[0],argv.includes('--no-extensions')],['omp',true]);
  assert.deepEqual(argv.flatMap((a,i)=>argv[i-1]==='-e' ? [a] : []),[runtime+'/bridge.ts',runtime+'/team.ts']);
});

test('the launch spec is agent-neutral and never looser than the profile', async () => {
  const members=roster(['manager',story.id],[story]);
  const manager=await baseProfile(hosts[0],'manager',true,read);
  assert.deepEqual(buildSpec(hosts[0],dir,'manager',manager,{teamId:id,members,session:'s'+id+'0'}),{
    session:'s'+id+'0',agent:'omp',model:'local/chat',effort:'',cwd:dir,role:'manager',
    system:teamGuide(members)+'Role instructions:\n'+manager.system+'\nWork only with this project team on this machine. Wait if no task is assigned. Preserve others’ changes, respect approvals, and do not share secrets. Reply in the user’s language.',
    tools:[...roles.manager.tools,'team'],approval:'write',mcp:'off',skills:{mode:'auto',ids:[]},context:true,job:null,
    team:{id,members:{storyteller:'Storyteller'}}});
  const solo=buildSpec(hosts[0],dir,'manager',manager,{teamId:id,members:[members[0]],session:'s'+id+'0'});
  assert.deepEqual([solo.team,solo.tools.includes('team'),solo.system.startsWith('Role instructions:')],[null,false,true]);
  const opinion=buildSpec(hosts[0],folder(step(0,'opinion'),paths),'opinion',await baseProfile(hosts[0],'opinion',false,read),{job:id,session:id});
  assert.deepEqual([opinion.context,opinion.skills,opinion.job,opinion.tools],[false,{mode:'none',ids:[]},id,['todo']]);
  const h={...hosts[2],mcp:true}, p={...customProfile(author),mode:'none',skills:['./.claude/skills/demo']};
  const spec=(agent,model,parallel)=>buildSpec(h,dir,author.id,{...p,agent,model},{type:author,parallel,job:id,session:id});
  assert.match(spec('omp','lab/deep',false).system,/^Custom role: World Writer\nResponsibilities: Own quest text\.\nRole instructions:\n/);
  assert.deepEqual([spec('omp','lab/deep',false).mcp,spec('omp','lab/deep',true).mcp],['all','read']);
  // Claude Code cannot filter MCP tools to read-only ones, so a parallel step gets none.
  assert.deepEqual([spec('claude','sonnet',false).mcp,spec('claude','sonnet',true).mcp],['all','off']);
  assert.deepEqual(spec('claude','sonnet',true).skills,{mode:'none',ids:[]});
  assert.equal(buildSpec(hosts[2],dir,author.id,{...p,mcp:true},{type:author,session:id}).mcp,'all');
  assert.throws(()=>buildSpec({...hosts[0],model:''},dir,author.id,p,{type:author,session:id}),/Select a model before starting an agent\./);
  assert.throws(()=>buildSpec(hosts[0],dir,author.id,{...p,tools:['ast_edit']},{type:author,session:id,project:{agent:'claude',model:'sonnet',effort:''}}),/Claude Code has no ast_edit tool\./);
});

test('agentCommand prepares the session on the target, including selected skills with discovery on', async () => {
  const project=join(dir,'skills project'), skill=join(project,'.claude/skills/demo');
  await mkdir(skill,{recursive:true});
  await writeFile(join(skill,'SKILL.md'),'---\nname: demo\ndescription: Demo skill.\n---\nSay hello.');
  const h={...hosts[0],mcp:true}, p={...customProfile(author),agent:'claude',model:'sonnet',effort:'high',mode:'auto',skills:['./.claude/skills/demo']};
  const command=await agentCommand(h,project,author.id,p,exec,{type:author,parallel:true,job:id,session:id});
  const session=join(runtime,'sessions',id);
  assert.deepEqual([command.argv[0],command.promptArgs,command.agent,command.session],['claude',['--'],'claude',id]);
  assert.ok(command.argv.includes('--strict-mcp-config'));
  assert.equal(command.argv[command.argv.indexOf('--add-dir')+1],session+'/skills');
  assert.equal(await realpath(join(session,'skills/.claude/skills/demo')),await realpath(skill));
  assert.match(await read(join(session,'role.md')),/^Custom role: World Writer\nResponsibilities: Own quest text\.\nRole instructions:\n/);
  const omp=await agentCommand(h,project,author.id,{...p,agent:'omp',model:'lab/deep'},exec,{type:author,parallel:true,job:id,session:id});
  assert.deepEqual([omp.argv[0],omp.promptArgs,omp.agent],['omp',[],'omp']);
  assert.ok(omp.argv.includes('--octopus-mcp=read') && omp.argv.includes('--skill') && !omp.argv.includes('--no-skills'));
  await assert.rejects(agentCommand(h,project,author.id,{...p,skills:['./.claude/skills/gone']},exec,{type:author,session:id}),/Skill not found: \.\/\.claude\/skills\/gone\./);
});

test('a profile saved before agents existed sends its skills only when it selected them', async () => {
  // The released editor kept the list when "Automatic" was chosen after picking skills, and its launch ignored it.
  const legacy = {system:roles.plan.system,first:'',model:'',effort:'',approval:'write',tools:[...roles.plan.tools],mode:'auto',skills:['./.claude/skills/gone']};
  validateProfile({...legacy,tools:['grep','glob']},'plan',false);
  assert.deepEqual(buildSpec(hosts[2],dir,'plan',legacy,{job:id,session:id}).skills,{mode:'auto',ids:[]});
  const project=join(dir,'legacy skills'), skill=join(project,'.claude/skills/demo');
  await mkdir(skill,{recursive:true});
  await writeFile(join(skill,'SKILL.md'),'---\nname: demo\ndescription: Demo skill.\n---\nSay hello.');
  for (const skills of [legacy.skills,['./.claude/skills/demo']]) {
    const {argv}=await agentCommand(hosts[0],project,'plan',{...legacy,skills},exec,{job:id,session:id});
    assert.deepEqual([argv[0],argv.includes('--skill'),argv.includes('--no-skills')],['omp',false,false]);
  }
  // "Selected only" always sent its list, and a profile saved with an agent field means what it shows.
  assert.throws(()=>validateProfile({...legacy,mode:'pick',tools:['grep']},'plan',false),/allow the read tool/);
  await assert.rejects(agentCommand(hosts[2],dir,'plan',{...legacy,mode:'pick'},exec,{job:id,session:id}),/Skill not found: \.\/\.claude\/skills\/gone\./);
  assert.throws(()=>validateProfile({...legacy,agent:'',tools:['grep']},'plan',false),/allow the read tool/);
  assert.deepEqual(buildSpec(hosts[2],dir,'plan',{...legacy,agent:''},{job:id,session:id}).skills,{mode:'auto',ids:legacy.skills});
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
  const commands=await Promise.all(members.map(m=>teamArgs(2,dir,id,m,profiles[m.role],exec,null,members,launch,goal)));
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
  const resumed=await openTeam(0,paths,current,'other',exec,read,{},null,members);
  assert.equal(resumed.space,'sp'+id);
  await assert.rejects(openTeam(0,paths,current,'other',exec,read,{},null,roster(defaultTeam,initialTypes)),/New team/);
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
  const command = await agentCommand(h,dir,author.id,profile,exec,{project,type:author,job:id,session:id});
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
  // Bedrock and Vertex IDs hold ':', '@' and '/'; a leading '-' or a space is never an ID.
  assert.equal(requireModel(h,claude,{agent:'claude',model:'us.anthropic.claude-opus-v1:0',effort:''}).id,'us.anthropic.claude-opus-v1:0');
  assert.throws(()=>requireModel(h,claude,{agent:'claude',model:'lab deep',effort:''}),/unavailable/);
  assert.throws(()=>requireModel(h,claude,{agent:'claude',model:'claude-fable-5-2',effort:'auto'}),/does not support auto reasoning/);
  await assert.rejects(listModels(h,'gemini',dir,exec),/Unknown agent: gemini/);
  await assert.rejects(callRuntime(h,dir,async()=>({code:1,stdout:'',stderr:''}),['models','omp']),/studio · The Octopus runtime failed\./);
});

test('a machine that cannot run the runtime is named once, with what to do', async () => {
  const again = 'Run the Octopus installer again.', down = target({fail:'Timed out after 20000 ms.'});
  await assert.rejects(callRuntime(hosts[2],dir,down,['models','omp']),{message:`build · Could not run the Octopus runtime: Timed out after 20000 ms. ${again}`});
  for (const [stdout,reason] of [['','no output'],['Welcome to build\n{"list":[],"open":false}','unexpected output']]) {
    await assert.rejects(callRuntime(hosts[2],dir,async()=>({code:0,stdout,stderr:''}),['models','omp']),{message:`build · Could not run the Octopus runtime: ${reason}. ${again}`});
  }
  await assert.rejects(callRuntime(hosts[2],dir,async()=>({code:1,stdout:'',stderr:'Skill not found: x.\n'}),['skills']),{message:'build · Skill not found: x.'});
  // preflight puts the folder after the machine, and agentCommand the role.
  await assert.rejects(preflight([step(2,'plan')],paths,down),{message:`build · ${dir}: Could not run the Octopus runtime: Timed out after 20000 ms. ${again}`});
  await assert.rejects(agentCommand(hosts[2],dir,author.id,customProfile(author),down,{type:author,job:id,session:id}),
    {message:`build · World Writer: Could not run the Octopus runtime: Timed out after 20000 ms. ${again}`});
  await assert.rejects(agentCommand(hosts[2],dir,author.id,{...customProfile(author),mode:'pick',skills:['./.claude/skills/gone']},exec,{type:author,job:id,session:id}),
    {message:'build · World Writer: Skill not found: ./.claude/skills/gone. Choose it again in the agent’s profile.'});
  await assert.rejects(agentCommand({...hosts[0],model:''},dir,'reviewer',await baseProfile(hosts[0],'reviewer',false,read),exec,{job:id,session:id}),
    {message:'Local · Reviewer: Select a model before starting an agent.'});
});

test('a target whose own hosts.json lacks an agent names the machine and the role that failed', async () => {
  const drift = target({config:h=>({...h,agents:{omp:h.agents.omp}})}), p = {...customProfile(author),agent:'claude',model:'sonnet'};
  const missing = 'Claude Code is not installed on this machine. Install it and run the Octopus installer again.';
  await assert.rejects(agentCommand(hosts[2],dir,author.id,p,drift,{type:author,job:id,session:id}),{message:`build · World Writer: ${missing}`});
  await assert.rejects(preflight([{...step(2,author.id),type:author,profile:p}],paths,drift),{message:`build · ${dir}: ${missing}`});
  assert.equal((await agentCommand(hosts[2],dir,author.id,{...p,agent:'omp',model:'lab/deep'},drift,{type:author,job:id,session:id})).agent,'omp');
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

// The values of the --label options in an hc run argument list.
const labels = args => Object.fromEntries(args.flatMap((a,i)=>args[i-1]==='--label' ? [[a.slice(0,a.indexOf('=')),a.slice(a.indexOf('=')+1)]] : []));

test('a Claude Code flow step runs claude with the prompt after -- and is labelled with its agent and session', async () => {
  const profile = {...customProfile(author),agent:'claude',model:'sonnet',effort:'high',first:'Use short lines.'};
  const job = {id,step:{...step(0,author.id),type:author,profile}};
  const command = await agentCommand(hosts[0],dir,author.id,profile,exec,{type:author,job:id,session:id});
  const args = launchArgs(job,{id,paths,task:'Write a greeting.'},'',command);
  const argv = args.slice(args.indexOf('--')+1);
  assert.deepEqual([argv[0],argv.at(-2)],['claude','--']);
  assert.match(argv.at(-1),/^OCTOPUS:123456789abcdef12345\n\nInitial message: Use short lines\.\n\nTask: Write a greeting\./);
  assert.deepEqual(labels(args),{'herdr.space':'sp'+id,'herdr.tab':'t'+id,'octopus.job':id,'octopus.agent':'claude','octopus.session':id,where:'World Writer / Local'});
});

test('a mixed team runs an OMP manager and a Claude Code developer side by side', async () => {
  const members = roster(['manager','developer'],[]);
  const manager = await baseProfile(hosts[0],'manager',true,read);
  const developer = {...await baseProfile(hosts[0],'developer',true,read),agent:'claude',model:'sonnet'};
  const goal = 'Add a settings page.';
  const [lead,dev] = await Promise.all([teamArgs(0,dir,id,members[0],manager,exec,null,members,launch,goal),teamArgs(0,dir,id,members[1],developer,exec,null,members,launch,goal)]);
  assert.deepEqual([labels(lead)['octopus.agent'],labels(lead)['octopus.session'],labels(lead)['octopus.dispatch']],['omp','s'+id+'0'+launch,'on']);
  assert.deepEqual([labels(dev)['octopus.agent'],labels(dev)['octopus.session'],labels(dev)['octopus.role']],['claude','s'+id+'1'+launch,'developer']);
  assert.match(lead[lead.indexOf('--append-system-prompt')+1],/^OCTOPUS_TEAM=123456789abcdef12345\nOCTOPUS_MEMBERS=\{"developer":"Developer"\}\nThis is a live team/);
  assert.equal(lead.at(-1),'Team goal:\n'+goal);
  // No first message: nothing follows the command, not even the -- separator.
  assert.equal(dev[dev.indexOf('--')+1],'claude');
  assert.equal(dev.slice(dev.indexOf('--')+1).indexOf('--'),-1);
  const session = join(runtime,'sessions','s'+id+'1'+launch);
  assert.match(await read(join(session,'role.md')),/^Role instructions:\nImplement only the requested change/);
  assert.ok(JSON.parse(await read(join(session,'mcp.json'))).mcpServers.octopus);
});

// Stands in for hc: records each run and reports a live terminal. agent.mjs calls go to the target.
const recordHc = (through = exec) => {
  const runs = [], prepares = [];
  const fake = async (bin, argv, options = {}) => {
    if (bin === 'hc' && argv[0] === 'run') { runs.push(argv); return {code:0,stdout:JSON.stringify({state:'live',address:'t'+runs.length}),stderr:''}; }
    if (argv.includes('prepare')) prepares.push(JSON.parse(argv.at(-1)).role);
    return through(bin, argv, options);
  };
  return {runs, prepares, fake};
};

test('a relaunched team member gets its own session and leaves the old one in place', async () => {
  const members = roster(['manager','developer'],[]), layout = JSON.stringify(members.map(m=>[m.key,m.title]));
  const developer = {...await baseProfile(hosts[0],'developer',true,read),agent:'claude',model:'sonnet'};
  const old = labels(await teamArgs(0,dir,id,members[1],developer,exec,null,members,'19b0000000000000a1'))['octopus.session'];
  // The manager is open; a stale snapshot shows no developer, so openTeam starts one again.
  const live = [{address:'t0',state:'live',cwd:dir,labels:{'octopus.team':id,'octopus.role':'manager','octopus.roster':layout,'octopus.dispatch':'on'}}];
  const {runs,fake} = recordHc();
  await openTeam(0,paths,live,'19b0000000000000b2',fake,read,{developer:{...developer,agent:'omp',model:'local/chat'}},null,members,()=>true);
  const next = labels(runs[0])['octopus.session'];
  assert.deepEqual([old,next],['s'+id+'1'+'19b0000000000000a1','s'+id+'1'+'19b0000000000000b2']);
  for (const session of [old,next]) assert.match(session,/^[a-z0-9]{8,40}$/);
  // The first developer's files are still there for its terminal, if it is in fact alive.
  assert.ok(JSON.parse(await read(join(runtime,'sessions',old,'mcp.json'))).mcpServers.octopus);
  assert.match(await read(join(runtime,'sessions',old,'role.md')),/^Role instructions:/);
});

test('openTeam starts a mixed team with hc run, the manager with a goal last', async () => {
  const members = roster(['manager','developer','reviewer'],[]), project = {agent:'claude',model:'sonnet',effort:''};
  // The reviewer has no stored profile: it runs its role's default on the project's Claude Code model.
  const profiles = {
    manager:{...await baseProfile(hosts[0],'manager',true,read),agent:'omp',model:'local/chat'},
    developer:{...await baseProfile(hosts[0],'developer',true,read),agent:'claude',model:'sonnet',first:'Start with the failing test.'},
  };
  const team = launch.padStart(20,'0'), goal = 'Add a settings page.', asked = [], {runs,fake} = recordHc();
  const result = await openTeam(0,paths,[],launch,fake,read,profiles,project,members,initial=>{ asked.push(initial.map(m=>m.role)); return true; },goal);
  assert.deepEqual(asked,[['developer']]);
  const layout = JSON.stringify(members.map(m=>[m.key,m.title]));
  const expected = (i,agent) => ({'herdr.space':'sp'+team,'herdr.tab':'t'+team+i,'octopus.team':team,'octopus.role':members[i].key,'octopus.roster':layout,
    'octopus.project':dir.replaceAll('\\','/'),'octopus.agent':agent,'octopus.session':'s'+team+i+launch,where:members[i].title,...(i ? {} : {'octopus.dispatch':'on'})});
  // The manager must not dispatch its goal before its peers exist.
  assert.deepEqual(runs.map(labels),[expected(1,'claude'),expected(2,'claude'),expected(0,'omp')]);
  for (const r of runs) assert.deepEqual([r[0],r[r.indexOf('--cwd')+1],r.includes('--on')],['run',dir,false]);
  const [developer,reviewer,manager] = runs.map(r=>r.slice(r.indexOf('--')+1));
  assert.deepEqual([developer[0],developer.at(-2),developer.at(-1)],['claude','--','Initial task:\nStart with the failing test.']);
  // No first message: nothing follows the command, not even the -- separator.
  assert.deepEqual([reviewer[0],reviewer.indexOf('--')],['claude',-1]);
  assert.deepEqual([manager[0],manager.at(-1)],['omp','Team goal:\n'+goal]);
  assert.deepEqual(result,{space:'sp'+team,name:dir.split('/').pop(),tabs:members.map((m,i)=>({id:'t'+team+i,name:m.title}))});
});

test('a remote image role refuses a missing program or a stale roster before launching anyone', async ()=>{
  const members=roster(['manager','designer'],[]);
  const {imageAgent}=await import(new URL('external.js',mod));
  const profiles={designer:{external:{...imageAgent,revision:'v2'}}};
  const runs=[];
  const fake=async (bin,args,opts)=>{
    if (args[0]==='-e') {
      assert.equal(opts.on,'build');
      assert.equal(opts.cwd,dir.replaceAll('\\','/'));
      return {code:0,stdout:''};
    }
    if (bin==='hc') runs.push(args);
    return exec(bin,args,opts);
  };
  const open=live=>openTeam(2,paths,live,launch,fake,read,profiles,null,members,()=>true);
  await assert.rejects(open([]),/build: cannot run agy/);
  const old=JSON.stringify([['manager','Agent Manager'],['designer','Designer','v1']]);
  await assert.rejects(open([{address:'build/t1',state:'live',cwd:dir,labels:{'octopus.team':id,'octopus.roster':old}}]),/New team/);
  assert.deepEqual(runs,[]);
});

test('openTeam prepares and starts nothing when preflight fails', async () => {
  const members = roster(['manager','developer'],[]), {runs,prepares,fake} = recordHc();
  // A well-formed OMP model ID that the target's catalog lacks: only preflight can tell.
  const profiles = {developer:{...await baseProfile(hosts[0],'developer',true,read),model:'lab/gone'}};
  await assert.rejects(openTeam(0,paths,[],launch,fake,read,profiles,null,members,()=>true,'Ship it.'),/Local · .+: lab\/gone is unavailable\. Select another model\./);
  assert.deepEqual([runs,prepares],[[],[]]);
});

test('preflight checks each step’s agent, version and model on its machine', async () => {
  const reviewer = await baseProfile(hosts[1],'reviewer',false,read), planner = await baseProfile(hosts[1],'plan',false,read);
  const claude = {...step(1,'reviewer'),profile:{...reviewer,agent:'claude',model:'claude-fable-5-2',effort:'high'}};
  const omp = {...step(1,'plan','',true),profile:{...planner,model:'lab/deep',effort:'low'}};
  assert.deepEqual(await preflight([claude,omp,step(2,'test')],paths,exec),['studio · claude-fable-5-2, Lab Deep','build · Lab Deep']);
  await assert.rejects(preflight([{...omp,profile:{...omp.profile,effort:'max'}}],paths,exec),{message:`studio · ${dir}: Lab Deep does not support max reasoning. Choose another level.`});
  const installed = hosts[1].agents;
  try {
    hosts[1].agents = {omp:installed.omp};
    // The machine is named once, before the folder.
    await assert.rejects(preflight([claude],paths,exec),{message:`studio · ${dir}: Claude Code is not installed. Install it and run the Octopus installer again.`});
    hosts[1].agents = {...installed,claude:{bin:'claude',version:'2.0.9'}};
    await assert.rejects(preflight([claude],paths,exec),{message:`studio · ${dir}: Claude Code 2.0.9 is older than 2.1.112. Update it and run the Octopus installer again.`});
    hosts[1].agents = {...installed,omp:{bin:'omp',version:'18.9.0'}};
    await assert.rejects(preflight([omp],paths,exec),{message:`studio · ${dir}: OMP 18.9.0 is older than 19.0.0. Update it and run the Octopus installer again.`});
  } finally { hosts[1].agents = installed; }
});

test('a profile error found before launch names the machine and the role of its step, as agentCommand does', async () => {
  // In a five-step flow, the third step's profile has a tool its agent lacks.
  const bad = {...customProfile(author),agent:'claude',model:'sonnet',tools:['read','ast_edit']};
  const steps = [step(0,'plan'),step(1,'reviewer'),{...step(1,author.id),type:author,profile:bad},step(2,'test'),step(0,'opinion')];
  const message = 'studio · World Writer: Claude Code has no ast_edit tool.';
  assert.throws(()=>validate(steps),{message});
  await assert.rejects(preflight(steps,paths,exec),{message});
  // A step without a profile runs its role's default, checked against the project's agent.
  const { tools } = agents.claude;
  try {
    agents.claude.tools = tools.filter(t => t !== 'todo');
    await assert.rejects(preflight([step(0,'reviewer'),step(0,'manager')],paths,exec,[{agent:'claude',model:'sonnet',effort:''}]),
      {message:'Local · Agent Manager: Claude Code has no todo tool.'});
  } finally { agents.claude.tools = tools; }
});

test('a step is checked against the agent it will run once the project default is known', async () => {
  const profile = {...customProfile(author),tools:['read','ast_edit']};
  const steps = [{...step(0,author.id),type:author,profile}];
  const claude = [{agent:'claude',model:'claude-fable-5-2',effort:''}];
  validate(steps);
  validate(steps,false,[null]);
  await assert.rejects(preflight(steps,paths,exec,claude),/Claude Code has no ast_edit tool\./);
  assert.deepEqual(await preflight([{...steps[0],profile:{...profile,tools:['read']}}],paths,exec,claude),['Local · claude-fable-5-2']);
});

test('preflight checks the default profile of a step without one against the agent that runs it', async () => {
  const claude = [{agent:'claude',model:'sonnet',effort:''}], { tools } = agents.claude;
  try {
    // Stands in for an agent that lacks a tool a built-in role's default needs.
    agents.claude.tools = tools.filter(t => t !== 'todo');
    await assert.rejects(preflight([step(0,'manager')],paths,exec,claude),/Claude Code has no todo tool\./);
    // A team manager's default has the team tool; a flow step's does not.
    agents.claude.tools = tools.filter(t => t !== 'team');
    assert.deepEqual(await preflight([step(0,'manager')],paths,exec,claude),['Local · Sonnet']);
    await assert.rejects(preflight([step(0,'manager')],paths,exec,claude,true),/Claude Code has no team tool\./);
  } finally { agents.claude.tools = tools; }
});

test('runs and profiles saved before agents existed keep their OMP models when the machine default is Claude Code', async () => {
  const before = {...hosts[0]};
  try {
    Object.assign(hosts[0],{agent:'claude',model:'claude-fable-5-2',effort:''});
    const legacy = {system:roles.plan.system,first:'',model:'lab/deep',effort:'high',approval:'write',tools:[...roles.plan.tools],mode:'auto',skills:[]};
    const steps = [{...step(0,'plan'),profile:legacy},step(0,'reviewer','',true)];
    const defaults = [{model:'local/chat',effort:'low'}];
    assert.deepEqual(await preflight(steps,paths,exec,defaults),['Local · Lab Deep, Local Chat']);
    const command = await agentCommand(hosts[0],dir,'plan',legacy,exec,{project:defaults[0],job:id,session:id});
    assert.deepEqual([command.agent,command.argv[0],command.argv[command.argv.indexOf('--model')+1]],['omp','omp','lab/deep']);
    assert.deepEqual(await preflight([step(0,'reviewer')],paths,exec),['Local · claude-fable-5-2']);
  } finally { Object.assign(hosts[0],before); }
});

test('MCP defaults reach every team member; per-profile opt-out and parallel read-only permissions win',async()=>{
  const h={...hosts[2],mcp:true};
  const members=roster([...defaultTeam,story.id],initialTypes);
  for (const [i,m] of members.entries()) {
    const profile=await baseProfile(h,m.role,true,read,m.type);
    const {argv}=await agentCommand(h,dir,m.role,profile,exec,{teamId:id,members,type:m.type,session:'s'+id+i});
    assert.ok(argv.includes('--octopus-mcp=all'));
    assert.equal(argv[argv.indexOf('--tools')+1],profile.tools.join(','));
  }
  const profile=customProfile(story);
  const flags=async(host,p,parallel=false)=>(await agentCommand(host,dir,story.id,p,exec,{type:story,parallel,job:id,session:id})).argv.filter(s=>s.startsWith('--octopus-mcp'));
  assert.deepEqual(await flags(hosts[0],profile),[]);
  assert.deepEqual(await flags(h,{...profile,mcp:false}),[]);
  assert.deepEqual(await flags(hosts[0],{...profile,mcp:true}),['--octopus-mcp=all']);
  assert.deepEqual(await flags(h,profile,true),['--octopus-mcp=read']);
  assert.throws(()=>validateProfile({...profile,mcp:'yes'},story.id,false),/MCP/);
});

test('MCP switched off for a parallel step is reported by agentCommand and preflight',async()=>{
  const h={...hosts[1],mcp:true}, p={...customProfile(author),agent:'claude',model:'sonnet'};
  const notes=async(host,profile,parallel)=>(await agentCommand(host,dir,author.id,profile,exec,{type:author,parallel,job:id,session:id})).notes;
  const off='MCP is off for this parallel step: Claude Code cannot limit your MCP servers to read-only tools.';
  assert.deepEqual(await notes(h,p,true),[off]);
  assert.deepEqual(await notes(hosts[1],{...p,mcp:true},true),[off]);
  for (const [host,profile,parallel] of [[h,p,false],[h,{...p,mcp:false},true],[hosts[1],p,true],[h,{...p,agent:'omp',model:'lab/deep'},true]]) {
    assert.deepEqual(await notes(host,profile,parallel),[]);
  }
  const reviewer={...step(1,'reviewer'),profile:{...await baseProfile(hosts[1],'reviewer',false,read),agent:'claude',model:'sonnet'}};
  const planner=step(1,'plan','',true);
  try {
    hosts[1].mcp=true;
    assert.deepEqual(await preflight([reviewer,planner],paths,exec),['studio · Sonnet, Lab Fast · MCP off for parallel Claude Code steps']);
    assert.deepEqual(await preflight([reviewer,{...planner,parallel:false}],paths,exec),['studio · Sonnet, Lab Fast']);
  } finally { delete hosts[1].mcp; }
  assert.deepEqual(await preflight([reviewer,planner],paths,exec),['studio · Sonnet, Lab Fast']);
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

test('an interim report is collected and marked; collecting again after the work has finished gives the final text',async()=>{
  const reports=join(dir,'.herdr/octopus/reports');
  const job={id:'b1234567',step:{...step(1,'reviewer')}};
  // Claude Code stopped while a background shell, such as a development server, kept running.
  save(reports,job.id,'The server runs on port 3000.',{provisional:true});
  assert.equal(await collect([job],read),'studio / Reviewer (interim: background work was still running)\nThe server runs on port 3000.');
  save(reports,job.id,'No regressions.');
  assert.equal(await collect([job],read),'studio / Reviewer\nNo regressions.');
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
