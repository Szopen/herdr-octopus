import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The installer puts these files beside graph.js in the Overview mod.
const dir = await mkdtemp(join(tmpdir(), 'octopus overview '));
after(() => rm(dir, {recursive:true,force:true}));
for (const [from,to] of [['mods/octopus-overview/graph.js','graph.js'],['mods/octopus/roster.js','roster.js'],['mods/octopus/batch.js','batch.js'],
  ['mods/octopus/stages.js','stages.js'],['mods/octopus/models.js','models.js'],['runtime/agents/meta.mjs','agents.js']]) {
  await copyFile(new URL('../'+from,import.meta.url),join(dir,to));
}
await writeFile(join(dir,'package.json'),'{"type":"module"}');
const { snapshot } = await import(pathToFileURL(join(dir,'graph.js')).href);
const { selection } = await import(pathToFileURL(join(dir,'models.js')).href);
const { agentTitle } = await import(pathToFileURL(join(dir,'agents.js')).href);

const hosts = [
  {title:'Local',on:null,agent:'claude',agents:{claude:{},omp:{}}},
  {title:'studio',on:'studio',agent:'omp',agents:{omp:{}}},
];
const team = '123456789abcdef12345';
// Stage 1 runs plan and reviewer in parallel on Local; stage 2 runs test on studio.
const steps = [
  {host:0,role:'plan',note:'',parallel:false,profile:{model:'lab/deep',agent:'omp',effort:''}},
  {host:0,role:'reviewer',note:'',parallel:true,profile:{model:'',agent:'omp',effort:'high'}},
  {host:1,role:'test',note:'',parallel:false},
];

test('live nodes take the agent from the octopus.agent label, otherwise from Herdr’s program name', () => {
  const terminals = [
    {state:'live',address:'t1',name:'manager-'+team,status:'working',labels:{'octopus.team':team,'octopus.role':'manager','octopus.agent':'claude'}},
    {state:'live',address:'studio/t2',name:'developer-'+team,status:'idle',labels:{'octopus.team':team,'octopus.role':'developer','octopus.agent':'omp'}},
    {state:'live',address:'t3',name:'scratch',status:'idle',program:{key:'codex',name:'Codex'}},
    {state:'live',address:'t4',name:'later',status:'idle',labels:{'octopus.agent':'gemini'}},
  ];
  const agents = [{address:'t3',status:'idle',tab_name:'1',tab_index:1,program:{key:'codex',name:'Codex CLI'}}];
  const g = snapshot(hosts,[],terminals,agents,[]);
  assert.equal(g.teams[0].manager.agent,'Claude Code');
  assert.equal(g.teams[1].members[0].agent,'OMP');
  assert.deepEqual(g.independent.map(n=>[n.address,n.agent]),[['t3','Codex CLI'],['t4','gemini']]);
});

test('an unlabelled flow terminal matched to its job by name shows the planned agent, not Herdr’s program name', () => {
  const plan = {host:0,role:'plan',note:'',parallel:false,profile:{agent:'claude',model:'opus',effort:''}};
  const test = {host:0,role:'test',note:'',parallel:false};
  const jobs = [{id:'a12345678',step:plan,address:'t1'},{id:'c12345678',step:test,address:'t2'}];
  const run = {id:'b12345678',name:'Run',task:'Check the change.',steps:[plan,test],rounds:[[jobs[0]],[jobs[1]]],
    defaults:[{agent:'omp',model:'lab/fast',effort:''},{agent:'omp',model:'lab/fast',effort:''}]};
  // A compact core snapshot has no labels; Herdr names the programs Node.js and omp.
  const terminals = [{state:'live',address:'t1',name:'oct-'+jobs[0].id,status:'working',program:{key:'node',name:'Node.js'}},
    {state:'live',address:'t2',name:'oct-'+jobs[1].id,status:'idle'}];
  const agents = [{address:'t2',status:'idle',tab_name:'1',tab_index:1,program:{key:'omp',name:'omp'}}];
  const flow = snapshot(hosts,[run],terminals,agents,[]).flows[0];
  assert.deepEqual(flow.columns.flat().map(n=>[n.address,n.state,n.agent]),[['t1','working','Claude Code'],['t2','idle','OMP']]);
  // The terminal's own label still wins over the plan.
  terminals[0].labels = {'octopus.job':jobs[0].id,'octopus.agent':'omp'};
  assert.equal(snapshot(hosts,[run],terminals,agents,[]).flows[0].columns[0][0].agent,'OMP');
});

test('an independent terminal is named by its label, else by Herdr’s program name', () => {
  const terminals = [
    {state:'live',address:'t5',name:'claude',status:'idle',program:{key:'claude',name:'Claude Code'}},
    {state:'live',address:'t6',name:'notes',status:'idle',program:{key:'node',name:'Node.js'},labels:{'octopus.agent':'omp'}},
  ];
  const agents = [{address:'t5',status:'idle',space_name:'notes',tab_name:'1',tab_index:1,program:{key:'claude',name:'Claude Code'}}];
  const g = snapshot(hosts,[],terminals,agents,[]);
  assert.deepEqual(g.independent.map(n=>[n.address,n.agent]),[['t5','Claude Code'],['t6','OMP']]);
  assert.deepEqual(g.flows,[]);
});

test('planned steps take the agent from a profile with a model, then the frozen defaults, then the machine', () => {
  const draft = {id:'draft',name:'Draft',steps,rounds:[]};
  const planned = snapshot(hosts,[],[],[],[],draft).preview;
  assert.deepEqual(planned.columns.flat().map(n=>[n.state,n.agent]),[['planned','OMP'],['planned','Claude Code'],['planned','OMP']]);
  const defaults = [{agent:'omp',model:'lab/deep',effort:''},{model:'lab/fast',effort:''}];
  const frozen = snapshot(hosts,[],[],[],[],{...draft,defaults}).preview;
  assert.deepEqual(frozen.columns.flat().map(n=>n.agent),['OMP','OMP','OMP']);
});

test('a running step shows the agent it was launched with; queued steps show the planned agent', () => {
  const job = {id:'a12345678',step:steps[0],address:'t1'};
  const run = {id:'b12345678',name:'Run',task:'Check the change.',steps,rounds:[[job]],
    defaults:[{agent:'claude',model:'opus',effort:''},{agent:'omp',model:'lab/fast',effort:''}]};
  const terminals = [{state:'live',address:'t1',name:'oct-'+job.id,status:'working',labels:{'octopus.job':job.id,'octopus.agent':'claude'}}];
  const flow = snapshot(hosts,[run],terminals,[],[]).flows[0];
  assert.deepEqual(flow.columns.flat().map(n=>[n.state,n.agent]),[['working','Claude Code'],['queued','Claude Code'],['queued','OMP']]);
  const closed = snapshot(hosts,[{...run,closed:true}],[],[],[]).flows[0];
  assert.deepEqual(closed.columns.flat().map(n=>[n.state,n.agent]),[['closed','OMP'],['skipped','Claude Code'],['skipped','OMP']]);
});

test('a planned step names the agent selection() will launch, also for data saved before agents existed', () => {
  const project = {agent:'claude',model:'opus',effort:''};
  const cases = [
    [{model:'lab/deep',effort:''},project,'OMP'],                 // a model and no agent field: saved before agents existed
    [{model:'sonnet',agent:'',effort:''},project,'Claude Code'],  // agent '' inherits the project's agent
    [{model:'lab/deep',agent:'omp',effort:''},project,'OMP'],     // the profile's own agent
    [undefined,{model:'lab/fast',effort:''},'OMP'],               // no profile; a project default saved before agents existed
    [undefined,undefined,'Claude Code'],                          // no profile and no project default: the machine's agent
  ];
  for (const [profile,defaults,title] of cases) {
    const draft = {id:'draft',name:'Draft',steps:[{host:0,role:'plan',note:'',parallel:false,profile}],rounds:[],defaults:[defaults]};
    const [node] = snapshot(hosts,[],[],[],[],draft).preview.columns.flat();
    assert.equal(node.agent,agentTitle(selection(hosts[0],profile,defaults).agent),JSON.stringify([profile,defaults]));
    assert.equal(node.agent,title);
  }
});

test('profile and skills shortcuts identify the exact step across parallel stages and loop cycles', () => {
  const parallel = {host:0,role:'reviewer',note:'Check both branches',parallel:true};
  const first = {...parallel,parallel:false};
  const flow = {id:'review123',name:'Review',task:'Compare results.',steps:[first,parallel,parallel,{...steps[2]}],
    rounds:[[{id:'job12345',step:first,address:'t1'}]],autoAdvance:true,loop:true,cycle:3,paused:true,issue:'Waiting for a report'};
  const terminals = [{address:'t1',name:'oct-job12345',state:'live',status:'blocked'}];
  const panes = [{pane:'p1',terminal:'t1'}];
  const draft = {...flow,id:'draft',rounds:[]};
  const graph = snapshot(hosts,[flow],terminals,[],[],draft,panes);
  const running = graph.flows[0], nodes = running.columns.flat();
  assert.deepEqual(nodes.map(n=>n.edit),[0,1,2,3].map(stepIndex=>({flowId:'review123',stepIndex})));
  assert.deepEqual(graph.preview.columns.flat().map(n=>n.edit),[0,1,2,3].map(stepIndex=>({stepIndex})));
  assert.equal(nodes[0].canFocus,true);
  assert.equal(nodes[0].task,'Compare results.');
  assert.equal(nodes[0].state,'blocked');
  assert.equal(nodes[3].stage,2);
  assert.equal(running.stage,1);
  assert.equal(running.cycle,3);
  assert.equal(running.autoAdvance,true);
  assert.equal(running.loop,true);
  assert.equal(running.paused,true);
  assert.equal(running.issue,'Waiting for a report');
  const updated = snapshot(hosts,[{...flow,finished:true,paused:false}],[],[],[]).flows[0];
  assert.equal(updated.finished,true);
  assert.equal(updated.paused,false);
  assert.equal(updated.columns[0][0].id,nodes[0].id);
  assert.equal(updated.columns[0][0].address,undefined);
});

test('live team edits use the host, custom role and full launch project, never a lookalike terminal', () => {
  const role = 'rabcdef1234', path = 'D:\\Work\\Game Project';
  const terminals = [
    {address:'studio/t1',name:'manager-'+team,state:'live',labels:{'octopus.team':team,'octopus.role':'manager','octopus.project':path}},
    {address:'studio/t2',name:role+'-'+team,state:'live',status:'idle',cwd:'D:\\Work\\Game Project\\Assets'},
    {address:'studio/t3',name:role+'-'+team,state:'live',status:'working',cwd:path},
  ];
  const panes = [
    {terminal:'studio/t1',tab:'studio/t'+team+'0',cwd:'D:\\Work'},
    {terminal:'studio/t2',tab:'studio/t'+team+'1',cwd:'D:\\Work\\Game Project\\Assets'},
  ];
  const agents = [{address:'studio/t2',space:'studio/sp'+team,tab_name:'Narrative Designer',tab_index:2,status:'idle'}];
  const graph = snapshot(hosts,[],terminals,agents,[],null,panes);
  const [member] = graph.teams[0].members;
  assert.equal(graph.teams[0].name,'Game Project');
  assert.equal(member.name,'Narrative Designer');
  assert.deepEqual(member.edit,{host:1,path,role});
  assert.deepEqual(graph.teams[0].manager.edit,{host:1,path,role:'manager'});
  assert.equal(graph.independent[0].address,'studio/t3');
  assert.equal(graph.independent[0].edit,undefined);
  assert.equal(graph.independent[0].canFocus,false);
});

test('a compact team member can use its native pane when launch metadata was omitted', () => {
  const path = '/home/user/work/another project', role = 'storyteller';
  const terminals = [{address:'t1',name:role+'-'+team,state:'live'}];
  const panes = [{terminal:'t1',tab:'t'+team+'0',cwd:path,name:'Storyteller'}];
  const graph = snapshot(hosts,[],terminals,[],[],null,panes);
  assert.deepEqual(graph.teams[0].members[0].edit,{host:0,path,role});
});

const pipelineSteps = [...steps,{...steps[0],role:'developer'},{...steps[1],parallel:false}];
const pipeline = {id:'saved-pipeline',nodes:[
  {name:'Model',start:0,count:1,input:'task',output:'glb'},
  {name:'Rig',start:1,count:2,input:'glb',output:'glb'},
  {name:'Review',start:3,count:1,input:'glb',output:'text'},
]};
const pipelineRun = {id:'model-and-rig',name:'Model and rig',steps:pipelineSteps,task:'Create and rig a model.',pipeline};
const pipelineRounds = [[steps[0],steps[1]],[steps[2]],[pipelineSteps[3]],[pipelineSteps[4]]]
  .map((group,i)=>group.map((step,k)=>({step,id:`a1234567${i}${k}`,address:(step.host?'studio/':'')+`t${i}${k}`})));
const projectPipeline = (run, terminals = []) => snapshot(hosts,[{...pipelineRun,...run}],terminals,[],[]).flows[0];
const workflowStates = board => board.pipeline.nodes.map(n=>n.state);

test('pipeline workflows count stages and show the current parallel agents and their live activity', () => {
  const [plan, review] = pipelineRounds[0];
  const terminals = [
    {state:'live',address:plan.address,name:'oct-'+plan.id,status:'working',turn:2,labels:{'octopus.agent':'claude'}},
    {state:'live',address:review.address,name:'oct-'+review.id,status:'working',turn:1,labels:{'octopus.agent':'omp'}},
  ];
  const run = {rounds:pipelineRounds.slice(0,1),autoAdvance:true};
  const active = projectPipeline(run,terminals);
  assert.deepEqual(workflowStates(active),['working','queued','queued']);
  assert.deepEqual(active.pipeline.nodes[0].activity.map(n=>[n.agent,n.state,n.turn,n.address,n.stage]),
    [['Claude Code','working',2,plan.address,1],['OMP','working',1,review.address,1]]);
  assert.equal(active.columns[0][0].edit,undefined);
  assert.deepEqual(active.columns[1][0].edit,{flowId:pipelineRun.id,stepIndex:2});
  terminals[1].status = 'blocked';
  assert.deepEqual(workflowStates(projectPipeline(run,terminals)),['blocked','queued','queued']);

  terminals[0].status = terminals[1].status = 'done';
  assert.deepEqual(workflowStates(projectPipeline(run,terminals)),['handoff','queued','queued']);
  assert.deepEqual(workflowStates(projectPipeline({...run,autoAdvance:false},terminals)),['manual','queued','queued']);
});

test('pipeline distinguishes a failed launch, a paused handoff, an archive and a finished run', () => {
  const error = 'Rig process failed to start';
  const failed = projectPipeline({rounds:[pipelineRounds[0],[{...pipelineRounds[1][0],error}]],paused:true,issue:error});
  assert.deepEqual(workflowStates(failed),['done','error','queued']);
  assert.equal(failed.pipeline.nodes[1].activity[0].error,error);

  const issue = 'Rig output is missing; cannot hand off to Review.';
  const paused = projectPipeline({rounds:pipelineRounds.slice(0,3),autoAdvance:true,paused:true,issue});
  assert.deepEqual(workflowStates(paused),['done','paused','queued']);
  assert.equal(paused.pipeline.nodes[1].activity[0].stage,3);
  assert.equal(paused.issue,issue);

  const closed = projectPipeline({rounds:pipelineRounds.slice(0,2),closed:true});
  assert.deepEqual(workflowStates(closed),['done','closed','skipped']);
  assert.equal(closed.columns[2][0].edit,undefined);
  const finished = projectPipeline({rounds:pipelineRounds,closed:true,finished:true});
  assert.deepEqual(workflowStates(finished),['done','done','done']);
});

test('a pipeline preview retains workflow ranges and typed links but does not expose step edits', () => {
  const draft = {...pipelineRun,id:'draft',rounds:[]};
  const {preview} = snapshot(hosts,[],[],[],[],draft);
  assert.equal(preview.pipeline.id,pipeline.id);
  assert.deepEqual(preview.pipeline.nodes.map(({name,start,count,input,output,state})=>[name,start,count,input,output,state]),[
    ['Model',0,1,'task','glb','planned'],['Rig',1,2,'glb','glb','planned'],['Review',3,1,'glb','text','planned'],
  ]);
  assert.deepEqual(preview.columns.map(group=>group.map(n=>[n.stage,n.edit])),[
    [[1,undefined],[1,undefined]],[[2,undefined]],[[3,undefined]],[[4,undefined]],
  ]);
});
