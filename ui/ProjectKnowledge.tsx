import { reviewedImports } from './impactEvidence';
import { literal, memoryContext } from './memoryContext';
import { MemoryActivity } from './MemoryActivity';
import type { Snapshot } from './ArchitectureHistory';
import { useMemo, useEffect, useState, useRef } from 'react';
import { suggestEvidence } from './deriveInsights';
import type { Json, SessionRow } from './types';
import { request } from './api';
import type { Source } from './ArchitectureMap';

type Note = {
  id?: string;
  topic: string;
  kind: string;
  note: string;
  why?: string;
  rejected?: string;
  pinned?: boolean;
  expires?: number;
  path?: string;
  digest?: string;
};
type Entry = Note & {
  id: string;
  updated: number;
  session?: string;
  projectRevision?: number;
  expired: boolean;
  eligible: boolean;
  conflict: boolean;
  stale: boolean;
  history?: Entry[];
};
export type Book = {
  globalDriftDisabled?: boolean;
  settingsRevision: number;
  otherSettingsRevision: number | null;
  activityBytes: number;
  activityRevision: number;
  visit?: { at: number; partial?: boolean; files: Record<string, string> };
  revision: number;
  entries: Entry[];
  hits: { id: string; matches: string[] }[];
  bytes: number;
  disabled: string[];
  dismissed?: string[];
};
type Props = {
  refreshMap: () => void;
  memoryVersion?: number;
  showLabels: boolean;
  report: (book?: Book) => void;
  snapshot: Snapshot;
  openRevision: (id: string) => void;
  commands: Json[];
  trace: (path: string) => void;
  jump: (id: string, folder?: string, turn?: string) => void;
  delivery: (folder?: string) => void;
  session: SessionRow;
  folder?: string;
  nodes: Source[];
  selected: string[];
  append: (text: string) => void;
  draft: string;
  blocked: boolean;
  isolate?: (text: string, folder?: string) => void;
};
const features = {
  recall: 'Suggest relevant notes',
  suggestions: 'Notice repeated instructions',
  drift: 'Flag changed source files',
  activity: 'Show recent activity',
};
const stamp = (e: Entry) =>
  [
    e.session ? 'Session ' + e.session.slice(0, 8) : 'All projects',
    e.projectRevision ? 'Project revision ' + e.projectRevision : '',
    new Date(e.updated).toLocaleString(),
  ]
    .filter(Boolean)
    .join(' · ');
function reason(e: Entry, digests: ReadonlyMap<string, Source['digest']>) {
  if (e.expired || (e.expires != null && e.expires <= Date.now())) return 'Expired';
  if (e.conflict) return 'Conflicting notes on this topic';
  if (e.stale) return 'Earlier project revision';
  if (e.path) {
    const digest = digests.get(e.path);
    if (!digest) return 'File unavailable for comparison';
    if (digest !== e.digest) return 'File changed. Check whether this still applies.';
  }
  return '';
}
function markdown(entries: Entry[], render = (value: string) => value) {
  return entries
    .map((e) =>
      [
        '## ' + render(e.topic),
        render(e.note),
        e.why ? 'Reason: ' + render(e.why) : '',
        e.rejected ? 'Alternatives considered: ' + render(e.rejected) : '',
        e.path ? 'Source: ' + render(e.path) : '',
      ]
        .filter(Boolean)
        .join('\n\n'),
    )
    .join('\n\n');
}
async function repeated(session: SessionRow) {
  const seen = new Map<string, Set<string>>();
  for (const item of (session.state.items ?? []).slice(-200)) {
    if (
      item.kind !== 'userMessage' ||
      item.sourceSessionId ||
      !item.turnId ||
      typeof item.text !== 'string'
    )
      continue;
    const line = item.text.trim();
    if (
      !/^(always|never|please (?:use|avoid)|prefer|do not) [^\r\n]{5,180}$/i.test(line) ||
      /password|secret|token|key|https?:|[=@]|[\w-]{28}/i.test(line)
    )
      continue;
    const turns = seen.get(line) ?? new Set<string>();
    turns.add(item.turnId);
    seen.set(line, turns);
  }
  return Promise.all(
    [...seen]
      .filter(([, turns]) => turns.size > 1)
      .slice(-3)
      .map(async ([note]) => ({
        note,
        fingerprint: Array.from(
          new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(note))),
          (v) => v.toString(16).padStart(2, '0'),
        ).join(''),
      })),
  );
}
export function ProjectKnowledge(props: Props) {
  const [visits, visit] = useState(0);
  return (
    <details
      className="knowledge"
      onToggle={(event) =>
        event.target === event.currentTarget && event.currentTarget.open && visit((n) => n + 1)
      }
    >
      <summary>{props.session.projectContext ? 'Project memory' : 'Session memory'}</summary>
      {(visits > 0 || props.showLabels) && <Notebook {...props} visits={visits} />}
    </details>
  );
}
function Notebook({
  visits,
  memoryVersion,
  refreshMap,
  report,
  snapshot,
  openRevision,
  commands,
  trace,
  jump,
  delivery,
  session,
  folder,
  nodes,
  selected,
  append,
  draft,
  blocked,
  isolate,
}: Props & { visits: number }) {
  const [books, set] = useState<Book[]>();
  const [global, scope] = useState(false);
  const [editing, edit] = useState<Note>();
  const [remove, forget] = useState('');
  const [busy, wait] = useState(false);
  const searchForm = useRef<HTMLFormElement>(null);
  const [asCopy, setAsCopy] = useState(false);
  const [error, fail] = useState('');
  const [applied, apply] = useState('');
  const [query, search] = useState('');
  const [chosen, choose] = useState<string[]>([]);
  const [suggestions, suggest] = useState<Awaited<ReturnType<typeof repeated>>>([]);
  const [exporting, preview] = useState(false);
  const [copied, copy] = useState(false);
  const [copyError, failedCopy] = useState(false);
  const [confirm, approve] = useState(false);
  const active = useRef(0);
  const handled = useRef(0);
  const [baseline, compare] = useState<Book['visit']>();
  const [unsaved, warn] = useState(false);
  const book = books?.[Number(global)];
  const params = {
    sessionId: session.id,
    folderId: folder,
    projectRevision: session.projectContext?.revision,
  };
  const load = async (action = 'read', patch: object = {}) => {
    const seq = ++active.current;
    wait(true);
    fail('');
    choose([]);
    preview(false);
    copy(false);
    failedCopy(false);
    let written = false;
    try {
      if (action !== 'read') {
        await request('architecture/knowledge', {
          ...params,
          ...patch,
          global,
          action,
          revision: book?.revision,
          activityRevision: book?.activityRevision,
          settingsRevision: book?.settingsRevision,
        });
        written = true;
      }
      const result = await Promise.all(
        [false, true].map((all) =>
          request<Book>('architecture/knowledge', {
            ...params,
            action: 'read',
            global: all,
            query: action === 'read' ? query.trim() : '',
          }),
        ),
      );
      if (seq !== active.current) return;
      apply(action === 'read' ? query.trim() : '');
      if (action !== 'read') search('');
      if (action === 'read') warn(false);
      if (action === 'visit' || action === 'clearActivity') {
        compare(undefined);
        warn(false);
      }
      set(result);
      if (editing && action === 'read') {
        // Reloading after a failed write must never replace a concurrent edit.
        if (book?.revision !== result[Number(global)].revision) setAsCopy(true);
      } else {
        edit(undefined);
        setAsCopy(false);
      }
      forget('');
      approve(false);
    } catch (cause) {
      if (seq !== active.current) return;
      const message = String(cause);
      if (action === 'save' && written) {
        edit(undefined);
        fail('Note saved. Reload memory to see it.');
        set(undefined);
      } else if (editing) {
        if (action === 'read') fail('Could not reload memory. Your draft is still here.');
        else if (message.includes('Memory is full') || message.includes('Forget an entry first'))
          fail('Memory is full. Shorten the note or remove an older entry.');
        else
          fail(
            'Could not confirm the save. Reload memory to check for changes. Your draft will stay here.',
          );
      } else if (action === 'visit' && !written && message.includes('Map changed')) {
        refreshMap();
        warn(true);
      } else {
        fail('Unable to refresh memory. Check the project and reload before editing.');
        set(undefined);
      }
    } finally {
      if (seq === active.current) wait(false);
    }
  };
  useEffect(() => {
    void load();
    return () => {
      active.current++;
    };
  }, [memoryVersion]);
  const disabled = (key: string) => !books || books.some((b) => b.disabled.includes(key));
  useEffect(() => {
    report(books && { ...books[0], globalDriftDisabled: books[1].disabled.includes('drift') });
    return () => report(undefined);
  }, [books, report]);
  // Capture only explicit visits after the developer has enabled comparisons.
  // Keep the preceding marker on screen until the next visit. Scans and map
  // overlays never advance it, and a failed CAS cannot overwrite another edit.
  useEffect(() => {
    if (!books || visits === handled.current || busy || blocked || global) return;
    handled.current = visits;
    const local = books[0];
    if (editing || !local.visit || disabled('activity') || !snapshot.revisionKey || snapshot.commit)
      return;
    if (!nodes.some((n) => n.digest)) return;
    const seq = ++active.current;
    wait(true);
    compare(local.visit);
    void request<Book>('architecture/knowledge', {
      ...params,
      action: 'visit',
      global: false,
      revisionKey: snapshot.revisionKey,
      activityRevision: local.activityRevision,
    })
      .then(
        (saved) => {
          if (seq !== active.current) return;
          set([
            {
              ...local,
              activityRevision: saved.activityRevision,
              visit: saved.visit,
              bytes: saved.bytes,
              activityBytes: saved.activityBytes,
            },
            books[1],
          ]);
          warn(false);
        },
        (cause) => {
          if (seq === active.current) {
            warn(true);
            if (String(cause).includes('Map changed')) refreshMap();
            else fail('Comparison unchanged. Reload memory before trying again.');
          }
        },
      )
      .finally(() => {
        if (seq === active.current) wait(false);
      });
  }, [visits, books, busy, blocked, global, snapshot]);
  const offer = !disabled('suggestions');
  useEffect(() => {
    let live = true;
    if (offer)
      void repeated(session).then(
        (v) => {
          if (live) suggest(v);
        },
        () => {},
      );
    return () => {
      live = false;
    };
  }, [offer, session.state.items]);
  const start = (value?: Note) => {
    fail('');
    copy(false);
    failedCopy(false);
    edit(value);
    setAsCopy(false);
    approve(false);
    forget('');
    preview(false);
  };
  const digests = useMemo(() => new Map(nodes.map((n) => [n.path, n.digest])), [nodes]);
  const unique = new Set<string>();
  const selectedEntries =
    book?.entries.filter((e) => {
      if (!chosen.includes(e.id) || reason(e, digests)) return false;
      const key = markdown([e]).trim().toLowerCase();
      if (unique.has(key)) return false;
      unique.add(key);
      return true;
    }) ?? [];
  const recall = !disabled('recall') && !global;
  const evidence = useMemo(
    () => (recall ? suggestEvidence(applied, nodes, selected, session, commands, folder) : []),
    [recall, applied, nodes, selected, session, commands, folder],
  );
  const extra = evidence.filter((c) => chosen.includes(c.id));
  const count = selectedEntries.length + extra.length;
  const content = [markdown(selectedEntries, literal), ...extra.map((c) => literal(c.reference))]
    .filter(Boolean)
    .join('\n\n');
  const review = memoryContext(
    [
      ...selectedEntries.map((e) => markdown([e]) + '\nReference: ' + e.id + ' · ' + stamp(e)),
      ...extra.map((c) => c.reference),
    ],
    draft,
    global,
  );
  const { context } = review;
  const useNotes = async (fresh: boolean) => {
    if (!book || busy || blocked || !(fresh ? review.canStart : review.canAppend)) return;
    wait(true);
    const seq = ++active.current;
    try {
      const watched = [
        ...selectedEntries.flatMap((e) => (e.path ? [e.path] : [])),
        ...extra.flatMap((c) => (c.file ? [c.file] : [])),
      ];
      if (watched.length) {
        const freshMap = await request<{ nodes: Source[] }>('architecture/read', params);
        for (const path of watched) {
          const digest = nodes.find((n) => n.path === path)?.digest;
          if (!digest || digest !== freshMap.nodes.find((n) => n.path === path)?.digest) {
            if (seq === active.current) {
              choose([]);
              refreshMap();
              fail('A linked file changed. Reload memory and review the updated map.');
            }
            return;
          }
        }
      }
      const current = await request<Book>('architecture/knowledge', {
        ...params,
        global,
        action: 'read',
      });
      if (seq !== active.current) return;
      if (
        current.revision !== book.revision ||
        current.settingsRevision !== book.settingsRevision ||
        current.otherSettingsRevision !== book.otherSettingsRevision ||
        (extra.length > 0 && current.disabled.includes('recall')) ||
        selectedEntries.some(
          ({ id }) =>
            !current.entries.some((e) => e.id === id && e.eligible && !reason(e, digests)),
        )
      )
        throw Error();
      if (fresh) isolate?.(review.fresh, folder);
      else append(context);
    } catch {
      if (seq === active.current) fail('The notes changed. Reload and review your selection.');
    } finally {
      if (seq === active.current) wait(false);
    }
  };
  const available = book?.entries ?? [];
  const sorted = [...available].sort(
    (a, b) => Number(b.pinned) - Number(a.pinned) || b.updated - a.updated,
  );
  const list = applied
    ? (book?.hits.flatMap((h) => sorted.filter((e) => e.id === h.id)) ?? [])
    : sorted;
  const canSave =
    !!editing &&
    !busy &&
    !!editing.topic.trim() &&
    !!editing.note.trim() &&
    (!global || confirm) &&
    (!editing.path || nodes.some((n) => n.path === editing.path && n.digest));
  const update = (patch: Partial<Note>) => edit((old) => old && { ...old, ...patch });
  return (
    <div className="notebook">
      {error && <p role="alert">{error}</p>}
      {busy && <small role="status">Checking memory…</small>}
      {error && (
        <button disabled={busy} onClick={() => void load()}>
          Reload memory
        </button>
      )}
      {book && (!error || editing) && (
        <fieldset disabled={busy}>
          {!editing && (
            <>
              <label>
                Scope
                <select
                  value={Number(global)}
                  onChange={(e) => {
                    scope(e.target.value === '1');
                    choose([]);
                    preview(false);
                    forget('');
                    copy(false);
                    failedCopy(false);
                  }}
                >
                  <option value="0">{folder ? 'This project folder' : 'This session'}</option>
                  <option value="1">All projects</option>
                </select>
              </label>
              {!global && unsaved && (
                <small role="status">
                  Comparison unchanged. Check the map and mark it as reviewed to try again.
                </small>
              )}
              {!global && !disabled('activity') && (
                <MemoryActivity
                  session={session}
                  folder={folder}
                  snapshot={snapshot}
                  commands={commands}
                  book={baseline && book.visit ? { ...book, visit: baseline } : book}
                  blocked={blocked}
                  openRevision={openRevision}
                  trace={trace}
                  check={() => delivery(folder)}
                  openNote={(id) => {
                    apply('');
                    search('');
                    requestAnimationFrame(() => document.getElementById('memory-' + id)?.focus());
                  }}
                  save={() => void load('visit', { revisionKey: snapshot.revisionKey })}
                />
              )}
              {!disabled('recall') && (
                <form
                  ref={searchForm}
                  className="note-search"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void load().then(() =>
                      requestAnimationFrame(() =>
                        searchForm.current?.scrollIntoView({ block: 'start' }),
                      ),
                    );
                  }}
                >
                  <label>
                    Find relevant context
                    <input
                      maxLength={256}
                      value={query}
                      onChange={(e) => search(e.target.value)}
                      placeholder="Topic or task"
                    />
                  </label>
                  <button>Find</button>
                </form>
              )}
              <button
                className="note-add"
                onClick={() =>
                  start({ kind: global ? 'Preference' : 'Convention', topic: '', note: '' })
                }
              >
                {global ? 'Add preference' : 'Add note'}
              </button>
              {offer &&
                suggestions
                  .filter(
                    (s) =>
                      !books?.[0].dismissed?.includes(s.fingerprint) &&
                      !books?.some((b) => b.entries.some((e) => e.note === s.note)),
                  )
                  .map((s) => (
                    <section key={s.fingerprint}>
                      <strong>Repeated instruction</strong>
                      <p>{s.note}</p>
                      <div className="note-actions">
                        <button
                          onClick={() => start({ kind: 'Preference', topic: '', note: s.note })}
                        >
                          Review preference
                        </button>
                        {!global && (
                          <button
                            onClick={() => void load('dismiss', { fingerprint: s.fingerprint })}
                          >
                            Dismiss
                          </button>
                        )}
                      </div>
                    </section>
                  ))}
              {evidence.length > 0 && (
                <details open={!!applied}>
                  <summary>Related work · {evidence.length}</summary>
                  {evidence.map((c) => (
                    <section key={c.id}>
                      <small>{c.kind}</small>
                      <strong>{c.label}</strong>
                      <p>{c.reason}</p>
                      {c.receipt && (
                        <details>
                          <summary>Run evidence</summary>
                          {c.receipt.runs.map((id) => {
                            const run = commands.find((r) => r.id === id);
                            return (
                              <p key={id}>
                                {run.result.outcome} ·{' '}
                                {new Date(run.result.completedAtMillis).toLocaleString()} ·{' '}
                                {id.slice(0, 12)} · files{' '}
                                {run.result.endFilesFingerprint.slice(0, 10)}
                              </p>
                            );
                          })}
                        </details>
                      )}
                      <div className="note-actions">
                        <button
                          aria-pressed={chosen.includes(c.id)}
                          onClick={() => {
                            choose((old) =>
                              old.includes(c.id) ? old.filter((id) => id !== c.id) : [...old, c.id],
                            );
                            preview(false);
                            copy(false);
                          }}
                        >
                          {chosen.includes(c.id)
                            ? 'Remove from review'
                            : 'Include ' + c.kind.toLowerCase()}
                        </button>
                        {c.file && <button onClick={() => trace(c.file!)}>Locate</button>}
                        {c.turn && (
                          <button onClick={() => jump(session.id, folder, c.turn)}>
                            Open task
                          </button>
                        )}
                        {c.receipt && (
                          <button onClick={() => delivery(folder)}>Inspect checks</button>
                        )}
                      </div>
                    </section>
                  ))}
                </details>
              )}
              {list.length === 0 && evidence.length === 0 && (
                <small>
                  {applied
                    ? 'No matching context.'
                    : 'Saved notes stay local until you add them to a draft.'}
                </small>
              )}
              {list.map((e) => {
                const issue = reason(e, digests);
                return (
                  <section key={e.id} id={'memory-' + e.id} tabIndex={-1}>
                    <small>
                      {e.kind}
                      {e.pinned ? ' · Pinned' : ''}
                    </small>
                    <strong>{e.topic}</strong>
                    <p>{e.note}</p>
                    {issue && (
                      <small>
                        {e.path &&
                        !e.conflict &&
                        !e.stale &&
                        issue !== 'Expired' &&
                        disabled('drift')
                          ? 'Review before using'
                          : issue}
                      </small>
                    )}
                    {applied && book.hits.find((h) => h.id === e.id) && (
                      <small>
                        Matches {book.hits.find((h) => h.id === e.id)?.matches.join(', ')}
                      </small>
                    )}
                    <details>
                      <summary>Source and history</summary>
                      <p>{stamp(e)}</p>
                      {e.path && (
                        <p>
                          {e.path} · {e.digest?.slice(0, 10)}
                        </p>
                      )}
                      {e.expires != null && (
                        <p>
                          Expires{' '}
                          {new Date(e.expires).toLocaleDateString(undefined, { timeZone: 'UTC' })}
                        </p>
                      )}
                      {e.why && <p>Reason · {e.why}</p>}
                      {e.rejected && <p>Alternatives · {e.rejected}</p>}
                      {e.history
                        ?.slice()
                        .reverse()
                        .map((prior, i) => (
                          <section key={i}>
                            <small>{stamp(prior)}</small>
                            <strong>{prior.topic}</strong>
                            <p>{prior.note}</p>
                            {prior.why && <p>Reason · {prior.why}</p>}
                            {prior.rejected && <p>Alternatives · {prior.rejected}</p>}
                          </section>
                        ))}
                    </details>
                    <div className="note-actions">
                      {!issue && (
                        <button
                          aria-pressed={chosen.includes(e.id)}
                          onClick={() => {
                            choose((old) =>
                              old.includes(e.id) ? old.filter((id) => id !== e.id) : [...old, e.id],
                            );
                            copy(false);
                            failedCopy(false);
                            preview(false);
                          }}
                        >
                          {chosen.includes(e.id) ? 'Remove from review' : 'Include'}
                        </button>
                      )}
                      <button onClick={() => start(e)}>Edit</button>
                      <button onClick={() => forget(e.id)}>Forget…</button>
                    </div>
                    {remove === e.id && (
                      <>
                        <p>
                          Remove this note and its saved history? Existing drafts stay unchanged.
                        </p>
                        <div className="note-actions">
                          <button onClick={() => void load('forget', { id: e.id })}>
                            Forget note
                          </button>
                          <button onClick={() => forget('')}>Cancel</button>
                        </div>
                      </>
                    )}
                  </section>
                );
              })}
              {content && (
                <section>
                  <strong>
                    Review · {count} {count === 1 ? 'item' : 'items'}
                  </strong>
                  {exporting ? (
                    <small>
                      {copyError
                        ? 'Select and copy the text manually.'
                        : 'Review before adding to repository guidance.'}
                    </small>
                  ) : (
                    <small>
                      {context.length > 4000
                        ? 'Remove items to fit the 4,000-character limit.'
                        : 'About ' + review.estimate + ' additional tokens'}
                    </small>
                  )}
                  {!exporting && review.skipped > 0 && (
                    <small>
                      {review.skipped} already in the draft. New sessions include all selected
                      items.
                    </small>
                  )}
                  {!exporting &&
                    context.length > 0 &&
                    context.length <= 4000 &&
                    !review.canAppend && <small>Shorten the draft first.</small>}
                  <textarea
                    aria-label="Review selected notes"
                    readOnly
                    value={exporting ? content : context || review.fresh}
                    rows={6}
                  />
                  <div className="note-actions">
                    <button onClick={() => preview(!exporting)}>
                      {exporting ? 'Review draft' : 'Preview Markdown'}
                    </button>
                    {exporting ? (
                      <button
                        onClick={() =>
                          void Promise.resolve()
                            .then(() => navigator.clipboard.writeText(content))
                            .then(
                              () => copy(true),
                              () => failedCopy(true),
                            )
                        }
                      >
                        {copied ? 'Copied' : 'Copy Markdown'}
                      </button>
                    ) : (
                      <>
                        <button
                          disabled={blocked || !review.canAppend}
                          onClick={() => void useNotes(false)}
                        >
                          Add context to draft
                        </button>
                        {isolate && (
                          <button
                            disabled={blocked || !review.canStart}
                            onClick={() => void useNotes(true)}
                          >
                            New session…
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </section>
              )}
              <details>
                <summary>Memory settings</summary>
                <section>
                  <small>
                    {available.length} of 64 notes · {Math.ceil(book.bytes / 1024)} of 256 KiB ·
                    Ranked locally on request
                  </small>
                  <small>
                    {available.filter((e) => reason(e, digests)).length} need review ·{' '}
                    {nodes.filter((n) => n.digest).length} mapped files · {book.hits.length} recall
                    matches
                  </small>
                  {!global && book.activityBytes > 0 && (
                    <button onClick={() => void load('clearActivity')}>
                      Clear comparison data · {Math.ceil(book.activityBytes / 1024)} KiB
                    </button>
                  )}
                  <strong>
                    {global ? 'All projects' : folder ? 'This project' : 'This session'}
                  </strong>
                  {Object.entries(features).map(([key, label]) => (
                    <label className="toggle-switch" key={key}>
                      <input
                        type="checkbox"
                        role="switch"
                        disabled={!global && books?.[1].disabled.includes(key)}
                        checked={
                          !book.disabled.includes(key) &&
                          (global || !books?.[1].disabled.includes(key))
                        }
                        onChange={(e) => {
                          search('');
                          void load('settings', {
                            disabled: e.target.checked
                              ? book.disabled.filter((k) => k !== key)
                              : [...book.disabled, key],
                          });
                        }}
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                  {!global && !!books?.[1].disabled.length && (
                    <small>Options disabled for all projects take precedence.</small>
                  )}
                </section>
              </details>
            </>
          )}
          {editing && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!canSave) return;
                void load('save', {
                  id: asCopy ? undefined : editing.id,
                  topic: editing.topic,
                  note: editing.note,
                  kind: editing.kind,
                  pinned: editing.pinned,
                  expires: editing.expires,
                  path: editing.path,
                  why: editing.why,
                  rejected: editing.kind === 'Decision' ? editing.rejected : undefined,
                  confirmGlobal: confirm,
                  digest: nodes.find((n) => n.path === editing.path)?.digest,
                  imports: reviewedImports(nodes.find((n) => n.path === editing.path)),
                });
              }}
            >
              {asCopy && (
                <p role="status">
                  Memory changed while you were editing. Saving creates a separate note. Cancel to
                  review existing notes.
                </p>
              )}
              {!global && (
                <label>
                  Category
                  <select value={editing.kind} onChange={(e) => update({ kind: e.target.value })}>
                    {['Convention', 'Constraint', 'Implementation', 'Decision', 'Preference'].map(
                      (k) => (
                        <option key={k}>{k}</option>
                      ),
                    )}
                  </select>
                </label>
              )}
              <label>
                Topic
                <input
                  required
                  maxLength={80}
                  value={editing.topic}
                  onChange={(e) => update({ topic: e.target.value })}
                />
              </label>
              <label>
                Note
                <textarea
                  required
                  maxLength={800}
                  rows={3}
                  value={editing.note}
                  onChange={(e) => update({ note: e.target.value })}
                />
              </label>
              {!global && (
                <>
                  <label>
                    Reason
                    <textarea
                      maxLength={400}
                      value={editing.why ?? ''}
                      onChange={(e) => update({ why: e.target.value })}
                    />
                  </label>
                  {editing.kind === 'Decision' && (
                    <label>
                      Alternatives considered
                      <textarea
                        maxLength={400}
                        value={editing.rejected ?? ''}
                        onChange={(e) => update({ rejected: e.target.value })}
                      />
                    </label>
                  )}
                  <label>
                    Watch a selected file
                    <select
                      value={editing.path ?? ''}
                      onChange={(e) => update({ path: e.target.value || undefined })}
                    >
                      <option value="">No file</option>
                      {[...new Set([...selected, ...(editing.path ? [editing.path] : [])])].map(
                        (p) => (
                          <option key={p} disabled={!nodes.find((n) => n.path === p)?.digest}>
                            {p}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                </>
              )}
              <label>
                Expires at the start of (UTC)
                <input
                  type="date"
                  min="1970-01-01"
                  max="9999-12-31"
                  value={
                    editing.expires != null
                      ? new Date(editing.expires).toISOString().slice(0, 10)
                      : ''
                  }
                  onChange={(e) => {
                    const expires = e.currentTarget.valueAsNumber;
                    if (!e.currentTarget.value || e.currentTarget.validity.valid)
                      update({ expires: Number.isFinite(expires) ? expires : undefined });
                  }}
                />
              </label>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={!!editing.pinned}
                  onChange={(e) => update({ pinned: e.target.checked })}
                />
                <span>Pin note</span>
              </label>
              {global && (
                <label className="toggle-switch">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={confirm}
                    onChange={(e) => approve(e.target.checked)}
                  />
                  <span>Share this preference across all projects</span>
                </label>
              )}
              <div className="note-actions">
                <button className="primary" disabled={!canSave}>
                  {asCopy ? 'Save as new note' : 'Save note'}
                </button>
                <button type="button" onClick={() => start()}>
                  Cancel
                </button>
              </div>
            </form>
          )}
        </fieldset>
      )}
    </div>
  );
}
