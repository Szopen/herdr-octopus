import { checking, exec, readTextFile, setShared, shared, terminals } from 'herdr';
import { hosts, collect, folder, launchArgs, preflight, studioCommand } from './flow.js';
import { agentCommand, baseProfile } from './profiles.js';
import { stages } from './stages.js';
import { agentTitle } from './agents.js';
import { roleName } from './roster.js';
import { batchCall, batchCommand, cliTitle, fileOutput, needsRuntime, outputPath, runTitle, sourceIndex } from './batch.js';

export const uid = () => Date.now().toString(16) + Math.floor(Math.random() * 0x10000000).toString(16).padStart(7, '0');
export const history = () => shared('octopus.history') || [];
export const runById = id => history().find(f => f.id === id);
export const automatic = f => f.autoAdvance && !f.closed && !f.finished && !f.paused;
export const repeat = f => f.loop && (!f.maxCycles || (f.cycle || 1) < f.maxCycles);
export function liveFor(job, list = terminals()) {
  const machine = hosts[job.step.host].on;
  const prefix = machine ? machine+'/' : '';
  return list.find(t => t.state === 'live' && t.address.slice(0,t.address.lastIndexOf('/')+1) === prefix &&
    (t.labels?.['octopus.job'] ? t.labels['octopus.job'] === job.id : t.name === 'oct-' + job.id));
}

// A revision covers both the stage and user edits made while a report or a model check is in flight.
export function saveRun(flow, completed) {
  const others = history().filter(x => x.id !== flow.id);
  // Bound automatic loop snapshots, never evict a run the user chose to archive.
  const archived = others.filter(x => x.closed);
  if (completed) archived.unshift({...completed, id:uid(), closed:true, finished:true, cycleSnapshot:true});
  const next = {...flow, revision:uid()};
  let snapshots=0;
  setShared('octopus.history', [next, ...others.filter(x => !x.closed), ...archived.filter(x=>!x.cycleSnapshot || ++snapshots<=11)]);
  return next;
}
export function changeRunHistory(id,action) {
  const flow=runById(id);
  if (!flow) return;
  if (action==='archive' && !flow.closed) saveRun({...flow,closed:true});
  if (action==='restore' && flow.closed) saveRun({...flow,closed:false,cycleSnapshot:false,paused:!flow.finished});
  if (action==='delete' && (flow.closed || flow.finished)) {
    setShared('octopus.history',history().filter(f=>f.id!==id));
  }
}
export function pauseRun(id, issue = '') {
  const flow = runById(id);
  if (flow && automatic(flow)) saveRun({...flow, paused:true, issue});
}
const unchanged = flow => {
  const latest = runById(flow.id);
  return latest && latest.revision === flow.revision && !latest.closed;
};

const hasOutput=s=>s.studio || s.cli || fileOutput(s);
function slug(text,fallback) {
  return text.toLowerCase().normalize('NFKD').replace(/\p{M}/gu,'').replace(/ı/g,'i')
    .replace(/[^a-z0-9]+/g,'_').slice(0,56).replace(/^_|_$/g,'') || fallback;
}

function stageName(job,index,cycle) {
  const role=job.step.studio ? 'studio' : slug(roleName(job.step),'agent');
  const iteration=cycle>1 ? `_cycle_${cycle}` : '';
  return `${String(index+1).padStart(2,'0')}_${role}${iteration}_${job.id}`;
}

export function canOrganize(flow) {
  return flow.finished && flow.rounds.some(group=>group.some(job=>
    hasOutput(job.step) && !job.output?.stage.endsWith('_'+(job.step.studio ? flow.rounds[0][0].id : job.id))));
}

async function taskFolders(flow,existing=false) {
  const title=runTitle(flow), folder=`${slug(title,'project')}_${flow.id}`, outputs={};
  const targets=flow.pipeline ? [flow.host] : [...new Set(flow.steps.filter(hasOutput).map(s=>s.host))];
  await Promise.all(targets.map(async host=>{
    const h=hosts[host], first=flow.steps[0];
    const jobs=existing ? flow.rounds.flat().flatMap((j,i)=>{
      if (j.step.host!==host || !hasOutput(j.step) || (j.step.studio && i)) return [];
      return [{job:j.id,stage:stageName(j,i,flow.cycle),previous:j.output,files:fileOutput(j.step),studio:Boolean(j.step.studio)}];
    }) : undefined;
    const attach=!existing && first.host===host && first.io?.rig ? first.io.value : undefined;
    outputs[host]=await batchCall(h,flow.paths[host],exec,existing?'organize':'reserve',
      {folder,attach,jobs,prompt:flow.pipeline || flow.steps.some(s=>s.host===host && s.io?.three) ? flow.task : undefined});
  }));
  return {...flow,title,outputs};
}

export async function organizeRun(flow) {
  if (!canOrganize(flow) || !unchangedArchive(flow)) throw new Error('Reopen a completed run with legacy outputs.');
  const result=await taskFolders(flow,true);
  if (!unchangedArchive(flow)) throw new Error('The run changed during organization. Original files were kept.');
  let i=0;
  const rounds=flow.rounds.map(group=>group.map(job=>{
    const index=i++;
    if (!hasOutput(job.step)) return job;
    const first=flow.rounds[0][0];
    const stage=job.step.studio ? stageName(first,0,flow.cycle) : stageName(job,index,flow.cycle);
    const output={...result.outputs[job.step.host],stage};
    const oldPath=job.oldPath || (job.output ? outputPath(job.output) : job.step.studio ? first.id : 'octopus-output/'+job.id);
    return {...job,output,oldPath};
  }));
  return saveRun({...result,rounds});
}
const unchangedArchive=flow=>{
  const current=runById(flow.id);
  return current && current.revision===flow.revision;
};

export function canRetry(flow,job,live=terminals()) {
  if (flow.closed || flow.finished || automatic(flow) || job.step.studio ||
      !flow.rounds.at(-1).some(j=>j.id===job.id)) return false;
  const terminal=liveFor(job,live);
  return terminal?.status!=='working' && terminal?.status!=='blocked' &&
    Boolean(job.address || job.error || Date.now()-flow.started>=100000);
}

export async function retryStep(flow,job,step=job.step) {
  if (!unchanged(flow) || !canRetry(flow,job)) throw new Error('Run changed or agent still active. Review the current stage.');
  const index=flow.rounds.at(-1).findIndex(j=>j.id===job.id);
  let input=flow.stageInput;
  if (!input) {
    // Older runs did not save the handoff. Never read the failed attempt as its own input.
    const previous=flow.rounds.at(-2);
    const text=previous ? await collect(previous,readTextFile,true,exec) : '';
    if (text===null) throw new Error('The preceding stage has no final report.');
    input={text,auto:true};
  }
  return dispatch(flow,input,()=>false,{job,index,step});
}

export async function launchStage(flow, handoff, auto = false, stopped = () => false) {
  return dispatch(flow,{text:handoff,auto},stopped);
}

async function dispatch(flow,input,stopped,retry) {
  const {text:handoff,auto}=input;
  const groups=stages(flow.steps), first=!flow.rounds.length;
  const wrap=!retry && flow.rounds.length===groups.length;
  if (flow.closed || flow.finished || (wrap && !repeat(flow))) throw new Error('This run is complete.');
  const rounds=wrap ? [] : retry ? flow.rounds.slice(0,-1) : flow.rounds;
  const group=groups[rounds.length];
  const previous=rounds.at(-1) || [];
  const previousSteps=previous.map(j=>j.step);
  const offset=rounds.reduce((n,round)=>n+round.length,0)+(retry?.index ?? 0);
  const jobs=(retry ? [retry.step] : group).map(step=>({step,id:uid()}));
  if (retry) {
    const steps=flow.steps.slice();
    steps[offset]=retry.step;
    flow={...flow,steps,paused:false};
  }
  if (first || !flow.steps[0].studio) await preflight(first ? flow.steps : retry ? [retry.step] : group, flow.paths, exec, flow.defaults,false,previousSteps);
  if (first) flow=await taskFolders(flow);
  const cycle=wrap ? (flow.cycle || 1)+1 : flow.cycle || 1;
  const launches = await Promise.all(jobs.map(async (job,i) => {
    const s = job.step, h = hosts[s.host];
    if (hasOutput(s) && flow.outputs?.[s.host]) {
      // The legacy studio runs all three tools in the planner's single workspace.
      job.output=s.studio && !first && !wrap ? flow.rounds[0][0].output :
        {...flow.outputs[s.host],stage:stageName(job,offset+i,cycle)};
    }
    if (s.studio) {
      const runId=first || wrap ? job.id : flow.rounds[0][0].id;
      const command={agent:s.studio,session:job.id,argv:studioCommand(h,s.role,runId,job.id,...(job.output?[JSON.stringify(job.output)]:[])),promptArgs:[]};
      return {argv:launchArgs(job,flow,handoff,command,auto),agent:s.studio};
    }
    const cwd=folder(s,flow.paths);
    let instructions;
    if (needsRuntime(s)) {
      const from=previous[sourceIndex(s,previousSteps)];
      const spec={job:job.id,cli:s.cli,io:s.io,role:roleName(s),brief:s.type?.brief,output:job.output,
        source:from && {job:from.id,io:from.step.io,output:from.output}};
      if (s.cli) {
        const command={agent:cliTitle(s.cli),session:job.id,argv:batchCommand(h,'run',spec),promptArgs:[]};
        return {argv:launchArgs(job,flow,handoff,command,auto),agent:command.agent};
      }
      job.cwd=cwd;
      ({instructions}=await batchCall(h,cwd,exec,'prepare',spec));
    }
    const profile = s.profile || await baseProfile(h,s.role,false,readTextFile,s.type);
    const command = await agentCommand(h,cwd,s.role,profile,exec,
      {project:flow.defaults[s.host],type:s.type,parallel:group.length>1,job:job.id,session:job.id});
    command.instructions=instructions;
    if (command.notes.length) job.note = command.notes.join(' ');
    return {argv:launchArgs(job,flow,handoff,command,auto), agent:command.agent};
  }));
  // Claim before dispatch. A second tab, Pause, profile edit or Archive invalidates the old snapshot.
  if (stopped() || (!first && !unchanged(flow))) return null;
  const current=retry ? flow.rounds.at(-1).slice() : jobs;
  if (retry) {
    if (!canRetry(runById(flow.id),retry.job)) return null;
    current[retry.index]=jobs[0];
  }
  const next = saveRun({...flow,cycle,stageInput:input,
    rounds:[...rounds,current],started:Date.now(),issue:''},wrap ? flow : null);
  await Promise.all(jobs.map(async (job,i) => {
    try {
      const result = await exec(hosts[0].hc, launches[i].argv, {timeout:95000});
      if (result.code) throw new Error(result.stderr || 'Launch failed');
      const t = JSON.parse(result.stdout);
      job.address = t.address;
      if (t.state !== 'live' || !t.address) job.error = `${agentTitle(launches[i].agent)} failed to start. Check the terminal.`;
    } catch (e) { job.error = String(e).slice(0,250); }
  }));
  // Preserve any pause, archive or queued-step edits made while hc was starting the agents.
  const latest = runById(next.id);
  const active=latest?.rounds.at(-1);
  if (!active) return null;
  const updated=active.slice();
  for (const [i,job] of jobs.entries()) {
    const index=retry?.index ?? i;
    if (active[index]?.id!==job.id) return null;
    updated[index]=job;
  }
  const failed = jobs.some(j=>j.error);
  return saveRun({...latest, rounds:[...latest.rounds.slice(0,-1),updated],
    ...(failed ? {paused:true,issue:'A step failed to start. Check the terminal before retrying.'} : {})});
}

async function advance(flow, stopped) {
  const jobs = flow.rounds.at(-1);
  if (!jobs?.length) return;
  try {
    const live = terminals();
    for (const job of jobs) {
      const terminal = liveFor(job,live);
      if (job.error || terminal?.status === 'error') throw new Error(job.error || 'An agent failed. Check its terminal.');
      if (!job.address && Date.now()-flow.started < 100000) return;
      if (terminal?.status === 'working' || terminal?.status === 'blocked') return;
    }
    const report = await collect(jobs,readTextFile,true,exec);
    if (stopped() || !unchanged(flow)) return;
    if (!report) {
      if (Date.now()-flow.started > 30000 && jobs.some(j=>!liveFor(j,live))) throw new Error('Terminal unavailable. Check the missing final report before resuming.');
      return;
    }
    if (flow.rounds.length === stages(flow.steps).length && !repeat(flow)) {
      saveRun({...flow,finished:true});
      return;
    }
    await launchStage(flow,report,true,stopped);
  } catch (error) {
    if (!stopped() && unchanged(flow)) pauseRun(flow.id,error.message || String(error));
  }
}

// A Mission Control tab remains mounted when the user focuses an agent terminal.
// Poll only outstanding report files, not terminal output. Never start anything during mod checks.
export function startController(cx) {
  if (checking()) return;
  const pending = new Set();
  let closed = false;
  cx.timer.every(3000, context => {
    if (closed) return;
    for (const flow of history()) {
      if (!automatic(flow) || pending.has(flow.id)) continue;
      pending.add(flow.id);
      context.spawn(async () => {
        try { await advance(flow,()=>closed); }
        finally { pending.delete(flow.id); }
      });
    }
  });
  return {stop() { closed = true; }};
}
