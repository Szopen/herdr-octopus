import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { promisify } from 'node:util';
import type { ExtensionAPI } from '@oh-my-pi/pi-coding-agent';
import { coordinator } from './dispatch.mjs';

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
  const member = pi.zod.enum(roles as [string,...string[]]);
  pi.registerTool({
    name: 'team', label: 'Octopus · Team',
    description: 'Coordinate your project team. For dispatch only assignments [{role,message}] select recipients; the top-level role is ignored. For status use role=null to list everyone. For wait and read choose one role. Never bypass approvals.',
    parameters: pi.zod.object({
      action: pi.zod.enum(['status','dispatch','wait','read']),
      role: member.nullable().optional(),
      assignments: pi.zod.array(pi.zod.object({role:member,message:pi.zod.string()})).nullable().optional(),
    }),
    async execute(_id, args, signal) {
      const hc = async (...argv: string[]) => (await call(executable, argv, {signal, windowsHide:true, timeout:70000, maxBuffer:2097152})).stdout;
      const result = await coordinator(teamId, members, hc)(args);
      return {content: [{type:'text',text:typeof result === 'string' ? result : JSON.stringify(result)}], details: { action:args.action }};
    },
  });
}
