import { div } from 'gpui-kit';
import { v_flex } from 'gpui-base';
import { exec, theme } from 'herdr';
import { button, field, input, label, row, slot, text } from './ui.js';
import { agents, agentTitle, validModel } from './agents.js';
import { choiceTitle, latestOnly, listModels, requireModel, typedChoice } from './models.js';

// A choice is { agent, model, effort }. Switching agents never picks a model.
// inheritName: what the picker falls back to without a choice, such as "Project default".
export class ModelPicker {
  constructor(h,cwd,choice,inherited,inheritName) {
    this.h=h; this.cwd=cwd; this.choice=choice; this.inherited=inherited; this.inheritName=inheritName;
    this.search=input('','Search models or providers…');
    this.search.on('change',(_,cx)=>cx.notify());
    this.exact=input('','Or enter an exact model ID');
    this.exact.on('submit',(_,cx)=>{this.useTyped();cx.notify();});
    this.catalog=null; this.loaded=null; this.loading=false; this.error=''; this.hint='';
    this.begin=latestOnly();
  }
  close() { this.closed=true; this.search.release(); this.exact.release(); }
  current() { return this.choice || this.inherited; }
  // Saving or launching uses an ID still in the field, as Enter would, or says why it cannot.
  validate() {
    if (this.loading) throw new Error('The model list is still loading.');
    if (this.error) throw new Error(this.error);
    this.takeTyped();
    const c=this.current();
    if (!c.model) throw new Error(`Choose a model for ${agentTitle(c.agent)}.`);
    if (!this.catalog || this.loaded!==c.agent) throw new Error('The model list is not loaded. Choose Refresh.');
    requireModel(this.h,this.catalog,c);
    return this.choice;
  }
  // Loads the catalog of the current agent. Only the latest load's result is shown.
  load(cx) {
    const agent=this.current().agent;
    if (this.loading===agent) return;
    const latest=this.begin();
    this.loading=agent; this.error=''; this.catalog=null;
    cx.spawn(async context=>{
      let catalog=null, error='';
      try {
        const result=await listModels(this.h,agent,this.cwd,exec), list=[...result.list];
        const index=list.findIndex(m=>m.id===this.current().model);
        if (index>0) list.unshift(list.splice(index,1)[0]);
        catalog={...result,list};
      } catch (err) { error=err.message || String(err); }
      if (!latest()) return;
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
    this.choice=null; this.hint=''; this.exact.set_value('');
    if (this.loading || this.loaded!==this.inherited.agent) this.load(cx);
  }
  select(m) {
    const c=this.current(), effort=(m.efforts || []).includes(c.effort) ? c.effort : '';
    this.choice={agent:c.agent,model:m.id,effort}; this.hint=''; this.exact.set_value('');
  }
  // The field is shown only for an open list, so an ID left in it for another list is not used.
  takeTyped() {
    const id=this.exact.value().trim(), c=this.current();
    if (!id || !this.catalog?.open || this.loaded!==c.agent) return;
    this.choice=typedChoice(this.catalog,c.agent,id,c.effort); this.hint='';
  }
  useTyped() {
    try { this.takeTyped(); } catch (err) { this.hint=err.message; }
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
        .child(button('inherit-model','Use '+this.inheritName.toLowerCase(),cx=>this.inherit(cx),!this.choice,
          `${this.inheritName}: ${choiceTitle(this.inherited)}`))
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
