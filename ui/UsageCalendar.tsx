import { useState, useRef, useEffect } from 'react';
import { day, month, dateText, rangeText, presets, preset, type Range } from './usageDates';
export function UsageCalendar({
  range,
  now,
  first,
  apply,
}: {
  range: Range;
  now: number;
  first: number | null;
  apply: (r: Range) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(range),
    [base, setBase] = useState(month(now)),
    [anchor, setAnchor] = useState<number>(),
    [hover, setHover] = useState<number>();
  const [single, setSingle] = useState(false);
  useEffect(() => {
    const q = matchMedia('(max-width: 710px)');
    const update = () => setSingle(q.matches);
    update();
    q.addEventListener('change', update);
    return () => q.removeEventListener('change', update);
  }, []);
  const last = month(now, single ? 0 : -1);
  const custom = (a: number, b: number): Range => ({
    start: Math.min(a, b),
    end: day(Math.max(a, b), 1),
    name: 'Custom',
  });
  const preview = anchor != null && hover != null ? custom(anchor, hover) : draft;
  function choose(t: number) {
    if (anchor == null) {
      setAnchor(t);
      setDraft(custom(t, t));
      setHover(t);
    } else {
      setDraft(custom(anchor, t));
      setAnchor(undefined);
      setHover(undefined);
    }
  }
  function focus(t: number) {
    t = Math.min(t, day(now));
    if (t < base || t >= month(base, single ? 1 : 2)) setBase(Math.min(last, month(t)));
    if (anchor != null) setHover(t);
    const target = () => ref.current?.querySelector<HTMLButtonElement>('[data-date="' + t + '"]');
    const button = target();
    if (button) button.focus();
    else requestAnimationFrame(() => target()?.focus());
  }
  return (
    <>
      <button
        className="u-date"
        aria-haspopup="dialog"
        onClick={() => {
          setDraft(range.name === 'Hour' ? custom(day(range.start), day(range.start)) : range);
          setBase(Math.min(last, month(range.start)));
          setAnchor(undefined);
          setHover(undefined);
          ref.current?.showModal();
        }}
      >
        <svg
          width="17"
          height="17"
          viewBox="0 0 20 20"
          stroke="currentColor"
          fill="none"
          strokeWidth="1.5"
          aria-hidden="true"
        >
          <rect x="2" y="4" width="16" height="14" rx="3" />
          <path d="M2 9h16M6 2v5m8-5v5" />
        </svg>
        {range.name === 'Custom' ? rangeText(range) : range.name}
      </button>
      <dialog
        ref={ref}
        className="u-calendar"
        aria-label="Date range"
        onCancel={(e) => e.stopPropagation()}
      >
        <div className="u-calendar-content">
          <strong>Date range</strong>
          <div className="u-wrap">
            {presets.map((n) => (
              <button
                key={n}
                aria-pressed={draft.name === n}
                onClick={() => {
                  const r = preset(n, now, first);
                  setDraft(r);
                  setBase(Math.min(last, month(r.start)));
                  setAnchor(undefined);
                }}
              >
                {n}
              </button>
            ))}
          </div>
          <div className="u-row">
            <button aria-label="Previous month" onClick={() => setBase(month(base, -1))}>
              ‹
            </button>
            <span aria-live="polite">
              {anchor != null ? 'Choose the last day' : 'Choose a start date'}
            </span>
            <button
              aria-label="Next month"
              disabled={base >= last}
              onClick={() => setBase(month(base, 1))}
            >
              ›
            </button>
          </div>
          <div className="u-months">
            {(single ? [base] : [base, month(base, 1)]).map((m) => (
              <div key={m} role="group" aria-labelledby={'month-' + m}>
                <h3 id={'month-' + m}>
                  {new Date(m).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
                </h3>
                <div className="u-days" onMouseLeave={() => setHover(undefined)}>
                  {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map((n) => (
                    <span aria-hidden="true" key={n}>
                      {n}
                    </span>
                  ))}
                  {Array.from({ length: new Date(month(m, 1) - 1).getDate() }, (_, i) => {
                    const t = day(m, i);
                    return (
                      <button
                        key={t}
                        tabIndex={
                          t ===
                          (draft.start >= m && draft.start < month(m, 1) ? day(draft.start) : m)
                            ? 0
                            : -1
                        }
                        data-date={t}
                        style={{ gridColumn: i ? undefined : ((new Date(t).getDay() + 6) % 7) + 1 }}
                        disabled={t > now}
                        aria-label={dateText(t)}
                        aria-pressed={t >= preview.start && t < preview.end}
                        data-edge={t === preview.start || t === day(preview.end, -1)}
                        onMouseEnter={() => setHover(t)}
                        onClick={() => choose(t)}
                        onKeyDown={(e) => {
                          const off = (new Date(t).getDay() + 6) % 7;
                          const toMonth = (x: number) =>
                            Math.min(day(month(t, x), i), day(month(t, x + 1), -1));
                          const next: Record<string, number> = {
                            ArrowLeft: day(t, -1),
                            ArrowRight: day(t, 1),
                            ArrowUp: day(t, -7),
                            ArrowDown: day(t, 7),
                            Home: day(t, -off),
                            End: day(t, 6 - off),
                            PageUp: toMonth(-1),
                            PageDown: toMonth(1),
                          };
                          if (next[e.key] != null) {
                            e.preventDefault();
                            e.stopPropagation();
                            focus(next[e.key]);
                          }
                        }}
                      >
                        {i + 1}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
        <div className="u-row">
          <strong>{rangeText(draft)}</strong>
          <div className="u-wrap">
            <button onClick={() => ref.current?.close()}>Cancel</button>
            <button
              className="u-primary"
              onClick={() => {
                ref.current?.close();
                apply(draft);
              }}
            >
              Apply dates
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
}
