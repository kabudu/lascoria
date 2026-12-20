import { buckets, day, daysBetween, type Range, type Unit } from './usageDates';
export type Entry = {
  at: number;
  session: string;
  turn: string;
  project: string | null;
  kind:
    'receipt' | 'model' | 'tool' | 'task' | 'approval' | 'retry' | 'image' | 'video' | 'delegate';
  label: string | null;
  status: string | null;
  model: string | null;
  serving: string | null;
  effort: string | null;
  prompt: number;
  output: number;
  read: number | null;
  write: number | null;
  reasoning: number | null;
  duration: number | null;
};
export type HistoryPage = {
  rows: Entry[];
  first: number | null;
  lost: number;
  floor?: number;
  paused: boolean;
  days: number;
  epoch: number;
  before: number | null;
};
export const metrics = ['Tokens', 'Tools', 'Media'] as const;
export type Metric = (typeof metrics)[number];
export const taskKey = (e: Entry) => e.session + ':' + e.turn;
export const projectKey = (e: Entry) => e.project ?? 'session:' + e.session;
export const media = (e: Entry) => e.kind === 'image' || e.kind === 'video';
export const amount = (e: Entry, m: Metric) =>
  m === 'Tokens'
    ? e.prompt + e.output
    : m === 'Tools'
      ? Number(e.kind === 'tool')
      : Number(media(e) && e.status === 'completed');
export function total(rows: Entry[], m: Metric) {
  return rows.reduce((n, r) => n + amount(r, m), 0);
}
export function rank(rows: Entry[], key: (e: Entry) => string, weight: (e: Entry) => number) {
  const map = new Map<string, number>();
  for (const e of rows) {
    const k = key(e);
    map.set(k, (map.get(k) ?? 0) + weight(e));
  }
  return [...map].sort((a, b) => b[1] - a[1]);
}
export function series(rows: Entry[], range: Range, unit: Unit, metric: Metric) {
  const values = buckets(range, unit).map((t) => ({ t, n: 0, output: 0, count: 0 }));
  for (const e of rows) {
    if (e.at < range.start || e.at >= range.end) continue;
    const i =
      unit === 'Hour'
        ? Math.floor((e.at - range.start) / 3600000)
        : unit === 'Month'
          ? (new Date(e.at).getFullYear() - new Date(range.start).getFullYear()) * 12 +
            new Date(e.at).getMonth() -
            new Date(range.start).getMonth()
          : Math.floor(daysBetween(range.start, day(e.at)) / (unit === 'Week' ? 7 : 1));
    const v = values[i];
    if (!v) continue;
    v.n += amount(e, metric);
    v.output += metric === 'Tokens' ? e.output : 0;
    v.count++;
  }
  return values;
}
export function serialize(
  rows: Entry[],
  meta: Record<string, string | number | boolean | null>,
  format: string,
) {
  if (format === 'json') return JSON.stringify({ coverage: meta, observations: rows });
  const field = (value: unknown) => {
    const s = String(value ?? '');
    return '"' + (/^[\s]*[=+@-]/.test(s) ? "'" : '') + s.replaceAll('"', '""') + '"';
  };
  const keys = Object.keys(rows[0] ?? {}) as (keyof Entry)[];
  const header = [...Object.keys(meta), ...keys].map(field).join(',');
  const prefix = Object.values(meta).map(field).join(',');
  return [header, ...rows.map((e) => prefix + ',' + keys.map((k) => field(e[k])).join(','))].join(
    '\r\n',
  );
}
