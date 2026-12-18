import { div } from 'gpui-kit';
import { v_flex, TextareaState } from 'gpui-base';
import { exec, shared, theme } from 'herdr';
import { cliProfile } from './external.js';
import { batchCommand } from './batch.js';
import { roleName } from './roster.js';
import { Wand } from './wand.js';
import { button, checkbox, copyButton, field, input, label, row, slot, text } from './ui.js';

const agents = [['managed','Managed (OMP / Claude)'],['codex','Codex'],['agy','AGY'],['custom','Custom CLI']];
const outputs = [['text','Text'],['image','Image'],['code','Code'],['glb','GLB'],['file','File']];
const inputs = [['previous','Previous'],['task','Task only'],...outputs];
const pathInput = kind => kind !== 'previous' && kind !== 'task' && kind !== 'text';
const section = title => v_flex().min_w(0).flex_shrink_0().gap(5).child(label(title));
const hint = (s,color) => div().text_size(11.5).text_color(color).child(s);
const choices = (kind,options,selected,select) => row().id('step-'+kind+'-options').min_w(0).h(34).overflow_x_scrollbar()
  .children(options.map(([id,title])=>button('step-'+kind+'-'+id,title,()=>select(id),id===selected)));

export class StepEditor {
  constructor(h,cwd,step,save,cancel,managed,writer) {
    this.writer=writer;
    this.wand=new Wand();
    this.h=h; this.cwd=cwd; this.save=save; this.cancel=cancel; this.managed=managed;
    this.key='octopus.cli.'+(h.on || '');
    const {cli,io}=step;
    this.role=roleName(step);
    this.hasProfile=Boolean(step.profile);
    this.agent=cli?.agent || 'managed';
    this.models={managed:'',codex:'gpt-6.3-astra',agy:'',custom:''};
    this.model=input(cli?.model ?? this.models[this.agent],'Exact model ID');
    this.name=input(cli?.name || '','Agent name');
    this.bin=input(cli?.bin || '','Executable or absolute path');
    this.args=input(JSON.stringify(cli?.args || ['{prompt}']));
    this.file=input(cli?.file || '','Project-relative file path');
    this.inputKind=io?.input || 'previous'; this.outputKind=io?.output || 'text'; this.three=io?.three === true;
    this.rig=io?.rig===true;
    this.path=input(pathInput(this.inputKind) ? io.value : '','Project-relative path (optional)');
    this.literal=TextareaState.new({rows:2,placeholder:'Literal text to send with the task'});
    if (this.inputKind==='text') this.literal.set_value(io.value);
    this.filenames={}; this.filename=input(io?.filename || '','Output filename (no folders)');
    this.note=TextareaState.new({rows:8,placeholder:'Optional instructions for this step'});
    this.note.set_value(step.note);
    this.error=''; this.catalog=[]; this.catalogMessage=''; this.request=null;
    this.savedManaged=this.agent==='managed' ? JSON.stringify(this.value()) : null;
  }
  close() {
    this.wand.close();
    this.request=null;
    for (const state of [this.model,this.name,this.bin,this.args,this.file,this.path,this.literal,this.filename,this.note]) state.release();
  }
  selectAgent(agent) {
    if (this.agent===agent) return;
    if (this.agent==='agy' && this.outputKind==='image') {
      if (!this.filename.value().trim()) this.filename.set_value('reference.png');
      const note=this.note.value();
      const updated=note.replace(/^Use AGY’s built-in image generator \(Nano Banana\)\.\s*/,'');
      if (updated!==note) this.note.set_value(updated);
    }
    this.models[this.agent]=this.model.value();
    this.agent=agent; this.model.set_value(this.models[agent]);
    this.request=null; this.catalog=[]; this.catalogMessage=''; this.error='';
  }
  selectOutput(kind) {
    if (this.outputKind===kind) return;
    this.filenames[this.outputKind]=this.filename.value();
    this.outputKind=kind; this.filename.set_value(this.filenames[kind] || ''); this.error='';
  }
  supportsThree() { return this.agent==='codex' && this.outputKind==='glb'; }
  value() {
    const {agent,inputKind,outputKind}=this;
    let cli;
    if (agent!=='managed') {
      cli={agent,model:this.model.value().trim()};
      if (agent==='custom') {
        const {name,bin,args}=cliProfile(this.name.value(),this.bin.value(),this.args.value(),'');
        Object.assign(cli,{name,bin,args});
        if (args.includes('{file}')) cli.file=this.file.value().trim();
      }
    }
    let io;
    if (inputKind!=='previous' || outputKind!=='text') {
      const three=this.supportsThree() && this.three, rig=this.supportsThree() && inputKind==='glb' && this.rig;
      io={input:inputKind,value:inputKind==='text' ? this.literal.value() : pathInput(inputKind) ? this.path.value().trim() : '',
        output:outputKind,filename:rig ? 'rigged.glb' : three ? 'model.glb' : outputKind==='text' ? '' : this.filename.value().trim(),three};
      if (rig) io.rig=true;
    }
    return {cli,io,note:this.note.value()};
  }
  openManaged(cx) {
    if (this.savedManaged!==JSON.stringify(this.value())) {
      this.error='Save or cancel your step changes before editing the managed profile.';
      return;
    }
    this.managed(cx);
  }
  loadModels(cx) {
    if (this.request) return;
    const {h,agent}=this, request=this.request={};
    this.catalog=[]; this.catalogMessage='';
    cx.spawn(async context=>{
      if (this.request!==request) return;
      let ids=[], message='';
      try {
        const [bin,...argv]=batchCommand(h,'models',{cli:{agent}});
        const result=await exec(bin,argv,{on:h.on,cwd:this.cwd,timeout:20000});
        if (result.code) throw new Error((result.stderr || '').trim() || 'The model catalog command failed.');
        let list;
        try { list=JSON.parse(result.stdout); } catch { throw new Error('The model command returned invalid JSON.'); }
        if (!Array.isArray(list) || list.some(id=>typeof id!=='string' || !id.trim())) throw new Error('The model command did not return a list of IDs.');
        ids=list;
        if (!ids.length) message='No models listed. You can still enter an exact ID.';
      } catch (err) { message=`${h.title} · ${err.message || err}`; }
      if (this.request!==request) return;
      this.request=null; this.catalog=ids; this.catalogMessage=message;
      context.notify();
    });
  }
  modelPanel(t) {
    return section('MODEL ID')
      .child(row().child(slot(field(this.model))).when(this.agent!=='custom',el=>el.child(button('step-models',this.request?'Loading…':'List models',
        cx=>this.loadModels(cx),false,'Read model IDs on '+this.h.title))))
      .when(this.agent==='agy',el=>el.child(hint('Leave blank to use the AGY default.',t.muted)))
      .when(this.agent==='custom',el=>el.child(hint('Optional value for the {model} argument.',t.muted)))
      .when(this.catalog.length>0,el=>el.child(row().id('step-model-catalog').min_w(0).h(36).overflow_x_scrollbar()
        .children(this.catalog.map((id,i)=>button('step-model-'+i,id,()=>{this.model.set_value(id); this.error='';})))))
      .when(Boolean(this.catalogMessage),el=>el.child(text(this.catalogMessage,t.muted,11.5).tooltip(this.catalogMessage)));
  }
  customPanel(t) {
    const library=(shared(this.key) || []).filter(p=>!p.args.includes('--prompt-interactive'));
    return section('CUSTOM CLI')
      .child(hint('Use a trusted program that runs once, does not prompt interactively, and exits with its response on stdout.',t.blocked))
      .when(library.length>0,el=>el.child(row().id('step-cli-presets').min_w(0).h(36).overflow_x_scrollbar()
        .child(label('COPY PRESET')).children(library.map((p,i)=>button('step-preset-'+i,p.name,()=>{
          this.name.set_value(p.name); this.bin.set_value(p.bin); this.args.set_value(JSON.stringify(p.args)); this.error='';
        },false,`Copy ${p.name} executable and arguments. Step instructions stay unchanged.`)))))
      .child(row().child(div().w(155).child(field(this.name))).child(slot(field(this.bin))))
      .child(label('ARGUMENTS · JSON ARRAY OF STRINGS')).child(field(this.args))
      .child(hint('Use one whole "{prompt}" argument. Optional: "{input}", "{output}", "{model}", "{file}". No shell or secrets.',t.muted))
      .when(this.args.value().includes('{file}'),el=>el.child(label('REFERENCE FILE · {file}')).child(field(this.file))
        .child(hint('Saved with this step. Relative to the project on '+this.h.title+'. The previous artifact stays available as {input}.',t.muted)));
  }
  inputPanel(t) {
    const file=pathInput(this.inputKind);
    return section('INPUT · EVERY STEP GETS THE TASK')
      .child(choices('input',inputs,this.inputKind,id=>{this.inputKind=id; this.error='';}))
      .when(this.inputKind==='previous',el=>el.child(hint('Add text reports from the preceding stage.',t.muted)))
      .when(this.inputKind==='text',el=>el.child(field(this.literal,60,true)))
      .when(file,el=>el.child(field(this.path)).child(hint('Blank uses a matching output from the preceding stage on this machine. File inputs also include previous reports.',t.muted)));
  }
  outputPanel(t) {
    const file=this.outputKind!=='text', three=this.supportsThree() && this.three;
    const rig=this.supportsThree() && this.inputKind==='glb' && this.rig;
    const optional=this.agent==='agy' && this.outputKind==='image';
    return section('OUTPUT')
      .child(choices('output',outputs,this.outputKind,id=>this.selectOutput(id)))
      .when(this.supportsThree(),el=>el.child(row()
        .child(checkbox('step-three',three,'Export with Three.js',value=>{this.three=value; this.rig=false; this.error='';},
          'Use the Octopus Three.js exporter to produce model.glb.'))
        .when(this.inputKind==='glb',bar=>bar.child(checkbox('step-rig',rig,'Build skeleton & skin',value=>{this.rig=value; this.three=false; this.error='';},
          'Codex designs the joint plan. Octopus builds the rig without executing generated scripts.')))))
      .when(file,el=>el.child(rig ? text('rigged.glb · skeleton, bind poses and skin weights',t.muted,11.5) : three ? text('model.glb · fixed for Three.js export',t.muted,11.5) : field(this.filename))
        .child(hint(optional ? 'Optional filename. AGY can name the image reference.<ext>. Outputs stay in the task folder.' :
          'Outputs go in octopus-output/<project_slug>_<run_id>/<number>_<role>_<job_id>/.',t.muted)));
  }
  render() {
    const t=theme(), managed=this.agent==='managed', retry=this.managed===null;
    return v_flex().size_full().gap(9)
      .child(row().flex_shrink_0().child(slot(text((retry?'Change image generator · ':'Configure step · ')+this.role,t.foreground,16).font_semibold()))
        .child(text(`${this.h.title} · ${this.cwd.split(/[\\/]/).pop()}`,t.muted).tooltip(this.cwd)))
      .child(v_flex().id('step-editor-body').flex_1().min_h(0).min_w(0).overflow_y_scrollbar().gap(10)
        .child(section('AGENT').child(choices('agent',retry?agents.slice(1):agents,this.agent,id=>this.selectAgent(id)))
          .when(!managed,el=>el.child(hint('Uses the CLI’s own permissions, tools and MCP servers. Provider charges may apply.',t.blocked)))
          .when(!managed && this.hasProfile,el=>el.child(hint('Saving replaces this step’s managed profile, including its skills and tool settings.',t.blocked)))
          .when(managed,el=>el.child(row().child(button('step-managed','Edit managed profile',cx=>this.openManaged(cx),false,
            'Configure OMP / Claude model, permissions, tools and skills.')))))
        .when(this.agent==='custom',el=>el.child(this.customPanel(t)))
        .when(!managed,el=>el.child(this.modelPanel(t)))
        .when(!retry,el=>el.child(this.inputPanel(t)).child(this.outputPanel(t)))
        .when(retry,el=>el.child(hint('The next step will use the new image. Choose an image-capable model or a CLI that writes a PNG, JPEG or WebP to {output}.',t.muted)))
        .child(v_flex().flex_shrink_0().gap(5)
          .child(row().child(slot(label('STEP INSTRUCTIONS')))
            .child(copyButton(this,'copy-instructions','Copy',()=>this.note.value()))
            .child(this.wand.button('step-rewrite',this.note,'step',1600,this.h,this.writer)))
          .child(field(this.note,186,true))))
      .when(Boolean(this.error),el=>el.child(text(this.error,t.blocked,11.5).flex_shrink_0().tooltip(this.error)))
      .child(row().flex_shrink_0().child(button('step-cancel','Cancel',()=>this.cancel())).child(slot(div()))
        .child(button('step-save',retry?'Retry with this generator':'Apply step',cx=>{
          try { this.save(this.value(),cx); } catch (err) { this.error=err.message || String(err); }
        },true)));
  }
}
