export type Range = { start: number; end: number; name: string };
export const presets = [
  'Today',
  'Yesterday',
  'Last 7 days',
  'Last 14 days',
  'Last 30 days',
  'Last 90 days',
  'This month',
  'Last month',
  'All history',
];
export function day(t: number, offset = 0) {
  const d = new Date(t);
  return +new Date(d.getFullYear(), d.getMonth(), d.getDate() + offset);
}
export function month(t: number, offset = 0) {
  const d = new Date(t);
  return +new Date(d.getFullYear(), d.getMonth() + offset, 1);
}
export function preset(name: string, now: number, first: number | null): Range {
  const today = day(now);
  let start = today,
    end = day(today, 1);
  if (name === 'Yesterday') {
    start = day(today, -1);
    end = today;
  } else if (name === 'This month') start = month(now);
  else if (name === 'Last month') {
    start = month(now, -1);
    end = month(now);
  } else if (name === 'All history') start = day(first ?? now);
  else if (name.startsWith('Last ')) start = day(today, 1 - Number(name.split(' ')[1]));
  return { start, end, name };
}
export function daysBetween(a: number, b: number) {
  const civil = (v: number) => {
    const d = new Date(v);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  };
  return (civil(b) - civil(a)) / 86400000;
}
export function previous({ start, end, name }: Range, now: number) {
  const from =
    name === 'This month' || name === 'Last month'
      ? month(start, -1)
      : day(start, -daysBetween(start, end));
  const elapsed = new Date(Math.min(now, end));
  const until = new Date(day(from, daysBetween(start, +elapsed)));
  until.setHours(
    elapsed.getHours(),
    elapsed.getMinutes(),
    elapsed.getSeconds(),
    elapsed.getMilliseconds(),
  );
  return { start: from, end: end <= now ? start : Math.min(+until, start) };
}
export const dateText = (t: number) =>
  new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
export const rangeText = ({ start, end }: Range) =>
  day(end, -1) === start ? dateText(start) : dateText(start) + ' – ' + dateText(day(end, -1));
export type Unit = 'Hour' | 'Day' | 'Week' | 'Month';
export function buckets({ start, end }: Range, unit: Unit) {
  const result: number[] = [];
  for (let t = start; t < end;) {
    result.push(t);
    t =
      unit === 'Hour'
        ? t + 3600000
        : unit === 'Month'
          ? month(t, 1)
          : day(t, unit === 'Week' ? 7 : 1);
  }
  return result;
}
