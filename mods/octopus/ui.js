import { div } from 'gpui-kit';
import { h_flex, Input, InputState, Textarea, Checkbox } from 'gpui-base';
import { focused, panes, run, setShared, theme } from 'herdr';
import { uid } from './runner.js';

// Pane props survive a restart. Consume navigation once, never replay a launch or pause a run on restore.
export function openWorkshop(intent, fleet) {
  const existing=panes().find(p=>p.mod==='octopus');
  if (existing && !intent && !fleet) return run('pane.focus',{pane:existing.pane});
  const ticket=uid();
  setShared('octopus.workshopRequest',{ticket,intent,fleet,cwd:focused()?.cwd});
  run('tab.new',{name:'Octopus Workshop',mod:'octopus',props:{ticket}});
}

export const row = () => h_flex().gap(7).items_center();
export const text = (s, color, size = 12) => div().text_size(size).text_color(color).truncate().child(s);
export const label = s => text(s, theme().dim, 11).font_semibold();
export const slot = el => div().flex_1().min_w(0).child(el);
export function button(id, title, action, primary = false, tip = '') {
  const t = theme();
  return h_flex().id(id).h(29).px(10).items_center().justify_center().rounded(7).cursor_pointer().flex_shrink_0()
    .bg(primary ? t.solid : t.raised).text_color(primary ? t.solid_foreground : t.foreground).text_size(12).font_medium()
    .hover(s => s.opacity(0.76)).tooltip(tip || title).on_click((_e,cx) => { action(cx); cx.notify(); }).child(title);
}
export function copyButton(view,id,title,value) {
  return button(id,view.copied?.id===id?'Copied':title,cx=>{
    cx.write_to_clipboard(typeof value==='function' ? value() : value);
    const token=view.copied={id};
    cx.timer.after(1800,context=>{
      if (view.copied===token) { view.copied=null;context.notify(); }
    });
  },false,title);
}
export const input = (value = '', placeholder = '') => InputState.new({ value, placeholder });
export function field(state, height = 30, multiline = false) {
  const t = theme();
  return (multiline ? Textarea.new(state).p(9) : Input.new(state).px(9)).w_full().h(height).text_size(12.5).rounded(7)
    .bg(t.background).text_color(t.foreground).border_1().border_color(t.input);
}
export function checkbox(id, value, title, onChange, tip = '', disabled = false) {
  const t = theme();
  return div().id('hint-'+id).tooltip(tip || title).child(Checkbox.new(id).checked(value).disabled(disabled)
    .flex().flex_row().gap(7).items_center().cursor_pointer().p(5).rounded(6).hover(s => s.bg(t.hover))
    .on_change((next,cx) => { onChange(next,cx); cx.notify(); })
    .child(div().size(15).rounded(4).border_1().border_color(value ? t.accent : t.dim).bg(value ? t.accent : t.background)
      .text_color(t.background).flex().justify_center().items_center().child(value ? '✓' : ''))
    .child(text(title, value ? t.accent : t.muted)));
}
