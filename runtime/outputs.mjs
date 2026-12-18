import { constants, copyFileSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const base='octopus-output';
const validId=id=>typeof id==='string' && /^[a-z0-9]{8,32}$/.test(id);
const segment=name=>typeof name==='string' && name.length<=100 && /^[\p{L}\p{N}][\p{L}\p{N}\p{M} _-]*$/u.test(name) &&
  !name.endsWith(' ') && !/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(name);

export function directory(root,part) {
  const path=join(root,part);
  if (!lstatSync(path,{throwIfNoEntry:false})?.isDirectory()) throw new Error(`Expected a real artifact directory: ${path}`);
  return path;
}

function create(root,name) {
  try { mkdirSync(join(root,name),{mode:0o700}); return true; }
  catch (err) { if (err.code!=='EEXIST') throw err; return false; }
}

function claim(root,title) {
  for (let n=1; ; n++) {
    const name=n===1 ? title : `${title} - ${n}`;
    if (create(root,name)) return name;
  }
}

// Reserve once per run and host, not per agent. mkdir is the collision check, even across controllers.
export function reserve(root,title,attach) {
  if (!segment(title) || title.length>72) throw new Error('Choose a short, portable task title.');
  create(root,base);
  const parent=directory(root,base);
  if (attach) {
    const parts=attach.split('/');
    if (parts.length===4 && parts[0]===base && segment(parts[1]) && segment(parts[2])) {
      const dir=directory(parent,parts[1]);
      if (lstatSync(join(dir,'.octopus'),{throwIfNoEntry:false})?.isFile()) {
        directory(dir,parts[2]);
        return {folder:parts[1],continuation:claim(dir,'Rig')};
      }
    }
  }
  const folder=claim(parent,title);
  writeFileSync(join(parent,folder,'.octopus'),'Octopus task\n',{flag:'wx',mode:0o600});
  return {folder};
}

export function jobDirectory(root,job,createDir=false,output) {
  if (!validId(job)) throw new Error('Invalid batch job ID.');
  if (createDir && !output) create(root,base);
  let parent=directory(root,base), leaf=job;
  if (output) {
    if (!segment(output.folder) || !segment(output.stage)) throw new Error('Invalid task output path.');
    parent=directory(parent,output.folder);
    if (output.continuation) {
      if (!/^Rig(?: - [1-9][0-9]*)?$/.test(output.continuation)) throw new Error('Invalid continuation folder.');
      parent=directory(parent,output.continuation);
    }
    leaf=output.stage;
  }
  if (createDir) mkdirSync(join(parent,leaf),{mode:0o700});
  return directory(parent,leaf);
}

// Historical templates or external projects may still point at the original files.
// Copy only a completed run's own job directories. Never follow links or replace anything.
function copyTree(from,to) {
  for (const entry of readdirSync(from,{withFileTypes:true})) {
    const src=join(from,entry.name),dest=join(to,entry.name);
    if (entry.isDirectory()) {
      mkdirSync(dest,{mode:0o700});
      copyTree(src,dest);
    } else if (entry.isFile() && entry.name!=='.DS_Store') {
      copyFileSync(src,dest,constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    } else if (!entry.isFile()) throw new Error('Cannot organize a linked or special file: '+entry.name);
  }
}

export function organize(root,reports,{title,jobs}) {
  const sources=jobs.map(({job,studio,files,stage})=>{
    if (!validId(job) || !segment(stage)) throw new Error('Invalid completed job.');
    const from=studio ? directory(root,job) : files ? jobDirectory(root,job) : null;
    const file=join(reports,job+'.json');
    let text='';
    if (!from && lstatSync(file,{throwIfNoEntry:false})?.isFile()) {
      const report=JSON.parse(readFileSync(file,'utf8'));
      if (report.job===job && !report.provisional) text=report.text;
    }
    return {job,from,stage,text};
  });
  const output=reserve(root,title);
  for (const {job,from,stage,text} of sources) {
    if (!from && !text) continue;
    const dir=jobDirectory(root,job,true,{...output,stage});
    if (from) copyTree(from,dir);
    else writeFileSync(join(dir,'report.txt'),text,{flag:'wx',mode:0o600});
  }
  return output;
}
