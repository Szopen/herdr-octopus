// Profile data is stored in the desktop app. Resolve skill paths on the selected machine only.
import { selection } from './models.js';
import { customProfile, teamHeader, validRole } from './roster.js';
// The OMP command moves to the runtime adapter with the launch spec. Until then it is built here.
function modelArgs(choice) {
  if (!choice?.model || !/^[\w.-]+\/[^\s,\x00]+$/.test(choice.model)) throw new Error('Choose a provider and model from the list.');
  return ['--model',choice.model,...(choice.effort ? ['--thinking',choice.effort] : [])];
}
const ompCommand = (h,args) => h.on ? ['/usr/bin/env', 'PATH='+h.path, h.omp, ...args] : [h.omp,...args];
export const toolNames = {
  read:'Read files and URLs', grep:'Search file contents', glob:'Find files', octopus_git:'Read Git status and diffs',
  todo:'Track tasks', ask:'Ask the user a question', web_search:'Search the web', team:'Coordinate selected team members',
  lsp:'Use language server tools', edit:'Edit files', write:'Write files', bash:'Run shell commands', ast_edit:'Apply structural code edits',
};
export const risky = t => ['write','edit','bash','ast_edit','lsp'].includes(t);
export const canEdit = s => s.profile ? s.profile.tools.some(risky) : s.role === 'developer' || s.type?.access === 'write';
export const availableTools = (role, team) => role === 'opinion' ? ['todo','ask'] : Object.keys(toolNames).filter(k => k !== 'team' || (team && role === 'manager'));
export const projectKey = (host, path) => host + ':' + path.trim().replaceAll('\\','/').replace(/\/+$/,'');

export async function baseProfile(h, role, team, readTextFile, type) {
  if (!validRole({role,type})) throw new Error('Role not found.');
  if (type) return customProfile(type);
  const source = (await readTextFile(`${h.templates}/octopus-${role}.md`, {on:h.on}))?.replace(/\r\n/g,'\n');
  const template = source?.match(/^---\n([\s\S]+?)\n---\n([\s\S]+)$/);
  const system = template?.[2].trim();
  const tools = template?.[1].match(/^command: .*--tools ([\w,]+)(?:\s|$)/m)?.[1].split(',');
  if (!system || !tools) throw new Error(`${h.title} · Could not read the Octopus ${role} template.`);
  if (team && role === 'manager') tools.push('team');
  return {system, first:'', model:'', effort:'', approval:'write', tools, mode:role === 'opinion' ? 'none' : 'auto', skills:[]};
}

const discover = `const fs=require('node:fs'), path=require('node:path'), home=process.argv[1];
const list=[], seen=new Set();
function scan(dir, key, depth) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir,{withFileTypes:true})) {
    if (e.name.startsWith('.') || (!e.isDirectory() && !e.isSymbolicLink())) continue;
    const p=path.join(dir,e.name), id=key+'/'+e.name, file=path.join(p,'SKILL.md');
    if (fs.existsSync(file)) {
      const real=fs.realpathSync(file); if (seen.has(real)) continue;
      seen.add(real); list.push({id, name:e.name, file});
    } else if (depth && e.isDirectory()) scan(p,id,depth-1);
  }
}
for (const [dir,base] of [[process.cwd(),'.'], [home,'~']])
  for (const rel of (base==='~'?['.omp/agent/skills','.agents/skills','.claude/skills','.codex/skills']:['.omp/skills','.agents/skills','.claude/skills','.codex/skills'])) scan(path.join(dir,rel),base+'/'+rel,3);
console.log(JSON.stringify(list.sort((a,b)=>a.name.localeCompare(b.name))))`;
export async function catalog(h, cwd, exec) {
  const args = ['-e',discover,'--',h.home];
  const r = await (h.on
    ? exec('/usr/bin/env',[`PATH=${h.path}`,h.node,...args],{cwd,on:h.on,timeout:15000})
    : exec(h.node,args,{cwd,timeout:15000}));
  if (r.code) throw new Error(r.stderr.trim() || `${h.title} · Could not read the skill list.`);
  return JSON.parse(r.stdout);
}
export function validateProfile(p, role, team) {
  if (!p.system.trim() || p.system.length > 6000 || p.first.length > 3000) throw new Error('Role instructions must be 1 to 6,000 characters. The initial message is limited to 3,000 characters.');
  if (p.model) modelArgs(p);
  if (!['write','always-ask'].includes(p.approval)) throw new Error('Invalid approval setting.');
  if (p.mcp !== undefined && typeof p.mcp !== 'boolean') throw new Error('Invalid MCP access setting.');
  const allowed = availableTools(role,team);
  if (!p.tools.length || p.tools.some(k=>!allowed.includes(k))) throw new Error('Select at least one tool available to this role.');
  if (!['auto','none','pick'].includes(p.mode) || (role === 'opinion' && p.mode !== 'none')) throw new Error('Invalid skill setting for this role.');
  if (p.mode === 'pick' && (!p.skills.length || !p.tools.includes('read'))) throw new Error('Select at least one skill and allow the read tool.');
}
export async function agentCommand(h, cwd, role, profile, exec, {teamId,project,type,members,parallel} = {}) {
  validateProfile(profile,role,Boolean(teamId));
  const dir = h.home + '/.herdr/octopus';
  const hasTeamTool = profile.tools.includes('team');
  const manage = hasTeamTool && members.length>1;
  const tools = hasTeamTool && !manage ? profile.tools.filter(t=>t!=='team') : profile.tools;
  if (!tools.length) throw new Error('A manager without peers needs at least one tool other than team.');
  const args = ['--no-extensions','-e',dir + '/bridge.ts'];
  if (profile.mcp ?? h.mcp) args.push(parallel ? '--octopus-mcp=read' : '--octopus-mcp=all');
  if (manage) args.push('-e',dir + '/team.ts');
  if (!tools.includes('lsp')) args.push('--no-lsp');
  if (role === 'opinion') args.push('--no-context-files','--no-rules');
  args.push(...modelArgs(selection(h,profile,project)));
  if (profile.mode !== 'auto') args.push('--no-skills');
  if (profile.mode === 'pick') {
    const files = new Map((await catalog(h,cwd,exec)).map(s=>[s.id,s.file]));
    for (const id of profile.skills) {
      if (!files.has(id)) throw new Error(`${h.title} · Skill not found: ${id}. Choose it again in the agent’s profile.`);
      args.push('--skill',files.get(id));
    }
  }
  const lead = manage ? teamHeader(teamId,members) : '';
  const duty = type ? `Custom role: ${type.title}\nResponsibilities: ${type.brief}\n` : '';
  const boundary = teamId ? 'Work only with this project team on this machine. Wait if no task is assigned.' : 'Work only on this flow step. Do not start other agents. End with a concise handoff.';
  args.push('--approval-mode',profile.approval,'--tools',tools.join(','),'--append-system-prompt',
    lead + duty + 'Role instructions:\n' + profile.system + '\n' + boundary + ' Preserve others’ changes, respect approvals, and do not share secrets. Reply in the user’s language.');
  return ompCommand(h,args);
}
