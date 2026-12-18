import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildRig, checkRigInput, inspectRig } from '../runtime/rig.mjs';

function encode(doc, binary) {
  const json = Buffer.from(JSON.stringify(doc)), jsonSize = Math.ceil(json.length / 4) * 4;
  const end = 20 + jsonSize, data = Buffer.alloc(end + 8 + binary.length);
  data.write('glTF'); data.writeUInt32LE(2,4); data.writeUInt32LE(data.length,8);
  data.writeUInt32LE(jsonSize,12); data.write('JSON',16); data.fill(32,20,end); json.copy(data,20);
  data.writeUInt32LE(binary.length,end); data.write('BIN\0',end+4); binary.copy(data,end+8);
  return data;
}

function decode(data) {
  const end = 20 + data.readUInt32LE(12);
  return {doc:JSON.parse(data.toString('utf8',20,end)), binary:data.subarray(end+8)};
}

function fixture() {
  const doc = {asset:{version:'2.0'}, scene:0, scenes:[{nodes:[0]}], nodes:[{name:'Joined',mesh:0}],
    meshes:[{primitives:[]}], materials:[{name:'Robin',pbrMetallicRoughness:{baseColorFactor:[0.2,0.3,0.4,1]}}],
    buffers:[{byteLength:0}], bufferViews:[], accessors:[]};
  const chunks = [];
  function add(type, rows, {index = false, interleave = false} = {}) {
    const byteOffset = interleave ? 4 : 0, step = (index ? 2 : 4*rows[0].length) + byteOffset;
    const n = step * rows.length, data = Buffer.alloc(Math.ceil(n/4)*4);
    rows.forEach((row,i) => row.forEach((v,k) => {
      if (index) data.writeUInt16LE(v,i*step+k*2);
      else data.writeFloatLE(v,i*step+byteOffset+k*4);
    }));
    const view = {buffer:0, byteOffset:doc.buffers[0].byteLength, byteLength:n};
    if (interleave) view.byteStride = step;
    const a = {bufferView:doc.bufferViews.length, byteOffset, componentType:index ? 5123 : 5126, count:rows.length, type};
    if (type === 'VEC3') {
      a.min = rows[0].map((_,k) => Math.min(...rows.map(row => Math.fround(row[k]))));
      a.max = rows[0].map((_,k) => Math.max(...rows.map(row => Math.fround(row[k]))));
    }
    chunks.push(data);
    doc.buffers[0].byteLength += data.length;
    doc.bufferViews.push(view);
    return doc.accessors.push(a)-1;
  }
  return {doc, add, binary:() => Buffer.concat(chunks)};
}

function attribute({doc,binary}, id, i) {
  const a = doc.accessors[id], view = doc.bufferViews[a.bufferView];
  const size = {5121:1,5123:2,5125:4,5126:4}[a.componentType], width = {SCALAR:1,VEC2:2,VEC3:3,VEC4:4,MAT4:16}[a.type];
  const off = (view.byteOffset ?? 0) + (a.byteOffset ?? 0) + i*(view.byteStride ?? size*width);
  return Array.from({length:width},(_,k) => a.componentType === 5126 ? binary.readFloatLE(off+k*size) : binary.readUIntLE(off+k*size,size));
}

function files(t, f, plan) {
  const dir = mkdtempSync(join(tmpdir(),'octopus-rig-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const input = join(dir,'source.glb'), planPath = join(dir,'rig.json'), output = join(dir,'rigged.glb');
  const setInput = () => writeFileSync(input,encode(f.doc,f.binary()));
  const setPlan = () => writeFileSync(planPath,JSON.stringify(plan));
  setInput(); setPlan();
  return {input, planPath, output, setInput, setPlan};
}

const jointPlan = () => [{name:'Body',parent:null,position:[0,0,0],tip:[1,0,0]},
  {name:'Hinge',parent:'Body',position:[3,0,0],tip:[4,0,0]}];

function joined() {
  const f = fixture();
  const p = f.add('VEC3',[[0,0,0],[2,-1,0],[2,1,0],[4,0,0]],{interleave:true});
  const indices = f.add('SCALAR',[[0],[1],[2],[1],[3],[2]],{index:true});
  f.doc.meshes[0].primitives.push({attributes:{POSITION:p},indices,material:0});
  return f;
}

function near(actual, expected) {
  assert.equal(actual.length,expected.length);
  actual.forEach((v,i) => assert.ok(Math.abs(v-expected[i]) < 1e-6, `expected ${expected[i]}, got ${v}`));
}

function skinnedPosition(asset, primitive, i, poses = {}) {
  const {doc} = asset, [skin] = doc.skins;
  const parents = new Map(doc.nodes.flatMap((node,id) => (node.children ?? []).map(child => [child,id])));
  const {POSITION, JOINTS_0, WEIGHTS_0} = primitive.attributes;
  const pos = attribute(asset,POSITION,i), ids = attribute(asset,JOINTS_0,i), ws = attribute(asset,WEIGHTS_0,i);
  const result = [0,0,0];
  for (let slot = 0; slot < 4; slot++) {
    if (!ws[slot]) continue;
    const j = ids[slot], inv = attribute(asset,skin.inverseBindMatrices,j);
    const posed = [0,1,2].map(k => inv[k]*pos[0]+inv[k+4]*pos[1]+inv[k+8]*pos[2]+inv[k+12]);
    for (let id = skin.joints[j]; id !== undefined; id = parents.get(id)) {
      const t = doc.nodes[id].translation, pose = poses[id];
      if (pose?.turn) [posed[0],posed[1]] = [-posed[1],posed[0]];
      for (let k = 0; k < 3; k++) posed[k] += t[k] + (pose?.translate?.[k] ?? 0);
    }
    for (let k = 0; k < 3; k++) result[k] += ws[slot]*posed[k];
  }
  return result;
}

test('segmented instanced geometry keeps its world-space rest pose, material and facing under reflected nonuniform transforms',t => {
  const f = fixture(), {doc} = f, h = Math.SQRT1_2;
  doc.nodes = [{name:'Mount',matrix:[2,0,0,0, 0,3,0,0, 0,0,1,0, 10,2,0,1],children:[1]},
    {name:'Link',mesh:0,translation:[1,0,0],rotation:[0,0,h,h],scale:[-1,1,1],children:[2]},
    {name:'Link',mesh:0,translation:[0,0,2]}];
  const pos = f.add('VEC3',[[0,0,0],[1,0,-1],[0,1,0]]);
  const normal = f.add('VEC3',Array(3).fill([h,0,h]));
  const tangent = f.add('VEC4',Array(3).fill([0,1,0,1]));
  const uv = f.add('VEC2',[[0,0],[1,0],[0,1]]);
  doc.meshes[0].primitives.push({attributes:{POSITION:pos,NORMAL:normal,TANGENT:tangent,TEXCOORD_0:uv},material:0});
  const plan = {joints:[{name:'Hinge',parent:'Body',position:[12,2,2]},{name:'Body',parent:null,position:[12,2,0]}],
    meshes:[{node:2,rigid:'Hinge'},{subtree:0,rigid:'Body'}]};
  const {input,planPath,output} = files(t,f,plan);
  const original = readFileSync(input);
  checkRigInput(input);
  const report = buildRig(input,planPath,output);
  assert.match(report,/2 joints, 2 mesh instances, 2 triangles/);
  assert.equal(inspectRig(output),report);
  assert.deepEqual(readFileSync(input),original);
  const out = decode(readFileSync(output));
  assert.deepEqual(out.doc.materials,doc.materials);
  const [body,edge] = out.doc.meshes.map(m => m.primitives[0]);
  const [skin] = out.doc.skins, [hinge,base] = skin.joints;
  assert.equal(skin.skeleton,base);
  assert.deepEqual(out.doc.nodes[base].children,[hinge]);
  near(out.doc.nodes[hinge].translation,[0,0,2]);
  assert.equal(body.material,0);
  [0,1,2].forEach(i => assert.deepEqual(attribute(out,body.indices,i),[[0],[2],[1]][i]));
  near(attribute(out,body.attributes.NORMAL,0),[0,-1/Math.sqrt(10),3/Math.sqrt(10)]);
  near(attribute(out,body.attributes.TANGENT,0),[-1,0,0,-1]);
  near(attribute(out,body.attributes.TEXCOORD_0,1),[1,0]);
  near(skinnedPosition(out,body,0),[12,2,0]);
  near(skinnedPosition(out,body,1),[12,-1,-1]);
  near(skinnedPosition(out,body,2),[10,2,0]);
  near(skinnedPosition(out,edge,0),[12,2,2]);
  near(skinnedPosition(out,edge,1),[12,-1,1]);
  const moved = {[hinge]:{turn:true}};
  near(skinnedPosition(out,body,1,moved),[12,-1,-1]);
  near(skinnedPosition(out,edge,1,moved),[15,2,1]);
});

test('joined indexed mesh has a normalized gradual joint transition that actually deforms it',t => {
  const f = joined(), plan = {joints:jointPlan(),meshes:[{node:0,weighted:['Body','Hinge']}]};
  const {input,planPath,output} = files(t,f,plan);
  buildRig(input,planPath,output);
  const out = decode(readFileSync(output)), [skin] = out.doc.skins, [p] = out.doc.meshes[0].primitives;
  near(attribute(out,p.attributes.WEIGHTS_0,1),[0.5,0.5,0,0]);
  near(skinnedPosition(out,p,1),[2,-1,0]);
  near(skinnedPosition(out,p,2),[2,1,0]);
  const offset = {[skin.joints[1]]:{translate:[0,2,0]}};
  near(skinnedPosition(out,p,0,offset),[0,0,0]);
  near(skinnedPosition(out,p,1,offset),[2,0,0]);
  near(skinnedPosition(out,p,3,offset),[4,2,0]);

  // Valid headers and accessors are not enough: check the actual joint and inverse bind bytes.
  const view = id => out.doc.bufferViews[out.doc.accessors[id].bufferView].byteOffset;
  const changed = join(output,'..','damaged.glb');
  const off = view(p.attributes.JOINTS_0), old = out.binary[off];
  out.binary[off] = 255;
  writeFileSync(changed,encode(out.doc,out.binary));
  assert.throws(() => inspectRig(changed),/invalid joint index or weight/);
  out.binary[off] = old;
  const bind = view(skin.inverseBindMatrices)+64+48, oldBind = out.binary.readFloatLE(bind);
  out.binary.writeFloatLE(-2,bind);
  writeFileSync(changed,encode(out.doc,out.binary));
  assert.throws(() => inspectRig(changed),/rest pose/);
  out.binary.writeFloatLE(oldBind,bind);

  const weights = view(p.attributes.WEIGHTS_0);
  out.binary.fill(0,off,off+16);
  out.binary.fill(0,weights,weights+64);
  for (let i = 0; i < 4; i++) out.binary.writeFloatLE(1,weights+16*i);
  writeFileSync(changed,encode(out.doc,out.binary));
  assert.throws(() => inspectRig(changed),/different rendered weights/);
});

test('a narrow elbow band follows both sides of a shared pivot without losing its rest pose', t => {
  const f = fixture();
  const p = f.add('VEC3', [[-.016,.07,0],[.016,.07,0],[0,.068,.01]]);
  f.doc.meshes[0].primitives.push({attributes:{POSITION:p}});
  const plan = {joints:[
    {name:'Arm',parent:null,position:[-.32,0,0],tip:[0,0,0]},
    {name:'Forearm',parent:'Arm',position:[0,0,0],tip:[.246,0,0]}
  ],meshes:[{node:0,weighted:['Forearm','Arm']}]};
  const {input,planPath,output} = files(t,f,plan);
  assert.equal(buildRig(input,planPath,output),inspectRig(output));
  const out = decode(readFileSync(output)), [band] = out.doc.meshes[0].primitives;
  const pose = {[out.doc.skins[0].joints[1]]:{translate:[0,0,1]}};
  near(skinnedPosition(out,band,0),[-.016,.07,0]);
  near(skinnedPosition(out,band,1),[.016,.07,0]);
  const upper = skinnedPosition(out,band,0,pose)[2], lower = skinnedPosition(out,band,1,pose)[2];
  assert.ok(upper > 0 && upper < .45 && lower > .55 && lower < 1);
  near(skinnedPosition(out,band,2,pose),[0,.068,.51]);
});

test('a coplanar ring with no axial span cannot claim a weighted bend', t => {
  const f = fixture();
  const p = f.add('VEC3', [[0,.07,0],[0,0,.07],[0,-.07,0]]);
  f.doc.meshes[0].primitives.push({attributes:{POSITION:p}});
  const joints = jointPlan();
  joints[0].tip = joints[1].position;
  f.doc.nodes[0].translation = [3,0,0];
  const {input,planPath,output} = files(t,f,{joints,meshes:[{node:0,weighted:['Body','Hinge']}]});
  assert.throws(() => buildRig(input,planPath,output),/meaningfully vary weights/);
  assert.equal(existsSync(output),false);
});

test('bad input, incomplete plans and exclusive output fail without replacing artifacts',t => {
  const f = joined(), plan = {joints:jointPlan(),meshes:[{node:0,weighted:['Body','Hinge']}]};
  const {input,planPath,output,setInput,setPlan} = files(t,f,plan);
  f.doc.buffers[0].uri = 'external.bin'; setInput();
  assert.throws(() => checkRigInput(input),/embedded buffer/);
  delete f.doc.buffers[0].uri;
  f.doc.nodes[0].children = [0]; setInput();
  assert.throws(() => checkRigInput(input),/shared or cyclic node/);
  delete f.doc.nodes[0].children;
  f.doc.accessors[0].byteOffset = 16; setInput();
  assert.throws(() => checkRigInput(input),/exceeds its buffer view/);
  f.doc.accessors[0].byteOffset = 4; setInput();

  plan.joints[0].parent = 'Hinge'; setPlan();
  assert.throws(() => buildRig(input,planPath,output),/root joint/);
  plan.joints[0].parent = null;
  plan.meshes[0] = {node:0,rigid:'Body'}; setPlan();
  assert.throws(() => buildRig(input,planPath,output),/different rendered weights/);
  plan.meshes[0] = {node:0,weighted:['Body','Hinge']};
  plan.joints[1].position = [100,0,0]; plan.joints[1].tip = [101,0,0]; setPlan();
  assert.throws(() => buildRig(input,planPath,output),/weighted rule .*meaningfully vary weights/);
  assert.equal(existsSync(output),false);

  plan.joints = jointPlan(); setPlan();
  writeFileSync(output,'preexisting');
  assert.throws(() => buildRig(input,planPath,output),{code:'EEXIST'});
  assert.equal(readFileSync(output,'utf8'),'preexisting');
});
