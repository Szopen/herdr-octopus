// Profile data is stored in the desktop app. Resolve skill paths on the selected machine only.
import { agentOf, validModel } from './agents.js';
import { bare, callRuntime, selection } from './models.js';
import { roles } from './roles.js';
import { customProfile, roleName, teamGuide, validRole } from './roster.js';
export const toolNames = {
  read:'Read files and URLs', grep:'Search file contents', glob:'Find files', octopus_git:'Read Git status and diffs',
  todo:'Track tasks', ask:'Ask the user a question', web_search:'Search the web', team:'Coordinate selected team members',
  lsp:'Use language server tools', edit:'Edit files', write:'Write files', bash:'Run shell commands', ast_edit:'Apply structural code edits',
};
export const risky = t => ['write','edit','bash','ast_edit','lsp'].includes(t);
export const canEdit = s => Boolean(s.cli) || (s.profile ? s.profile.tools.some(risky) : s.role === 'developer' || s.type?.access === 'write');
export const availableTools = (role, team, agent = 'omp') => role === 'opinion' ? ['todo','ask'] : agentOf(agent).tools.filter(k => k !== 'team' || (team && role === 'manager'));
export const projectKey = (host, path) => host + ':' + path.trim().replaceAll('\\','/').replace(/\/+$/,'');

export async function baseProfile(h, role, team, readTextFile, type) {
  if (!validRole({role,type})) throw new Error('Role not found.');
  if (type) return customProfile(type);
  const tools = [...roles[role].tools, ...(team && role === 'manager' ? ['team'] : [])];
  return {system:roles[role].system, first:'', agent:'', model:'', effort:'', approval:'write', tools, mode:role === 'opinion' ? 'none' : 'auto', skills:[]};
}
export const hubSkill = id => id.startsWith('~/.skills-manager/skills/');
export const skillName = id => id.slice(id.lastIndexOf('/')+1);
export async function catalog(h, cwd, exec, { hub = false, assigned = [] } = {}) {
  return callRuntime(h, cwd, exec, ['skills', ...(hub ? ['--hub'] : []), ...(assigned.length ? ['--assigned',JSON.stringify(assigned)] : [])]);
}
// The skills a launch sends. Before agents existed the editor kept the list when "Automatic" was
// chosen and the launch ignored it, so a profile without an agent field sends only a "pick" list.
const chosenSkills = p => p.mode === 'none' || (p.agent === undefined && p.mode !== 'pick') ? [] : p.skills;
// Never weaken a profile silently: a setting the agent cannot enforce is an error.
// agent: the one selection() resolves for the launch. A profile's agent without a model is not it.
// h: the machine, whose MCP default applies when the profile does not choose.
export function validateProfile(p, role, team, agent = p.agent || 'omp', h = null) {
  const id = agent, a = agentOf(id);
  if (!p.system.trim() || p.system.length > 6000 || p.first.length > 3000) throw new Error('Role instructions must be 1 to 6,000 characters. The initial message is limited to 3,000 characters.');
  if (p.model && !validModel(id,p.model)) throw new Error(a.openModels ? 'Choose a model or enter its exact ID.' : 'Choose a provider and model from the list.');
  if (!['write','always-ask'].includes(p.approval)) throw new Error('Invalid approval setting.');
  if (!a.approvals.includes(p.approval)) throw new Error(`${a.title} cannot ask for approval on every tool.`);
  if (p.mcp !== undefined && typeof p.mcp !== 'boolean') throw new Error('Invalid MCP access setting.');
  if (p.mcp && !a.mcp.includes('all')) throw new Error(`${a.title} cannot use MCP servers. Switch MCP access off.`);
  // The runtime refuses this at launch; say it when the profile is saved or the flow is checked.
  if (p.approval === 'always-ask' && (p.mcp ?? h?.mcp) && !a.askCoversMcp) {
    throw new Error(`${a.title} cannot ask for approval on tools from your own MCP servers. Switch MCP access off or choose approval for writes.`);
  }
  const allowed = availableTools(role,team,id), bad = p.tools.find(k=>!allowed.includes(k));
  if (bad && toolNames[bad] && !a.tools.includes(bad)) throw new Error(`${a.title} has no ${bad} tool.`);
  if (!p.tools.length || bad) throw new Error('Select at least one tool available to this role.');
  if (!['auto','none','pick'].includes(p.mode) || (role === 'opinion' && p.mode !== 'none')) throw new Error('Invalid skill setting for this role.');
  if (!a.skills.includes(p.mode)) throw new Error(`${a.title} cannot load only selected skills. Use discovery or switch skills off.`);
  const skills = chosenSkills(p);
  if (p.mode === 'pick' && !skills.length) throw new Error('Assign at least one skill or switch skills off.');
  if (skills.length && !p.tools.includes('read')) throw new Error('To load assigned skills, allow the read tool on the Tools page.');
  if (a.skillsByName && skills.length > 1) {
    const names = new Set();
    for (const skill of skills) {
      const name = skillName(skill), key = name.toLowerCase();
      if (names.has(key)) throw new Error(`Two selected skills are both named ${name}.`);
      names.add(key);
    }
  }
}
export const approvalNames = {write:'Writes and custom tools', 'always-ask':'Every tool'};
export const modeNames = {auto:'Discovery', pick:'Selected only', none:'Off'};
// The editor's working copy; the stored profile is never changed. Before agents existed the editor kept a
// skill list that the launch ignored (see chosenSkills). Saving writes agent '', which would send it.
export function openProfile(p) {
  const ignored = p.mode === 'none' || (p.agent === undefined && p.mode !== 'pick');
  return {...p, tools:[...(p.tools || [])], skills:ignored ? [] : [...(p.skills || [])]};
}
// What the editor shows for an agent: the working copy fitted to it, never weakened. A tool the agent lacks
// is left out, which is stricter, and named in hidden. An approval or skill setting it lacks is cleared, never
// replaced, and named in choose until the person picks one of the agent's own.
export function fitProfile(p, agent) {
  const a = agentOf(agent);
  const approval = a.approvals.includes(p.approval) ? p.approval : null, mode = a.skills.includes(p.mode) ? p.mode : null;
  return {profile:{...p, tools:p.tools.filter(k => a.tools.includes(k)), approval, mode},
    hidden:p.tools.filter(k => !a.tools.includes(k)), choose:[...(approval ? [] : ['approval']), ...(mode ? [] : ['mode'])]};
}
// Names a setting of p that the agent does not have, so the person chooses one of its own.
export function chooseAgain(p, agent, setting) {
  const {title} = agentOf(agent);
  return setting === 'approval' ? `Choose an approval setting: ${title} has no “${approvalNames[p.approval] || p.approval}” option.` :
    `Choose a skill setting: ${title} has no “${modeNames[p.mode] || p.mode}” option.`;
}
// The profile the editor saves for the agent: the fitted copy with fields from the other pages.
export function fitForSave(p, agent, fields) {
  const fit = fitProfile(p,agent);
  if (fit.choose.length) throw new Error(fit.choose.map(setting => chooseAgain(p,agent,setting)).join(' '));
  const out = {...fit.profile, ...fields};
  return {...out, skills:out.mode === 'none' ? [] : out.skills};
}
// For OMP the adapter adds the roster lines, so the final prompt is unchanged.
export function buildSpec(h, cwd, role, profile, {teamId,project,type,members = [],parallel,job,session} = {}) {
  const choice = selection(h,profile,project), a = agentOf(choice.agent);
  validateProfile(profile,role,Boolean(teamId),choice.agent,h);
  if (!validModel(choice.agent,choice.model || '')) throw new Error('Select a model before starting an agent.');
  const peers = members.filter(m=>m.role!=='manager');
  const manage = profile.tools.includes('team') && peers.length>0;
  const tools = manage ? profile.tools : profile.tools.filter(t=>t!=='team');
  if (!tools.length) throw new Error('A manager without peers needs at least one tool other than team.');
  const duty = type ? `Custom role: ${type.title}\nResponsibilities: ${type.brief}\n` : '';
  const boundary = teamId ? 'Work only with this project team on this machine. Wait if no task is assigned.' : 'Work only on this flow step. Do not start other agents. End with a concise handoff.';
  // Parallel stages allow only read-only MCP tools. An agent that cannot filter them gets none.
  const mcp = (profile.mcp ?? h.mcp) ? (parallel ? 'read' : 'all') : 'off';
  return {session, agent:choice.agent, model:choice.model, effort:choice.effort || '', cwd, role,
    system:(manage ? teamGuide(members) : '') + duty + 'Role instructions:\n' + profile.system + '\n' + boundary + ' Preserve others’ changes, respect approvals, and do not share secrets. Reply in the user’s language.',
    tools, approval:profile.approval, mcp:a.mcp.includes(mcp) ? mcp : 'off',
    skills:{mode:profile.mode, ids:chosenSkills(profile)}, context:role !== 'opinion', job:job || null,
    team:manage ? {id:teamId, members:Object.fromEntries(peers.map(m=>[m.key,m.title]))} : null};
}
// A parallel step allows only read-only MCP tools, so an agent that cannot filter them gets none.
// Stricter than asked, so it runs, but the person is told.
export const parallelMcpOff = (h, profile, agent, parallel) => Boolean(parallel && (profile.mcp ?? h.mcp) && !agentOf(agent).mcp.includes('read'));
// notes: sentences about stricter settings the launch uses in place of the profile's.
// In a team, the error names the member whose profile failed.
export async function agentCommand(h, cwd, role, profile, exec, opts) {
  try {
    const spec = buildSpec(h,cwd,role,profile,opts);
    const {argv, promptArgs} = await callRuntime(h,cwd,exec,['prepare',JSON.stringify(spec)]);
    const notes = parallelMcpOff(h,profile,spec.agent,opts?.parallel) ? [`MCP is off for this parallel step: ${agentOf(spec.agent).title} cannot limit your MCP servers to read-only tools.`] : [];
    return {argv, promptArgs, agent:spec.agent, session:spec.session, notes};
  } catch (err) { throw new Error(`${h.title} · ${roleName({role,type:opts?.type}) || role}: ${bare(h,err)}`); }
}
