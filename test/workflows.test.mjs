import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// Each install generates this module. Do not depend on a developer's Herdr home.
const dir = await mkdtemp(join(tmpdir(), 'octopus tests '));
after(() => rm(dir, {recursive:true,force:true}));
const host = (on, model) => ({on, title:on || 'Local', model, effort:'', home:dir, platform:process.platform,
  omp:'omp', hc:'hc', path:'/usr/bin:/bin', templates:join(dir,'templates')});
const inventory = [host(null,'local/chat'), host('studio','lab/fast'), host('build','lab/deep')];
async function fixture(count) {
  const mod = join(dir,String(count));
  await cp(new URL('../mods/octopus/',import.meta.url),mod,{recursive:true});
  await writeFile(join(mod,'package.json'),'{"type":"module"}');
  await writeFile(join(mod,'hosts.js'),`export const hosts=${JSON.stringify(inventory.slice(0,count))}, projects=[];`);
  return pathToFileURL(mod+'/');
}
const mod = await fixture(3);
const { hosts, recipes, step, stages, route, validate, launchArgs, folder, collect } = await import(new URL('flow.js',mod));
const { teamArgs, openTeam } = await import(new URL('team.js',mod));
const { defaultTeam, initialTypes, asMember, roleDraft, roster, customProfile } = await import(new URL('roster.js',mod));
const { agentCommand, baseProfile, validateProfile } = await import(new URL('profiles.js',mod));
const { selection, requireModel } = await import(new URL('models.js',mod));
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
  assert.deepEqual(local.stages(local.recipes[0].steps).map(g=>g.length),[3,1]);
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
  assert.equal(choice.model,'lab/chosen');
  assert.throws(()=>requireModel(h,[{selector:'lab/other'}],choice));
  assert.throws(()=>requireModel(h,[{selector:choice.model,thinking:['high']}],choice));
  const command = await agentCommand(h,dir,author.id,profile,null,{project,type:author});
  const job = {id,step:{...step(1,author.id),type:author,profile}};
  const args = launchArgs(job,{id,paths,task:'Write a greeting.'},'Use the door sign.',command);
  for (const [flag,value] of [['--model',choice.model],['--thinking','low'],['--on','studio']]) assert.equal(args[args.indexOf(flag)+1],value);
  assert.match(args.at(-1),/Use short lines\.[\s\S]*Write a greeting\.[\s\S]*Use the door sign\./);
  assert.ok(args.includes('--no-skills'));
  assert.ok(!args[args.indexOf('--tools')+1].split(',').includes('write'));
  assert.throws(()=>launchArgs(job,{id,paths,task:'x'},'x'.repeat(22000),command));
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

test('incomplete or conflicting sync groups cannot replace project paths',()=>{
  const group={links:2,issues:[],conflicts:0,paths};
  assert.ok(ready(group));
  for (const issue of [{links:1},{paths:[dir,dir,null]},{issues:['offline']},{conflicts:1}]) assert.ok(!ready({...group,...issue}));
});
