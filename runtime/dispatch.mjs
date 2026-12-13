// The CLI runs on the manager's machine. Never accept an address from the model.
export function coordinator(teamId, members, hc) {
  async function lookup(role) {
    const name = `${role}-${teamId}`;
    const t = JSON.parse(await hc('get', name, '--json'));
    if (!t.address || t.address.includes('/') || t.name !== name || t.state !== 'live' ||
        t.labels?.['octopus.team'] !== teamId || t.labels?.['octopus.role'] !== role) {
      throw new Error('No matching live terminal in this team on this machine.');
    }
    return { role, title:members.get(role), address:t.address, status:t.status?.state || 'starting', turn:t.turn };
  }

  return async ({action, role, assignments}) => {
    if (action === 'dispatch') {
      // Strict tool schemas can supply a top-level role even for a batch.
      // Only the entries in assignments are recipients, never that extra field.
      if (!assignments?.length) throw new Error('Use assignments with one task per selected role.');
      const seen = new Set();
      for (const task of assignments) {
        if (!members.has(task.role) || seen.has(task.role) || !task.message?.trim()) {
          throw new Error('Use distinct team members with non-empty tasks. Nothing was sent.');
        }
        seen.add(task.role);
      }
      // Do not wait for one agent to finish before starting the others. A busy or
      // blocked agent must not hide deliveries to the rest of the batch.
      return Promise.all(assignments.map(async ({role, message}) => {
        let peer;
        try {
          peer = await lookup(role);
          if (!['idle','done'].includes(peer.status)) return {...peer, delivery:'not sent'};
          // hc accepts only idle and working as --if values. Never use --force.
          const guard = peer.status === 'idle' ? ['--if','idle'] : [];
          const result = JSON.parse(await hc('send','--json',...guard,peer.address, 'Task from the team manager:\n'+message.trim()));
          return {...peer, delivery:'sent', result};
        } catch (error) {
          return {role, delivery:peer?'unconfirmed; read before retrying':'not sent', error:error.message};
        }
      }));
    }
    if (assignments?.length) throw new Error('Assignments require dispatch.');
    if (action === 'status' && !role) {
      return Promise.all([...members.keys()].map(key => lookup(key).catch(error => ({role:key,error:error.message}))));
    }
    if (!members.has(role)) throw new Error('Choose a role from this team.');
    const peer = await lookup(role);
    if (action === 'status') return peer;
    if (action === 'wait') return JSON.parse(await hc('wait',peer.address,'--timeout','25','--json'));
    if (action === 'read') return (await hc('read',peer.address,'--lines','32')).slice(-9000);
    throw new Error('Unknown team action.');
  };
}
