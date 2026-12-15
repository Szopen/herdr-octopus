import { agentTitle } from './agents.js';
import { selection } from './models.js';
import { presets, roleName } from './roster.js';
import { stages } from './stages.js';

const titles = new Map(presets.map(p => [p.key,p.title]));
const machine = address => address.slice(0, address.lastIndexOf('/') + 1);
const prefix = host => host.on ? host.on + '/' : '';
const teamName = /^([a-z][a-z0-9]{0,10})-([a-f0-9]{20})$/;
const jobName = /^oct-([a-z0-9]{8,32})$/;

function liveNode(host, term, agent) {
  const tab = agent?.tab_name !== String(agent?.tab_index) ? agent?.tab_name : null;
  const name = agent?.pane_name || tab || agent?.program?.name || term.program?.name || term.name || term.address;
  const label = term.labels?.['octopus.agent'], launched = label ? agentTitle(label) : null;
  const program = agent?.program?.name || term.program?.name;
  return {
    address:term.address, name, host:host.title, project:agent?.space_name,
    // Octopus labels its own launches; anything else is named by Herdr's program table.
    // A flow step without its label shows the planned agent before the program name (see flowBoard).
    agent:launched || program, launched, program,
    state:agent?.status || term.status || 'starting', turn:term.turn,
    detail:agent?.title || term.title || '',
  };
}

function flowBoard(flow, hosts, jobs, offline, preview = false) {
  const columns = stages(flow.steps).map((group,i) => group.map((step,k) => {
    const host = hosts[step.host], job = flow.rounds[i]?.[k];
    const live = job && jobs.get(prefix(host) + job.id);
    // The agent the launch will run: the same rule as Octopus, including data saved before agents existed.
    const planned = selection(host, step.profile, flow.defaults?.[step.host]).agent;
    // A terminal address can be reused. The per-job label or unique name is the identity.
    let state;
    if (job?.error) state = 'error';
    else if (live) state = live.state;
    else if (!job) state = preview ? 'planned' : flow.closed ? 'skipped' : 'queued';
    else if (i < flow.rounds.length-1) state = 'handedOff';
    else if (offline.has(host.on)) state = 'offline';
    else state = job.address ? 'closed' : 'starting';
    // Herdr names a launched agent by its runtime (omp, Node.js), so the label and then the plan come first.
    return { ...live, state, host:host.title, name:roleName(step), agent:live?.launched || (planned && agentTitle(planned)) || live?.program,
      detail:job?.error || step.note || live?.detail || '' };
  }));
  return { id:flow.id, name:flow.name, task:flow.task, closed:flow.closed, stage:flow.rounds.length, columns, preview };
}

// All inputs are live Herdr snapshots. No polling, terminal screen scraping or prompt reads.
export function snapshot(hosts, history, terminals, agents, machines, draft) {
  const configured = new Map(hosts.map(h => [prefix(h),h]));
  const offline = new Set(machines.filter(m => m.layout !== 'ready').map(m=>m.name));
  const byAddress = new Map(agents.map(a => [a.address,a]));
  const teams = new Map(), jobs = new Map(), independent = [], counts = {working:0,blocked:0,idle:0,done:0};
  const recorded = new Set();
  for (const flow of history) for (const round of flow.rounds) for (const job of round) {
    recorded.add(prefix(hosts[job.step.host]) + job.id);
  }
  for (const term of terminals) {
    const owner = machine(term.address), host = configured.get(owner);
    if (!host || term.state !== 'live') continue;
    const agent = byAddress.get(term.address);
    const job = term.labels?.['octopus.job'] || jobName.exec(term.name)?.[1];
    const match = teamName.exec(term.name);
    // Compact core snapshots omit labels. Match the generated team space as well
    // as the name so an unrelated terminal with a similar suffix is not adopted.
    const team = term.labels?.['octopus.team'] || (match && agent?.space === owner+'sp'+match[2] ? match[2] : null);
    if (!agent && !term.status && !job && !team) continue;
    const node = liveNode(host,term,agent);
    if (Object.hasOwn(counts,node.state)) counts[node.state]++;
    if (job && recorded.has(owner+job)) {
      jobs.set(owner+job,node);
    } else if (team) {
      const id = owner+team, role = term.labels?.['octopus.role'] || match?.[1];
      if (!teams.has(id)) teams.set(id,{id,name:node.project || host.title,host:host.title,members:[]});
      const group = teams.get(id);
      node.name = titles.get(role) || term.labels?.where || node.name;
      if (role === 'manager') group.manager = node;
      else group.members.push(node);
    } else independent.push(node);
  }
  const flows = history.map(f => flowBoard(f,hosts,jobs,offline));
  return { counts, teams:[...teams.values()], independent, flows,
    preview:draft && flowBoard(draft,hosts,jobs,offline,true) };
}
