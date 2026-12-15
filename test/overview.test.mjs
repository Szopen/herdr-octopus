import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The installer puts these files beside graph.js in the Overview mod.
const dir = await mkdtemp(join(tmpdir(), 'octopus overview '));
after(() => rm(dir, {recursive:true,force:true}));
for (const [from,to] of [['mods/octopus-overview/graph.js','graph.js'],['mods/octopus/roster.js','roster.js'],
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
