import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { request } from './api';
import type { SessionRow, Json } from './types';
import {
  measures,
  health,
  due,
  stamp,
  type Config,
  type State,
  type Service,
} from './operationsModel';

export function useOperations(session?: SessionRow, open = false) {
  const sessionId = session?.id,
    projectRevision = session?.projectContext?.revision,
    folderId = session?.projectContext?.folders[0]?.id;
  const scope = JSON.stringify([sessionId, projectRevision, folderId]);
  const [view, set] = useState<{ key: string; state: State }>(),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [time, clock] = useState(Date.now);
  const data = view?.key === scope ? view.state : undefined;
  const token = useRef(0),
    locking = useRef(false);
  const run = useCallback(
    async (action: string, params: Json = {}) => {
      if (!sessionId || locking.current) return;
      const stamp = token.current;
      locking.current = true;
      wait(true);
      fail('');
      try {
        const state = await request<State>('workspace/operations', {
          sessionId,
          folderId,
          projectRevision,
          action,
          revision: data?.revision,
          ...params,
        });
        if (stamp === token.current) {
          set({ key: scope, state });
          clock(Date.now());
          return state;
        }
      } catch (e) {
        if (stamp === token.current) fail(String(e));
      } finally {
        if (stamp === token.current) {
          locking.current = false;
          wait(false);
        }
      }
    },
    [scope, data?.revision],
  );
  useEffect(() => {
    token.current++;
    locking.current = false;
    wait(false);
    fail('');
    set(undefined);
    if (sessionId) void run('read');
    return () => {
      token.current++;
    };
  }, [scope]);
  useEffect(() => {
    if (!sessionId || data?.changed) return;
    if (!data?.services.length && !error) return;
    const tick = () => {
      const t = Date.now();
      if (error && !open) {
        void run('read');
        return;
      }
      if (!data) return;
      if (
        data.services.some((s) =>
          [s.muted, s.maintenance.at(-1)?.[1] ?? 0, (s.points.at(-1)?.at ?? 0) + 900001].some(
            (n) => time < n && n <= t,
          ),
        )
      )
        clock(t);
      const next = data.services.filter((s) => due(s, t)).sort((a, b) => a.checked - b.checked)[0];
      if (!open && next && !error) void run('sample', { id: next.id });
      else if (
        !open &&
        data.services.some((s) => s.points.length && s.points[0].at < t - s.config.days * 86400000)
      )
        void run('read');
    };
    const timer = setInterval(tick, 15000);
    return () => clearInterval(timer);
  }, [data, open, error, run, time]);
  const alerts = useMemo(
    () => data?.services.filter((s) => s.config.notify && health(s, time).priority) || [],
    [data, time],
  );
  return { run, error, busy, data, time, alerts };
}
export type Monitor = ReturnType<typeof useOperations>;
function Toggle({
  label,
  on,
  change,
}: {
  label: string;
  on: boolean;
  change: (on: boolean) => void;
}) {
  return (
    <label className="toggle-switch">
      <input
        type="checkbox"
        role="switch"
        checked={on}
        onChange={(e) => change(e.target.checked)}
      />
      <span>{label}</span>
    </label>
  );
}
const sources = {
  log: 'Structured log',
  otel: 'OpenTelemetry export',
  prometheus: 'Prometheus gateway',
  sentryFile: 'Sentry export',
  sentry: 'Sentry gateway',
};
export function SourceForm({
  session,
  services,
  save,
  cancel,
  busy,
}: {
  session: SessionRow;
  services: Service[];
  save: (c: Config) => void;
  cancel: () => void;
  busy: boolean;
}) {
  const folders = session.projectContext?.folders;
  const [example] = useState(Date.now);
  const [limit, setLimit] = useState('500');
  const [c, set] = useState<Config>({
    name: '',
    metric: 'latency',
    kind: 'log',
    input: '',
    port: 9090,
    series: '',
    component: '',
    days: 7,
    change: 50,
    limit: 500,
    environment: '',
    folderId: folders?.[0]?.id,
    dependsOn: [],
    auto: false,
    notify: false,
  });
  const patch = (change: Partial<Config>) => {
    if (change.limit !== undefined) setLimit(String(change.limit));
    set({ ...c, ...change });
  };
  const sentry = c.kind.startsWith('sentry'),
    web = ['prometheus', 'sentry'].includes(c.kind);
  return (
    <form
      className="op-stack"
      onSubmit={(e) => {
        e.preventDefault();
        save({
          ...c,
          name: c.name.trim(),
          input: c.input.trim(),
          series: c.series.trim(),
          limit: Number(limit),
          component: c.component.trim(),
          environment: c.environment.trim(),
        });
      }}
    >
      <div>
        <h3>Connect a measurement</h3>
        <p>
          Read only. Lascoria keeps numbers, times and matching source references on this device.
        </p>
      </div>
      <div className="op-fields">
        <label>
          Service
          <input
            required
            maxLength={40}
            placeholder="Checkout"
            value={c.name}
            onChange={(e) => patch({ name: e.target.value })}
          />
        </label>
        {folders && (
          <label>
            Project folder
            <select value={c.folderId ?? ''} onChange={(e) => patch({ folderId: e.target.value })}>
              {folders.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Source
          <select
            value={c.kind}
            onChange={(e) =>
              patch({
                kind: e.target.value,
                input: '',
                metric: e.target.value.startsWith('sentry') ? 'errors' : 'latency',
                limit: e.target.value.startsWith('sentry') ? 1 : 500,
              })
            }
          >
            {Object.entries(sources).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </label>
        <label>
          {web ? (sentry ? 'Organisation/project' : 'Metric name') : 'File in project'}
          <input
            required
            maxLength={200}
            placeholder={
              web
                ? sentry
                  ? 'store/web'
                  : 'checkout_latency_ms'
                : c.kind === 'log'
                  ? 'logs/checkout.jsonl'
                  : 'metrics.json'
            }
            value={c.input}
            onChange={(e) => patch({ input: e.target.value })}
          />
        </label>
        {web && (
          <label>
            Local port · 127.0.0.1
            <input
              type="number"
              required
              min={1024}
              max={65535}
              value={c.port || ''}
              onChange={(e) => patch({ port: +e.target.value })}
            />
          </label>
        )}
        {c.kind === 'otel' && (
          <label>
            Gauge name
            <input required value={c.series} onChange={(e) => patch({ series: e.target.value })} />
          </label>
        )}
        {!sentry && (
          <label>
            Measurement
            <select
              value={c.metric}
              onChange={(e) => {
                const metric = e.target.value as Config['metric'];
                patch({ metric, limit: measures[metric][2] });
              }}
            >
              {Object.entries(measures).map(([k, [v]]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {c.metric === 'throughput' ? 'Minimum' : 'Alert at'} (
          {sentry ? 'open issues' : measures[c.metric][1]})
          <input
            type="number"
            required
            min={0.000001}
            step="any"
            value={limit}
            onChange={(e) => setLimit(e.target.value)}
          />
        </label>
        <label>
          Or a change of (%)
          <input
            type="number"
            required
            min={5}
            max={c.metric === 'throughput' ? 100 : 1000}
            value={c.change || ''}
            onChange={(e) => patch({ change: +e.target.value })}
          />
        </label>
        <label>
          Keep for (days)
          <input
            type="number"
            required
            min={1}
            max={30}
            value={c.days || ''}
            onChange={(e) => patch({ days: +e.target.value })}
          />
        </label>
        <label>
          Source file (optional)
          <input
            placeholder="src/checkout.ts"
            value={c.component}
            onChange={(e) => patch({ component: e.target.value })}
          />
        </label>
        <label className="op-wide">
          Delivery environment (optional)
          <input
            placeholder="production"
            value={c.environment}
            onChange={(e) => patch({ environment: e.target.value })}
          />
        </label>
      </div>
      <details>
        <summary>Source format</summary>
        <small>
          {web
            ? 'Use a read-only local gateway. No sign-in details are sent.'
            : c.kind === 'log'
              ? 'One JSON object per line. Example with a Unix timestamp in milliseconds: ' +
                JSON.stringify({ at: example, [c.metric]: measures[c.metric][2] })
              : sentry
                ? 'Export the issues list as a JSON array. File modification time dates the count.'
                : 'Use an OTLP JSON export with a single gauge series.'}
        </small>
      </details>
      {services.length > 0 && (
        <details>
          <summary>Depends on · {c.dependsOn.length}</summary>
          {services.map((s) => (
            <Toggle
              key={s.id}
              label={s.config.name + ' · ' + measures[s.config.metric][0]}
              on={c.dependsOn.includes(s.id)}
              change={(on) =>
                patch({
                  dependsOn: on ? [...c.dependsOn, s.id] : c.dependsOn.filter((id) => s.id !== id),
                })
              }
            />
          ))}
        </details>
      )}
      <Toggle
        label="Check in the background while selected"
        on={c.auto}
        change={(auto) => patch({ auto })}
      />
      <Toggle
        label="Show incident alerts on the canvas"
        on={c.notify}
        change={(notify) => patch({ notify })}
      />
      <div className="op-actions op-footer">
        <button className="primary" disabled={busy}>
          Save source
        </button>
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
export function Settings({ s, m }: { s: Service; m: Monitor }) {
  const c = s.config,
    [confirm, set] = useState(false),
    [shorter, shorten] = useState<number>();
  const action = (name: string, params: Json) => void m.run(name, { id: s.id, ...params });
  const settings = (patch: Partial<Config>) =>
    action('settings', { days: c.days, notify: c.notify, auto: c.auto, ...patch });
  const maintenance = s.maintenance.find(([a, b]) => a <= m.time && m.time < b)?.[1] ?? 0;
  return (
    <details>
      <summary>Source &amp; alerts</summary>
      <small>
        {sources[c.kind as keyof typeof sources]} · {c.input}{' '}
        {c.environment && ' · ' + c.environment} · Last checked{' '}
        {s.checked ? stamp(s.checked) : 'never'}
      </small>
      <fieldset aria-busy={m.busy} className="op-stack">
        <Toggle
          label="Check in the background while selected"
          on={c.auto}
          change={(auto) => settings({ auto })}
        />
        <Toggle
          label="Show alerts on the canvas"
          on={c.notify}
          change={(notify) => settings({ notify })}
        />
        <label>
          Keep up to 240 readings for
          <select
            value={shorter ?? c.days}
            onChange={(e) => {
              const days = +e.target.value;
              shorten(days < c.days ? days : undefined);
              if (days > c.days) settings({ days });
            }}
          >
            {Array.from({ length: 30 }, (_, i) => (
              <option key={i} value={i + 1}>
                {i + 1} day{i ? 's' : ''}
              </option>
            ))}
          </select>
        </label>
        {shorter ? (
          <div className="op-actions">
            <button
              onClick={() => {
                settings({ days: shorter });
                shorten(undefined);
              }}
            >
              Remove readings and reports older than {shorter} {shorter === 1 ? 'day' : 'days'}
            </button>
            <button onClick={() => shorten(undefined)}>Cancel</button>
          </div>
        ) : (
          <small>Shortening retention also removes expired reports.</small>
        )}
        <div className="op-actions">
          <button onClick={() => action('mute', { duration: s.muted > m.time ? 0 : 3600000 })}>
            {s.muted > m.time ? 'Unmute · ' + stamp(s.muted) : 'Mute for 1 hour'}
          </button>
          <button
            onClick={() => action('maintenance', { duration: maintenance > m.time ? 0 : 3600000 })}
          >
            {maintenance > m.time ? 'End maintenance' : 'Maintenance for 1 hour'}
          </button>
          <button className="op-remove" onClick={() => set(!confirm)}>
            {confirm ? 'Cancel' : 'Remove source…'}
          </button>
          {confirm && (
            <button className="op-remove" onClick={() => action('remove', {})}>
              Delete source, readings and reports
            </button>
          )}
        </div>
      </fieldset>
    </details>
  );
}
