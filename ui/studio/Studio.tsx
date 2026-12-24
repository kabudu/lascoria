import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import { request } from '../api';
import type { SessionRow } from '../types';
import Editor from './Editor';
import Connections from './Connections';
import Inspect from './Inspect';
import { proposal, observedWrite } from './proposal';
import Proposed from './Proposed';
import {
  codeDraft,
  edit,
  save,
  scopeFor,
  type DocumentState,
  type Location,
  type Snapshot,
} from './document';
import './studio.css';
import Preview, { type Size } from './Preview';
import RecallPanel from './Recall';
const Terminal = lazy(() => import('./Terminal'));

export type StudioTarget = {
  sessionId: string;
  folderId?: string;
  path?: string;
  line?: number;
  task: string;
  title: string;
};
type Props = {
  session: SessionRow;
  target: StudioTarget;
  revealTask?: () => void;
  close: () => void;
  draft: string;
  append: (text: string, file?: File) => void;
};
type Position = {
  url?: string;
  viewport?: Size;
  preview?: boolean;
  terminal?: boolean;
  revisions?: Record<string, string>;
  folderId?: string;
  files: Location[];
  last: string;
  at: number;
};
const compact = () => matchMedia('(max-width:950px), (max-height:600px)').matches;
const positions = new Map<string, Position>();
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
export default function Studio({ session, target, close, append, draft, revealTask }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const key = JSON.stringify([session.id, session.projectContext?.revision, target.task]);
  const [prior] = useState(() => positions.get(key));
  const folders = session.projectContext?.folders;
  const [folderId, setFolder] = useState(target.folderId ?? prior?.folderId ?? folders?.[0]?.id);
  const folder = folders?.find((f) => f.id === folderId);
  const scope = useMemo(
    () => scopeFor(session, folderId),
    [session.id, session.generation, session.projectContext?.revision, folderId],
  );
  const [docs, setDocs] = useState<DocumentState[]>([]),
    [active, setActive] = useState(0);
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  const [query, setQuery] = useState(''),
    [paths, setPaths] = useState<string[]>(),
    [picking, pick] = useState(true);
  const [ask, setAsk] = useState(false),
    [instruction, setInstruction] = useState('');
  const [leaving, leave] = useState(false),
    [focus, setFocus] = useState(false);
  const doc = docs[active];
  const [memory, recall] = useState(false);
  function handoff(text: string, file?: File) {
    if (gate.current) {
      setNotice('Wait for the file operation to finish, then add to your draft.');
      return;
    }
    if (draft.length + text.length + 2 > 16000) {
      setError('Your draft is nearly full. Shorten the selection or the existing draft.');
      return;
    }
    void finish(() => {
      append(text, file);
      close();
    }, true);
  }
  const [connections, connect] = useState(false);
  const sameFolder = prior?.folderId === folderId;
  const [preview, viewPage] = useState(sameFolder && !!prior?.preview);
  const viewport = useRef<Size>((sameFolder && prior?.viewport) || 'Desktop');
  const [server, chooseServer] = useState(0);
  const [url, address] = useState(sameFolder ? (prior?.url ?? '') : '');
  const lastFolder = useRef(folderId);
  const previewLocation = useRef(url);
  previewLocation.current = url;
  useEffect(() => {
    if (lastFolder.current !== folderId) {
      viewPage(false);
      address('');
      viewport.current = 'Desktop';
      toggle(false);
      load(false);
      connect(false);
      lastFolder.current = folderId;
    }
  }, [folderId]);

  const [terminal, toggle] = useState(sameFolder && !!prior?.terminal);
  const [used, load] = useState(terminal);
  const panels = useRef({ preview, terminal });
  panels.current = { preview, terminal };
  function consoleView() {
    recall(false);
    setFocus(false);
    load(true);
    if (!terminal && compact()) {
      viewPage(false);
      setAsk(false);
      analyze(false);
      connect(false);
    }
    toggle((v) => !v);
  }

  const [inspect, analyze] = useState(false);
  useEffect(() => analyze(false), [doc?.path, picking]);
  const dirty = docs.some((d) => d.base !== d.text);
  const views = useRef(new Map<string, EditorView>()),
    selections = useRef(new Map<string, string>());
  const latest = useRef({ docs, active, scope });
  latest.current = { docs, active, scope };
  // A recovered session invalidates edit holds. Keep the draft and require
  // a fresh revision check before re-enabling the editor.
  const generation = useRef(session.generation);
  useEffect(() => {
    if (generation.current === session.generation) return;
    generation.current = session.generation;
    setDocs((old) => old.map((d) => (d.lease ? { ...d, lease: undefined } : d)));
  }, [session.generation]);
  const mounted = useRef(false);
  const gate = useRef(false);
  const epoch = useRef(0);
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!leaving || !dialog.current) return;
    const others = Array.from(
      dialog.current.querySelectorAll<HTMLElement>(':scope > :not([role=alertdialog])'),
    );
    for (const child of others) child.inert = true;
    keep.current?.focus();
    return () => {
      for (const child of others) child.inert = false;
    };
  }, [leaving]);
  const search = useRef<HTMLInputElement>(null);
  const writable =
    session.state.current &&
    session.state.permissions?.current &&
    !session.state.activeTurnId &&
    !session.projectContextPending &&
    [':ask-me', ':auto-review', ':unrestricted'].includes(
      session.state.permissions?.permissionState?.profileId,
    );
  function patch(path: string, changes: Partial<DocumentState>) {
    setDocs((old) => old.map((d) => (d.path === path ? { ...d, ...changes } : d)));
  }
  async function run(fn: () => Promise<void>) {
    if (gate.current) return;
    epoch.current++;
    gate.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      gate.current = false;
      setBusy(false);
    }
  }
  async function release(d: DocumentState) {
    if (!d.lease) return;
    await edit(scope, 'release', { lease: d.lease });
    patch(d.path, { lease: undefined });
  }
  async function finish(next: () => void, handBack = false) {
    await run(async () => {
      for (const d of docs) {
        if (handBack) await release(d);
        else await release(d).catch(() => {});
      }
      if (!handBack) dialog.current?.close();
      next();
    });
  }
  function exit() {
    if (gate.current) return;
    if (dirty) {
      leave(true);
      return;
    }
    void finish(close);
  }
  function open(path: string, line = 1, split = false) {
    const index = docs.findIndex((d) => d.path === path);
    if (index >= 0) {
      setActive(index);
      pick(false);
      const editor = views.current.get(path);
      if (editor && line >= 1)
        editor.dispatch({
          selection: { anchor: editor.state.doc.line(Math.min(line, editor.state.doc.lines)).from },
          scrollIntoView: true,
        });
      requestAnimationFrame(() => views.current.get(path)?.focus());
      return;
    }
    if (!split && doc && doc.base !== doc.text) {
      setError('Save this file first or open the other file beside it.');
      return;
    }
    void run(async () => {
      const snap = await edit<Snapshot>(scope, 'open', { path });
      const next = { ...snap, path, line, base: snap.text };
      if (split && docs.length === 1) {
        setDocs([...docs, next]);
        setActive(1);
      } else {
        if (doc) await release(doc);
        setDocs((old) => (old.length ? old.map((d, i) => (i === active ? next : d)) : [next]));
      }
      setQuery('');
      pick(false);
    });
  }
  useEffect(() => {
    mounted.current = true;
    if (!dialog.current?.open) dialog.current?.showModal();
    const initial = target.path
      ? [{ path: target.path, line: target.line }]
      : sameFolder
        ? (prior?.files ?? [])
        : [];
    if (initial.length)
      void run(async () => {
        const results = await Promise.allSettled(
          initial.map(async (loc) => {
            const snap = await edit<Snapshot>(scope, 'open', { path: loc.path });
            return { ...snap, path: loc.path, base: snap.text, line: loc.line ?? 1 };
          }),
        );
        if (mounted.current) {
          const restored = results.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []));
          const failed = results.find((r) => r.status === 'rejected');
          if (failed) setError(message(failed.reason));
          if (!restored.length) return;
          const updated = restored.filter(
            (d) =>
              prior?.folderId === scope.folderId &&
              prior?.revisions?.[d.path] &&
              prior.revisions[d.path] !== d.revision,
          );
          if (updated.length)
            setNotice('Changed since your last visit · ' + updated.map((d) => d.path).join(', '));
          setDocs(restored);
          setActive(
            Math.max(
              0,
              restored.findIndex((f) => f.path === prior?.last),
            ),
          );
          pick(false);
        }
      });
    return () => {
      mounted.current = false;
      const { docs, scope, active } = latest.current;
      if (positions.size >= 60) positions.delete(positions.keys().next().value!);
      positions.set(key, {
        folderId: scope.folderId,
        url: previewLocation.current,
        viewport: viewport.current,
        ...panels.current,
        revisions: Object.fromEntries(docs.map((d) => [d.path, d.revision])),
        files: docs.map(({ path, line }) => ({ path, line })),
        last: docs[active]?.path,
        at: Date.now(),
      });
      for (const d of docs)
        if (d.lease) void edit(scope, 'release', { lease: d.lease }).catch(() => {});
    };
  }, []);
  useEffect(() => {
    if (!picking) return;
    let current = true;
    setPaths(undefined);
    search.current?.focus();
    const timer = setTimeout(() => {
      void request<{ paths: string[] }>('workspace/files', { ...scope, query })
        .then((v) => {
          if (current) setPaths(v.paths);
        })
        .catch((e) => {
          if (current) {
            setPaths([]);
            setError(message(e));
          }
        });
    }, 130);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [scope, query, picking]);
  useEffect(() => {
    let checking = false,
      cancelled = false;
    async function check() {
      if (checking || gate.current || document.hidden) return;
      checking = true;
      const version = epoch.current;
      const current = () => !cancelled && version === epoch.current;
      try {
        for (const d of latest.current.docs) {
          try {
            if (!current()) return;
            if (d.lease)
              await edit(scope, 'renew', { path: d.path, lease: d.lease }).catch((e) => {
                if (current() && /expired|take control/i.test(message(e)))
                  patch(d.path, { lease: undefined });
              });
            if (!current()) return;
            const { revision } = await edit<Snapshot>(scope, 'check', { path: d.path });
            if (!current()) return;
            if (revision !== d.revision && revision !== d.external?.revision) {
              const external = await edit<Snapshot>(scope, 'open', { path: d.path });
              if (!current()) return;
              setDocs((old) =>
                old.map((current) =>
                  current.path === d.path && current.revision === d.revision
                    ? { ...current, external }
                    : current,
                ),
              );
            }
          } catch (e) {
            if (current()) setError(message(e));
          }
        }
      } finally {
        checking = false;
      }
    }
    const timer = setInterval(check, 30000);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [scope]);
  async function take() {
    if (/\r(?!\n)/.test(doc.text) || (doc.text.includes('\r\n') && /(^|[^\r])\n/.test(doc.text)))
      throw Error('Mixed or legacy line endings. Normalize them before editing here.');
    const { lease } = await edit<{ lease: string }>(scope, 'claim', {
      path: doc.path,
      revision: doc.revision,
    });
    if (!mounted.current || latest.current.scope !== scope) {
      await edit(scope, 'release', { lease });
      return;
    }
    patch(doc.path, { lease });
    views.current.get(doc.path)?.focus();
  }
  async function write() {
    const saved = await save(scope, doc).catch(async (e) => {
      const disk = await edit<Snapshot>(scope, 'open', { path: doc.path }).catch(() => null);
      if (disk && disk.revision !== doc.revision) patch(doc.path, { external: disk });
      if (/expired|take control/i.test(message(e))) patch(doc.path, { lease: undefined });
      throw e;
    });
    patch(doc.path, {
      base: doc.text,
      revision: saved.revision,
      saved: true,
      replaceOnSave: false,
      external: undefined,
    });
    setNotice('Saved in ' + doc.path);
  }
  const canSave = doc?.lease && writable && !doc.external && doc.base !== doc.text;
  const selection = doc && selections.current.get(doc.path);
  const [propose, requestEdit] = useState(false);
  const [rejected, reject] = useState<string[]>([]);
  const root =
    session.managedWorkspaces?.find((w) => w.folderId === folderId)?.path ??
    folder?.path ??
    session.workspace;
  const change = useMemo(
    () => doc && proposal(doc, session.state.items ?? [], session.id, folderId),
    [doc?.revision, doc?.path, session.state.items, folderId],
  );
  const wrote = useMemo(
    () => doc && observedWrite(doc.path, root, session),
    [doc?.path, session.state.items, root],
  );
  const proposalText =
    propose && selection
      ? '\nSuggest only. Return one JSON object with path, revision, ' +
        (folderId ? 'folderId ' + JSON.stringify(folderId) + ', ' : '') +
        'before (the exact excerpt) and after (replacement text). Do not change the file.'
      : '';

  return (
    <dialog
      className="studio"
      ref={dialog}
      aria-label="Living Studio"
      onKeyDownCapture={(e) => {
        if (
          (e.target as HTMLElement).closest('.studio-xterm,select') ||
          e.key !== 'Escape' ||
          dialog.current?.querySelector('.cm-tooltip-autocomplete,.cm-panel')
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        dialog.current?.dispatchEvent(new Event('cancel', { cancelable: true }));
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (dialog.current?.querySelector('.studio-xterm :focus')) return;
        if (leaving) {
          leave(false);
          requestAnimationFrame(() => views.current.get(doc?.path)?.focus());
        } else if (memory) recall(false);
        else if (inspect) analyze(false);
        else if (connections) connect(false);
        else if (preview) viewPage(false);
        else if (terminal) toggle(false);
        else if (picking && doc) pick(false);
        else if (ask) setAsk(false);
        else if (focus) setFocus(false);
        else exit();
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && ['j', 'k'].includes(e.key.toLowerCase())) {
          e.stopPropagation();
          if (leaving) e.preventDefault();
          return;
        }
        if (leaving) return;
        if ((e.ctrlKey || e.metaKey) && e.key === '`') {
          e.preventDefault();
          consoleView();
          return;
        }
        if ((e.target as HTMLElement).closest('.studio-run')) {
          e.stopPropagation();
          return;
        }
        if (!(e.ctrlKey || e.metaKey)) return;
        if (e.key.toLowerCase() === 's') {
          e.preventDefault();
          if (canSave) void run(write);
        }
        if (e.key.toLowerCase() === 'p') {
          e.preventDefault();
          recall(false);
          pick(true);
          search.current?.focus();
        }
        if (e.key.toLowerCase() === 'f' && e.shiftKey) {
          e.preventDefault();
          recall(true);
          setFocus(false);
          return;
        }
        if (e.key === '2') {
          e.preventDefault();
          setFocus(false);
          recall(false);
          if (!preview && compact()) toggle(false);
          viewPage(!preview);
        }
        if (e.key === '1') {
          e.preventDefault();
          recall(false);
          if (doc) pick(false);
          if (compact()) {
            viewPage(false);
            toggle(false);
          }
          requestAnimationFrame(() => views.current.get(doc?.path)?.focus());
        }
      }}
    >
      <header className="studio-bar">
        <button className="quiet" disabled={busy} onClick={exit}>
          ← Back
        </button>
        <div className="studio-identity">
          <small>Living Studio</small>
          <strong title={target.title}>{target.title}</strong>
        </div>
        {folders && (
          <select
            aria-label="Studio folder"
            disabled={busy || dirty}
            value={folderId}
            onChange={(e) => {
              const id = e.target.value;
              void run(async () => {
                for (const d of docs) await release(d);
                setDocs([]);
                setActive(0);
                selections.current.clear();
                setInstruction('');
                requestEdit(false);
                reject([]);
                recall(false);
                analyze(false);
                setFolder(id);
                setPaths([]);
                setQuery('');
                pick(true);
                setAsk(false);
              });
            }}
          >
            {folders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        )}
        {!memory && !preview && (
          <button className="quiet" aria-pressed={focus} onClick={() => setFocus(!focus)}>
            {focus ? 'Show tools' : 'Hide tools'}
          </button>
        )}
      </header>
      {error && (
        <div className="studio-alert" role="alert">
          {error}
          <button className="quiet" onClick={() => setError('')}>
            Dismiss
          </button>
        </div>
      )}
      {leaving && (
        <div role="alertdialog" aria-label="Discard unsaved edits?" className="studio-alert">
          <strong>Discard unsaved edits?</strong>
          <button
            ref={keep}
            onClick={() => {
              leave(false);
              requestAnimationFrame(() => views.current.get(doc.path)?.focus());
            }}
          >
            Keep editing
          </button>
          <button onClick={() => void finish(close)}>Discard and close</button>
        </div>
      )}
      {!focus && (
        <nav className="studio-actions" aria-label="Studio tools">
          <button
            onClick={() => {
              recall(false);
              if (compact()) {
                viewPage(false);
                toggle(false);
              }
              pick(!picking || !doc);
            }}
            aria-expanded={picking}
          >
            Find a file
          </button>
          <button aria-expanded={memory} onClick={() => recall(!memory)}>
            Search project
          </button>
          <button aria-expanded={terminal} onClick={consoleView}>
            Terminal
          </button>
          <button
            aria-expanded={preview}
            onClick={() => {
              recall(false);
              if (!preview && compact()) toggle(false);
              viewPage(!preview);
            }}
          >
            Preview
          </button>
          {doc && !memory && (
            <div className="studio-document-tools">
              {/\.[cm]?[jt]sx?$/i.test(doc.path) && (
                <button aria-expanded={inspect} onClick={() => analyze(!inspect)}>
                  Inspect code
                </button>
              )}
              <button
                aria-expanded={connections}
                onClick={() => {
                  connect(!connections);
                  recall(false);
                  pick(false);
                  analyze(false);
                }}
              >
                Impact
              </button>
              <div className="studio-file-actions">
                <span className="studio-status">
                  {doc.external
                    ? 'Changed on disk'
                    : doc.lease
                      ? 'You have control'
                      : session.state.activeTurnId
                        ? 'Muse is working'
                        : doc.saved
                          ? 'Saved by you'
                          : wrote
                            ? 'Muse reported an edit'
                            : 'Viewing'}
                </span>
                {doc.lease ? (
                  <>
                    <button
                      disabled={busy || doc.text !== doc.base}
                      onClick={() => void run(() => release(doc))}
                    >
                      Release
                    </button>
                    <button
                      className="primary"
                      disabled={busy || !canSave}
                      onClick={() => void run(write)}
                    >
                      {doc.replaceOnSave ? 'Save and replace' : 'Save'}
                    </button>
                  </>
                ) : (
                  <button
                    disabled={busy || !writable || !!doc.external}
                    onClick={() => void run(take)}
                  >
                    Edit file
                  </button>
                )}
                <button onClick={() => setAsk(!ask)} aria-expanded={ask}>
                  Ask Muse
                </button>
              </div>
            </div>
          )}
        </nav>
      )}
      {memory && !focus && (
        <RecallPanel
          key={JSON.stringify([scope, target.task, doc?.path])}
          scope={scope}
          initial={(selection || doc?.path.split('/').pop()?.split('.')[0] || '')
            .trim()
            .slice(0, 160)}
          focus={doc?.path}
          existing={draft}
          open={(path, line) => {
            if (gate.current) return;
            if (doc && doc.text !== doc.base && !docs.some((d) => d.path === path)) {
              setError('Save this file before opening another.');
              return;
            }
            recall(false);
            open(path, line);
          }}
          close={() => recall(false)}
          dirty={dirty}
          busy={busy}
          draft={handoff}
        />
      )}
      <div className="studio-work" hidden={memory && !focus} data-preview={preview && !focus}>
        <div className="studio-source">
          {picking && (
            <section className="studio-picker">
              <input
                ref={search}
                aria-label="Find a project file"
                placeholder="Search project files…"
                value={query}
                onChange={(e) => {
                  setPaths(undefined);
                  setQuery(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && paths?.[0]) open(paths[0]);
                }}
              />
              <div className="studio-results">
                {!paths ? (
                  <p role="status">Finding files…</p>
                ) : paths.length === 0 ? (
                  <p role="status">
                    {query
                      ? 'No matching files. Try a shorter name.'
                      : 'No files available in this folder.'}
                  </p>
                ) : (
                  paths.map((path) => (
                    <div key={path}>
                      <button disabled={busy} onClick={() => open(path)}>
                        {path}
                      </button>
                      {docs.length === 1 && path !== doc.path && (
                        <button
                          disabled={busy}
                          aria-label={'Open beside ' + path}
                          onClick={() => open(path, 1, true)}
                        >
                          Split
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            </section>
          )}
          {doc && (
            <section className="studio-panes" hidden={picking}>
              {docs.map((d, index) => (
                <section
                  key={d.path}
                  className="studio-pane"
                  data-active={active === index}
                  onFocus={() => setActive(index)}
                  onMouseDown={() => setActive(index)}
                >
                  <header>
                    <span title={d.path}>
                      {d.base !== d.text ? '● ' : ''}
                      {d.path}
                    </span>
                    <small>Line {d.line}</small>
                    {docs.length > 1 && (
                      <button
                        aria-label={'Close ' + d.path}
                        disabled={busy || d.base !== d.text}
                        onClick={() =>
                          void run(async () => {
                            await release(d);
                            setDocs(docs.filter((f) => f !== d));
                            setActive(0);
                          })
                        }
                      >
                        ×
                      </button>
                    )}
                  </header>
                  {d.external && (
                    <details className="studio-change">
                      <summary>File changed on disk · Review</summary>
                      <pre>{d.external.text}</pre>
                      <button
                        onClick={() => {
                          patch(d.path, {
                            ...d.external!,
                            reload: (d.reload ?? 0) + 1,
                            base: d.external!.text,
                            external: undefined,
                            saved: false,
                            replaceOnSave: false,
                          });
                        }}
                      >
                        {d.text !== d.base
                          ? 'Discard my edits and use disk version'
                          : 'Use disk version'}
                      </button>
                      {d.text !== d.base && (
                        <button
                          onClick={() =>
                            patch(d.path, {
                              revision: d.external!.revision,
                              base: d.external!.text,
                              replaceOnSave: true,
                              external: undefined,
                            })
                          }
                        >
                          Replace disk version on next save
                        </button>
                      )}
                    </details>
                  )}
                  <Editor
                    key={d.reload ?? 0}
                    file={d}
                    readonly={!writable || !d.lease || busy || !!d.external}
                    register={(view) => {
                      if (view) views.current.set(d.path, view);
                      else views.current.delete(d.path);
                    }}
                    onChange={(p, selection) => {
                      selections.current.set(d.path, selection);
                      patch(d.path, p);
                    }}
                  />
                </section>
              ))}
            </section>
          )}
        </div>
        {preview && !focus && (
          <Preview
            initialSize={viewport.current}
            rememberSize={(v) => (viewport.current = v)}
            sources={docs.map((d) => d.text)}
            writable={!!writable}
            key={JSON.stringify([scope, target.task, server])}
            task={target.task || session.id}
            scope={scope}
            dirty={dirty}
            url={url}
            remember={address}
            close={() => viewPage(false)}
            open={(path, line) => {
              open(path, line);
              if (compact()) {
                viewPage(false);
                toggle(false);
              }
            }}
            busy={busy}
            draft={handoff}
          />
        )}
      </div>
      {connections && doc && !picking && !memory && !focus && (
        <Connections
          scope={scope}
          path={doc.path}
          edits={docs.filter((d) => d.text !== d.base || d.saved).map((d) => d.path)}
          open={(path, line) => open(path, line, docs.length === 1)}
          close={() => connect(false)}
        />
      )}
      {inspect && doc && !picking && !memory && !focus && (
        <Inspect
          docs={docs}
          doc={doc}
          close={() => analyze(false)}
          select={(path, offset) => {
            const view = views.current.get(path);
            view?.dispatch({ selection: { anchor: offset }, scrollIntoView: true });
            view?.focus();
            analyze(false);
          }}
          complete={(name) => {
            const view = views.current.get(doc.path);
            if (!view || view.state.readOnly || !writable || busy) return;
            const { head } = view.state.selection.main;
            const prefix = view.state.sliceDoc(0, head).match(/[\w$]+$/)?.[0] ?? '';
            const from = head - prefix.length;
            view.dispatch({
              changes: { from, to: head, insert: name },
              selection: { anchor: from + name.length },
            });
            view.focus();
            analyze(false);
          }}
        />
      )}
      {!memory &&
        !focus &&
        change &&
        !picking &&
        !doc.external &&
        doc.text === doc.base &&
        !rejected.includes(change.id) && (
          <Proposed
            key={change.id}
            edit={change}
            ready={!!(writable && doc.lease && !busy)}
            reject={() => reject((v) => [...v, change.id])}
            apply={(text) => {
              const view = views.current.get(doc.path);
              if (
                !view ||
                view.state.readOnly ||
                view.state.doc.sliceString(change.from, change.to) !== change.before
              )
                return;
              view.dispatch({
                changes: { from: change.from, to: change.to, insert: text },
                selection: { anchor: change.from },
                scrollIntoView: true,
              });
              view.focus();
            }}
          />
        )}
      {!memory && !focus && !picking && ask && doc && (
        <section className="studio-ask">
          <label>
            {selection
              ? 'Ask about selected code'
              : doc.saved
                ? 'Hand your changes back to Muse'
                : 'Ask about this file'}
            <textarea
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="What should Muse do next?"
              maxLength={2000}
            />
          </label>
          {selection && (
            <button aria-pressed={propose} onClick={() => requestEdit(!propose)}>
              Suggest an edit
            </button>
          )}
          <button
            className="primary"
            disabled={busy || !instruction.trim() || dirty || !!doc.external}
            onClick={() =>
              handoff(codeDraft(doc, selection || '', instruction + proposalText, folder?.name))
            }
          >
            Add to draft
          </button>
        </section>
      )}
      {used && (
        <Suspense
          fallback={
            <p className="studio-opening" role="status">
              Opening terminal…
            </p>
          }
        >
          <Terminal
            key={JSON.stringify([scope, target.task])}
            scope={scope}
            task={target.task || session.id}
            doc={doc}
            owner={session.displayName}
            revealTask={revealTask && !dirty && !busy ? () => void finish(revealTask) : undefined}
            visible={terminal && !focus && !memory}
            folder={root}
            open={(p, line) => {
              if (compact()) toggle(false);
              open(p, line);
            }}
            preview={(url) => {
              chooseServer((s) => s + 1);
              address(url);
              viewPage(true);
              toggle(false);
            }}
          />
        </Suspense>
      )}
      <footer role="status" data-hint={!busy && !notice && !dirty && !doc?.lease}>
        {busy
          ? 'Working…'
          : dirty
            ? 'Unsaved edits'
            : notice ||
              (doc?.lease
                ? 'Release control to let Muse work here.'
                : !doc || picking
                  ? 'Choose a file to open it in Studio.'
                  : 'Choose Edit file to pause new Muse work in this folder.')}
      </footer>
    </dialog>
  );
}
