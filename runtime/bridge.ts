import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import type { ExtensionAPI } from '@oh-my-pi/pi-coding-agent';
import { bindRoleTools } from './access.mjs';
import { clip, runGit, views } from './git.mjs';

// Loaded by Octopus role commands. Ordinary OMP sessions never write these reports.
export default function bridge(pi: ExtensionAPI) {
  let job = '';
  let delivered = false;
  pi.registerFlag('octopus-mcp', {type:'string', default:'off', description:'Octopus MCP access: off, read or all'});
  const index = process.argv.findIndex(arg => arg==='--tools' || arg.startsWith('--tools='));
  if (index >= 0) {
    const arg = process.argv[index];
    const permitted = new Set((arg==='--tools' ? process.argv[index+1] || '' : arg.slice('--tools='.length)).split(',').filter(Boolean));
    bindRoleTools(pi,permitted);
  }
  if (!process.argv.includes('--no-context-files')) {
    pi.registerTool({
      name: 'octopus_git', label: 'Octopus · Git',
      description: 'Read Git status, staged or unstaged diff, or recent commits in the working folder. No writes.',
      parameters: pi.zod.object({ view: pi.zod.enum(['status', 'staged', 'diff', 'log']) }),
      // git.mjs keeps the repository's own configuration from running programs.
      async execute(_id, { view }, _signal, _update, ctx) {
        return { content: [{ type: 'text', text: clip(await runGit(views[view], ctx.cwd)) }], details: { view } };
      },
    });
  }
  pi.on('before_agent_start', (event, ctx) => {
    if (job || ctx.agent?.kind === 'sub') return;
    job = event.prompt.match(/^OCTOPUS:([a-z0-9]{8,32})[ \t]*(?:\r?\n|$)/)?.[1] || '';
  });
  pi.on('agent_end', (event, ctx) => {
    if (!job || delivered || ctx.agent?.kind === 'sub') return;
    const last = event.messages.at(-1);
    if (last?.role !== 'assistant' || last.stopReason !== 'stop') return;
    const text = last.content.filter(p => p.type === 'text').map(p => p.text).join('\n').trim();
    if (!text) return;
    const dir = new URL('./reports/',import.meta.url);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const path = new URL(job + '.json',dir);
    const tmp = new URL(job + '.' + process.pid + '.tmp',dir);
    writeFileSync(tmp, JSON.stringify({ job, text: text.length > 5000 ? text.slice(0, 5000) + '\n[See terminal for the rest.]' : text }), { mode: 0o600 });
    renameSync(tmp, path);
    delivered = true;
  });
}
