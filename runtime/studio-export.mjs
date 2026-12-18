// Copied into the run folder. Only the sandboxed Codex process runs generated JavaScript.
import { writeFileSync } from 'node:fs';
import { Box3, Scene } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import createModel from './model.mjs';

// GLTFExporter reads binary blobs through the browser FileReader API.
globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) {
    this.result=await blob.arrayBuffer();
    this.onloadend();
  }
};
const scene=new Scene(), object=await createModel();
if (!object?.isObject3D) throw new Error('createModel() must return a Three.js object.');
scene.add(object);
// @napi-rs/canvas has a data() method. GLTFExporter mistakes it for a raw pixel array.
scene.traverse(node=>{
  if (!node.isMesh) return;
  for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
    for (const texture of Object.values(material)) {
      if (texture?.isCanvasTexture && typeof texture.image.data==='function') {
        Object.defineProperty(texture.image,'data',{value:undefined,configurable:true});
      }
    }
  }
});
const bounds=new Box3().setFromObject(object,true);
if (bounds.isEmpty() || ![...bounds.min,...bounds.max].every(Number.isFinite)) throw new Error('Empty or non-finite model bounds.');
const binary=await new GLTFExporter().parseAsync(scene,{binary:true});
writeFileSync('model.glb',new Uint8Array(binary));
console.log('model.glb',binary.byteLength,'bytes',bounds.min.toArray(),bounds.max.toArray());
