import { View, div } from 'gpui-kit';
import { h_flex, v_flex } from 'gpui-base';
import { agents, checking, closeOverlay, exec, knownAgents, machines, openOverlay, props, run, setShared, shared, spaces, theme } from 'herdr';
import { hosts, projects } from './hosts.js';
import { agentIds, agentOf, agentTitle } from './agents.js';

const inventory = `const f=require('node:fs'),p=require('node:path'),o=require('node:os');
const dir=process.argv[1];
const repos=f.existsSync(dir)?f.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory() && !d.name.startsWith('.') && f.existsSync(p.join(dir,d.name,'.git'))).map(d=>p.join(dir,d.name)).sort():[];
console.log(JSON.stringify({repos,free:Math.round(o.freemem()/1073741824*10)/10,total:Math.round(o.totalmem()/1073741824)}))`;
// Fleet has its own import root: run agent.mjs on the host as models.js does in Octopus.
const runtime = (h, ...args) => {
  const argv = [h.node, h.home + '/.herdr/octopus/agent.mjs', ...args];
  return h.on ? ['/usr/bin/env', ['PATH=' + h.path, ...argv]] : [argv[0], argv.slice(1)];
};
const leaf = path => path.split(/[\\/]/).filter(Boolean).pop() || path;
const stateNames = { working: 'Working', blocked: 'Needs input', done: 'Done', idle: 'Idle', error: 'Error' };
const text = (s, color, px = 12) => div().text_size(px).text_color(color).truncate().child(s);
// fn null: the button only explains, in its tooltip, why it cannot start anything.
function button(id, label, fn, primary = false, tip = label) {
  const t = theme(), el = h_flex().id(id).h(29).px(10).items_center().rounded(7).bg(primary ? t.solid : t.raised)
    .text_color(primary ? t.solid_foreground : t.foreground).tooltip(tip).child(label);
  return fn ? el.cursor_pointer().hover(s => s.opacity(0.78)).on_click(fn) : el.cursor_not_allowed().opacity(0.45);
}

// agent.mjs detect's agents, or null for a failed check: a timeout, an error or output from an older runtime.
export function readDetect(r) {
  if (r.code) return null;
  try {
    const { agents } = JSON.parse(r.stdout);
    return agents && typeof agents === 'object' && !Array.isArray(agents) ? agents : null;
  } catch { return null; }
}
// Fleet's agent line, one item per agent the install recorded. found: detect's agents; undefined until it
// answers, when the versions come from hosts.js; null when the check failed. why: what keeps an agent below
// its minimum version from starting.
export function agentLine(h, found) {
  const items = Object.keys(h.agents || {}).map(id => {
    const title = agentTitle(id), f = found?.[id], below = Boolean(f && !f.ok);
    const min = f?.min || (agentIds.includes(id) ? agentOf(id).min : '');
    const why = !below ? '' : f.version ? `${title} ${f.version} on ${h.title} is older than ${min}. Update it and run the Octopus installer again.` :
      `${title} on ${h.title} did not report its version. Check that it starts, then run the Octopus installer again.`;
    const text = below ? `${title} ${f.version || 'unavailable'}${min ? ` · needs ${min}+` : ''}` : `${title} ${f?.version || h.agents[id].version || ''}`.trim();
    return { id, title, text, below, why, bin: f?.bin || h.agents[id].bin || title };
  });
  return { items, note: found === null ? 'Run the Octopus installer again to list agents.' : '' };
}

export default class Fleet extends View {
  init(_p, cx) {
    this.info = hosts.map(() => ({}));
    this.page = 0;
    this.selected = { ...(shared('octopus.paths') || {}) };
    if (!checking()) this.refresh(cx);
  }
  refresh(cx) {
    hosts.forEach((h, i) => {
      const info = this.info[i] = {};
      if (!this.online(h)) return;
      const opts = { on: h.on, timeout: 9000 };
      cx.spawn(async cx => {
        try {
          // A failed program check only hides the Codex button.
          const [scan, programs] = await Promise.all([exec(h.node, ['-e', inventory, h.root], opts), knownAgents({on:h.on}).catch(() => [])]);
          info.codex = programs.find(p => p.key === 'codex' && p.installed)?.run;
          if (scan.code) throw new Error(scan.stderr);
          Object.assign(info, JSON.parse(scan.stdout));
          if (this.info[i] !== info) return;
          const active = spaces().find(s => s.machine === h.on && s.active);
          const path = this.selected[i] || (active && info.repos.includes(active.folder) && active.folder) || projects.find(p=>p.host===i)?.path || info.repos[0];
          if (path) this.select(i, path, cx);
        } catch (e) { info.error = String(e); }
        cx.notify();
      });
      // The version check can take 20 seconds or fail; the projects and buttons never wait for it.
      cx.spawn(async cx => {
        let found = null;
        try { found = readDetect(await exec(...runtime(h, 'detect'), { ...opts, timeout: 20000 })); } catch { /* found stays null */ }
        if (this.info[i] !== info) return;
        info.found = found;
        cx.notify();
      });
    });
    cx.notify();
  }
  online(h) { return machines().some(m => m.name === h.on && m.layout === 'ready'); }
  select(i, path, cx) {
    this.selected[i] = path;
    const info = this.info[i];
    info.git = 'Reading Git status…';
    cx.spawn(async cx => {
      try {
        const opts = { on: hosts[i].on, cwd: path, timeout: 9000 };
        const [head, changes] = await Promise.all([
          exec('git', ['--no-optional-locks', 'rev-parse', '--short', 'HEAD'], opts),
          exec('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status', '--porcelain', '--branch', '-uno'], opts),
        ]);
        if (this.selected[i] !== path) return;
        const [branch, ...files] = changes.stdout.trim().split(/\r?\n/);
        info.git = changes.code ? 'Git status unavailable' : `${branch.replace(/^## /, '')} · ${head.stdout.trim() || 'No commits'} · ${files.length} tracked changes`;
      } catch (e) { if (this.selected[i] === path) info.git = String(e); }
      cx.notify();
    });
    cx.notify();
  }
  switchTo(name) { closeOverlay(props().overlay); run('mod.open', { name }); }
  start(i, argv) {
    const folder = this.selected[i];
    closeOverlay(props().overlay);
    run('space.new', { name: leaf(folder), folder, machine: hosts[i].on || '', argv });
  }
  card(h, i, list) {
    const t = theme(), info = this.info[i], online = this.online(h), path = this.selected[i];
    const paths = [...new Set([...projects.filter(p=>p.host===i).map(p=>p.path), ...(info.repos || []), ...(path ? [path] : []), ...spaces().filter(s => s.machine === h.on && s.folder && !['/', h.home].includes(s.folder)).map(s => s.folder)])];
    const blocked = list.filter(a => a.status === 'blocked').length;
    const sub = info.error || (info.repos ? `${info.free}/${info.total} GB free` : 'Refresh to load details');
    // Versions come from agent.mjs detect; until it answers, from the install record in hosts.js.
    const line = agentLine(h, info.found), project = path ? leaf(path) : '';
    const installed = line.items.map(a => text(a.text, a.below ? t.blocked : t.muted, 11.5).tooltip(a.why || a.bin));
    return v_flex().flex_1().min_w(0).h_full().bg(t.background).border_1().border_color(t.border).rounded(12).p(13).gap(9)
      .child(h_flex().items_center().gap(7).child(div().size(8).rounded(4).bg(online ? t.done : t.blocked))
        .child(div().flex_1().truncate().font_semibold().text_size(15).child(h.title)).child(text(h.platform, t.muted)))
      .child(text(online ? sub : h.on ? 'Offline · hc machine login ' + h.on : 'Herdr Core offline', online && !info.error ? t.muted : t.blocked, 11.5))
      .child(h_flex().items_center().gap(10).flex_wrap().child(text('INSTALLED', t.dim, 11)).children(installed)
        .when(Boolean(line.note), el => el.child(text(line.note, t.blocked, 11.5).tooltip(line.note))))
      .child(h_flex().items_center().justify_between().child(text(`AGENTS   ${list.length}`, t.dim, 11))
        .child(text(blocked ? `${blocked} need input` : `${list.filter(a => a.status === 'working').length} working`, blocked ? t.blocked : t.muted, 11.5)))
      .child(v_flex().id(`agents${i}`).h(125).flex_shrink_0().overflow_y_scrollbar().gap(3)
        .when(!list.length, el => el.child(text('No agents running', t.dim)))
        .children(list.map(a => h_flex().id(`a-${a.address}`).cursor_pointer().items_center().gap(6).px(6).h(29).flex_shrink_0().rounded(6).bg(t.surface)
          .hover(s => s.bg(t.hover)).on_click(() => { closeOverlay(props().overlay); run('agent.focus', { terminal: a.address }); })
          .tooltip(`${a.address} · ${a.title || a.program.name}`).child(div().flex_1().min_w(0).truncate().child(`${a.space_name} · ${a.tab_name && a.tab_name !== String(a.tab_index) ? a.tab_name : a.program.key}`))
          .child(text(stateNames[a.status] || a.status, t[a.status] || t.muted, 11)))))
      .child(text(`PROJECTS   ${paths.length}`, t.dim, 11))
      .child(v_flex().id(`repos${i}`).flex_1().min_h(0).overflow_y_scrollbar().gap(2)
        .when(!paths.length,el => el.child(text('No Git projects under ' + h.root, t.muted, 11).tooltip(h.root)))
        .children(paths.map((p, j) => h_flex().id(`p${i}-${j}`).h(26).px(7).flex_shrink_0().items_center().rounded(5).cursor_pointer()
          .bg(p === path ? t.selected : t.background).hover(s => s.bg(t.hover)).tooltip(p).on_click((_e,cx) => this.select(i, p, cx))
          .child(text(leaf(p), p === path ? t.accent : t.foreground)))))
      .when(Boolean(path && online), el => el.child(v_flex().gap(5).p(9).rounded(7).bg(t.surface)
        .child(div().font_medium().truncate().tooltip(path).child(leaf(path))).child(text(info.git || '', t.muted, 11)))
        .child(h_flex().gap(6).flex_wrap().children(line.items.map(a => button(`launch-${a.id}-${i}`, a.title + '…', a.below ? null : () => {
          setShared('octopus.paths',this.selected); setShared('octopus.fromFleet',{host:i,launch:a.id}); this.switchTo('octopus');
        }, a.id === h.agent && !a.below, a.why || `Start ${a.title} in ${project}. You choose its model first.`)))
          .child(button(`sh${i}`, 'Terminal', () => this.start(i), false, `Open a shell in ${project}`))
          .child(button(`team${i}`, 'Team', () => { setShared('octopus.paths', this.selected); setShared('octopus.fromFleet', {host:i}); this.switchTo('octopus'); },
            false, `Open Octopus with the project team for ${project}`))
          .when(Boolean(info.codex), el => el.child(button(`codex${i}`, 'Codex', () => this.start(i,info.codex), false, `Start Codex in ${project}`)))));
  }
  render() {
    const t = theme(), live = agents();
    const groups = hosts.map(h => live.filter(a => h.on ? a.address.startsWith(h.on + '/') : !a.address.includes('/'))
      .sort((a,b) => Number(b.status === 'blocked') - Number(a.status === 'blocked')));
    return v_flex().size_full().p(18).gap(13).bg(t.popover).text_color(t.foreground).text_size(12)
      .child(h_flex().items_center().gap(9).child(div().text_size(19).font_semibold().child('Octopus Fleet'))
        .child(div().flex_1().child(text(`${hosts.filter(h => this.online(h)).length} / ${hosts.length} online   ·   ${groups.reduce((n,g)=>n+g.length,0)} agents`, t.muted)))
        .when(this.page>0, el=>el.child(button('previous','Previous',(_,cx)=>{this.page-=3;cx.notify();})))
        .when(this.page+3<hosts.length, el=>el.child(button('next','Next',(_,cx)=>{this.page+=3;cx.notify();})))
        .child(button('overview','Overview',()=>openOverlay({mod:'octopus-overview',width:1060,height:680,props:{origin:props().overlay}})))
        .child(button('reload', 'Refresh', (_e,cx) => this.refresh(cx))).child(button('close', 'Close', () => closeOverlay(props().overlay))))
      .child(h_flex().flex_1().min_h(0).gap(11).children(hosts.slice(this.page,this.page+3).map((h,i) => this.card(h, this.page+i, groups[this.page+i]))))
      .child(h_flex().items_center().gap(10).child(div().flex_1().child(text('Focus an agent or select a project. Checkouts are not synced automatically.', t.muted)))
        .child(button('toflow', hosts.length>1?'Distributed flow':'Open Octopus', () => { setShared('octopus.paths', this.selected); setShared('octopus.fromFleet', {host:hosts.length>1?'all':0}); this.switchTo('octopus'); }, true)));
  }
}
