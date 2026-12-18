import { div } from 'gpui-kit';
import { v_flex, TextareaState } from 'gpui-base';
import { exec, shared, setShared, theme } from 'herdr';
import { button, field, input, label, row, slot, text } from './ui.js';
import { agyModels, cliProfile, imageAgent } from './external.js';

export class CliEditor {
  constructor(h,cwd,member,current,finish) {
    this.h=h; this.cwd=cwd; this.member=member; this.current=current; this.finish=finish;
    this.key='octopus.cli.'+(h.on || '');
    this.name=input('', 'Agent name'); this.bin=input('', 'Executable or absolute path');
    this.args=input(); this.instructions=TextareaState.new({rows:3,placeholder:'Agent instructions (optional)'});
    this.name.on('change',(_,cx)=>cx.notify());
    this.bin.on('change',(_,cx)=>{ this.request=null; this.models=[]; cx.notify(); });
    this.task=TextareaState.new({rows:3,placeholder:'Describe the image or other task. This prompt is not saved.'});
    this.load(current || imageAgent);
  }
  close() {
    this.request=null;
    for (const field of [this.name,this.bin,this.args,this.instructions,this.task]) field.release();
  }
  library() { return shared(this.key) || []; }
  load(p) {
    this.name.set_value(p.name); this.bin.set_value(p.bin); this.args.set_value(JSON.stringify(p.args));
    this.instructions.set_value(p.instructions); this.message=''; this.request=null; this.models=[];
  }
  value() { return cliProfile(this.name.value(),this.bin.value(),this.args.value(),this.instructions.value()); }
  save(assign) {
    try {
      const p=this.value();
      setShared(this.key,[p,...this.library().filter(a=>a.name!==p.name)]);
      if (assign) this.finish(p);
      else this.message=`${p.name} saved on ${this.h.title}. Assigned roles keep their copy.`;
    } catch (err) { this.message=err.message; }
  }
  modelsForAgy(cx) {
    const request=this.request={}, bin=this.bin.value().trim();
    this.models=[]; this.message='Reading AGY models…';
    cx.spawn(async context=>{
      try {
        const ids=await agyModels(this.h,this.cwd,bin,exec);
        if (this.request!==request) return;
        this.models=ids; this.message='Choose a model to set AGY interactive arguments.';
      } catch (err) { if (this.request!==request) return; this.message=err.message; }
      context.notify();
    });
  }
  render() {
    const t=theme(), library=this.library(), role=this.member?.title;
    return v_flex().size_full().gap(9)
      .child(row().child(slot(text(role?`CLI agent for ${role}`:'Launch a CLI agent',t.foreground,16).font_semibold()))
        .child(text(`${this.h.title} · ${this.cwd.split(/[\\/]/).pop()}`,t.muted).tooltip(this.cwd)))
      .child(text('Uses the CLI’s own permissions, tools and MCP servers. Only run trusted programs. Provider charges may apply.',t.blocked,11.5))
      .child(row().id('cli-library').h(36).overflow_x_scrollbar()
        .child(button('cli-image','AGY Image',()=>this.load(imageAgent),true,'Built-in image generation · results in AGY conversation artifacts'))
        .child(button('cli-new','+ Custom',()=>this.load({name:'',bin:'',args:['{prompt}'],instructions:''})))
        .children(library.map((p,i)=>button('cli-saved'+i,p.name,()=>this.load(p),false,p.bin))))
      .child(row().child(div().w(180).child(field(this.name))).child(slot(field(this.bin)))
        .child(button('cli-models','AGY models',cx=>this.modelsForAgy(cx),false,'Run the selected executable with the models argument on '+this.h.title)))
      .when(this.models.length>0,el=>el.child(row().id('cli-model-list').h(38).overflow_x_scrollbar().children(this.models.map((id,i)=>
        button('cli-model'+i,id,()=>{this.args.set_value(JSON.stringify(['--model',id,...imageAgent.args]));this.models=[];this.message='';})))))
      .child(label('ARGUMENTS  /  JSON ARRAY · ONE "{prompt}" ELEMENT · NO SHELL OR SECRETS'))
      .child(field(this.args,32)).child(label('INSTRUCTIONS'))
      .child(div().flex_1().min_h(0).child(field(this.instructions,78,true).h_full()))
      .when(!role,el=>el.child(label('TASK')).child(div().flex_1().min_h(0).child(field(this.task,80,true).h_full())))
      .when(Boolean(role),el=>el.child(div().text_color(t.muted).child('Use an interactive CLI with Herdr status reporting (OSC 7501). Opening the team sends a role introduction. The Manager can then send tasks. Octopus tool limits and skill selections do not apply.')))
      .when(Boolean(this.message),el=>el.child(text(this.message,t.accent,11.5).tooltip(this.message)))
      .child(row().child(button('cli-cancel','Cancel',()=>this.finish()))
        .when(Boolean(this.current),el=>el.child(button('cli-restore','Restore managed agent',()=>this.finish(null))))
        .when(library.some(p=>p.name===this.name.value().trim()),el=>el.child(button('cli-remove','Forget preset',()=>{
          setShared(this.key,library.filter(p=>p.name!==this.name.value().trim())); this.message='Removed from the library. Assigned roles are unchanged.';
        })))
        .child(slot(div())).child(button('cli-save','Save preset',()=>this.save(false)))
        .child(button('cli-use',role?'Save and assign':'Launch',cx=>{
          if (role) this.save(true);
          else { try { this.finish(this.value(),this.task.value(),cx); } catch (err) { this.message=err.message; } }
        },true)));
  }
}
