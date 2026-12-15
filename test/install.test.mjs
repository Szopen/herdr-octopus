import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const installer = fileURLToPath(new URL('../install.mjs', import.meta.url));
const folders = [];
after(() => { for (const dir of folders) fs.rmSync(dir, { recursive: true, force: true }); });
function folder() {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'octopus-install-'));
  folders.push(dir);
  return dir;
}
// For child processes: nothing on PATH and an empty home, so an installer run could find no tool and change nothing.
const isolated = () => ({ PATH: '', HOME: folder() });

test('importing the installer runs nothing', () => {
  const code = `const m = await import(${JSON.stringify(pathToFileURL(installer).href)}); console.log(Object.keys(m).join(' '));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: isolated() });
  assert.equal(result.stderr, '');
  assert.equal(result.status, 0);
  const names = result.stdout.trim().split(' ');
  for (const name of ['parseArgs', 'settings', 'template', 'makePlan', 'applyPlan']) assert.ok(names.includes(name), name);
});

test('the installer still runs as a script, also through a symbolic link', { skip: process.platform === 'win32' }, () => {
  const link = path.join(folder(), 'install.mjs');
  fs.symlinkSync(installer, link);
  for (const file of [installer, link]) {
    const result = spawnSync(process.execPath, [file, '--help'], { encoding: 'utf8', env: isolated() });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /^Install Herdr Octopus/);
  }
});
