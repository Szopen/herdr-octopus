export const presets = [
  { role:'manager', key:'manager', title:'Agent Manager', brief:'Defines scope and acceptance criteria, and coordinates the team.' },
  { role:'designer', key:'designer', title:'Designer', brief:'Designs user experiences, game systems, and visual direction.' },
  { role:'developer', key:'developer', title:'Developer', brief:'Implements and tests approved changes.' },
  { role:'reviewer', key:'reviewer', title:'Reviewer', brief:'Reviews changes for correctness and regression risk.' },
  { role:'plan', key:'plan', title:'Planner', brief:'Maps the code, identifies dependencies, and proposes an implementation plan.' },
  { role:'test', key:'test', title:'Test Designer', brief:'Designs verification coverage, edge cases, and test scenarios.' },
  { role:'opinion', key:'opinion', title:'Second Opinion', brief:'Provides independent analysis of supplied text without opening the project.' },
];
const builtin = new Map(presets.map(m=>[m.role,m]));
const customId = /^(storyteller|r[a-f0-9]{10})$/;
const validTitle = title => typeof title==='string' && title.length<=32 && Boolean(title.trim()) && !/[\x00-\x1f<>/\\:]/.test(title);
const validBrief = brief => typeof brief==='string' && brief.length<=1800 && Boolean(brief.trim());
const validAccess = access => access==='read' || access==='write';
export const defaultTeam = ['manager','designer','developer','reviewer'];
export const initialTypes = [{
  id:'storyteller', title:'Storyteller', access:'write',
  brief:'Own the game’s story, character voices, dialogue, quest narrative, and player-facing text. Keep the world and characters consistent. Review the existing design documents and localization structure. Write UI, tutorial, error, and reward copy for the context and length limits. Preserve variables, placeholders, translation keys, and formatting. Edit only the relevant text and localization files when explicitly asked. Do not change code, gameplay, or scenes. Do not present proposed narrative decisions as approved.',
}];
export const roleName = s => s.type?.title || builtin.get(s.role)?.title;
export const validRole = s => s.type
  ? s.type.id===s.role && customId.test(s.role) && validTitle(s.type.title) && validBrief(s.type.brief) && validAccess(s.type.access)
  : builtin.has(s.role);
export const asMember = type => ({role:type.id,key:type.id,title:type.title,brief:type.brief,type});
export function roleDraft(data, types) {
  const title=data.title.trim().replace(/\s+/g,' '), brief=data.brief.trim();
  if (!customId.test(data.id)) throw new Error('Invalid custom role ID.');
  if (!validTitle(title)) throw new Error('Enter a role name between 1 and 32 characters without angle brackets, slashes, or colons.');
  if (!validBrief(brief)) throw new Error('Enter a role description between 1 and 1,800 characters.');
  const lower=title.toLowerCase();
  if (presets.some(m=>m.title.toLowerCase()===lower || m.role===lower) || types.some(t=>t.id!==data.id && t.title.toLowerCase()===lower)) throw new Error('That role name is already in use.');
  if (!validAccess(data.access)) throw new Error('Choose the role’s default tool access.');
  return {id:data.id,title,brief,access:data.access};
}
export function roster(ids,types) {
  if (!ids.length || ids.length>8 || new Set(ids).size!==ids.length) throw new Error('Choose 1 to 8 distinct roles for the team.');
  return ids.map(id=>{
    const preset=builtin.get(id);
    if (preset && id!=='opinion') return preset;
    const type=types.find(t=>t.id===id);
    if (!type || !validRole({role:id,type})) throw new Error('The roster contains an unavailable team role. Edit the roster to continue.');
    return asMember(type);
  });
}
export function customProfile(type) {
  return {
    system:'Read the project instructions and work within your responsibilities. Separate verified results from recommendations. Do not modify files, commit, or push unless explicitly asked. If no task has been assigned, wait. Reply in the user’s language.',
    first:'',model:'',effort:'',approval:'write',mode:'auto',skills:[],
    tools:['read','grep','glob','octopus_git','todo','ask',...(type.access==='write'?['edit','write']:[])],
  };
}
export function teamHeader(id, members) {
  const peers=members.filter(m=>m.role!=='manager');
  const addresses=Object.fromEntries(peers.map(m=>[m.key,m.title]));
  const guide=peers.map(m=>`${m.key} (${m.title}): ${m.brief.replace(/\s+/g,' ').slice(0,240)}`).join('\n');
  return `OCTOPUS_TEAM=${id}\nOCTOPUS_MEMBERS=${JSON.stringify(addresses)}\nThis is the complete roster. Delegate only to relevant members listed here, using their keys in the team tool.\n${guide}\nCall status before send, then wait and read the result. Do not assign concurrent changes to the same files.\n`;
}
