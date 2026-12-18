// Interactive peers use the CLI's own permissions, not the OMP/Claude tool adapter.
export const imageAgent = {
  name:'AGY Image', bin:'agy', args:['--prompt-interactive','{prompt}'],
  instructions:'Use Antigravity’s built-in image generation for image requests. Generate the actual image, not code, SVG, or a text description. Keep it in the conversation artifacts, report the generated file path and any failure, and do not modify the project. Wait for an explicit image brief before generating anything.',
};

export function cliProfile(name, bin, json, instructions) {
  name=name.trim(); bin=bin.trim(); instructions=instructions.trim();
  if (!name || name.length>32 || /[\x00-\x1f=]/.test(name)) throw new Error('Enter an agent name of up to 32 characters.');
  if (!bin || /[\x00-\x1f]/.test(bin) || bin.startsWith('-')) throw new Error('Enter an executable name or absolute path.');
  let args;
  try { args=JSON.parse(json); } catch { throw new Error('Arguments must be a JSON array of strings.'); }
  if (!Array.isArray(args) || args.some(a=>typeof a!=='string' || a.includes('\0')) || args.filter(a=>a==='{prompt}').length!==1) {
    throw new Error('Include exactly one "{prompt}" argument in a JSON array of strings.');
  }
  if (instructions.length>3000 || instructions.includes('\0')) throw new Error('Keep instructions under 3,001 characters.');
  return {name,bin,args,instructions};
}

// Resolve against the selected host's absolute PATH entries, never the project directory.
const resolveBin = `const fs=require('node:fs'),path=require('node:path');
const [name,search]=process.argv.slice(1),windows=process.platform==='win32';
const file=windows&&!/\\.exe$/i.test(name)?name+'.exe':name;
const paths=path.isAbsolute(file)?[file]:/^[a-zA-Z0-9_.+-]+$/.test(name)?
  (search||process.env.PATH||'').split(path.delimiter).filter(p=>path.isAbsolute(p)).map(p=>path.join(p,file)):[];
for(const p of paths){try{if(!fs.statSync(p).isFile())continue;fs.accessSync(p,fs.constants.X_OK);process.stdout.write(p);break}catch{}}`;

async function executable(h,cwd,bin,exec) {
  const result=await exec(h.node,['-e',resolveBin,bin,h.path || ''],{on:h.on,cwd,timeout:10000});
  if (result.code || !result.stdout) throw new Error(`${h.title}: cannot run ${bin}. Check the executable path${h.platform==='win32'?' (native .exe only)':''}.`);
  return h.on ? ['/usr/bin/env','PATH='+h.path,result.stdout] : [result.stdout];
}

export async function agyModels(h,cwd,bin,exec) {
  const [program,...args]=await executable(h,cwd,bin,exec);
  const result=await exec(program,[...args,'models'],{on:h.on,cwd,timeout:20000});
  const ids=result.stdout.split(/\r?\n/).map(s=>s.split('\t')[0]).filter(id=>/^[\w][\w./:-]*$/.test(id));
  if (result.code || !ids.length) throw new Error(`${h.title}: no AGY models. Check agy login and the executable.`);
  return ids;
}

export async function cliCommand(h,cwd,profile,task,exec) {
  const p=cliProfile(profile.name,profile.bin,JSON.stringify(profile.args),profile.instructions);
  if (!task.trim() || task.length>4000 || task.includes('\0')) throw new Error('Enter a task of 1–4,000 characters.');
  const argv=await executable(h,cwd,p.bin,exec);
  const prompt=[p.instructions,task.trim()].filter(Boolean).join('\n\n');
  return [...argv,...p.args.map(arg=>arg==='{prompt}'?prompt:arg)];
}
