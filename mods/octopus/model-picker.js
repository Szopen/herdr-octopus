import { div } from 'gpui-kit';
import { v_flex } from 'gpui-base';
import { exec, theme } from 'herdr';
import { button, field, input, label, row, slot, text } from './ui.js';
import { agents, agentTitle, validModel } from './agents.js';
import { listModels, modelTitle, requireModel } from './models.js';

// "<agent> · <model>" for buttons, cards and rows.
export function choiceTitle(choice, compact = false) {
  return agentTitle(choice.agent) + ' · ' + (choice.model ? modelTitle(choice,compact) : 'No model');
}

// A choice is { agent, model, effort }. Switching agents never picks a model.
export class ModelPicker {
  constructor(h,cwd,choice,inherited,inheritTitle) {
    this.h=h; this.cwd=cwd; this.choice=choice; this.inherited=inherited; this.inheritTitle=inheritTitle;
    this.search=input('','Search models or providers…');
    this.search.on('change',(_,cx)=>cx.notify());
    this.exact=input('','Or enter an exact model ID');
    this.exact.on('submit',(_,cx)=>{this.useTyped();cx.notify();});
    this.catalog=null; this.loaded=null; this.loading=false; this.error=''; this.hint='';
  }
  close() { this.closed=true; this.search.release(); this.exact.release(); }
  current() { return this.choice || this.inherited; }
  validate() {
    const c=this.current();
    if (this.loading) throw new Error('The model list is still loading.');
    if (this.error) throw new Error(this.error);
    if (!c.model) throw new Error(`Choose a model for ${agentTitle(c.agent)}.`);
    if (!this.catalog || this.loaded!==c.agent) throw new Error('The model list is not loaded. Choose Refresh.');
    requireModel(this.h,this.catalog,c);
    return this.choice;
  }
  // Loads the catalog of the current agent. A result for an agent no longer shown is dropped.
  load(cx) {
    const agent=this.current().agent;
    if (this.loading===agent) return;
    this.loading=agent; this.error=''; this.catalog=null;
    cx.spawn(async context=>{
      let catalog=null, error='';
      try {
        const result=await listModels(this.h,agent,this.cwd,exec), list=[...result.list];
        const index=list.findIndex(m=>m.id===this.current().model);
        if (index>0) list.unshift(list.splice(index,1)[0]);
        catalog={...result,list};
      } catch (err) { error=err.message || String(err); }
      if (this.loading!==agent) return;
      this.loading=false; this.loaded=agent; this.catalog=catalog; this.error=error;
      if (!this.closed) context.notify();
    });
  }
  pick(agent,cx) {
    if (agent===this.current().agent) return;
    this.choice={agent,model:'',effort:''}; this.hint=''; this.exact.set_value('');
    this.load(cx);
  }
  inherit(cx) {
    this.choice=null; this.hint='';
    if (this.loading || this.loaded!==this.inherited.agent) this.load(cx);
  }
  select(m) {
    const c=this.current(), effort=(m.efforts || []).includes(c.effort) ? c.effort : '';
    this.choice={agent:c.agent,model:m.id,effort}; this.hint='';
  }
  useTyped() {
    const c=this.current(), id=this.exact.value().trim(), listed=this.catalog?.list.find(m=>m.id===id);
    if (listed) { this.select(listed); return; }
    if (!this.catalog?.open || !agents[c.agent] || !validModel(c.agent,id)) { this.hint=`Enter a valid ${agentTitle(c.agent)} model ID.`; return; }
    const levels=agents[c.agent].efforts || [];
    this.choice={agent:c.agent,model:id,effort:levels.includes(c.effort) ? c.effort : ''}; this.hint='';
  }
  effort(level) {
    const c=this.current();
    this.choice={agent:c.agent,model:c.model,effort:level};
  }
  render() {
    const t=theme(), c=this.current(), meta=agents[c.agent], title=agentTitle(c.agent);
    const installed=Object.keys(this.h.agents || {}), list=this.catalog?.list || [], open=Boolean(this.catalog?.open);
    const active=list.find(m=>m.id===c.model);
    const typed=!active && open && Boolean(meta && c.model) && validModel(c.agent,c.model);
    const levels=active ? active.efforts || [] : typed ? meta.efforts || [] : [];
    const q=this.search.value().trim().toLowerCase();
    const shown=list.filter(m=>!q || `${m.id} ${m.name} ${m.provider || ''}`.toLowerCase().includes(q));
    const warning=this.error || this.hint || (!c.model ? `Choose a model for ${title}.` :
      this.catalog && !active && !typed ? 'Model unavailable on this machine. Choose a different one.' : '');
    const command=meta && c.model ? [meta.bin,...meta.plain(c)].join('  ') : '';
    return v_flex().size_full().gap(8)
      .when(installed.length>1 || !installed.includes(c.agent),el=>el.child(row().id('agents').h(34).flex_shrink_0().overflow_x_scrollbar().child(label('AGENT'))
        .children(installed.map(id=>button('agent-'+id,agentTitle(id),cx=>this.pick(id,cx),c.agent===id,
          `Switch to ${agentTitle(id)}. Choose one of its models next.`)))))
      .child(row().child(slot(text(c.model?choiceTitle(c):title,t.accent,14).font_semibold().tooltip(c.model || title)))
        .child(button('inherit-model',this.inheritTitle,cx=>this.inherit(cx),!this.choice,choiceTitle(this.inherited)))
        .child(button('models-refresh',this.loading?'Loading…':'Refresh',cx=>this.load(cx))))
      .child(row().child(slot(field(this.search))).child(text(`${this.h.title}  /  ${shown.length} models`,t.muted)))
      .when(open,el=>el.child(row().child(slot(field(this.exact)))
        .child(button('use-model','Use ID',()=>this.useTyped(),false,`Use this exact ${title} model ID`))))
      .child(v_flex().flex_1().min_h(0).id('model-results').overflow_y_scrollbar().gap(4)
        .when(!shown.length && !this.loading,el=>el.child(text(warning || 'No matching models.',t.muted)))
        .children(shown.map(m=>row().id('m-'+m.id).h(38).px(10).rounded(7).flex_shrink_0().cursor_pointer()
          .bg(c.model===m.id?t.selected:t.surface).hover(s=>s.bg(t.hover)).tooltip(m.id)
          .on_click((_,cx)=>{this.select(m);cx.notify();})
          .child(div().size(8).rounded(4).bg(c.model===m.id?t.accent:t.input))
          .child(slot(text(m.name || m.id,c.model===m.id?t.accent:t.foreground,13).font_medium()))
          .child(text(m.provider || '',t.muted,11.5)).child(div().w(62).child(text(m.context?Math.round(m.context/1000)+'K':'',t.muted)))
          .child(div().w(57).child(text(m.vision?'Vision':m.vision===false?'Text':'',t.dim,11))))))
      .child(row().id('thinking').h(34).flex_shrink_0().overflow_x_scrollbar().child(label('REASONING')).when(!levels.length,el=>el.child(text('—',t.dim)))
        .when(levels.length>0,el=>el.child(button('effort-default','Default',()=>this.effort(''),!c.effort)))
        .children(levels.map(level=>button('effort-'+level,level,()=>this.effort(level),c.effort===level))))
      .child(text(warning || command,warning?t.blocked:t.muted,11.5).tooltip(warning || command));
  }
}
