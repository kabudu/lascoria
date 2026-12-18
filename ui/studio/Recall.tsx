import { useEffect, useRef, useState } from 'react';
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
  draft,
}: Props) {
  const [query, search] = useState(initial);
  const [reply, set] = useState<Recall>();
  const [error, fail] = useState('');
  const [pending, busy] = useState(false);
  const [selected, pick] = useState<Hint[]>([]);
  const [note, write] = useState('');
  const [budget, limit] = useState(2400);
  const sequence = useRef(0);
  const result = pack(note, selected, budget, existing);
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
      busy(false);
    }
  }
  useEffect(() => {
    if (initial) void find();
  }, []);
  return (
    <section className="studio-memory" aria-label="Project search">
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
          <small>
            Ranked locally by Mnemara · Current folder and recent session messages. Source search
            samples up to 128 tracked files.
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
          {reply.results.map((h, i) => (
            <section key={i}>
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
                aria-pressed={selected.includes(h)}
                onClick={() =>
                  pick(selected.includes(h) ? selected.filter((s) => s !== h) : [...selected, h])
                }
              >
                {selected.includes(h) ? 'Included' : 'Include'}
              </button>
            </section>
          ))}
          {selected.length > 0 && (
            <>
              <label htmlFor="studio-note">Task instruction</label>
              <textarea
                id="studio-note"
                placeholder="What should Muse do?"
                value={note}
                maxLength={2000}
                onChange={(e) => write(e.target.value)}
              />
              <div>
                <select
                  aria-label="Context size"
                  value={budget}
                  onChange={(e) => limit(Number(e.target.value))}
                >
                  <option value="1200">Brief · 1.2 kB</option>
                  <option value="2400">Focused · 2.4 kB</option>
                  <option value="6000">Detailed · 6 kB</option>
                </select>
                <small>
                  {result.added} bytes of context · {result.omitted} over budget · {result.repeated}{' '}
                  duplicates
                </small>
              </div>
              <details>
                <summary>Preview draft</summary>
                <pre>{result.text}</pre>
              </details>
              {dirty && <small>Save or discard edits before returning to the draft.</small>}
              <button
                className="primary"
                disabled={dirty || !note.trim() || !result.added}
                onClick={() => draft(result.text)}
              >
                Add to draft
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
