// Static facts per agent. The installer copies this file into each mod as agents.js,
// so it must stay free of imports and Node APIs.
export const agents = {
  omp: {
    id: 'omp', title: 'OMP', bin: 'omp', min: '19.0.0', experimental: false,
    tools: ['read', 'grep', 'glob', 'octopus_git', 'todo', 'ask', 'web_search', 'team', 'lsp', 'edit', 'write', 'bash', 'ast_edit'],
    approvals: ['write', 'always-ask'],
    mcp: ['off', 'read', 'all'],
    skills: ['auto', 'pick', 'none'],
    efforts: null, // per model, from the catalog
    autoEffort: true, // 'auto' is accepted whatever the model lists
    askCoversMcp: true, // always-ask also asks before tools from the user's own MCP servers
    skillsByName: false, // each selected skill is passed as its SKILL.md file
    openModels: false,
    modelPattern: /^[A-Za-z0-9][\w.-]*\/[^\s,\x00]+$/,
    plain: ({ model, effort }) => ['--model', model, ...(effort ? ['--thinking', effort] : [])],
  },
  claude: {
    id: 'claude', title: 'Claude Code', bin: 'claude', min: '2.1.112', experimental: false,
    tools: ['read', 'grep', 'glob', 'octopus_git', 'todo', 'ask', 'web_search', 'team', 'lsp', 'edit', 'write', 'bash'],
    approvals: ['write', 'always-ask'],
    mcp: ['off', 'all'],
    skills: ['auto', 'none'],
    efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
    autoEffort: false,
    askCoversMcp: false, // permissions.ask names only built-in tools and Octopus's own server
    skillsByName: true, // each selected skill is linked as .claude/skills/<folder name>
    openModels: true,
    // Aliases and exact IDs, including Bedrock (us.anthropic.…-v1:0), Vertex (…@20250929) and ARNs.
    modelPattern: /^[A-Za-z0-9][A-Za-z0-9._:@\/\[\]-]{0,119}$/,
    plain: ({ model, effort }) => ['--model', model, ...(effort ? ['--effort', effort] : [])],
  },
};

export const agentIds = Object.keys(agents);

// An includes check, not agents[id]: an ID such as 'toString' must not resolve.
export function agentOf(id) {
  if (!agentIds.includes(id)) throw new Error(`Unknown agent: ${id}`);
  return agents[id];
}

export function agentTitle(id) {
  return agentIds.includes(id) ? agents[id].title : id;
}

export function normalizeTools(agent, tools) {
  const known = agentOf(agent).tools;
  return tools.filter(key => known.includes(key));
}

export function validModel(agent, model) {
  return typeof model === 'string' && agentOf(agent).modelPattern.test(model);
}

export function validEffort(agent, effort, modelEfforts) {
  const entry = agentOf(agent);
  if (typeof effort !== 'string') return false;
  if (effort === '') return true;
  // An effort becomes a command-line argument, so its shape is checked before any list.
  if (!/^[a-z]+$/.test(effort)) return false;
  if (entry.autoEffort && effort === 'auto') return true;
  const levels = Array.isArray(modelEfforts) ? modelEfforts : entry.efforts;
  return levels === null || levels.includes(effort);
}

export function parseVersion(text) {
  return typeof text === 'string' ? text.match(/\d+\.\d+\.\d+/)?.[0] ?? null : null;
}

export function compareVersions(a, b) {
  const left = a.split('.').map(Number), right = b.split('.').map(Number);
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff) return diff > 0 ? 1 : -1;
  }
  return 0;
}
