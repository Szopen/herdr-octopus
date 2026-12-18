import { readFileSync } from 'node:fs';
import validator from 'gltf-validator';

// Check the bytes of the exported GLB, not just the in-memory Three.js scene.
const file = process.argv[2] || 'model.glb';
const {issues} = await validator.validateBytes(readFileSync(file), {format:'glb', maxIssues:0});
console.log(`${file}: glTF errors=${issues.numErrors}, warnings=${issues.numWarnings}`);
if (issues.numErrors || issues.truncated) {
  let shown = 0;
  for (const issue of issues.messages) {
    if (issue.severity !== 0) continue;
    console.error(`${issue.code} ${issue.pointer || '/'}: ${issue.message}`);
    if (++shown === 20) break;
  }
  if (issues.truncated) console.error('Incomplete validation report.');
  process.exitCode = 1;
}
