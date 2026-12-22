// This is not an MSP tunnel. Every argument is rebuilt from the current session
// and the observed target. Never forward user-supplied objects to the host.
import { createUuidV7Mint } from '@muse-code/sdk';
const mint = createUuidV7Mint();
export class AgentError extends Error {}
export class HandoffError extends Error {
  constructor(branchId) {
    super('Could not confirm the handoff. Check Muse before creating another branch.');
    this.branchId = branchId;
  }
}
function check(condition, message = 'This target changed. Refresh and try again.') {
  if (!condition) throw new AgentError(message);
}
function text(value, max = 4000) {
  check(
    typeof value === 'string' && value.trim() && value.length <= max && !value.includes('\0'),
    'Check the length and content of your message.',
  );
  return value.trim();
}
const childMethods = new Set([
  'subagent/sendMessage',
  'subagent/followupTask',
  'subagent/stop',
  'subagent/interrupt',
  'subagent/resume',
  'subagent/reopen',
  'subagent/close',
  'subagent/readResult',
]);
const workflowMethods = new Set([
  'workflow/cancel',
  'workflow/pause',
  'workflow/resume',
  'workflow/childControl',
]);
const goals = new Set(['goal/set', 'goal/edit', 'goal/pause', 'goal/resume', 'goal/clear']);
export function livingAgents(publish, visibleItems = () => [], recapTimeout = 120000) {
  let releasing, recap, wait, recapTimer, submitting;
  const queue = new Map();
  function observe({ method, params: p }) {
    if (!p) return;
    if (
      method === 'session/leaveCompleted' &&
      releasing &&
      p.commandId === releasing.commandId &&
      p.sessionId === releasing.id
    )
      releasing.finish(p.outcome);
    if (method === 'recap/completed' && p.commandId === recap?.id && recap) {
      clearTimeout(recapTimer);
      recap = {
        id: p.commandId,
        status: p.outcome,
        title: p.title?.slice(0, 180),
        text: p.text?.slice(0, 4000),
      };
      publish();
    }
    if (['turn/started', 'turn/unqueued', 'turn/completed'].includes(method) && p.turnId) {
      // A terminal event can arrive before turn/start returns its receipt.
      if (submitting && submitting.size < 32) submitting.add(p.turnId);
      if (queue.delete(p.turnId)) publish();
    }
  }
  async function branch(runtime, method, wire, id) {
    check(runtime.profile.kind === 'durable', 'Branching requires a durable session.');
    // A new conversation can require cold host startup, especially on Windows.
    // Leave headroom for release inside the broker deadline. Never retry a fork.
    const { session } = await runtime.command(method, wire, id, 32000);
    const child = session?.sessionId;
    const source = method === 'session/fork' ? session?.forkedFrom : session?.sideFrom;
    if (
      !child ||
      child === wire.sessionId ||
      session.activeTurnId ||
      source?.sessionId !== wire.sessionId ||
      source.commandId !== id
    )
      throw Error('Muse did not confirm a new idle conversation.');
    // These fresh, empty runtimes refuse a plain leave as busy. Only release
    // the newly minted child, never an active turn or the original session.
    const leave = mint();
    let timer;
    const released = new Promise((resolve) => {
      releasing = { id: child, commandId: leave, finish: resolve };
    });
    try {
      const handoff = Promise.all([
        released,
        runtime.command('session/leave', { sessionId: child, stop: true }, leave, 10000),
      ]);
      const [outcome] = await Promise.race([
        handoff,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve(['unknown']), 10000);
        }),
      ]);
      if (outcome !== 'released') throw Error('Muse did not release the new conversation.');
    } catch {
      throw new HandoffError(child);
    } finally {
      clearTimeout(timer);
      releasing = undefined;
    }
    return { branchId: child, workspace: session.workspaceRoot };
  }
  // The registry can omit a live foreground call. Only use an explicit
  // release target from the bounded projection, never command text or a PID.
  function tools(rows) {
    const merged = new Map(rows.slice(0, 101).map((t) => [t.taskId, t]));
    for (const item of visibleItems()) {
      if (item.kind !== 'toolCall' || item.status !== 'inProgress') continue;
      const target = item.backgroundTarget;
      if (
        !item.background &&
        !(
          target?.manualReleaseAdmissible &&
          target.foregroundWaitActive &&
          !target.backgroundRequested
        )
      )
        continue;
      if (!merged.has(item.itemId))
        merged.set(item.itemId, {
          taskId: item.itemId,
          tool: item.tool,
          kind: 'tool',
          executionMode: item.background ? 'background' : 'foreground',
        });
    }
    return [...merged.values()];
  }
  async function inventory(runtime, sessionId) {
    const [agents, tasks] = await Promise.allSettled(
      ['subagent/list', 'task/list'].map((m) => runtime.request(m, { sessionId })),
    );
    const available =
      tasks.status === 'fulfilled' && Array.isArray(tasks.value?.tasks)
        ? tools(tasks.value.tasks)
        : null;
    const roster =
      agents.status === 'fulfilled' && Array.isArray(agents.value?.subagents)
        ? agents.value.subagents
        : null;
    return {
      ...(roster && roster.length > 100 ? { moreAgents: true } : {}),
      ...(available && available.length > 100 ? { moreTasks: true } : {}),
      agents: roster
        ? roster.slice(0, 100).map((a) => ({
            id: a.subagentId,
            name: (a.name || a.objective || a.agentPath || 'Helper').slice(0, 120),
            status: a.controlStatus,
            resultReady: a.resultReady,
          }))
        : null,
      tasks: available
        ? available.slice(0, 100).map((t) => ({
            id: t.taskId,
            name: (t.tool || t.kind || 'Tool').slice(0, 100),
            mode: t.executionMode ?? 'background',
            started: t.startedAt,
          }))
        : null,
    };
  }
  async function run(runtime, sessionId, p, id) {
    const fold = runtime.session.fold;
    check(fold.current);
    const method = p.action;
    const wire = { sessionId };
    if (childMethods.has(method)) {
      const roster = await runtime.request('subagent/list', wire);
      const target = roster?.subagents?.find((a) => a.subagentId === p.target);
      check(target && target.controlStatus === p.expected);
      if (method === 'subagent/readResult') check(target.resultReady);
      if (method === 'subagent/reopen') check(target.controlStatus === 'closed');
      if (method === 'subagent/resume') check(target.controlStatus === 'recoveryPending');
      if (['subagent/sendMessage', 'subagent/interrupt', 'subagent/stop'].includes(method))
        check(['accepted', 'starting', 'running'].includes(target.controlStatus));
      wire.subagentId = target.subagentId;
      if (method === 'subagent/sendMessage' || method === 'subagent/followupTask')
        wire.body = text(p.text);
    } else if (workflowMethods.has(method)) {
      const item = fold.items.get(p.target);
      check(item?.kind === 'workflow' && item.workflowRunId && item.revision === p.expected);
      if (method === 'workflow/resume') check(item.paused);
      if (method === 'workflow/pause') check(!item.paused && item.status === 'inProgress');
      wire.workflowRunId = item.workflowRunId;
      if (method === 'workflow/childControl') {
        check(
          ['skip', 'retry'].includes(p.choice) &&
            item.children?.some((c) => c.childId === p.childId && c.attempt === p.attempt) &&
            !item.children.some((c) => c.childId === p.childId && c.attempt > p.attempt),
        );
        Object.assign(wire, { action: p.choice, childId: p.childId, attempt: p.attempt });
      }
    } else if (method === 'session/sideChat' || method === 'session/fork') {
      if (method === 'session/fork') {
        check(
          fold.turns().some((t) => t.turnId === p.target && t.terminal === 'completed'),
          'Choose a successfully completed turn.',
        );
        wire.cutPoint = { lastTurnId: p.target };
        wire.excludeItems = true;
      }
      return branch(runtime, method, wire, id);
    } else if (goals.has(method)) {
      const goal = fold.sessionState.get('session/goalChanged')?.goal;
      check((goal?.updatedAtMs ?? null) === p.expected && (method === 'goal/set' ? !goal : !!goal));
      if (['goal/set', 'goal/edit'].includes(method)) wire.objective = text(p.text, 2000);
    } else if (method === 'task/stop' || method === 'task/background') {
      const current = await runtime.request('task/list', wire);
      check(Array.isArray(current?.tasks));
      const task = tools(current.tasks).find((t) => t.taskId === p.target);
      check(
        task &&
          (task.executionMode ?? 'background') === p.expected &&
          p.expected === (method === 'task/stop' ? 'background' : 'foreground'),
      );
      wire.taskId = task.taskId;
    } else if (method === 'session/declareExternalWait' || method === 'session/clearExternalWait') {
      if (method === 'session/declareExternalWait') wire.reason = text(p.text, 300);
      const result = await runtime.request(method, wire);
      wait = result.declared ? { reason: wire.reason } : null;
      return { declared: result.declared };
    } else if (method === 'recap/request') {
      check(recap?.status !== 'pending', 'A recap is already being prepared.');
      recap = { id, status: 'pending' };
      clearTimeout(recapTimer);
      recapTimer = setTimeout(() => {
        if (recap?.id === id && recap.status === 'pending') {
          recap = { id, status: 'unconfirmed' };
          publish();
        }
      }, recapTimeout);
      recapTimer.unref();
      try {
        return await runtime.command(method, wire, id);
      } catch (error) {
        if (recap?.id === id && recap.status === 'pending') {
          clearTimeout(recapTimer);
          recap = undefined;
        }
        throw error;
      }
    } else if (method === 'recap/cancel') {
      check(recap?.status === 'pending' && recap.id === p.target);
    } else if (method === 'turn/start') {
      check(
        p.target && fold.activeTurnId === p.target && queue.size < 16,
        'The running task changed or its queue is full.',
      );
      const message = text(p.text);
      submitting = new Set();
      try {
        const result = await runtime.command(
          method,
          { sessionId, ifBusy: 'queue', input: [{ type: 'text', text: message }] },
          id,
        );
        if (
          result.disposition === 'queued' &&
          result.turnId &&
          !submitting.has(result.turnId) &&
          !fold.turns().some((t) => t.turnId === result.turnId)
        )
          queue.set(result.turnId, message.slice(0, 180));
        return result;
      } finally {
        submitting = undefined;
      }
    } else if (method === 'turn/unqueue') {
      check(queue.has(p.target));
      wire.turnId = p.target;
    } else if (method === 'userInput/clarify') {
      const pending = await runtime.request('approval/listPending', wire);
      check(pending?.userInputs?.some((q) => q.userInputId === p.target));
      wire.userInputId = p.target;
      wire.clarification = { format: 'text', content: text(p.text, 500) };
    } else throw new AgentError('Unsupported agent action');
    check(fold.current);
    return runtime.command(method, wire, id);
  }
  return {
    run,
    inventory,
    observe,
    dispose: () => clearTimeout(recapTimer),
    state: () => ({
      recap,
      wait,
      queue: Array.from(queue, ([turnId, text]) => ({ turnId, text })),
    }),
  };
}
