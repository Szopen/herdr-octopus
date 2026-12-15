import { agents } from './meta.mjs';

const builtin = {
  read: ['Read'], grep: ['Grep'], glob: ['Glob'], edit: ['Edit'], write: ['Write'], bash: ['Bash'],
  // 2.1.325 switches TodoWrite off by default in favour of the task tools. Whether 2.1.112
  // accepts the task tool names in --tools is not checked yet; a live session will tell.
  todo: ['TodoWrite', 'TaskCreate', 'TaskGet', 'TaskUpdate', 'TaskList'],
  web_search: ['WebSearch', 'WebFetch'], ask: ['AskUserQuestion'], lsp: ['LSP'],
};
// Tools that change things or reach outside. With approval 'write' the session settings ask
// before each: command-line settings rank above the project's, and an ask rule beats an
// allow rule, so a project's own settings cannot remove the prompt.
const gated = ['Edit', 'Write', 'Bash', 'WebFetch', 'WebSearch'];
// Octopus's own tools come from mcp.mjs, registered as the server "octopus".
const octopus = { octopus_git: 'mcp__octopus__octopus_git', team: 'mcp__octopus__team' };
const shellQuote = value => `'${value.replaceAll("'", `'"'"'`)}'`;
const json = value => `${JSON.stringify(value, null, 2)}\n`;
// --tools limits what the model can call, so Skill must be listed for skills to load.
const builtins = (tools, skills) => [...tools.flatMap(key => builtin[key] ?? []), ...(skills ? ['Skill'] : [])];
const mcpTools = tools => tools.filter(key => octopus[key]).map(key => octopus[key]);

export default {
  id: 'claude',
  prepare(spec, { node, runtime, dir }) {
    const tools = builtins(spec.tools, spec.skills.mode !== 'none');
    const extra = mcpTools(spec.tools);
    const args = [...agents.claude.plain(spec), '--permission-mode', 'default', '--tools', tools.join(',')];
    const files = [{ path: 'role.md', text: spec.system }];
    if (spec.mcp === 'off') args.push('--strict-mcp-config');
    if (extra.length) {
      const server = [`${runtime}/mcp.mjs`, '--cwd', spec.cwd];
      if (spec.tools.includes('octopus_git')) server.push('--git');
      if (spec.team) server.push('--team', spec.team.id, '--members', JSON.stringify(spec.team.members));
      files.push({ path: 'mcp.json', text: json({ mcpServers: { octopus: { command: node, args: server } } }) });
      args.push('--mcp-config', `${dir}/mcp.json`);
      if (spec.approval === 'write') args.push('--allowedTools', extra.join(','));
    }
    args.push('--append-system-prompt-file', `${dir}/role.md`);
    const ask = spec.approval === 'always-ask' ? [...tools, ...(extra.length ? ['mcp__octopus'] : [])] : tools.filter(tool => gated.includes(tool));
    if (spec.job || ask.length) {
      const settings = {};
      if (spec.job) {
        const command = `${shellQuote(node)} ${shellQuote(`${runtime}/report.mjs`)} claude ${spec.job}`;
        settings.hooks = { Stop: [{ hooks: [{ type: 'command', command }] }] };
      }
      if (ask.length) settings.permissions = { ask };
      files.push({ path: 'settings.json', text: json(settings) });
      args.push('--settings', `${dir}/settings.json`);
    }
    if (spec.skills.dirs.length) {
      args.push('--add-dir', `${dir}/skills`);
      for (const skill of spec.skills.dirs) files.push({ path: `skills/.claude/skills/${skill.name}`, link: skill.dir });
    }
    return { args, env: {}, files, promptArgs: ['--'] };
  },
  // Claude Code has no catalog command: offer its aliases and accept exact IDs.
  models() {
    const list = [['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']].map(([id, name]) =>
      ({ id, name, provider: 'anthropic', efforts: [...agents.claude.efforts], context: 0, vision: true }));
    return { list, open: true };
  },
  template(role, def, host, { node, runtime, quote }) {
    const tools = builtins(def.tools, def.context).join(',');
    const parts = ['--model', quote(host.model)];
    if (host.effort) parts.push('--effort', quote(host.effort));
    parts.push('--permission-mode', 'default', '--tools', tools || '""');
    if (!host.mcp) parts.push('--strict-mcp-config');
    if (!def.tools.includes('octopus_git')) return { tail: parts.join(' '), files: [] };
    // Without --cwd the server reads Git in the session's working folder.
    const file = 'static/claude-mcp.json';
    parts.push('--mcp-config', quote(`${runtime}/${file}`), '--allowedTools', octopus.octopus_git);
    const text = json({ mcpServers: { octopus: { command: node, args: [`${runtime}/mcp.mjs`, '--git'] } } });
    return { tail: parts.join(' '), files: [{ path: file, text }] };
  },
};
