import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import type { ExtensionAPI } from '@oh-my-pi/pi-coding-agent';

// Only the manager loads this extension, with the roster selected at launch.
export default function team(pi: ExtensionAPI) {
  const index = process.argv.indexOf('--append-system-prompt');
  const tag = index < 0 ? null : process.argv[index + 1]?.match(/^OCTOPUS_TEAM=([a-f0-9]{20})\nOCTOPUS_MEMBERS=(\{[^\n]*\})\n/);
  if (!tag) throw new Error('Octopus team roster is missing.');
  const teamId = tag[1];
  const members = new Map<string,string>();
  for (const [key,title] of Object.entries(JSON.parse(tag[2]))) {
    if (!/^[a-z][a-z0-9]{0,10}$/.test(key) || key==='manager' || typeof title!=='string' || !title.trim()) throw new Error('Invalid Octopus team member.');
    members.set(key,title);
  }
  const roles = [...members.keys()];
  if (!roles.length) throw new Error('No Octopus team peers were selected.');
  const { hosts: [{ hc: executable }] } = JSON.parse(readFileSync(new URL('./hosts.json',import.meta.url),'utf8'));
  const call = promisify(execFile);
  pi.registerTool({
    name: 'team', label: 'Octopus · Team',
    description: 'Coordinate only the selected peers on this machine. Call status, send a task, wait for the peer, or read its terminal. Never bypass approvals.',
    parameters: pi.zod.object({ role: pi.zod.enum(roles as [string,...string[]]), action: pi.zod.enum(['status','send','wait','read']), message: pi.zod.string().optional() }),
    async execute(_id, { role, action, message }, signal) {
      const title = members.get(role);
      if (!title) throw new Error('That agent is not on this team.');
      const hc = async (...args: string[]) => (await call(executable, args, {signal, windowsHide: true, timeout: 35000, maxBuffer: 2097152})).stdout;
      const t = JSON.parse(await hc('get',role + '-' + teamId,'--json'));
      if (!t.address || t.address.includes('/') || t.labels?.['octopus.team'] !== teamId || t.labels?.['octopus.role'] !== role || t.state !== 'live') {
        throw new Error('That team member does not have a live terminal on this machine.');
      }
      const status = t.status?.state || 'starting';
      let text = JSON.stringify({ role, title, address: t.address, status, turn: t.turn });
      if (action === 'send') {
        if (!message?.trim()) throw new Error('Enter a task for the team member.');
        if (status !== 'idle' && status !== 'done') throw new Error(`${title} is not ready for a task (${status}).`);
        // The CLI only accepts idle or working as conditional states, not done.
        text = await hc('send','--json',...(status==='idle' ? ['--if','idle'] : []),t.address,'Task from the team manager:\n' + message);
      } else if (action === 'wait') text = await hc('wait', t.address, '--timeout', '25', '--json');
      else if (action === 'read') text = (await hc('read', t.address, '--lines', '32')).slice(-9000);
      return {content: [{type:'text',text}], details: { role, action }};
    },
  });
}
