import { agentIds, agentOf, agentTitle, validEffort, validModel } from './agents.js';

export function defaultModel(h) {
  return { agent:h.agent, model:h.model, effort:h.effort };
}
// Projects and profiles saved before agents existed have no agent field. They were OMP selections.
const legacy = (h, s) => s && s.agent === undefined ? {...s, agent:h.agents?.omp ? 'omp' : h.agent} : s;
export function selection(h, profile, project) {
  const inherited = legacy(h,project) || defaultModel(h), p = legacy(h,profile);
  return p?.model ? {agent:p.agent || inherited.agent,model:p.model,effort:p.effort || ''} :
    {agent:inherited.agent,model:inherited.model,effort:p?.effort || inherited.effort};
}
export function modelTitle({model,effort},compact=false) {
  const id = model.slice(model.lastIndexOf('/')+1).replace(/^gpt-/i,compact?'':'GPT ').replace(/-([a-z])/g,(_,c)=>' '+c.toUpperCase());
  return id + (effort ? ' · '+effort : '');
}
// "<agent> · <model> · <effort>" for buttons, cards and rows. An agent whose model list is open (Claude Code)
// shows an alias capitalised and an exact ID as typed; a catalog ID is shortened by modelTitle.
export function choiceTitle(choice, compact = false) {
  const {agent, model, effort} = choice;
  if (!model) return agentTitle(agent) + ' · No model';
  if (!agentIds.includes(agent) || !agentOf(agent).openModels) return agentTitle(agent) + ' · ' + modelTitle(choice,compact);
  return agentTitle(agent) + ' · ' + (/^[a-z]+$/.test(model) ? model[0].toUpperCase() + model.slice(1) : model) + (effort ? ' · '+effort : '');
}
// The choice an exact model ID typed in the picker gives: the listed model, or on an open list any well-formed
// ID. The effort carries over when the model offers it.
export function typedChoice(catalog, agent, id, effort = '') {
  const listed = catalog?.list.find(m=>m.id===id);
  if (listed) return {agent,model:listed.id,effort:(listed.efforts || []).includes(effort) ? effort : ''};
  if (!catalog?.open || !agentIds.includes(agent) || !validModel(agent,id)) throw new Error(`Enter a valid ${agentTitle(agent)} model ID.`);
  return {agent,model:id,effort:(agentOf(agent).efforts || []).includes(effort) ? effort : ''};
}
// Of overlapping loads only the latest may show its result: each call starts a load and returns its check.
export function latestOnly() {
  let last = 0;
  return () => { const mine = ++last; return () => mine === last; };
}
export function runtimeCall(h, ...args) {
  const call = [h.node, h.home + '/.herdr/octopus/agent.mjs', ...args];
  return h.on ? ['/usr/bin/env', ['PATH='+h.path, ...call]] : [call[0], call.slice(1)];
}
// A failure names its machine once: a caller that adds context after the machine drops this prefix first.
export const bare = (h, err) => { const m = String(err?.message || err), own = h.title + ' · '; return m.startsWith(own) ? m.slice(own.length) : m; };
// Herdr's exec rejects on a timeout, a missing folder or an unreachable machine.
export async function callRuntime(h, cwd, exec, args, timeout = 20000) {
  const [bin, argv] = runtimeCall(h, ...args);
  const broken = reason => new Error(`${h.title} · Could not run the Octopus runtime: ${String(reason).trim().replace(/\.+$/,'')}. Run the Octopus installer again.`);
  let r;
  try { r = await exec(bin, argv, {on:h.on, cwd, timeout}); } catch (e) { throw broken(e?.message || e); }
  if (r.code) throw new Error(`${h.title} · ${(r.stderr || '').trim() || 'The Octopus runtime failed. Run the Octopus installer again.'}`);
  if (!(r.stdout || '').trim()) throw broken('no output');
  try { return JSON.parse(r.stdout); } catch { throw broken('unexpected output'); }
}
// The adapter reports an empty catalog, as OMP's sign-in message did before.
export async function listModels(h, agent, cwd, exec) {
  return callRuntime(h, cwd, exec, ['models', agent]);
}
// Resolve the exact model ID on the target, never a provider alias or the first match.
// An open catalog lists aliases only, so a well-formed exact ID is accepted there.
export function requireModel(h, catalog, choice) {
  const m = catalog.list.find(m=>m.id===choice.model);
  if (!m && !(catalog.open && validModel(choice.agent,choice.model))) throw new Error(`${h.title} · ${choice.model} is unavailable. Select another model.`);
  if (!validEffort(choice.agent,choice.effort || '',m?.efforts)) {
    throw new Error(`${h.title} · ${m?.name || choice.model} does not support ${choice.effort} reasoning. Choose another level.`);
  }
  return m || {id:choice.model,name:choice.model};
}
export function plainCommand(h, choice) {
  const a = agentOf(choice.agent), bin = h.agents?.[choice.agent]?.bin;
  if (!bin) throw new Error(`${a.title} is not installed on ${h.title}.`);
  if (!validModel(choice.agent,choice.model || '')) throw new Error('Select a model before starting an agent.');
  return [...(h.on ? ['/usr/bin/env','PATH='+h.path] : []), bin, ...a.plain(choice)];
}
