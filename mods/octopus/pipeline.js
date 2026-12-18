import { v_flex } from 'gpui-base';
import { theme } from 'herdr';
import { button, checkbox, field, label, row, slot, text } from './ui.js';
import { folder, hosts, modelRecipe, recipes, rigRecipe, validate } from './flow.js';
import { cliTitle, fileInput, ioLabel, outputPath } from './batch.js';
import { stages } from './stages.js';
import { roleName } from './roster.js';

// The path comes from a completed job, never from the text of its report.
export function rigFromRun(flow) {
  if (!flow?.finished) return;
  const job=flow.rounds.at(-1)?.[0];
  if (!job || job.error) return;
  const {host,studio,io}=job.step;
  if (!studio && (io?.output!=='glb' || io.rig)) return;
  const dir=job.output ? outputPath(job.output) : studio ? flow.rounds[0][0].id : `octopus-output/${job.id}`;
  const input=dir+'/'+(studio?'model.glb':io.filename);
  return {...rigRecipe(host,input),paths:{[host]:flow.paths[host]}};
}

export function stagedCopy(host,steps) {
  const result=modelRecipe(host);
  result.steps.forEach((s,i)=>{s.note=steps[i].note;});
  return result;
}

export function pipelineStarter(host) {
  const model=modelRecipe(host);
  model.steps[0].note='Plan one riggable 3D asset. Identify proportions, joint pivots, independently moving parts, materials, and the neutral rest pose.';
  model.steps[1].note+=' Use a neutral rest pose with clear separation between moving parts.';
  model.steps[2].note+=' Use named groups for articulated parts and accessories. Export a static, unskinned rest pose.';
  return {name:'Image → Model → Rig',host,paths:model.paths,autoAdvance:true,nodes:[model,rigRecipe(host,'')]};
}

// Freeze the exact steps used for a run. A saved workflow can then change independently.
export function pipelineDraft(flow) {
  const groups=stages(flow.steps);
  return {name:flow.name,host:flow.host,paths:flow.paths,autoAdvance:flow.autoAdvance,
    nodes:flow.pipeline.nodes.map(({name,start,count,source})=>({name,source,steps:groups.slice(start,start+count).flat().map(s=>({...s}))}))};
}

function ports(steps,first) {
  const start=steps[0];
  const input=fileInput(start) ? start.io.input : first ? 'task' : 'text';
  return {input,output:steps.at(-1).io?.output || 'text'};
}

export function compilePipeline(nodes,host,paths,id) {
  if (nodes.length<2) throw new Error('Connect at least two workflows.');
  const steps=[], links=[];
  let start=0;
  for (const node of nodes) {
    const group=node.steps.map((step,i)=>({...step,host,parallel:Boolean(i && step.parallel)}));
    const groups=stages(group);
    if (start && !groups[0].some(s=>!s.io || s.io.input==='previous' || (fileInput(s) && !s.io.value))) {
      throw new Error(`${node.name}: use Previous or leave the first file input path blank to link workflows.`);
    }
    if (start && group[0].io?.rig && steps.at(-1).io?.rig) throw new Error('Model to Rig requires an unrigged GLB.');
    links.push({name:node.name,source:node.source,start,count:groups.length,...ports(group,!start)});
    steps.push(...group);
    start+=groups.length;
  }
  validate(steps);
  for (const step of steps) folder(step,paths);
  return {steps,pipeline:{id,nodes:links}};
}

function workflowNode(recipe,index) {
  const original=recipe.steps[0].studio ? stagedCopy(recipe.host,recipe.steps).steps : recipe.steps;
  const steps=original.map(s=>({...s}));
  if (index && fileInput(steps[0])) steps[0].io={...steps[0].io,value:''};
  return {name:recipe.name,source:recipe.id,steps};
}

export class Pipeline {
  constructor(nodes) {
    this.nodes=nodes;
    this.index=0;
  }
  add(recipe,index=this.nodes.length) {
    this.index=index;
    this.nodes[index]=workflowNode(recipe,index);
    this.adding=false;
  }
  // Only follow a saved flow while the node still matches the previous version.
  // Normalize the first file input just as we do when connecting a workflow.
  syncFlow(previous,recipe,host) {
    let changed=false;
    if (previous.host!==host || recipe.host!==host) return false;
    this.nodes.forEach((node,i)=>{
      if (node.source!==previous.id) return;
      const old=workflowNode(previous,i);
      if (JSON.stringify(node.steps)!==JSON.stringify(old.steps)) return;
      this.nodes[i]=workflowNode(recipe,i);
      changed=true;
    });
    return changed;
  }
  move(delta) {
    const target=this.index+delta;
    const [node]=this.nodes.splice(this.index,1);
    this.nodes.splice(target,0,node);
    this.index=target;
  }
  render(workshop,library) {
    const t=theme(), {host,dirs}=workshop, node=this.nodes[this.index];
    const source=node?.source && library.find(r=>r.id===node.source && r.host===host);
    const cards=[];
    this.nodes.forEach((n,i)=>{
      const {input,output}=ports(n.steps,!i), active=i===this.index;
      const linked=n.source && library.find(r=>r.id===n.source && r.host===host);
      const different=linked && linked.steps.length!==n.steps.length;
      if (i) {
        const valid=input==='text' || this.nodes[i-1].steps.at(-1).io?.output===input;
        cards.push(v_flex().w(58).items_center().flex_none().child(text(input.toUpperCase(),valid?t.accent:t.blocked,10))
          .child(text(valid?'──→':'×',valid?t.accent:t.blocked,17)));
      }
      cards.push(v_flex().id('workflow-'+i).flex_none().w(214).h(94).rounded(9).p(10).gap(7).cursor_pointer()
        .border_1().border_color(active?t.accent:t.border).bg(active?t.selected:t.surface).hover(s=>s.bg(t.hover))
        .on_click((_,cx)=>{this.index=i;this.adding=false;cx.notify();})
        .child(text(`${i+1}   ${n.name}`,t.foreground,13).font_semibold().tooltip(n.name))
        .child(text(different ? `${n.steps.length} here · ${linked.steps.length} in saved flow` :
          `${input.toUpperCase()}  →  ${n.steps.at(-1).io?.rig?'RIGGED GLB':output.toUpperCase()}   ·   ${n.steps.length} ${n.steps.length===1?'agent':'agents'}`,different?t.blocked:t.accent,11.5))
        .child(text(n.steps.map(roleName).join('  ›  '),t.muted,11.5)));
    });
    const options=this.adding || !node ? [modelRecipe(host),rigRecipe(host),...library.filter(f=>f.host===host),...recipes] : [];
    return v_flex().size_full().gap(9)
      .child(workshop.flowName())
      .child(row().child(label('HOST')).child(row().id('pipeline-hosts').h(33).max_w(330).overflow_x_scrollbar()
        .children(hosts.map((h,i)=>button('pipeline-host'+i,h.title,()=>{
          if (i===host) return;
          workshop.host=i;
          if (!dirs[i].value() || dirs[host].value()===hosts[host].root+'/model-studio') dirs[i].set_value(h.root+'/model-studio');
          workshop.message='All workflow steps will run on '+h.title+'. Review the folder and CLI settings.';
        },i===host)))).child(slot(field(dirs[host],30))))
      .child(row().child(slot(label(node?'WORKFLOWS   /   SELECT A NODE TO EDIT ITS AGENTS':'CHOOSE THE FIRST FLOW')))
        .when(Boolean(node),el=>el.child(button('pipeline-add',this.adding?'Back to node':'+ Connect workflow',()=>{this.adding=!this.adding;},true))))
      .when(Boolean(cards.length),el=>el.child(row().id('pipeline-nodes').flex_none().h(108).overflow_x_scrollbar().gap(0).children(cards)))
      .child(v_flex().id('pipeline-detail').min_h(0).flex_1().overflow_y_scrollbar().gap(6)
        .when(this.adding || !node,el=>el.child(text('Saved flows stay linked until you customize a node. First file inputs link to the previous output. Pipeline Auto replaces individual schedules.',t.muted,11.5))
          .child(row().flex_wrap().children(options.map((r,i)=>button('pipeline-recipe'+i,'+ '+r.name,()=>this.add(r),false,
            `${r.steps[0].studio?'Convert a copy to staged steps':r.id?'Saved flow':'Starter'} · ${r.steps.length} agents`)))))
        .when(!this.adding && Boolean(node),el=>el.child(row().child(slot(text(node.name,t.foreground,13).font_semibold()))
          .when(Boolean(source),e=>e.child(button('workflow-refresh',`Reload saved · ${source.steps.length} ${source.steps.length===1?'agent':'agents'}`,()=>{
            this.add(source,this.index);
            workshop.message='Saved flow loaded. Save the pipeline to keep this change.';
          },false,'Replace this node’s settings with the latest saved workflow')))
          .when(this.index>0,e=>e.child(button('workflow-left','← Move',()=>this.move(-1))))
          .when(this.index<this.nodes.length-1,e=>e.child(button('workflow-right','Move →',()=>this.move(1))))
          .child(button('workflow-remove','Remove',()=>{this.nodes.splice(this.index,1);this.index=Math.max(0,this.index-1);})))
          .children(node.steps.map((s,i)=>row().flex_none().child(button('pipeline-step'+i,roleName(s)+'   ›',cx=>workshop.editStep(cx,s),false,'Edit this step in the pipeline only').w(142))
            .child(text(s.cli ? cliTitle(s.cli) : s.profile?.agent || 'Managed',t.accent).w(75))
            .child(text(ioLabel(s),t.muted).w(133)).child(slot(text(s.note,t.foreground,11.5).tooltip(s.note)))))))
      .child(workshop.titleField()).child(workshop.taskField(host,54))
      .child(row().child(checkbox('pipeline-auto',workshop.autoAdvance,'Auto',on=>{workshop.autoAdvance=on;}))
        .child(slot(text(workshop.autoAdvance?'No review · CLI permissions and charges apply':'Approve each stage in Workshop',workshop.autoAdvance?t.blocked:t.muted,11.5)))
        .child(button('probe','Check setup',cx=>workshop.check(cx)))
        .child(button('run','Start pipeline',cx=>workshop.launch(cx),true)));
  }
}
