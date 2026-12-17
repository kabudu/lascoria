import { permissionSummary } from './permissionPresentation';
import { request } from './api';
import { useState } from 'react';
import { drive, driving, proposal, revise, stopRun, type Spec } from './missionEngine';
import type { Json, SessionRow } from './types';

const fields = [
  ['parallel', 'At once', 4],
  ['launches', 'Task starts', 48],
  ['minutes', 'Minutes', 1440],
  ['tokens', 'Reported tokens', 100000000],
] as const;
type Action = (
  op: string,
  params: Json,
  inspect?: (result: Json) => void,
  saved?: (result: Json) => void,
) => Promise<void>;
type Props = {
  data: Json;
  projectId: string;
  tasks: Spec[];
  sessions: SessionRow[];
  busy: boolean;
  canStart: boolean;
  act: Action;
  openIssue: (id: string) => void;
  select: (id: string) => void;
  draft: (goal: string, tasks: Spec[]) => void;
  review: () => void;
};
export function MissionRun({
  data,
  projectId,
  tasks,
  sessions,
  busy,
  canStart,
  act,
  openIssue,
  select,
  draft,
  review,
}: Props) {
  const [section, setSection] = useState('');
  const { run, revision } = data.plan;
  const [outcome, setGoal] = useState(data.plan.goal);
  const goal = tasks.length ? data.plan.goal : outcome;
  const [planner, setPlanner] = useState('');
  const [before, setBefore] = useState('');
  const [blocker, setBlocker] = useState('');
  const planners = sessions.filter(
    (s) =>
      !s.missionAlternative &&
      s.lifecycle === 'connected' &&
      !s.state.activeTurnId &&
      s.state.permissions?.permissionState?.profileId === ':read-only',
  );
  const [answer, setAnswer] = useState<{
    before: string;
    turn: string;
    revision: number;
    session: string;
    goal: string;
  }>();
  const [error, setError] = useState('');
  const [memory, setMemory] = useState('');
  const [scope, setScope] = useState('');
  const [frame, setFrame] = useState<number>();
  const [limits, setLimits] = useState(
    run?.limits ?? { parallel: 2, launches: 12, minutes: 60, tokens: 100000, guided: true },
  );
  const valid = fields.every(
    ([key, , max]) => Number.isInteger(limits[key]) && limits[key] >= 1 && limits[key] <= max,
  );
  const selected = sessions.find((s) => s.id === answer?.session);
  const message = selected?.state.items?.findLast(
    (item) =>
      item.turnId === answer?.turn &&
      item.kind === 'agentMessage' &&
      item.status === 'completed' &&
      (!item.sourceSessionId || item.sourceSessionId === selected.id),
  );
  const raw = message?.displayText ?? message?.text;
  const terminal = selected?.state.turns?.find((t) => t.turnId === answer?.turn)?.terminal;
  const running = data.runStatus?.armed && driving(projectId, run.id);
  const name = (id: string) => tasks.find((t) => t.id === id)?.title ?? 'Earlier task';
  const issues = tasks.flatMap((task, i) => {
    const label: Record<string, string> = {
      needsInput: 'Needs input',
      unassigned: 'Assign session',
      stale: 'Check evidence',
      startUnconfirmed: 'Check start',
      stopped: 'Stopped',
      readyToAccept: 'Review evidence',
      sessionUnavailable: 'Reconnect',
      sessionBusy: 'Session busy',
    };
    const reason =
      label[data.tasks[i].state] ??
      (data.tasks[i].state === 'ready' && run?.holds.includes(task.id) ? 'Checkpoint' : '');
    return reason ? [{ task, reason }] : [];
  });
  const findings = (data.plan.rehearsal?.review?.findings ?? []).filter((f: Json) => !f.resolved);
  const control = (action: string, params: Json = {}) =>
    void act('mission/control', { action, runId: run.id, ...params }, undefined, () => {
      if (['pause', 'manual'].includes(action)) stopRun(projectId);
    });
  const assigned = sessions.filter((s) =>
    tasks.some((t, i) => t.sessionId === s.id && !data.plan.tasks[i].launch),
  );
  const permissions = Object.fromEntries(assigned.map((s) => [s.id, s.state.permissions?.key]));
  const start = (action: string) =>
    void act('mission/control', { action, limits, permissions }, undefined, (result) => {
      drive(projectId, result.runId, result.revision, request);
    });
  const recorded = run?.history ?? [];
  const position = Math.min(frame ?? recorded.length - 1, recorded.length - 1);
  const event = recorded[position];
  const hasCurrentLimits =
    run?.limits &&
    run.started + run.limits.minutes * 60000 > Date.now() &&
    run.attempts.length < run.limits.launches &&
    data.runStatus.tokens < run.limits.tokens &&
    !run.attempts.some((a: Json) => a.ended && (a.partial || a.tokens == null));
  return (
    <div className="mission-run">
      <div className="mission-sections">
        {[
          ['brief', 'Mission brief'],
          ...(tasks.length && run
            ? [
                ['limits', running ? 'Mission running' : run.limits ? 'Run paused' : 'Run mission'],
                ['inbox', 'Inbox · ' + (issues.length + findings.length)],
                ['memory', 'Decisions · ' + run.memory.length],
                ['report', 'Mission report'],
              ]
            : []),
        ].map(([id, label]) => (
          <button
            type="button"
            key={id}
            className="quiet-button"
            aria-expanded={section === id}
            onClick={() => setSection(section === id ? '' : id)}
          >
            {label}
          </button>
        ))}
        {running && (
          <button type="button" disabled={busy} onClick={() => control('pause')}>
            Pause new starts
          </button>
        )}
      </div>
      {data.outcome && (
        <p className="muted" role="status">
          Shared outcome · {data.outcome.title}.{' '}
          {data.outcome.waiting || (!run?.limits ? 'Set run limits to start linked tasks.' : '')}
        </p>
      )}
      {section !== 'limits' && run?.limits && data.runStatus.reason && (
        <p className="muted" role="status">
          {data.runStatus.reason}
        </p>
      )}
      {section === 'brief' && (
        <div className="run-body">
          <label>
            Outcome
            <textarea
              value={goal}
              maxLength={2400}
              readOnly={!!tasks.length}
              onChange={(e) => setGoal(e.target.value)}
            />
          </label>
          <label>
            Planning session
            <select value={planner} onChange={(e) => setPlanner(e.target.value)}>
              <option value="">Choose a read-only session</option>
              {planners.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.displayName || s.id.slice(-8).toUpperCase()}
                </option>
              ))}
            </select>
          </label>
          {!!tasks.length && (
            <>
              <label>
                Plan around
                <select value={before} onChange={(e) => setBefore(e.target.value)}>
                  <option value="">New follow-up work</option>
                  {tasks
                    .filter((_, i) => !data.plan.tasks[i].launch)
                    .map((t) => (
                      <option key={t.id} value={t.id}>
                        Before {t.title}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                What changed? (optional)
                <textarea
                  value={blocker}
                  maxLength={800}
                  onChange={(e) => setBlocker(e.target.value)}
                />
              </label>
            </>
          )}
          <p>
            {planners.length
              ? 'Muse receives the outcome, task titles, status and any changes you describe.'
              : 'Connect an idle read-only project session to plan with Muse.'}
            Review the draft and assign sessions before starting work.
          </p>
          <button
            type="button"
            disabled={
              busy ||
              !canStart ||
              !planner ||
              !goal.trim() ||
              tasks.length >= 12 ||
              running ||
              !planners.some((s) => s.id === planner)
            }
            onClick={() => {
              setError('');
              void act(
                'mission/plan',
                {
                  sessionId: planner,
                  text: `Plan only. Do not change files or use tools. Outcome: ${goal}\n${before ? 'Plan prerequisites for ' + name(before) + '. Avoid dependencies on this task and its downstream tasks.' : ''} ${blocker}\nExisting tasks and blockers: ${JSON.stringify(tasks.map((t, i) => [t.title, data.tasks[i].state]))}\nPropose 1 to ${12 - tasks.length} additional tasks. Return only a JSON array of objects with title (up to 96 characters), brief (2400), criteria (1200, measurable), dependsOn (array of up to six earlier 1-based task numbers including existing tasks). No Markdown.`,
                },
                (result) => {
                  const turn = result.result?.turnId;
                  if (turn) setAnswer({ before, turn, revision, session: planner, goal });
                  else setError('Check the planning session for the answer.');
                },
              );
            }}
          >
            {tasks.length ? 'Suggest next tasks' : 'Ask Muse to plan'}
          </button>
          {answer &&
            (answer.revision !== revision ? (
              <p role="status">The plan changed. Ask for a fresh proposal.</p>
            ) : !raw && (terminal || selected?.lifecycle !== 'connected') ? (
              <p role="alert">
                No proposal was returned. Check the planning session and try again.
              </p>
            ) : !raw ? (
              <p role="status">
                Waiting for the proposal in {selected?.displayName || 'the planning session'}…
              </p>
            ) : (
              <button
                type="button"
                className="primary"
                disabled={busy || answer.revision !== revision}
                onClick={() => {
                  try {
                    draft(answer.goal, revise(tasks, proposal(raw, tasks), answer.before));
                  } catch (e) {
                    if (e instanceof Error && !(e instanceof SyntaxError))
                      return setError(e.message);
                    setError(
                      'Muse returned an incomplete plan. Review the session or ask for a new proposal.',
                    );
                  }
                }}
              >
                Review proposed tasks
              </button>
            ))}
          {answer && (
            <button
              type="button"
              onClick={() => {
                setAnswer(undefined);
                setError('');
              }}
            >
              Dismiss proposal
            </button>
          )}
          {error && <p role="alert">{error}</p>}
        </div>
      )}
      {tasks.length > 0 && run && (
        <>
          {section === 'limits' && (
            <div className="run-body">
              {run.limits && (
                <p role="status">
                  {run.limits.guided ? 'Guided' : 'Automatic'} · {run.limits.minutes} minutes ·{' '}
                  {run.limits.tokens.toLocaleString()} token limit · {run.attempts.length} of{' '}
                  {run.limits.launches} starts ·{' '}
                  {run.attempts.some((a: Json) => a.partial || a.tokens == null)
                    ? 'Partial usage · '
                    : ''}
                  {data.runStatus.tokens.toLocaleString()} tokens reported · up to{' '}
                  {data.runStatus.capacity} at once. {data.runStatus.reason}
                </p>
              )}
              {!running && (
                <>
                  <label>
                    Autonomy
                    <select
                      value={limits.guided ? 'guided' : 'auto'}
                      onChange={(e) =>
                        setLimits({ ...limits, guided: e.target.value === 'guided' })
                      }
                    >
                      <option value="guided">Guided · I start each task</option>
                      <option value="auto">Automatic · Start ready tasks</option>
                    </select>
                  </label>
                  <div className="run-fields">
                    {fields.map(([key, label, max]) => (
                      <label key={key}>
                        {label}
                        <input
                          type="number"
                          min="1"
                          max={max}
                          value={limits[key]}
                          onChange={(e) =>
                            setLimits({
                              ...limits,
                              [key]: e.target.value === '' ? '' : Number(e.target.value),
                            })
                          }
                        />
                      </label>
                    ))}
                  </div>
                </>
              )}
              <p>
                Limits apply to new task starts while Lascoria is open. Active turns can keep
                spending after a pause or limit. Session permissions stay in effect. You approve
                evidence and delivery.
              </p>
              {!running &&
                assigned.map((s) => (
                  <small key={s.id}>
                    {s.displayName || s.id.slice(-8).toUpperCase()} ·{' '}
                    {permissionSummary(s.state.permissions, !!s.state.current)}
                  </small>
                ))}
              <div className="mission-actions">
                {!running && (
                  <>
                    {hasCurrentLimits && (
                      <button
                        type="button"
                        disabled={busy || !canStart}
                        onClick={() => start('resume')}
                      >
                        Resume saved limits
                      </button>
                    )}
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !canStart || !valid}
                      onClick={() => start('start')}
                    >
                      {run.limits
                        ? 'Start with fresh limits'
                        : limits.guided
                          ? 'Enable guided run'
                          : 'Start ready tasks'}
                    </button>
                    {run.limits && (
                      <button type="button" disabled={busy} onClick={() => control('manual')}>
                        Return to manual
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {section === 'inbox' && (
            <div className="run-body">
              {!issues.length && !findings.length && <p>Nothing needs your input.</p>}
              {issues.map(({ task, reason }) => (
                <button
                  type="button"
                  key={task.id}
                  onClick={() => {
                    setSection('');
                    openIssue(task.id);
                  }}
                >
                  {reason} · {task.title}
                </button>
              ))}
              {findings.length > 0 && (
                <button type="button" onClick={review}>
                  Review findings · {findings.length}
                </button>
              )}
            </div>
          )}
          {section === 'memory' && (
            <div className="run-body">
              {run.memory.map((d: Json, i: number) => (
                <div key={d.id}>
                  <strong>{d.tasks.map(name).join(', ') || 'All tasks'}</strong>
                  <p>{d.text}</p>
                  <button
                    type="button"
                    aria-label={'Remove decision ' + (i + 1) + ' · ' + d.text.slice(0, 60)}
                    disabled={busy}
                    onClick={() => control('forget', { decisionId: d.id })}
                  >
                    Remove decision
                  </button>
                </div>
              ))}
              <label>
                Include in future briefs
                <textarea
                  maxLength={800}
                  value={memory}
                  onChange={(e) => setMemory(e.target.value)}
                />
              </label>
              <label>
                Share with
                <select value={scope} onChange={(e) => setScope(e.target.value)}>
                  <option value="">All mission tasks</option>
                  {tasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={busy || !memory.trim()}
                onClick={() =>
                  void act(
                    'mission/control',
                    { action: 'remember', text: memory, tasks: scope ? [scope] : [] },
                    undefined,
                    () => setMemory(''),
                  )
                }
              >
                Save decision
              </button>
            </div>
          )}
          {section === 'report' && (
            <div className="run-body">
              <strong>
                {data.tasks.every((s: Json) => s.state === 'accepted') && !findings.length
                  ? 'Task evidence accepted'
                  : 'Work remains'}
              </strong>
              <p>
                {data.integration?.reviewCurrent &&
                data.plan.rehearsal?.review?.accepted &&
                !findings.length &&
                data.integration?.sourcesCurrent &&
                data.tasks.every((t: Json) => t.state === 'accepted')
                  ? 'Integration tested and independently reviewed. Ready for delivery review.'
                  : 'Delivery pending. Confirm integration tests, current sources and independent review.'}
              </p>
              {findings.map((f: Json) => (
                <p key={f.id}>
                  {name(f.taskId)} · {f.note}
                </p>
              ))}
              {tasks.map((t, i) => {
                const proof = data.plan.tasks[i].evidence;
                const attempts = run.attempts.filter((a: Json) => a.taskId === t.id);
                return (
                  <div className="mission-result" key={t.id}>
                    <strong>{t.title}</strong>
                    <p>{t.criteria}</p>
                    <p>
                      {data.tasks[i].state === 'accepted'
                        ? proof?.note + ' · ' + proof?.revision.replace(/^sha256:/, '').slice(0, 12)
                        : 'Current evidence required'}
                    </p>
                    {attempts.map((a: Json) => (
                      <small key={a.requestId}>
                        {a.state[0].toUpperCase() + a.state.slice(1)} ·{' '}
                        {Math.max(0, Math.ceil(((a.ended ?? Date.now()) - a.started) / 1000))}s ·{' '}
                        {a.tokens == null
                          ? 'Usage unavailable'
                          : a.tokens.toLocaleString() + (a.partial ? ' tokens so far' : ' tokens')}
                      </small>
                    ))}
                  </div>
                );
              })}
              <button type="button" onClick={review}>
                Integration and independent review · {findings.length} open findings
              </button>
              {event && (
                <>
                  <label>
                    Playback · last {recorded.length} events
                    <input
                      type="range"
                      min={0}
                      max={recorded.length - 1}
                      disabled={recorded.length < 2}
                      aria-valuetext={position + 1 + ' · ' + event.label}
                      value={position}
                      onChange={(e) => {
                        const n = Number(e.target.value);
                        setFrame(n);
                        if (recorded[n].taskId) select(recorded[n].taskId);
                      }}
                    />
                  </label>
                  <p aria-live="polite">
                    {new Date(event.at).toLocaleTimeString()} · {event.label}{' '}
                    {event.taskId && name(event.taskId)}
                  </p>
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
