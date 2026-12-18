import { div } from 'gpui-kit';
import { v_flex, TextareaState } from 'gpui-base';
import { exec, theme } from 'herdr';
import { button, checkbox, field, input, label, row, slot, text } from './ui.js';
import { roleName } from './roster.js';
import { agentIds, agents, agentTitle } from './agents.js';
import { approvalNames, availableTools, catalog, chooseAgain, fitForSave, fitProfile, hubSkill, modeNames, openProfile, risky, skillName, toolNames, validateProfile } from './profiles.js';
import { choiceTitle, latestOnly, selection } from './models.js';
import { ModelPicker } from './model-picker.js';
import { Wand } from './wand.js';

const modeTips = {auto:'Use native skill discovery and add any skills you assign here.',
  pick:'Load only the skills you assign here.', none:'Load no skills.'};
const skillSource = id => hubSkill(id) ? 'Skill Hub' : id.startsWith('./') ? 'Project' : 'Home';
function toggle(list, key, on) {
  return on ? (list.includes(key) ? list : [...list,key]) : list.filter(x => x !== key);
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
    this.wand=new Wand();
    this.search=input('','Search names, paths or sources…'); this.search.on('change',(_,cx)=>cx.notify());
    this.hub=false; this.skillError=''; this.beginScan=latestOnly();
  }
  close() {
    this.closed=true;
    this.model.close();
    this.wand.close();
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
  openSkills(cx) {
    this.page=1; this.error='';
    if (!this.list) this.scan(cx);
  }
  scan(cx) {
    const hub=this.hub;
    if (this.role==='opinion' || (this.loading && this.scanningHub===hub)) return;
    const latest=this.beginScan(), assigned=this.p.mode==='none' ? [] : this.p.skills;
    this.loading=true; this.scanningHub=hub; this.skillError='';
    cx.spawn(async context => {
      try {
        const list=await catalog(this.h,this.cwd,exec,{hub,assigned});
        if (!latest() || this.closed) return;
        const index=new Map();
        for (const s of list) {
          index.set(s.id,s);
          for (const id of s.aliases || []) index.set(id,s);
        }
        this.list=list; this.skillIndex=index;
      } catch (e) {
        if (latest() && !this.closed) this.skillError=e.message || String(e);
      } finally {
        if (latest() && !this.closed) { this.loading=false; context.notify(); }
      }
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
      if (!this.loading && this.skillIndex) {
        const missing=p.skills.find(id=>!this.skillIndex.has(id));
        if (missing) throw new Error(`Skill not found: ${missing}. Remove it or refresh the catalog.`);
        const files=new Set();
        for (const id of p.skills) {
          const skill=this.skillIndex.get(id);
          if (files.has(skill)) throw new Error(`Skill ${id} is already selected through another path.`);
          files.add(skill);
        }
      }
      this.save(p);
    } catch (e) { this.error=e.message; }
  }
  prompts() {
    const choice=this.model.current();
    return v_flex().gap(8).size_full()
      .child(row().child(slot(label(this.model.choice?'AGENT AND MODEL  /  THIS PROFILE':'AGENT AND MODEL  /  PROJECT DEFAULT')))
        .child(button('pick-model',choiceTitle(choice)+'   ›',cx=>this.openModel(cx),false,'Choose the agent, model and reasoning level')))
      .child(row().child(slot(label(this.type?'ADDITIONAL INSTRUCTIONS  /  AFTER ROLE RESPONSIBILITIES':'ROLE INSTRUCTIONS  /  ADDED TO SYSTEM PROMPT')
        .tooltip(this.type?.brief || 'Role instructions'))).child(this.wand.button('wand-instructions',this.system,'instructions',6000,this.h,choice)))
      .child(div().flex_1().min_h(0).child(field(this.system,163,true).h_full()))
      .child(row().child(slot(label(this.team ? 'INITIAL MESSAGE  /  SENT WHEN THE AGENT OPENS' : 'INITIAL MESSAGE  /  SENT WITH THE FLOW TASK')))
        .child(this.wand.button('wand-initial',this.first,'initial',3000,this.h,choice)))
      .child(field(this.first,130,true));
  }
  unassign(id) {
    const p=this.p;
    p.skills=id===undefined ? [] : p.skills.filter(s=>s!==id);
    if (!p.skills.length && p.mode==='pick') p.mode='none';
    this.error='';
  }
  skills(fit) {
    const t=theme(), p=this.p, f=fit.profile, agent=this.model.current().agent, meta=agents[agent], title=agentTitle(agent);
    if (this.role==='opinion') return text('Second Opinion does not use project context or skills. Choose another role to enable skills.',t.muted);
    const assigned=f.mode==='none' ? [] : p.skills, assignedByRow=new Map(), assignedNames=meta.skillsByName ? new Set() : null;
    for (const id of assigned) {
      const skill=this.skillIndex?.get(id);
      if (skill) assignedByRow.set(skill,id);
      assignedNames?.add(skillName(id).toLowerCase());
    }
    const query=this.search.value().toLowerCase().trim().split(/\s+/).filter(Boolean);
    const shown=(this.list || []).filter(s=>{
      if (!this.hub && hubSkill(s.id) && !assignedByRow.has(s)) return false;
      if (!query.length) return true;
      const haystack=`${s.name} ${s.id} ${skillSource(s.id)}`.toLowerCase();
      return query.every(word=>haystack.includes(word));
    });
    const pick=meta.skills.includes('pick');
    const hint=!f.mode ? chooseAgain(p,agent,'mode') :
      f.mode==='pick' ? 'Only the assigned skills load. Skills do not grant tool permissions.' :
      f.mode==='none' ? (pick ? 'Assign a skill to turn on Selected only.' : `Assign a skill to turn on Discovery for ${title} and add your selection.`) :
      `${title} discovers its own skills and adds your selections. Removing an assignment does not disable discovery.`;
    const message=this.skillError || (this.loading ? 'Refreshing skills…' : query.length ? 'No skills match this search.' : 'No skills found on this host or in this project.');
    return v_flex().gap(8).size_full()
      .child(row().h(34).flex_none()
        .children(Object.keys(modeNames).filter(mode=>meta.skills.includes(mode)).map(mode=>button('mode-'+mode,modeNames[mode],()=>{
          p.mode=mode; this.error='';
          if (mode==='none') p.skills=[];
        },f.mode===mode,modeTips[mode])))
        .child(slot(div())).child(button('skill-hub',this.hub ? 'Hide Skill Hub' : 'Show Skill Hub',cx=>{
          this.hub=!this.hub; this.scan(cx);
        },this.hub,'Browse skills stored in the Skill Hub, including disabled Godot skills. Assigning one only affects this profile.'))
        .child(button('rescan',this.loading?'Scanning…':'Refresh',cx=>this.scan(cx),false,'Reload skills from this host and project')))
      .child(text(hint,f.mode?t.muted:t.blocked,11.5).tooltip(hint))
      .child(row().child(slot(label(`ASSIGNED · ${assigned.length}`)))
        .when(assigned.length>0,el=>el.child(button('clear-skills','Clear',()=>this.unassign()))))
      .child(v_flex().id('assigned-skills').h(assigned.length ? Math.min(4,assigned.length)*32 : 18).flex_none().overflow_y_scrollbar().gap(3)
        .when(!assigned.length,el=>el.child(text('No skills assigned.',t.muted)))
        .children(assigned.map(id=>{
          const skill=this.skillIndex?.get(id), missing=this.skillIndex && !skill && !this.loading;
          return row().flex_shrink_0().rounded(6).bg(t.surface).px(6)
            .child(slot(text(skillName(id),missing?t.blocked:t.accent).tooltip(id)))
            .child(text(missing?'Not found':skillSource(id),missing?t.blocked:t.dim,11))
            .child(button('remove-skill-'+id,'Remove',()=>this.unassign(id),false,`Remove ${skillName(id)} from this profile`));
        })))
      .child(row().child(slot(field(this.search))).child(text(`${shown.length} shown`,t.muted))
        .when(query.length>0,el=>el.child(button('clear-skill-search','Reset search',()=>this.search.set_value('')))))
      .when(Boolean(this.skillError && shown.length),el=>el.child(text(this.skillError,t.blocked,11.5).tooltip(this.skillError)))
      .child(v_flex().id('catalog').flex_1().min_h(0).overflow_y_scrollbar().gap(3)
        .when(!shown.length,e=>e.child(text(message,this.skillError?t.blocked:t.muted).tooltip(message)))
        .children(shown.map(s=>{
          const selected=assignedByRow.get(s), conflict=!selected && assignedNames !== null && assignedNames.has(s.name.toLowerCase());
          const tip=conflict ? `Remove the other ${s.name} skill before assigning this one. ${title} cannot load two selections with the same name.` : s.file;
          return row().flex_shrink_0().rounded(6).bg(t.surface).px(5)
            .child(slot(checkbox('skill-'+s.id,Boolean(selected),s.name,checked=>{
              if (!checked) { this.unassign(selected || s.id); return; }
              if (selected || conflict) return;
              p.skills=toggle(p.skills,s.id,true);
              if (p.mode==='none') p.mode=pick?'pick':'auto';
              this.error='';
            },tip,conflict)))
            .child(text(skillSource(s.id),t.dim,11).tooltip(s.id));
        })));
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
        button('page-'+i,name,cx=>{if(i===1) this.openSkills(cx); else {this.page=i;this.error='';}},this.page===i)))
        .child(button('page-model','Agent and model',cx=>this.openModel(cx),this.page===3)))
      .child(div().flex_1().min_h(0).child(page))
      .child(text(this.error || 'Open sessions are unchanged. Herdr saves these settings and messages, so do not enter secrets.',this.error?t.blocked:t.muted,11.5).tooltip(this.error))
      .child(row().child(button('reset','Restore defaults',()=>this.save(null))).child(slot(div()))
        .child(button('cancel-profile','Cancel',this.cancel))
        .child(button('save-profile',this.team?'Save project profile':'Apply to step',()=>this.apply(),true)));
  }
}
