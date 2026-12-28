export type Config = {
  name: string;
  metric: keyof typeof measures;
  kind: string;
  input: string;
  port: number;
  series: string;
  component: string;
  days: number;
  change: number;
  limit: number;
  environment: string;
  folderId?: string | null;
  dependsOn: string[];
  auto: boolean;
  notify: boolean;
};
export type Point = { at: number; value: number; sha?: string; line?: number };
export type Release = { at: number; sha: string; mode: string };
export type Service = {
  id: string;
  config: Config;
  points: Point[];
  deployments: Release[];
  checked: number;
  failures: number;
  muted: number;
  maintenance: number[][];
  reports: { at: number; text: string }[];
};
export type State = { revision: number; services: Service[]; seen: number; changed?: boolean };
export const measures = {
  latency: ['Latency', 'ms', 500],
  errors: ['Errors', '%', 2],
  throughput: ['Throughput', '/s', 10],
  memory: ['Memory', 'MiB', 512],
  cpu: ['CPU', '%', 80],
} as const;
export const unit = (c: Config) => (c.kind.startsWith('sentry') ? 'issues' : measures[c.metric][1]);
export const reading = (c: Config, v: number) =>
  v.toLocaleString(undefined, { maximumFractionDigits: 3 }) + ' ' + unit(c);
export const stamp = (at: number) =>
  new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
  });
export type Incident = {
  first: Point;
  worst: Point;
  baseline?: number;
  normal: number;
  end?: number;
  verified?: Release;
  critical: boolean;
};
export function maintained(s: Service, t: number) {
  return s.maintenance.some(([a, b]) => a <= t && t < b);
}
export function health(s: Service, t: number) {
  const { limit, metric, change } = s.config,
    low = metric === 'throughput',
    sign = low ? -1 : 1;
  const releases = s.deployments.filter((d) => d.at <= t);
  const points = s.points.filter((p) => p.at <= t);
  const history: number[] = [],
    incidents: Incident[] = [];
  let active: Incident | undefined,
    baseline: number | undefined,
    previous = 0;
  let candidate: Release | undefined;
  for (const p of points) {
    if (p.at - previous > 1800000 || s.maintenance.some(([a, b]) => a <= p.at && b > previous)) {
      history.length = 0;
      baseline = undefined;
      if (active) active.normal = 0;
    }
    previous = p.at;
    if (maintained(s, p.at)) continue;
    if (!active)
      baseline =
        history.length >= 3
          ? [...history].sort((a, b) => a - b)[Math.floor(history.length / 2)]
          : undefined;
    const ref = active ? active.baseline : baseline;
    const absolute = (p.value - limit) * sign >= 0;
    const relative = ref !== undefined && ref > 0 && (p.value - ref) * sign >= (ref * change) / 100;
    if (absolute || relative) {
      if (!active) {
        active = { first: p, worst: p, normal: 0, baseline: ref, critical: false };
        incidents.push(active);
      }
      active.normal = 0;
      const percent =
        metric === 'cpu' || (metric === 'errors' && !s.config.kind?.startsWith('sentry'));
      active.critical ||=
        absolute &&
        (low ? p.value <= limit / 2 : p.value >= (percent ? Math.min(100, limit * 2) : limit * 2));
      if ((p.value - active.worst.value) * sign > 0) active.worst = p;
      continue;
    }
    if (active) {
      const deploy = releases.findLast((d) => d.at > active!.first.at && d.at <= p.at);
      const compatible =
        deploy && deploy.at < p.at && (!p.sha || deploy.sha === p.sha) ? deploy : undefined;
      if (!active.normal || (deploy && deploy.at >= active.normal)) {
        active.normal = p.at;
        candidate = compatible;
        continue;
      }
      active.end = p.at;
      if (compatible && candidate === compatible && active.baseline !== undefined)
        active.verified = compatible;
      active = undefined;
    }
    history.push(p.value);
    if (history.length > 5) history.shift();
  }
  const last = points.at(-1),
    stale = !last || t - last.at > 900000 || Boolean(s.failures && s.checked <= t);
  const muted = maintained(s, t) || s.muted > t;
  const label = maintained(s, t)
    ? 'Maintenance'
    : !last
      ? 'No data'
      : stale
        ? active
          ? active.critical
            ? 'Critical · stale'
            : 'Investigate · stale'
          : 'Out of date'
        : active?.normal
          ? 'Improving'
          : active?.critical
            ? 'Critical'
            : active
              ? 'Investigate'
              : 'In range';
  return {
    points,
    releases,
    baseline,
    incidents,
    active,
    last,
    stale,
    muted,
    label,
    priority: active && !muted ? (active.critical ? 2 : 1) : 0,
  };
}
export function affected(all: Service[], id: string) {
  const ids = new Set([id]);
  for (let n = 0; n < all.length; n++)
    for (const s of all) if (s.config.dependsOn.some((d) => ids.has(d))) ids.add(s.id);
  return all.filter((s) => s.id !== id && ids.has(s.id));
}
export function due(s: Service, t: number) {
  const interval = s.failures
    ? Math.min(900000, 60000 * 2 ** Math.min(s.failures, 4))
    : health(s, t).active
      ? 60000
      : 300000;
  return s.config.auto && t - s.checked >= interval;
}
export function summary(c: Config, i: Incident) {
  return [
    c.name + ' · ' + measures[c.metric][0],
    new Date(i.first.at).toISOString(),
    'Observed ' + reading(c, i.worst.value),
    i.baseline === undefined ? 'No reliable baseline' : 'Baseline ' + reading(c, i.baseline),
    'Threshold ' + reading(c, c.limit),
    i.end ? 'Back in range' : 'Investigation open',
  ].join('\n');
}
export function regression(c: Config, i: Incident) {
  const low = c.metric === 'throughput';
  const boundary = i.baseline
    ? (low ? Math.max : Math.min)(c.limit, i.baseline * (1 + ((low ? -1 : 1) * c.change) / 100))
    : c.limit;
  return `// Run with node --test incident.test.mjs. Replace the fixture with a project measurement.
import test from 'node:test';
import assert from 'node:assert/strict';
test(${JSON.stringify(c.metric + ' stays within budget')}, () => {
  const observed = ${i.worst.value};
  assert.ok(observed ${low ? '>' : '<'} ${boundary});
});`;
}
