import { agentTitle } from './agents.js';
import { cliTitle, ioLabel, runPaths, runTitle } from './batch.js';
import { selection } from './models.js';
import { presets, roleName } from './roster.js';
import { stages } from './stages.js';

const titles = new Map(presets.map(p => [p.key,p.title]));
const machine = address => address.slice(0, address.lastIndexOf('/') + 1);
const prefix = host => host.on ? host.on + '/' : '';
const teamName = /^([a-z][a-z0-9]{0,10})-([a-f0-9]{20})$/;
const jobName = /^oct-([a-z0-9]{8,32})$/;
const activityOrder = ['blocked','offline','working','starting','closed'];
const absolute = path => typeof path === 'string' && /^(?:\/|[a-z]:[\\/]|\\\\[^\\]+\\[^\\]+)/i.test(path) ? path : undefined;

function liveNode(host, term, agent, pane) {
  const tab = agent?.tab_name !== String(agent?.tab_index) ? agent?.tab_name : null;
  const name = agent?.pane_name || pane?.name || tab || agent?.program?.name || term.program?.name || term.name || term.address;
  const label = term.labels?.['octopus.agent'], launched = label ? agentTitle(label) : null;
  const program = agent?.program?.name || term.program?.name;
  return {
    id:'terminal:'+term.address, address:term.address, name, host:host.title, project:agent?.space_name,
    path:absolute(pane?.cwd) || absolute(term.cwd), canFocus:Boolean(agent || pane),
    // Octopus labels its own launches; anything else is named by Herdr's program table.
    // A flow step without its label shows the planned agent before the program name (see flowBoard).
    agent:launched || program, launched, program,
    state:agent?.status || term.status || 'starting', turn:term.turn,
    detail:agent?.title || pane?.title || term.title || '',
  };
}

// Rounds count stages, not agents. A workflow is complete once the next
// workflow has started, or the runner has accepted the final handoff.
function pipelineBoard(pipeline,{closed,finished,paused,autoAdvance,stage,columns,preview}) {
  return {id:pipeline.id,nodes:pipeline.nodes.map(node => {
    const {start,count} = node, current = start < stage && stage <= start+count;
    const activity = current ? columns[stage-1] : undefined;
    let state;
    if (preview) state = 'planned';
    else if (start >= stage) state = closed ? 'skipped' : 'queued';
    else if (!current || finished) state = 'done';
    else if (closed) state = 'closed';
    else if (activity.some(a=>a.state==='error')) state = 'error';
    else if (paused) state = 'paused';
    else state = activityOrder.find(s=>activity.some(a=>a.state===s)) || (autoAdvance ? 'handoff' : 'manual');
    return {...node,state,activity};
  })};
}

function flowBoard(flow, hosts, jobs, offline, preview = false) {
  let index = 0;
  const columns = stages(flow.steps).map((group,i) => group.map((step,k) => {
    const stepIndex = index++, host = hosts[step.host], job = flow.rounds[i]?.[k];
    const live = job && jobs.get(prefix(host) + job.id);
    // The agent the launch will run: the same rule as Octopus, including data saved before agents existed.
    const planned = step.cli ? cliTitle(step.cli) : step.studio || agentTitle(selection(host, step.profile, flow.defaults?.[step.host]).agent);
    // A terminal address can be reused. The per-job label or unique name is the identity.
    let state;
    if (job?.error) state = 'error';
    else if (live) state = live.state;
    else if (!job) state = preview ? 'planned' : flow.closed ? 'skipped' : 'queued';
    else if (i < flow.rounds.length-1) state = 'handedOff';
    else if (offline.has(host.on)) state = 'offline';
    else state = job.address ? 'closed' : 'starting';
    const editable = !step.studio && (!flow.pipeline || state==='queued');
    // Herdr names a launched agent by its runtime (omp, Node.js), so the label and then the plan come first.
    return { ...live, id:(preview ? 'draft:' : 'flow:'+flow.id+':')+stepIndex,
      edit:editable ? (preview ? {stepIndex} : {flowId:flow.id,stepIndex}) : undefined, preview, cli:Boolean(step.cli),
      state, host:host.title, name:roleName(step) || step.role, agent:live?.launched || planned || live?.program,
      stage:i+1, task:flow.task, note:step.io ? `${ioLabel(step)}\n${step.note}` : step.note, error:job?.error, path:flow.paths?.[step.host] || live?.path };
  }));
  const {id,name,task,closed,autoAdvance=false,loop=false,cycle=1,paused=false,finished=false,issue} = flow;
  const board = {id,name,title:preview && !flow.title ? name : runTitle(flow),output:runPaths(flow),
    task,closed,autoAdvance,loop,cycle,paused,finished,issue,stage:flow.rounds.length,columns,preview};
  if (flow.pipeline) board.pipeline = pipelineBoard(flow.pipeline,board);
  return board;
}

// All inputs are live Herdr snapshots. No polling, terminal screen scraping or prompt reads.
export function snapshot(hosts, history, terminals, agents, machines, draft, panes = []) {
  const configured = new Map(hosts.map((h,i) => [prefix(h),i]));
  const offline = new Set(machines.filter(m => m.layout !== 'ready').map(m=>m.name));
  const byAddress = new Map(agents.map(a => [a.address,a]));
  const byPane = new Map();
  for (const pane of panes) if (pane.terminal) byPane.set(pane.terminal,pane);
  const teams = new Map(), jobs = new Map(), independent = [], counts = {working:0,blocked:0,idle:0,done:0};
  const recorded = new Set();
  for (const flow of history) for (const round of flow.rounds) for (const job of round) {
    recorded.add(prefix(hosts[job.step.host]) + job.id);
  }
  for (const term of terminals) {
    const owner = machine(term.address), host = configured.get(owner);
    if (host === undefined || term.state !== 'live') continue;
    const agent = byAddress.get(term.address), pane = byPane.get(term.address), labels = term.labels;
    const job = labels?.['octopus.job'] || jobName.exec(term.name)?.[1];
    const match = teamName.exec(term.name);
    // Compact snapshots omit labels. Require the generated space or tab as well
    // as the name so an unrelated terminal with a similar suffix is not adopted.
    const team = labels?.['octopus.team'] || (match && (agent?.space === owner+'sp'+match[2] ||
      (pane?.tab?.slice(0,-1) === owner+'t'+match[2] && /^[0-7]$/.test(pane.tab.at(-1)))) ? match[2] : null);
    if (!agent && !term.status && !job && !team) continue;
    const node = liveNode(hosts[host],term,agent,pane);
    if (Object.hasOwn(counts,node.state)) counts[node.state]++;
    if (job && recorded.has(owner+job)) {
      jobs.set(owner+job,node);
    } else if (team) {
      const id = owner+team, role = labels?.['octopus.role'] || match?.[1];
      const project = absolute(labels?.['octopus.project']);
      const path = project || absolute(term.cwd);
      if (!teams.has(id)) teams.set(id,{id,name:node.project,host:node.host,hostIndex:host,members:[]});
      const group = teams.get(id);
      group.name ||= node.project;
      if (project || !group.path) group.path = path;
      node.id = 'team:'+id+':'+(role || node.address);
      node.role = role;
      node.name = titles.get(role) || labels?.where || node.name;
      if (role === 'manager') group.manager = node;
      else group.members.push(node);
    } else independent.push(node);
  }
  for (const group of teams.values()) {
    group.name ||= group.path?.split(/[\\/]/).filter(Boolean).at(-1) || group.host;
    for (const node of group.manager ? [group.manager,...group.members] : group.members) {
      node.path = group.path || node.path;
      if (node.role && node.path) node.edit = {host:group.hostIndex,path:node.path,role:node.role};
    }
  }
  const flows = history.map(f => flowBoard(f,hosts,jobs,offline));
  return { counts, teams:[...teams.values()], independent, flows,
    preview:draft && flowBoard(draft,hosts,jobs,offline,true) };
}
