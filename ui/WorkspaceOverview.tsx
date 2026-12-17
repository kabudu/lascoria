import { useEffect, useRef, useState } from 'react';
import type { SessionRow } from './types';
import { request } from './api';
import { tasks, type AttentionItem } from './model';
import './overview.css';

type Project = { id: string; name: string; revision: number };
type Member = { project: string; revision: number; after: string[] };
type Outcome = {
  revision: number;
  title: string;
  members: Member[];
  parallel: number;
  tokens: number;
  launches: number;
};
type Snapshot = {
  outcome: Outcome;
  trace?: { project: string; tasks: number; receipts: string[]; dependants: string[] }[];
  usage: null | { active: number; launches: number; tokens: number; unknown: boolean };
};
type Props = {
  rows: SessionRow[];
  waiting: AttentionItem[];
  name: (row: SessionRow) => string;
  source: (id: string) => void;
  visit: (id: string, task?: string) => void;
  mission: (id: string) => void;
  attend: (entry: AttentionItem) => void;
};
export function WorkspaceOverview({ rows, waiting, name, visit, mission, attend, source }: Props) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [snapshot, set] = useState<Snapshot>();
  const [editing, edit] = useState<Outcome>();
  const [error, fail] = useState('');
  const [busy, wait] = useState(false);
  const [confirm, ask] = useState<'save' | 'clear'>();
  const [attempt, retry] = useState(0);
  const [expanded, expand] = useState('');
  const [project, zoom] = useState<string>();
  const wheelAt = useRef(-Infinity);
  const zoomOut = () => {
    if (expanded) expand('');
    else zoom(undefined);
  };
  const surface = useRef<HTMLElement>(null);
  const inEditor = !!editing;
  useEffect(() => {
    const el = surface.current;
    if (!el) return;
    el.scrollTop = 0;
    if (inEditor) el.querySelector('input')?.focus({ preventScroll: true });
    else el.focus({ preventScroll: true });
  }, [inEditor, project]);
  const [ignored, skip] = useState<string[]>([]);
  useEffect(() => {
    if (inEditor) return;
    let active = true;
    let timer: number | undefined;
    let version = 0;
    const load = async () => {
      const current = ++version;
      try {
        const [result, available] = await Promise.all([
          request<Snapshot>('workspace/outcome', { action: 'read' }),
          request<{ projects: Project[] }>('project/list'),
        ]);
        if (active && current === version) {
          set(result);
          setProjects(available.projects);
          fail('');
        }
      } catch {
        if (active && current === version) fail('Could not load project details. Try refreshing.');
      }
    };
    void load();
    const refresh = () => {
      if (active && timer === undefined)
        timer = window.setTimeout(() => {
          timer = undefined;
          void load();
        }, 250);
    };
    window.addEventListener('mission-progress', refresh);
    window.addEventListener('mission-sample', refresh);
    return () => {
      active = false;
      window.clearTimeout(timer);
      window.removeEventListener('mission-progress', refresh);
      window.removeEventListener('mission-sample', refresh);
    };
  }, [attempt, inEditor]);
  const all = rows.filter((r) => r.lifecycle !== 'archived' && !r.workspaceDiscarded);
  const groups = new Map<string, SessionRow[]>();
  for (const row of all) {
    const id = row.projectContext?.id ?? '';
    const list = groups.get(id) ?? [];
    list.push(row);
    groups.set(id, list);
  }
  const focused = project !== undefined && groups.has(project);
  const selected = focused && groups.get(project)?.find((row) => row.id === expanded);
  const title = (id: string) =>
    projects.find((p) => p.id === id)?.name ??
    groups.get(id)?.[0]?.projectContext?.name ??
    (id ? 'Unavailable project' : 'Standalone sessions');
  const pending = waiting.filter(
    (item) => all.some((r) => r.id === item.sessionId) && item.kind !== 'review',
  );
  const key = (i: AttentionItem) => JSON.stringify([i.sessionId, i.kind, i.id]);
  const top = pending.find((i) => !ignored.includes(key(i)));
  const trace = snapshot?.trace?.filter((t) => t.dependants.length) ?? [];
  const blocker = trace.find((t) => !t.tasks || t.receipts.length < t.tasks);
  const plan = snapshot?.outcome;
  const update = (patch: Partial<Outcome>) => {
    edit((old) => old && { ...old, ...patch });
    ask(undefined);
  };
  const save = async () => {
    if (!editing || !confirm || busy) return;
    wait(true);
    fail('');
    try {
      const result = await request<Snapshot>('workspace/outcome', {
        action: confirm,
        revision: editing.revision,
        outcome: editing,
        confirm: true,
      });
      set(result);
      edit(undefined);
      ask(undefined);
      retry((n) => n + 1);
    } catch (e) {
      fail(String(e).slice(0, 240));
      ask(undefined);
    } finally {
      wait(false);
    }
  };
  const memberIds = editing?.members.map((m) => m.project) ?? [];
  const named = (entry: AttentionItem) => name(all.find((r) => r.id === entry.sessionId)!);
  return (
    <section className="overview" tabIndex={-1} ref={surface} aria-label="Project groups">
      {error && (
        <p role="alert">
          {error} <button onClick={() => retry((n) => n + 1)}>Refresh</button>
        </p>
      )}
      {editing ? (
        <fieldset disabled={busy}>
          <legend>Coordinate project missions</legend>
          <p>
            Each mission keeps its own permissions. A dependent mission waits for accepted work in
            its prerequisites. No project files or prompts are shared.
          </p>
          <label>
            Shared outcome
            <input
              value={editing.title}
              maxLength={160}
              placeholder="What should these projects deliver together?"
              onChange={(e) => update({ title: e.target.value })}
            />
          </label>
          <strong>Link two to six projects</strong>
          {projects.map((p) => {
            const member = editing.members.find((m) => m.project === p.id);
            return (
              <section key={p.id}>
                <label className="toggle-switch">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={!!member}
                    disabled={!member && memberIds.length >= 6}
                    onChange={(event) =>
                      update({
                        members: event.target.checked
                          ? [...editing.members, { project: p.id, revision: p.revision, after: [] }]
                          : editing.members
                              .filter((m) => m.project !== p.id)
                              .map((m) => ({ ...m, after: m.after.filter((id) => id !== p.id) })),
                      })
                    }
                  />
                  <span>{p.name}</span>
                </label>
                {member && memberIds.length > 1 && (
                  <div role="group" aria-label={p.name + ' prerequisites'} className="ov-row">
                    <small>Wait for</small>
                    {memberIds
                      .filter((id) => id !== p.id)
                      .map((id) => (
                        <button
                          key={id}
                          aria-pressed={member.after.includes(id)}
                          onClick={() =>
                            update({
                              members: editing.members.map((m) =>
                                m !== member
                                  ? m
                                  : {
                                      ...m,
                                      after: m.after.includes(id)
                                        ? m.after.filter((v) => v !== id)
                                        : [...m.after, id],
                                    },
                              ),
                            })
                          }
                        >
                          {title(id)}
                        </button>
                      ))}
                  </div>
                )}
              </section>
            );
          })}
          <div className="ov-limits">
            {(
              [
                ['parallel', 'At once', 4],
                ['launches', 'Total starts', 96],
                ['tokens', 'Tokens', 100000000],
              ] as const
            ).map(([key, label, max]) => (
              <label key={key}>
                {label}
                <input
                  type="number"
                  min={1}
                  max={max}
                  value={editing[key] || ''}
                  onChange={(e) => update({ [key]: Number(e.target.value) })}
                />
              </label>
            ))}
          </div>
          <small>
            Limits apply to linked mission task starts. A turn in progress may exceed the token
            limit. Missing usage pauses new starts.
          </small>
          {confirm ? (
            <section>
              <strong>
                {confirm === 'clear' ? 'Unlink these missions?' : 'Reset the shared counters?'}
              </strong>
              <p>
                Pause linked missions first. Individual project limits and existing work stay in
                place.
              </p>
              <div className="ov-row">
                <button className="primary" onClick={() => void save()}>
                  {confirm === 'clear' ? 'Unlink missions' : 'Confirm and save'}
                </button>
                <button onClick={() => ask(undefined)}>Go back</button>
              </div>
            </section>
          ) : (
            <div className="ov-row">
              <button
                className="primary"
                disabled={
                  !editing.title.trim() ||
                  memberIds.length < 2 ||
                  !Number.isSafeInteger(editing.tokens) ||
                  editing.tokens < 1 ||
                  editing.tokens > 100000000 ||
                  !Number.isSafeInteger(editing.parallel) ||
                  editing.parallel < 1 ||
                  editing.parallel > 4 ||
                  !Number.isSafeInteger(editing.launches) ||
                  editing.launches < 1 ||
                  editing.launches > 96
                }
                onClick={() => ask('save')}
              >
                Review limits
              </button>
              <button
                onClick={() => {
                  edit(undefined);
                  fail('');
                }}
              >
                Cancel
              </button>
              {!!plan?.members.length && <button onClick={() => ask('clear')}>Unlink…</button>}
            </div>
          )}
        </fieldset>
      ) : (
        <>
          {!focused && (
            <>
              {top && (
                <section className="ov-next">
                  <small>Next up · {named(top)}</small>
                  <strong>{top.label}</strong>
                  <p>
                    {top.kind === 'question' || top.kind === 'approval'
                      ? 'Muse is waiting for your response.'
                      : top.kind === 'failure'
                        ? 'This task failed. Inspect the last attempt before retrying.'
                        : 'Check this interruption before continuing the work.'}
                  </p>
                  <div className="ov-row">
                    <button className="primary" onClick={() => attend(top)}>
                      Take me there
                    </button>
                    <button onClick={() => skip((old) => [...old, key(top)])}>Later</button>
                  </div>
                </section>
              )}
              {!top && blocker && (
                <section className="ov-next">
                  <small>Waiting for {title(blocker.project)}</small>
                  <strong>{blocker.dependants.map(title).join(', ')} depends on this work</strong>
                  <div className="ov-row">
                    <button className="primary" onClick={() => mission(blocker.project)}>
                      Review prerequisite
                    </button>
                  </div>
                </section>
              )}
              {pending.length > 0 && (
                <details>
                  <summary>Needs attention · {pending.length}</summary>
                  {pending.map((i) => (
                    <button key={key(i)} onClick={() => attend(i)}>
                      {named(i)} · {i.label}
                    </button>
                  ))}
                </details>
              )}
              {plan && (
                <div className="ov-row">
                  <strong>{plan.title || 'Projects'}</strong>
                  {(projects.length >= 2 || !!plan.members.length) && (
                    <button
                      onClick={() =>
                        edit({
                          ...plan,
                          members: plan.members.flatMap((m) => {
                            const p = projects.find((proj) => proj.id === m.project);
                            return p
                              ? [
                                  {
                                    ...m,
                                    revision: p.revision,
                                    after: m.after.filter((id) =>
                                      projects.some((proj) => proj.id === id),
                                    ),
                                  },
                                ]
                              : [];
                          }),
                        })
                      }
                    >
                      {plan.members.length ? 'Edit outcome' : 'Link missions…'}
                    </button>
                  )}
                </div>
              )}
              {plan && plan.members.length > 0 && (
                <section>
                  {snapshot.usage ? (
                    <small>
                      {snapshot.usage.active}/{plan.parallel} running · {snapshot.usage.launches}/
                      {plan.launches} starts · {snapshot.usage.tokens.toLocaleString()}/
                      {plan.tokens.toLocaleString()} tokens{' '}
                      {snapshot.usage.unknown ? ' · Usage pending' : ''}
                    </small>
                  ) : (
                    <p role="alert">
                      A linked project changed. Review the links before starting more work.
                    </p>
                  )}
                  {!!trace.length && (
                    <details>
                      <summary>Trace impact</summary>
                      <small>
                        Recorded approvals are rechecked against the files before launch.
                      </small>
                      {trace.map((t) => (
                        <button key={t.project} onClick={() => mission(t.project)}>
                          <strong>
                            {title(t.project)} → {t.dependants.map(title).join(', ')}
                          </strong>
                          <small>
                            {t.tasks
                              ? t.receipts.length + ' of ' + t.tasks + ' accepted'
                              : 'No tasks yet'}
                            {t.receipts.length
                              ? ' · Receipts ' + t.receipts.map((id) => id.slice(0, 8)).join(', ')
                              : ''}
                          </small>
                        </button>
                      ))}
                    </details>
                  )}
                  {plan.members.map((m) => (
                    <div className="ov-row" key={m.project}>
                      <button
                        onClick={() => mission(m.project)}
                        disabled={!projects.some((p) => p.id === m.project)}
                      >
                        {title(m.project)}
                      </button>
                      <small>
                        {m.after.length
                          ? 'Waits for ' + m.after.map(title).join(', ')
                          : 'Independent start'}
                      </small>
                    </div>
                  ))}
                </section>
              )}
              {!groups.size && <p>No open sessions.</p>}
            </>
          )}
          {focused && (
            <nav className="ov-row" aria-label="Workspace levels">
              <button
                onClick={() => {
                  zoom(undefined);
                  expand('');
                }}
              >
                Workspace
              </button>
              <span aria-hidden="true">›</span>
              {selected ? (
                <button onClick={zoomOut}>{title(project)}</button>
              ) : (
                <strong>{title(project)}</strong>
              )}
            </nav>
          )}
          <div className="ov-projects">
            {[...groups]
              .filter(([id]) => !focused || id === project)
              .map(([id, list]) => (
                <section
                  key={id}
                  onWheel={(event) => {
                    if (!(event.ctrlKey || event.metaKey) || !event.deltaY) return;
                    const now = performance.now();
                    if (now - wheelAt.current < 500) return;
                    wheelAt.current = now;
                    if (event.deltaY > 0) {
                      zoomOut();
                      return;
                    }
                    const target = (event.target as HTMLElement).closest<HTMLElement>(
                      '[data-session]',
                    )?.dataset.session;
                    if (!focused) {
                      zoom(id);
                      expand('');
                    } else if (!selected && (target || list.length === 1))
                      expand(target ?? list[0].id);
                    else if (selected) source(selected.id);
                  }}
                >
                  <div className="ov-row">
                    {!focused ? (
                      <button
                        className="ov-focus"
                        aria-label={'Zoom into ' + title(id)}
                        onClick={() => {
                          zoom(id);
                          expand('');
                        }}
                      >
                        {title(id)} <span aria-hidden="true">↗</span>
                      </button>
                    ) : (
                      <button onClick={zoomOut}>Zoom out</button>
                    )}
                    {id && <button onClick={() => mission(id)}>Mission</button>}
                  </div>
                  {list
                    .filter((row) => !selected || row.id === selected.id)
                    .map((row) => {
                      const active = row.state.activeTurnId;
                      const count = pending.filter((i) => i.sessionId === row.id).length;
                      return (
                        <div
                          key={row.id}
                          className="ov-session"
                          data-focused={!!selected}
                          data-session={row.id}
                        >
                          <button onClick={() => visit(row.id)}>
                            <strong>{name(row)}</strong>
                            <small>
                              {count
                                ? count === 1
                                  ? 'Needs attention'
                                  : count + ' need attention'
                                : active
                                  ? 'Working'
                                  : row.lifecycle === 'connected'
                                    ? 'Idle'
                                    : 'Disconnected'}
                            </small>
                          </button>
                          {!selected && (
                            <button
                              aria-label={'Tasks in ' + name(row)}
                              aria-expanded={expanded === row.id}
                              onClick={() => expand(expanded === row.id ? '' : row.id)}
                            >
                              {expanded === row.id ? '−' : '+'}
                            </button>
                          )}
                          {expanded === row.id && (
                            <div>
                              <button onClick={() => source(row.id)}>Explore source ↗</button>
                              {tasks(row, {})
                                .slice(-12)
                                .reverse()
                                .map((t) => (
                                  <button key={t.id} onClick={() => visit(row.id, t.id)}>
                                    {t.label} · {t.status}
                                  </button>
                                ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                </section>
              ))}
          </div>
        </>
      )}
    </section>
  );
}
