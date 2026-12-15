import { div } from 'gpui-kit';
import { v_flex, TextareaState } from 'gpui-base';
import { exec, theme } from 'herdr';
import { button, checkbox, field, input, label, row, slot, text } from './ui.js';
import { roleName } from './roster.js';
import { availableTools, catalog, risky, toolNames, validateProfile } from './profiles.js';
import { modelTitle, selection } from './models.js';
import { ModelPicker } from './model-picker.js';

const modeNames = {auto:'Automatic', pick:'Selected only', none:'Off'};
function toggle(list, key, on) {
  return on ? [...list,key] : list.filter(x => x !== key);
}
export class ProfileEditor {
  constructor(h,cwd,role,team,profile,save,cancel,project,type) {
    this.type=type;
    this.h=h; this.cwd=cwd; this.role=role; this.team=team; this.save=save; this.cancel=cancel;
    this.page=0; this.p={...profile}; this.error='';
    this.system=TextareaState.new({rows:6}); this.system.set_value(profile.system);
    this.first=TextareaState.new({rows:3,placeholder:team?'Leave blank to start without a task.':'Optional instructions to send with the flow task.'});
    this.first.set_value(profile.first);
    const override=profile.model || profile.effort ? selection(h,profile,project) : null;
    this.model=new ModelPicker(h,cwd,override,selection(h,null,project),'Use project model');
    this.search=input('','Search skills…'); this.search.on('change',(_,cx)=>cx.notify());
  }
  close() {
    this.closed=true;
    this.model.close();
    for (const s of [this.system,this.first,this.search]) s.release();
  }
  openModel(cx) {
    this.page=3; this.error='';
    if (!this.model.catalog && !this.model.loading) this.model.load(cx);
  }
  scan(cx) {
    if (this.loading || this.role==='opinion') return;
    this.loading=true; this.error='';
    cx.spawn(async context => {
      try { this.list=await catalog(this.h,this.cwd,exec); }
      catch (e) { this.error=e.message; }
      finally { this.loading=false; if (!this.closed) context.notify(); }
    });
  }
  apply() {
    try {
      if (this.page===3 || this.model.catalog) this.model.validate();
      const p={...this.p,system:this.system.value().trim(),first:this.first.value().trim(),
        agent:this.model.choice?.agent || '',model:this.model.choice?.model || '',effort:this.model.choice?.effort || ''};
      validateProfile(p,this.role,this.team,this.model.current().agent);
      if (p.mode==='pick' && this.list && p.skills.some(id=>!this.list.some(s=>s.id===id))) throw new Error('Some selected skills are missing. Clear the selection and choose again.');
      this.save(p);
    } catch (e) { this.error=e.message; }
  }
  prompts() {
    return v_flex().gap(8).size_full()
      .child(row().child(slot(label(this.model.choice?'AGENT MODEL':'INHERITED PROJECT MODEL')))
        .child(button('pick-model',modelTitle(this.model.current())+'   ›',cx=>this.openModel(cx),false,'Choose the OMP model and thinking level')))
      .child(label(this.type?'ADDITIONAL INSTRUCTIONS  /  AFTER ROLE RESPONSIBILITIES':'ROLE INSTRUCTIONS  /  ADDED TO SYSTEM PROMPT').tooltip(this.type?.brief || 'Role instructions'))
      .child(field(this.system,163,true))
      .child(label(this.team ? 'INITIAL MESSAGE  /  SENT WHEN THE AGENT OPENS' : 'INITIAL MESSAGE  /  SENT WITH THE FLOW TASK'))
      .child(field(this.first,96,true));
  }
  skills() {
    const t=theme(), p=this.p;
    if (this.role==='opinion') return text('Second Opinion does not use project context or skills. Choose another role to enable skills.',t.muted);
    const q=this.search.value().trim().toLowerCase();
    const shown=(this.list||[]).filter(s=>!q || s.id.toLowerCase().includes(q));
    return v_flex().gap(8).size_full()
      .child(row().children(Object.entries(modeNames).map(([mode,title])=>button('mode-'+mode,title,()=>{ p.mode=mode; },p.mode===mode)))
        .child(slot(div())).child(button('rescan',this.loading?'Scanning…':'Refresh',cx=>this.scan(cx))))
      .child(row().child(slot(field(this.search))).child(text(`${p.mode==='pick'?p.skills.length:0} selected · ${shown.length} shown`,t.muted))
        .child(button('clear-skills','Clear',()=>{ p.skills=[]; p.mode='none'; })))
      .child(text(p.mode==='auto'?'OMP discovers skills on this machine and in the project. If you select any skills, only those are loaded.':p.mode==='none'?'Skill discovery is off. Check a skill to load it explicitly.':'Selected SKILL.md files load from this machine. Skills do not grant tool permissions.',t.muted,11.5))
      .child(v_flex().id('catalog').flex_1().min_h(0).overflow_y_scrollbar().gap(3)
        .when(!shown.length && !this.loading,e=>e.child(text('No matching skills.',t.muted)))
        .children(shown.map(s=>row().flex_shrink_0().rounded(6).bg(t.surface).px(5)
          .child(checkbox('skill-'+s.id,p.mode==='pick' && p.skills.includes(s.id),s.name,on=>{
            p.skills=toggle(p.mode==='pick'?p.skills:[],s.id,on); p.mode=p.skills.length?'pick':'none';
          },s.file)).child(slot(text(s.id,t.dim,11).tooltip(s.file))))));
  }
  permissions() {
    const t=theme(), p=this.p, options=availableTools(this.role,this.team);
    return v_flex().gap(10).size_full()
      .child(row().child(label('APPROVAL')).child(button('write-confirm','Writes and custom tools',()=>{p.approval='write';},p.approval==='write'))
        .child(button('every-confirm','Every tool',()=>{p.approval='always-ask';},p.approval==='always-ask')))
      .child(row().child(label('MCP ACCESS'))
        .child(button('mcp-default',this.h.mcp?'Default: on':'Default: off',()=>{delete p.mcp;},p.mcp===undefined))
        .child(button('mcp-on','On',()=>{p.mcp=true;},p.mcp===true))
        .child(button('mcp-off','Off',()=>{p.mcp=false;},p.mcp===false)))
      .child(text((p.mcp ?? this.h.mcp)?'Configured MCP servers can read or change data. Parallel flow steps use only tools marked read-only.':'MCP tools are disabled. Shell commands can write files and access the network.',t.muted,11.5))
      .child(v_flex().id('tools').flex_1().min_h(0).overflow_y_scrollbar().gap(5)
        .children(options.map(k=>row().flex_shrink_0().px(6).rounded(6).bg(t.surface)
          .child(div().w(145).child(checkbox('tool-'+k,p.tools.includes(k),k,on=>{p.tools=toggle(p.tools,k,on);})))
          .child(slot(text(toolNames[k],risky(k)?t.blocked:t.muted)))))
      ).child(text(p.tools.some(risky)?'Can modify files · This agent must run alone in a flow stage.':'Built-in file editing and shell tools are off.',p.tools.some(risky)?t.blocked:t.accent,11.5));
  }
  render() {
    const t=theme(), p=this.p;
    return v_flex().size_full().gap(10)
      .child(row().child(slot(text(`${roleName(this)}  /  ${this.team?'Project team':'Flow step'}`,t.foreground,16).font_semibold()))
        .child(text(this.h.title+' · '+this.cwd.split(/[\\/]/).pop(),t.muted).tooltip(this.cwd)))
      .child(row().children(['Instructions',`Skills · ${p.mode==='pick'?p.skills.length:modeNames[p.mode]}`,`Tools · ${p.tools.length}`].map((name,i)=>
        button('page-'+i,name,cx=>{this.page=i;this.error='';if(i===1 && !this.list)this.scan(cx);},this.page===i)))
        .child(button('page-model','Model',cx=>this.openModel(cx),this.page===3)))
      .child(div().flex_1().min_h(0).child(this.page===0?this.prompts():this.page===1?this.skills():this.page===2?this.permissions():this.model.render()))
      .child(text(this.error || 'Open sessions are unchanged. Herdr saves these settings and messages, so do not enter secrets.',this.error?t.blocked:t.muted,11.5).tooltip(this.error))
      .child(row().child(button('reset','Restore defaults',()=>this.save(null))).child(slot(div()))
        .child(button('cancel-profile','Cancel',this.cancel))
        .child(button('save-profile',this.team?'Save project profile':'Apply to step',()=>this.apply(),true)));
  }
}
