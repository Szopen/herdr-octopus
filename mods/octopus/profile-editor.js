import { div } from 'gpui-kit';
import { v_flex, TextareaState } from 'gpui-base';
import { exec, theme } from 'herdr';
import { button, checkbox, field, input, label, row, slot, text } from './ui.js';
import { roleName } from './roster.js';
import { agents, agentTitle, normalizeTools } from './agents.js';
import { availableTools, catalog, risky, toolNames, validateProfile } from './profiles.js';
import { selection } from './models.js';
import { choiceTitle, ModelPicker } from './model-picker.js';

const modeNames = {auto:'Discovery', pick:'Selected only', none:'Off'};
const modeTips = {auto:'Find skills on this machine and in the project, and add the ones you select',
  pick:'Load only the skills you select', none:'Load no skills'};
const approvalNames = {write:'Writes and custom tools', 'always-ask':'Every tool'};
function toggle(list, key, on) {
  return on ? [...list,key] : list.filter(x => x !== key);
}
export class ProfileEditor {
  constructor(h,cwd,role,team,profile,save,cancel,project,type) {
    this.type=type;
    this.h=h; this.cwd=cwd; this.role=role; this.team=team; this.save=save; this.cancel=cancel;
    this.page=0; this.p={...profile,skills:profile.skills || []}; this.error='';
    this.system=TextareaState.new({rows:6}); this.system.set_value(profile.system);
    this.first=TextareaState.new({rows:3,placeholder:team?'Leave blank to start without a task.':'Optional instructions to send with the flow task.'});
    this.first.set_value(profile.first);
    const override=profile.model || profile.effort ? selection(h,profile,project) : null;
    this.model=new ModelPicker(h,cwd,override,selection(h,null,project),'Use project model');
    this.search=input('','Search skills…'); this.search.on('change',(_,cx)=>cx.notify());
    this.follow();
  }
  close() {
    this.closed=true;
    this.model.close();
    for (const s of [this.system,this.first,this.search]) s.release();
  }
  // Keep tools, approval and skill mode within what the picker's agent supports.
  follow() {
    const agent=this.model.current().agent, meta=agents[agent], p=this.p;
    if (agent===this.agent) return;
    this.agent=agent;
    if (!meta) return;
    p.tools=normalizeTools(agent,p.tools);
    if (!meta.approvals.includes(p.approval)) p.approval='write';
    if (!meta.skills.includes(p.mode)) p.mode=p.skills.length ? 'auto' : 'none';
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
      this.follow();
      const c=this.model.current(), choice=this.model.choice;
      if (!c.model) throw new Error(`Choose a model for ${agentTitle(c.agent)}.`);
      if (this.page===3 || this.model.catalog) this.model.validate();
      const p={...this.p,system:this.system.value().trim(),first:this.first.value().trim(),
        agent:choice?.agent || '',model:choice?.model || '',effort:choice?.effort || '',skills:this.p.mode==='none'?[]:this.p.skills};
      validateProfile(p,this.role,this.team,c.agent);
      if (p.mode!=='none' && this.list && p.skills.some(id=>!this.list.some(s=>s.id===id))) throw new Error('Some selected skills are missing. Clear the selection and choose again.');
      this.save(p);
    } catch (e) { this.error=e.message; }
  }
  prompts() {
    return v_flex().gap(8).size_full()
      .child(row().child(slot(label(this.model.choice?'AGENT AND MODEL  /  THIS PROFILE':'AGENT AND MODEL  /  PROJECT DEFAULT')))
        .child(button('pick-model',choiceTitle(this.model.current())+'   ›',cx=>this.openModel(cx),false,'Choose the agent, model and reasoning level')))
      .child(label(this.type?'ADDITIONAL INSTRUCTIONS  /  AFTER ROLE RESPONSIBILITIES':'ROLE INSTRUCTIONS  /  ADDED TO SYSTEM PROMPT').tooltip(this.type?.brief || 'Role instructions'))
      .child(field(this.system,163,true))
      .child(label(this.team ? 'INITIAL MESSAGE  /  SENT WHEN THE AGENT OPENS' : 'INITIAL MESSAGE  /  SENT WITH THE FLOW TASK'))
      .child(field(this.first,96,true));
  }
  skills() {
    const t=theme(), p=this.p, meta=agents[this.agent], title=agentTitle(this.agent);
    if (this.role==='opinion') return text('Second Opinion does not use project context or skills. Choose another role to enable skills.',t.muted);
    const q=this.search.value().trim().toLowerCase();
    const shown=(this.list||[]).filter(s=>!q || s.id.toLowerCase().includes(q));
    const on=p.mode!=='none', pick=meta.skills.includes('pick');
    const hint=p.mode==='pick' ? 'Only the selected skills load, from this machine. Skills do not grant tool permissions.' :
      p.mode==='none' ? (pick ? 'Skills are off. Check a skill to load only the skills you select.' : 'Skills are off. Check a skill to turn discovery on and add it.') :
      pick ? 'The agent discovers skills on this machine and in the project. Selected skills are added. Skills do not grant tool permissions.' :
      `${title} always discovers its own skills; selected skills are added.`;
    return v_flex().gap(8).size_full()
      .child(row().children(Object.keys(modeNames).filter(mode=>meta.skills.includes(mode)).map(mode=>button('mode-'+mode,modeNames[mode],()=>{ p.mode=mode; },p.mode===mode,modeTips[mode])))
        .child(slot(div())).child(button('rescan',this.loading?'Scanning…':'Refresh',cx=>this.scan(cx))))
      .child(row().child(slot(field(this.search))).child(text(`${on?p.skills.length:0} selected · ${shown.length} shown`,t.muted))
        .child(button('clear-skills','Clear',()=>{ p.skills=[]; if (p.mode==='pick') p.mode='none'; })))
      .child(text(hint,t.muted,11.5).tooltip(hint))
      .child(v_flex().id('catalog').flex_1().min_h(0).overflow_y_scrollbar().gap(3)
        .when(!shown.length && !this.loading,e=>e.child(text('No matching skills.',t.muted)))
        .children(shown.map(s=>row().flex_shrink_0().rounded(6).bg(t.surface).px(5)
          .child(checkbox('skill-'+s.id,on && p.skills.includes(s.id),s.name,checked=>{
            p.skills=toggle(on?p.skills:[],s.id,checked);
            if (p.mode==='none') p.mode=pick?'pick':'auto';
            else if (p.mode==='pick' && !p.skills.length) p.mode='none';
          },s.file)).child(slot(text(s.id,t.dim,11).tooltip(s.file))))));
  }
  permissions() {
    const t=theme(), p=this.p, meta=agents[this.agent], title=agentTitle(this.agent);
    const options=availableTools(this.role,this.team,this.agent), mcp=p.mcp ?? this.h.mcp;
    return v_flex().gap(10).size_full()
      .child(row().child(label('APPROVAL')).children(meta.approvals.map(a=>button('approval-'+a,approvalNames[a] || a,()=>{p.approval=a;},p.approval===a))))
      .child(row().child(label('MCP ACCESS'))
        .child(button('mcp-default',this.h.mcp?'Default: on':'Default: off',()=>{delete p.mcp;},p.mcp===undefined))
        .child(button('mcp-on','On',()=>{p.mcp=true;},p.mcp===true))
        .child(button('mcp-off','Off',()=>{p.mcp=false;},p.mcp===false)))
      .child(text(mcp?'Configured MCP servers can read or change data. '+(meta.mcp.includes('read')?'Parallel flow steps use only tools marked read-only.':`Parallel flow steps run without MCP on ${title}.`):
        'MCP tools are disabled. Shell commands can write files and access the network.',t.muted,11.5))
      .child(v_flex().id('tools').flex_1().min_h(0).overflow_y_scrollbar().gap(5)
        .children(options.map(k=>row().flex_shrink_0().px(6).rounded(6).bg(t.surface)
          .child(div().w(145).child(checkbox('tool-'+k,p.tools.includes(k),k,on=>{p.tools=toggle(p.tools,k,on);})))
          .child(slot(text(toolNames[k],risky(k)?t.blocked:t.muted)))))
      ).child(text(p.tools.some(risky)?'Can modify files · This agent must run alone in a flow stage.':'Built-in file editing and shell tools are off.',p.tools.some(risky)?t.blocked:t.accent,11.5));
  }
  render() {
    this.follow();
    const t=theme(), p=this.p, count=p.mode!=='none' && p.skills.length;
    const page=!agents[this.agent] && this.page!==3 ? text(`Unknown agent: ${this.agent}. Choose another agent on the Agent and model page.`,t.blocked) :
      this.page===0?this.prompts():this.page===1?this.skills():this.page===2?this.permissions():this.model.render();
    return v_flex().size_full().gap(10)
      .child(row().child(slot(text(`${roleName(this)}  /  ${this.team?'Project team':'Flow step'}`,t.foreground,16).font_semibold()))
        .child(text(`${agentTitle(this.agent)} · ${this.h.title} · ${this.cwd.split(/[\\/]/).pop()}`,t.muted).tooltip(this.cwd)))
      .child(row().children(['Instructions',`Skills · ${count || modeNames[p.mode]}`,`Tools · ${p.tools.length}`].map((name,i)=>
        button('page-'+i,name,cx=>{this.page=i;this.error='';if(i===1 && !this.list)this.scan(cx);},this.page===i)))
        .child(button('page-model','Agent and model',cx=>this.openModel(cx),this.page===3)))
      .child(div().flex_1().min_h(0).child(page))
      .child(text(this.error || 'Open sessions are unchanged. Herdr saves these settings and messages, so do not enter secrets.',this.error?t.blocked:t.muted,11.5).tooltip(this.error))
      .child(row().child(button('reset','Restore defaults',()=>this.save(null))).child(slot(div()))
        .child(button('cancel-profile','Cancel',this.cancel))
        .child(button('save-profile',this.team?'Save project profile':'Apply to step',()=>this.apply(),true)));
  }
}
