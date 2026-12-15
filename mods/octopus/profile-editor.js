import { div } from 'gpui-kit';
import { v_flex, TextareaState } from 'gpui-base';
import { exec, theme } from 'herdr';
import { button, checkbox, field, input, label, row, slot, text } from './ui.js';
import { roleName } from './roster.js';
import { agentIds, agents, agentTitle } from './agents.js';
import { approvalNames, availableTools, catalog, chooseAgain, fitForSave, fitProfile, modeNames, openProfile, risky, toolNames, validateProfile } from './profiles.js';
import { choiceTitle, selection } from './models.js';
import { ModelPicker } from './model-picker.js';

const modeTips = {auto:'Find skills on this machine and in the project, and add the ones you select',
  pick:'Load only the skills you select', none:'Load no skills'};
function toggle(list, key, on) {
  return on ? [...list,key] : list.filter(x => x !== key);
}
export class ProfileEditor {
  constructor(h,cwd,role,team,profile,save,cancel,project,type) {
    this.type=type;
    this.h=h; this.cwd=cwd; this.role=role; this.team=team; this.save=save; this.cancel=cancel;
    // The profile as opened plus the person's edits. Each page shows it fitted to the current agent,
    // so switching agents hides settings without dropping them.
    this.page=0; this.p=openProfile(profile); this.error='';
    this.system=TextareaState.new({rows:6}); this.system.set_value(profile.system);
    this.first=TextareaState.new({rows:3,placeholder:team?'Leave blank to start without a task.':'Optional instructions to send with the flow task.'});
    this.first.set_value(profile.first);
    const override=profile.model || profile.effort ? selection(h,profile,project) : null;
    this.model=new ModelPicker(h,cwd,override,selection(h,null,project),'Project default');
    this.search=input('','Search skills…'); this.search.on('change',(_,cx)=>cx.notify());
  }
  close() {
    this.closed=true;
    this.model.close();
    for (const s of [this.system,this.first,this.search]) s.release();
  }
  // null when the agent is not one this mod knows.
  fit() {
    const agent=this.model.current().agent;
    return agentIds.includes(agent) ? fitProfile(this.p,agent) : null;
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
      const c=this.model.current(), choice=this.model.choice;
      if (!c.model) throw new Error(`Choose a model for ${agentTitle(c.agent)}.`);
      if (!agentIds.includes(c.agent)) throw new Error(`Unknown agent: ${c.agent}. Choose another agent on the Agent and model page.`);
      const p=fitForSave(this.p,c.agent,{system:this.system.value().trim(),first:this.first.value().trim(),
        agent:choice?.agent || '',model:choice?.model || '',effort:choice?.effort || ''});
      validateProfile(p,this.role,this.team,c.agent,this.h);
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
  // Edits go to this.p; what is shown and checked comes from the fitted copy f.
  skills(fit) {
    const t=theme(), p=this.p, f=fit.profile, agent=this.model.current().agent, meta=agents[agent], title=agentTitle(agent);
    if (this.role==='opinion') return text('Second Opinion does not use project context or skills. Choose another role to enable skills.',t.muted);
    const q=this.search.value().trim().toLowerCase();
    const shown=(this.list||[]).filter(s=>!q || s.id.toLowerCase().includes(q));
    const on=f.mode!=='none', pick=meta.skills.includes('pick');
    const hint=!f.mode ? chooseAgain(p,agent,'mode') :
      f.mode==='pick' ? 'Only the selected skills load, from this machine. Skills do not grant tool permissions.' :
      f.mode==='none' ? (pick ? 'Skills are off. Check a skill to load only the skills you select.' : 'Skills are off. Check a skill to turn discovery on and add it.') :
      pick ? `${title} discovers skills on this machine and in the project. Selected skills are added. Skills do not grant tool permissions.` :
      `${title} always discovers its own skills; selected skills are added.`;
    return v_flex().gap(8).size_full()
      .child(row().children(Object.keys(modeNames).filter(mode=>meta.skills.includes(mode)).map(mode=>button('mode-'+mode,modeNames[mode],()=>{ p.mode=mode; },f.mode===mode,modeTips[mode])))
        .child(slot(div())).child(button('rescan',this.loading?'Scanning…':'Refresh',cx=>this.scan(cx))))
      .child(row().child(slot(field(this.search))).child(text(`${on?p.skills.length:0} selected · ${shown.length} shown`,t.muted))
        .child(button('clear-skills','Clear',()=>{ p.skills=[]; if (f.mode==='pick') p.mode='none'; })))
      .child(text(hint,f.mode?t.muted:t.blocked,11.5).tooltip(hint))
      .child(v_flex().id('catalog').flex_1().min_h(0).overflow_y_scrollbar().gap(3)
        .when(!shown.length && !this.loading,e=>e.child(text('No matching skills.',t.muted)))
        .children(shown.map(s=>row().flex_shrink_0().rounded(6).bg(t.surface).px(5)
          .child(checkbox('skill-'+s.id,on && p.skills.includes(s.id),s.name,checked=>{
            p.skills=toggle(on?p.skills:[],s.id,checked);
            if (f.mode==='none') p.mode=pick?'pick':'auto';
            else if (f.mode==='pick' && !p.skills.length) p.mode='none';
          },s.file)).child(slot(text(s.id,t.dim,11).tooltip(s.file))))));
  }
  permissions(fit) {
    const t=theme(), p=this.p, f=fit.profile, agent=this.model.current().agent, meta=agents[agent], title=agentTitle(agent);
    const options=availableTools(this.role,this.team,agent), mcp=p.mcp ?? this.h.mcp;
    const again=f.approval ? '' : chooseAgain(p,agent,'approval');
    const missing=fit.hidden.length ? `Not available on ${title}: ${fit.hidden.join(', ')}` : '';
    return v_flex().gap(10).size_full()
      .child(row().child(label('APPROVAL')).children(meta.approvals.map(a=>button('approval-'+a,approvalNames[a] || a,()=>{p.approval=a;},f.approval===a)))
        .when(Boolean(again),el=>el.child(slot(text(again,t.blocked,11.5).tooltip(again)))))
      .child(row().child(label('MCP ACCESS'))
        .child(button('mcp-default',this.h.mcp?'Default: on':'Default: off',()=>{delete p.mcp;},p.mcp===undefined))
        .child(button('mcp-on','On',()=>{p.mcp=true;},p.mcp===true))
        .child(button('mcp-off','Off',()=>{p.mcp=false;},p.mcp===false)))
      .child(text(mcp?'Configured MCP servers can read or change data. '+(meta.mcp.includes('read')?'Parallel flow steps use only tools marked read-only.':`Parallel flow steps run without MCP on ${title}.`):
        'MCP tools are disabled. Shell commands can write files and access the network.',t.muted,11.5))
      .child(v_flex().id('tools').flex_1().min_h(0).overflow_y_scrollbar().gap(5)
        .children(options.map(k=>row().flex_shrink_0().px(6).rounded(6).bg(t.surface)
          .child(div().w(145).child(checkbox('tool-'+k,f.tools.includes(k),k,on=>{p.tools=toggle(p.tools,k,on);})))
          .child(slot(text(toolNames[k],risky(k)?t.blocked:t.muted)))))
      ).when(Boolean(missing),el=>el.child(text(missing,t.blocked,11.5).tooltip(`${missing}. Saving for ${title} leaves ${fit.hidden.length>1?'them':'it'} out.`)))
      .child(text(f.tools.some(risky)?'Can modify files · This role must run alone in a flow stage.':'Built-in file editing and shell tools are off.',f.tools.some(risky)?t.blocked:t.accent,11.5));
  }
  render() {
    const t=theme(), agent=this.model.current().agent, fit=this.fit(), f=fit?.profile || this.p;
    const count=f.mode && f.mode!=='none' && this.p.skills.length;
    const page=!fit && this.page!==3 ? text(`Unknown agent: ${agent}. Choose another agent on the Agent and model page.`,t.blocked) :
      this.page===0?this.prompts():this.page===1?this.skills(fit):this.page===2?this.permissions(fit):this.model.render();
    const tabs=['Instructions',`Skills · ${f.mode ? count || modeNames[f.mode] : 'Choose again'}`,`Tools · ${f.approval ? f.tools.length : 'Choose again'}`];
    return v_flex().size_full().gap(10)
      .child(row().child(slot(text(`${roleName(this)}  /  ${this.team?'Project team':'Flow step'}`,t.foreground,16).font_semibold()))
        .child(text(`${agentTitle(agent)} · ${this.h.title} · ${this.cwd.split(/[\\/]/).pop()}`,t.muted).tooltip(this.cwd)))
      .child(row().children(tabs.map((name,i)=>
        button('page-'+i,name,cx=>{this.page=i;this.error='';if(i===1 && !this.list)this.scan(cx);},this.page===i)))
        .child(button('page-model','Agent and model',cx=>this.openModel(cx),this.page===3)))
      .child(div().flex_1().min_h(0).child(page))
      .child(text(this.error || 'Open sessions are unchanged. Herdr saves these settings and messages, so do not enter secrets.',this.error?t.blocked:t.muted,11.5).tooltip(this.error))
      .child(row().child(button('reset','Restore defaults',()=>this.save(null))).child(slot(div()))
        .child(button('cancel-profile','Cancel',this.cancel))
        .child(button('save-profile',this.team?'Save project profile':'Apply to step',()=>this.apply(),true)));
  }
}
