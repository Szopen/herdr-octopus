import { hosts, step, folder, preflight, validate } from './flow.js';
import { projects as favorites } from './hosts.js';
import { agentCommand, baseProfile } from './profiles.js';
import { roster } from './roster.js';
import { cliCommand } from './external.js';

export const teamSteps = () => [
  step(0,'manager','Break down the task and clarify responsibilities and acceptance criteria.'),
  step(0,'designer','Propose an implementable design within the approved scope.'),
  step(0,'developer','Implement and test only the approved design.'),
  step(0,'reviewer','Compare the actual changes with the acceptance criteria.'),
];
export const projects = favorites.map(p => ({ ...p, team:true, paths: { [p.host]: p.path }, steps:teamSteps().map(s => ({ ...s, host:p.host })) }));

export const canDelegate = (members, profiles) => members.length > 1 && members.some(m=>m.role==='manager') &&
  (!profiles.manager || profiles.manager.tools.includes('team'));

// Copy, never mutate, the flow. Notes are responsibilities, not automatic tasks.
export async function projectTeam(host, steps, types, readTextFile) {
  if (!hosts[host]) throw new Error('Select one machine for the team.');
  if (steps.some(s=>s.cli || s.io || s.studio)) throw new Error('Keep this as a staged flow: converting it to a team would discard CLI settings or file handoffs.');
  const ids = steps.map(s=>s.role);
  const members = roster(ids,types);
  if (!ids.includes('manager') || ids.length<2) throw new Error('Include an Agent Manager and at least one teammate.');
  const profiles = {};
  for (const [index, member] of members.entries()) {
    const s = steps[index];
    if (s.type && (member.title!==s.type.title || member.brief!==s.type.brief)) throw new Error('A custom role differs from its library copy. Review the role before importing.');
    const p = s.profile || await baseProfile(hosts[host],s.role,false,readTextFile,s.type);
    const tools = s.role==='manager' ? [...p.tools,'team'] : p.tools;
    const system = s.note ? `${p.system}\nProject responsibility: ${s.note}` : p.system;
    profiles[s.role] = {...p,system,tools};
  }
  validate(steps.map(s=>({...s,host,parallel:false,profile:profiles[s.role]})),true);
  return {ids,profiles};
}

// An external binding changes both the program and the manager's description of the peer.
const signature = members => JSON.stringify(members.map(m => m.external ? [m.key,m.title,m.external.revision] : [m.key,m.title]));
// launch: differs on every openTeam call. prepare replaces the folder of a session ID it is given again,
// and a member whose terminal looked closed may still be using its files.
export async function teamArgs(host, cwd, id, member, profile, exec, project, members, launch, goal = '') {
  const h = hosts[host], index = members.indexOf(member), prefix = 's' + id + index;
  const session = prefix + launch.slice(prefix.length - 40);
  const external=member.external;
  const command = external ? {
    agent:external.name, session,
    argv:await cliCommand(h,cwd,external,`You are the ${member.title} in an Octopus team. ${member.brief}\nAcknowledge readiness only. Wait for an assignment from the manager or user before doing any work.`,exec),
  } : await agentCommand(h,cwd,member.role,profile,exec,{teamId:id,project,type:member.type,members,session});
  const task = external ? [] : [profile.first && 'Initial task:\n'+profile.first, member.role==='manager' && goal && 'Team goal:\n'+goal].filter(Boolean);
  return ['run','--bg','--json','--no-parent','--cwd',cwd, ...(h.on ? ['--on',h.on] : []), '--name',member.key + '-' + id,
    '--label', 'herdr.space=sp' + id, '--label', 'herdr.tab=t' + id + index,
    '--label','octopus.team=' + id, '--label','octopus.role=' + member.key, '--label','octopus.roster='+signature(members),
    '--label','octopus.project=' + cwd,
    '--label','octopus.agent=' + command.agent, '--label','octopus.session=' + command.session, '--label','where=' + member.title,
    ...(member.role==='manager' ? ['--label','octopus.dispatch='+(canDelegate(members,{manager:profile})?'on':'off')] : []),
    '--', ...command.argv, ...(task.length ? [...command.promptArgs, task.join('\n\n')] : [])];
}

export function teamTerminals(host, path, live) {
  const prefix = hosts[host].on ? hosts[host].on + '/' : '';
  const cwd = path.trim().replaceAll('\\','/').replace(/\/+$/,'');
  return live.filter(t => t.state === 'live' && (t.labels?.['octopus.team'] || /^[a-z][a-z0-9]{0,10}-[a-f0-9]{20}$/.test(t.name)) &&
    t.address.slice(0,t.address.lastIndexOf('/') + 1) === prefix && t.cwd?.replaceAll('\\','/').replace(/\/+$/, '') === cwd);
}

export async function openTeam(host, paths, live, newId, exec, readTextFile, profiles, project, members, approve, goal = '') {
  if (!hosts[host]) throw new Error('Choose one machine for the team.');
  if (profiles.manager?.external) throw new Error('The manager requires a managed agent with the team tool.');
  members=members.map(m=>{
    const external=profiles[m.role]?.external;
    if (!external) return m;
    if (!external.revision) throw new Error(`Reassign the CLI agent for ${m.title}.`);
    return {...m,external,brief:`${external.name} (external CLI): ${m.brief}`};
  });
  if (goal && !canDelegate(members,profiles)) throw new Error('Select a manager with the team tool and at least one teammate.');
  if (goal.length>4000) throw new Error('Keep the team goal under 4,001 characters.');
  const cwd = folder(step(host,'manager'), paths).replaceAll('\\','/');
  const h = hosts[host], prefix = h.on ? h.on + '/' : '';
  const candidates = teamTerminals(host,cwd,live);
  const existing = (await Promise.all(candidates.map(async t => {
    if (t.labels?.['octopus.team']) return t;
    const detail = await exec(hosts[0].hc,['get',t.address,'--json'],{timeout:10000});
    if (detail.code) throw new Error(detail.stderr);
    return JSON.parse(detail.stdout);
  }))).filter(t => t.labels?.['octopus.team'] && t.state === 'live');
  // A running manager has a fixed tool schema. Never graft a new roster onto it.
  const layout = signature(members);
  const matching = existing.filter(t=>t.labels['octopus.roster']===layout);
  if (existing.length && !matching.length) throw new Error('The open team has different roles. Choose + New team to use this roster.');
  const id = matching.at(-1)?.labels['octopus.team'] || newId.padStart(20,'0');
  const missing = members.filter(m => !matching.some(t => t.labels['octopus.team'] === id && t.labels['octopus.role'] === m.key));
  const space = prefix + 'sp' + id;
  const managerTerminal = matching.find(t => t.labels['octopus.team']===id && t.labels['octopus.role']==='manager');
  if (goal && managerTerminal && managerTerminal.labels['octopus.dispatch']!=='on') throw new Error('This manager was not started with team dispatch. Choose + New team.');
  if (missing.length) {
    const initial = missing.filter(m => m.external || profiles[m.role]?.first);
    if (initial.length && !approve(initial)) return null;
    const managed=missing.filter(m=>!m.external);
    if (managed.length) await preflight(managed.map(m => ({...step(host,m.role),type:m.type,profile:profiles[m.role]})), paths, exec, {[host]:project}, true);
    // A manager with an initial assignment must not dispatch before its peers exist.
    const manager=missing.findIndex(m=>m.role==='manager');
    if ((goal || profiles.manager?.first) && manager>=0) missing.push(...missing.splice(manager,1));
    const commands = await Promise.all(missing.map(async m => {
      const profile = profiles[m.role] || await baseProfile(h,m.role,true,readTextFile,m.type);
      return teamArgs(host,cwd,id,m,profile,exec,project,members,newId,goal);
    }));
    for (const cmd of commands) {
      const result = await exec(hosts[0].hc,cmd,{timeout:30000});
      if (result.code || JSON.parse(result.stdout).state !== 'live') throw new Error(result.stderr || 'A team member failed to start. Check the terminal.');
    }
  }
  if (goal && managerTerminal) {
    const detail = await exec(hosts[0].hc,['get',managerTerminal.address,'--json'],{timeout:10000});
    if (detail.code) throw new Error(detail.stderr);
    const t = JSON.parse(detail.stdout);
    if (t.state!=='live' || t.address!==managerTerminal.address || t.labels?.['octopus.team']!==id ||
        t.labels['octopus.role']!=='manager' || t.labels['octopus.dispatch']!=='on' || !['idle','done'].includes(t.status?.state)) {
      throw new Error('Manager unavailable or busy. Check its terminal. No goal sent.');
    }
    const guard = t.status.state==='idle' ? ['--if','idle'] : [];
    const result = await exec(hosts[0].hc,['send','--json',...guard,t.address,'Team goal:\n'+goal],{timeout:70000});
    if (result.code) throw new Error('Delivery unconfirmed. Check the manager tab before retrying.');
  }
  return { space, name: cwd.split('/').filter(Boolean).pop() || cwd, tabs: members.map((m,i) => ({id:prefix + 't' + id + i, name:m.title})) };
}
