// Only fixed labels cross the process boundary. Never pass MCP arguments or user names.
const tools = new Set([
  'bash',
  'read',
  'write',
  'edit',
  'glob',
  'grep',
  'search',
  'apply_patch',
  'web_search',
  'web_fetch',
  'shell',
  'ls',
  'task',
  'read_file',
  'write_file',
  'list_files',
  'run_command',
  'update_plan',
  'spawn_agent',
  'view_image',
]);
function label(name) {
  const key = typeof name === 'string' ? name.toLowerCase() : '';
  if (tools.has(key)) return key;
  switch (key) {
    case 'mcp__lascoria_local__observe_shared_window':
      return 'Observe window';
    case 'mcp__lascoria_local__press_shared_window_button':
      return 'Press button';
    case 'mcp__lascoria_local__check_shared_preview':
      return 'Check preview';
    default:
      return key.startsWith('mcp__') ? 'External tool' : 'Other tool';
  }
}
export function activityObservation({ method, params: p }, observed) {
  const item = p.item;
  const turn = item?.turnId ?? p.turnId;
  if (typeof turn !== 'string' || !turn || turn.length > 128) return;
  const base = { kind: 'insight', turn, observed, prompt: 0, output: 0, total: 0 };
  if (
    ['item/started', 'item/updated', 'item/completed'].includes(method) &&
    ['toolCall', 'subagent', 'workflow'].includes(item?.kind) &&
    item.itemId
  ) {
    const tool = item.kind === 'toolCall';
    return {
      ...base,
      activity: tool ? 'tool' : 'delegate',
      cursor: item.itemId,
      revision: item.revision,
      label: tool ? label(item.tool) : item.kind,
      status: item.status,
      duration: item.durationMs,
    };
  }
  if (method === 'turn/completed')
    return { ...base, activity: 'task', cursor: turn, status: p.terminal, duration: p.durationMs };
  if (method === 'approval/resolved')
    return { ...base, activity: 'approval', cursor: p.approvalId, status: p.decision };
  if (method === 'turn/modelRetryScheduled' || method === 'turn/retryScheduled')
    return {
      ...base,
      activity: 'retry',
      cursor: p.viewCursor,
      label: method === 'turn/retryScheduled' ? 'Turn' : 'Model',
    };
}
