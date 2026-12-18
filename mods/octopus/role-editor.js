import { div } from 'gpui-kit';
import { v_flex, TextareaState } from 'gpui-base';
import { shared, setShared, theme } from 'herdr';
import { button, field, input, label, row, slot, text } from './ui.js';
import { asMember, defaultTeam, initialTypes, presets, roleDraft, roster } from './roster.js';
import { hosts } from './hosts.js';
import { defaultModel } from './models.js';
import { Wand } from './wand.js';

export const types = () => shared('octopus.types') ?? initialTypes;
export const teams = () => shared('octopus.teams') ?? {};
export const membersFor = key => roster(teams()[key] || defaultTeam,types());
export class RoleEditor {
  constructor(key,project,line,finish) {
    this.key=key; this.project=project; this.line=line; this.finish=finish;
    this.ids=key ? [...(teams()[key] || defaultTeam)] : [];
    this.name=input('','e.g. Sound Designer');
    this.brief=TextareaState.new({rows:7,placeholder:'Responsibilities, permissions, resources, and expected deliverables…'});
    this.wand=new Wand();
    this.message='';
  }
  close() { this.wand.close(); this.name.release(); this.brief.release(); }
  edit(type) {
    this.wand.close();
    this.draft=type || {id:'r'+Math.floor(Math.random()*0x10000000000).toString(16).padStart(10,'0'),title:'',brief:'',access:'read'};
    this.name.set_value(this.draft.title); this.brief.set_value(this.draft.brief);
    this.access=this.draft.access; this.confirm=null; this.message='';
  }
  save() {
    try {
      const list=types();
      const type=roleDraft({id:this.draft.id,title:this.name.value(),brief:this.brief.value(),access:this.access},list);
      const fresh=!this.draft.title;
      if (fresh && list.some(t=>t.id===type.id)) throw new Error('This role ID is already in use. Create the role again.');
      setShared('octopus.types',[type,...list.filter(t=>t.id!==type.id)]);
      this.wand.close();
      this.draft=null;
      if (fresh && this.line) { this.choose(asMember(type)); return; }
      if (fresh && this.key) {
        if (this.ids.length<8) {
          this.ids.push(type.id);
          this.message=`${type.title} added. Save the roster to apply the change.`;
        } else {
          this.message=`${type.title} saved. Remove a member before adding another.`;
        }
        return;
      }
      this.message=`${type.title} saved.`;
    } catch(e) { this.message=e.message; }
  }
  remove() {
    const id=this.draft.id;
    if (Object.values(teams()).some(ids=>ids.includes(id))) {this.message='Remove this role from all saved rosters before deleting it.';return;}
    if (this.confirm!==id) {this.confirm=id;this.message='Remove this role from the library? Saved flows keep their own copies.';return;}
    setShared('octopus.types',types().filter(t=>t.id!==id));
    this.wand.close();
    this.ids=this.ids.filter(x=>x!==id);this.draft=null;this.confirm=null;this.message='Role removed.';
  }
  choose(m) {
    if (this.line) {
      const changed=this.line.role!==m.role;
      const textOnly=m.role==='opinion' && (this.line.cli || this.line.io);
      if (changed && (this.line.profile || textOnly) && this.confirm!==m.role) {
        this.confirm=m.role;this.message=textOnly?'Second Opinion resets CLI and file settings. Select again to confirm.':'Changing roles resets this step’s profile. Select the role again to confirm.';return;
      }
      if (changed) {
        delete this.line.profile;
        if (textOnly) { delete this.line.cli; delete this.line.io; }
      }
      this.line.role=m.role;
      if (m.type) this.line.type=m.type; else delete this.line.type;
      this.finish(`${m.title} selected. Review the step instructions and save the flow.`);return;
    }
    if (this.ids.includes(m.role)) this.ids=this.ids.filter(id=>id!==m.role);
    else if (this.ids.length<8) this.ids.push(m.role);
    else {this.message='A team can have up to 8 members. Remove one before adding another.';return;}
    this.message='';
  }
  apply() {
    try {
      roster(this.ids,types());
      setShared('octopus.teams',{...teams(),[this.key]:this.ids});
      this.finish('Roster saved. Open a new team to use it. Existing sessions were not changed.');
    } catch(e) {this.message=e.message;}
  }
  form() {
    const t=theme(), existing=Boolean(this.draft.title), local=hosts[0];
    return v_flex().size_full().gap(10)
      .child(text(existing?'Edit agent type':'Create agent',t.foreground,20).font_semibold())
      .child(label('ROLE NAME')).child(field(this.name,34))
      .child(row().child(slot(label('RESPONSIBILITIES  /  PREPENDED TO ROLE INSTRUCTIONS')))
        .child(this.wand.button('wand-role',this.brief,'role',1800,local,defaultModel(local))))
      .child(div().flex_1().min_h(0).child(field(this.brief,170,true).h_full()))
      .child(row().child(label('DEFAULT TOOLS')).child(button('readonly','Read and advise',()=>{this.access='read';},this.access==='read'))
        .child(button('writing','Edit with approval',()=>{this.access='write';},this.access==='write')))
      .child(div().text_color(t.muted).child('Custom roles are available in every project. Customize the model, skills, initial message, and tools in each agent’s profile. Editing a role does not change saved flow copies or profile permissions.'))
      .when(Boolean(this.message),el=>el.child(text(this.message,t.blocked).tooltip(this.message)))
      .child(row().when(existing,e=>e.child(button('remove-type',this.confirm===this.draft.id?'Confirm removal':'Remove role',()=>this.remove())))
        .child(slot(div())).child(button('back-types','Cancel',()=>{this.wand.close();this.draft=null;this.confirm=null;this.message='';}))
        .child(button('save-type',existing?'Save role':this.line?'Create and select':'Create role',()=>this.save(),true)));
  }
  item(m) {
    const t=theme(), active=this.line?this.line.role===m.role:this.ids.includes(m.role);
    return row().flex_shrink_0().rounded(8).p(8).bg(active?t.selected:t.surface)
      .child(slot(v_flex().gap(4).child(text(m.title,t.foreground,13).font_medium()).child(text(m.brief,t.muted,11.5).tooltip(m.brief))))
      .when(Boolean(m.type),e=>e.child(button('edit-'+m.key,'Edit',()=>this.edit(m.type))))
      .when(Boolean(this.key || this.line),e=>e.child(button('use-'+m.key,this.line?(active?'Selected':'Select'):(active?'Remove':'+ Add'),()=>this.choose(m),!active).w(76)));
  }
  render() {
    if (this.draft) return this.form();
    const t=theme();
    return v_flex().size_full().gap(10)
      .child(row().child(slot(text(this.line?'Choose a role for this step':this.key?`Team · ${this.project}  /  ${this.ids.length} member${this.ids.length===1?'':'s'}`:'Role library',t.foreground,16).font_semibold()))
        .child(button('create-type','+ Create role',()=>this.edit(),true)))
      .child(text(this.line?'The flow keeps a copy of the role. Changing roles keeps the step instructions but resets its profile.':this.key?'Add or remove members to build the roster for this project. Members appear in the order you add them.':'Use custom roles in any project team or flow step.',t.muted,11.5))
      .child(v_flex().flex_1().min_h(0).id('type-library').overflow_y_scrollbar().gap(5)
        .child(label('CUSTOM ROLES')).children(types().map(type=>this.item(asMember(type))))
        .child(label('BUILT-IN ROLES').mt(7)).children(presets.filter(m=>!this.key || m.role!=='opinion').map(m=>this.item(m))))
      .child(text(this.message,t.accent,11.5).tooltip(this.message))
      .child(row().when(Boolean(this.key),e=>e.child(button('restore-team','Restore default roster',()=>{this.ids=[...defaultTeam];this.message='';})))
        .child(slot(div())).child(button('exit-types',this.key || this.line?'Cancel':'Back',()=>this.finish('')))
        .when(Boolean(this.key),e=>e.child(button('save-team','Save roster',()=>this.apply(),true))));
  }
}
