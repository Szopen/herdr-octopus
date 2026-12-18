import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { referenceFile, inspectGlb } from '../runtime/model-studio.mjs';

test('an old image, traversal or a text response cannot replace the image handoff', t=>{
  const root=mkdtempSync(join(tmpdir(),'octopus-images-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const id='01234567-1234-1234-1234-0123456789ab', file=join(root,id,'ref.jpg');
  mkdirSync(join(root,id));
  writeFileSync(file,'This is not an image, despite the file extension.');
  const reply=`Artifact: ~/.gemini/antigravity-cli/brain/${id}/ref.jpg`;
  assert.throws(()=>referenceFile(reply,root,0),/fresh image/);
  writeFileSync(file,Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'));
  assert.throws(()=>referenceFile(reply,root,Date.now()+10000),/fresh image/);
  assert.throws(()=>referenceFile(reply.replace('/ref.jpg','/../../ref.jpg'),root,0),/fresh image/);
  assert.equal(referenceFile(reply,root,0).ext,'png');
});

test('GLB handoff requires reachable triangle geometry and no external resources',()=>{
  const doc={asset:{version:'2.0'},scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],
    accessors:[{type:'VEC3',componentType:5126,count:3,bufferView:0}],bufferViews:[{buffer:0,byteLength:36}],buffers:[{byteLength:36}]};
  function encode() {
    const text=JSON.stringify(doc), end=20+Math.ceil(text.length/4)*4;
    const data=Buffer.alloc(end+8+36);
    data.write('glTF'); data.writeUInt32LE(2,4); data.writeUInt32LE(data.length,8);
    data.writeUInt32LE(end-20,12); data.write('JSON',16); data.write(text.padEnd(end-20),20);
    data.writeUInt32LE(36,end); data.write('BIN\0',end+4);
    return data;
  }
  assert.equal(inspectGlb(encode()),1);
  assert.throws(()=>inspectGlb(encode().subarray(0,28)),/GLB/);
  doc.buffers[0].uri='other.bin';
  assert.throws(()=>inspectGlb(encode()),/GLB/);
  delete doc.buffers[0].uri;
  doc.scenes[0].nodes=[];
  assert.throws(()=>inspectGlb(encode()),/GLB/);
});
