import { agents } from './meta.mjs';

// OMP keeps its native extensions. bridge.ts writes reports and limits tools;
// team.ts reads the roster from the first two lines of the appended prompt.
export default {
  id: 'omp',
  prepare(spec, { runtime }) {
    const args = ['--no-extensions', '-e', `${runtime}/bridge.ts`];
    if (spec.mcp !== 'off') args.push(`--octopus-mcp=${spec.mcp}`);
    if (spec.team) args.push('-e', `${runtime}/team.ts`);
    if (!spec.tools.includes('lsp')) args.push('--no-lsp');
    if (!spec.context) args.push('--no-context-files', '--no-rules');
    args.push(...agents.omp.plain(spec));
    if (spec.skills.mode !== 'auto') args.push('--no-skills');
    // The SKILL.md file, as the mod passed before adapters: 19.0.0 was never checked with a folder.
    for (const { file } of spec.skills.dirs) args.push('--skill', file);
    const roster = spec.team ? `OCTOPUS_TEAM=${spec.team.id}\nOCTOPUS_MEMBERS=${JSON.stringify(spec.team.members)}\n` : '';
    args.push('--approval-mode', spec.approval, '--tools', spec.tools.join(','), '--append-system-prompt', roster + spec.system);
    return { args, env: {}, files: [], promptArgs: [] };
  },
  models(bin, run) {
    const list = JSON.parse(run(bin, ['models', '--json', '--no-extensions'])).models
      .filter(m => m.kind === 'chat' && m.selector === m.provider + '/' + m.id)
      .map(m => ({ id: m.selector, name: m.name, provider: m.provider, efforts: m.thinking ?? [],
        context: m.contextWindow ?? 0, vision: Boolean(m.input?.includes('image')) }));
    if (!list.length) throw new Error('No chat models available. Check your OMP sign-in.');
    return { list, open: false };
  },
  // The installer puts the quoted executable in front of this tail.
  template(role, def, host, { runtime, quote }) {
    const parts = ['--no-extensions', '-e', quote(`${runtime}/bridge.ts`)];
    if (host.mcp) parts.push('--octopus-mcp=all');
    parts.push('--model', quote(host.model));
    if (host.effort) parts.push('--thinking', quote(host.effort));
    if (def.approval) parts.push('--approval-mode', 'write');
    if (!def.context) parts.push('--no-context-files', '--no-skills', '--no-rules');
    if (!def.tools.includes('lsp')) parts.push('--no-lsp');
    parts.push('--tools', def.tools.join(','));
    return { tail: parts.join(' '), files: [] };
  },
};
