import { hosts } from './hosts.js';

export async function syncCommand(exec, action, ...args) {
  const result = await exec(hosts[0].node, [hosts[0].home + '/.herdr/octopus/sync.mjs', action, ...args], {timeout:240000});
  if (result.code) throw new Error(result.stderr.trim() || 'Could not read the sync state.');
  return JSON.parse(result.stdout);
}
export function ready(group) {
  return group.links === hosts.length - 1 && !group.issues.length && !group.conflicts && hosts.every((_,i) => group.paths[i]);
}
export function syncSummary(group) {
  if (group.conflicts) return `${group.conflicts} conflicts · Both copies kept. Resolve manually.`;
  if (group.issues.length) return group.issues.join(', ');
  return `Active on ${group.links + 1} machines`;
}
