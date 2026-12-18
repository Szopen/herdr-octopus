// Flow data only. Never derive an executable, path or job ID from a model's report.
const files=['image','code','glb','file'];
// A run title belongs to a task, not to the reusable recipe. Never use a report as a path.
export function taskTitle(task,fallback='Untitled',explicit=false) {
  const text=(task || '').trim();
  const phrase=explicit ? text : text.split(/[\r\n。]|[.!?](?:\s|$)/,1)[0]
    .replace(/^(?:please\s+)?(?:create|generate|build|design|make|model|draw|render)\s+(?:me\s+)?(?:an?\s+|the\s+)?/i,'')
    .replace(/^(?:an?|the|bana|lütfen)\s+/i,'')
    .replace(/\b(?:at |in )?t[- ]?pose\b/gi,'T-Pose')
    .replace(/\b(?:style|(?:for )?rig ready|ready (?:for|to) rigging|and also generate)\b/gi,' ');
  const words=phrase.match(/[\p{L}\p{N}][\p{L}\p{N}\p{M}_-]*/gu);
  if (!words) return fallback ? taskTitle(fallback,'',true) : 'Untitled';
  let title='';
  for (const word of words.slice(0,9)) {
    const next=(title ? title+' ' : '')+(explicit ? word : word[0].toUpperCase()+word.slice(1));
    if (next.length>68) break;
    title=next;
  }
  if (!title) title=Array.from(words[0]).slice(0,34).join('');
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(title)) title+=' Task';
  return title;
}
export const runTitle=flow=>flow.title || taskTitle(flow.task,flow.name);
export const outputPath=o=>['octopus-output',o.folder,o.continuation,o.stage].filter(Boolean).join('/');
export const runPaths=flow=>Object.entries(flow.outputs || {}).map(([host,o])=>`${flow.paths[host].replace(/[\\/]+$/,'')}/${outputPath(o)}`).join('  ·  ');
export const fileInput=s=>files.includes(s.io?.input);
export const fileOutput=s=>files.includes(s.io?.output);
export const needsRuntime=s=>Boolean(s.cli || fileInput(s) || fileOutput(s) || s.io?.input==='text');
export const cliTitle=c=>c.agent==='custom'?c.name:c.agent==='agy'?'AGY':'Codex';
export const ioLabel=s=>`${s.io?.input || 'previous'} → ${s.io?.rig?'rig':s.io?.output || 'text'}${s.io?.three?' · Three.js':''}`;

const portable=name=>typeof name==='string' && name && !/[<>:"/\\|?*\x00-\x1f\x7f]|[ .]$/.test(name) &&
  !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(name);
export function checkStep(s) {
  const {io,cli}=s;
  if (cli) {
    if (!['codex','agy','custom'].includes(cli.agent) || typeof cli.model!=='string' || (cli.agent==='codex' && !cli.model.trim())) throw new Error('Choose a CLI agent and model.');
    if (cli.agent==='custom') {
      const {args}=cli;
      if (!cli.name?.trim() || !cli.bin?.trim() || !Array.isArray(args) || args.some(a=>typeof a!=='string' || a.includes('\0')) || args.filter(a=>a==='{prompt}').length!==1) {
        throw new Error('Provide the CLI name, executable and a JSON argument list with exactly one {prompt}.');
      }
      if (args.includes('{model}') && !cli.model.trim()) throw new Error('Set the model used by {model}.');
      if (args.includes('{input}') && !fileInput(s)) throw new Error('{input} requires a file input.');
      if (args.includes('{file}') && !cli.file?.split(/[\\/]/).every(portable)) throw new Error('Set a project-relative reference file for {file}.');
      if (args.includes('{output}') && !fileOutput(s)) throw new Error('{output} requires a file output.');
    }
  }
  if (s.role==='opinion' && (cli || fileInput(s) || fileOutput(s))) throw new Error('Second Opinion is text-only and requires a managed agent. Choose a project role.');
  if (!io) return;
  if (!['previous','task','text',...files].includes(io.input) || !['text',...files].includes(io.output)) throw new Error('Choose valid input and output types.');
  if (io.input==='text' && (!io.value?.trim() || io.value.length>4000)) throw new Error('Enter 1–4,000 characters of input text or choose Task only.');
  if (fileInput(s) && io.value && !io.value.split(/[\\/]/).every(portable)) throw new Error('Use a project-relative file path without . or .. segments.');
  if (fileOutput(s) && !(cli?.agent==='agy' && io.output==='image' && !io.filename) && !portable(io.filename)) throw new Error('Choose a portable output filename without folders.');
  if (io.three && (cli?.agent!=='codex' || io.output!=='glb' || io.filename!=='model.glb')) throw new Error('Three.js export needs Codex and model.glb output.');
  if (io.rig && (cli?.agent!=='codex' || io.three || io.input!=='glb' || io.output!=='glb' || io.filename!=='rigged.glb')) throw new Error('Rigging needs Codex, GLB input and rigged.glb output.');
}

// A blank path means the previous stage, not an arbitrary earlier file or a similarly named checkout.
export function sourceIndex(step,previous) {
  if (!fileInput(step) || step.io.value) return -1;
  const index=previous.findIndex(p=>p.host===step.host && p.io?.output===step.io.input);
  if (index<0) throw new Error(`Choose a ${step.io.input} from the preceding stage on this machine or enter a project-relative input path.`);
  if (previous.some((p,i)=>i!==index && p.host===step.host && p.io?.output===step.io.input)) throw new Error('More than one matching artifact. Enter an explicit input path.');
  return index;
}

export function batchCommand(h,action,spec) {
  const argv=[h.node,h.home+'/.herdr/octopus/batch.mjs',action,JSON.stringify(spec)];
  return h.on ? ['/usr/bin/env','PATH='+h.path,...argv] : argv;
}
export async function batchCall(h,cwd,exec,action,spec) {
  const [bin,...args]=batchCommand(h,action,spec);
  const result=await exec(bin,args,{on:h.on,cwd,timeout:60000});
  if (result.code) throw new Error(`${h.title}: ${result.stderr?.trim() || 'Check the Octopus batch runtime on this machine.'}`);
  return action==='check' ? result.stdout.trim() : JSON.parse(result.stdout);
}
