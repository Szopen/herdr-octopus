import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const runtime = fileURLToPath(new URL('../runtime/', import.meta.url));
const io = settings => ({input:'previous',value:'',output:'text',filename:'',three:false,...settings});
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function fixture(t, isolateReports = false) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(),'octopus-batch-')));
  t.after(() => rmSync(tmp, {recursive:true,force:true}));
  const cwd = join(tmp,'project with spaces');
  mkdirSync(cwd);
  const install = isolateReports ? join(tmp, 'runtime') : runtime;
  if (isolateReports) {
    mkdirSync(install);
    for (const script of ['batch.mjs','model-studio.mjs','report.mjs','rig.mjs','outputs.mjs']) copyFileSync(join(runtime,script),join(install,script));
  }
  const call = (action, spec, ...task) => {
    const result = spawnSync(process.execPath,[join(install,'batch.mjs'),action,JSON.stringify(spec),...task],
      {cwd,encoding:'utf8',timeout:5000});
    if (result.error) throw result.error;
    return result;
  };
  const ok = (...args) => {
    const result = call(...args);
    assert.equal(result.status,0,result.stderr);
    return result.stdout.trimEnd();
  };
  const fail = (error, ...args) => {
    const result = call(...args);
    assert.equal(result.status,1,result.stdout);
    assert.match(result.stderr,error);
  };
  return {tmp,cwd,call,ok,fail,report:job=>JSON.parse(readFileSync(join(install,'reports',`${job}.json`),'utf8'))};
}

const junction = (target, link) => symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');

test('preflight defers a blank artifact source but rejects explicit escapes and disguised images', t => {
  const {tmp,cwd,ok,fail} = fixture(t);
  const input = value => ({io:io({input:'image',value})});
  ok('check',input(''));
  assert.ok(!existsSync(join(cwd,'octopus-output')));
  const image = join(tmp,'frame.png');
  writeFileSync(image,png,'base64');
  fail(/project-relative/,'check',input(image));
  fail(/project-relative/,'check',input('nested\\..\\frame.png'));
  junction(tmp,join(cwd,'linked'));
  fail(/real artifact directory/,'check',input('linked/frame.png'));
  writeFileSync(join(cwd,'fake.png'),'a text file with an image extension');
  fail(/PNG, JPEG or WebP/,'check',input('fake.png'));
  copyFileSync(image,join(cwd,'frame.png'));
  ok('check',input('frame.png'));
  copyFileSync(image,join(cwd,'frame, copy.png'));
  fail(/paths cannot contain commas/,'check',{...input('frame, copy.png'),cli:{agent:'codex',model:'gpt-6.3-astra'}});
});

test('managed output instructions give the exact destination and never verify a substituted job directory', t => {
  const {tmp,cwd,ok,fail} = fixture(t);
  const job = 'abcdef1234', spec = {job,io:io({input:'text',value:'$(not a shell command)\nsecond line',output:'code',filename:'review.mjs'})};
  const dir = join(cwd,'octopus-output',job), path = join(dir,'review.mjs');
  const {instructions} = JSON.parse(ok('prepare',spec));
  assert.ok(instructions.includes(path));
  assert.ok(instructions.includes(spec.io.value));
  fail(/regular code artifact/,'verify',spec);
  writeFileSync(path,'throw new Error("generated code must not run");');
  assert.deepEqual(JSON.parse(ok('verify',spec)),{path});
  rmSync(dir,{recursive:true});
  writeFileSync(join(tmp,'review.mjs'),'outside the stage directory');
  junction(tmp,dir);
  fail(/real artifact directory/,'verify',spec);
});

test('blank image input consumes the actual AGY reference and rejects an ambiguous or mismatched source', t => {
  const {cwd,ok,fail} = fixture(t);
  const source = {job:'source1234',io:io({output:'image'})};
  const job = 'target1234', spec = {job,source,io:io({input:'image'})};
  ok('prepare',{...source,cli:{agent:'agy',model:''}});
  const dir = join(cwd,'octopus-output',source.job), path = join(dir,'reference.png');
  writeFileSync(path,png,'base64');
  assert.ok(JSON.parse(ok('prepare',spec)).instructions.includes(path));
  fail(/No matching code/,'prepare',{...spec,io:io({input:'code'})});
  writeFileSync(join(dir,'reference.jpg'),png,'base64');
  fail(/one generated AGY reference/,'prepare',spec);
});

test('custom argv keeps literal tokens intact and publishes the validated path before stdout', t => {
  const {cwd,ok,fail,report} = fixture(t,true);
  const job = 'custom1234', input = join(cwd,'input; with spaces.txt');
  const output = join(cwd,'octopus-output',job,'reply.json');
  writeFileSync(input,'artifact input');
  mkdirSync(join(cwd,'animations'));
  const file=join(cwd,'animations','Game A.zip');
  writeFileSync(file,'game reference');
  const program = `import { writeFileSync } from 'node:fs';
    const [prompt,input,output,model,reference,literal] = process.argv.slice(1);
    writeFileSync(output, JSON.stringify({prompt,input,model,reference,literal,cwd:process.cwd()}), {flag:'wx'});
    console.log('Short final summary.');`;
  const cli = {agent:'custom',name:'Node',bin:process.execPath,model:'test model',file:'animations/Game A.zip',args:[
    '--input-type=module','-e',program,'--','{prompt}','{input}','{output}','{model}','{file}','literal; $(echo {input})']};
  fail(/project-relative/,'check',{cli:{...cli,file:'../game.zip'}});
  fail(/reference file/,'check',{cli:{...cli,file:''}});
  fail(/regular file/,'check',{cli:{...cli,file:'missing.zip'}});
  const spec = {job,cli,role:'Reviewer',brief:'Check the decision.',io:io({input:'file',value:'input; with spaces.txt',output:'file',filename:'reply.json'})};
  ok('check',{...spec,job:undefined});
  fail(/fully qualified absolute path/,'check',{cli:{...cli,bin:'./agent'}});
  const task = 'Project task\nPrior handoff: inspect the edge cases.';
  const text = ok('run',spec,task);
  assert.equal(text,`Artifact: ${output}\nShort final summary.`);
  assert.deepEqual(report(job),{job,text});
  const received = JSON.parse(readFileSync(output,'utf8'));
  assert.deepEqual({...received,prompt:undefined},{input,model:cli.model,reference:file,literal:'literal; $(echo {input})',cwd,prompt:undefined});
  for (const value of [task,spec.role,spec.brief,input,output]) assert.ok(received.prompt.includes(value));
});

test('a titled output tree keeps sources, reports and rig iterations together without overwriting a namesake', t=>{
  const {cwd,ok,fail,tmp}=fixture(t,true);
  const folder='kilicli_sovalye_project123', root=join(cwd,'octopus-output',folder);
  const prompt='Kılıçlı şövalye\\n\\n- **T-pose**\\n- Kalkan ayrı olsun.';
  const output=JSON.parse(ok('reserve',{folder,prompt}));
  const cli={agent:'custom',name:'Node',bin:process.execPath,model:'',args:['-e',"console.log('Armour plan');",'--','{prompt}']};
  ok('run',{job:'plan12345',cli,output:{...output,stage:'01_planner_plan12345'}},'Plan armour');
  assert.equal(readFileSync(join(root,'01_planner_plan12345','report.txt'),'utf8'),'Armour plan');
  const source={job:'stage1234',output:{...output,stage:'02_artist_stage1234'},io:io({output:'code',filename:'model.mjs'})};
  ok('prepare',source);
  const file=join(root,source.output.stage,'model.mjs');
  writeFileSync(file,'export default 123');
  const next={job:'stage2345',source,io:io({input:'code'})};
  assert.ok(JSON.parse(ok('prepare',next)).instructions.includes(file));
  const attach=`octopus-output/${folder}/${source.output.stage}/model.glb`;
  assert.deepEqual(JSON.parse(ok('reserve',{folder:'pose_rig12345',attach,prompt:'Rig only'})),{folder,continuation:'rig_rig12345'});
  assert.equal(readFileSync(join(root,'rig_rig12345','prompt.md'),'utf8'),'Rig only');
  assert.equal(JSON.parse(ok('reserve',{folder:'pose_rig12346',attach})).continuation,'rig_rig12346');
  assert.equal(JSON.parse(ok('reserve',{folder:'kilicli_sovalye_project456'})).folder,'kilicli_sovalye_project456');
  fail(/EEXIST/,'reserve',{folder,prompt:'Do not replace the initial task'});
  assert.equal(readFileSync(join(root,'prompt.md'),'utf8'),prompt);
  assert.equal(readFileSync(file,'utf8'),'export default 123');
  for (const bad of ['../other','Old Name','Project_project123','name__project123']) fail(/Invalid project slug/,'reserve',{folder:bad});
  fail(/Invalid task output/,'prepare',{...source,output:{folder,stage:'../other'}});
  junction(tmp,join(root,'Redirect'));
  fail(/real artifact directory/,'verify',{...source,output:{folder,stage:'Redirect'}});
});

test('organizing a named task reuses its job IDs and keeps the previous paths readable',t=>{
  const {cwd,ok}=fixture(t,true);
  const previous={folder:'Kılıçlı Şövalye',stage:'01 - Animator'}, job='stage1234';
  const folder='kilicli_sovalye_project123',stage='01_animator_'+job;
  const dir=join(cwd,'octopus-output',previous.folder,previous.stage);
  mkdirSync(dir,{recursive:true});
  writeFileSync(join(dir,'notes.txt'),'Keep both clips.');
  ok('organize',{folder,jobs:[{job,stage,previous}],prompt:'Animate the knight.'});
  assert.equal(readFileSync(join(cwd,'octopus-output',folder,'prompt.md'),'utf8'),'Animate the knight.');
  for (const output of [previous,{folder,stage}]) {
    const {path}=JSON.parse(ok('verify',{job,output,io:io({output:'file',filename:'notes.txt'})}));
    assert.equal(readFileSync(path,'utf8'),'Keep both clips.');
  }
});

test('organizing an older run copies additional development files, preserves old inputs and does not follow links',t=>{
  const {tmp,cwd,ok,fail}=fixture(t,true);
  const job='legacy1234',stage='03_developer_legacy1234',folder='bronze_crane_project123';
  const old=join(cwd,'octopus-output',job);
  mkdirSync(join(old,'src'),{recursive:true});
  writeFileSync(join(old,'src','model.mjs'),'model source');
  const spec={folder,jobs:[{job,stage,files:true}]};
  ok('organize',spec);
  for (const path of [old,join(cwd,'octopus-output',folder,stage)]) {
    assert.equal(readFileSync(join(path,'src','model.mjs'),'utf8'),'model source');
  }
  junction(tmp,join(old,'outside'));
  fail(/linked or special/,'organize',{...spec,folder:'bronze_crane_project456'});
});

test('an alternate image CLI supplies a verified replacement to the model step, not a stale reference',t=>{
  const {ok,report,cwd}=fixture(t,true);
  const folder='pirate_run12345';
  const output=JSON.parse(ok('reserve',{folder}));
  const job='retry12345',image={job,output:{...output,stage:'02_designer_'+job},io:io({output:'image',filename:'reference.png'})};
  const cli={agent:'custom',name:'Image CLI',model:'',bin:process.execPath,args:['-e',
    `require('fs').writeFileSync(process.argv[1],Buffer.from('${png}','base64'))`,'--','{output}','{prompt}']};
  ok('run',{...image,cli},'Draw a pirate');
  const path=join(cwd,'octopus-output',folder,image.output.stage,'reference.png');
  assert.equal(report(job).text,'Artifact: '+path);
  const next={job:'model12345',io:io({input:'image'}),source:image};
  assert.ok(JSON.parse(ok('prepare',next)).instructions.includes(path));
});

test('stdout cannot stand in for a missing requested file', t => {
  const {fail,report} = fixture(t,true);
  const job = 'failed1234';
  const cli = {agent:'custom',name:'Node',bin:process.execPath,model:'',args:['-e',"console.log('Pretend output');",'--','{prompt}']};
  fail(/regular file artifact/,'run',{job,cli,io:io({output:'file',filename:'missing.txt'})},'Produce a file.');
  const result = report(job);
  assert.equal(result.job,job);
  assert.match(result.error,/regular file artifact.+missing\.txt/);
  assert.ok(!Object.hasOwn(result,'text'));
});
