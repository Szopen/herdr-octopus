import { View, PathBuilder, div, svg } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { agents, closeOverlay, machines, panes, props, run, shared, terminals, theme } from 'herdr';
import { hosts } from './hosts.js';
import { button, label, row, slot, text } from './ui.js';
import { snapshot } from './graph.js';

const W = 196, H = 82, GAP = 12, LINK = 54, HEAD = 24;
const states = {working:'Working',blocked:'Needs input',idle:'Idle',done:'Done',error:'Failed',
  starting:'Starting',closed:'Closed',handedOff:'Handed off',offline:'Offline',queued:'Queued',skipped:'Not started',planned:'Planned'};
const color = (t,s) => s === 'error' || s === 'offline' ? t.blocked : s === 'handedOff' ? t.done :
  s === 'working' || s === 'blocked' || s === 'done' ? t[s] : t.muted;
const indicator = (t,state) => state === 'working'
  ? svg('mods/octopus-overview/spinner.svg').size(15).flex_none().text_color(t.working).spin(850)
  : div().size(8).rounded_full().bg(color(t,state));
const paint = (p,c) => globalThis.window.paint_path(p.build(),c).absolute().top(0).left(0).size_full();
const center = (n,i,height) => height/2 + (i-(n-1)/2)*(H+GAP);

// Join all outputs before forking into the next stage. A single shared stem
// represents the reviewed handoff, not a set of independent peer messages.
function handoff(left,right,height,c) {
  const mid=LINK/2, y=height/2, path=PathBuilder.stroke(1.6);
  for (let i=0;i<left;i++) {
    const from=center(left,i,height);
    path.move_to(0,from).cubic_bezier_to(mid,y,mid-5,from,6,y);
  }
  for (let i=0;i<right;i++) {
    const to=center(right,i,height);
    path.move_to(mid,y).cubic_bezier_to(LINK-2,to,LINK-6,y,mid+5,to);
    path.move_to(LINK-8,to-4).line_to(LINK-2,to).line_to(LINK-8,to+4);
  }
  return div().relative().w(LINK).h(height).flex_none().child(paint(path,c));
}

function teamEdges(count,c) {
  const x = i => W/2 + i*(W+GAP);
  const path=PathBuilder.stroke(1.6).move_to(x(0),HEAD).line_to(x(0),5).line_to(x(count-1),5);
  for (let i=1;i<count;i++) {
    path.move_to(x(i),5).line_to(x(i),HEAD-2);
    path.move_to(x(i)-4,HEAD-8).line_to(x(i),HEAD-2).line_to(x(i)+4,HEAD-8);
  }
  return paint(path,c);
}

// Large rosters fan out above and below a single manager. No horizontal
// scrolling, and no peer appears to hand off to another peer.
function branches(count, width, up, color) {
  const mid=width/2, start=up?HEAD:0, end=up?2:HEAD-2;
  const path=PathBuilder.stroke(1.6).move_to(mid,start).line_to(mid,HEAD/2);
  for (let i=0;i<count;i++) {
    const x=mid+(i-(count-1)/2)*(W+GAP), tail=end+(up?5:-5);
    path.move_to(mid,HEAD/2).line_to(x,HEAD/2).line_to(x,end);
    path.move_to(x-4,tail).line_to(x,end).line_to(x+4,tail);
  }
  return div().relative().h(HEAD).w(width).child(paint(path,color));
}

export default class Overview extends View {
  init() {
    const p = props() ?? {};
    this.origin = p.origin;
    this.draft = p.draft;
    this.selected = p.flowId;
    this.teamDraft = p.team;
    this.mode = p.flowId ? 'flows' : p.team ? 'teams' : 'live';
  }
  focus(address) {
    if (!terminals().some(t => t.address===address && t.state==='live')) return;
    closeOverlay(props().overlay);
    if (this.origin) closeOverlay(this.origin);
    if (agents().some(a=>a.address===address)) run('agent.focus',{terminal:address});
    else run(panes().some(p=>p.terminal===address)?'pane.focus':'terminal.peek',{terminal:address});
  }
  card(node,t) {
    const {address,state,name,host,agent,turn,detail} = node;
    const active = ['working','blocked','error'].includes(state);
    const caption = [host,agent,address?.split('/').pop()].filter(Boolean).join('  /  ');
    const info = [name,caption,detail,address && 'Open terminal'].filter(Boolean).join('\n');
    return v_flex().w(W).h(H).flex_none().justify_between().p(10).rounded(9).bg(t.surface)
      .border_1().border_color(active?color(t,state):t.border).tooltip(info)
      .when(!address && (state==='queued'||state==='planned'||state==='skipped'),el=>el.border_dashed())
      .when(Boolean(address),el=>el.id('agent-'+address).cursor_pointer().hover(s=>s.bg(t.hover).border_color(t.accent))
        .on_click(()=>this.focus(address)))
      .child(row().child(slot(text(name,t.foreground,13).font_semibold()))
        .when(Boolean(address),el=>el.child(text('↗',t.dim,12))))
      .child(text(caption,t.muted,11.5))
      .child(row().child(indicator(t,state)).child(slot(text(states[state] || state,color(t,state),11.5).font_medium()))
        .when(turn>0,el=>el.child(text('Turn '+turn,t.dim,11))));
  }
  board(category,title,info,body,t) {
    return v_flex().gap(9).flex_none().p(13).rounded(12).bg(t.background)
      .child(row().child(label(category)).child(text(title,t.foreground,14).font_semibold())
        .child(slot(text(info,t.muted,11.5).tooltip(info))))
      .child(body);
  }
  flow(flow,t) {
    const {columns,stage,closed,preview} = flow;
    const height = Math.max(...columns.map(g=>g.length))*(H+GAP)-GAP;
    const parts=[];
    columns.forEach((group,i)=>{
      const current = i===stage-1 && !closed;
      if (i) parts.push(div().pt(HEAD).flex_none().child(handoff(columns[i-1].length,group.length,height,i<stage?t.accent:t.dim)));
      parts.push(v_flex().w(W).flex_none()
        .child(text(`STAGE ${i+1}${group.length>1?'   /   PARALLEL':''}`,current?t.accent:t.dim,11).h(HEAD).font_semibold())
        .child(v_flex().h(height).justify_center().gap(GAP).children(group.map(n=>this.card(n,t)))));
    });
    const summary = preview ? 'Preview only · No agents started' : `${closed?'Archived · ':''}Stage ${stage} of ${columns.length}   /   ${flow.task}`;
    return this.board(preview?'DRAFT':'FLOW',flow.name,summary,
      h_flex().id('flow-'+flow.id).h(height+HEAD+9).overflow_x_scrollbar().children(parts),t);
  }
  team(team,t) {
    const nodes=team.manager?[team.manager,...team.members]:team.members;
    const connected=team.manager && team.members.length>0;
    const info=team.preview ? `${team.host}   /   ${nodes.length} members   /   ${connected?'Manager dispatch · No stage order':'Independent agents'}` :
      `${team.host}   /   ${nodes.length} live   /   ${team.id.slice(-6)}`;
    const cards=list=>h_flex().justify_center().gap(GAP).children(list.map(n=>this.card(n,t)));
    let body;
    if (!connected) {
      body=cards(nodes).flex_wrap();
    } else if (nodes.length>4) {
      const split=Math.ceil(team.members.length/2), width=split*(W+GAP)-GAP;
      body=v_flex().items_center()
        .child(cards(team.members.slice(0,split)))
        .child(branches(split,width,true,t.accent))
        .child(this.card(team.manager,t))
        .child(branches(team.members.length-split,width,false,t.accent))
        .child(cards(team.members.slice(split)));
    } else {
      body=v_flex().relative().w(nodes.length*(W+GAP)-GAP).pt(HEAD)
        .child(teamEdges(nodes.length,t.accent)).child(cards(nodes));
    }
    return this.board(team.preview?'PREVIEW':'TEAM',team.name,info,body,t);
  }
  render() {
    const t=theme(), data=snapshot(hosts,shared('octopus.history') || [],terminals(),agents(),machines(),this.draft);
    const {counts,teams,flows,independent,preview}=data;
    const selected=flows.find(f=>f.id===this.selected) || flows[0];
    const items=[];
    if (this.mode==='preview' && preview) items.push(this.flow(preview,t));
    if (this.mode==='flows' && selected) {
      items.push(row().h(36).id('runs').overflow_x_scrollbar().children(flows.map(f=>
        button('run-'+f.id,(f.closed?'Archived · ':'')+f.name+' / '+f.id.slice(-5),()=>{this.selected=f.id;},selected===f,f.task))));
      items.push(this.flow(selected,t));
    }
    if (this.mode==='live') {
      for (const f of flows) if (!f.closed || f.columns.some(g=>g.some(n=>n.address))) items.push(this.flow(f,t));
      if (independent.length) items.push(this.board('AGENTS','Independent',`${independent.length} live`,
        h_flex().flex_wrap().gap(GAP).children(independent.map(n=>this.card({...n,name:n.project?`${n.project} / ${n.name}`:n.name},t))),t));
    }
    if (this.mode==='teams' && this.teamDraft) {
      const draft=this.teamDraft;
      const nodes=draft.members.map(m=>({...m,host:draft.host,state:'planned'}));
      const manager=draft.managed ? nodes.find(n=>n.role==='manager') : null;
      items.push(this.team({id:'draft',name:draft.name,host:draft.host,preview:true,manager,members:nodes.filter(n=>n!==manager)},t));
    }
    if (this.mode==='live' || this.mode==='teams') for (const group of teams) items.push(this.team(group,t));
    const empty=this.mode==='flows'?'Start a flow in Octopus to see stages and handoffs.':this.mode==='teams'?'Open a project team in Octopus to see its members.':'No active agents or flows on configured machines.';
    return v_flex().size_full().bg(t.popover).p(18).gap(13).text_color(t.foreground).text_size(12)
      .child(row().child(slot(text('Octopus  /  Overview',t.foreground,19).font_semibold()))
        .children(Object.entries(counts).map(([s,n])=>row().mr(10)
          .when(n>0,el=>el.child(indicator(t,s))).child(text(`${n} ${states[s]}`,n?color(t,s):t.dim,12))))
        .child(button('close',this.origin?'Back':'Close',()=>closeOverlay(props().overlay))))
      .child(row().children([['live','Live overview'],['flows','Flows · '+flows.length],['teams','Teams · '+teams.length],
        ...(preview?[['preview','Flow preview']]:[])].map(([key,title])=>button('view-'+key,title,()=>{this.mode=key;},this.mode===key)))
        .child(slot(div())).child(text('Live status  ·  Select an agent to open its terminal',t.muted,11.5)))
      .child(v_flex().id('boards-'+this.mode).flex_1().min_h(0).overflow_y_scrollbar().gap(12)
        .when(!items.length,el=>el.child(div().p(22).child(text(empty,t.muted,13)))).children(items))
      .child(text('Flow arrows show stage handoffs. Team arrows show the manager’s roster, not individual messages.',t.muted,11.5));
  }
}
