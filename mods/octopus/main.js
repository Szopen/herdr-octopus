import { View, div } from 'gpui-kit';
import { v_flex, Textarea, TextareaState } from 'gpui-base';
import { checking, closeOverlay, exec, focused, machines, openOverlay, panes, pickFolder, props, readTextFile, run, setShared, shared, spaces, terminals, theme } from 'herdr';
import { hosts, recipes, step, route, folder, validate, preflight, collect, studioRecipe, modelRecipe, rigRecipe, promptToRigRecipe } from './flow.js';
import { Pipeline, RunInputs, compilePipeline, inputHeader, pipelineDraft, pipelineStarter, rigFromRun, stagedCopy } from './pipeline.js';
import { checkStep, cliTitle, ioLabel, runPaths, runTitle, taskTitle } from './batch.js';
import { StepEditor } from './step-editor.js';
import { automatic, canOrganize, canRetry, changeRunHistory, history, launchStage, liveFor, organizeRun, pauseRun, repeat, retryStep, runById, saveRun, uid } from './runner.js';
import { Wand } from './wand.js';
import { stages } from './stages.js';
import { canDelegate, projects, projectTeam, teamSteps, openTeam, teamTerminals } from './team.js';
import { roleName } from './roster.js';
import { membersFor, RoleEditor, teams, types } from './role-editor.js';
import { baseProfile, canEdit, projectKey } from './profiles.js';
import { ProfileEditor } from './profile-editor.js';
import { ModelPicker } from './model-picker.js';
import { CliEditor } from './cli-editor.js';
import { cliCommand } from './external.js';
import { choiceTitle, defaultModel, plainCommand, selection } from './models.js';
import { agentTitle } from './agents.js';
import { button, checkbox, copyButton, field, input, label, openWorkshop, row, slot, text } from './ui.js';
import { ready as syncReady, syncCommand, syncSummary } from './sync.js';

const saved = () => shared('octopus.recipes') || [];
const pipelines = () => shared('octopus.pipelines') || [];
const teamProfiles = () => shared('octopus.profiles') || {};
const projectModels = () => shared('octopus.models') || {};
// Stored as { agent, model, effort }. selection() gives an entry saved before agents existed its agent.
const projectModel = (host,path) => selection(hosts[host],null,projectModels()[projectKey(host,path)] || null);
const flowDefaults = paths => paths.map((path,i)=>projectModel(i,path));
const skillCount = p => p?.mode !== 'none' && p?.skills?.length ? `Skills · ${p.skills.length}` : 'Skills';
const deckPane = () => panes().find(p => p.mod === 'octopus-overview');
const status = { working: 'Working', idle: 'Idle', blocked: 'Needs input', done: 'Done', error: 'Error' };

export default class Workshop extends View {
  init(_p, cx) {
    const p=props() || {};
    // The palette, shortcut and Fleet invoke mod.open. The overlay is only a launcher.
    if (p.overlay && !checking()) {
      this.launcher=true;
      const fleet=shared('octopus.fromFleet');
      if (fleet) setShared('octopus.fromFleet',false);
      openWorkshop(p.inspect || (p.pipeline ? {pipeline:true,pipelineId:p.pipelineId} : null),fleet);
      closeOverlay(p.overlay);
      return;
    }
    this.drafts={};
    this.origin=uid();
    const request=p.ticket && shared('octopus.workshopRequest');
    const entry=request && request.ticket===p.ticket && !checking() ? request : null;
    if (entry) setShared('octopus.workshopRequest',null);
    const intent=entry?.intent, pending=entry?.fleet;
    this.inspectingRun=intent?.stepIndex!=null && intent.flowId;
    const paths = shared('octopus.paths') || {};
    this.cycles = input('3','∞');
    const here = focused(), active = spaces().find(s => s.active);
    this.dirs = hosts.map((h, i) => {
      const path = active?.machine === h.on && (entry?.cwd || here?.cwd || active.folder);
      const project = path && ![h.home,h.root].includes(path.replaceAll('\\','/')) ? path : '';
      const dir = input((pending && paths[i]) || project || paths[i] || projects.find(p => p.host === i)?.path || '', h.root + '/…');
      dir.on('change',(_,context) => context.notify());
      return dir;
    });
    this.task = TextareaState.new({ rows: 3, placeholder: 'Describe the goal, scope and acceptance criteria. All steps receive this task.' });
    this.runName=input('','Auto from task · optional override');
    for (const state of [this.task,this.runName]) state.on('change',(_,context)=>context.notify());
    this.goal = TextareaState.new({rows:3, placeholder:'Describe the outcome. The manager chooses who works on it and when. Leave blank to open the team without a goal.'});
    this.goal.on('change',(_,context)=>context.notify());
    this.output = TextareaState.new({ rows: 8, placeholder: 'When this stage finishes, click Collect reports to retrieve the final responses.' });
    this.host = Math.max(0, hosts.findIndex(h => h.on === active?.machine));
    this.links = shared('octopus.syncLinks') || [];
    if (pending) {
      this.host = pending.host ?? 'all';
      this.load(this.host === 'all' ? recipes[1] : {name:'Project team', team:true, steps:teamSteps()});
      if (pending.launch) this.editModel(cx,this.host,true,pending.launch);
    } else {
      const dir = this.dirs[this.host].value().replaceAll('\\','/');
      const project = projects.find(p => p.host === this.host && p.path === dir);
      this.load(project || {name:'Project team', team:true, steps:teamSteps()});
    }
    if (!checking() && intent) this.inspect(cx,intent);
    else if (!checking() && this.links.length) this.syncAction(cx, 'list');
  }
  close() {
    if (this.launcher) return;
    this.closeProfile();
    this.wand.close();
    this.runInputs?.close();
    for (const s of [...this.dirs, this.goal, this.task, this.runName, this.output, this.name, this.cycles, ...this.lines.map(l => l.note)]) s.release();
  }
  section() {
    const run=this.current && runById(this.current);
    if (run) return run.pipeline?'pipelines':'flows';
    return this.pipeline?'pipelines':this.teamMode?'agents':'flows';
  }
  rememberDraft() {
    if (this.current) return;
    // A half-built graph need not pass the validation required by Save or Start.
    this.drafts[this.section()]={
      name:this.name.value(),id:this.source,host:this.host,paths:this.dirs.map(d=>d.value()),
      team:this.teamMode,goal:this.goal.value(),task:this.task.value(),title:this.runName.value(),
      loop:this.loop,maxCycles:this.cycles.value(),autoAdvance:this.autoAdvance,pipeline:this.pipeline,
      inputs:this.runInputs?.snapshot(false),
      steps:this.lines.map(s=>({...s,note:s.note.value()}))
    };
  }
  selectTab(tab) {
    if (this.busy || (this.section()===tab && !this.current)) return;
    this.rememberDraft();
    const draft=this.drafts[tab], host=this.pipelineHost();
    if (draft) {
      this.load(draft);
      this.pipeline=draft.pipeline;
      this.goal.set_value(draft.goal);
      this.task.set_value(draft.task);
      this.runName.set_value(draft.title);
    } else if (tab==='pipelines') this.openPipeline(pipelineStarter(host));
    else if (tab==='agents') this.load({name:'Project team',host,team:true,steps:teamSteps()});
    else this.load({name:'',host,steps:[step(host,'plan')]});
  }
  openPipeline(draft,source) {
    if (this.busy) return;
    this.load({...draft,steps:[]});
    this.pipeline=new Pipeline(draft.nodes);
    this.source=source;
    this.message='Select a workflow to edit its steps. The original workflows stay unchanged.';
  }
  pipelineHost() {
    const flow=this.current && runById(this.current);
    if (flow && hosts[flow.host]) return flow.host;
    return this.host==='all' ? 0 : this.host;
  }
  load(r) {
    this.closeProfile();
    this.pipeline=null;
    this.textFocus=null;
    this.runInputs?.close();
    this.runInputs=new RunInputs(r.inputs);
    this.wand?.close(); this.wand = new Wand();
    this.autoAdvance = r.autoAdvance ?? true;
    this.loop = r.loop === true;
    this.cycles.set_value(r.maxCycles === 0 ? '' : String(r.maxCycles ?? 3));
    this.name?.release();
    for (const l of this.lines || []) l.note.release();
    this.name = input(r.name, r.nodes || r.pipeline ? 'Pipeline name' : 'Flow name');
    this.lines = r.steps.map(s => {
      const note=TextareaState.new({rows:s.studio?2:3,placeholder:'Stage instructions'});
      note.set_value(s.note);
      return {...s,note};
    });
    this.current = null; this.source = r.id; this.message = ''; this.remove = false; this.confirm = false;
    this.saveError='';
    this.syncPage = false;
    this.host = r.host ?? (r.id ? (r.steps.every(s => s.host === r.steps[0].host) ? r.steps[0].host : 'all') : this.host);
    this.task.set_value('');
    this.runName.set_value('');
    this.teamMode = Boolean(r.team);
    this.goal.set_value('');
    this.importKey = null;
    if (r.paths) this.dirs.forEach((v,i) => { if (r.paths[i] != null) v.set_value(r.paths[i]); });
  }
  config() {
    const name = this.name.value().trim();
    if (!name) throw new Error('Give this flow a name.');
    const paths=this.dirs.map((s,i)=>this.host==='all' || i===this.host ? s.value().trim() : '');
    const base={name,host:this.host,paths,autoAdvance:this.autoAdvance};
    if (this.runInputs.fields.length) base.inputs=this.runInputs.snapshot();
    if (this.pipeline) return {...base,...compilePipeline(this.pipeline.nodes,this.host,paths,this.source)};
    const steps = route(this.lines.map((s,i) => ({ ...s, parallel: Boolean(i && s.parallel), note: s.note.value().trim() })), this.host);
    validate(steps);
    const limit = this.cycles.value().trim();
    if (this.loop && limit && !/^(?:[2-9]|[1-9][0-9]{1,2})$/.test(limit)) throw new Error('Set 2–999 cycles, or leave blank to loop until stopped.');
    return {...base,steps,loop:this.loop,maxCycles:this.loop ? Number(limit) : 3};
  }
  syncFlow(previous,recipe) {
    const draft=this.drafts.pipelines;
    if (draft) draft.pipeline.syncFlow(previous,recipe,draft.host);
    let updated=0;
    const review=[];
    const next=pipelines().map(item=>{
      if (!item.pipeline.nodes.some(n=>n.source===recipe.id)) return item;
      const graph=new Pipeline(pipelineDraft(item).nodes);
      if (!graph.syncFlow(previous,recipe,item.host)) {
        review.push(item.name);
        return item;
      }
      try {
        const compiled=compilePipeline(graph.nodes,item.host,item.paths,item.id);
        updated++;
        return {...item,...compiled};
      } catch (e) {
        // A new port or stage can invalidate the next workflow. Keep the last usable graph.
        review.push(`${item.name}: ${e.message}`);
        return item;
      }
    });
    if (updated) setShared('octopus.pipelines',next);
    return (updated ? ` Updated ${updated} linked pipeline${updated===1?'':'s'}.` : '')+
      (review.length ? ` Kept existing nodes in ${review.join('; ')}. Select the node and use Reload saved to replace it.` : '');
  }
  save(copy) {
    this.saveError='';
    try {
      const r = this.config();
      r.id = copy || !this.source ? uid() : this.source;
      const library=this.pipeline?pipelines():saved();
      if (library.some(x => x.name === r.name && x.id !== r.id)) throw new Error('This name is already in use. Choose another.');
      if (r.pipeline) r.pipeline.id=r.id;
      setShared(this.pipeline?'octopus.pipelines':'octopus.recipes', [r, ...library.filter(x => x.id !== r.id)]);
      this.source = r.id;
      this.message = `${this.pipeline?'Pipeline':'Flow'} saved · ${r.steps.length} ${r.steps.length===1?'agent':'agents'}.`;
      const previous=!this.pipeline && library.find(x=>x.id===r.id);
      if (previous) this.message+=this.syncFlow(previous,r);
    } catch (e) { this.saveError=this.message=e.message; }
  }
  deck(id) {
    const pane = deckPane();
    if (pane) {
      if (id) setShared('octopus.deckFlow',id);
      run('pane.focus',{pane:pane.pane});
    } else run('tab.new',{name:'Mission Control',mod:'octopus-overview',props:id ? {flowId:id} : {}});
  }
  inspect(cx,intent) {
    const {flowId,stepIndex,skills,role,host,path} = intent;
    if (intent.pipeline) {
      const item=pipelines().find(p=>p.id===intent.pipelineId);
      if (intent.pipelineId && !item) { this.message='This saved pipeline is no longer available.'; return; }
      return this.openPipeline(item?pipelineDraft(item):pipelineStarter(this.pipelineHost()),item?.id);
    }
    if (flowId) {
      const flow = runById(flowId);
      if (!flow) { this.message='This run is no longer available.'; return; }
      if (intent.rerun) return this.rerun(flow);
      this.showRun(flow);
      if (stepIndex == null) return;
      if (!flow.steps[stepIndex]) { this.message='This step is no longer available.'; return; }
      const launched = flow.rounds.reduce((n,jobs)=>n+jobs.length,0);
      const upcoming = !flow.closed && !flow.finished && (stepIndex >= launched || repeat(flow));
      if (upcoming) pauseRun(flow.id);
      this.load(flow);
      this.source = flow.recipeId;
      this.restoreTask(flow);
      if (upcoming) this.current=flow.id;
      this.editStep(cx,this.lines[stepIndex],skills,upcoming ? runById(flow.id) : null);
      return;
    }
    if (role) {
      if (hosts[host] && path) this.load({name:'Project team',team:true,steps:teamSteps(),host,paths:{[host]:path}});
      const member=membersFor(projectKey(this.host,this.dirs[this.host].value())).find(m=>m.role===role);
      if (member) this.editProfile(cx,member,true,skills);
      else this.message='This role is no longer on the project roster.';
    } else {
      const line=this.pipeline ? this.pipeline.nodes.flatMap(n=>n.steps)[stepIndex] : this.lines[stepIndex];
      if (line) this.editStep(cx,line,skills);
    }
  }
  rerun(flow) {
    if (this.busy) return;
    if (flow.pipeline) this.openPipeline(pipelineDraft(flow));
    else { this.load(flow); this.source=null; }
    this.restoreTask(flow);
    this.message='Edit the prompt, then start a new run. The original run and saved template stay unchanged.';
  }
  restoreTask(flow) {
    const header=inputHeader(flow.inputs);
    this.task.set_value(flow.task.startsWith(header)?flow.task.slice(header.length):flow.task);
  }
  showRun(flow) {
    this.rememberDraft();
    this.closeProfile();
    this.current = flow.id; this.message = ''; this.confirm = false; this.syncPage = false;
    this.pipeline=null;
    this.wand.close(); this.wand = new Wand();
    this.output.set_value(''); this.collected = null;
  }
  work(cx, fn) {
    if (this.busy) return;
    this.busy = true; this.message = 'Checking…';
    cx.spawn(async cx => {
      try { await fn(cx); } catch (e) { this.message = e.message || String(e); }
      finally { this.busy = false; cx.notify(); }
    });
  }
  closeProfile() {
    this.profile?.close(); this.profile = null; this.confirmTeam = null; this.message = '';
    this.picker?.close(); this.picker = null;
    this.roleEditor?.close(); this.roleEditor=null;
    this.cli?.close(); this.cli=null;
    this.stepEditor?.close(); this.stepEditor=null;
    this.inputEditor?.close(); this.inputEditor=null;
  }
  editInputs() {
    if (this.busy) return;
    this.closeProfile();
    this.inputEditor=new RunInputs(this.runInputs.snapshot(false),fields=>{
      this.closeProfile();
      if (!fields) return;
      this.runInputs.close();
      this.runInputs=new RunInputs(fields);
      this.message=`Run inputs applied. Click ${this.source?'Update':'Save'} to keep these defaults.`;
    });
  }
  editTypes(mode,line=null) {
    if (this.busy) return;
    const path=this.dirs[this.host]?.value().trim() || '';
    if (mode==='team' && !path) { this.message='Choose a project folder first.';return; }
    this.closeProfile();
    this.syncPage=false;
    this.roleEditor=new RoleEditor(mode==='team'?projectKey(this.host,path):null,path.split(/[\\/]/).pop(),line,message=>{
      this.closeProfile();this.message=message;
    });
  }
  // agent: open the picker on this agent, as Fleet's launch buttons do. It then waits for a model.
  editModel(cx,host,standalone=false,agent='') {
    if (this.busy) return;
    const h=hosts[host], path=this.dirs[host].value().trim();
    if (!path) { this.message=`Choose a project folder on ${h.title}.`; return; }
    const stored=projectModels()[projectKey(host,path)];
    this.picker=new ModelPicker(h,path,stored ? selection(h,null,stored) : null,defaultModel(h),'Machine default');
    this.modelHost=host; this.standalone=standalone; this.message='';
    if (agent && agent!==this.picker.current().agent) this.picker.pick(agent,cx);
    else this.picker.load(cx);
  }
  saveModel() {
    try {
      const m=this.picker, choice=m.validate();
      if (this.standalone) {
        const argv=plainCommand(m.h,m.current());
        const folder=m.cwd, machine=m.h.on || '';
        this.closeProfile();
        run('space.new',{name:folder.split(/[\\/]/).pop(),machine,folder,argv});
        return;
      }
      const all=projectModels(), key=projectKey(this.modelHost,m.cwd);
      if (choice) all[key]=choice; else delete all[key];
      setShared('octopus.models',all);
      this.closeProfile();
      this.message='Project agent and model saved for new teams and flows. Running agents are unchanged.';
    } catch(err) { this.message=err.message; }
  }
  modelPanel() {
    const t=theme(), m=this.picker, launch='Launch '+agentTitle(m.current().agent);
    return v_flex().size_full().gap(11)
      .child(row().child(slot(text(this.standalone?launch:'Project agent and model',t.foreground,16).font_semibold()))
        .child(text(m.cwd.split(/[\\/]/).pop(),t.muted).tooltip(m.cwd)))
      .child(div().flex_1().min_h(0).child(m.render()))
      .child(text(this.standalone?'Only applies to the new terminal.':'Applies to new teams and flows unless a role’s profile chooses its own.',t.muted,11.5))
      .child(row().child(slot(div())).child(button('back-model','Cancel',()=>this.closeProfile()))
        .child(button('apply-model',this.standalone?launch:'Save for this project',()=>this.saveModel(),true)));
  }
  editCli(member) {
    if (this.busy) return;
    const host=this.host, h=hosts[host];
    let cwd;
    try { cwd=folder(step(host,'manager'),this.dirs.map(d=>d.value().trim())); }
    catch (err) { this.message=err.message; return; }
    const key=projectKey(host,cwd), role=member?.role, current=teamProfiles()[key]?.[role]?.external;
    this.closeProfile();
    this.cli=new CliEditor(h,cwd,member,current,(choice,task,context)=>{
      if (this.busy) return;
      if (choice===undefined) { this.closeProfile(); return; }
      if (!member) {
        this.work(context,async ()=>{
          const argv=await cliCommand(h,cwd,choice,task,exec);
          this.closeProfile();
          run('space.new',{name:choice.name,folder:cwd,machine:h.on || '',argv});
        });
        return;
      }
      const all=teamProfiles(), profiles={...all[key]}, next={...profiles[role]};
      if (choice) next.external={...choice,revision:uid()};
      else delete next.external;
      if (Object.keys(next).length) profiles[role]=next; else delete profiles[role];
      setShared('octopus.profiles',{...all,[key]:profiles});
      this.closeProfile();
      this.message=`${member.title} updated. Start a new team to use this configuration.`;
    });
  }
  editStep(cx,line,skills=false,run=null) {
    if (this.busy || line.studio) return;
    if (line.role==='opinion' || (skills && !line.cli)) return this.editProfile(cx,line,false,skills,run);
    const host=this.host==='all'?line.host:this.host, h=hosts[host];
    const cwd=this.dirs[host].value().trim();
    this.closeProfile();
    this.stepEditor=new StepEditor(h,cwd,{...line,host,note:this.pipeline?line.note:line.note.value()},draft=>{
      if (draft.note.length>1600) throw new Error('Keep step instructions under 1,601 characters.');
      const next={...line,...draft,host};
      if (draft.cli) delete next.profile;
      checkStep(next);
      if (run) {
        const latest=runById(run.id);
        if (!latest || latest.revision!==run.revision) throw new Error('Run changed. Reopen this step from Mission Control.');
        const steps=run.steps.map((s,i)=>i===this.lines.indexOf(line)?next:s);
        validate(steps,false,run.defaults);
        const updated={...run,steps};
        if (run.pipeline) updated.pipeline=compilePipeline(pipelineDraft(updated).nodes,run.host,run.paths,run.pipeline.id).pipeline;
        saveRun(updated);
      }
      if (draft.cli) delete line.profile;
      line.cli=draft.cli; line.io=draft.io;
      if (this.pipeline) line.note=draft.note; else line.note.set_value(draft.note);
      this.closeProfile();
      this.message=run?'Step saved. Resume Auto in the monitor.':`Step applied to draft. Click ${this.source?'Update':'Save'} to keep it.`;
    },()=>this.closeProfile(),context=>{
      this.closeProfile();
      this.editProfile(context,line,false,false,run);
    },selection(h,line.profile,run?.defaults?.[host] || projectModel(host,cwd)));
  }
  editProfile(cx, entry, team, skills = false, run = null) {
    const {role,type}=entry, line=team?null:entry;
    const host = this.host === 'all' ? line.host : this.host;
    const h = hosts[host], paths = this.dirs.map(d => d.value().trim());
    const key = projectKey(host,paths[host]);
    const current = team ? teamProfiles()[key]?.[role] : line.profile;
    if (team && current?.external) return this.editCli(entry);
    this.work(cx,async context => {
      const cwd = folder(step(host,role),paths);
      const p = current || await baseProfile(h,role,team,readTextFile,type);
      this.profile = new ProfileEditor(h,cwd,role,team,p,next => {
        if (team) {
          const all = teamProfiles(), profiles = {...all[key]};
          if (next) profiles[role] = next; else delete profiles[role];
          setShared('octopus.profiles',{...all,[key]:profiles});
        } else if (run) {
          const latest = runById(run.id);
          if (!latest || latest.revision !== run.revision) {
            this.profile.error='Run changed. Reopen this step from Mission Control.'; return;
          }
          const steps = run.steps.map((s,i)=>i===this.lines.indexOf(line) ? {...s,profile:next || undefined} : s);
          validate(steps,false,run.defaults);
          saveRun({...run,steps});
        } else if (next) line.profile = next; else delete line.profile;
        this.closeProfile();
        this.message = team ? 'Profile saved. Start a new team to apply it without interrupting open sessions.' :
          run ? 'Saved for the next launch of this step. Open terminals are unchanged.' : 'Applied to this step. Save the flow to keep it.';
      },()=>this.closeProfile(),run?.defaults?.[host] || projectModel(host,paths[host]),type);
      this.profile.openModel(context);
      if (skills) this.profile.openSkills(context);
      this.message = team ? 'Applies only to new team members.' : run ? 'Applies to upcoming launches only. Resume Auto from the monitor.' :
        this.inspectingRun ? 'Editing a copy for a future run. Open sessions will not change.' : 'Only this step changes. Open teams are unaffected.';
    });
  }
  useAsTeam(cx) {
    this.work(cx,async ()=>{
      const host=this.host, paths=this.dirs.map(d=>d.value().trim());
      const key=projectKey(host,folder(step(host,'manager'),paths));
      const steps=this.lines.map(s=>({...s,note:s.note.value().trim()}));
      const confirmation=JSON.stringify([key,steps]);
      if (this.importKey!==confirmation) {
        this.importKey=confirmation;
        this.message='Replace the project roster and matching profiles, and enable the manager’s team tool? Click again to confirm.';
        return;
      }
      const team=await projectTeam(host,steps,types(),readTextFile);
      const all=teamProfiles();
      setShared('octopus.profiles',{...all,[key]:{...all[key],...team.profiles}});
      setShared('octopus.teams',{...teams(),[key]:team.ids});
      this.rememberDraft();
      const goal=this.task.value();
      this.load({name:'Project team',host,paths,team:true,steps:teamSteps()});
      this.goal.set_value(goal);
      this.message='Team saved for this project. Flow unchanged. Choose + New team if a previous team is running.';
    });
  }
  team(cx, fresh = false) {
    const host = this.host, paths = this.dirs.map(d => d.value().trim());
    const key = projectKey(host,paths[host]), profiles = teamProfiles()[key] || {}, members=membersFor(key);
    const live = fresh ? [] : terminals();
    const goal = canDelegate(members,profiles) ? this.goal.value().trim() : '';
    const approve = initial => {
      const confirmation = JSON.stringify([key, fresh, goal, initial.map(m => [m.role, m.external || profiles[m.role].first])]);
      if (this.confirmTeam === confirmation) return true;
      this.confirmTeam = confirmation;
      const names=initial.map(m=>m.external?`${m.title} (${m.external.name})`:m.title).join(', ');
      this.message = `Send initial prompts to ${names}? ${initial.some(m=>m.external)?'CLI permissions apply. ':''}Click again to confirm.`;
      return false;
    };
    this.work(cx, async context => {
      const team = await openTeam(host, paths, live, uid(), exec, readTextFile, profiles, projectModel(host,paths[host]), members, approve, goal);
      if (!team) return;
      this.confirmTeam = null;
      if (goal) this.goal.set_value('');
      const first=members.findIndex(m=>m.role==='manager');
      const focus=team.tabs[Math.max(0,first)];
      this.message = goal ? 'Goal sent to the manager.' : `${team.name} · Enter your task in the ${focus.name} tab.`;
      // The core publishes the layout just after creating the terminals.
      context.timer.after(400, () => {
        const space = spaces().find(s => s.id === team.space);
        if (!space) return;
        for (const tab of team.tabs) {
          if (space.tabs.some(t => t.id === tab.id && !t.named)) run('tab.rename', tab);
        }
        run('space.select', {id:team.space});
        if (space.tabs.some(t => t.id === focus.id)) run('tab.select',{id:focus.id});
      });
    });
  }
  syncAction(cx, action, ...args) {
    this.work(cx, async () => {
      this.links = await syncCommand(exec, action, ...args);
      setShared('octopus.syncLinks', this.links);
      this.message = action === 'start' ? 'Initial copy started. Refresh to check progress.' : action === 'stop' ? 'Sync stopped. Files were kept.' : '';
    });
  }
  syncPanel() {
    const t = theme(), host = this.host;
    const path = host === 'all' ? '' : this.dirs[host].value().trim().replaceAll('\\','/').replace(/\/+$/, '');
    const active = this.links.find(g => g.paths[host] === path);
    return v_flex().size_full().gap(12)
      .child(row().child(slot(text('Project sync',t.foreground,16).font_semibold()))
        .child(button('back','Back to flow', () => { this.syncPage = false; this.message = ''; })))
      .child(v_flex().rounded(10).bg(t.surface).p(14).gap(9)
        .child(label('OPTIONAL · NOT REQUIRED FOR TEAMS OR FLOWS'))
        .child(text(path ? `${hosts[host].title}  ·  ${path}` : 'Select one machine and a project root first.',t.foreground,13))
        .child(div().text_color(t.muted).child('Creates new copies in Herdr-Sync on the other configured machines. Edits and deletions propagate between them. Existing clones are not reused.'))
        .child(div().text_color(t.muted).child('Mutagen uses SSH. Git history is not copied. Check the ignore list and remove sensitive files before starting. Resolve conflicts manually.'))
        .child(div().text_color(t.blocked).child('Sync continues independently of flows until you stop it here.'))
        .when(Boolean(path && !active), el => el.child(button('apply-sync',`Confirm sync across ${hosts.length} machines`, cx => this.syncAction(cx,'start',String(host),path), true))))
      .child(row().child(slot(label('ACTIVE PROJECTS'))).child(button('refresh','Refresh',cx => this.syncAction(cx,'list'))))
      .child(v_flex().id('links').flex_1().min_h(0).overflow_y_scrollbar().gap(8)
        .when(!this.links.length, el => el.child(text('No active sync sessions.',t.muted)))
        .children(this.links.map(g => v_flex().flex_shrink_0().p(10).rounded(9).bg(t.surface).gap(6)
          .child(row().child(slot(text(syncSummary(g),g.conflicts ? t.blocked : t.accent)))
            .when(syncReady(g),el => el.child(button('use'+g.id,'Use paths',() => {
              this.dirs.forEach((v,i) => v.set_value(g.paths[i])); this.syncPage = false;
            }))).child(button('stop'+g.id,'Stop',cx => this.syncAction(cx,'stop',g.id))))
          .children(hosts.map((h,i) => text(`${h.title}  ·  ${g.paths[i] || '—'}`,t.muted,11.5))))));
  }
  check(cx) {
    this.work(cx, async () => {
      const r = this.config();
      this.message = 'Ready · ' + (await preflight(r.steps, r.paths, exec, flowDefaults(r.paths))).join('   /   ');
    });
  }
  taskTitle() {
    const custom=this.runName.value().trim();
    return taskTitle(custom || this.task.value(),this.name.value().trim(),Boolean(custom));
  }
  expandText(id,state,title,host,choice) {
    return button('expand-'+id,'Expand',()=>{
      this.textFocus={id,state,title,host,choice};
    },false,'Edit '+title.toLowerCase()+' full screen');
  }
  textPanel(t) {
    const {id,state,title,host,choice}=this.textFocus,task=state===this.task;
    return v_flex().size_full().gap(10)
      .child(row().child(slot(text(title,t.foreground,17).font_semibold()))
        .child(copyButton(this,'copy-text','Copy',()=>state.value()))
        .child(this.wand.button(id,state,task?'task':'step',task?4000:1600,hosts[host],choice))
        .child(button('text-done','Done',()=>{this.textFocus=null;},true)))
      .child(div().flex_1().min_h(0).child(Textarea.new(state).size_full().p(14).text_size(14)
        .bg(t.background).text_color(t.foreground).rounded(8).border_1().border_color(t.input)))
      .child(text(`Edits stay in this draft  ·  ${task?'4,000':'1,600'} characters maximum`,t.muted));
  }
  taskField(host,height) {
    const choice=projectModel(host,this.dirs[host].value());
    return row().flex_none().child(slot(field(this.task,height,true)))
      .child(v_flex().gap(4).items_center()
        .child(this.wand.button('task',this.task,'task',4000,hosts[host],choice))
        .child(this.expandText('task',this.task,'Run prompt',host,choice)));
  }
  titleField() {
    const title=this.taskTitle();
    return row().flex_none().child(label('RUN TITLE')).child(slot(field(this.runName,29)))
      .child(slot(text(title,theme().accent,11.5).tooltip('Title for this run only: '+title)));
  }
  launch(cx, previous) {
    this.work(cx, async () => {
      const flow = previous || { ...this.config(), title:this.taskTitle(), id:uid(), recipeId:this.source, rounds:[] };
      if (!previous) {
        const task=this.task.value().trim();
        if (!task || task.length>4000) throw new Error('Enter a task of 1–4,000 characters.');
        flow.task=inputHeader(flow.inputs)+task;
      }
      const handoff = previous ? this.output.value().trim() : '';
      if (previous && (this.collected !== flow.rounds.at(-1)[0].id || !handoff)) throw new Error('Collect the reports and review the handoff first.');
      const next = await launchStage({...flow,defaults:flow.defaults || flowDefaults(flow.paths)},handoff);
      if (!next) { this.message='Run changed. Review the current stage.'; return; }
      this.showRun(next);
      if (automatic(next)) this.deck(next.id);
      const notes = next.rounds.at(-1).filter(j => j.note).map(j => `${hosts[j.step.host].title} · ${roleName(j.step)}: ${j.note}`);
      this.message = [next.issue || (automatic(next) ? 'Auto is on. Keep the Mission Control tab open.' : 'Agents started. Wait for them to finish before collecting reports.'), ...notes].join(' ');
    });
  }
  retry(cx,flow,job,step) {
    this.work(cx,async ()=>{
      const next=await retryStep(flow,job,step);
      if (!next) throw new Error('Run changed. Review the current stage before retrying.');
      this.showRun(next);
      if (automatic(next)) this.deck(next.id);
      this.message=next.issue || `${roleName(job.step)} restarted. Earlier stages and saved templates are unchanged.`;
    });
  }
  changeGenerator(flow,job) {
    if (this.busy) return;
    const s=job.step, h=hosts[s.host];
    this.closeProfile();
    this.stepEditor=new StepEditor(h,folder(s,flow.paths),s,(draft,cx)=>{
      const next={...s,...draft};
      checkStep(next);
      this.retry(cx,flow,job,next);
    },()=>{if (!this.busy) this.closeProfile();},null,selection(h,s.profile,flow.defaults?.[s.host]));
    this.message=`Only this image step will restart. Earlier results are kept.${flow.autoAdvance?' Auto will resume.':''} Provider charges may apply.`;
  }
  collect(cx, jobs) {
    this.work(cx, async () => {
      const flow=runById(this.current);
      const final=flow.pipeline && flow.rounds.length===stages(flow.steps).length;
      const report = await collect(jobs, readTextFile, Boolean(final), exec);
      if (report===null) throw new Error('Waiting for final agent reports. Check the terminal for approvals.');
      if (final && !flow.closed && !flow.finished && runById(flow.id)?.revision===flow.revision) saveRun({...flow,finished:true,paused:false,issue:''});
      this.output.set_value(report); this.collected = jobs[0].id;
      this.message = final?'Pipeline complete. Final reports collected.':'Reports collected. Review the text before sending it to the next stage.';
    });
  }
  sidebar() {
    const t=theme(), host=this.pipelineHost(), tab=this.section();
    const runs=tab==='agents'?[]:history().filter(f=>Boolean(f.pipeline)===(tab==='pipelines'));
    const nav = (id, title, subtitle, active, onClick) => v_flex().id(id).flex_shrink_0().px(10).py(8).gap(4).rounded(8).cursor_pointer()
      .bg(active ? t.selected : t.surface).hover(s => s.bg(t.hover)).on_click((_e,cx) => { if (!this.busy) onClick(); cx.notify(); })
      .child(text(title, active ? t.accent : t.foreground, 12.5).font_medium()).child(text(subtitle, t.muted, 11));
    const template = (r, i) => nav('r' + (r.id || i), projects.some(p=>p.name===r.name)?'Staged · '+r.name:r.name, `${stages(r.steps).length} stages · ${r.steps.length} agents`,
      !this.current && !this.pipeline && !this.teamMode && (r.id ? r.id === this.source : !this.source && this.name.value() === r.name), () => this.load(r));
    const list=v_flex().id('library-'+tab).flex_1().min_h(0).overflow_y_scrollbar().gap(4);
    const heading=title=>list.child(label(title).mt(10).mb(3));
    if (tab==='agents') {
      list.child(button('new-agent','+  Create agent',()=>{
        if (this.busy) return;
        this.editTypes('library');
        this.roleEditor.edit();
      },true,'Create a reusable agent type'))
        .child(button('role-library','Agent types',()=>this.editTypes('library'),false,'Browse built-in and custom roles'));
      if (projects.length) heading('FAVORITE PROJECTS').children(projects.map((p,i)=>
        nav('project'+i,p.name,hosts[p.host].title+'  ·  Team of '+membersFor(projectKey(p.host,p.path)).length,
          this.host===p.host && this.dirs[p.host].value()===p.path,()=>this.load(p))));
    } else if (tab==='pipelines') {
      list.child(button('pipeline-empty','+  New pipeline',()=>this.openPipeline({name:'',host,nodes:[]}),true));
      const chains=pipelines();
      if (chains.length) heading('SAVED PIPELINES').children(chains.map(p=>
        nav('pipeline-'+p.id,p.name,`${p.pipeline.nodes.length} workflows · ${hosts[p.host].title}`,
          Boolean(this.pipeline && p.id===this.source),()=>this.openPipeline(pipelineDraft(p),p.id))));
      heading('STARTER PIPELINES').child(nav('pipeline-starter','Image → Model → Rig','2 workflows · 4 agents',
        Boolean(this.pipeline && !this.source && this.name.value()==='Image → Model → Rig'),()=>this.openPipeline(pipelineStarter(host))));
    } else {
      list.child(button('new','+  New flow',()=>{if (!this.busy) this.load({name:'',steps:[step(host,'plan')],host});},true));
      const flows=saved();
      if (flows.length) heading('SAVED FLOWS').children(flows.map(template));
    }
    if (runs.length) heading('RUNS').children(runs.map(f=>nav('run'+f.id,runTitle(f),
      `${f.closed?'Archived':f.finished?'Complete':f.paused?'Paused':(f.autoAdvance?'Auto · ':'')+'Stage '+f.rounds.length} · ${f.name}`,
      this.current===f.id,()=>this.showRun(f))));
    if (tab==='flows') heading('STARTER FLOWS')
      .child(template(modelRecipe(host),'model')).child(template(rigRecipe(host),'rig'))
      .child(template(promptToRigRecipe(host),'prompt-rig'))
      .child(button('new-studio','+  3D model flow',()=>{if (!this.busy) this.load(studioRecipe(host));},false,'Plan → AGY image → Three.js and GLB on one machine'))
      .children(recipes.map(template));
    return v_flex().w(222).h_full().flex_shrink_0().p(13).gap(8).bg(t.surface)
      .child(text('Octopus',t.foreground,19).font_semibold())
      .when(Boolean(this.current && this.drafts[tab]),el=>el.child(button('draft','←  Back to draft',()=>this.selectTab(tab))))
      .child(list)
      .when(tab==='agents',el=>el.child(button('fleet','Fleet',()=>this.switchTo('octopus-fleet')))
        .child(button('auto','Automations',()=>this.switchTo('ws-automations'))));
  }
  overview() {
    const options = { workshop:this.origin };
    if (this.current) options.flowId = this.current;
    else if (this.pipeline) {
      try {
        const config=this.config();
        options.draft={...config,id:'draft',rounds:[],task:inputHeader(config.inputs)+this.task.value(),defaults:flowDefaults(config.paths)};
      } catch (err) { this.message=err.message; return; }
    } else if (this.teamMode) {
      const path=this.dirs[this.host].value().trim(), key=projectKey(this.host,path);
      const members=membersFor(key), profiles=teamProfiles()[key] || {}, project=projectModel(this.host,path);
      options.team = {name:path.split(/[\\/]/).filter(Boolean).pop() || 'Project team', host:hosts[this.host].title, goal:this.goal.value(),
        managed:canDelegate(members,profiles), members:members.map(m=>({role:m.role,name:m.title,detail:m.brief,
          agent:profiles[m.role]?.external?.name || agentTitle(selection(hosts[this.host],profiles[m.role],project).agent)}))};
    } else {
      const steps = this.lines.map(s => ({...s,note:s.note.value()}));
      let inputs;
      try { inputs=this.runInputs.snapshot(); } catch (err) { this.message=err.message; return; }
      options.draft = {id:'draft', name:this.name.value().trim() || 'Untitled flow', steps:route(steps,this.host), rounds:[],
        inputs,task:inputHeader(inputs)+this.task.value(), autoAdvance:this.autoAdvance, loop:this.loop, defaults:flowDefaults(this.dirs.map(d=>d.value().trim()))};
    }
    if (options.draft && (this.task.value().trim() || this.runName.value().trim())) options.draft.title=this.taskTitle();
    openOverlay({mod:'octopus-overview',width:1060,height:680,props:options});
  }
  switchTo(name) {
    if (this.busy) return;
    run('mod.open', { name });
  }
  syncBox() {
    const path = this.dirs[this.host]?.value().trim().replaceAll('\\','/').replace(/\/+$/, '');
    const active = Boolean(path && this.links.some(g => g.paths[this.host] === path));
    return checkbox('sync-box',active,'Project sync' + (this.links.length ? ` · ${this.links.length}` : ''),(_value,cx)=>{
      this.syncPage = true; this.syncAction(cx,'list');
    },'Optional. Starting sync requires a separate confirmation.',Boolean(this.busy));
  }
  teamPanel() {
    const t=theme(), path=this.dirs[this.host].value(), key=projectKey(this.host,path);
    const running=teamTerminals(this.host,path,terminals()).length;
    const members=membersFor(key), profiles=teamProfiles()[key] || {}, project=projectModel(this.host,path);
    const managed=canDelegate(members,profiles), goal=managed && Boolean(this.goal.value().trim());
    const cards=members.map(m=>{
      const p=profiles[m.role], choice=selection(hosts[this.host],p,project);
      const lead=managed && m.role==='manager';
      if (p?.external) return row().flex_1().min_w(0).rounded(8).px(9).py(7).bg(t.surface)
        .child(slot(v_flex().gap(4).child(text(m.title,t.foreground,13).font_semibold())
          .child(text(p.external.name+' · CLI permissions',t.blocked,11.5).tooltip(p.external.bin))))
        .child(button('member-'+m.key,'Edit CLI',()=>this.editCli(m)));
      return row().flex_1().min_w(0).rounded(8).px(9).py(7).bg(lead?t.selected:t.surface)
        .child(v_flex().id('member-'+m.key).flex_1().min_w(0).gap(4).cursor_pointer().hover(s=>s.bg(t.hover))
          .tooltip(`${m.brief}\n${agentTitle(choice.agent)} · ${choice.model} · ${p?.model?'Chosen in this profile':'Project default'}\nEdit profile`)
          .on_click((_,cx)=>{this.editProfile(cx,m,true);cx.notify();})
          .child(row().child(slot(text(m.title+'  ›',lead?t.accent:t.foreground,13).font_semibold()))
            .when(Boolean(p?.mcp ?? hosts[this.host].mcp),el=>el.child(text('MCP',t.accent,11)))
            .child(text(lead?'Dispatch':canEdit({...m,profile:p})?'Can edit':'File reads',lead?t.accent:t.muted,11)))
          .child(text(choiceTitle(choice),p?.model?t.accent:t.muted,11.5)))
        .when(m.role!=='manager',el=>el.child(button('cli-'+m.key,'CLI',()=>this.editCli(m),false,'Assign an external CLI agent to '+m.title)))
        .child(button('skills-'+m.key,skillCount(p),cx=>this.editProfile(cx,m,true,true),false,'Assign skills to '+m.title));
    });
    const rows=[];
    for (let i=0;i<cards.length;i+=2) rows.push(row().flex_none().child(cards[i]).child(cards[i+1] || slot(div())));
    return v_flex().flex_1().min_h(0).gap(10)
      .child(row().child(slot(text(managed?'Manager-led team':'Independent agents',t.foreground,16).font_semibold()))
        .child(text(`${members.length} members`,t.muted))
        .child(button('cli-launch','CLI agents',()=>this.editCli(),false,'Launch AGY Image or another interactive agent on this machine'))
        .child(button('edit-team','Edit team',()=>this.editTypes('team'))))
      .child(text(managed?'One goal. The manager can assign any members in parallel, skip roles or request revisions. No stage gates.':
        'For delegation, include the Agent Manager, enable its team tool and select at least one teammate.',t.muted,12))
      .child(v_flex().flex_1().min_h(0).gap(7).id('members').overflow_y_scrollbar().children(rows))
      .when(managed,el=>el.child(row().child(slot(label('TEAM GOAL  /  ONLY THE MANAGER RECEIVES THIS')))
        .child(this.wand.button('goal',this.goal,'goal',4000,hosts[this.host],selection(hosts[this.host],profiles.manager,project))))
        .child(field(this.goal,68,true)))
      .child(row().child(slot(text('Profiles apply to new sessions. Tool approvals still apply.',t.muted,11.5)))
        .when(Boolean(running),el=>el.child(button('new-team',goal?'New team + goal':'+ New team',cx=>this.team(cx,true),false,'Start a separate team without closing any agents.')))
        .child(button('open-team',goal?'Send to Manager':'Open team',cx=>this.team(cx),true,'Reuse a matching team or open the selected members.')));
  }
  flowName() {
    const count=!this.pipeline && this.source ? saved().find(r=>r.id===this.source)?.steps.length : undefined;
    const changed=count!=null && count!==this.lines.length;
    return row().child(slot(field(this.name,33)))
      .when(changed,el=>el.child(text(`${this.lines.length} in draft · ${count} saved`,theme().blocked)))
      .when(!this.pipeline && this.host!=='all' && !this.lines.some(s=>s.studio || s.cli || s.io),el=>el.child(button('import-team','Use flow as team',cx=>this.useAsTeam(cx),false,'Copy distinct roles, step settings and instructions into this project’s team.')))
      .child(button('edit-inputs','Run inputs',()=>this.editInputs(),false,'Add, rename, reorder or remove fields for this template'))
      .child(button('save',this.source?'Update':'Save',()=>this.save(false),changed))
      .when(Boolean(this.source),e=>e.child(button('copy','Duplicate',()=>this.save(true),false,'Enter a new name first'))
        .child(button('del',this.remove?'Confirm deletion':'Delete',()=>{
          if (!this.remove) { this.remove=true; return; }
          if (this.pipeline) {
            setShared('octopus.pipelines',pipelines().filter(x=>x.id!==this.source));
            this.openPipeline(pipelineStarter(this.host));
          } else {
            setShared('octopus.recipes',saved().filter(x=>x.id!==this.source)); this.load(recipes[0]);
          }
        })));
  }
  studioPanel() {
    const t=theme(), host=this.host;
    const captions=['Planner · GPT-6.3 Astra','Reference · AGY image generation','Three.js · GPT-6.3 Astra + GLB export'];
    return v_flex().size_full().gap(9)
      .child(row().child(slot(text('3D model production',t.foreground,16).font_semibold()))
        .child(button('as-staged','Edit as staged flow',()=>{
          if (this.busy) return;
          const copy=stagedCopy(host,this.lines.map(s=>({note:s.note.value()}))), task=this.task.value(), title=this.runName.value();
          copy.autoAdvance=this.autoAdvance;
          copy.inputs=this.runInputs.snapshot(false);
          copy.paths[host]=this.dirs[host].value();
          this.load(copy);
          this.task.set_value(task);
          this.runName.set_value(title);
          this.message='Independent staged draft. Select Save to keep it. The original flow is unchanged.';
        },false,'Keep this template and open an editable copy in Staged flow.'))
        .child(checkbox('auto-advance',this.autoAdvance,'Auto',on=>{this.autoAdvance=on;},'Advance after each successful stage. Keep Mission Control open.')))
      .child(this.flowName())
      .child(row().id('studio-hosts').h(34).overflow_x_scrollbar().children(hosts.map((h,i)=>button('studio-host'+i,h.title,()=>{
        if (this.busy || i===this.host) return;
        this.host=i;
        this.dirs[i].set_value(studioRecipe(i).paths[i]);
        this.message='';
      },host===i))))
      .child(row().child(label('WORKSPACE')).child(slot(field(this.dirs[host],30))))
      .child(v_flex().flex_1().min_h(0).id('model-stages').overflow_y_scrollbar().gap(8)
        .children(this.lines.map((s,i)=>v_flex().gap(4).flex_none()
          .child(text(`${i+1}   ${captions[i]}`,t.accent,12.5).font_medium()).child(field(s.note,56,true))))
        .when(this.runInputs.fields.length>0,el=>el.child(this.runInputs.render()))
        .child(this.titleField()).child(label('MODEL BRIEF  /  PER RUN · NOT SAVED')).child(this.taskField(host,66)))
      .child(row().child(slot(text('New folder per run · CLI quotas apply',t.muted,11.5)))
        .child(button('probe','Check setup',cx=>this.check(cx),false,'No generation or model calls'))
        .child(button('run',this.autoAdvance?'Start production':'Start first stage',cx=>this.launch(cx),true)));
  }
  editor() {
    if (this.pipeline) return this.pipeline.render(this,saved());
    if (!this.teamMode && this.lines[0]?.studio) return this.studioPanel();
    const t = theme(); let level = 0;
    const taskHost = this.host === 'all' ? this.lines[0].host : this.host;
    const add = parallel => this.lines.push({ ...step(this.host === 'all' ? 0 : this.host, 'plan', '', parallel), note:TextareaState.new({rows:3,placeholder:'Stage instructions'}) });
    return v_flex().size_full().gap(11)
      .when(!this.teamMode,el=>el.child(this.flowName()))
      .when(hosts.length>1, el => el.child(row()
        .child(slot(row().id('target-machines').h(34).overflow_x_scrollbar().children([...hosts.map(h=>h.title),...(this.teamMode?[]:['Distributed'])].map((name,i) => {
          const host = i === hosts.length ? 'all' : i;
          return button('host-pick'+i,name,() => { this.host = host; this.message = ''; this.confirmTeam=null; },this.host === host);
        }))))
        .child(this.syncBox())))
      .child(v_flex().gap(5).id('paths').h(this.host==='all' ? Math.min(3,hosts.length)*34 : 30).flex_shrink_0().overflow_y_scrollbar().children(hosts.map((h,i) => {
        if (this.host !== 'all' && this.host !== i) return null;
        const ready = machines().some(m => m.name === h.on && m.layout === 'ready');
        return row().flex_shrink_0().child(div().size(7).rounded(4).bg(ready ? t.done : t.blocked)).child(div().w(82).child(text(h.title,t.foreground).tooltip(h.title)))
          .child(slot(field(this.dirs[i],28))).child(button('model'+i,choiceTitle(projectModel(i,this.dirs[i].value()),true)+'  ›',cx=>this.editModel(cx,i),false,'Choose the agent and model that new team members and flow steps use in this project'))
          .when(!h.on,el=>el.child(button('browse','Browse',cx=>this.work(cx,async()=>{
            const selected=await pickFolder({prompt:'Select project folder'});
            if (selected) this.dirs[i].set_value(selected);
            this.message='';
          }))))
          .child(button('space'+i,'Workspace', () => {
            const dirs = [...new Set(spaces().filter(s => s.machine === h.on && s.folder).map(s => s.folder))];
            if (dirs.length) this.dirs[i].set_value(dirs[(dirs.indexOf(this.dirs[i].value()) + 1) % dirs.length]);
            else this.message = 'No open workspaces on this machine.';
          },false,'Cycle through open workspaces'));
      }).filter(Boolean)))
      .when(this.teamMode,el=>el.child(this.teamPanel()))
      .when(!this.teamMode && this.lines[0]?.io?.rig,el=>el.child(row().child(label('SOURCE GLB'))
        .child(slot(text(this.lines[0].io.value || 'Select a project-relative GLB',t.accent).tooltip(this.lines[0].io.value)))
        .child(button('rig-input','Change input',cx=>this.editStep(cx,this.lines[0])))
        .child(button('rig-latest','Latest model',()=>{
          const match=history().map(rigFromRun).find(r=>r?.host===taskHost && r.paths[taskHost]===this.dirs[taskHost].value().trim());
          if (!match) {this.message='No completed model in this project. Choose Change input to enter its relative path.';return;}
          this.lines[0].io={...this.lines[0].io,value:match.steps[0].io.value};
          this.message='Selected the most recent completed model in this workspace.';
        }))))
      .when(!this.teamMode && this.runInputs.fields.length>0,el=>el.child(this.runInputs.render()))
      .when(!this.teamMode,el=>el.child(this.titleField()).child(this.taskField(taskHost,76))
      .child(row().child(checkbox('auto-advance',this.autoAdvance,'Auto',on=>{this.autoAdvance=on;},'Send final reports without manual review. Keep the Mission Control tab open.'))
        .child(checkbox('loop',this.loop,'Loop',on=>{this.loop=on;},'Pass the last report to stage one of the next cycle. Each cycle starts new agents.'))
        .when(this.loop,e=>e.child(label('CYCLES')).child(div().w(48).child(field(this.cycles,28)).tooltip('2–999 cycles. Blank repeats until stopped.')))
        .child(slot(text(this.autoAdvance ? 'No handoff review · model charges apply' : 'Review each handoff',this.autoAdvance?t.blocked:t.muted,11.5)))
        .child(button('serial','+ Stage', () => add(false)))
        .child(button('parallel','+ Parallel', () => add(true))))
      .child(v_flex().id('steps').flex_1().min_h(0).overflow_y_scrollbar().gap(6).children(this.lines.map((s,i) => {
        if (i === 0 || !s.parallel) level++;
        const isWrite = canEdit(s), host=this.host==='all'?s.host:this.host;
        const choice=selection(hosts[host],s.profile,projectModel(host,this.dirs[host].value()));
        const title=s.cli ? `${cliTitle(s.cli)} · ${s.cli.model || 'default'}` : choiceTitle(choice,true);
        const tools=row().flex_none().flex_wrap().gap(5)
          .child(button('step'+i,`${level}${i && s.parallel ? ' ∥' : ' ›'}`, () => { if (i) s.parallel = !s.parallel; },false,'Switch between a new stage and parallel execution').w(42))
          .when(this.host === 'all', el => el.child(button('host'+i,hosts[s.host].title, () => {s.host = (s.host + 1) % hosts.length;},false,'Change target machine').w(96)))
          .child(button('role'+i,roleName(s),()=>this.editTypes('step',s),false,roleName(s)+' · Choose a different role or create an agent type').w(122).overflow_hidden().text_color(isWrite ? t.blocked : t.accent))
          // A long title ends in an ellipsis; the tooltip has all of it.
          .child(button('agent'+i,div().min_w(0).truncate().child(title),cx=>this.editStep(cx,s),false,
            `${title}\n${ioLabel(s)}\nEdit agent, model, input, output and instructions`).w(144).text_color(s.cli || s.profile?.model?t.accent:t.foreground))
          .when(Boolean(s.cli || s.io),el=>el.child(button('io'+i,div().min_w(0).truncate().child(ioLabel(s)),cx=>this.editStep(cx,s),false,
            `${ioLabel(s)} · ${s.io?.filename || 'Edit handoff'}`).w(112)))
          .when(!s.cli && !s.io && s.role!=='opinion',el=>el.child(button('skills-step'+i,skillCount(s.profile),cx=>this.editProfile(cx,s,false,true),false,'Assign skills to this step')))
          .child(slot(div()))
          .child(this.expandText('note'+i,s.note,roleName(s)+' · Step instructions',host,choice))
          .child(this.wand.button('note'+i,s.note,'step',1600,hosts[host],choice))
          .child(button('up'+i,'↑', () => { if (i) this.lines.splice(i-1,0,...this.lines.splice(i,1)); },false,'Move up'))
          .child(button('rm'+i,'×', () => {
            if (this.lines.length > 1) {
              this.wand.close(); this.wand = new Wand();
              this.lines.splice(i,1)[0].note.release();
            }
          },false,'Remove step'));
        return v_flex().flex_none().min_w(0).rounded(8).bg(t.surface).p(8).gap(7)
          .child(tools).child(field(s.note,78,true));
      })))
      .child(row().child(slot(text(this.loop && !this.cycles.value().trim() ? 'Repeats until stopped · new agents each cycle' :
        this.lines.some(s=>s.cli)?'CLI steps use their own permissions. Review commands before starting.':
        `${this.host==='all'?'Distributed':hosts[this.host].title} · ${this.lines.length} steps · Same stage runs in parallel`, t.muted, 11.5)))
        .child(button('probe','Check setup', cx => this.check(cx), false, 'Checks availability without starting agents or sending prompts'))
        .child(button('run','Start first stage', cx => this.launch(cx), true))));
  }
  monitor(flow) {
    const t = theme(), groups = stages(flow.steps), idx = flow.rounds.length, jobs = flow.rounds[idx-1];
    const next = !flow.closed && !flow.finished && (groups[idx] || (repeat(flow) ? groups[0] : null)), auto = automatic(flow);
    const first = jobs[0].step, h = hosts[first.host], live = terminals();
    const rig=rigFromRun(flow), title=runTitle(flow), paths=runPaths(flow);
    const legacy=canOrganize(flow);
    const state = flow.finished ? 'Complete' : flow.closed ? 'Archived' : flow.paused ? 'Paused' : auto ? (deckPane() ? 'Auto' : 'Open Mission Control to run Auto') : 'Manual';
    return v_flex().size_full().gap(10)
      .child(row().child(slot(text(title,t.foreground,16).font_semibold().tooltip(title))).child(text(`${state}  ·  Stage ${idx} / ${groups.length}`, t.accent))
        .when(Boolean(flow.loop || flow.cycle>1),el=>el.child(text(`Cycle ${flow.cycle || 1} / ${flow.maxCycles || '∞'}`,t.muted)))
        .when(Boolean(rig),el=>el.child(button('rig-result','Rig this model',()=>{if (!this.busy) this.load(rig);},false,'Open Model to Rig with this output. No agents are launched.')))
        .child(copyButton(this,'copy-prompt-'+flow.id,'Copy prompt',flow.task))
        .child(button('clone','Run again',()=>this.rerun(flow),false,'Edit the prompt in a new draft before starting')))
      .child(row().child(text(flow.name,t.muted,11.5)).child(slot(text(paths,t.accent,11.5).tooltip(paths)))
        .when(legacy,el=>el.child(button('organize','Organize outputs',cx=>this.work(cx,async()=>{
          const updated=await organizeRun(flow);
          this.output.set_value('');this.collected=null;
          this.message='Organized under '+runPaths(updated)+'. Original files kept.';
        }),false,'Copy completed outputs into lowercase folders with their original IDs. Existing links keep working.'))))
      .child(div().max_h(65).id('task').overflow_y_scrollbar().p(10).rounded(8).bg(t.surface).child(flow.task))
      .child(v_flex().id('jobs').max_h(176).min_h(40).overflow_y_scrollbar().gap(4).children(flow.rounds.flatMap((round, k) => round.map(j => {
        const term = liveFor(j,live), h = hosts[j.step.host], state = term?.status;
        return row().flex_shrink_0().p(6).rounded(6).bg(t.surface).child(text(`${k+1}  /  ${h.title}  ·  ${roleName(j.step)}`, t.foreground))
          .when(Boolean(flow.defaults),el=>el.child(text(j.step.cli ? cliTitle(j.step.cli) : j.step.studio || choiceTitle(selection(h,j.step.profile,flow.defaults[j.step.host]),true),t.accent,11)))
          .child(slot(text(j.error || j.step.note, j.error ? t.blocked : t.muted, 11.5).tooltip(j.error || j.step.note)))
          .when(Boolean(j.note), el => el.child(div().max_w(230).child(text(j.note, t.accent, 11).tooltip(j.note))))
          .child(text(status[state] || (term ? 'Starting' : j.address || 'Waiting'), t[state] || t.muted))
          .when(k===idx-1 && canRetry(flow,j,live),el=>el
            .when(j.step.cli && j.step.io?.output==='image',e=>e.child(button('generator-'+j.id,'Change generator',()=>this.changeGenerator(flow,j),false,'Choose a different model or image CLI for this run only')))
            .child(button('retry-'+j.id,'Retry step',cx=>this.retry(cx,flow,j),true,`Launch this step again with the same input.${flow.autoAdvance?' Auto will resume.':''} Provider charges may apply.`)))
          .when(Boolean(term), e => e.child(button('view'+j.id,'Open', () => {
            run(panes().some(p => p.terminal === term.address) ? 'pane.focus' : 'terminal.peek', { terminal: term.address });
          })));
      }))))
      .when(Boolean(flow.issue),el=>el.child(text(flow.issue,t.blocked).tooltip(flow.issue)))
      .child(row().child(slot(label(auto?'AUTO  /  WAITING FOR ALL FINAL REPORTS':'STAGE REPORT  /  HANDOFF')))
        .when(!flow.closed && !flow.finished && flow.loop,el=>el.child(button('stop-loop','Stop loop',()=>{
          if (!this.busy) saveRun({...flow,loop:false});
        },false,'Finish the current cycle without starting another')))
        .when(!flow.closed && !flow.finished && flow.autoAdvance,el=>el.child(button('pause-auto',auto?'Pause Auto':'Resume Auto',()=>{
          if (this.busy) return;
          if (auto) pauseRun(flow.id);
          else { saveRun({...flow,paused:false,issue:''}); this.showRun(flow); this.deck(flow.id); }
          this.message=auto?'Auto paused. Running terminals are unchanged.':'Auto uses original reports, not edited drafts.';
        },false,'Auto forwards final reports without manual edits. Tool approvals still apply.')))
        .when(!auto,el=>el.child(button('read','Collect reports', cx => this.collect(cx, jobs)))
          .child(this.wand.button('handoff',this.output,'handoff',16000,h,selection(h,first.profile,flow.defaults?.[first.host])))))
      .child(div().min_h(0).flex_1().child(auto ?
        div().p(14).text_color(t.muted).child('Keep the Mission Control tab open. Pause Auto to review or edit a handoff. A blocked agent still needs your input in its terminal.') :
        Textarea.new(this.output).size_full().p(11).rounded(8).bg(t.background).border_1().border_color(t.input).text_color(t.foreground)))
      .child(text(next ? 'Up next: ' + next.map(s => hosts[s.host].title + ' · ' + roleName(s)).join('  /  ') : 'Final stage · Review the results above.', t.accent))
      .child(row().child(slot(text('Archiving does not close running terminals.', t.muted, 11.5)))
        .when(!flow.closed, e => e.child(button('archive', this.confirm ? 'Confirm archive' : 'Archive', () => {
          if (this.busy) return;
          if (!this.confirm) { this.confirm = true; return; }
          changeRunHistory(flow.id,'archive'); this.selectTab(this.section());
        })).when(Boolean(next && !auto && !flow.finished), el => el.child(button('advance',groups[idx]?'Approve and continue':'Approve next cycle', cx => this.launch(cx, flow), true, 'Send the original task and edited report to the next stage')))));
  }
  render(cx) {
    if (this.launcher) return div();
    const intent=shared('octopus.inspect');
    if (intent && intent.origin===this.origin && !checking() && !this.busy) {
      setShared('octopus.inspect',null);
      this.inspect(cx,intent);
    }
    const t = theme(), current = runById(this.current), tab=this.section();
    const editor=this.inputEditor || this.stepEditor || this.cli || this.roleEditor || this.profile;
    const root=row().size_full().gap(0).bg(t.popover).text_color(t.foreground).text_size(12);
    if (this.textFocus || editor || this.picker || this.syncPage) {
      const body=this.textFocus ? this.textPanel(t) : editor ? editor.render() : this.picker ? this.modelPanel() : this.syncPanel();
      return root.justify_center().child(v_flex().w_full().max_w(1120).h_full().min_w(0).p(22).gap(12)
        .child(label('OCTOPUS   /   '+tab.toUpperCase()))
        .child(div().flex_1().min_h(0).child(body))
        .when(Boolean(this.message),el=>el.child(text(this.message,t.accent,11.5).tooltip(this.message))));
    }
    return root.child(this.sidebar())
      .child(v_flex().h_full().flex_1().min_w(0).p(18).gap(12)
        .child(row().flex_wrap().child(slot(row()
          .child(button('team-mode','Agents',()=>this.selectTab('agents'),tab==='agents','Project teams, agent profiles and tools').w(100))
          .child(button('flow-mode','Flows',()=>this.selectTab('flows'),tab==='flows','Arrange agents into stages').w(100))
          .child(button('pipelines','Pipelines',()=>this.selectTab('pipelines'),tab==='pipelines','Connect flows as nodes').w(100))))
          .child(button('overview',current?'Overview':'Preview',()=>this.overview(),false,'Inspect this team or flow without leaving the editor'))
          .child(button('deck','Mission Control  ↗',()=>{
            if (!this.busy) this.deck(this.current);
          },false,'Open the live graph in a tab. Your draft stays here.')))
        .child(div().flex_1().min_h(0).child(current ? this.monitor(current) : this.editor()))
        .child(text(this.message || (current?.finished && !this.collected ? 'Complete · Collect reports to read the final results.' :
          this.links.length ? `Sync · ${this.links.length} projects` : 'Agents with write access can change files. Project sync is optional.'), this.message ? this.message===this.saveError?t.blocked:t.accent : t.muted, 11.5).flex_shrink_0().tooltip(this.message || '')));
  }
}
