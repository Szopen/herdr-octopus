import { div } from 'gpui-kit';
import { v_flex } from 'gpui-base';
import { exec, theme } from 'herdr';
import { button, field, input, label, row, slot, text } from './ui.js';
import { listModels, modelTitle, requireModel } from './models.js';

export class ModelPicker {
  constructor(h,cwd,choice,inherited,inheritTitle) {
    this.h=h; this.cwd=cwd; this.choice=choice; this.inherited=inherited; this.inheritTitle=inheritTitle;
    this.search=input('','Search models or providers…');
    this.search.on('change',(_,cx)=>cx.notify());
    this.list=[]; this.error='';
  }
  close() { this.closed=true; this.search.release(); }
  current() { return this.choice || this.inherited; }
  validate() {
    if (this.loading) throw new Error('The model list is still loading.');
    if (this.error) throw new Error(this.error);
    requireModel(this.h,this.list,this.current());
    return this.choice;
  }
  load(cx) {
    if (this.loading) return;
    this.loading=true; this.error='';
    cx.spawn(async context=>{
      try {
        const list=await listModels(this.h,this.cwd,exec);
        const index=list.findIndex(m=>m.selector===this.current().model);
        if(index>0) list.unshift(list.splice(index,1)[0]);
        this.list=list;
      }
      catch (err) { this.error=err.message; }
      finally { this.loading=false; if(!this.closed) context.notify(); }
    });
  }
  select(m) {
    const levels=m.thinking || [], old=this.current().effort;
    const effort=levels.includes(old) ? old : '';
    this.choice={model:m.selector,effort};
  }
  render() {
    const t=theme(), current=this.current(), active=this.list.find(m=>m.selector===current.model);
    const levels=active?.thinking || [];
    const q=this.search.value().trim().toLowerCase();
    const shown=this.list.filter(m=>!q || `${m.selector} ${m.name}`.toLowerCase().includes(q));
    const warning=this.error || (!this.loading && !active ? 'Model unavailable on this machine. Choose a different one.' : '');
    return v_flex().size_full().gap(8)
      .child(row().child(slot(text(modelTitle(current),t.accent,14).font_semibold().tooltip(current.model)))
        .child(button('inherit-model',this.inheritTitle,()=>{this.choice=null;},!this.choice,modelTitle(this.inherited)))
        .child(button('models-refresh',this.loading?'Loading…':'Refresh',cx=>this.load(cx))))
      .child(row().child(slot(field(this.search))).child(text(`${this.h.title}  /  ${shown.length} models`,t.muted)))
      .child(v_flex().flex_1().min_h(0).id('model-results').overflow_y_scrollbar().gap(4)
        .when(!shown.length && !this.loading,el=>el.child(text(warning || 'No matching models.',t.muted)))
        .children(shown.map(m=>row().id('m-'+m.selector).h(38).px(10).rounded(7).flex_shrink_0().cursor_pointer()
          .bg(current.model===m.selector?t.selected:t.surface).hover(s=>s.bg(t.hover)).tooltip(m.selector)
          .on_click((_,cx)=>{this.select(m);cx.notify();})
          .child(div().size(8).rounded(4).bg(current.model===m.selector?t.accent:t.input))
          .child(slot(text(m.name,current.model===m.selector?t.accent:t.foreground,13).font_medium()))
          .child(text(m.provider,t.muted,11.5)).child(div().w(62).child(text(m.contextWindow?Math.round(m.contextWindow/1000)+'K':'',t.muted)))
          .child(div().w(57).child(text(m.input?.includes('image')?'Vision':'Text',t.dim,11))))))
      .child(row().id('thinking').h(34).flex_shrink_0().overflow_x_scrollbar().child(label('REASONING')).when(!levels.length,el=>el.child(text('—',t.dim)))
        .when(levels.length>0,el=>el.child(button('effort-default','Default',()=>{this.choice={model:current.model,effort:''};},!current.effort)))
        .children(levels.map(level=>button('effort-'+level,level,()=>{this.choice={model:current.model,effort:level};},current.effort===level))))
      .child(text(warning || `omp  --model ${current.model}${current.effort?'  --thinking '+current.effort:''}`,warning?t.blocked:t.muted,11.5).tooltip(warning || current.model));
  }
}
