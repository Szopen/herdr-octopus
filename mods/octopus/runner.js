import { checking, exec, readTextFile, setShared, shared, terminals } from 'herdr';
import { hosts, collect, folder, launchArgs, preflight, studioCommand } from './flow.js';
import { agentCommand, baseProfile } from './profiles.js';
import { stages } from './stages.js';
import { agentTitle } from './agents.js';
import { roleName } from './roster.js';
import { batchCall, batchCommand, cliTitle, fileOutput, needsRuntime, runTitle, sourceIndex, taskTitle } from './batch.js';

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
  const recent = others.filter(x => x.closed);
  if (completed) recent.unshift({...completed, id:uid(), closed:true, finished:true});
  const next = {...flow, revision:uid()};
  setShared('octopus.history', [next, ...others.filter(x => !x.closed), ...recent.slice(0,11)]);
  return next;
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
function stageName(step,index,cycle) {
  const prefix=cycle>1 ? `Cycle ${cycle} - ` : '';
  return prefix+(step.studio ? 'Studio' : `${String(index+1).padStart(2,'0')} - ${taskTitle(roleName(step),'Agent',true)}`);
}

async function taskFolders(flow,existing=false) {
  const title=runTitle(flow), outputs={};
  const targets=[...new Set(flow.steps.filter(hasOutput).map(s=>s.host))];
  await Promise.all(targets.map(async host=>{
    const h=hosts[host], first=flow.steps[0];
    const jobs=existing ? flow.rounds.flat().flatMap((j,i)=>{
      if (j.step.host!==host || !hasOutput(j.step) || (j.step.studio && i)) return [];
      return [{job:j.id,stage:stageName(j.step,i,flow.cycle),files:fileOutput(j.step),studio:Boolean(j.step.studio)}];
    }) : undefined;
    const attach=!existing && first.host===host && first.io?.rig ? first.io.value : undefined;
    outputs[host]=await batchCall(h,flow.paths[host],exec,existing?'organize':'reserve',{title,attach,jobs});
  }));
  const primary=outputs[targets[0]];
  return {...flow,title:primary && !primary.continuation ? primary.folder : title,outputs};
}

export async function organizeRun(flow) {
  if (!flow.finished || flow.outputs || !unchangedArchive(flow)) throw new Error('Reopen a completed run with legacy outputs.');
  const result=await taskFolders(flow,true);
  if (!unchangedArchive(flow)) throw new Error('The run changed during organization. Original files were kept.');
  let i=0;
  const rounds=flow.rounds.map(group=>group.map(job=>{
    const stage=stageName(job.step,i++,flow.cycle);
    if (!hasOutput(job.step)) return job;
    const output={...result.outputs[job.step.host],stage};
    const oldPath=job.step.studio ? flow.rounds[0][0].id : 'octopus-output/'+job.id;
    return {...job,output,oldPath};
  }));
  return saveRun({...result,rounds});
}
const unchangedArchive=flow=>{
  const current=runById(flow.id);
  return current && current.revision===flow.revision;
};

export async function launchStage(flow, handoff, auto = false, stopped = () => false) {
  const groups = stages(flow.steps), first = !flow.rounds.length;
  const wrap = flow.rounds.length === groups.length;
  if (flow.closed || flow.finished || (wrap && !repeat(flow))) throw new Error('This run is complete.');
  const group = groups[wrap ? 0 : flow.rounds.length];
  const jobs = group.map(step => ({step, id:uid()}));
  const previous=first || wrap ? [] : flow.rounds.at(-1);
  const previousSteps=previous.map(j=>j.step);
  if (first || !flow.steps[0].studio) await preflight(first ? flow.steps : group, flow.paths, exec, flow.defaults,false,previousSteps);
  if (first) flow=await taskFolders(flow);
  const cycle=wrap ? (flow.cycle || 1)+1 : flow.cycle || 1;
  const offset=wrap ? 0 : flow.rounds.reduce((n,round)=>n+round.length,0);
  const launches = await Promise.all(jobs.map(async (job,i) => {
    const s = job.step, h = hosts[s.host];
    if (hasOutput(s) && flow.outputs?.[s.host]) job.output={...flow.outputs[s.host],stage:stageName(s,offset+i,cycle)};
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
  const next = saveRun({...flow, cycle,
    rounds:wrap ? [jobs] : [...flow.rounds,jobs], started:Date.now(), issue:''}, wrap ? flow : null);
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
  if (latest?.rounds.at(-1)[0].id !== jobs[0].id) return null;
  const failed = jobs.some(j=>j.error);
  return saveRun({...latest, rounds:[...latest.rounds.slice(0,-1),jobs],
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
