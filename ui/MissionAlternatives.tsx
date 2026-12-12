import { ProjectBrowserChecks } from './ProjectBrowserChecks';
import { useEffect, useRef, useState } from 'react';
import { request } from './api';
import type { Json } from './types';

type DecisionTarget = { kind: 'approval' | 'question'; id: string };
type Proof = {
  head: string;
  fingerprint: string;
  turnId: string;
  checkId: string;
  outcome: 'passed' | 'failed';
};
type Side = {
  name: string;
  brief: string;
  state: string;
  startId: string;
  launchId?: string;
  sessionId?: string;
  turnId?: string;
  decision?: DecisionTarget;
  head?: string;
  stat?: string;
  diff?: string;
  detail?: string;
  proof?: Proof;
  check?: { outcome: string; current: boolean; stdout: string; stderr: string };
  review?: { note: string; current: boolean };
};
type Comparison = {
  revision: number;
  available?: boolean;
  base?: string;
  criteria: string;
  criteriaId?: string;
  command?: string;
  approaches?: [Side, Side];
  closed?: boolean;
  choice?: { approach: number; reason: string; evidence: [Proof | null, Proof | null] };
};

const labels: Record<string, string> = {
  unstarted: 'Ready to open',
  ready: 'Ready to start',
  working: 'Muse is working',
  needsInput: 'Needs your input',
  stopped: 'Muse stopped',
  unavailable: 'Session unavailable',
  prepareCommit: 'Ready to inspect',
  upstreamChanged: 'Upstream evidence changed',
  checkRequired: 'Needs a check',
  checking: 'Checking',
  passed: 'Check passed',
  failed: 'Check failed',
};

function ApproachFields({ number }: { number: number }) {
  return (
    <fieldset className="alternative-card">
      <legend>Approach {number}</legend>
      <label>
        Name
        <input name={`name-${number}`} required maxLength={64} />
      </label>
      <label>
        What should Muse try?
        <textarea name={`brief-${number}`} required maxLength={1600} rows={3} />
      </label>
    </fieldset>
  );
}

function SharedFields({ criteria, command = '' }: { criteria: string; command?: string }) {
  return (
    <>
      <label>
        Shared acceptance criteria
        <textarea name="criteria" required maxLength={1200} rows={2} defaultValue={criteria} />
      </label>
      <label>
        Shared check command
        <input
          name="command"
          required
          maxLength={800}
          defaultValue={command}
          placeholder="e.g. npm test"
        />
      </label>
    </>
  );
}

export function MissionAlternatives({
  projectId,
  task,
  canStart,
  browserChecksEnabled,
  browserPreviewEnabled,
  openBrowserSettings,
  onBack,
  refreshStatus,
  openSession,
}: {
  projectId: string;
  task: { id: string; title: string };
  canStart: boolean;
  browserChecksEnabled: boolean;
  browserPreviewEnabled: boolean;
  openBrowserSettings: () => void;
  onBack: () => void;
  refreshStatus: () => Promise<unknown>;
  openSession: (id: string, turn?: string, destination?: 'workspace' | DecisionTarget) => void;
}) {
  const [data, setData] = useState<Comparison>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string>();
  const [pick, setPick] = useState<number>();
  const [reason, setReason] = useState('');
  const [editing, setEditing] = useState(false);
  const [closing, setClosing] = useState(false);
  const [noting, setNoting] = useState<number>();
  const lock = useRef(false);
  const observation = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  const decision = useRef<HTMLHeadingElement>(null);
  const recordedDecision = useRef<HTMLHeadingElement>(null);
  const requestKey = useRef<{ op: string; params: string; id: string } | undefined>(undefined);
  const polling = data?.approaches?.some((side) =>
    ['working', 'checking', 'needsInput'].includes(side.state),
  );
  // Share a read across effect remounts. A mutation must wait for that observation
  // to settle and then read fresh evidence, even if its response arrived first.
  const pendingRead = useRef<{ key: string; value: Promise<Comparison> } | undefined>(undefined);
  function read() {
    const key = JSON.stringify([projectId, task.id]);
    if (pendingRead.current?.key === key) return pendingRead.current.value;
    const value = request<Comparison>('mission/alternativeGet', {
      projectId,
      taskId: task.id,
    }).finally(() => {
      if (pendingRead.current?.value === value) pendingRead.current = undefined;
    });
    pendingRead.current = { key, value };
    return value;
  }
  useEffect(() => {
    const dialog = heading.current?.closest('dialog');
    dialog?.scrollTo(0, 0);
    heading.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (pick !== undefined) decision.current?.focus();
  }, [pick]);
  useEffect(() => {
    if (data?.choice) recordedDecision.current?.focus();
  }, [Boolean(data?.choice)]);
  useEffect(() => {
    let disposed = false;
    let fetching = false;
    const update = async () => {
      if (lock.current || fetching) return;
      fetching = true;
      const observed = observation.current;
      try {
        const value = await read();
        if (!disposed && observed === observation.current) setData(value);
      } catch (error) {
        if (!disposed && observed === observation.current) setError(String(error));
      } finally {
        fetching = false;
      }
    };
    // The previous action just supplied a current snapshot when polling changes.
    if (!data) void update();
    const timer = polling ? window.setInterval(() => void update(), 4100) : undefined;
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [polling, projectId, task.id]);

  async function act(op: string, params: Json = {}, id?: string, applied?: () => void) {
    if (lock.current) return;
    lock.current = true;
    observation.current += 1;
    setBusy(op);
    let recorded = false;
    setError('');
    try {
      if (pendingRead.current) await pendingRead.current.value.catch(() => {});
      if (op !== 'refresh') {
        const input = { projectId, taskId: task.id, revision: data?.revision, ...params };
        const key = JSON.stringify(input);
        const prior = requestKey.current;
        const identity =
          id ?? (prior?.op === op && prior.params === key ? prior.id : crypto.randomUUID());
        requestKey.current = { op, params: key, id: identity };
        const result = await request(`mission/${op}`, input, identity);
        if (['rejected', 'outcomeUnknown'].includes(result.status))
          throw Error(result.error?.message || 'Check the session before trying again.');
        requestKey.current = undefined;
        recorded = true;
        // The comparison can recover the exact action even when the workspace status is briefly unavailable.
        void refreshStatus().catch(() => {});
      }
      setData(await read());
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      if (op !== 'refresh') {
        try {
          setData(await read());
        } catch {
          // Keep the action error.
        }
      }
    } finally {
      // Keep the current form visible until the confirmed result is available.
      // If the read failed after a successful write, never invite a repeat write.
      if (recorded) applied?.();
      lock.current = false;
      setBusy(undefined);
    }
  }

  const sides = data?.approaches;
  const open = Boolean(sides && !data?.closed && !data?.choice);
  const comparable = sides?.every((side) => side.proof);
  const passing = sides?.some((side) => side.proof?.outcome === 'passed');
  const selected = pick === undefined ? undefined : sides?.[pick];
  const unavailable = data && !sides && !data.available;
  return (
    <div className="mission-alternatives">
      <header className="alternative-header">
        <div>
          <button className="quiet-button alternative-back" onClick={onBack} disabled={!!busy}>
            ← Mission plan
          </button>
          <h3 ref={heading} tabIndex={-1}>
            Explore alternatives
          </h3>
          <p className="muted">{task.title}</p>
        </div>
        {sides && (
          <button className="quiet-button" onClick={() => void act('refresh')} disabled={!!busy}>
            Refresh comparison
          </button>
        )}
      </header>
      {error && (
        <p className="mission-error" role="alert">
          {error}
        </p>
      )}
      {!data && !error && <p role="status">Loading the comparison…</p>}
      {!data && error && (
        <button onClick={() => void act('refresh')} disabled={!!busy}>
          Try again
        </button>
      )}
      {unavailable && <p>Choose an unstarted task in a project with one repository.</p>}
      {data?.available && !sides && (
        <form
          className="alternative-form"
          onSubmit={(e) => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            void act('alternativeCreate', {
              criteria: form.get('criteria'),
              command: form.get('command'),
              approaches: [1, 2].map((n) => ({
                name: form.get(`name-${n}`),
                brief: form.get(`brief-${n}`),
              })),
            });
          }}
        >
          <p>
            Both approaches start from the repository’s current commit, each in its own worktree.
          </p>
          <div className="alternative-grid">
            <ApproachFields number={1} />
            <ApproachFields number={2} />
          </div>
          <SharedFields criteria={data.criteria} />
          <button className="primary" disabled={!!busy}>
            Create comparison
          </button>
        </form>
      )}
      {data && sides && (
        <>
          {browserChecksEnabled && sides.some((side) => side.sessionId) && (
            <ProjectBrowserChecks
              key={`${projectId}:${task.id}`}
              projectId={projectId}
              targets={sides.flatMap((side) =>
                side.sessionId
                  ? [{ id: side.sessionId, name: side.name, revision: side.head }]
                  : [],
              )}
              previewEnabled={browserPreviewEnabled}
              openBrowserSettings={openBrowserSettings}
            />
          )}
          <section className="alternative-baseline" aria-label="Shared baseline and check">
            <div>
              <p className="eyebrow">Shared baseline</p>
              <code title={data.base}>{data.base?.slice(0, 12)}</code>
            </div>
            <div>
              <p className="eyebrow">Shared check</p>
              <code>{data.command}</code>
            </div>
            <details className="alternative-shared">
              <summary>Criteria and check</summary>
              <p>{data.criteria}</p>
              {open && !editing && (
                <button className="quiet-button" onClick={() => setEditing(true)}>
                  Edit shared criteria
                </button>
              )}
              {editing && (
                <form
                  className="alternative-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = new FormData(e.currentTarget);
                    void act(
                      'alternativeCriteria',
                      { criteria: form.get('criteria'), command: form.get('command') },
                      undefined,
                      () => {
                        setEditing(false);
                        setPick(undefined);
                      },
                    );
                  }}
                >
                  <p className="muted">Both approaches will need a fresh check.</p>
                  <SharedFields criteria={data.criteria} command={data.command} />
                  <div className="mission-actions">
                    <button
                      type="button"
                      className="quiet-button"
                      onClick={() => setEditing(false)}
                    >
                      Cancel
                    </button>
                    <button className="primary" disabled={!!busy}>
                      Save shared criteria
                    </button>
                  </div>
                </form>
              )}
            </details>
          </section>
          {!editing && (
            <svg
              className="alternative-fork"
              viewBox="0 0 400 42"
              preserveAspectRatio="none"
              aria-hidden="true"
            >
              <path d="M200 0 V7 C200 23 100 14 100 41 M200 7 C200 23 300 14 300 41" />
            </svg>
          )}
          <div className="alternative-grid">
            {sides.map((side, index) => {
              const scope = { approach: index, sessionId: side.sessionId };
              const recorded = data.choice?.evidence[index];
              const isChosen = data.choice?.approach === index;
              return (
                <section
                  className="alternative-card"
                  key={side.startId}
                  aria-label={side.name}
                  data-chosen={isChosen || undefined}
                >
                  <header>
                    <p className="eyebrow">Approach {index + 1}</p>
                    <h4>{side.name}</h4>
                    <p className="alternative-status" data-outcome={side.state}>
                      {isChosen
                        ? 'Carried forward'
                        : recorded
                          ? labels[recorded.outcome]
                          : labels[side.state]}
                    </p>
                  </header>
                  {recorded && (
                    <p className="muted">
                      Decision commit · {recorded.head.slice(0, 12)}
                      {isChosen ? ' · Check passed' : ''}
                    </p>
                  )}
                  {side.state === 'prepareCommit' && (
                    <p className="muted">
                      {side.detail}. Open the worktree to inspect and commit the changes.
                    </p>
                  )}
                  {side.state === 'upstreamChanged' && (
                    <p className="muted">
                      Run this approach again with the latest upstream evidence before comparing.
                    </p>
                  )}
                  {side.check && !side.check.current && (
                    <p className="muted">The previous check is out of date.</p>
                  )}
                  <div className="mission-actions alternative-card-actions">
                    {open && side.state === 'unstarted' && (
                      <button
                        className="primary"
                        disabled={!!busy || !canStart}
                        onClick={() =>
                          void act('alternativeStart', { approach: index }, side.startId)
                        }
                      >
                        Open isolated session
                      </button>
                    )}
                    {open && side.state === 'ready' && (
                      <button
                        className="primary"
                        disabled={!!busy || !canStart}
                        onClick={() => void act('alternativeLaunch', scope, side.launchId)}
                      >
                        Start this approach
                      </button>
                    )}
                    {side.sessionId && side.state === 'needsInput' && (
                      <button
                        className="primary"
                        onClick={() => openSession(side.sessionId!, side.turnId, side.decision)}
                      >
                        Respond to Muse
                      </button>
                    )}
                    {open && side.state === 'upstreamChanged' && (
                      <button
                        className="primary"
                        disabled={!!busy || !canStart}
                        onClick={() => void act('alternativeRerun', scope)}
                      >
                        Prepare a fresh Muse turn
                      </button>
                    )}
                    {open && side.head && !comparable && (
                      <button
                        className={side.proof ? 'quiet-button' : 'primary'}
                        disabled={!!busy}
                        onClick={() =>
                          void act('alternativeCheck', {
                            ...scope,
                            criteriaId: data.criteriaId,
                            head: side.head,
                          })
                        }
                      >
                        {side.proof ? 'Run check again' : 'Run shared check'}
                      </button>
                    )}
                    {open && comparable && side.proof?.outcome === 'passed' && (
                      <button
                        className="primary"
                        aria-pressed={pick === index}
                        disabled={!!busy}
                        onClick={() => {
                          setReason('');
                          setPick(index);
                        }}
                      >
                        Carry this forward
                      </button>
                    )}
                    {side.sessionId && (
                      <button
                        className="quiet-button"
                        onClick={() =>
                          openSession(
                            side.sessionId!,
                            side.turnId,
                            side.head || side.state === 'prepareCommit' ? 'workspace' : undefined,
                          )
                        }
                      >
                        {side.head || side.state === 'prepareCommit'
                          ? 'Open worktree'
                          : 'Open session'}
                      </button>
                    )}
                  </div>
                  {side.brief.length > 160 || side.brief.includes('\n') ? (
                    <details>
                      <summary>Approach brief</summary>
                      <p className="alternative-brief">{side.brief}</p>
                    </details>
                  ) : (
                    <p className="alternative-brief">{side.brief}</p>
                  )}
                  {!!side.head && (
                    <details>
                      <summary>
                        Changes · <code>{side.head.slice(0, 12)}</code>
                      </summary>
                      {side.stat && <pre>{side.stat}</pre>}
                      {side.diff ? (
                        <pre>{side.diff}</pre>
                      ) : (
                        <p className="muted">Open the worktree to inspect the full changes.</p>
                      )}
                    </details>
                  )}
                  {side.check && (
                    <details>
                      <summary>Check output</summary>
                      <pre>
                        {[side.check.stdout, side.check.stderr].filter(Boolean).join('\n') ||
                          'No output.'}
                      </pre>
                    </details>
                  )}
                  {side.review && (
                    <details>
                      <summary>
                        {side.review.current ? 'Review note' : 'Review note from an earlier commit'}
                      </summary>
                      <p>{side.review.note}</p>
                    </details>
                  )}
                  {open && side.head && noting === index && (
                    <form
                      className="alternative-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        const form = new FormData(e.currentTarget);
                        void act(
                          'alternativeReview',
                          { ...scope, head: side.head, note: form.get('note') },
                          undefined,
                          () => setNoting(undefined),
                        );
                      }}
                    >
                      <label>
                        Review note
                        <textarea
                          readOnly={!!busy}
                          name="note"
                          required
                          maxLength={1600}
                          rows={3}
                        />
                      </label>
                      <div className="mission-actions">
                        <button
                          type="button"
                          className="quiet-button"
                          disabled={!!busy}
                          onClick={() => setNoting(undefined)}
                        >
                          Cancel
                        </button>
                        <button className="primary" disabled={!!busy}>
                          {busy === 'alternativeReview'
                            ? 'Saving review note…'
                            : 'Save review note'}
                        </button>
                      </div>
                    </form>
                  )}
                  {open && side.sessionId && (side.head || side.state === 'stopped') && (
                    <details>
                      <summary>More actions</summary>
                      <div className="mission-actions">
                        {side.head && (
                          <button
                            disabled={!!busy}
                            className="quiet-button"
                            onClick={() => setNoting(index)}
                          >
                            Add review note
                          </button>
                        )}
                        {side.head && comparable && (
                          <button
                            className="quiet-button"
                            disabled={!!busy}
                            onClick={() =>
                              void act('alternativeCheck', {
                                ...scope,
                                criteriaId: data.criteriaId,
                                head: side.head,
                              })
                            }
                          >
                            Run check again
                          </button>
                        )}
                        <button
                          className="quiet-button"
                          disabled={!!busy || !canStart}
                          onClick={() => void act('alternativeRerun', scope)}
                        >
                          Prepare a fresh Muse turn
                        </button>
                      </div>
                    </details>
                  )}
                </section>
              );
            })}
          </div>
          {open && (
            <div className="alternative-decision">
              {selected && comparable && selected.proof?.outcome === 'passed' ? (
                <form
                  className="alternative-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void act(
                      'alternativeChoose',
                      {
                        approach: pick,
                        sessionId: selected.sessionId,
                        proofs: sides.map((side) => side.proof),
                        reason,
                      },
                      undefined,
                      () => setPick(undefined),
                    );
                  }}
                >
                  <h4 ref={decision} tabIndex={-1}>
                    Carry forward {selected.name}
                  </h4>
                  <p>Use this result as mission evidence. Both worktrees remain available.</p>
                  <label>
                    Why this approach?
                    <textarea
                      name="reason"
                      required
                      maxLength={1200}
                      rows={3}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                  <div className="mission-actions">
                    <button
                      type="button"
                      className="quiet-button"
                      onClick={() => setPick(undefined)}
                    >
                      Cancel
                    </button>
                    <button className="primary" disabled={!!busy || !reason.trim()}>
                      Record decision
                    </button>
                  </div>
                </form>
              ) : (
                <footer className="alternative-header">
                  <p className="muted">
                    {comparable
                      ? passing
                        ? 'Carry forward a passing approach, or leave the decision open.'
                        : 'Both checks failed. Revise an approach or leave the decision open.'
                      : 'Run the shared check on both commits to compare their results.'}
                  </p>
                  <button
                    className="quiet-button"
                    onClick={() => setClosing(!closing)}
                    aria-expanded={closing}
                  >
                    Close without choosing…
                  </button>
                </footer>
              )}
              {closing && (
                <div className="alternative-form">
                  <p>
                    The comparison and both worktrees stay available. The original mission task can
                    be started separately.
                  </p>
                  <div className="mission-actions">
                    <button className="quiet-button" onClick={() => setClosing(false)}>
                      Keep exploring
                    </button>
                    <button
                      disabled={!!busy}
                      onClick={() =>
                        void act('alternativeClose', {}, undefined, () => setClosing(false))
                      }
                    >
                      Close exploration
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          {data.choice && (
            <div className="alternative-decision">
              <h4 ref={recordedDecision} tabIndex={-1}>
                {sides[data.choice.approach].name} carried forward
              </h4>
              <p>{data.choice.reason}</p>
            </div>
          )}
          {data.closed && <p className="muted">Closed without choosing an approach.</p>}
        </>
      )}
    </div>
  );
}
