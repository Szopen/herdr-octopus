// Custom Octopus CLI. Invoke with {input} {output} {prompt} {file} in a new stage directory.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join } from 'node:path';
import { Document, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { copyToDocument } from '@gltf-transform/functions';
import { Quaternion } from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { unzipSync } from 'three/addons/libs/fflate.module.js';

const [input,output,prompt,motionPath]=process.argv.slice(2);
const match=prompt?.match(/^Task: Run inputs: (.+)$/m);
if (!match) throw Error('Use the Modular Kit pipeline with run inputs.');
const settings=JSON.parse(match[1]);
const slots={helmet:'Helmets',armor:'Armor',pants:'Pants',boots:'Boots'};
if (!motionPath || !/\.(fbx|zip)$/i.test(motionPath)) throw Error('Set Reference file to a Mixamo .fbx or .zip in the project.');
const io=new NodeIO().registerExtensions(ALL_EXTENSIONS);
const doc=await io.readBinary(readFileSync(input)), root=doc.getRoot();
if (root.listSkins().length!==1 || root.listAnimations().length) throw Error('Expected a single unanimated skin from the Rigger.');
const skin=root.listSkins()[0], bones=skin.listJoints();
const key=name=>name.replace(/^mixamorig\d*:?/i,'');
const joints=new Map(bones.map(b=>[key(b.getName()),b]));
const parents={Hips:null,Spine:'Hips',Spine1:'Spine',Spine2:'Spine1',Neck:'Spine2',Head:'Neck'};
for (const s of ['Left','Right']) {
  for (const chain of [['Spine2','Shoulder','Arm','ForeArm','Hand'],['Hips','UpLeg','Leg','Foot','ToeBase']]) {
    for (let i=1;i<chain.length;i++) parents[s+chain[i]]=(i===1?'':s)+chain[i-1];
  }
}
for (const [name,parent] of Object.entries(parents)) {
  const joint=joints.get(name);
  if (!joint || (parent && joint.getParentNode()!==joints.get(parent))) throw Error(`Invalid Mixamo hierarchy at ${name}.`);
  if (Math.abs(joint.getRotation()[3])<.99999) throw Error(`Expected Octopus scene-axis rest rotations at ${name}.`);
}
if (joints.size!==22 || bones.length!==22 || skin.getSkeleton()!==joints.get('Hips')) throw Error('Expected the 22-joint Mixamo body rig.');
const hips=joints.get('Hips').getWorldTranslation(), head=joints.get('Head').getWorldTranslation();
if (!(hips[1]>0 && head[1]>hips[1])) throw Error('Expected a standing Y-up character.');

// Octopus bakes meshes to identity roots. Never reposition a skinned part or infer its slot from a report.
const parts=new Map();
for (const node of root.listNodes()) {
  const mesh=node.getMesh();
  if (!mesh) continue;
  const m=/^(base_body|(helmet|armor|pants|boots)_([0-9]{2,}))__.+/.exec(node.getName());
  if (!m || node.getSkin()!==skin || node.getParentNode()) throw Error(`Expected a named skin root, got ${node.getName()}.`);
  const [,id,slot='body',number]=m;
  if (number && (Number(number)<1 || String(Number(number)).padStart(2,'0')!==number)) throw Error(`Invalid variation ID: ${id}`);
  if (!parts.has(id)) parts.set(id,{slot,nodes:[],influences:new Set(),minY:Infinity,maxY:-Infinity});
  const part=parts.get(id);
  node.setExtras({...node.getExtras(),slot,variant:id});
  part.nodes.push(node);
  for (const primitive of mesh.listPrimitives()) {
    const weights=primitive.getAttribute('WEIGHTS_0'),indices=primitive.getAttribute('JOINTS_0');
    const positions=primitive.getAttribute('POSITION'), w=[],j=[],p=[];
    for (let i=0;i<positions.getCount();i++) {
      weights.getElement(i,w);indices.getElement(i,j);positions.getElement(i,p);
      part.minY=Math.min(part.minY,p[1]);part.maxY=Math.max(part.maxY,p[1]);
      for (let k=0;k<4;k++) if (w[k]>.001) part.influences.add(key(bones[j[k]].getName()));
    }
  }
}
const allowed={helmet:/^Head$/,armor:/^(Spine[12]?|Neck|(Left|Right)(Shoulder|Arm|ForeArm|Hand))$/,pants:/^(Hips|(Left|Right)(UpLeg|Leg))$/,boots:/^(Left|Right)(Leg|Foot|ToeBase)$/};
const required={helmet:['Head'],armor:['Spine2'],pants:['LeftUpLeg','RightUpLeg'],boots:['LeftFoot','RightFoot']};
if (!parts.has('base_body')) throw Error('Missing base_body meshes.');
const catalog={};
for (const [slot,label] of Object.entries(slots)) {
  const n=settings[label], rows=[...parts].filter(([,part])=>part.slot===slot);
  if (!Number.isSafeInteger(n) || n<1 || rows.length!==n) throw Error(`${label}: expected ${n}, received ${rows.length}.`);
  catalog[slot]=[];
  for (let i=1;i<=n;i++) {
    const id=slot+'_'+String(i).padStart(2,'0'), part=parts.get(id);
    if (!part) throw Error(`Missing ${id}.`);
    const names=[...part.influences];
    if (names.some(name=>!allowed[slot].test(name)) || required[slot].some(name=>!part.influences.has(name))) {
      throw Error(`${id}: wrong joint assignments: ${names.join(', ')}.`);
    }
    if ((slot==='helmet' && part.maxY<head[1]) || (slot==='armor' && part.maxY<hips[1]) ||
        (slot==='pants' && part.minY>hips[1]) || (slot==='boots' && Math.abs(part.minY)>.005)) throw Error(`${id}: misplaced in bind pose.`);
    catalog[slot].push({id,file:`parts/${id}.glb`,joints:names});
  }
}
// A Mixamo pack may also contain a skinned character. Only retarget motion-only files.
const packed=/\.zip$/i.test(motionPath), data=readFileSync(motionPath);
const files=packed ? unzipSync(data,{filter:({name})=>/\.fbx$/i.test(name) && !/(^|[/\\])(__MACOSX[/\\]|\.)/i.test(name)}) :
  {[basename(motionPath)]:data};
const clips=[];
const buffer=root.listBuffers()[0];
function channel(animation,bone,path,track,values) {
  const input=doc.createAccessor().setType('SCALAR').setArray(track.times).setBuffer(buffer);
  const output=doc.createAccessor().setType(path==='rotation'?'VEC4':'VEC3').setArray(values).setBuffer(buffer);
  const sampler=doc.createAnimationSampler().setInput(input).setOutput(output).setInterpolation('LINEAR');
  animation.addSampler(sampler).addChannel(doc.createAnimationChannel().setSampler(sampler).setTargetNode(bone).setTargetPath(path));
}
// FBXLoader assumes at most 16 bytes of footer padding. Some FBX 7.7 files
// have more. Follow the top-level node offsets, not the padding length.
function motionBuffer(file) {
  const view=new DataView(file.buffer,file.byteOffset,file.byteLength);
  const wide=view.getUint32(23,true)>=7500, marker=wide?25:13;
  let offset=27;
  while (true) {
    const end=wide?Number(view.getBigUint64(offset,true)):view.getUint32(offset,true);
    if (!end) break;
    if (end<=offset || end>file.byteLength-marker) throw Error('Invalid FBX node offset.');
    offset=end;
  }
  const limit=offset+marker+160;
  if (limit>file.byteLength) throw Error('Incomplete FBX footer.');
  return file.buffer.slice(file.byteOffset,file.byteOffset+limit);
}
for (const [entry,file] of Object.entries(files)) {
  const bytes=Buffer.from(file.buffer,file.byteOffset,file.byteLength);
  if (bytes.includes('PolygonVertexIndex')) continue;
  const name=basename(entry.replaceAll('\\','/'),extname(entry));
  if (!name || clips.includes(name)) throw Error(`Expected distinct motion filenames: ${entry}`);
  if (!bytes.subarray(0,18).equals(Buffer.from('Kaydara FBX Binary'))) throw Error(`Expected binary Mixamo FBX: ${entry}`);
  clips.push(name);
  const src=new FBXLoader().parse(motionBuffer(file),'');
  src.updateMatrixWorld(true);
  const clip=src.animations[0];
  if (!(clip?.duration>0)) throw Error(`No motion in ${name}.`);
  const anim=doc.createAnimation(name),tracks=new Map(clip.tracks.map(track=>[key(track.name),track]));
  const source=new Map();
  src.traverse(n=>{if(n.isBone)source.set(key(n.name),n);});
  for (const [id,bone] of joints) {
    const track=tracks.get(id+'.quaternion'), from=source.get(id);
    if (!track || !from) throw Error(`${name}: missing ${id} rotation.`);
    // FBX local axes differ from the identity-oriented target. Express motion in the target rest frame.
    const parent=from.parent.getWorldQuaternion(new Quaternion());
    const inverse=from.getWorldQuaternion(new Quaternion()).invert(), q=new Quaternion(),previous=new Quaternion();
    const values=new Float32Array(track.values.length);
    for (let i=0;i<values.length;i+=4) {
      q.fromArray(track.values,i).premultiply(parent).multiply(inverse).normalize();
      if (i && previous.dot(q)<0) q.set(-q.x,-q.y,-q.z,-q.w);
      q.toArray(values,i);previous.copy(q);
    }
    channel(anim,bone,'rotation',track,values);
  }
  const movement=tracks.get('Hips.position');
  if (!movement) throw Error(`${name}: missing hips translation.`);
  const rest=source.get('Hips').position, scale=hips[1]/rest.y;
  const position=movement.values.map((x,i)=>hips[i%3]+scale*(x-(i%3===1?rest.y:movement.values[i%3])));
  channel(anim,joints.get('Hips'),'translation',movement,position);
}
if (!clips.length) throw Error('No Mixamo motions found. Export binary FBX without skin, individually or in a ZIP.');
const dir=dirname(output),defaults=['base_body',...Object.values(catalog).map(items=>items[0].id)];
async function emit(path,ids,motion) {
  const target=new Document();
  for (const ext of root.listExtensionsUsed()) target.createExtension(ext.constructor).setRequired(ext.isRequired());
  const nodes=[skin.getSkeleton(),...ids.flatMap(id=>parts.get(id).nodes)];
  const copied=copyToDocument(target,doc,motion?[...nodes,...root.listAnimations()]:nodes);
  const scene=target.createScene('Character');
  target.getRoot().setDefaultScene(scene);
  for (const node of nodes) scene.addChild(copied.get(node));
  const bytes=await io.writeBinary(target);
  writeFileSync(path,bytes,{flag:'wx'});
}
mkdirSync(join(dir,'parts'));
for (const id of parts.keys()) await emit(join(dir,'parts',id+'.glb'),[id],false);
await emit(join(dir,'kit.glb'),[...parts.keys()],true);
writeFileSync(join(dir,'slots.json'),JSON.stringify({base:'parts/base_body.glb',defaults,slots:catalog,animationFile:basename(motionPath),clips},null,2),{flag:'wx'});
await emit(output,defaults,true);
console.log(`Mixamo: ${clips.join(', ')}. ${parts.size-1} bound variants, 22 joints. Equipped: ${output}. Slot catalog: ${join(dir,'slots.json')}. kit.glb contains all variants; show only one per slot.`);
