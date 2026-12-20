import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { request } from './api';
import { tokenFacts } from './model';
import type { SessionRow, Task } from './types';
import { UsageCalendar } from './UsageCalendar';
import {
  type Entry,
  type HistoryPage,
  type Metric,
  amount,
  media,
  metrics,
  projectKey,
  rank,
  series,
  serialize,
  taskKey,
  total,
} from './usageData';
import {
  type Range,
  type Unit,
  dateText,
  day,
  daysBetween,
  previous,
  preset,
  rangeText,
} from './usageDates';
import './usageInsights.css';

const n = (x: number) => x.toLocaleString();
const compact = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });
const fmt = (x: number) => (x < 10000 ? n(x) : compact.format(x));
const stamp = (t: number) => new Date(t).toLocaleString();

type Scope = {
  project?: string;
  session?: string;
  task?: string;
  model?: string;
  tool?: string;
  mission?: boolean;
};
type View = 'Overview' | 'Explore' | 'Efficiency' | 'History';
type Props = {
  sessions: SessionRow[];
  name: (s: SessionRow) => string;
  nodes: Task[];
  initial?: Scope;
  open: (s: SessionRow, t: string) => void;
  allowance: () => void;
};
type Mission = {
  plan: {
    tasks: { spec: { title: string; sessionId: string; id: string; dependsOn: string[] } }[];
  };
  tasks: { turnId?: string }[];
};
const taskLabel = (e: Entry) =>
  e.kind === 'receipt'
    ? (e.label ?? 'Check')
    : media(e)
      ? 'Muse ' + e.kind + (e.label ? ' · ' + e.label : '')
      : 'Task ' + e.turn.slice(0, 8);
async function historyPage(params: Record<string, unknown>): Promise<HistoryPage> {
  const { records, ...page } = await request<Omit<HistoryPage, 'rows'> & { records: string }>(
    'usage/history',
    params,
  );
  const rows: Entry[] = JSON.parse(records);
  if (!Array.isArray(rows) || rows.length > 512) throw Error('Invalid usage page');
  return { ...page, rows };
}

function List({
  title,
  items,
  label,
  select,
  empty = 'No activity recorded',
}: {
  title: string;
  items: [string, number][];
  label?: (id: string) => string;
  select?: (id: string) => void;
  empty?: string;
}) {
  const [limit, set] = useState(5);
  useEffect(() => set(5), [title, items[0]?.[0]]);
  return (
    <section className="u-card">
      <h3>{title}</h3>
      {items.length === 0 && <p>{empty}</p>}
      {items.slice(0, limit).map(([id, count]) => {
        const content = (
          <>
            <span>{label?.(id) ?? id}</span>
            <strong>{n(count)}</strong>
            <i>
              <b style={{ width: (100 * count) / (items[0][1] || 1) + '%' }} />
            </i>
          </>
        );
        return select ? (
          <button key={id} className="u-rank" onClick={() => select(id)}>
            {content}
          </button>
        ) : (
          <div className="u-rank" key={id}>
            {content}
          </div>
        );
      })}
      {items.length > limit && <button onClick={() => set(limit + 20)}>Show more</button>}
    </section>
  );
}
// Keep each chart a single tab stop. The data table also provides full-size
// controls for periods too dense to pick precisely on a touch screen.
function chartKeys(event: React.KeyboardEvent<HTMLButtonElement>, index: number, step: number) {
  const buttons = event.currentTarget.parentElement?.querySelectorAll('button');
  if (!buttons) return;
  const target: Record<string, number> = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    ArrowUp: index - step,
    ArrowDown: index + step,
    Home: 0,
    End: buttons.length - 1,
  };
  if (!Object.hasOwn(target, event.key)) return;
  event.preventDefault();
  buttons[Math.min(buttons.length - 1, Math.max(0, target[event.key]))].focus();
}
function Timeline({
  rows,
  prior,
  metric,
  setMetric,
  range,
  now,
  compare,
  select,
}: {
  rows: Entry[];
  prior: Entry[];
  metric: Metric;
  setMetric: (m: Metric) => void;
  range: Range;
  now: number;
  compare: boolean;
  select: (r: Range) => void;
}) {
  const span = Math.max(1, daysBetween(range.start, range.end));
  const [manual, set] = useState<Unit>();
  const units = (['Hour', 'Day', 'Week', 'Month'] as Unit[]).filter((u) =>
    range.name === 'Hour'
      ? u === 'Hour'
      : u === 'Hour'
        ? span <= 3
        : u === 'Day'
          ? span <= 120
          : u === 'Week'
            ? span > 7 && span <= 730
            : span > 28,
  );
  const unit =
    manual && units.includes(manual)
      ? manual
      : span === 1
        ? 'Hour'
        : span <= 60
          ? 'Day'
          : span <= 365
            ? 'Week'
            : 'Month';
  const values = useMemo(() => series(rows, range, unit, metric), [rows, range, unit, metric]);
  const max = Math.max(1, ...values.map((v) => v.n)),
    sum = total(rows, metric),
    base = total(prior, metric);
  const [focused, setFocused] = useState(0);
  const [index, setIndex] = useState<number>();
  const peak = values.findIndex((v) => v.n === max);
  const highlighted = index != null && values[index] ? index : peak;
  const selected = values[highlighted];
  const bucket = (i: number) => ({
    start: values[i].t,
    end: values[i + 1]?.t ?? range.end,
    name: 'Custom',
  });
  const text = (i: number) =>
    unit === 'Hour'
      ? new Date(values[i].t).toLocaleTimeString(undefined, {
          hour: 'numeric',
          minute: '2-digit',
          timeZoneName: 'short',
        })
      : rangeText(bucket(i));
  const full = (i: number) =>
    text(i) +
    ' · ' +
    n(values[i].n) +
    ' ' +
    metric.toLowerCase() +
    (metric === 'Tokens'
      ? ' · ' + n(values[i].n - values[i].output) + ' prompt, ' + n(values[i].output) + ' output'
      : '');
  const drill = (i: number) => select(unit === 'Hour' ? { ...bucket(i), name: 'Hour' } : bucket(i));
  return (
    <section className="u-card u-timeline">
      <div className="u-row">
        <div>
          <small>
            {metric === 'Tokens'
              ? 'Tokens used'
              : metric === 'Media'
                ? 'Files created'
                : 'Tool calls'}
          </small>
          <strong className="u-total">{n(sum)}</strong>
        </div>
        <div className="u-switch">
          {metrics.map((m) => (
            <button
              key={m}
              aria-pressed={metric === m}
              onClick={() => {
                setMetric(m);
                setIndex(undefined);
              }}
            >
              {m}
            </button>
          ))}
        </div>
      </div>
      <div className="u-row">
        <small>
          {range.name === 'All history' || range.name === 'Hour'
            ? 'Observed on this device'
            : compare
              ? (sum >= base ? '+' : '') +
                n(sum - base) +
                (base ? ' (' + Math.round((100 * (sum - base)) / base) + '%)' : '') +
                ' vs ' +
                rangeText({
                  ...previous(range, now),
                  name: 'Custom',
                  end: day(previous(range, now).end - 1, 1),
                }) +
                (range.end > now ? ' through this time' : '')
              : 'Partial history · comparison unavailable'}
        </small>
        <select
          aria-label="Group by"
          value={unit}
          onChange={(e) => {
            set(e.target.value as Unit);
            setIndex(undefined);
          }}
        >
          {units.map((u) => (
            <option key={u}>{u}</option>
          ))}
        </select>
      </div>
      {sum > 0 ? (
        <>
          <div className="u-plot">
            <div className="u-scale" aria-hidden="true">
              {[max, ...(max > 1 ? [max / 2] : []), 0].map((v) => (
                <small key={v}>
                  {v.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 })}
                </small>
              ))}
            </div>
            <div
              className="u-bars"
              role="group"
              aria-label="Usage over time. Use arrow keys to explore."
              onMouseLeave={() => setIndex(undefined)}
            >
              {values.map((v, i) => (
                <button
                  aria-label={full(i)}
                  tabIndex={Math.min(focused, values.length - 1) === i ? 0 : -1}
                  onKeyDown={(e) => chartKeys(e, i, 1)}
                  key={v.t}
                  data-active={i === highlighted}
                  onMouseEnter={() => setIndex(i)}
                  onFocus={() => {
                    setFocused(i);
                    setIndex(i);
                  }}
                  onBlur={() => setIndex(undefined)}
                  onClick={() => drill(i)}
                >
                  <i style={{ minHeight: v.n ? 2 : 0, height: (100 * v.n) / max + '%' }}>
                    <b style={{ height: (100 * v.output) / (v.n || 1) + '%' }} />
                  </i>
                </button>
              ))}
            </div>
          </div>
          <div className="u-row u-axis">
            <small>{unit === 'Hour' ? text(0) : dateText(range.start)}</small>
            {metric === 'Tokens' && (
              <small className="u-key">
                Prompt <span>Output</span>
              </small>
            )}
            <small>
              {unit === 'Hour' ? text(values.length - 1) : dateText(day(range.end, -1))}
            </small>
          </div>
          {selected && (
            <button className="u-note" onClick={() => drill(highlighted)}>
              {index == null ? 'Peak · ' : ''}
              {full(highlighted)} ↗
            </button>
          )}
          <details>
            <summary>View data table</summary>
            <div className="u-table">
              <table>
                <thead>
                  <tr>
                    <th>{unit}</th>
                    <th>{metric}</th>
                    {metric === 'Tokens' && (
                      <>
                        <th>Prompt</th>
                        <th>Output</th>
                      </>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {values.map((v, i) => (
                    <tr key={v.t}>
                      <td>
                        <button onClick={() => drill(i)}>{text(i)}</button>
                      </td>
                      <td>{n(v.n)}</td>
                      {metric === 'Tokens' && (
                        <>
                          <td>{n(v.n - v.output)}</td>
                          <td>{n(v.output)}</td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        </>
      ) : (
        <p className="u-empty">
          No {metric.toLowerCase()} recorded for this selection. Try a wider date range.
        </p>
      )}
    </section>
  );
}

function Efficiency({
  first,
  model,
  rows,
  range,
  select,
}: {
  rows: Entry[];
  range: Range;
  select: (r: Range) => void;
  model: (id: string) => void;
  first: number | null;
}) {
  const [focused, setFocused] = useState(0);
  const calls = rows.filter((r) => r.kind === 'model'),
    tools = rows.filter((r) => r.kind === 'tool'),
    completed = new Set(
      rows.filter((e) => e.kind === 'task' && e.status === 'completed').map(taskKey),
    );
  const reads = calls.filter((e) => e.read != null);
  const sum = (
    list: Entry[],
    field: 'prompt' | 'output' | 'read' | 'write' | 'duration' | 'reasoning',
  ) => list.reduce((a, e) => a + (e[field] ?? 0), 0);
  const breakdown = (field: 'read' | 'write' | 'reasoning' | 'duration', list = calls) => {
    const count = list.filter((e) => e[field] != null).length;
    return count ? n(sum(list, field)) + ' · ' + n(count) + ' of ' + n(list.length) : 'Unavailable';
  };
  const finished = tools.filter((e) => e.status && e.status !== 'inProgress');
  const matched = calls.filter((e) => completed.has(taskKey(e)));
  const count = new Set(matched.map(taskKey)).size;
  const peak = rank(
    calls,
    (e) => String(day(e.at)),
    (e) => amount(e, 'Tokens'),
  )[0];
  const days = series(rows, range, 'Day', 'Tokens');
  const visibleDays = days.slice(-366);
  const max = visibleDays.reduce((m, v) => Math.max(m, v.n), 0);
  const describeDay = (v: (typeof visibleDays)[number]) =>
    dateText(v.t) +
    ' · ' +
    (v.count
      ? n(v.n) + ' tokens'
      : first != null && day(v.t, 1) <= first
        ? 'Before first observation'
        : 'No reading');
  const offset = (new Date(visibleDays[0]?.t ?? range.start).getDay() + 6) % 7;
  const facts = [
    ['Prompt', n(sum(calls, 'prompt'))],
    ['Output', n(sum(calls, 'output'))],
    ['Cache reads', breakdown('read')],
    ['Cache writes', breakdown('write')],
    ['Reasoning', breakdown('reasoning')],
    [
      'Cached prompt share',
      sum(reads, 'prompt')
        ? Math.round((100 * sum(reads, 'read')) / sum(reads, 'prompt')) + '%'
        : 'Unavailable',
    ],
    [
      'Tokens per completed task',
      count
        ? n(Math.round(total(matched, 'Tokens') / count)) +
          ' · ' +
          n(count) +
          (count === 1 ? ' task' : ' tasks')
        : 'Unavailable',
    ],
    ['Scheduled retries', n(rows.filter((e) => e.kind === 'retry').length)],
    [
      'Successful tools',
      n(finished.filter((e) => e.status === 'completed').length) +
        ' of ' +
        n(finished.length) +
        ' finished',
    ],
    ['Tool time (ms)', breakdown('duration', tools)],
    ['Delegations', n(rows.filter((e) => e.kind === 'delegate').length)],
  ];
  return (
    <>
      <section className="u-card u-pattern">
        <h3>Daily patterns</h3>
        {peak && (
          <button
            className="u-note"
            onClick={() => select({ start: +peak[0], end: day(+peak[0], 1), name: 'Custom' })}
          >
            Explore peak · {dateText(+peak[0])} · {n(peak[1])} tokens ↗
          </button>
        )}
        <div className="u-heat" role="group" aria-label="Daily usage. Use arrow keys to explore.">
          {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((d) => (
            <small key={d} aria-hidden="true">
              {d}
            </small>
          ))}
          {visibleDays.map((v, i) => (
            <button
              key={v.t}
              title={describeDay(v)}
              tabIndex={Math.min(focused, visibleDays.length - 1) === i ? 0 : -1}
              onFocus={() => setFocused(i)}
              onKeyDown={(e) => chartKeys(e, i, 7)}
              aria-label={describeDay(v)}
              style={{
                gridColumnStart: i === 0 ? offset + 1 : undefined,
                background: v.count
                  ? 'color-mix(in srgb,var(--accent) ' +
                    (v.n ? 8 + (24 * v.n) / max : 5) +
                    '%,var(--panel))'
                  : undefined,
              }}
              onClick={() => select({ start: day(v.t), end: day(v.t, 1), name: 'Custom' })}
            >
              {new Date(v.t).getDate()}
              {v.n > 0 && <i aria-hidden="true" style={{ width: (90 * v.n) / max + '%' }} />}
            </button>
          ))}
        </div>
        <small>
          {days.length > 366 ? 'Last 366 days. ' : ''}Longer bars show more tokens (0 to {n(max)}).
          Outlined days have no readings.
        </small>
      </section>
      <div className="u-grid">
        <section className="u-card">
          <h3>Token composition</h3>
          <dl>
            {facts.slice(0, 6).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <small>
            Cache and reasoning figures overlap token totals. Coverage shows calls reporting each
            figure.
          </small>
        </section>
        <section className="u-card">
          <h3>Work completed</h3>
          <dl>
            {facts.slice(6).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          <small>
            Task averages include matching calls in this period only. Child summaries are excluded.
          </small>
        </section>
        <List
          title="Requested models · tokens"
          select={model}
          items={rank(
            calls,
            (e) => e.model ?? 'Unknown',
            (e) => amount(e, 'Tokens'),
          )}
        />
        <List
          title="Serving models · tokens"
          items={rank(
            calls,
            (e) => e.serving ?? 'Unknown',
            (e) => amount(e, 'Tokens'),
          )}
        />
        <List
          title="Effort · calls"
          items={rank(
            calls,
            (e) => e.effort ?? 'Unknown',
            () => 1,
          )}
        />
        <List
          title="Tool outcomes"
          items={rank(
            tools,
            (e) => (e.label ?? 'Tool') + ' · ' + (e.status ?? 'Unknown'),
            () => 1,
          )}
        />
        <List
          title="Browser & window checks"
          items={rank(
            rows.filter((e) => e.kind === 'receipt'),
            (e) => (e.label ?? 'Check') + ' · ' + (e.status ?? 'Recorded'),
            () => 1,
          )}
        />
        <List
          title="Approval decisions"
          items={rank(
            rows.filter((e) => e.kind === 'approval'),
            (e) => e.status ?? 'Unknown',
            () => 1,
          )}
        />
        <List
          title="Creative attempts"
          items={rank(
            rows.filter(media),
            (e) =>
              'Muse ' +
              e.kind +
              (e.label ? ' · ' + e.label : '') +
              ' · ' +
              (e.status ?? 'Recorded'),
            () => 1,
          )}
        />
      </div>
    </>
  );
}

export function UsageInsights({ sessions, name, nodes, initial, open, allowance }: Props) {
  const [view, setView] = useState<View>(initial ? 'Explore' : 'Overview');
  const [scope, setScope] = useState<Scope>(initial ?? {}),
    [metric, setMetric] = useState<Metric>('Tokens');
  const [page, setPage] = useState<HistoryPage>(),
    [now, setNow] = useState(Date.now),
    [range, setRange] = useState<Range>();
  const [pending, setPending] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState('');
  const [confirm, ask] = useState<string>(),
    [days, setDays] = useState(0);
  const [mission, setMission] = useState<Mission>(),
    [limit, setLimit] = useState(25);
  const [detail, showDetail] = useState<Entry>();
  const [spatial, setSpatial] = useState(true);
  const [trail, setTrail] = useState<{ scope: Scope; range: Range; view: View; metric: Metric }[]>(
    [],
  );
  const [readCount, setReadCount] = useState(0);
  const generation = useRef(0);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const body = top.current;
    const dialog = body?.closest('dialog');
    if (!body || !dialog) return;
    const update = () =>
      dialog.toggleAttribute(
        'data-more',
        dialog.scrollHeight - dialog.clientHeight - dialog.scrollTop > 2,
      );
    const resize = new ResizeObserver(update);
    resize.observe(body);
    resize.observe(dialog);
    dialog.addEventListener('scroll', update, { passive: true });
    return () => {
      resize.disconnect();
      dialog.removeEventListener('scroll', update);
      dialog.removeAttribute('data-more');
    };
  }, []);
  // Focus the destination after React applies the selection. Focusing the
  // entire panel makes screen readers recite every result on each drill-down.
  const navigating = useRef(false);
  const activeView = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!navigating.current) return;
    navigating.current = false;
    top.current?.closest('dialog')?.scrollTo(0, 0);
    activeView.current?.focus({ preventScroll: true });
  }, [trail]);
  async function load(action = 'read', dates?: Range) {
    const id = ++generation.current;
    showDetail(undefined);
    setReadCount(0);
    setPending(true);
    setError('');
    setNotice('');
    ask(undefined);
    const time = Date.now();
    const requested =
      dates ?? range ?? preset(initial ? 'All history' : 'Last 30 days', time, null);
    const actual =
      requested.name === 'Custom' || requested.name === 'Hour'
        ? requested
        : preset(requested.name, time, page?.first ?? null);
    const bounds =
      actual.name === 'All history'
        ? {}
        : { from: previous(actual, time).start, until: actual.end };
    try {
      const result = await historyPage({
        action,
        byTime: true,
        days,
        confirmed: action === 'clear' || action === 'retention',
        ...bounds,
      });

      while (result.before != null && id === generation.current) {
        const next = await historyPage({
          action: 'read',
          before: result.before,
          byTime: true,
          epoch: result.epoch,
          ...bounds,
        });
        if (
          (next.before != null && next.before === result.before) ||
          result.rows.length + next.rows.length > 100000
        )
          throw Error();
        result.rows.push(...next.rows);
        result.before = next.before;
        if (id === generation.current && result.rows.length % 8192 === 0)
          setReadCount(result.rows.length);
      }
      if (id !== generation.current) return;
      setPage(result);
      setDays(result.days);
      setNow(time);
      setRange(actual.name === 'All history' ? preset(actual.name, time, result.first) : actual);
      if (action === 'clear') {
        setScope({});
        setTrail([]);
        setNotice('Usage history cleared.');
      }
    } catch {
      if (id === generation.current) {
        setPage(undefined);
        setError('Could not read local history. Refresh to try again.');
      }
    } finally {
      if (id === generation.current) setPending(false);
    }
  }
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, []);
  useEffect(() => {
    let current = true;
    setMission(undefined);
    if (scope.project && !scope.project.startsWith('session:'))
      void request<Mission>('mission/get', { projectId: scope.project }).then(
        (m) => {
          if (current && m?.plan?.tasks?.length) setMission(m);
        },
        () => {},
      );
    return () => {
      current = false;
    };
  }, [scope.project]);
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const projects = new Map(
    sessions.flatMap((s) =>
      s.projectContext ? [[s.projectContext.id, s.projectContext.name] as const] : [],
    ),
  );
  const sessionName = (id: string) => {
    const s = byId.get(id);
    return s
      ? name(s) + (s.lifecycle === 'archived' ? ' · archived' : '')
      : 'Session ' + id.slice(0, 8);
  };
  const projectName = (id: string) =>
    id.startsWith('session:')
      ? sessionName(id.slice(8))
      : (projects.get(id) ?? 'Project ' + id.slice(0, 8));
  const missionTasks = new Map<string, string>();
  mission?.plan.tasks.forEach(({ spec }, i) => {
    const turn = mission.tasks[i]?.turnId;
    if (turn && spec.sessionId) missionTasks.set(spec.sessionId + ':' + turn, spec.title);
  });
  const labels = new Map(nodes.filter((t) => !t.item).map((t) => [t.id, t.label]));
  const filtered = useMemo(() => {
    const all = page?.rows ?? [];
    return all.filter(
      (e) =>
        (!scope.project || projectKey(e) === scope.project) &&
        (!scope.session || e.session === scope.session) &&
        (!scope.task || taskKey(e) === scope.task) &&
        (!scope.model || (e.model ?? 'Unknown') === scope.model) &&
        (!scope.tool || (e.kind === 'tool' && e.label === scope.tool)) &&
        (!scope.mission || missionTasks.has(taskKey(e))),
    );
  }, [page, scope, mission]);
  const period = range ?? preset('Last 30 days', now, null);
  const prev = previous(period, now);
  const rows = useMemo(
    () =>
      filtered
        .filter((r) => r.at >= period.start && r.at < period.end && r.at <= now)
        .sort((a, b) => b.at - a.at),
    [filtered, period, now],
  );
  const prior = useMemo(
    () => filtered.filter((r) => r.at >= prev.start && r.at < prev.end),
    [filtered, prev.start, prev.end],
  );
  const groups = useMemo(() => {
    const weight = (r: Entry) => amount(r, metric);
    const work = rank(rows, taskKey, weight).filter(([, v]) => v > 0);
    const representative = new Map(rows.map((e) => [taskKey(e), e]));
    return {
      work,
      representative,
      projects: rank(rows, projectKey, weight),
      sessions: rank(rows, (e) => e.session, weight).filter(([, v]) => v > 0),
      tools: rank(
        rows.filter((e) => e.kind === 'tool'),
        (e) => e.label ?? 'Other tool',
        () => 1,
      ),
    };
  }, [rows, metric]);
  const projectOptions = useMemo(
    () =>
      Array.from(
        new Set(
          (page?.rows ?? [])
            .filter((e) => e.at >= period.start && e.at < period.end)
            .map(projectKey),
        ),
      ),
    [page, period],
  );
  const title = (id: string) =>
    missionTasks.get(id) ?? labels.get(id) ?? taskLabel(groups.representative.get(id)!);
  const select = (next: Scope, target: View = 'Explore', dates?: Range, m = metric) => {
    setTrail((t) => [...t.slice(-19), { scope, view, range: period, metric }]);
    showDetail(undefined);
    setScope(next);
    setView(target);
    setMetric(m);
    setLimit(25);
    if (dates) void load('read', dates);
    navigating.current = true;
  };
  const drill = (r: Range) =>
    select(scope, 'Explore', r, view === 'Efficiency' ? 'Tokens' : metric);
  const go = (id: string) => {
    const e = groups.representative.get(id)!;
    select({ ...scope, project: projectKey(e), session: e.session, task: id });
  };
  const active = scope.task && groups.representative.get(scope.task);
  // Only link an exact session identity. A child summary can describe the same
  // work as a detailed model call, so it never contributes to token totals.
  const delegated = useMemo(() => {
    if (!active || !page) return [];
    const children = new Set(
      nodes
        .filter(
          (t) =>
            t.sessionId === active.session &&
            t.turnId === active.turn &&
            t.childSessionId &&
            t.childSessionId !== active.session,
        )
        .map((t) => t.childSessionId),
    );
    if (!children.size) return [];
    return rank(
      page.rows.filter(
        (r) =>
          children.has(r.session) &&
          r.kind === 'model' &&
          r.at >= period.start &&
          r.at < period.end &&
          r.at <= now,
      ),
      (r) => r.session,
      (r) => amount(r, 'Tokens'),
    );
  }, [active, nodes, page, period, now]);
  const relations = new Map<string, string>();
  if (active) {
    const list = mission?.plan.tasks ?? [];
    const selected = list.find(
      (entry, i) =>
        entry.spec.sessionId === active.session && mission?.tasks[i]?.turnId === active.turn,
    );
    if (selected)
      list.forEach(({ spec }, i) => {
        const turn = mission?.tasks[i]?.turnId;
        if (!spec.sessionId || !turn) return;
        const id = spec.sessionId + ':' + turn;
        if (selected.spec.dependsOn.includes(spec.id)) relations.set(id, 'Depends on');
        if (spec.dependsOn.includes(selected.spec.id)) relations.set(id, 'Needed by');
      });
    for (const node of nodes) {
      if (node.item || !node.parentId) continue;
      if (node.parentId === scope.task) relations.set(node.id, 'Follow-up');
      if (node.id === scope.task) relations.set(node.parentId, 'Source task');
    }
  }
  const owner = active ? byId.get(active.session) : undefined;
  const estimates = scope.session ? tokenFacts(byId.get(scope.session)?.state).session : null;
  const observedSession =
    scope.session &&
    range?.name === 'All history' &&
    !scope.tool &&
    !scope.model &&
    !scope.task &&
    !scope.mission
      ? total(rows, 'Tokens')
      : undefined;
  const canCompare =
    !!page?.first &&
    Math.max(page.first, page.floor ?? 0) <= prev.start &&
    !page.lost &&
    !page.paused;
  async function download(format: string) {
    if (!page) return;
    setNotice('Preparing export…');
    try {
      const contents = serialize(
        rows,
        {
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          start: new Date(period.start).toISOString(),
          endExclusive: new Date(period.end).toISOString(),
          snapshot: new Date(now).toISOString(),
          units: 'UTC milliseconds, tokens, duration in ms',
          coverage: 'Observed only',
          firstObserved: page.first,
          paused: page.paused,
          droppedThisRun: page.lost,
        },
        format,
      );
      setNotice(
        (await invoke<boolean>('export_usage', { format, contents })) ? 'Export saved.' : '',
      );
    } catch {
      setNotice('Could not save. Try a new file name or a shorter range.');
    }
  }
  return (
    <div className="u-body" ref={top}>
      <div className="u-row">
        <nav aria-label="Usage views">
          {(['Overview', 'Explore', 'Efficiency', 'History'] as View[]).map((v) => (
            <button
              key={v}
              ref={view === v ? activeView : null}
              aria-pressed={view === v}
              onClick={() => {
                setView(v);
                ask(undefined);
              }}
            >
              {v}
            </button>
          ))}
        </nav>
        <button
          className="u-refresh"
          aria-label="Refresh usage history"
          disabled={pending}
          onClick={() => void load()}
        >
          <span aria-hidden="true">↻</span>
          <span>Refresh</span>
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {pending && (
        <p role="status">
          Reading local history…{readCount > 0 ? ' ' + n(readCount) + ' observations' : ''}
        </p>
      )}
      {page && !pending && (
        <>
          <div className="u-row u-filters">
            <div className="u-wrap">
              {trail.length > 0 && (
                <button
                  onClick={() => {
                    const prev = trail.at(-1)!;
                    setTrail(trail.slice(0, -1));
                    setScope(prev.scope);
                    setMetric(prev.metric);
                    setView(prev.view);
                    showDetail(undefined);
                    ask(undefined);
                    if (
                      prev.range.start !== period.start ||
                      prev.range.end !== period.end ||
                      prev.range.name !== period.name
                    )
                      void load('read', prev.range);
                    navigating.current = true;
                  }}
                >
                  ‹ Back
                </button>
              )}
              <UsageCalendar
                range={period}
                now={now}
                first={page.first}
                apply={(r) => select(scope, view, r)}
              />
              <select
                aria-label="Project or standalone session"
                value={scope.project ?? ''}
                onChange={(e) => select({ project: e.target.value || undefined }, view)}
              >
                <option value="">All projects &amp; sessions</option>
                {[...new Set([...projectOptions, ...(scope.project ? [scope.project] : [])])].map(
                  (id) => (
                    <option key={id} value={id}>
                      {projectName(id)}
                    </option>
                  ),
                )}
              </select>
              {scope.project && mission && (
                <button
                  aria-pressed={!!scope.mission}
                  onClick={() =>
                    select({ project: scope.project, mission: !scope.mission }, 'Explore')
                  }
                >
                  Mission tasks
                </button>
              )}
              {Object.values(scope).some(Boolean) && (
                <button onClick={() => select({}, view)}>Clear filters</button>
              )}
            </div>
            <small>
              {period.name === 'Hour'
                ? stamp(period.start) + ' to ' + new Date(period.end).toLocaleTimeString()
                : rangeText(period)}
            </small>
          </div>
          {(scope.session || scope.tool || scope.task || scope.model) && (
            <strong>
              {[
                scope.session && sessionName(scope.session),
                active ? title(taskKey(active)) : scope.task ? 'Selected task' : undefined,
                scope.tool,
                scope.model,
              ]
                .filter(Boolean)
                .join(' / ')}
            </strong>
          )}
          {page.paused && (
            <p role="status">
              Collection paused. <button onClick={() => setView('History')}>Manage history</button>
            </p>
          )}
          {view === 'Overview' && (
            <>
              <Timeline
                rows={rows}
                prior={prior}
                metric={metric}
                setMetric={setMetric}
                range={period}
                now={now}
                compare={canCompare}
                select={drill}
              />
              <div className="u-grid">
                <List
                  title={'Projects & sessions · ' + metric.toLowerCase()}
                  items={groups.projects.filter(([, v]) => v)}
                  label={projectName}
                  select={(id) => select({ project: id })}
                />
                <List
                  title="Top tools · calls"
                  items={groups.tools}
                  select={(tool) => select({ ...scope, tool }, 'Explore', undefined, 'Tools')}
                />
              </div>
            </>
          )}
          {view === 'Explore' && (
            <>
              <div className="u-row">
                <h3>{n(rows.length)} observations</h3>
                <div className="u-switch">
                  {metrics.map((m) => (
                    <button key={m} aria-pressed={m === metric} onClick={() => setMetric(m)}>
                      {m}
                    </button>
                  ))}
                </div>
              </div>
              {!scope.task && rows.length > 0 && !groups.work.length && (
                <small>No {metric.toLowerCase()} recorded. All activity is shown below.</small>
              )}
              {!scope.task && groups.work.length > 0 && (
                <>
                  <button
                    className="u-toggle"
                    aria-expanded={spatial}
                    onClick={() => setSpatial(!spatial)}
                  >
                    {spatial ? 'Hide' : 'Show'} activity map
                  </button>
                  {spatial && (
                    <section className="u-card u-map">
                      <small>
                        Largest tasks by {metric.toLowerCase()} · select a node to inspect
                      </small>
                      <div className="u-tree">
                        {groups.sessions.slice(0, 4).map(([id, value]) => (
                          <div className="u-branch" key={id}>
                            <button onClick={() => select({ ...scope, session: id })}>
                              <strong>{sessionName(id)}</strong> <span>{fmt(value)}</span>
                            </button>
                            <div>
                              {groups.work
                                .filter(([key]) => groups.representative.get(key)?.session === id)
                                .slice(0, 3)
                                .map(([key, count]) => (
                                  <button key={key} onClick={() => go(key)}>
                                    <i
                                      style={{
                                        width:
                                          10 + 20 * Math.sqrt(count / (groups.work[0][1] || 1)),
                                      }}
                                    />
                                    <span>{title(key)}</span>
                                    <strong>{fmt(count)}</strong>
                                  </button>
                                ))}
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                  <div className="u-grid">
                    <List
                      title="Sessions"
                      items={groups.sessions}
                      label={sessionName}
                      select={(session) => select({ ...scope, session })}
                    />
                    <List
                      title="Tasks"
                      items={groups.work}
                      label={(id) =>
                        title(id) + ' · ' + sessionName(groups.representative.get(id)!.session)
                      }
                      select={go}
                    />
                  </div>
                </>
              )}
              {active && owner && owner.lifecycle !== 'archived' && !media(active) && (
                <button className="u-primary" onClick={() => open(owner, active.turn)}>
                  {labels.has(taskKey(active)) ? 'Open task on canvas' : 'Open session'}
                </button>
              )}
              {delegated.length > 0 && (
                <List
                  title="Delegated sessions · separate tokens"
                  items={delegated}
                  label={sessionName}
                  select={(session) => select({ session })}
                />
              )}
              {relations.size > 0 && (
                <div className="u-wrap">
                  {[...relations].map(([id, relation]) => {
                    const session = sessions.find((s) => id.startsWith(s.id + ':'));
                    if (!session) return null;
                    return (
                      <button
                        key={id}
                        onClick={() =>
                          select({
                            session: session.id,
                            task: id,
                            project: session.projectContext?.id,
                          })
                        }
                      >
                        {relation} ·{' '}
                        {missionTasks.get(id) ?? labels.get(id) ?? sessionName(session.id)}
                      </button>
                    );
                  })}
                </div>
              )}
              {estimates && (
                <small>
                  Entire session · {n(estimates.totalTokens)} tokens
                  {estimates.costUsd != null
                    ? ' · $' +
                      estimates.costUsd.toFixed(2) +
                      (estimates.costPartial ? ' partial estimate' : ' estimated')
                    : ''}
                  . Includes undated usage.
                  {observedSession != null && observedSession !== estimates.totalTokens
                    ? ' Dated history differs from the session total.'
                    : ''}
                </small>
              )}
              {scope.task && (
                <button onClick={() => select({ project: scope.project, session: scope.session })}>
                  View session activity
                </button>
              )}
              <section className="u-card">
                <h3>
                  Activity · {n(total(rows, metric))} {metric.toLowerCase()}
                </h3>
                {rows.length === 0 && <p>No observations in this selection.</p>}
                {rows.slice(0, limit).map((e, i) => (
                  <div key={i}>
                    <button
                      className="u-entry"
                      aria-expanded={detail === e}
                      onClick={() => showDetail(detail === e ? undefined : e)}
                    >
                      <span>
                        <strong>
                          {e.kind === 'model'
                            ? (e.model ?? 'Model call')
                            : media(e)
                              ? 'Muse ' + e.kind + (e.label ? ' · ' + e.label : '')
                              : (e.label ?? e.kind[0].toUpperCase() + e.kind.slice(1))}
                        </strong>
                        <small>
                          {stamp(e.at)} · {sessionName(e.session)}
                        </small>
                      </span>
                      <span>
                        {e.kind === 'model'
                          ? n(e.prompt + e.output) + ' tokens'
                          : (e.status ?? 'Recorded')}
                        <small>
                          {e.kind === 'model'
                            ? n(e.prompt) +
                              ' prompt · ' +
                              n(e.output) +
                              ' output · ' +
                              (e.effort ? 'Effort · ' + e.effort : 'Effort unknown')
                            : ''}
                          {e.duration != null
                            ? (e.kind === 'model' ? ' · ' : '') + n(e.duration) + ' ms'
                            : ''}
                        </small>
                      </span>
                    </button>
                    {detail === e && (
                      <div className="u-note">
                        <strong>{title(taskKey(e))}</strong>
                        {e.kind === 'model' && (
                          <p>
                            Serving model · {e.serving ?? 'Unknown'}
                            <br />
                            Cache reads · {e.read == null ? 'Unknown' : n(e.read)} · Writes ·{' '}
                            {e.write == null ? 'Unknown' : n(e.write)}
                            <br />
                            Reasoning · {e.reasoning == null ? 'Unknown' : n(e.reasoning)}
                          </p>
                        )}
                        {!scope.task && (
                          <button onClick={() => go(taskKey(e))}>Inspect task</button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
                {rows.length > limit && (
                  <button onClick={() => setLimit(limit + 50)}>Load more</button>
                )}
              </section>
            </>
          )}
          {view === 'Efficiency' && (
            <Efficiency
              first={page.first}
              model={(model) => select({ ...scope, model }, 'Explore', undefined, 'Tokens')}
              rows={rows}
              range={period}
              select={drill}
            />
          )}
          {view === 'History' && (
            <>
              <section className="u-card">
                <h3>Export selection</h3>
                <p>
                  {n(rows.length)} observations with timestamps and local identifiers. Share only
                  with people you trust.
                </p>
                <div className="u-wrap">
                  {['CSV', 'JSON'].map((f) => (
                    <button
                      key={f}
                      disabled={!rows.length}
                      onClick={() => void download(f.toLowerCase())}
                    >
                      Save {f}
                    </button>
                  ))}
                </div>
              </section>
              {notice && <div role="status">{notice}</div>}
              <section className="u-card">
                <h3>Local history</h3>
                <p>
                  These settings apply to all projects and dates on this device. Pausing keeps your
                  existing history. Prompts, tool arguments and screenshots are never collected.
                </p>
                <div className="u-wrap">
                  <button onClick={() => void load(page.paused ? 'resume' : 'pause')}>
                    {page.paused ? 'Resume collection' : 'Pause collection'}
                  </button>
                  <label className="u-wrap">
                    Retention
                    <select
                      aria-label="Keep history"
                      value={days}
                      onChange={(e) => {
                        setDays(Number(e.target.value));
                        ask(undefined);
                      }}
                    >
                      {[7, 30, 90, 365, 0].map((d) => (
                        <option key={d} value={d}>
                          {d ? 'Keep ' + d + ' days' : 'Keep until limit'}
                        </option>
                      ))}
                    </select>
                  </label>
                  {days !== page.days && (
                    <button onClick={() => ask('retention')}>Save retention</button>
                  )}
                  <button onClick={() => ask('clear')}>Clear history…</button>
                </div>
                {confirm && (
                  <div className="u-note" role="group" aria-label="Confirm history change">
                    <p>
                      {confirm === 'clear'
                        ? 'Delete all usage history on this device?'
                        : days
                          ? 'Delete observations older than ' + days + ' days?'
                          : 'Keep up to 100,000 observations?'}{' '}
                      Sessions and their token totals stay intact. Deleted readings cannot be
                      restored.
                    </p>
                    <div className="u-wrap">
                      <button onClick={() => ask(undefined)}>Cancel</button>
                      <button className="u-primary" onClick={() => void load(confirm)}>
                        {confirm === 'clear' ? 'Delete history' : 'Apply retention'}
                      </button>
                    </div>
                  </div>
                )}
              </section>
            </>
          )}
          <footer className="u-row">
            <small>
              Observed on this device{page.first ? ' since ' + dateText(page.first) : ''} · Up to
              100,000 readings. Gaps are possible.
              {page.lost ? ' ' + n(page.lost) + ' dropped this run.' : ''}
            </small>
            <button onClick={allowance}>Account &amp; usage</button>
          </footer>
        </>
      )}
    </div>
  );
}
