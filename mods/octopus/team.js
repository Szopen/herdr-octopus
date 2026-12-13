import { hosts, step, folder, preflight } from './flow.js';
import { projects as favorites } from './hosts.js';
import { agentCommand, baseProfile } from './profiles.js';

export const teamSteps = () => [
  step(0,'manager','Break down the task and clarify responsibilities and acceptance criteria.'),
  step(0,'designer','Propose an implementable design within the approved scope.'),
  step(0,'developer','Implement and test only the approved design.'),
  step(0,'reviewer','Compare the actual changes with the acceptance criteria.'),
];
export const projects = favorites.map(p => ({ ...p, paths: { [p.host]: p.path }, steps:teamSteps().map(s => ({ ...s, host:p.host })) }));

const signature = members => JSON.stringify(members.map(m => [m.key,m.title]));
export async function teamArgs(host, cwd, id, member, profile, exec, project, members) {
  const h = hosts[host];
  const cmd = await agentCommand(h,cwd,member.role,profile,exec,{teamId:id,project,type:member.type,members});
  if (profile.first) cmd.push('Initial task:\n' + profile.first);
  return ['run','--bg','--json','--no-parent','--cwd',cwd, ...(h.on ? ['--on',h.on] : []), '--name',member.key + '-' + id,
    '--label', 'herdr.space=sp' + id, '--label', 'herdr.tab=t' + id + members.indexOf(member),
    '--label','octopus.team=' + id, '--label','octopus.role=' + member.key, '--label','octopus.roster='+signature(members), '--label','where=' + member.title,
    '--', ...cmd];
}

export function teamTerminals(host, path, live) {
  const prefix = hosts[host].on ? hosts[host].on + '/' : '';
  const cwd = path.trim().replaceAll('\\','/').replace(/\/+$/,'');
  return live.filter(t => t.state === 'live' && (t.labels?.['octopus.team'] || /^[a-z][a-z0-9]{0,10}-[a-f0-9]{20}$/.test(t.name)) &&
    t.address.slice(0,t.address.lastIndexOf('/') + 1) === prefix && t.cwd?.replaceAll('\\','/').replace(/\/+$/, '') === cwd);
}

export async function openTeam(host, paths, live, newId, exec, readTextFile, profiles, project, members, approve) {
  if (!hosts[host]) throw new Error('Choose one machine for the team.');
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
  if (missing.length) {
    const initial = missing.filter(m => profiles[m.role]?.first);
    if (initial.length && !approve(initial)) return null;
    await preflight(missing.map(m => ({...step(host,m.role),type:m.type,profile:profiles[m.role]})), paths, exec, {[host]:project}, true);
    // A manager with an initial assignment must not dispatch before its peers exist.
    const manager=missing.findIndex(m=>m.role==='manager');
    if (profiles.manager?.first && manager>=0) missing.push(...missing.splice(manager,1));
    const commands = await Promise.all(missing.map(async m => {
      const profile = profiles[m.role] || await baseProfile(h,m.role,true,readTextFile,m.type);
      return teamArgs(host,cwd,id,m,profile,exec,project,members);
    }));
    for (const cmd of commands) {
      const result = await exec(hosts[0].hc,cmd,{timeout:30000});
      if (result.code || JSON.parse(result.stdout).state !== 'live') throw new Error(result.stderr || 'A team member failed to start. Check the terminal.');
    }
  }
  return { space, name: cwd.split('/').filter(Boolean).pop() || cwd, tabs: members.map((m,i) => ({id:prefix + 't' + id + i, name:m.title})) };
}
