import { View, PathBuilder, div, svg } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { agents, checking, closeOverlay, machines, panes, props, run, setShared, shared, terminals, theme } from 'herdr';
import { hosts } from './hosts.js';
import { button, copyButton, label, openWorkshop, row, slot, text } from './ui.js';
import { snapshot } from './graph.js';
import { changeRunHistory, pauseRun, startController } from './runner.js';

const MOD = 'octopus-overview', TITLE = 'Mission Control', DECK_FLOW = 'octopus.deckFlow';

const W = 196, H = 82, GAP = 12, LINK = 54, HEAD = 24;
const states = {working:'Working',blocked:'Needs input',idle:'Idle',done:'Done',error:'Failed',
  starting:'Starting',closed:'Closed',handedOff:'Handed off',offline:'Offline',queued:'Queued',skipped:'Not started',planned:'Planned',
  paused:'Paused',manual:'Manual advance',handoff:'Awaiting handoff'};
const color = (t,s) => s === 'error' || s === 'offline' || s === 'paused' ? t.blocked : s === 'handedOff' ? t.done :
  s === 'working' || s === 'blocked' || s === 'done' ? t[s] : t.muted;
const indicator = (t,state) => state === 'working'
  ? svg('mods/octopus-overview/spinner.svg').size(15).flex_none().text_color(t.working).spin(850)
  : div().size(8).flex_none().rounded_full().bg(color(t,state));
const status = (t,state,title = states[state] || state) =>
  row().child(indicator(t,state)).child(text(title,color(t,state),11.5).font_medium());
const pill = (t,title,c=t.muted) =>
  div().px(7).py(3).flex_none().rounded_full().bg(t.raised).child(text(title,c,11).font_medium());
const paragraph = (value,c) => div().min_w(0).whitespace_normal().text_color(c).child(value);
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

// Large rosters fan out above and below a single manager; peers don't
// appear to hand off to one another.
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
  init(_p,cx) {
    const p = props() ?? {};
    this.overlay = p.overlay;
    if (this.overlay) {
      this.origin = p.workshop || p.origin;
      this.parentOverlay=p.origin;
      this.draft = p.draft;
      this.teamDraft = p.team;
    } else if (!checking()) {
      this.controller = startController(cx);
    }
    this.selected = {};
    this.archived = {};
    this.hideRuns = false;
    this.target = !this.draft && p.flowId;
    this.mode = this.draft ? 'preview' : this.teamDraft ? 'teams' : 'live';
  }
  close() {
    this.controller?.stop();
  }
  openDeck(flowId) {
    const deck = panes().find(p=>p.mod===MOD);
    if (deck) {
      if (flowId) setShared(DECK_FLOW,flowId);
      if (!this.origin) run('pane.focus',{pane:deck.pane});
    } else {
      // A pane is saved to the core layout. Only a saved run ID may follow it.
      const args = {name:TITLE,mod:MOD};
      if (flowId) args.props = {flowId};
      if (this.origin) args.focus = false;
      run('tab.new',args);
    }
    if (!this.origin) closeOverlay(this.overlay);
  }
  workshop(options) {
    if (this.overlay) closeOverlay(this.overlay);
    if (this.parentOverlay) closeOverlay(this.parentOverlay);
    if (!options && this.origin && !this.parentOverlay) return;
    openWorkshop(options?.inspect || options);
  }
  edit(node,skills) {
    if (node.preview) {
      setShared('octopus.inspect',{origin:this.origin,...node.edit,skills});
      closeOverlay(this.overlay);
    } else this.workshop({inspect:{...node.edit,skills}});
  }
  terminal(address,peek) {
    if (!terminals().some(t=>t.address===address && t.state==='live')) return;
    if (peek) {
      run('terminal.peek',{terminal:address});
      return;
    }
    const agent = agents().some(a=>a.address===address), pane = !agent && panes().find(p=>p.terminal===address);
    if (!agent && !pane) return;
    if (this.overlay) closeOverlay(this.overlay);
    if (this.parentOverlay) closeOverlay(this.parentOverlay);
    if (agent) run('agent.focus',{terminal:address});
    else run('pane.focus',{pane:pane.pane});
  }
  card(node,t) {
    const {id,address,state,name,host,agent,turn,detail} = node;
    const selected = this.inspected===id;
    if (selected) this.inspectedNode = node;
    const active = state==='working' || state==='blocked' || state==='error';
    const caption = [host,node.edit || node.role ? agent : node.project || agent].filter(Boolean).join('  ·  ');
    const info = [name,caption,node.error || node.note || detail,'Select to inspect'].filter(Boolean).join('\n');
    return v_flex().id('card-'+id).w(W).h(H).flex_none().justify_between().p(10).rounded(9).bg(selected?t.selected:t.surface)
      .border_1().border_color(selected?t.accent:active?color(t,state):t.border).tooltip(info)
      .when(!address && (state==='queued'||state==='planned'||state==='skipped'),el=>el.border_dashed())
      .cursor_pointer().hover(s=>s.bg(t.hover).border_color(t.accent))
      .on_click((_e,cx)=>{this.inspected=id;cx.notify();})
      .child(row().child(slot(text(name,t.foreground,13).font_semibold()))
        .child(text(selected?'●':'›',selected?t.accent:t.dim,14)))
      .child(text(caption,t.muted,11.5))
      .child(row().child(slot(status(t,state))).when(turn>0,el=>el.child(text('Turn '+turn,t.dim,11))));
  }
  inspect(node,t) {
    const panel = v_flex().id('agent-inspector').gap(10).min_h(0).min_w(0).p(13).rounded(12).bg(t.background)
      .border_1().border_color(t.border).overflow_y_scrollbar()
      .when(this.compact,el=>el.max_h(220).flex_none())
      .when(!this.compact,el=>el.w(278).h_full().flex_none())
      .child(row().child(slot(label('AGENT INSPECTOR'))).when(Boolean(node),el=>
        el.child(button('clear-inspector','Clear',()=>{this.inspected=null;}))));
    if (!node) return panel.child(paragraph('Select a card to inspect its status, open its terminal, or edit its Octopus settings.',t.muted));
    const {name,state,host,agent,turn,address,path,project,stage,task,note,detail,error,preview} = node;
    const editable = Boolean(node.edit && (!preview || this.origin));
    const field = (name,value,c=t.foreground) => v_flex().gap(3).flex_none().child(label(name)).child(paragraph(value,c));
    return panel.child(v_flex().gap(5).flex_none()
      .child(paragraph(name,t.foreground).text_size(16).font_semibold())
      .child(row().flex_wrap().child(status(t,state)).when(stage>0,el=>el.child(pill(t,'Stage '+stage)))
        .when(turn>0,el=>el.child(pill(t,'Turn '+turn)))))
      .child(row().flex_wrap().flex_none()
        .when(Boolean(address && node.canFocus),el=>el.child(button('focus-terminal','Focus terminal',()=>this.terminal(address,false),true)))
        .when(Boolean(address),el=>el.child(button('peek-terminal','Peek terminal',()=>this.terminal(address,true))))
        .when(editable,el=>el.child(button('edit-profile',node.stage?'Edit step':'Edit profile',()=>this.edit(node,false)))
          .when(!node.cli,e=>e.child(button('edit-skills','Skills',()=>this.edit(node,true),false,'Edit skills in Workshop')))))
      .when(editable && !preview,el=>el.child(paragraph('Changes apply to future launches only.',t.muted)))
      .child(field('HOST',host))
      .when(Boolean(agent),el=>el.child(field('AGENT',agent)))
      .when(Boolean(project || path),el=>el.child(field('PROJECT',path || project)))
      .when(Boolean(address),el=>el.child(field('TERMINAL',address)))
      .when(Boolean(task),el=>el.child(field('TASK',task)).child(copyButton(this,'copy-task-'+node.id,'Copy prompt',task)))
      .when(Boolean(note),el=>el.child(field('STEP INSTRUCTIONS',note)).child(copyButton(this,'copy-note-'+node.id,'Copy instructions',note)))
      .when(Boolean(detail),el=>el.child(field(preview ? 'ROLE BRIEF' : 'TERMINAL TITLE',detail,t.muted)))
      .when(Boolean(error),el=>el.child(field('LAUNCH ERROR',error,t.blocked)));
  }
  board(category,title,info,body,t,actions) {
    return v_flex().gap(9).flex_none().min_w(0).p(13).rounded(12).bg(t.background)
      .border_1().border_color(t.border)
      .child(row().flex_wrap().child(slot(v_flex().gap(3).child(label(category))
        .child(text(title,t.foreground,15).font_semibold().tooltip(title))))
        .when(Boolean(actions),el=>el.child(actions)))
      .when(Boolean(info),el=>el.child(info))
      .child(body);
  }
  stageCards(flow,t,start=0,count=flow.columns.length,id='flow-'+flow.id) {
    const {columns,stage,closed,preview,paused,finished} = flow, end=start+count;
    if (!count) return paragraph('Add steps in Workshop to preview this flow.',t.muted);
    let largest=0;
    for (let i=start;i<end;i++) largest=Math.max(largest,columns[i].length);
    const height=largest*(H+GAP)-GAP, parts=[];
    for (let i=start;i<end;i++) {
      const group=columns[i], current=i===stage-1 && !closed && !finished;
      const state = preview ? 'Planned' : current ? (paused?'Paused':'Current') :
        i<stage-1 || (finished && i<stage) ? 'Complete' :
        i<stage ? 'Last started' : closed ? 'Not started' : 'Queued';
      if (i>start) parts.push(div().pt(HEAD).flex_none().child(handoff(columns[i-1].length,group.length,height,i<stage?t.accent:t.dim)));
      parts.push(v_flex().w(W).flex_none()
        .child(text(`STAGE ${i+1}  ·  ${state}${group.length>1?'  ·  Parallel':''}`,current?(paused?t.blocked:t.accent):t.dim,11).h(HEAD).font_semibold())
        .child(v_flex().h(height).justify_center().gap(GAP).children(group.map(n=>this.card(n,t)))));
    }
    return h_flex().id(id).min_w(0).h(height+HEAD+9).overflow_x_scrollbar().children(parts);
  }
  workflowCard(flow,node,id,t) {
    const {name,start,count,input,output,state} = node, selected=this.workflow===id;
    const range=count===1 ? `Stage ${start+1}` : `Stages ${start+1}–${start+count}`;
    const types=`${input} → ${output}`;
    const activity=flow.closed || flow.finished ? node.activity?.filter(n=>n.address) : node.activity;
    const summary=activity?.map(n=>`${n.agent || n.name} · ${states[n.state] || n.state}`).join(' / ');
    const details=activity?.map(n=>`${n.name} · ${n.agent || 'Agent'} · ${states[n.state] || n.state}${n.turn>0?' · Turn '+n.turn:''}`);
    const info=[name,`${range} · ${types}`,states[state],...(details || []),selected?'Click to hide agents':'Click to inspect agents'].join('\n');
    const attention=state==='working'||state==='blocked'||state==='error'||state==='offline'||state==='paused';
    return v_flex().id(id).w(W).h(H).flex_none().justify_between().p(10).rounded(9).bg(selected?t.selected:t.surface)
      .border_1().border_color(selected?t.accent:attention?color(t,state):t.border).tooltip(info)
      .when(state==='queued'||state==='planned'||state==='skipped',el=>el.border_dashed())
      .cursor_pointer().hover(s=>s.bg(t.hover).border_color(t.accent))
      .on_click((_e,cx)=>{this.workflow=selected?null:id;this.inspected=null;cx.notify();})
      .child(row().child(slot(text(name,t.foreground,13).font_semibold()))
        .child(text(selected?'●':'›',selected?t.accent:t.dim,14)))
      .child(text(summary || range,t.muted,11.5))
      .child(row().child(slot(status(t,state))).child(text(types,t.dim,11)));
  }
  pipelineCards(flow,t) {
    const {nodes}=flow.pipeline, parts=[];
    let selected;
    for (const node of nodes) {
      const id=`workflow-${flow.id}-${node.start}`;
      if (this.workflow===id) selected=node;
      if (parts.length) parts.push(handoff(1,1,H,node.start<flow.stage?t.accent:t.dim));
      parts.push(this.workflowCard(flow,node,id,t));
    }
    if (!parts.length) return paragraph('Connect workflows in Workshop to preview this pipeline.',t.muted);
    return v_flex().gap(9)
      .child(h_flex().id('pipeline-'+flow.id).min_w(0).h(H+9).overflow_x_scrollbar().children(parts))
      .when(Boolean(selected),el=>el
        .child(label('WORKFLOW  /  '+selected.name))
        .child(this.stageCards(flow,t,selected.start,selected.count,`workflow-stages-${flow.id}-${selected.start}`)));
  }
  selectRun(id) {
    this.selected[this.mode]=id;
    this.inspected=null;
    this.workflow=null;
    this.pendingAction=null;
  }
  runList(visible,total,selected,t) {
    const mode=this.mode, archived=Boolean(this.archived[mode]);
    const archivedCount=archived?visible.length:total-visible.length;
    const filter=(value,title)=>button(value?'archived-runs':'recent-runs',title,()=>{
      this.archived[mode]=value;
      this.selectRun(null);
    },archived===value);
    return v_flex().flex_none().min_h(0).gap(8).rounded(12).p(10).bg(t.background)
      .when(this.compact,el=>el.h(182)).when(!this.compact,el=>el.w(270).h_full())
      .child(row().flex_none().child(filter(false,'Runs · '+(total-archivedCount))).child(filter(true,'Archived · '+archivedCount)))
      .child(v_flex().id(mode+(archived?'-archive':'-runs')).min_h(0).flex_1().overflow_y_scrollbar().gap(5)
        .children(visible.map(f=>{
          const current=f===selected, state=f.finished?'Finished':f.closed?'Archived':f.paused?'Paused':f.autoAdvance?'Auto':'Manual';
          const detail=`${state}  ·  ${f.stage}/${f.columns.length}${f.loop?'  ·  Cycle '+f.cycle:''}`;
          return v_flex().id('run-'+f.id).gap(4).p(9).rounded(8).flex_none().min_w(0).cursor_pointer()
            .bg(current?t.selected:t.surface).border_1().border_color(current?t.accent:t.surface).hover(s=>s.bg(t.hover))
            .tooltip([f.title,f.name,f.output].filter(Boolean).join('\n'))
            .on_click((_e,cx)=>{this.selectRun(f.id);cx.notify();})
            .child(text(f.title,t.foreground,12.5).font_medium())
            .child(text(f.name,t.muted,11.5))
            .child(row().child(slot(text(detail,f.paused&&!f.closed?t.blocked:t.accent,11)))
              .child(text('#'+f.id.slice(-6),t.dim,11)));
        })));
  }
  historyActions(flow,t) {
    const {id,closed,finished}=flow;
    const apply=action=>{
      changeRunHistory(id,action);
      if (action==='restore') this.archived[this.mode]=false;
      this.selectRun(action==='restore'?id:null);
    };
    if (this.pendingAction?.id===id) {
      const action=this.pendingAction.action, deleting=action==='delete';
      return row().flex_wrap()
        .child(paragraph(deleting?'Delete this run record only? Files, templates and terminals will stay.':
          'Archive this run? Auto stops. Running terminals stay open.',t.blocked))
        .child(button('cancel-'+id,'Cancel',()=>{this.pendingAction=null;}))
        .child(button('confirm-'+id,deleting?'Confirm delete':'Confirm archive',()=>apply(action),true));
    }
    return row().flex_wrap()
      .child(button('rerun-'+id,'Run again',()=>this.workshop({flowId:id,rerun:true}),true,'Edit the prompt in a new draft before starting'))
      .when(!closed,el=>el.child(button('archive-'+id,'Archive',()=>{this.pendingAction={id,action:'archive'};})))
      .when(Boolean(closed),el=>el.child(button('restore-'+id,'Restore',()=>apply('restore'),false,'Unfinished runs return paused')))
      .when(Boolean(closed || finished),el=>el.child(button('delete-'+id,'Delete run',()=>{this.pendingAction={id,action:'delete'};},false,'Remove only this history record')));
  }
  flow(flow,t) {
    const {id,columns,stage,closed,preview,autoAdvance,loop,cycle,paused,finished,issue,pipeline} = flow;
    const info = v_flex().gap(6)
      .child(row().flex_wrap()
        .when(preview,el=>el.child(pill(t,'Preview · No agents started')))
        .when(Boolean(pipeline),el=>el.child(pill(t,`${pipeline.nodes.length} workflows`)))
        .when(!preview,el=>el
          .child(pill(t,stage ? `Stage ${stage} of ${columns.length}` : `${columns.length} stages · Not started`,t.accent))
          .child(pill(t,autoAdvance?'Auto advance':'Manual review',autoAdvance?t.accent:t.muted))
          .child(pill(t,loop?'Loop on':'Loop off'))
          .child(pill(t,'Cycle '+cycle))
          .when(Boolean(closed),bar=>bar.child(pill(t,'Archived')))
          .when(Boolean(finished),bar=>bar.child(pill(t,'Finished',t.done)))
          .when(!closed && !finished,bar=>bar.child(pill(t,paused?'Paused':'Active',paused?t.blocked:t.working)))))
      .when(flow.title!==flow.name,el=>el.child(text(flow.name,t.muted,11.5)))
      .when(Boolean(flow.output),el=>el.child(text(flow.output,t.accent,11.5).tooltip(flow.output)))
      .when(Boolean(flow.task),el=>el
        .child(row().flex_wrap().child(label('PROMPT')).child(copyButton(this,'copy-prompt-'+id,'Copy prompt',flow.task))
          .when(!preview && this.mode!=='live',bar=>bar.child(this.historyActions(flow,t))))
        .child(div().id('prompt-'+id).max_h(136).min_w(0).overflow_y_scrollbar().rounded(7).bg(t.surface).p(10)
          .child(paragraph(flow.task,t.foreground))))
      .when(Boolean(issue),el=>el.child(paragraph(issue,t.blocked)))
      .when(!closed && !finished && autoAdvance,el=>el.child(text('Keep the Mission Control tab open for Auto.',t.muted,11.5)));
    const actions = preview ? null : row().flex_none()
      .when(autoAdvance && !closed && !paused && !finished,el=>el.child(button('pause-'+id,'Pause',()=>pauseRun(id),false,'Pause automatic advancement without stopping terminals')))
      .when(Boolean(pipeline?.id),el=>el.child(button('open-pipeline-'+id,'Open saved pipeline',()=>this.workshop({pipeline:true,pipelineId:pipeline.id}))))
      .child(button('manage-'+id,'Manage run',()=>this.workshop({inspect:{flowId:id}})));
    const category = pipeline ? (preview?'PIPELINE DRAFT':'PIPELINE RUN') : (preview?'FLOW DRAFT':'STAGED FLOW');
    return this.board(category,flow.title,info,pipeline?this.pipelineCards(flow,t):this.stageCards(flow,t),t,actions);
  }
  team(team,t) {
    const nodes=team.manager?[team.manager,...team.members]:team.members;
    const connected=team.manager && team.members.length>0;
    const info = team.preview ?
      `${team.host}  ·  ${nodes.length} members  ·  ${connected?'Manager dispatch · No stage order':'Independent agents'}` :
      `${team.host}  ·  ${nodes.length} live  ·  ${team.id.slice(-6)}`;
    const cards=list=>h_flex().justify_center().gap(GAP).children(list.map(n=>this.card(n,t)));
    let body;
    if (!connected) {
      body=cards(nodes).flex_wrap();
    } else if (nodes.length>4) {
      const split=Math.ceil(team.members.length/2), width=split*(W+GAP)-GAP;
      body=v_flex().w(width).flex_none().items_center()
        .child(cards(team.members.slice(0,split)))
        .child(branches(split,width,true,t.accent))
        .child(this.card(team.manager,t))
        .child(branches(team.members.length-split,width,false,t.accent))
        .child(cards(team.members.slice(split)));
    } else {
      body=v_flex().relative().flex_none().w(nodes.length*(W+GAP)-GAP).pt(HEAD)
        .child(teamEdges(nodes.length,t.accent)).child(cards(nodes));
    }
    if (connected) body=h_flex().id('team-'+team.id).min_w(0).pb(9).overflow_x_scrollbar().child(body);
    return this.board(team.preview?'TEAM PREVIEW':'PROJECT TEAM',team.name,text(info,t.muted,11.5),body,t);
  }
  render() {
    this.inspectedNode = null;
    const t=theme(), {counts,teams,flows,independent,preview}=snapshot(hosts,shared('octopus.history') || [],
      terminals(),agents(),machines(),this.draft,panes());
    const target=!this.overlay && shared(DECK_FLOW), flowId=target || this.target;
    if (flowId) {
      const run=flows.find(f=>f.id===flowId);
      this.mode=run?.pipeline?'pipelines':'flows';
      this.archived[this.mode]=Boolean(run?.closed);
      this.selectRun(flowId);this.target=null;
      if (target) setShared(DECK_FLOW,null);
    }
    const pipelines=flows.reduce((n,f)=>n+(f.pipeline?1:0),0), items=[];
    const browsing=this.mode==='flows' || this.mode==='pipelines';
    let selected,list;
    if (this.mode==='preview' && preview) items.push(this.flow(preview,t));
    if (browsing) {
      const mode=this.mode, runs=flows.filter(f=>Boolean(f.pipeline)===(mode==='pipelines'));
      const visible=runs.filter(f=>Boolean(f.closed)===Boolean(this.archived[mode]));
      selected=visible.find(f=>f.id===this.selected[mode]) || visible[0];
      if (selected?.id!==this.selected[mode]) this.selectRun(selected?.id);
      if (!this.hideRuns) list=this.runList(visible,runs.length,selected,t);
      if (selected) items.push(this.flow(selected,t));
      else if (this.archived[mode]) items.push(paragraph('No archived runs.',t.muted));
      else if (runs.length) items.push(paragraph('All runs are archived. Choose Archived in the run list to see them.',t.muted));
    }
    if (this.mode==='live') {
      for (const f of flows) if (!f.closed || f.columns.some(g=>g.some(n=>n.address))) items.push(this.flow(f,t));
    }
    if (this.mode==='live' || this.mode==='teams') {
      if (independent.length) items.push(this.board('AGENTS','Independent',text(`${independent.length} live`,t.muted,11.5),
        h_flex().flex_wrap().gap(GAP).children(independent.map(n=>this.card(n,t))),t));
    }
    if (this.mode==='teams' && this.teamDraft) {
      const draft=this.teamDraft;
      const nodes=draft.members.map(m=>({...m,id:'team-draft:'+m.role,host:draft.host,state:'planned',preview:true,
        task:draft.goal,edit:{role:m.role}}));
      const manager=draft.managed ? nodes.find(n=>n.role==='manager') : null;
      items.push(this.team({id:'draft',name:draft.name,host:draft.host,preview:true,manager,members:nodes.filter(n=>n!==manager)},t));
    }
    if (this.mode==='live' || this.mode==='teams') for (const group of teams) items.push(this.team(group,t));
    const empty=this.mode==='flows'?'Start a flow in Workshop to see its stages and handoffs.':
      this.mode==='pipelines'?'Compose a pipeline in Workshop to connect workflows and see their handoffs here.':
      this.mode==='teams'?'Open a project team in Workshop to see its roster.':'No active agents or flows on configured machines.';
    const arrows=this.mode==='pipelines' || (this.mode==='preview' && preview?.pipeline)
      ? 'Pipeline arrows show workflow handoffs. Select a workflow to inspect its agents.'
      : this.mode==='live' && pipelines ? 'Arrows show workflow handoffs in pipelines, stage handoffs in flows, and manager rosters in teams.'
      : 'Flow arrows show stage handoffs. Team arrows show the manager’s roster, not messages.';
    const boards=v_flex().id('boards-'+this.mode).flex_1().min_h(0).min_w(0).overflow_y_scrollbar().gap(12)
      .when(!items.length,el=>el.child(div().p(18).child(paragraph(empty,t.muted)))).children(items);
    const content=(this.compact?v_flex():h_flex()).gap(12).flex_1().min_h(0).min_w(0)
      .when(Boolean(list),el=>el.child(list))
      .child(boards).when((!this.compact && !browsing) || Boolean(this.inspectedNode),el=>el.child(this.inspect(this.inspectedNode,t)));
    return v_flex().id('mission-control').size_full().min_w(0).bg(t.popover).p(16).gap(11).text_color(t.foreground).text_size(12)
      .on_size_change(({width},cx)=>{
        const compact=width<870;
        if (this.compact!==compact) {this.compact=compact;cx.notify();}
      })
      .child(row().flex_wrap().flex_none()
        .child(slot(v_flex().gap(3).child(label('OCTOPUS')).child(text(TITLE,t.foreground,20).font_semibold())))
        .child(button('workshop','Workshop',()=>this.workshop()))
        .when(this.mode==='pipelines',el=>el.child(button('compose-pipeline','Compose pipeline',()=>this.workshop({pipeline:true}),false,'Connect workflows in Workshop')))
        .when(Boolean(this.overlay),el=>el
          .child(button('mission-control-tab',this.origin?'Pin tab':'Open as tab',
            ()=>this.openDeck(selected?.id),false,this.origin ?
              'Add a Mission Control tab without closing the window below' : 'Keep Mission Control in a native Herdr tab'))
          .child(button('close',this.origin?'Back':'Close',()=>closeOverlay(this.overlay)))))
      .child(row().flex_wrap().flex_none().children(Object.entries(counts).map(([s,n])=>
        pill(t,`${n} ${states[s]}`,n?color(t,s):t.dim))))
      .child(row().flex_wrap().flex_none().children([['live','Live overview'],['teams',this.teamDraft?'Agents · Team preview':'Agents'],
        ['flows','Flows · '+(flows.length-pipelines)],['pipelines','Pipelines · '+pipelines],
        ...(preview?[['preview',preview.pipeline?'Pipeline preview':'Flow preview']]:[])].map(([key,title])=>button('view-'+key,title,()=>{
          this.mode=key;this.selectRun(this.selected[key]);
        },this.mode===key)))
        .when(browsing,el=>el.child(button('toggle-runs',this.hideRuns?'Show runs':'Hide runs',()=>{this.hideRuns=!this.hideRuns;}))))
      .child(content)
      .child(text(arrows,t.muted,11.5));
  }
}
