import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import type { ExtensionAPI } from '@oh-my-pi/pi-coding-agent';

// Loaded by Octopus role commands. Ordinary OMP sessions never write these reports.
export default function bridge(pi: ExtensionAPI) {
  let job = '';
  let delivered = false;
  // MCP servers can register tools after --tools is evaluated. Keep the role
  // allowlist in force for late registrations as well.
  const index = process.argv.findIndex(arg => arg==='--tools' || arg.startsWith('--tools='));
  if (index >= 0) {
    const arg = process.argv[index];
    const permitted = new Set((arg==='--tools' ? process.argv[index+1] || '' : arg.slice('--tools='.length)).split(',').filter(Boolean));
    pi.on('session_start', async () => {
      await pi.setActiveTools(pi.getActiveTools().filter(name => permitted.has(name)));
    });
    pi.on('tool_call', event => {
      if (!permitted.has(event.toolName)) return { block: true, reason: 'This tool is outside the Octopus role’s allowlist.' };
    });
  }
  const git = {
    status: ['status', '--short', '--branch', '--untracked-files=normal'],
    staged: ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color'],
    diff: ['diff', '--no-ext-diff', '--no-textconv', '--no-color'],
    log: ['log', '-8', '--no-show-signature', '--oneline', '--no-color'],
  };
  if (!process.argv.includes('--no-context-files')) {
    pi.registerTool({
      name: 'octopus_git', label: 'Octopus · Git',
      description: 'Read Git status, staged or unstaged diff, or recent commits in the working folder. No writes.',
      parameters: pi.zod.object({ view: pi.zod.enum(['status', 'staged', 'diff', 'log']) }),
      async execute(_id, { view }, _signal, _update, ctx) {
        const text = execFileSync('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', ...git[view]],
          { cwd: ctx.cwd, encoding: 'utf8', maxBuffer: 4194304, timeout: 10000, windowsHide: true });
        return { content: [{ type: 'text', text: text.length > 30000 ? text.slice(0, 30000) + '\n[truncated]' : text || '(empty)' }], details: { view } };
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
