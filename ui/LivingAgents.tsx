import { useEffect, useMemo, useRef, useState } from 'react';
import { request } from './api';
import type { SessionRow, Task, Json } from './types';
import './livingAgents.css';

interface Helper {
  id: string;
  name: string;
  status: string;
  resultReady: boolean;
}
interface Tool {
  id: string;
  name: string;
  mode: string;
  started?: string;
}
interface Inventory {
  moreAgents?: boolean;
  moreTasks?: boolean;
  agents: Helper[] | null;
  tasks: Tool[] | null;
}
interface Choice {
  action: string;
  label: string;
  target?: string;
  expected?: string | number | null;
  childId?: string;
  attempt?: number;
  choice?: string;
  field?: string;
  hint?: string;
  initial?: string;
}
const destructive = new Set([
  'task/stop',
  'subagent/stop',
  'subagent/close',
  'goal/clear',
  'workflow/cancel',
  'turn/unqueue',
]);
function reviewLabel(choice: Choice) {
  switch (choice.action) {
    case 'session/fork':
      return 'Create fork';
    case 'session/sideChat':
      return 'Start side chat';
    case 'subagent/sendMessage':
      return 'Send message';
    case 'subagent/followupTask':
      return 'Send follow-up';
    case 'turn/start':
      return 'Queue instruction';
    case 'recap/request':
      return 'Request recap';
    default:
      return choice.label;
  }
}
type Send = (operation: string, params: Json) => Promise<Json>;

export function Clarification({
  session,
  id,
  mutate,
  disabled,
}: {
  session: SessionRow;
  id: string;
  mutate: Send;
  disabled: boolean;
}) {
  const [value, set] = useState('');
  const [feedback, show] = useState('');
  const [locked, lock] = useState(false);
  const [uncertain, confirm] = useState(false);
  async function clarify() {
    if (disabled || locked || !value.trim()) return;
    lock(true);
    show('Sending clarification…');
    const receipt = await mutate('agentControl', {
      sessionId: session.id,
      generation: session.generation,
      action: 'userInput/clarify',
      target: id,
      text: value.trim(),
    }).catch(() => undefined);
    if (receipt?.status === 'rejected') {
      lock(false);
      show(receipt.error?.message || 'Muse declined the clarification. Review your answer.');
    } else if (receipt && ['accepted', 'applied'].includes(receipt.status)) {
      set('');
      show('Clarification sent.');
    } else {
      confirm(true);
      show('Delivery is uncertain. Check command acknowledgements before editing your answer.');
    }
  }
  return (
    <details className="agent-clarify">
      <summary>None of these fit?</summary>
      <label>
        Explain what Muse should reconsider
        <textarea
          disabled={disabled || locked}
          maxLength={500}
          value={value}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <button
        type="button"
        disabled={disabled || locked || !value.trim()}
        onClick={() => void clarify()}
      >
        Send clarification
      </button>
      <div role="status">{feedback}</div>
      {uncertain && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            confirm(false);
            lock(false);
            show('');
          }}
        >
          Edit answer
        </button>
      )}
    </details>
  );
}

export function LivingAgents({
  session,
  task,
  disabled,
  mutate,
  go,
  source,
}: {
  session: SessionRow;
  task?: Task;
  disabled: boolean;
  mutate: Send;
  go: (id: string, turn?: string) => void;
  source?: string;
}) {
  const [expanded, setExpanded] = useState(false);
  const [data, setData] = useState<Inventory>();
  const [revision, refresh] = useState(0);
  const [loading, load] = useState(false);
  const [readFailed, failRead] = useState(false);
  const [problem, report] = useState('');
  const [creating, setCreating] = useState(false);
  const [choice, pick] = useState<Choice>();
  const [message, setMessage] = useState('');
  const [mission, setMission] = useState('');
  const [notice, say] = useState('');
  const [branch, setBranch] = useState<string>();
  const panel = useRef<HTMLDivElement>(null);
  const sessionId = session.id,
    generation = session.generation;
  const projectId = session.projectContext?.id;
  const state = session.state;
  const live = state.living ?? {};
  const goal = state.sessionState?.['session/goalChanged']?.goal;
  const item = task?.item;
  const selected = item?.kind === 'subagent' ? item.subagentId : undefined;
  const workflow = item?.kind === 'workflow' && item.workflowRunId ? item : undefined;
  const child = task?.nativeChild;
  const newer =
    child &&
    workflow?.children?.some((c: Json) => c.childId === child.childId && c.attempt > child.attempt);
  const active = state.activeTurnId;
  const statusKey = item?.controlStatus ?? item?.status;
  const heading = useRef<HTMLElement>(null);
  function closeReview() {
    pick(undefined);
    heading.current?.focus({ preventScroll: true });
    // After the form collapses, keep the whole focus ring below the sticky header.
    requestAnimationFrame(() => {
      if (heading.current === document.activeElement)
        heading.current?.scrollIntoView({ block: 'nearest' });
    });
  }
  useEffect(() => {
    if (!expanded || !state.current) {
      load(false);
      setData(undefined);
      return;
    }
    let ignore = false;
    load(true);
    failRead(false);
    void request<Inventory>('agentInventory', { sessionId }).then(
      (value) => {
        if (!ignore) {
          setData(value);
          load(false);
        }
      },
      () => {
        if (!ignore) {
          load(false);
          failRead(true);
          setData(undefined);
        }
      },
    );
    return () => {
      ignore = true;
    };
  }, [expanded, sessionId, generation, revision, state.current, statusKey, active]);
  useEffect(() => {
    if (!expanded || !projectId) return;
    let ignore = false;
    setMission('');
    void request('mission/get', { projectId }).then(
      (v) => {
        if (!ignore) setMission(v?.plan?.goal ?? '');
      },
      () => {
        if (!ignore) setMission('');
      },
    );
    return () => {
      ignore = true;
    };
  }, [expanded, projectId]);
  useEffect(() => {
    if (choice) {
      const field = panel.current?.querySelector('textarea') ?? panel.current;
      field?.focus({ preventScroll: true });
      panel.current?.scrollIntoView({ block: 'nearest' });
    }
  }, [choice]);
  const button = (
    label: string,
    action: string,
    options: Omit<Choice, 'label' | 'action'> = {},
  ) => (
    <button
      type="button"
      disabled={disabled}
      className={destructive.has(action) || options.choice === 'skip' ? 'agent-caution' : undefined}
      onClick={() => {
        pick({ action, label, ...options });
        setMessage(options.initial ?? '');
        say('');
        report('');
      }}
    >
      {label}
    </button>
  );
  async function send() {
    if (!choice || disabled || creating) return;
    const branching = choice.action === 'session/fork' || choice.action === 'session/sideChat';
    setCreating(branching);
    const { action, field, target, expected, attempt, childId, choice: childAction } = choice;
    report('');
    const receipt = await mutate('agentControl', {
      sessionId,
      generation,
      action,
      target,
      expected,
      attempt,
      childId,
      choice: childAction,
      ...(field ? { text: message.trim() } : {}),
    }).catch(() => undefined);
    setCreating(false);
    if (!receipt || !['accepted', 'applied'].includes(receipt.status)) {
      report(
        receipt?.status === 'rejected'
          ? (receipt.error?.message ?? 'Muse declined this action.')
          : branching
            ? 'Could not confirm the new conversation. Check Sessions and command acknowledgements before trying again.'
            : receipt?.error?.message || 'Check command acknowledgements before trying again.',
      );
      if (receipt?.status !== 'rejected') closeReview();
      return;
    }
    closeReview();
    setMessage('');
    refresh((v) => v + 1);
    if (receipt.result?.branchId) {
      setBranch(receipt.result.branchId);
      say('');
    } else
      say(
        action.startsWith('recap/')
          ? ''
          : receipt.status === 'accepted'
            ? 'Sent to Muse.'
            : 'Updated.',
      );
  }
  const results = useMemo(() => {
    const byId = new Map<string, string>();
    if (!expanded) return byId;
    for (const step of state.items) {
      if (step.kind !== 'subagent' || !step.subagentId) continue;
      const output = step.result?.text?.trim() || step.result?.summary?.trim();
      if (output) byId.set(step.subagentId, output);
      else byId.delete(step.subagentId);
    }
    return byId;
  }, [expanded, state.items]);
  function helper(a: Helper) {
    const options = { target: a.id, expected: a.status, hint: a.name };
    const running = ['running', 'starting', 'accepted'].includes(a.status);
    const result = !running && results.get(a.id);
    return (
      <div className="agent-row" role="group" aria-label={a.name} key={a.id}>
        {a.id !== selected && <strong>{a.name}</strong>}
        {result && (
          <details className="agent-result">
            <summary aria-label={`Helper result from ${a.name}`}>Helper result</summary>
            <p tabIndex={0}>{result}</p>
          </details>
        )}
        <div className="agent-buttons">
          {running &&
            button('Message', 'subagent/sendMessage', {
              ...options,
              field: 'Note for this helper',
            })}
          {a.status !== 'closed' &&
            button('Follow up', 'subagent/followupTask', { ...options, field: 'Next task' })}
          {running &&
            button('Interrupt', 'subagent/interrupt', {
              ...options,
              hint: 'Interrupt ' + a.name + ' at the next stopping point.',
            })}
          {running && button('Stop helper', 'subagent/stop', options)}
          {a.status === 'recoveryPending' && button('Resume helper', 'subagent/resume', options)}
          {a.status === 'closed' && button('Reopen', 'subagent/reopen', options)}
          {a.resultReady &&
            !running &&
            !result &&
            button('Request result', 'subagent/readResult', options)}
          {!running && a.status !== 'closed' && button('Close helper', 'subagent/close', options)}
        </div>
      </div>
    );
  }
  const linked = data?.agents?.find((a) => a.id === selected);
  const others = data?.agents?.filter((a) => a !== linked);
  const goalTarget = { expected: goal?.updatedAtMs ?? null };
  const forkable = task?.provenance === 'derived' && task.status === 'completed' && task.turnId;
  const canBranch =
    session.durability === 'durable' &&
    !session.managedWorkspace &&
    !session.managedWorkspaces?.length &&
    !session.projectContextPending;
  return (
    <details
      className="living-agents"
      onKeyDown={(e) => {
        if (choice && e.key === 'Escape' && !disabled && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          closeReview();
          report('');
        }
      }}
      onToggle={(e) => setExpanded(e.currentTarget.open)}
    >
      <summary ref={heading}>
        {workflow ? 'Workflow controls' : selected ? 'Helper controls' : 'Agent controls'}
        {live.queue?.length > 0 && <span> · {live.queue.length} queued</span>}
      </summary>
      {expanded && (
        <div className="agent-content">
          <div className="agent-feedback" role="status">
            {notice}
            {live.recap?.status === 'completed' && (
              <span className="agent-announcement"> Recap ready.</span>
            )}
          </div>
          {choice ? (
            <div className="agent-review" ref={panel} tabIndex={-1}>
              <strong>{choice.label}</strong>
              {choice.hint && <p>{choice.hint}</p>}
              {choice.field && (
                <label>
                  {choice.field}
                  <textarea
                    rows={3}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                    maxLength={
                      choice.action.startsWith('goal/')
                        ? 2000
                        : choice.action === 'session/declareExternalWait'
                          ? 300
                          : 4000
                    }
                  />
                </label>
              )}
              <div className="agent-buttons">
                <button
                  className={
                    destructive.has(choice.action) || choice.choice === 'skip'
                      ? 'danger'
                      : 'primary'
                  }
                  disabled={disabled || Boolean(choice.field && !message.trim())}
                  onClick={() => void send()}
                >
                  {creating ? 'Creating conversation…' : reviewLabel(choice)}
                </button>
                <button
                  disabled={disabled}
                  onClick={() => {
                    closeReview();
                    report('');
                  }}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <>
              {source && session.branchSource && (
                <button
                  className="quiet-button"
                  onClick={() => go(session.branchSource!.sessionId, session.branchSource!.turnId)}
                >
                  Return to {source}
                </button>
              )}
              {branch && (
                <button className="primary" onClick={() => go(branch)}>
                  Open new conversation
                </button>
              )}
              {linked && helper(linked)}
              {workflow && !newer && (workflow.paused || workflow.status === 'inProgress') && (
                <div className="agent-buttons">
                  {child ? (
                    <>
                      {(['retry', 'skip'] as const)
                        .filter((action) =>
                          action === 'retry'
                            ? task?.status === 'failed'
                            : [
                                'scheduled',
                                'usage',
                                'pending',
                                'queued',
                                'failed',
                                'started',
                                'running',
                                'inProgress',
                              ].includes(task?.status ?? ''),
                        )
                        .map((action) => (
                          <span key={action}>
                            {button(
                              action === 'retry' ? 'Retry step' : 'Skip step',
                              'workflow/childControl',
                              {
                                target: workflow.itemId,
                                expected: workflow.revision,
                                childId: child.childId,
                                attempt: child.attempt,
                                choice: action,
                                hint:
                                  action === 'skip'
                                    ? 'Continue without ' + (task?.label ?? 'this step')
                                    : task?.label,
                              },
                            )}
                          </span>
                        ))}
                    </>
                  ) : (
                    <>
                      {!workflow.paused &&
                        button('Pause workflow', 'workflow/pause', {
                          target: workflow.itemId,
                          expected: workflow.revision,
                        })}
                      {workflow.paused &&
                        button('Resume workflow', 'workflow/resume', {
                          target: workflow.itemId,
                          expected: workflow.revision,
                        })}
                      {button('Cancel workflow', 'workflow/cancel', {
                        target: workflow.itemId,
                        expected: workflow.revision,
                        hint:
                          (task?.label ?? 'Workflow') + '. Stop this run and its remaining steps.',
                      })}
                    </>
                  )}
                </div>
              )}
              <div className="agent-buttons agent-conversation">
                {canBranch &&
                  forkable &&
                  button('Fork here', 'session/fork', {
                    target: forkable,
                    hint:
                      (task?.label ?? 'Selected turn') +
                      '. ' +
                      'Copy the conversation through this turn. Both sessions use the same files. No files are rolled back.',
                  })}
                {canBranch &&
                  button('Side chat', 'session/sideChat', {
                    hint: 'Start an empty conversation linked to this one. Both use the same files.',
                  })}
                {live.recap?.status === 'pending'
                  ? button('Cancel recap', 'recap/cancel', { target: live.recap.id })
                  : button('Catch me up', 'recap/request', {
                      hint: 'Ask Muse for a short recap. This uses your model allowance.',
                    })}
                {active &&
                  button('Queue next', 'turn/start', {
                    target: active,
                    field: 'Instruction for the next turn',
                    hint: 'Runs after the current turn, or immediately if it has just finished.',
                  })}
              </div>
              {live.recap && (
                <div className="agent-recap">
                  <strong>{live.recap.title || 'Session recap'}</strong>
                  {live.recap.text?.length > 420 ? (
                    <details>
                      <summary>Read full recap</summary>
                      <p>{live.recap.text}</p>
                    </details>
                  ) : (
                    <p>
                      {live.recap.text ||
                        (live.recap.status === 'pending'
                          ? 'Preparing a recap…'
                          : live.recap.status === 'unconfirmed'
                            ? 'Muse has not confirmed the recap. Check before requesting another.'
                            : 'No recap available.')}
                    </p>
                  )}
                </div>
              )}
              {live.queue?.length > 0 && <strong>Queued instructions</strong>}
              {live.queue?.map((q: { turnId: string; text: string }) => (
                <div className="agent-row" key={q.turnId}>
                  {q.text}
                  {button('Withdraw', 'turn/unqueue', { target: q.turnId, hint: q.text })}
                </div>
              ))}
              <details>
                <summary>{goal ? 'Session goal · ' + goal.status : 'Session goal'}</summary>
                {goal && <p>{goal.objective}</p>}
                <div className="agent-buttons">
                  {button(goal ? 'Edit goal' : 'Set goal', goal ? 'goal/edit' : 'goal/set', {
                    ...goalTarget,
                    field: 'Outcome',
                    initial: goal?.objective,
                    hint: 'Muse can start work on this goal. Project Mission stays unchanged.',
                  })}
                  {projectId &&
                    mission &&
                    mission !== goal?.objective &&
                    button('Use mission goal', goal ? 'goal/edit' : 'goal/set', {
                      ...goalTarget,
                      field: 'Review the mission goal',
                      initial: mission,
                      hint: 'Send this copy to Muse as a session goal. This may start work.',
                    })}
                  {goal && (
                    <>
                      {goal.status === 'paused'
                        ? button('Resume goal', 'goal/resume', goalTarget)
                        : button('Pause goal', 'goal/pause', goalTarget)}
                      {button('Clear goal', 'goal/clear', { ...goalTarget, hint: goal.objective })}
                    </>
                  )}
                </div>
              </details>
              <details>
                <summary>
                  {linked ? 'Other helpers and tools' : 'Helpers and tools'}
                  {data && data.agents && data.tasks
                    ? ' · ' + ((others?.length ?? 0) + data.tasks.length)
                    : ''}
                </summary>
                {readFailed && <p role="alert">Could not refresh helpers and tools.</p>}
                {loading && !data && <p>Reading activity…</p>}
                {(data?.moreAgents || data?.moreTasks) && (
                  <p>Showing up to 100 helpers and 100 tools.</p>
                )}
                {data && (!data.agents || !data.tasks) && <p>Some activity is unavailable.</p>}
                {others?.map(helper)}
                {data?.tasks?.map((t) => (
                  <div className="agent-row" role="group" aria-label={t.name} key={t.id}>
                    <strong>{t.name}</strong> {t.mode === 'background' ? 'Background' : 'Running'}
                    {t.started &&
                      Number.isFinite(Date.parse(t.started)) &&
                      ' · ' + new Date(t.started).toLocaleTimeString()}
                    <div className="agent-buttons">
                      {t.mode === 'foreground' &&
                        button('Run in background', 'task/background', {
                          target: t.id,
                          expected: t.mode,
                          hint: t.name,
                        })}
                      {t.mode === 'background' &&
                        button('Stop tool', 'task/stop', {
                          target: t.id,
                          expected: t.mode,
                          hint: t.name,
                        })}
                    </div>
                  </div>
                ))}
                {data && others?.length === 0 && data.tasks?.length === 0 && (
                  <p>No other helpers or running tools.</p>
                )}
                <button
                  className="quiet-button"
                  disabled={loading || !state.current}
                  onClick={() => refresh((v) => v + 1)}
                >
                  Refresh activity
                </button>
              </details>
              <details>
                <summary>External dependency</summary>
                {live.wait && <p>{live.wait.reason}</p>}
                <div className="agent-buttons">
                  {!live.wait &&
                    button('Mark as waiting', 'session/declareExternalWait', {
                      field: 'What are you waiting for?',
                      hint: 'Tell Muse about a dependency. This does not pause the running task.',
                    })}
                  {live.wait &&
                    button('Clear wait', 'session/clearExternalWait', { hint: live.wait.reason })}
                </div>
              </details>
            </>
          )}

          {problem && <p role="alert">{problem}</p>}
        </div>
      )}
    </details>
  );
}
