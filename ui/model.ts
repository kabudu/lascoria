import type { NotificationListener } from '@muse-code/sdk';
import type { SessionRow, Task, Prefs, Status } from './types';
export function restoring(s: SessionRow) {
  return (
    s.lifecycle === 'starting' ||
    s.lifecycle === 'recovering' ||
    (s.lifecycle === 'interrupted' && s.durability === 'durable' && (s.attempts ?? 0) < 2)
  );
}
export function desktopToolApproval(
  value: Status['sessions'][number]['state']['approvals'][number],
) {
  const name = value.requested.subject?.toolName ?? value.requested.toolName;
  if (name === 'mcp__lascoria_local__observe_shared_window') return 'observe';
  if (name === 'mcp__lascoria_local__press_shared_window_button') return 'press';
}
export function tasks(session: SessionRow, prefs: Pick<Prefs, 'labels'>): Task[] {
  const prompts = new Map<string, NonNullable<typeof session.state.items>[number]>();
  for (const item of session.state.items ?? []) {
    if (item.kind === 'userMessage' && item.turnId != null && !prompts.has(item.turnId))
      prompts.set(item.turnId, item);
  }
  const turns = (session.state.turns ?? []).map((turn) => {
    const prompt = prompts.get(turn.turnId);
    const id = `${session.id}:${turn.turnId}`;
    const browserCheck = session.browserChecks?.find((check) => check.turnId === turn.turnId);
    return {
      id,
      sessionId: session.id,
      turnId: turn.turnId,
      ...(browserCheck
        ? {
            browserCheck,
            parentId: `${session.id}:${browserCheck.sourceTurnId}`,
          }
        : {}),
      label:
        prefs.labels?.[id] ??
        (browserCheck && 'Browser verification') ??
        // displayText is what the user typed when Lascoria added a model-visible note.
        taskTitle(prompt?.displayText ?? prompt?.text) ??
        `Turn ${turn.turnId.slice(-8)}`,
      status: turn.terminal ?? 'running',
      error: turn.error,
      provenance: 'derived' as const,
    };
  });
  const children = (session.state.items ?? [])
    .filter((item) => ['subagent', 'workflow', 'reminderChild'].includes(item.kind))
    .map((item) => {
      const id = `${session.id}:${item.itemId}`;
      return {
        id,
        sessionId: session.id,
        turnId: item.turnId,
        item,
        label:
          prefs.labels?.[id] ??
          item.objective ??
          item.label ??
          item.entryId ??
          nodeKind({ provenance: 'native', item }),
        status: item.status,
        provenance: 'native' as const,
        parentId: item.turnId ? `${session.id}:${item.turnId}` : undefined,
        childSessionId: item.childSessionId,
      };
    });
  const workflowChildren = children.flatMap((parent) =>
    (parent.item?.children ?? []).map((child: any) => ({
      id: `${parent.id}:${child.childId}:${child.attempt}`,
      sessionId: session.id,
      turnId: parent.turnId,
      label:
        prefs.labels?.[`${parent.id}:${child.childId}:${child.attempt}`] ??
        child.label ??
        `Workflow child ${child.childId.slice(-8)}`,
      status: child.failureKind ? 'failed' : (child.terminal ?? child.status),
      provenance: 'native' as const,
      parentId: parent.id,
      item: parent.item,
      nativeChild: child,
    })),
  );
  return [...turns, ...children, ...workflowChildren];
}
export function taskAttentionKey(task: Task) {
  return JSON.stringify([
    task.id,
    task.status,
    task.item?.revision ?? 0,
    task.nativeChild?.attempt ?? 0,
    task.nativeChild?.failureKind ?? task.error?.kind ?? null,
  ]);
}
export function attention(status: Status, prefs: Prefs) {
  return status.sessions.flatMap((session) => {
    const nodes = tasks(session, prefs);
    const unseen = (task: Task) => !prefs.acknowledgedTaskFacts?.includes(taskAttentionKey(task));
    const gracefulStop = (task: Task) =>
      task.status === 'cancelled' &&
      !task.item &&
      [
        session.state.shutdown,
        ...(session.interruptions ?? []).map((entry) => entry.shutdown),
      ].some((stop) => stop?.turnId === task.turnId && stop.cancellation === 'confirmed');
    const target = (turnId?: string) => nodes.find((t) => t.turnId === turnId)?.id ?? nodes[0]?.id;
    return [
      ...(session.interruptions ?? [])
        .filter((i) => {
          if (!i.transportOnly) return true;
          if (!session.state.current || restoring(session)) return false;
          if (
            i.pendingDecision &&
            !session.state.approvals?.length &&
            !session.state.userInputs?.length
          )
            return true;
          if (!i.activeTurnId || session.state.activeTurnId === i.activeTurnId) return false;
          return !session.state.turns?.some(
            (t) => t.turnId === i.activeTurnId && t.terminal === 'completed',
          );
        })
        .filter(
          (i) =>
            !prefs.acknowledgedInterruptions?.includes(
              session.id + ':interrupt:' + i.atMillis + ':' + i.kind,
            ),
        )
        .map((i) => ({
          id: session.id + ':interrupt:' + i.atMillis + ':' + i.kind,
          sessionId: session.id,
          target: target(),
          kind: 'interruption',
          historical: true,
          label: i.transportOnly
            ? 'Review interrupted work'
            : i.kind === 'crash'
              ? 'Session stopped unexpectedly'
              : i.kind === 'supervisorRestart'
                ? 'Work paused during a restart'
                : 'Session interrupted',
        })),
      ...(!restoring(session) && (!session.state.current || session.lifecycle === 'interrupted')
        ? [
            {
              id: `${session.id}:offline`,
              sessionId: session.id,
              target: target(),
              kind: 'interruption',
              label: session.recoveryError ?? 'Execution state unavailable',
            },
          ]
        : []),
      ...(session.state.approvals ?? []).map((a) => ({
        id: a.requested.approvalId,
        sessionId: session.id,
        target: target(a.requested.turnId),
        kind: 'approval',
        label:
          desktopToolApproval(a) ||
          a.requested.cuaCardFacts ||
          a.requested.subject?.kind === 'computerUseTakeover'
            ? 'Computer Use approval required'
            : 'Permission decision required',
      })),
      ...(session.state.userInputs ?? []).map((a) => ({
        id: a.userInputId,
        sessionId: session.id,
        target: target(a.turnId),
        kind: 'question',
        label: 'Answer required',
      })),
      ...nodes
        .filter(
          (t) =>
            unseen(t) &&
            ['failed', 'rejected', 'cancelled'].includes(t.status) &&
            !gracefulStop(t) &&
            (t.item?.kind !== 'reminderChild' ||
              t.status !== 'cancelled' ||
              prefs.showRuntimeReminders),
        )
        .map((t) => ({
          id: t.id,
          sessionId: session.id,
          target: t.id,
          kind: 'failure',
          label: t.label,
          // Muse's own runtime reminders: shown in Attention, but not worth a desktop alert.
          background: t.item?.kind === 'reminderChild',
        })),
      ...nodes
        .filter(
          (t) =>
            unseen(t) &&
            (t.status === 'completed' || gracefulStop(t)) &&
            (t.item?.kind !== 'reminderChild' || prefs.showRuntimeReminders),
        )
        .map((t) => ({
          id: `${t.id}:review`,
          sessionId: session.id,
          target: t.id,
          kind: 'review',
          label: `${gracefulStop(t) ? 'Inspect saved stop' : 'Inspect completion'}: ${t.label}`,
        })),
    ];
  });
}

export function questionAnswers(
  questions: Parameters<NotificationListener<'userInput/requested'>>[0]['questions'],
  data: FormData,
) {
  return questions.map((q) => ({
    questionId: q.id,
    ...(q.options.length
      ? q.selection.mode === 'multiple'
        ? { selectedLabels: data.getAll(q.id).map(String) }
        : { selectedLabel: String(data.get(q.id)) }
      : { freeText: String(data.get(q.id)) }),
  }));
}

// Pack native ownership trees into non-overlapping shelves. Missing parents and
// cycles are retained as visible roots; presentation never invents relationships.
export function constellationLayout(nodes: Task[], width: number, left = 300, right = 460) {
  const columns = Math.max(1, Math.floor((width - left - right) / 260));
  const ids = new Set(nodes.map((node) => node.id));
  const children = new Map<string, Task[]>();
  for (const node of nodes)
    if (node.parentId && ids.has(node.parentId)) {
      const siblings = children.get(node.parentId) ?? [];
      siblings.push(node);
      children.set(node.parentId, siblings);
    }
  const roots = nodes.filter((node) => !node.parentId || !ids.has(node.parentId));
  roots.sort((a, b) => (children.get(b.id)?.length ?? 0) - (children.get(a.id)?.length ?? 0));
  const placed = new Set<string>();
  const result: Record<string, { x: number; y: number }> = {};
  let shelfX = 0,
    shelfY = 180,
    shelfHeight = 0;
  for (const root of [...roots, ...nodes]) {
    if (placed.has(root.id)) continue;
    const levels: Task[][] = [];
    let level = [root];
    while (level.length) {
      const fresh = level.filter((node) => !placed.has(node.id));
      if (!fresh.length) break;
      fresh.forEach((node) => placed.add(node.id));
      levels.push(fresh);
      level = fresh.flatMap((node) => children.get(node.id) ?? []);
    }
    const span = Math.min(columns, Math.max(...levels.map((level) => level.length)));
    if (shelfX + span > columns) {
      shelfX = 0;
      shelfY += shelfHeight + 60;
      shelfHeight = 0;
    }
    let row = 0;
    for (const level of levels) {
      level.forEach((node, index) => {
        const count = Math.min(span, level.length - Math.floor(index / span) * span);
        result[node.id] = {
          x: left + (shelfX + (span - count) / 2 + (index % span)) * 260,
          y: shelfY + (row + Math.floor(index / span)) * 180,
        };
      });
      row += Math.ceil(level.length / span);
    }
    shelfHeight = Math.max(shelfHeight, row * 180);
    shelfX += span;
  }
  return result;
}

export interface CanvasFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}
export function freeCanvasFrame(
  width: number,
  height: number,
  obstacles: CanvasFrame[],
): CanvasFrame {
  const xs = [0, width],
    ys = [0, height];
  for (const box of obstacles) {
    xs.push(Math.max(0, Math.min(width, box.x)), Math.max(0, Math.min(width, box.x + box.width)));
    ys.push(
      Math.max(0, Math.min(height, box.y)),
      Math.max(0, Math.min(height, box.y + box.height)),
    );
  }
  const xEdges = [...new Set(xs)].sort((a, b) => a - b),
    yEdges = [...new Set(ys)].sort((a, b) => a - b);
  let best: CanvasFrame = { x: 0, y: 0, width: 0, height: 0 };
  for (let a = 0; a < xEdges.length; a++)
    for (let b = a + 1; b < xEdges.length; b++)
      for (let c = 0; c < yEdges.length; c++)
        for (let d = c + 1; d < yEdges.length; d++) {
          const candidate = {
            x: xEdges[a],
            y: yEdges[c],
            width: xEdges[b] - xEdges[a],
            height: yEdges[d] - yEdges[c],
          };
          if (
            candidate.width * candidate.height <= best.width * best.height ||
            candidate.width < 100 ||
            candidate.height < 100
          )
            continue;
          if (
            obstacles.some(
              (box) =>
                candidate.x < box.x + box.width &&
                candidate.x + candidate.width > box.x &&
                candidate.y < box.y + box.height &&
                candidate.y + candidate.height > box.y,
            )
          )
            continue;
          best = candidate;
        }
  return best;
}
export function fitConstellation(
  points: { x: number; y: number }[],
  width: number,
  height: number,
  frame: CanvasFrame = { x: 0, y: 166, width, height: height - 166 },
) {
  if (!points.length) return { zoom: 1, offset: { x: 0, y: 0 } };
  const minX = Math.min(...points.map((p) => p.x)),
    minY = Math.min(...points.map((p) => p.y));
  const maxX = Math.max(...points.map((p) => p.x + 220)),
    maxY = Math.max(...points.map((p) => p.y + 140));
  const zoom = Math.max(
    0.02,
    Math.min(2, (frame.width - 48) / (maxX - minX), (frame.height - 48) / (maxY - minY)),
  );
  return {
    zoom,
    offset: {
      x: frame.x + (frame.width - (maxX - minX) * zoom) / 2 - minX * zoom,
      y: frame.y + (frame.height - (maxY - minY) * zoom) / 2 - minY * zoom,
    },
  };
}

export interface CanvasCamera {
  zoom: number;
  offset: { x: number; y: number };
}
export function zoomAtPoint(
  camera: CanvasCamera,
  requested: number,
  anchor: { x: number; y: number },
): CanvasCamera {
  const zoom = Math.max(0.02, Math.min(2, requested));
  const ratio = zoom / camera.zoom;
  return {
    zoom,
    offset: {
      x: anchor.x - (anchor.x - camera.offset.x) * ratio,
      y: anchor.y - (anchor.y - camera.offset.y) * ratio,
    },
  };
}
export function normalizedWheel(x: number, y: number, mode: number, height: number) {
  const factor = mode === 1 ? 16 : mode === 2 ? height : 1;
  return { x: x * factor, y: y * factor };
}

/** Activity is an observation, never a percentage or an inferred model thought. */
export function nodeActivity(task: Task, session: SessionRow, connected = true) {
  const active = ['running', 'inProgress', 'pending', 'queued'].includes(task.status);
  if (!active) return { label: task.status, kind: task.status, busy: false };
  if (!connected || !session.state.current || session.lifecycle !== 'connected')
    return { label: 'Reconnecting', kind: 'unavailable', busy: false };
  if (task.item?.kind === 'subagent' && task.item.controlStatus === 'resultReady')
    return { label: 'Result ready', kind: 'completed', busy: false };
  if (!task.item) {
    if ((session.state.userInputs ?? []).some((input) => input.turnId === task.turnId))
      return { label: 'Answer needed', kind: 'waiting', busy: false };
    if (
      (session.state.approvals ?? []).some((approval) => approval.requested.turnId === task.turnId)
    )
      return { label: 'Permission needed', kind: 'waiting', busy: false };
  }
  if (['pending', 'queued'].includes(task.status))
    return { label: 'Queued', kind: 'waiting', busy: false };
  const tool =
    !task.item &&
    (session.state.items ?? []).findLast(
      (item) =>
        item.turnId === task.turnId && item.kind === 'toolCall' && item.status === 'inProgress',
    );
  const detail =
    tool && (typeof tool.displayLabel === 'object' ? tool.displayLabel?.active : tool.displayLabel);
  return {
    label: typeof detail === 'string' && detail.trim() ? detail.slice(0, 96) : 'Working',
    kind: 'working',
    busy: true,
  };
}

export type AttentionItem = ReturnType<typeof attention>[number];
export type NotificationGroup = 'needsInput' | 'problems' | 'finished';
export type Notice = { keys: string[]; title: string; body: string };

// Recorded runtime interruptions notify; a session that is merely reconnecting does not,
// because supervisor restarts and recovery make that state briefly true for every session.
// Failed Muse runtime reminders stay in Attention but do not raise a desktop alert.
export function notificationGroup(item: AttentionItem): NotificationGroup | null {
  if (item.kind === 'approval' || item.kind === 'question') return 'needsInput';
  if (item.kind === 'failure') return 'background' in item && item.background ? null : 'problems';
  if (item.kind === 'interruption' && 'historical' in item && item.historical) return 'problems';
  if (item.kind === 'review') return 'finished';
  return null;
}
export const noticeKey = (item: AttentionItem) => `${item.kind}:${item.id}`;
function noticeTitle(item: AttentionItem) {
  if (item.kind === 'question') return 'Muse has a question';
  if (item.kind === 'approval') return 'Muse needs your permission';
  if (item.kind === 'failure') return 'A task did not finish';
  if (item.kind === 'interruption') return 'A session stopped unexpectedly';
  return item.label.startsWith('Inspect saved stop') ? 'A task stopped' : 'A task finished';
}
/**
 * One desktop notification for attention items that appeared since the last status, or
 * null. Text names the kind of update and the session, never task or prompt text, because
 * notifications can appear on a lock screen or in shared screen recordings.
 */
export function composeNotice(
  fresh: AttentionItem[],
  prefs: Prefs,
  name: (sessionId: string) => string,
): Notice | null {
  const settings = prefs.notifications;
  if (!settings?.enabled) return null;
  const wanted = fresh.filter((item) => {
    const group = notificationGroup(item);
    return (
      group !== null &&
      settings[group] !== false &&
      !settings.mutedSessions?.includes(item.sessionId)
    );
  });
  if (!wanted.length) return null;
  const keys = wanted.slice(0, 20).map(noticeKey);
  if (wanted.length === 1) {
    const [item] = wanted;
    return { keys, title: noticeTitle(item), body: `Session: ${name(item.sessionId)}` };
  }
  const urgent = wanted.filter((item) => notificationGroup(item) === 'needsInput').length;
  const lines = wanted.slice(0, 3).map((item) => `${noticeTitle(item)} (${name(item.sessionId)})`);
  if (wanted.length > 3) lines.push(`and ${wanted.length - 3} more`);
  return {
    keys,
    title: urgent ? `${wanted.length} updates, ${urgent} need you` : `${wanted.length} updates`,
    body: lines.join('; '),
  };
}

/** One subscription allowance as Muse reported it (R8). Percentages are verbatim. */
export interface AllowanceReading {
  usedPercent: number;
  resetsAtMs: number;
  windowDurationMins?: number;
}
/** Muse's reading is older than this: say so rather than presenting it as current. */
export const USAGE_STALE_MS = 30 * 60_000;

/** "2 days 3 hours", "4 hours 5 minutes", "under a minute": coarse and readable. */
export function readableDuration(ms: number, round: 'down' | 'up' = 'down'): string {
  // Ages round down ("2 minutes ago"); countdowns round up, so a reset is never early.
  const minutes = (round === 'up' ? Math.ceil : Math.floor)(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const rest = minutes % 60;
  const part = (n: number, unit: string) => (n ? `${n} ${unit}${n === 1 ? '' : 's'}` : '');
  const parts = days
    ? [part(days, 'day'), part(hours, 'hour')]
    : [part(hours, 'hour'), part(rest, 'minute')];
  return parts.filter(Boolean).join(' ');
}

/** "5-hour window", "1-hour 30-minute window". */
export function usageWindow(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return (
    [hours ? `${hours}-hour` : '', remainder ? `${remainder}-minute` : '']
      .filter(Boolean)
      .join(' ') + ' window'
  );
}

/**
 * What can honestly be said about one allowance at `now`. Unknown is never 0% used: once the
 * reported reset time has passed, the old figure no longer describes the current window.
 */
export function allowanceFacts(reading: AllowanceReading, observedAtMs: number, now: number) {
  const reset = reading.resetsAtMs <= now;
  const used = reading.usedPercent;
  return {
    reset,
    used,
    remaining: Math.max(0, 100 - used),
    overLimit: used > 100,
    resetsIn: reset ? null : readableDuration(reading.resetsAtMs - now, 'up'),
    stale: now - observedAtMs > USAGE_STALE_MS,
  };
}

export interface TokenTotals {
  calls: number;
  promptTokens: number;
  outputTokens: number;
  totalTokens: number;
  reasoningTokens: number;
  cacheReadTokens: number;
}
/**
 * T1: what Muse reported about token use for a session and, optionally, one task. Session
 * totals come from Muse's cumulative counter; per-task and per-model figures come from the
 * completions this host saw. Subagent usage is reported on subagent items and never folded into
 * the session total, so it is shown separately. Missing data stays `null`, never 0.
 */
export function tokenFacts(state: Record<string, any> | undefined, turnId?: string) {
  const usage = state?.sessionState?.['session/tokenUsage'];
  const context = state?.sessionState?.['session/contextUsage'];
  const cumulative = usage?.cumulative;
  const subagents = (state?.items ?? []).filter(
    (item: any) => item.kind === 'subagent' && item.usage && (!turnId || item.turnId === turnId),
  );
  const subagentTokens = subagents.reduce(
    (sum: number, item: any) =>
      sum + (item.usage.inputTokens ?? 0) + (item.usage.outputTokens ?? 0),
    0,
  );
  return {
    session: cumulative
      ? {
          totalTokens: cumulative.totalTokens as number,
          promptTokens: cumulative.promptTokens as number,
          outputTokens: cumulative.outputTokens as number,
          cacheReadTokens: (cumulative.cacheReadTokens ?? null) as number | null,
          costUsd: (cumulative.cost?.usd ?? null) as number | null,
          costPartial: Boolean(cumulative.cost?.partial),
        }
      : null,
    task: turnId ? ((state?.tokens?.byTurn?.[turnId] ?? null) as TokenTotals | null) : null,
    byModel: (state?.tokens?.byModel ?? {}) as Record<string, TokenTotals>,
    subagents: subagents.length ? { count: subagents.length, tokens: subagentTokens } : null,
    context: context
      ? {
          usedTokens: context.usedTokens as number,
          windowTokens: (context.windowTokens ?? null) as number | null,
          percent: context.windowTokens
            ? Math.min(100, Math.round((context.usedTokens / context.windowTokens) * 100))
            : null,
          pressure: String(context.pressure),
        }
      : null,
  };
}

/** T3/T4 preferences. Every behaviour change is opt-in; warnings are on by default. */
export interface EfficiencyPrefs {
  /** Warn when one task uses more tokens than this; 0 or absent turns the warning off. */
  taskBudget?: number;
  /** Cancel a task that goes over its budget (a soft limit: usage arrives after each call). */
  stopOverBudget?: boolean;
  /** Ask before starting a task when this many are already running; 0 or absent is off. */
  concurrentTasks?: number;
  /** Warn when the same tool call repeats this many times in one task (default 3; 0 off). */
  repeatThreshold?: number;
  /** Suggest compaction when Muse reports context pressure (default on). */
  suggestCompaction?: boolean;
  /** Reasoning effort for new sessions: Muse's default, or the lowest the model offers. */
  preset?: 'balanced' | 'economical';
}

export interface EfficiencyAlert {
  kind: 'budget' | 'repeat' | 'context';
  turnId?: string;
  message: string;
}

/** The task Muse is running, or the most recent one. */
function currentTurn(state: Record<string, any> | undefined): string | undefined {
  return state?.activeTurnId ?? state?.turns?.at?.(-1)?.turnId;
}

/**
 * T3/T4 warnings for one session, from facts Muse reported: per-task tokens against the budget,
 * the same tool call (tool and verbatim arguments) repeating within a task, and context pressure.
 * They describe; acting on them is the user's choice (or the explicit stop-over-budget option).
 */
export function efficiencyAlerts(
  state: Record<string, any> | undefined,
  prefs: EfficiencyPrefs | undefined,
): EfficiencyAlert[] {
  const alerts: EfficiencyAlert[] = [];
  const turnId = currentTurn(state);
  const budget = prefs?.taskBudget ?? 0;
  const used = turnId ? state?.tokens?.byTurn?.[turnId]?.totalTokens : undefined;
  if (budget > 0 && turnId && typeof used === 'number' && used > budget)
    alerts.push({
      kind: 'budget',
      turnId,
      message: `This task has used ${used.toLocaleString()} tokens, over your ${budget.toLocaleString()}-token budget.`,
    });
  const threshold = prefs?.repeatThreshold ?? 3;
  if (threshold > 0 && turnId) {
    const counts = new Map<string, { tool: string; count: number }>();
    for (const item of state?.items ?? []) {
      if (item.kind !== 'toolCall' || item.turnId !== turnId || !item.tool) continue;
      const key = `${item.tool}\u0000${item.args ?? ''}`;
      const entry = counts.get(key) ?? { tool: item.tool, count: 0 };
      entry.count++;
      counts.set(key, entry);
    }
    const repeated = [...counts.values()].sort((a, b) => b.count - a.count)[0];
    if (repeated && repeated.count >= threshold)
      alerts.push({
        kind: 'repeat',
        turnId,
        message: `Muse has made the same ${repeated.tool} call ${repeated.count} times in this task. It may be stuck; consider steering or stopping it.`,
      });
  }
  const pressure = state?.sessionState?.['session/contextUsage']?.pressure;
  if (prefs?.suggestCompaction !== false && (pressure === 'warning' || pressure === 'blocked'))
    alerts.push({
      kind: 'context',
      message:
        pressure === 'blocked'
          ? 'The conversation has filled the model’s context. Compact it, or continue in a new session.'
          : 'The conversation is getting close to the model’s context limit. Compacting summarises older messages to make room.',
    });
  return alerts;
}

/** Tasks running across sessions other than `except`, for the concurrency check. */
export function runningTasks(
  sessions: { id: string; state: Record<string, any> }[],
  except?: string,
) {
  return sessions.filter((s) => s.id !== except && s.state?.activeTurnId).length;
}

/**
 * R13: a plain sentence for what just happened, instead of an operation name and an internal
 * status word. An unknown outcome always says to check before repeating.
 */
export function outcomeNotice(operation: string, status?: string) {
  const names: Record<string, string> = {
    start: 'Session',
    turn: 'Task',
    steer: 'Steering',
    cancel: 'Stop request',
    decide: 'Permission decision',
    answer: 'Answer',
    resume: 'Recovery',
    setModel: 'Model change',
    setEffort: 'Effort change',
    setPermissionProfile: 'Permission profile change',
    setApprovalMode: 'Approval policy change',
    permissionPreflight: 'Sandbox capability check',
    'artifact/capture': 'Snapshot',
    'evidence/record': 'Evidence',
    'workspace/run': 'Test command',
    'workspace/stage': 'Staging change',
    'workspace/commit': 'Commit',
    'workspace/push': 'Push',
    'workspace/pullRequest': 'Pull request',
    'workspace/discard': 'Worktree discard',
    'session/archive': 'Archive',
  };
  const what = names[operation] ?? 'Request';
  switch (status) {
    case 'applied':
      return `${what} done.`;
    case 'accepted':
      return `${what} sent to Muse.`;
    case 'running':
      return `${what} started.`;
    case 'rejected':
      return `${what} refused; nothing changed.`;
    case 'outcomeUnknown':
      return `${what}: the outcome is unknown. Check before repeating it.`;
    default:
      return `${what} saved.`;
  }
}

/**
 * R9: the skill a task asked for, kept apart from what Muse reported about loading it. Muse
 * reports a load only as a `skillRead` item (hosts that opted into its experimental API);
 * anything else stays unknown, never "skipped".
 */
export function skillRequest(
  item: { kind?: string; text?: unknown; turnId?: unknown },
  items: {
    kind?: string;
    turnId?: unknown;
    selector?: unknown;
    source?: unknown;
    status?: unknown;
  }[],
  context: { reported: boolean; settled: boolean },
) {
  if (item.kind !== 'userMessage' || typeof item.text !== 'string') return null;
  const selector = /^\/(\S+)/.exec(item.text)?.[1];
  if (!selector || selector === 'usage') return null;
  const read = items.find(
    (i) =>
      typeof item.turnId === 'string' &&
      item.turnId.length > 0 &&
      i.kind === 'skillRead' &&
      i.turnId === item.turnId &&
      i.selector === selector,
  );
  const from = typeof read?.source === 'string' && read.source ? ` from ${read.source}` : '';
  const observed = read
    ? read.status === 'completed'
      ? `Muse reported loading it${from}`
      : read.status === 'inProgress'
        ? `Muse is loading it${from}`
        : `Muse reported that loading it ended as ${String(read.status)}`
    : !context.reported
      ? 'Muse hasn’t reported which skills were used'
      : !context.settled
        ? 'Not reported as loaded yet'
        : 'Muse did not report loading it; that does not show whether it ran';
  return { selector, observed, reported: Boolean(read) };
}

/**
 * R7/R13: what a failed task means and what to do next, in plain words. Muse's own message
 * stays available as detail; the kind name is never the headline.
 */
export function taskFailure(
  error: { kind?: string; message?: string; retryable?: boolean; quota?: { resetsAtMs?: number } },
  now = Date.now(),
) {
  if (
    /operation not permitted|permission denied|read.only file system|sandbox (blocked|denied|unavailable)/i.test(
      error.message ?? '',
    )
  )
    return {
      title: 'Command access was denied',
      action:
        'Review the permission error and check which folders or tools this task needs. Approving a command cannot override sandbox restrictions.',
    };
  const transport =
    /transport error|error sending request|connection (refused|reset)|timed out|dns/i.test(
      error.message ?? '',
    );
  if (error.quota?.resetsAtMs)
    return {
      title: 'Your Muse allowance is used up',
      action: `It resets ${error.quota.resetsAtMs > now ? new Date(error.quota.resetsAtMs).toLocaleString() : 'soon'}. Send the task again after that, or check Account & usage.`,
    };
  switch (error.kind) {
    case 'authRequired':
      return {
        title: 'Muse needs you to sign in again',
        action: 'Open Muse account and sign in, then send the task again.',
      };
    case 'modelError':
      return transport
        ? {
            title: 'Muse could not reach the model',
            action: 'Check your internet connection, then send the task again.',
          }
        : {
            title: 'The model returned an error',
            action: error.retryable
              ? 'Sending the task again may work.'
              : 'Try a different model or effort in Session model & effort, or rephrase the task.',
          };
    case 'stepLimit':
      return {
        title: 'The task stopped at its step limit',
        action: 'Review what was done, then send a follow-up task to continue.',
      };
    case 'mcpLinkError':
      return {
        title: 'A tool connection failed',
        action: 'Send the task again; if it keeps failing, start a new session.',
      };
    case 'configError':
    case 'environmentError':
    case 'launchError':
    case 'workflowLaunchError':
      return {
        title: 'Muse could not set up this task',
        action:
          'Check the session folder still exists and is accessible, then send the task again.',
      };
    default:
      return {
        title: 'Muse stopped this task with an error',
        action: error.retryable ? 'Sending the task again may work.' : 'See the details below.',
      };
  }
}

/** R13: what a canvas node is, in the words a user would use (not Muse's item kinds). */
export function nodeKind(node: {
  provenance?: string;
  nativeChild?: unknown;
  item?: { kind?: string } | null;
}) {
  if (node.nativeChild) return 'Workflow step';
  if (node.provenance !== 'native') return 'Task';
  const kinds: Record<string, string> = {
    subagent: 'Helper agent',
    workflow: 'Workflow',
    reminderChild: 'Background check',
  };
  return kinds[node.item?.kind ?? ''] ?? 'Muse activity';
}

/**
 * A readable task name from what the user typed: the first line with words, without Markdown
 * markers, cut at a word boundary. Explicit names and native objectives take precedence.
 */
export function taskTitle(text?: string, limit = 80): string | undefined {
  const line = text
    ?.split('\n')
    .map((l) =>
      l
        .replace(/^\s*(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/, '')
        .replace(/^\[[ xX]\]\s*/, '')
        // Emphasis and code markers only; underscores inside names such as snake_case stay.
        .replace(/[`*]{1,3}/g, '')
        .replace(/(^|\s)_{1,3}(?=\S)|(?<=\S)_{1,3}(?=\s|$)/g, '$1')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .find((l) => /[\p{L}\p{N}]/u.test(l));
  if (!line) return undefined;
  if (line.length <= limit) return line;
  const cut = line.slice(0, limit);
  const space = cut.lastIndexOf(' ');
  return `${(space > limit / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

/** Who a task belongs to, from native provenance only. */
export function taskOwner(task: Task, nodes: Task[]) {
  if (task.provenance === 'derived') return 'Your task';
  const parent = nodes.find((n) => n.id === task.parentId);
  const kind = task.nativeChild
    ? 'Workflow step'
    : task.item?.kind === 'subagent'
      ? 'Subagent'
      : task.item?.kind === 'workflow'
        ? 'Workflow'
        : 'Started by Muse';
  if (!parent) return kind;
  return kind === 'Started by Muse'
    ? `Started by Muse during ${parent.label}`
    : `${kind} of ${parent.label}`;
}

function indexChildren(nodes: Task[]) {
  const children = new Map<string, Task[]>();
  for (const n of nodes) {
    if (!n.parentId) continue;
    const group = children.get(n.parentId);
    if (group) group.push(n);
    else children.set(n.parentId, [n]);
  }
  return children;
}

function walkDescendants(children: Map<string, Task[]>, id: string, seen: Set<string>) {
  const out: Task[] = [];
  const stack = [...(children.get(id) ?? [])];
  while (stack.length) {
    const n = stack.pop()!;
    if (seen.has(n.id)) continue;
    seen.add(n.id);
    out.push(n);
    for (const child of children.get(n.id) ?? []) stack.push(child);
  }
  return out;
}

/** Every native descendant of a task (subagents, workflows and their steps). */
export function descendants(nodes: Task[], id: string): Task[] {
  return walkDescendants(indexChildren(nodes), id, new Set([id]));
}

/**
 * Tasks hidden because their group is collapsed. A task that needs attention, and the chain
 * of tasks above it, is never hidden by a collapsed group.
 */
export function groupHidden(nodes: Task[], collapsed: string[] = [], keep: Set<string>) {
  const hidden = new Set<string>();
  if (!collapsed.length) return hidden;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const kept = new Set<string>();
  for (const id of keep) {
    let n = byId.get(id);
    const seen = new Set<string>();
    while (n && !seen.has(n.id)) {
      seen.add(n.id);
      kept.add(n.id);
      n = n.parentId ? byId.get(n.parentId) : undefined;
    }
  }
  const children = indexChildren(nodes);
  for (const root of collapsed) {
    if (!byId.has(root)) continue;
    for (const n of walkDescendants(children, root, new Set([root])))
      if (!kept.has(n.id)) hidden.add(n.id);
  }
  return hidden;
}

const attentionRank: Record<string, number> = {
  approval: 0,
  question: 1,
  failure: 2,
  interruption: 3,
  review: 4,
};

/**
 * Attention in the order to handle it: decisions and questions that block Muse first, then
 * failures, interruptions and completed work to inspect. Past interruptions is not included.
 */
export function attentionOrder<T extends AttentionItem>(queue: T[]) {
  return (
    queue
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !('historical' in item && item.historical))
      // Muse's own runtime reminders come after everything that is the user's work.
      .sort(
        (a, b) =>
          Number('background' in a.item && !!a.item.background) -
            Number('background' in b.item && !!b.item.background) ||
          (attentionRank[a.item.kind] ?? 9) - (attentionRank[b.item.kind] ?? 9) ||
          a.index - b.index,
      )
      .map(({ item }) => item)
  );
}

/** The attention item after the one the user is on, wrapping around; first when on none. */
export function nextAttention<T extends AttentionItem>(queue: T[], currentId?: string) {
  const ordered = attentionOrder(queue);
  if (!ordered.length) return undefined;
  const at = ordered.findIndex((item) => item.id === currentId);
  return ordered[(at + 1) % ordered.length];
}
