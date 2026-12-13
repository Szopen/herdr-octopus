// OMP discovers MCP tools asynchronously. Use registered server metadata, not
// a name prefix: a similarly named custom tool is not an MCP permission.
export function bindRoleTools(pi, permitted) {
  const mode = () => pi.getFlag('octopus-mcp');
  const allowedMcp = (tool, access) => tool.mcpServerName && tool.mcpToolName &&
    (access === 'all' || (access === 'read' && tool.mcpReadOnlyHint === true));

  async function select() {
    const active = pi.getActiveTools();
    const access = mode();
    const next = new Set(active.filter(name => permitted.has(name)));
    if (access === 'all' || access === 'read') {
      for (const tool of pi.getAllTools()) if (allowedMcp(tool,access)) next.add(tool.name);
    }
    // report_issue is pinned by OMP; exclude it from the change comparison
    // so an unchanged toolset cannot trigger a prompt preparation loop.
    if (active.some(name => !next.has(name) && name !== 'report_issue') || [...next].some(name => !active.includes(name))) {
      await pi.setActiveTools([...next]);
    }
  }
  pi.on('session_start',select);
  pi.on('before_agent_start',select);
  pi.on('turn_start',select);
  pi.on('tool_call',event=>{
    if (permitted.has(event.toolName)) return;
    const access=mode();
    if (pi.getAllTools().some(tool=>tool.name===event.toolName && allowedMcp(tool,access))) return;
    return {block:true,reason:`${event.toolName} is not enabled for this Octopus role. Use an available tool or continue without it.`};
  });
}
