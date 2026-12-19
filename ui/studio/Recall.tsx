import { useEffect, useId, useRef, useState } from 'react';
import { request } from '../api';
import type { Scope } from './document';
import { pack, type Recall, type Hint } from './context';

type Props = {
  existing: string;
  scope: Scope;
  initial: string;
  focus?: string;
  open: (path: string, line?: number) => void;
  close: () => void;
  dirty: boolean;
  busy: boolean;
  draft: (text: string) => void;
};
export default function RecallPanel({
  existing,
  scope,
  initial,
  focus,
  open,
  close,
  dirty,
  busy: editorBusy,
  draft,
}: Props) {
  const [query, search] = useState(initial);
  const [reply, set] = useState<Recall>();
  const [error, fail] = useState('');
  const [pending, busy] = useState(false);
  const [selected, pick] = useState<Hint[]>([]);
  const [note, write] = useState('');
  const [budget, limit] = useState(2400);
  const noteId = useId();
  const budgetId = useId();
  const review = useRef<HTMLDetailsElement>(null);
  const [reviewing, setReviewing] = useState(false);
  const reviewId = useId();
  useEffect(() => {
    if (!reply || !selected.length) setReviewing(false);
  }, [reply, selected.length]);
  const sequence = useRef(0);
  const result = pack(note, selected, budget, existing);
  async function prepare() {
    const requestId = ++sequence.current;
    busy(true);
    fail('');
    try {
      const fresh = await request<Recall>('studio/recall', {
        ...scope,
        query: query.trim(),
        focus,
      });
      if (sequence.current !== requestId) return;
      // Another window may revoke a source or forget a decision while this panel is open.
      const same = (a: Hint, b: Hint) =>
        a.path === b.path &&
        a.line === b.line &&
        a.note === b.note &&
        a.kind === b.kind &&
        a.topic === b.topic &&
        a.turn === b.turn;
      if (selected.some((a) => !fresh.results.some((b) => same(a, b)))) {
        set(fresh);
        pick([]);
        fail('Project context changed. Review the latest results before adding them.');
        return;
      }
      draft(result.text);
    } catch (e) {
      if (sequence.current === requestId) {
        set(undefined);
        pick([]);
        fail(String(e));
      }
    } finally {
      if (sequence.current === requestId) busy(false);
    }
  }
  async function find() {
    if (!query.trim() || pending) return;
    const requestId = ++sequence.current;
    busy(true);
    fail('');
    set(undefined);
    pick([]);
    try {
      const reply = await request<Recall>('studio/recall', {
        ...scope,
        query: query.trim(),
        focus,
      });
      if (requestId === sequence.current) set(reply);
    } catch (e) {
      if (requestId === sequence.current) fail(String(e));
    } finally {
      if (sequence.current === requestId) busy(false);
    }
  }
  useEffect(() => {
    if (/[\p{L}\p{N}]{2,}/u.test(initial)) void find();
    return () => {
      sequence.current++;
    };
  }, []);
  return (
    <section aria-busy={pending} className="studio-memory" aria-label="Project search">
      <div className="studio-memory-scroll">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void find();
          }}
        >
          <input
            type="search"
            maxLength={160}
            value={query}
            aria-label="Search project and session"
            placeholder="Search files, symbols, decisions and this session…"
            onChange={(e) => {
              sequence.current++;
              busy(false);
              set(undefined);
              pick([]);
              fail('');
              search(e.target.value);
            }}
          />
          <button disabled={pending || !query.trim()}>{pending ? 'Searching…' : 'Search'}</button>
          <button type="button" className="quiet" onClick={close}>
            Close search
          </button>
        </form>
        {error && <p role="alert">{error}</p>}
        {reply && (
          <>
            <small aria-live="polite">
              {reply.partial ? 'Partial results · ' : ''}Search covers project decisions, up to 128
              tracked files in this folder and recent messages in this session.
            </small>
            {reply.impact.length > 0 && (
              <details>
                <summary>
                  Files that reference {focus} · {reply.impact.length}
                </summary>
                {reply.impact.map((i) => (
                  <button key={i.path} onClick={() => open(i.path)}>
                    {i.test ? 'Test · ' : ''}
                    {i.path}
                  </button>
                ))}
              </details>
            )}
            {!reply.results.length && <p>No matches in the available context.</p>}
            <div className="studio-hits" role="list">
              {reply.results.map((h, i) => (
                <section role="listitem" key={i}>
                  <div>
                    <small>
                      {h.kind} · {h.path ?? h.topic}
                      {h.line ? ' · ' + h.line : ''}
                    </small>
                    <p>{h.note}</p>
                  </div>
                  {h.path && (
                    <button
                      aria-label={`Open ${h.path} at line ${h.line ?? 1}`}
                      onClick={() => open(h.path!, h.line)}
                    >
                      Open
                    </button>
                  )}
                  <button
                    aria-label={`Include ${h.kind} · ${h.path ?? h.topic} · result ${i + 1}`}
                    disabled={pending}
                    aria-pressed={selected.includes(h)}
                    onClick={() =>
                      pick(
                        selected.includes(h) ? selected.filter((s) => s !== h) : [...selected, h],
                      )
                    }
                  >
                    {selected.includes(h) ? 'Included' : 'Include'}
                  </button>
                </section>
              ))}
            </div>
            {selected.length > 0 && (
              <>
                <label htmlFor={noteId}>Task instruction</label>
                <textarea
                  id={noteId}
                  onFocus={(event) => event.currentTarget.scrollIntoView({ block: 'nearest' })}
                  disabled={pending}
                  placeholder="What should Muse do?"
                  value={note}
                  maxLength={2000}
                  onChange={(e) => write(e.target.value)}
                />
                <div className="studio-budget">
                  <label htmlFor={budgetId}>Context size</label>
                  <select
                    id={budgetId}
                    disabled={pending}
                    value={budget}
                    onChange={(e) => limit(Number(e.target.value))}
                  >
                    <option value="1200">Brief</option>
                    <option value="2400">Focused</option>
                    <option value="6000">Detailed</option>
                  </select>
                  <small aria-live="polite">
                    {selected.length - result.omitted - result.repeated} of {selected.length}{' '}
                    included
                    {result.omitted > 0 && ' · ' + result.omitted + ' didn’t fit'}
                    {result.repeated > 0 && ' · ' + result.repeated + ' already included'}
                  </small>
                </div>
                <details
                  id={reviewId}
                  className="studio-draft-preview"
                  ref={review}
                  onToggle={(event) => {
                    const details = event.currentTarget;
                    setReviewing(details.open);
                    if (details.open && details.querySelector('summary') === document.activeElement)
                      details.scrollIntoView({ block: 'nearest' });
                  }}
                >
                  <summary>Preview draft</summary>
                  <small>
                    References use {result.added.toLocaleString()} of {budget.toLocaleString()}{' '}
                    bytes
                  </small>
                  <pre>{result.text}</pre>
                </details>
              </>
            )}
          </>
        )}
      </div>
      {reply && selected.length > 0 && (
        <div className="studio-submit">
          <button
            className="quiet studio-review-context"
            aria-expanded={reviewing}
            aria-controls={reviewId}
            onClick={() => {
              if (!review.current) return;
              const open = !review.current.open;
              review.current.open = open;
              const target = document.getElementById(open ? budgetId : noteId);
              target?.focus({ preventScroll: true });
              target?.scrollIntoView({ block: open ? 'start' : 'nearest' });
            }}
          >
            {reviewing ? 'Edit instruction' : 'Context & preview'}
            {!reviewing && result.omitted > 0 && ' · ' + result.omitted + ' omitted'}
            {!reviewing && result.repeated > 0 && ' · ' + result.repeated + ' already included'}
          </button>
          {dirty && <small>Save or discard edits before returning to the draft.</small>}
          <button
            className="primary"
            disabled={editorBusy || pending || dirty || !note.trim() || !result.added}
            onClick={() => void prepare()}
          >
            Add to draft
          </button>
        </div>
      )}
    </section>
  );
}
