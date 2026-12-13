// Resolve the exact selector on the target, never a provider alias or the first match.
export function defaultModel(h) {
  return { model:h.model, effort:h.effort };
}
export function selection(h, profile, project) {
  const inherited = project || defaultModel(h);
  return profile?.model ? {model:profile.model,effort:profile.effort || ''} :
    {model:inherited.model,effort:profile?.effort || inherited.effort};
}
export function modelTitle({model,effort},compact=false) {
  const id = model.slice(model.lastIndexOf('/')+1).replace(/^gpt-/i,compact?'':'GPT ').replace(/-([a-z])/g,(_,c)=>' '+c.toUpperCase());
  return id + (effort ? ' · '+effort : '');
}
export function modelArgs(choice) {
  if (!choice?.model || !/^[\w.-]+\/[^\s,\x00]+$/.test(choice.model)) throw new Error('Choose a provider and model from the list.');
  return ['--model',choice.model,...(choice.effort ? ['--thinking',choice.effort] : [])];
}
export function ompCommand(h,args) {
  return h.on ? ['/usr/bin/env', 'PATH='+h.path, h.omp, ...args] : [h.omp,...args];
}
export async function listModels(h,cwd,exec) {
  const [bin,...args] = ompCommand(h,['models','--json','--no-extensions']);
  const result = await exec(bin,args,{on:h.on,cwd,timeout:18000});
  if (result.code) throw new Error(result.stderr.trim() || `Cannot read the model list on ${h.title}.`);
  const list = JSON.parse(result.stdout).models.filter(m=>m.kind==='chat' && m.selector===m.provider+'/'+m.id);
  if (!list.length) throw new Error(`${h.title} · No chat models available. Check your OMP sign-in.`);
  return list;
}
export function requireModel(h,list,choice) {
  const m = list.find(m=>m.selector===choice.model);
  if (!m) throw new Error(`${h.title} · ${choice.model} is unavailable. Select another model.`);
  if (choice.effort && choice.effort!=='auto' && !m.thinking?.includes(choice.effort)) {
    throw new Error(`${h.title} · ${m.name} does not support ${choice.effort} reasoning. Choose another level.`);
  }
  return m;
}
