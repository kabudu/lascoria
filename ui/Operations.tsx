import { useEffect, useState, useRef, useMemo } from 'react';
import { request } from './api';
import type { SessionRow, Json } from './types';
import {
  health,
  affected,
  measures,
  reading,
  stamp,
  summary,
  regression,
  type Service,
  type Incident,
  type Point,
} from './operationsModel';
import { Settings, SourceForm, type Monitor } from './operationsSource';
import './operations.css';
type Props = {
  m: Monitor;
  session: SessionRow;
  commands: Json[];
  tasks: Record<string, string>;
  draft: (text: string) => void;
  mission?: (text: string) => void;
  isolate?: (text: string, folder?: string) => void;
  studio?: (path: string, folder?: string, line?: number) => void;
  delivery?: (page: string, folder?: string) => void;
};
function Trace({ s, t }: { s: Service; t: number }) {
  const { points, releases, baseline } = health(s, t);
  if (!points.length) return null;
  const c = s.config,
    top = Math.max(c.limit, ...points.map((p) => p.value), baseline ?? 0) * 1.1;
  const y = (v: number) => 94 - (79 * v) / top;
  const start = points[0].at,
    span = Math.max(1, points.at(-1)!.at - start);
  const x = (n: number) => 6 + (588 * (n - start)) / span;
  return (
    <div className="op-chart">
      <small className="op-scale">{reading(c, top / 1.1)}</small>
      <svg
        viewBox="0 0 600 100"
        role="img"
        aria-label={
          c.name + ' · ' + points.length + ' readings, latest ' + reading(c, points.at(-1)!.value)
        }
      >
        <path d={'M6 ' + y(c.limit) + ' H594'} stroke="var(--muted)" strokeDasharray="4 5" />
        {baseline != null && <path d={'M6 ' + y(baseline) + ' H594'} stroke="var(--success)" />}
        {releases
          .filter((d) => d.at >= start && d.at <= start + span)
          .map((d) => (
            <path key={d.at} stroke="var(--muted)" d={'M' + x(d.at) + ' 16 V94'} />
          ))}
        <polyline
          fill="none"
          stroke="var(--accent)"
          strokeWidth="2.6"
          strokeLinejoin="round"
          points={points.map((p) => [x(p.at), y(p.value)].join(',')).join(' ')}
        />

        <circle cx={x(points.at(-1)!.at)} cy={y(points.at(-1)!.value)} r="4" fill="var(--accent)" />
      </svg>
      <div className="op-row">
        <small>{stamp(start)}</small>
        {span > 1 && <small>{stamp(points.at(-1)!.at)}</small>}
      </div>
    </div>
  );
}
function ServiceMap({
  services,
  t,
  selected,
  pick,
}: {
  services: Service[];
  t: number;
  selected: string;
  pick: (id: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [paths, set] = useState<string[]>([]);
  useEffect(() => {
    const box = ref.current!;
    const draw = () => {
      const nodes = Array.from(box.querySelectorAll('button'));
      const wires = services.flatMap((s, i) =>
        s.config.dependsOn.flatMap((id) => {
          const a = nodes[services.findIndex((r) => r.id === id)],
            b = nodes[i];
          if (!a || !b) return [];
          // Route around intermediate nodes rather than implying a dependency chain.
          const ax = a.offsetLeft + a.offsetWidth / 2,
            bx = b.offsetLeft + b.offsetWidth / 2;
          const ay = a.offsetTop,
            by = b.offsetTop;
          if (ay === by) {
            if (nodes[i - 1] === a) {
              const y = ay + a.offsetHeight / 2;
              return [`M${a.offsetLeft + a.offsetWidth} ${y} H${b.offsetLeft}`];
            }
            return [`M${ax} ${ay} C${ax} ${ay - 20} ${bx} ${by - 20} ${bx} ${by}`];
          }
          const start = ay + a.offsetHeight;
          if (by - start < 40)
            return [`M${ax} ${start} C${ax} ${start + 18} ${bx} ${by - 18} ${bx} ${by}`];
          const y = ay + a.offsetHeight / 2,
            end = by + b.offsetHeight / 2;
          return [
            `M${a.offsetLeft} ${y} H-4 Q-10 ${y} -10 ${y + 8} V${end - 8} Q-10 ${end} -4 ${end} H${b.offsetLeft}`,
          ];
        }),
      );
      set(wires);
    };
    const obs = new ResizeObserver(draw);
    obs.observe(box);
    box.querySelectorAll('button').forEach((b) => obs.observe(b));
    return () => obs.disconnect();
  }, [services]);
  return (
    <div className="op-map" ref={ref}>
      <svg aria-hidden="true">
        <defs>
          <marker id="ops-flow" markerWidth="7" markerHeight="7" refX="7" refY="3.5" orient="auto">
            <path d="M0 0L7 3.5L0 7Z" fill="var(--muted)" />
          </marker>
        </defs>
        {paths.map((d, i) => (
          <path key={i} markerEnd="url(#ops-flow)" d={d} stroke="var(--muted)" fill="none" />
        ))}
      </svg>
      {services.map((s) => {
        const h = health(s, t),
          c = s.config;
        return (
          <button key={s.id} aria-pressed={s.id === selected} onClick={() => pick(s.id)}>
            <strong>{c.name}</strong>
            <small>
              {measures[c.metric][0]} · {h.last ? reading(c, h.last.value) : 'No reading'}
            </small>
            <span className={h.priority ? 'op-warning' : ''}>{h.label}</span>
          </button>
        );
      })}
    </div>
  );
}
export function Operations(props: Props) {
  const { session, m } = props,
    { data, time, busy, error, run } = m;
  const [clear, confirmClear] = useState(false);
  const [choose, pick] = useState(''),
    [adding, add] = useState(false),
    [cursor, seek] = useState<number>(),
    [playing, play] = useState(false);
  const services = data?.services ?? [];
  const states = useMemo(
    () => services.map((s) => health(s, cursor ?? time)),
    [services, cursor, time],
  );
  const s =
    services.find((s) => s.id === choose) ??
    services[
      states.reduce((best, h, index) => (h.priority > states[best].priority ? index : best), 0)
    ];

  const times = useMemo(
    () =>
      Array.from(
        new Set(services.flatMap((s) => [...s.points, ...s.deployments].map((p) => p.at))),
      ).sort((a, b) => a - b),
    [services],
  );
  const index = cursor == null ? times.length - 1 : times.indexOf(cursor);
  useEffect(() => {
    if (!playing) return;
    if (index < 0 || index >= times.length - 1) {
      play(false);
      return;
    }
    const timer = setTimeout(() => seek(times[index + 1]), 950);
    return () => clearTimeout(timer);
  }, [playing, index, times[index + 1]]);
  const t = cursor ?? time,
    live = cursor == null;
  useEffect(() => {
    if (cursor != null && index < 0) {
      seek(undefined);
      play(false);
    }
  }, [index, cursor]);
  const updates = services
    .flatMap((s, index) =>
      states[index].incidents
        .filter((i) => (i.end ?? i.first.at) > (data?.seen ?? 0))
        .map((i) => ({
          at: i.end ?? i.first.at,
          text: s.config.name + ' · ' + (i.end ? 'back in range' : 'needs attention'),
        })),
    )
    .sort((a, b) => b.at - a.at);
  return (
    <div className="ship operations">
      {live && error && (
        <div role="alert">
          {error} <button onClick={() => void run('read')}>Refresh</button>
        </div>
      )}
      {!data && !error && <p>Reading local measurements…</p>}
      {data?.changed && (
        <p>
          The project folders changed.{' '}
          {clear && <button onClick={() => confirmClear(false)}>Cancel</button>}
          <button onClick={() => (clear ? void run('clear') : confirmClear(true))}>
            {clear
              ? 'Confirm deletion of sources, reports and readings'
              : 'Clear previous sources…'}
          </button>
        </p>
      )}
      {data &&
        !data.changed &&
        (adding ? (
          <SourceForm
            session={session}
            services={services}
            busy={busy}
            cancel={() => add(false)}
            save={async (config) => {
              const r = await run('add', { config });
              if (r) {
                pick(r.services.at(-1)!.id);
                add(false);
              }
            }}
          />
        ) : !s ? (
          <div className="op-empty">
            <h3>How is your project running?</h3>
            <p>
              Track a service, spot a slowdown and trace it back to a change. Start with a local
              file or a read-only monitoring gateway.
            </p>
            <button className="primary" onClick={() => add(true)}>
              Connect a source
            </button>
          </div>
        ) : (
          <>
            <div className="op-row">
              <strong>{live ? 'Service health' : 'Replay · ' + stamp(t)}</strong>
              <div className="op-actions">
                {live && times.length > 1 && (
                  <button
                    disabled={busy}
                    onClick={() => {
                      pick(s.id);
                      seek(times[0]);
                    }}
                  >
                    Replay
                  </button>
                )}
                {live && services.length < 8 && (
                  <button onClick={() => add(true)}>Add source</button>
                )}
                {!live && (
                  <button
                    onClick={() => {
                      play(false);
                      seek(undefined);
                    }}
                  >
                    Return to live
                  </button>
                )}
              </div>
            </div>
            {!live && (
              <div className="op-replay">
                <button
                  onClick={() => {
                    if (index === times.length - 1) seek(times[0]);
                    play(!playing);
                  }}
                >
                  {playing ? 'Pause' : 'Play'}
                </button>
                <input
                  aria-label="Replay time"
                  aria-valuetext={stamp(t)}
                  type="range"
                  min="0"
                  max={times.length - 1}
                  step="1"
                  value={index}
                  onChange={(e) => {
                    play(false);
                    seek(times[+e.target.value]);
                  }}
                />
                <small>
                  {index + 1} / {times.length}
                </small>
              </div>
            )}
            {live && updates.length > 0 && (
              <details>
                <summary className="op-updates">
                  {data.seen ? 'Since your last review' : 'Incident updates'} · {updates.length}
                </summary>
                {updates.map((v, i) => (
                  <small key={i}>
                    {v.text} · {stamp(v.at)}
                  </small>
                ))}
                <div>
                  <button disabled={busy} onClick={() => void run('seen')}>
                    Mark reviewed
                  </button>
                </div>
              </details>
            )}
            {!live && (
              <small className="op-event">
                {states
                  .flatMap((h, index) => {
                    const name = services[index].config.name;
                    if (h.releases.at(-1)?.at === t)
                      return [name + ' · ' + h.releases.at(-1)!.sha.slice(0, 8) + ' verified'];
                    if (h.active?.first.at === t) return [name + ' moved outside budget'];
                    if (h.incidents.at(-1)?.end === t) return [name + ' returned to range'];
                    return [];
                  })
                  .join(' · ') || 'Measurements at this point in time'}
              </small>
            )}
            <ServiceMap services={services} selected={s.id} pick={pick} t={t} />
            <Detail
              key={s.id + String(live)}
              {...props}
              s={s}
              t={t}
              live={live}
              services={services}
            />
          </>
        ))}
    </div>
  );
}
type DetailProps = Props & { s: Service; t: number; live: boolean; services: Service[] };
function Detail(props: DetailProps) {
  const { s, t, live, services, m, session } = props,
    c = s.config,
    h = health(s, t);
  const [chosen, select] = useState<number>();
  const incident = h.incidents.find((i) => i.first.at === chosen) ?? h.incidents.at(-1);
  const deps = services.filter((d) => c.dependsOn.includes(d.id)),
    down = affected(services, s.id);
  const labels = (rows: Service[]) =>
    rows
      .map((d) =>
        [
          d.config.name,
          session.projectContext?.folders.find((f) => f.id === d.config.folderId)?.name,
        ]
          .filter(Boolean)
          .join(' / '),
      )
      .join(', ');
  const events = [
    ...h.releases.map((d) => ({
      at: d.at,
      text:
        (d.mode === 'rollback' ? 'Rollback' : 'Deployment') + ' verified · ' + d.sha.slice(0, 8),
    })),
    ...h.incidents.flatMap((i) => [
      { at: i.first.at, start: true, text: 'Outside budget · ' + reading(c, i.first.value) },
      ...(i.end ? [{ at: i.end, text: i.verified ? 'Recovery verified' : 'Back in range' }] : []),
    ]),
  ].sort((a, b) => b.at - a.at);
  return (
    <>
      <div className="op-row">
        <div>
          <h3>
            {c.name} · {measures[c.metric][0]}
          </h3>
          <small className="op-key">
            <span>
              {c.metric === 'throughput' ? 'Minimum' : 'Threshold'} {reading(c, c.limit)}
            </span>
            {h.baseline != null && (
              <span className="op-base">Baseline {reading(c, h.baseline)}</span>
            )}
            <span>{c.change}% change</span>
          </small>
        </div>
        {live && (
          <button
            className={h.last ? '' : 'primary'}
            disabled={m.busy}
            onClick={() => void m.run('sample', { id: s.id })}
          >
            {m.busy ? 'Checking…' : 'Check now'}
          </button>
        )}
      </div>
      {live && s.failures > 0 && (
        <p role="alert">
          No fresh reading. Check the source, timestamps and format. Previous readings are
          preserved.
        </p>
      )}
      <Trace s={s} t={t} />
      {h.points.length > 1 &&
        h.releases.some((r) => r.at >= h.points[0].at && r.at <= h.last!.at) && (
          <small>Vertical lines mark verified deployments.</small>
        )}
      {!!deps.length && <small>Depends on {labels(deps)}</small>}
      {!!down.length && <small>Could affect {labels(down)}</small>}
      {incident && (
        <Investigation
          key={incident.first.at}
          {...props}
          i={incident}
          down={labels(down)}
          prior={h.incidents.filter((i) => i.first.at < incident.first.at).length}
        />
      )}
      {events.length > 0 && (
        <details>
          <summary>Timeline · {events.length}</summary>
          {events.map((ev, k) => (
            <div key={k} className="op-row">
              <small>{stamp(ev.at)}</small>
              {live && 'start' in ev ? (
                <button
                  aria-pressed={incident?.first.at === ev.at}
                  onClick={() => {
                    select(ev.at);
                    requestAnimationFrame(() =>
                      document.querySelector<HTMLElement>('.op-incident')?.focus(),
                    );
                  }}
                >
                  {ev.text}
                </button>
              ) : (
                ev.text
              )}
            </div>
          ))}
        </details>
      )}
      {live && <Settings s={s} m={m} />}
    </>
  );
}
function Investigation({
  s,
  i,
  down,
  prior,
  t,
  live,
  m,
  session,
  commands,
  tasks,
  studio,
  draft,
  delivery,
  isolate,
  mission,
}: DetailProps & { i: Incident; down: string; prior: number }) {
  const c = s.config,
    folder = c.folderId ?? undefined;
  const [comparison, compare] = useState<string[]>(),
    [source, set] = useState<Json>(),
    [note, say] = useState(''),
    [lesson, edit] = useState(''),
    [busy, wait] = useState(false);
  const [report, write] = useState(s.reports.find((r) => r.at === i.first.at)?.text ?? '');
  const [withPath, path] = useState(false),
    [withTest, test] = useState(false);
  const params = {
    sessionId: session.id,
    folderId: folder,
    projectRevision: session.projectContext?.revision,
  };
  const release = s.deployments.findLast(
    (d) => d.at <= i.first.at && i.first.at - d.at <= 86400000,
  );
  const match = release && i.first.sha === release.sha;
  const previous =
    release && s.deployments.findLast((d) => d.at < release.at && d.sha !== release.sha);
  const severity = i.critical ? 'Critical' : 'Warning';
  const text = summary(c, i);
  const brief = [
    'Investigate in isolation. Reproduce the symptom and add a regression test. Compare a forward fix with rollback. Do not deploy.',
    text,
    withPath &&
      c.component &&
      'Source: ' + c.component + (i.first.line ? ' line ' + i.first.line : ''),
    withTest && regression(c, i),
  ]
    .filter(Boolean)
    .join('\n');
  const preview = async () => {
    wait(true);
    say('');
    compare(undefined);
    try {
      const base = release?.sha ?? i.first.sha;
      if (!base) throw Error();
      const describe = async (label: string, to: string, from = base) => {
        const r = await request('workspace/ship', { ...params, action: 'compare', from, to });
        const files: string[] = r.files;
        return (
          label +
          ' · ' +
          r.to.slice(0, 8) +
          ' · ' +
          files.length +
          ' files' +
          (files.includes(c.component) ? ' including ' + c.component : '') +
          (r.overlap?.length ? ' · ' + r.overlap.length + ' overlapping' : '')
        );
      };
      compare([
        await describe('Current commit', 'HEAD'),
        ...(previous ? [await describe('From current commit back to', previous.sha, 'HEAD')] : []),
      ]);
    } catch {
      say('The relevant revisions must be available locally. Check Delivery.');
    } finally {
      wait(false);
    }
  };
  const inspect = async () => {
    wait(true);
    say('');
    try {
      const trace = await request('workspace/operations', {
        ...params,
        folderId: session.projectContext?.folders[0]?.id,
        id: s.id,
        revision: m.data!.revision,
        action: 'evidence',
        at: i.first.at,
      });
      const map = await request('workspace/ship', { ...params, action: 'map' }).catch(
        () => undefined,
      );
      const memory = await request('architecture/memory', params).catch(() => undefined);
      set({
        ...trace,
        notes: map?.notes ?? [],
        decision: memory?.decisions?.find((d: Json) => d.path === c.component)?.note,
      });
    } catch {
      say('Could not read that revision. Refresh and check the local history.');
    } finally {
      wait(false);
    }
  };
  const save = async () => {
    wait(true);
    say('');
    try {
      const memory = await request('architecture/memory', params);
      if (memory.decisions.some((d: Json) => d.path === c.component)) {
        say('This file already has a decision. Review it in Architecture.');
        return;
      }
      await request('architecture/save', {
        ...params,
        ...memory,
        decisions: [...memory.decisions, { path: c.component, note: lesson.trim() }],
      });
      say('Decision saved in Architecture.');
      edit('');
    } catch {
      say('Check the source path and refresh before saving.');
    } finally {
      wait(false);
    }
  };
  return (
    <article tabIndex={-1} className="op-incident">
      <div className="op-row">
        <h3>
          {i.end
            ? i.verified
              ? 'Recovery verified'
              : 'Back in range'
            : i.normal
              ? 'Checking recovery'
              : severity + ' · ' + (c.metric === 'throughput' ? 'Below target' : 'Above budget')}
        </h3>
        <small>{stamp(i.first.at)}</small>
      </div>
      <p>
        {c.metric === 'throughput' ? 'Low' : 'Peak'} {reading(c, i.worst.value)}
        {i.baseline != null
          ? ' against ' + reading(c, i.baseline)
          : ' · Too little history for a baseline'}
        .
        {prior > 0
          ? ' ' +
            prior +
            ' earlier ' +
            (prior === 1 ? 'incident' : 'incidents') +
            ' on this measurement.'
          : ''}
      </p>
      <small>
        {i.verified
          ? 'Two readings within budget after ' + i.verified.sha.slice(0, 8) + '.'
          : i.end
            ? 'Two readings within budget. No confirmed link to a fix.'
            : release
              ? (match ? 'Revision matches' : 'Possible link') +
                ' · ' +
                release.sha.slice(0, 8) +
                ' verified ' +
                stamp(release.at) +
                '. Check traffic and dependencies too.'
              : 'No verified deployment in the previous day. Check demand and upstream services.'}
      </small>
      {live && (
        <>
          <details>
            <summary>Investigate &amp; reproduce</summary>
            {c.component && (
              <>
                <div className="op-actions">
                  <button disabled={busy} onClick={inspect}>
                    Trace source
                  </button>
                  {studio && (
                    <button onClick={() => studio(c.component, folder, i.first.line)}>
                      Open current file
                    </button>
                  )}
                </div>
                <small>
                  {c.component}
                  {i.first.line ? ' · line ' + i.first.line : ''}
                </small>
              </>
            )}
            {source && (
              <>
                {source.decision && <p>Project decision · {source.decision}</p>}
                {source.frame ? (
                  <pre tabIndex={0}>
                    {source.frame.sha.slice(0, 8)} · {source.frame.line} {source.frame.text}
                  </pre>
                ) : (
                  <small>No matching frame in local history.</small>
                )}
                {source.changes.map((v: Point) => {
                  const task = source.notes.find(
                    (n: Json) => n.to === v.sha && n.path === c.component && tasks[n.task],
                  )?.task;
                  const receipt = commands.find(
                    (r) =>
                      r.sessionId === session.id &&
                      r.status === 'applied' &&
                      r.result?.head === v.sha &&
                      (r.operation === 'workspace/commit' || r.params?.action === 'commit'),
                  );
                  return (
                    <small key={v.sha}>
                      {stamp(v.at)} · {v.sha!.slice(0, 8)}{' '}
                      {task
                        ? '· ' + tasks[task]
                        : receipt
                          ? '· ' + (tasks[receipt.params?.task] || 'Session commit')
                          : ''}
                    </small>
                  );
                })}
              </>
            )}
            <small>Review what goes into your draft. No logs or source text are included.</small>
            {c.component && (
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={withPath}
                  onChange={(e) => path(e.target.checked)}
                />
                <span>Include source location</span>
              </label>
            )}
            <label className="toggle-switch">
              <input
                type="checkbox"
                role="switch"
                checked={withTest}
                onChange={(e) => test(e.target.checked)}
              />
              <span>Include failing test fixture</span>
            </label>
            <pre tabIndex={0}>{brief}</pre>
            <div className="op-actions">
              {isolate && (
                <button className="primary" onClick={() => isolate(brief, folder)}>
                  Reproduce in isolation
                </button>
              )}
              {mission && <button onClick={() => mission(brief)}>Plan investigation</button>}
              <button onClick={() => draft(brief)}>Add to draft</button>
            </div>
          </details>
          {delivery && (
            <details>
              <summary>Compare fixes &amp; rehearse</summary>
              <p>Forward fix · Keep later changes. Recheck {down || c.name} before rollout.</p>
              <p>
                Rollback ·{' '}
                {previous
                  ? 'Review changes since ' +
                    previous.sha.slice(0, 8) +
                    ' and check migration compatibility.'
                  : 'No earlier verified target in this history. Check Delivery before reverting.'}
              </p>
              <div className="op-actions">
                {(release || i.first.sha) && (
                  <button disabled={busy} onClick={preview}>
                    Compare impact
                  </button>
                )}
                <button onClick={() => delivery('Review', folder)}>Review changes</button>
                <button onClick={() => delivery('Deploy', folder)}>Open rehearsal</button>
              </div>
              <small>
                {comparison?.map((line) => (
                  <span key={line}>
                    {line}
                    <br />
                  </span>
                ))}
                Delivery requires a separate review. After verification, check for two fresh
                readings within budget.
              </small>
            </details>
          )}
          <details>
            <summary>Report &amp; lessons</summary>
            <label>
              Incident report
              <textarea
                rows={5}
                value={report}
                maxLength={1000}
                placeholder="What happened, what changed and what to check next"
                onChange={(e) => write(e.target.value)}
              />
            </label>
            <div className="op-actions">
              <button onClick={() => write(text)}>Use summary</button>
              <button
                disabled={m.busy}
                onClick={async () => {
                  say('');
                  if (await m.run('report', { id: s.id, at: i.first.at, text: report }))
                    say(report ? 'Report saved locally.' : 'Report cleared.');
                }}
              >
                Save report
              </button>
            </div>
            {c.component && (
              <>
                <label>
                  Project decision for {c.component}
                  <textarea value={lesson} maxLength={500} onChange={(e) => edit(e.target.value)} />
                </label>
                <small>Decisions stay in Architecture after readings expire.</small>
                <div>
                  <button disabled={!lesson.trim() || busy} onClick={save}>
                    Save decision
                  </button>
                </div>
              </>
            )}
          </details>
          <p role="status">{note}</p>
        </>
      )}
    </article>
  );
}
