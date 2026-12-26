import { ArchitectureMap } from './ArchitectureMap';
import { nearbyChanges } from './architectureActivity';
import type { OverlapScan } from './TaskHandoffs';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { request } from './api';
import { relatedChecks } from './deriveInsights';
import { impact } from './ImpactPreview';
import {
  contextFor,
  reviewedImports,
  params,
  isTest,
  scopes,
  type Outcome,
  type Result,
  type Example,
  type Scope,
} from './impactEvidence';
import type { SessionRow, Json } from './types';
import './projectIntelligence.css';

type Props = {
  sessions: SessionRow[];
  session: SessionRow;
  folder?: string;
  commands: Json[];
  overlaps?: OverlapScan;
  sessionName: (r: SessionRow) => string;
  draft: string;
  append: (s: string) => void;
  read: (path: string) => void;
  memory: () => void;
  studio?: (path: string, folder?: string, line?: number) => void;
  delivery: (folder?: string, checkIds?: string[], targetId?: string) => void;
  blocked: boolean;
};
export function ProjectIntelligence(props: Props) {
  const { session, folder, sessions, sessionName } = props;
  const [query, ask] = useState('');
  const [plan, set] = useState<Outcome>();
  useEffect(() => {
    if (!session.projectContext) return;
    let active = true;
    let pending = false;
    const update = async () => {
      if (pending || document.hidden) return;
      pending = true;
      try {
        const { outcome } = await request<{ outcome: Outcome }>('workspace/outcome', {
          action: 'read',
        });
        if (active) set(outcome);
      } catch {
        if (active) set(undefined);
      } finally {
        pending = false;
      }
    };
    void update();
    const timer = setInterval(update, 15000);
    window.addEventListener('focus', update);
    document.addEventListener('visibilitychange', update);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', update);
      document.removeEventListener('visibilitychange', update);
    };
  }, [session.id, session.projectContext?.revision]);
  const options = scopes(session, folder, sessions, plan, sessionName);
  const [included, change] = useState<string[]>([]);
  const keys = options.map((s) => JSON.stringify(params(s)));
  const chosen = [0, ...included.map((id) => keys.indexOf(id)).filter((i) => i > 0)];
  const selected = chosen.map((i) => keys[i]);
  const revision = chosen.some((i) => options[i].row.id !== session.id)
    ? plan?.revision
    : undefined;
  useEffect(() => {
    change((old) =>
      old.every((id) => keys.includes(id)) ? old : old.filter((id) => keys.includes(id)),
    );
  }, [JSON.stringify(keys)]);
  return (
    <Explore
      {...props}
      query={query}
      ask={ask}
      options={options}
      chosen={chosen}
      select={(choices) => change(choices.slice(1).map((i) => keys[i]))}
      revision={revision}
      key={JSON.stringify([revision, selected])}
    />
  );
}
function Explore({
  options,
  chosen,
  select,
  revision,
  query,
  ask,
  ...props
}: Props & {
  chosen: number[];
  select: (choices: number[]) => void;
  query: string;
  ask: (s: string) => void;
  options: Scope[];
  revision?: number;
}) {
  const [results, set] = useState<Result[]>([]);
  const [authority, verify] = useState<string>();
  const [picked, pick] = useState<string[]>([]);
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [saved, notify] = useState(false);
  const [editing, edit] = useState<Example>();
  const current = useRef(true);
  const trigger = useRef<HTMLButtonElement>(null);
  const last = useRef(props);
  last.current = props;
  const sources = chosen.map((i) => options[i]);
  const input = { scopes: sources.map(params), query: query.trim(), outcomeRevision: revision };
  const context = contextFor(results, sources, picked, props.draft, query.trim());
  const reset = () => {
    notify(false);
    move({});
    verify(undefined);
    set([]);
    pick([]);
    edit(undefined);
    fail('');
  };
  const scopeKey = JSON.stringify(input);
  useEffect(() => {
    if (!authority || busy) return;
    let active = true;
    let pending = false;
    const validate = async () => {
      if (document.hidden || pending) return;
      pending = true;
      try {
        const current = await request<{ authority: string }>('architecture/intelligence', {
          ...JSON.parse(scopeKey),
          validateOnly: true,
        });
        if (current.authority !== authority) throw Error();
      } catch {
        if (active) {
          reset();
          fail('Access or saved guidance changed. Explore again.');
        }
      } finally {
        pending = false;
      }
    };
    const timer = setInterval(validate, 5000);
    window.addEventListener('focus', validate);
    document.addEventListener('visibilitychange', validate);
    return () => {
      active = false;
      clearInterval(timer);
      window.removeEventListener('focus', validate);
      document.removeEventListener('visibilitychange', validate);
    };
  }, [authority, scopeKey, busy]);
  async function run(add = false, afterSave = false) {
    wait(true);
    fail('');
    try {
      const response = await request<{ results: Result[]; authority: string }>(
        'architecture/intelligence',
        input,
      );
      if (!current.current) return;
      const fresh = response.results;
      if (add) {
        const next = contextFor(fresh, sources, picked, last.current.draft, query.trim());
        if (
          authority !== response.authority ||
          last.current.blocked ||
          !next.fits ||
          !next.content ||
          next.content !== context.content ||
          fresh.some((r, i) => r.key !== results[i]?.key || r.revision !== results[i]?.revision)
        ) {
          reset();
          verify(response.authority);
          set(fresh);
          fail('Something changed. Review the current evidence before adding it.');
          return;
        }
        last.current.append(next.content);
        return;
      }
      reset();
      notify(afterSave);
      verify(response.authority);
      set(fresh);
    } catch (reason) {
      if (current.current) {
        reset();
        const message = String(reason);
        const advice = [
          'Name a component or behaviour',
          'Shorten the question',
          'Select fewer folders',
          'Another search is running',
          'A map is already being prepared',
          'Project scan timed out. Try fewer folders.',
          'Linked projects changed. Review the project selection.',
        ].find((s) => message.includes(s));
        fail(advice ?? 'Couldn’t verify these folders. Check project access and try again.');
      }
    } finally {
      if (current.current) wait(false);
    }
  }
  useLayoutEffect(() => {
    current.current = true;
    return () => {
      current.current = false;
    };
  }, []);
  const [pivots, move] = useState<Record<number, string>>({});
  const cards = results.map((result, index) => {
    const scope = sources[index];
    const paths = [...new Set(result.hits.flatMap((hit) => (hit.path ? [hit.path] : [])))];
    const pivot = pivots[index];
    const { affected, via } = impact(result.nodes, pivots[index] ? [pivots[index]] : paths);
    const related = result.nodes.filter((n) => affected.has(n.path));
    const tests = related.filter((n) => isTest(n.path));
    const services = new Set(related.map((n) => n.service).filter((v) => v != null));
    const source = (path: string, line?: number) =>
      !result.nodes.some((n) => n.path === path && n.digest) ? (
        <code>{path} · Preview unavailable</code>
      ) : index === 0 ? (
        <button
          className="pi-source"
          onClick={() => (props.studio ? props.studio(path, scope.folder, line) : props.read(path))}
        >
          {path}
          {line ? ':' + line : ''}
        </button>
      ) : (
        <LinkedSource
          key={JSON.stringify([scopeKey, result.key, authority, path, line])}
          scope={scope}
          path={path}
          line={line ?? 1}
          digest={result.nodes.find((n) => n.path === path)?.digest}
          input={input}
          authority={authority}
        />
      );
    const { shared, nearby } = nearbyChanges(
      props.overlaps,
      props.sessions,
      scope.row.id,
      scope.folder,
      new Set(result.nodes.map((n) => n.path)),
    );
    const owners = new Map<string, string>();
    for (const match of [...shared, ...nearby]) {
      const names = match.owners.flatMap((o) => {
        const r = props.sessions.find((s) => s.id === o.sessionId);
        return r &&
          r.lifecycle !== 'archived' &&
          !r.workspaceDiscarded &&
          r.projectContext?.id === scope.row.projectContext?.id
          ? [props.sessionName(r)]
          : [];
      });
      if (names.length) owners.set(match.path, names.join(', '));
    }
    const remedies = relatedChecks(
      props.commands,
      scope.row,
      scope.folder,
      tests.map((n) => n.path),
    );
    return (
      <article key={index}>
        <header>
          <h3>{scope.name}</h3>
          <small>Scanned {new Date(result.checked).toLocaleTimeString()}</small>
        </header>
        <small>
          {result.nodes.length} {result.nodes.length === 1 ? 'file' : 'files'} mapped ·{' '}
          {result.scanned !== undefined && result.scanned !== result.nodes.length && (
            <>{result.scanned} searched · </>
          )}
          {result.partial ? 'Partial scan · ' : ''}
          {index === 0 ? 'Current folder' : 'Included by you'}
        </small>
        {pivot && (
          <div className="pi-route">
            <strong>Simulating a change to {pivot}</strong>
            <button onClick={() => move({ ...pivots, [index]: '' })}>Reset simulation</button>
          </div>
        )}
        {result.hits.length > 0 && !paths.length ? (
          <small>Only saved notes matched. No source connections to trace.</small>
        ) : result.hits.length > 0 ? (
          <>
            <div className="pi-flow">
              {[
                pivot
                  ? [1, 'Selected file']
                  : [paths.length, paths.length === 1 ? 'Match' : 'Matches'],
                [via.size, via.size === 1 ? 'Importer' : 'Importers'],
                [tests.length, tests.length === 1 ? 'Test' : 'Tests'],
              ].map(([count, label]) => (
                <div key={label}>
                  <b>{count}</b>
                  {label}
                </div>
              ))}
            </div>
            <small>
              {[...services].map((s) => s || 'Root').join(', ') || 'No service identified'} ·{' '}
              {tests.length ? 'Tests identified by name, not run' : 'No linked tests found'}
            </small>
          </>
        ) : (
          <p>
            {query.trim()
              ? 'No matches in the scanned files or current notes.'
              : 'No recognised entry point. Search for a component.'}
          </p>
        )}
        {!!paths.length && (
          <details>
            <summary>Explore connections</summary>
            <label className="pi-origin">
              Simulate changes to
              <select
                value={pivots[index] ?? ''}
                onChange={(e) => move({ ...pivots, [index]: e.target.value })}
              >
                <option value="">All matched files</option>
                {result.nodes.map((n) => (
                  <option key={n.path} value={n.path}>
                    {n.path}
                  </option>
                ))}
              </select>
            </label>
            <ArchitectureMap
              historical
              nodes={result.nodes}
              pivot={pivots[index] || paths[0]}
              selected={[]}
              affected={affected}
              collisions={new Set()}
              focus={() => {}}
              toggle={(p) => move({ ...pivots, [index]: p })}
              labels={
                new Map(
                  result.nodes.map((n) => [
                    n.path,
                    pivot === n.path
                      ? 'Simulated change'
                      : (owners.get(n.path) ??
                        (isTest(n.path)
                          ? 'Test'
                          : paths.includes(n.path)
                            ? 'Match'
                            : affected.has(n.path)
                              ? 'Possible impact'
                              : 'Dependency')),
                  ]),
                )
              }
            />
            <small>
              Names indicate sessions with overlapping changes. Select a file to follow its imports.
            </small>
          </details>
        )}
        {result.hits.map((hit) => {
          const id = index + ':' + hit.id;
          const selected = picked.includes(id);
          return (
            <section className="pi-hit" key={id}>
              <div>
                {hit.kind === 'Source' && hit.path ? (
                  source(hit.path, hit.line)
                ) : (
                  <strong>{hit.topic}</strong>
                )}
                <small>
                  {hit.kind === 'Source'
                    ? (query.trim() ? 'Matched “' + hit.matched + '”' : 'Possible entry point') +
                      (hit.path && owners.has(hit.path) ? ' · ' + owners.get(hit.path) : '')
                    : hit.kind +
                      ' · ' +
                      new Date(hit.updated).toLocaleDateString() +
                      (hit.matches?.length ? ' · ' + hit.matches.slice(0, 3).join(', ') : '')}
                </small>
                {hit.note !== hit.path && <p>{hit.note}</p>}
                {hit.why && <small>Reason · {hit.why}</small>}
                {hit.rejected && <small>Alternative · {hit.rejected}</small>}
                {hit.kind !== 'Source' && hit.path && source(hit.path)}
              </div>
              <button
                disabled={busy || !!editing}
                aria-pressed={selected}
                aria-label={
                  (selected ? 'Remove ' : 'Include ') +
                  (hit.kind === 'Source' ? hit.path : hit.topic)
                }
                onClick={() => pick(selected ? picked.filter((x) => x !== id) : [...picked, id])}
              >
                {selected ? 'Remove' : 'Include'}
              </button>
            </section>
          );
        })}
        {!!via.size && (
          <details>
            <summary>
              Follow {via.size} local import {via.size === 1 ? 'link' : 'links'}
            </summary>
            {[...via].map(([path, edge]) => (
              <div className="pi-route" key={path}>
                {source(path, edge.line)}
                <small>
                  imports {edge.path}
                  {isTest(path) ? ' · Test' : ''}
                </small>
              </div>
            ))}
          </details>
        )}
        {index === 0 && !result.warnings.length && result.hits.some((h) => h.kind !== 'Source') && (
          <button onClick={props.memory}>Review memory</button>
        )}
        {!!result.warnings.length && (
          <details>
            <summary>
              {result.warnings.length} {result.warnings.length === 1 ? 'note needs' : 'notes need'}{' '}
              review
            </summary>
            {result.warnings.map((w, i) => (
              <div className="pi-route" key={i}>
                <strong>{w.topic}</strong>
                <small>{w.reason} · Excluded from drafts</small>
                {w.path && source(w.path)}
                {!!w.removed?.length && (
                  <small>Imports no longer found · {w.removed.join(', ')}</small>
                )}
                {w.added.length > 0 && (
                  <small>New imports since review · {w.added.join(', ')}</small>
                )}
              </div>
            ))}
            {index === 0 ? (
              <button onClick={props.memory}>Review memory</button>
            ) : (
              <small>Open {scope.name} and review its project memory to update these notes.</small>
            )}
          </details>
        )}
        {index === 0 && !!result.examples.length && (
          <details>
            <summary>Review suggestions from source ({result.examples.length})</summary>
            {result.examples.map((e) => (
              <div className="pi-route" key={e.path + ':' + e.line}>
                {source(e.path, e.line)}
                <p>{e.note}</p>
                <button
                  disabled={busy || !!editing}
                  onClick={(event) => {
                    trigger.current = event.currentTarget;
                    fail('');
                    notify(false);
                    edit(e);
                    requestAnimationFrame(() => {
                      document
                        .querySelector<HTMLInputElement>('.pi-review input')
                        ?.focus({ preventScroll: true });
                      document.querySelector('.pi-review')?.scrollIntoView({ block: 'start' });
                    });
                  }}
                >
                  Review {e.kind.toLowerCase()}
                </button>
              </div>
            ))}
          </details>
        )}
        {!!remedies.length && (
          <details>
            <summary>Checks failing again</summary>
            {remedies.map((r) => (
              <div className="pi-route" key={r.id}>
                {source(r.path)}
                <small>
                  The same check for this test passed after a change on{' '}
                  {new Date(r.previous.at).toLocaleString()}. The cause is unconfirmed.
                </small>
                <small>
                  Failed run {String(r.previous.runs[1]).slice(0, 8)} · Passed run{' '}
                  {String(r.previous.id).slice(0, 8)}
                </small>
                <button
                  onClick={() =>
                    props.delivery(scope.folder, [r.id, ...r.previous.runs], scope.row.id)
                  }
                >
                  Review checks
                </button>
              </div>
            ))}
          </details>
        )}
      </article>
    );
  });
  return (
    <section className="pi" aria-label="Project intelligence">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <label htmlFor="pi-query">What could this change affect?</label>
        <div className="pi-search">
          <input
            id="pi-query"
            type="search"
            maxLength={160}
            placeholder="Try replacing the authentication provider"
            value={query}
            disabled={busy || !!editing}
            onChange={(e) => {
              reset();
              ask(e.target.value);
            }}
          />
          <button className="primary" disabled={busy || props.blocked || !!editing}>
            {busy
              ? 'Checking…'
              : results.length
                ? 'Refresh results'
                : query.trim()
                  ? 'Explore'
                  : 'Find entry points'}
          </button>
        </div>
        {options.length > 1 ? (
          <details open={chosen.length > 1}>
            <summary>
              {chosen.length} of {options.length} folders · Choose scope
            </summary>
            {options.map((scope, i) => (
              <button
                type="button"
                className="pi-folder"
                key={i}
                aria-pressed={chosen.includes(i)}
                disabled={!i || busy || !!editing || (chosen.length >= 6 && !chosen.includes(i))}
                onClick={() => {
                  reset();
                  select(chosen.includes(i) ? chosen.filter((v) => v !== i) : [...chosen, i]);
                }}
              >
                {scope.name}
                <span>{chosen.includes(i) ? 'Included' : 'Include'}</span>
              </button>
            ))}
          </details>
        ) : (
          <small>{options[0].name} · Local analysis only</small>
        )}
      </form>
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">Saved to project memory.</p>}
      {editing && (
        <Review
          example={editing}
          scope={sources[0]}
          result={results[0]}
          close={() => {
            edit(undefined);
            requestAnimationFrame(() => trigger.current?.focus());
          }}
          saved={() => {
            edit(undefined);
            void run(false, true);
          }}
        />
      )}
      {!results.length && !error && (
        <p>
          Leave the question blank for a tour of the code. Explore a change without editing files or
          contacting Muse.
        </p>
      )}
      {!!results.length && (
        <>
          <small>
            Matches suggest where to look. Import links come from local source. Runtime and
            cross-project calls may be missing.
          </small>
          {picked.length > 0 && (
            <button
              className="pi-jump"
              onClick={() => {
                const el = document.getElementById('pi-draft');
                el?.focus({ preventScroll: true });
                el?.scrollIntoView({ block: 'start' });
              }}
            >
              Review draft · {picked.length} selected
            </button>
          )}
          {cards}
          <footer id="pi-draft" tabIndex={-1}>
            <strong>Draft for Muse</strong>
            {!picked.length ? (
              <small>Include just the evidence you want to share.</small>
            ) : (
              <>
                <small>
                  About {context.estimate} tokens
                  {context.duplicates > 0 && ' · ' + context.duplicates + ' already included'}
                </small>
                {context.content ? (
                  <pre>{context.content}</pre>
                ) : (
                  <p>These excerpts are already in your draft.</p>
                )}
                {!context.fits && (
                  <p role="alert">Remove an excerpt or shorten the existing draft.</p>
                )}
                <button
                  className="primary"
                  disabled={busy || !!editing || !context.fits || !context.content || props.blocked}
                  onClick={() => void run(true)}
                >
                  Add to draft
                </button>
              </>
            )}
          </footer>
        </>
      )}
    </section>
  );
}
function Review({
  scope,
  example,
  result,
  close,
  saved,
}: {
  scope: Scope;
  example: Example;
  result: Result;
  close: () => void;
  saved: () => void;
}) {
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  return (
    <form
      className="pi-review"
      onSubmit={async (e) => {
        e.preventDefault();
        const form = e.currentTarget;
        const fields = Object.fromEntries(new FormData(form));
        wait(true);
        fail(false);
        try {
          const scan = await request<{ results: Result[] }>('architecture/intelligence', {
            query: '',
            scopes: [params(scope)],
          });
          const node = scan.results[0].nodes.find((n) => n.path === example.path);
          if (!form.isConnected) return;
          if (!node || node.digest !== example.digest) throw Error();
          await request('architecture/knowledge', {
            ...params(scope),
            action: 'save',
            revision: result.revision,
            kind: example.kind,
            ...fields,
            path: example.path,
            digest: example.digest,
            imports: reviewedImports(node),
          });
          if (form.isConnected) saved();
        } catch {
          fail(true);
        } finally {
          wait(false);
        }
      }}
    >
      <strong>
        Review {example.kind.toLowerCase()} · {example.path}:{example.line}
      </strong>
      <label>
        Topic
        <input name="topic" required maxLength={80} />
      </label>
      <label>
        Guidance
        <textarea name="note" defaultValue={example.note} required maxLength={800} />
      </label>
      <label>
        Reason
        <input name="why" required maxLength={400} />
      </label>
      {example.kind === 'Decision' && (
        <label>
          Alternatives considered
          <input name="rejected" required maxLength={400} />
        </label>
      )}
      {error && <p role="alert">Check the fields and refresh if the file or memory changed.</p>}
      <div>
        <button type="button" disabled={busy} onClick={close}>
          Cancel
        </button>{' '}
        <button className="primary" disabled={busy}>
          Save to memory
        </button>
      </div>
    </form>
  );
}

// Keep the originating draft and session selected when reading a linked folder.
function LinkedSource({
  scope,
  path,
  line,
  digest,
  input,
  authority,
}: {
  scope: Scope;
  path: string;
  line: number;
  digest?: string | null;
  input: object;
  authority?: string;
}) {
  const [busy, wait] = useState(false);
  const [text, show] = useState('');
  const [error, fail] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  async function peek() {
    if (text) {
      show('');
      return;
    }
    wait(true);
    fail(false);
    const validate = async () => {
      const status = await request<{ authority: string }>('architecture/intelligence', {
        ...input,
        validateOnly: true,
      });
      if (!authority || status.authority !== authority) throw Error();
    };
    try {
      await validate();
      if (!mounted.current) return;
      const file = await request<{ path: string; text: string }>('architecture/source', {
        ...params(scope),
        path,
        digest,
      });
      if (!mounted.current) return;
      if (file.path !== path) throw Error();
      await validate();
      if (!mounted.current) return;
      const start = Math.max(0, line - 4);
      show(
        file.text
          .split(/\r?\n/)
          .slice(start, line + 3)
          .map((s, i) => start + i + 1 + '  ' + s.slice(0, 240))
          .join('\n'),
      );
    } catch {
      fail(true);
    } finally {
      wait(false);
    }
  }
  return (
    <div>
      <button
        className="pi-source"
        disabled={busy || !digest}
        aria-expanded={!!text}
        onClick={peek}
      >
        {path}:{line}
      </button>
      {text && <pre>{text}</pre>}
      {error && <small role="alert">Source unavailable. Explore again to refresh.</small>}
    </div>
  );
}
