import { useState, useEffect } from 'react';
import type { DocumentState } from './document';
type Call = <T>(action: string, params?: object) => Promise<T>;
type Catalog = { tests: string[]; databases: string[] };
type Data = { tables: string[]; columns?: string[]; rows?: (string | null)[][] };
type Process = {
  pid: number;
  parent: number | null;
  cpuMillis: number;
  residentBytes: number;
  name: string;
};
type Sample = { nodes: Process[]; processes: number };
export type Run = {
  mode?: 'test' | 'debug' | 'trace';
  entry?: string;
  line?: number;
  revision?: string;
  environment?: string;
  script?: string;
};
export function Launch({
  call,
  doc,
  run,
  busy,
  environment,
  setEnvironment,
  mode,
  set,
}: {
  call: Call;
  doc?: DocumentState;
  run: (run: Run) => void;
  busy: boolean;
  environment: string;
  setEnvironment: (s: string) => void;
  mode: string;
  set: (mode: string) => void;
}) {
  const [catalog, list] = useState<Catalog>();
  const [error, fail] = useState('');
  const [path, choose] = useState('');
  const [table, select] = useState('');
  const [data, show] = useState<Data>();
  const [loading, load] = useState(false);
  const [test, pick] = useState('');
  const [testRevision, review] = useState('');
  useEffect(() => {
    let live = true;
    review('');
    if (mode === 'Tests' && test)
      void call<{ revision: string }>('testRevision', { entry: test })
        .then((r) => {
          if (live) review(r.revision);
        })
        .catch((e) => {
          if (live) fail(String(e));
        });
    return () => {
      live = false;
    };
  }, [test, mode]);
  const [line, stopAt] = useState('1');

  useEffect(() => {
    let live = true;
    void call<Catalog>('discover')
      .then((r) => {
        if (live) {
          list(r);
          pick(r.tests[0] ?? '');
          choose(r.databases[0] ?? '');
        }
      })
      .catch((e) => {
        if (live) fail(String(e));
      });
    return () => {
      live = false;
    };
  }, []);
  useEffect(() => stopAt(String(doc?.line || 1)), [doc?.path, doc?.line]);
  async function read(name: string) {
    load(true);
    select(name);
    fail('');
    show(undefined);
    try {
      show(await call<Data>('database', { path, table: name || undefined }));
    } catch (e) {
      fail(String(e));
    } finally {
      load(false);
    }
  }
  const valid = doc && /\.[cm]?js$/.test(doc.path) && !doc.external && doc.base === doc.text;
  return (
    <section className="runtime-tools" aria-label="Runtime tools">
      <nav aria-label="Runtime actions">
        {['Launch', 'Trace', 'Debug', 'Tests', 'Data'].map((m) => (
          <button
            className="quiet"
            key={m}
            aria-pressed={mode === m}
            onClick={() => {
              fail('');
              set(m);
            }}
          >
            {m}
          </button>
        ))}
      </nav>
      {mode === 'Launch' && (
        <label>
          Launch environment
          <select value={environment} onChange={(e) => setEnvironment(e.target.value)}>
            <option value="">Default</option>
            <option value="development">Development</option>
            <option value="test">Test</option>
            <option value="production">Production</option>
          </select>
          <small>
            {environment
              ? 'NODE_ENV=' + environment + ' for this launch only.'
              : 'No environment overrides.'}
          </small>
        </label>
      )}
      {mode === 'Trace' &&
        (valid ? (
          <>
            <strong>{doc.path}</strong>
            <button
              className="primary"
              disabled={busy}
              onClick={() => run({ mode: 'trace', entry: doc.path, revision: doc.revision })}
            >
              Trace local server
            </button>
            <small>
              Runs this file with Node.js. Follow local requests and open the code that made a call.
            </small>
          </>
        ) : (
          <small>Open a saved JavaScript server file to trace requests.</small>
        ))}
      {mode === 'Debug' &&
        (valid ? (
          <>
            <strong>{doc.path}</strong>
            <label>
              Break at line
              <input
                type="number"
                min="1"
                max={doc.text.replace(/\n$/, '').split('\n').length}
                value={line}
                onChange={(e) => stopAt(e.target.value)}
              />
            </label>
            <button
              className="primary"
              disabled={
                busy ||
                !Number.isInteger(+line) ||
                +line < 1 ||
                +line > doc.text.replace(/\n$/, '').split('\n').length
              }
              onClick={() =>
                run({ mode: 'debug', entry: doc.path, line: +line, revision: doc.revision })
              }
            >
              Debug saved file
            </button>
            <small>
              Runs the file locally with Node.js. The terminal shows local values at each pause.
            </small>
          </>
        ) : (
          <small>Open a saved JavaScript file to set a breakpoint.</small>
        ))}
      {mode === 'Tests' &&
        (test ? (
          <>
            <label>
              Node test file
              <select value={test} onChange={(e) => pick(e.target.value)}>
                {catalog?.tests.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <button
              className="primary"
              disabled={busy || !testRevision}
              onClick={() => run({ mode: 'test', entry: test, revision: testRevision })}
            >
              Run with coverage
            </button>
            <small>
              Runs the selected file with the Node.js test runner. For other frameworks, choose a
              script in Launch.
            </small>
          </>
        ) : (
          <small>
            {catalog
              ? 'No JavaScript test files found. Choose a script in Launch.'
              : 'Finding tests…'}
          </small>
        ))}
      {mode === 'Data' &&
        (path ? (
          <>
            <label>
              SQLite snapshot
              <select
                disabled={loading}
                value={path}
                onChange={(e) => {
                  choose(e.target.value);
                  show(undefined);
                  select('');
                }}
              >
                {catalog?.databases.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <button disabled={loading} onClick={() => void read(data ? table : '')}>
              {loading ? 'Reading…' : data ? 'Refresh' : 'View tables'}
            </button>
            {data && (
              <label>
                Table
                <select
                  disabled={loading}
                  value={table}
                  onChange={(e) => void read(e.target.value)}
                >
                  <option value="">Choose a table</option>
                  {data.tables.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
            )}
            {data?.columns && (
              <section className="runtime-data" tabIndex={0} aria-label="Table sample">
                <table>
                  <thead>
                    <tr>
                      {data.columns.map((c, i) => (
                        <th key={i}>{c}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows?.map((r, i) => (
                      <tr key={i}>
                        {r.map((c, j) => (
                          <td key={j}>{c ?? 'NULL'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            )}
            <small>
              Read-only sample · Up to 20 rows and 12 columns. Long values are shortened.
            </small>
          </>
        ) : (
          <small>
            {catalog
              ? 'No SQLite files found among the project files shown by Git.'
              : 'Finding databases…'}
          </small>
        ))}
      {mode === 'Tests' && catalog?.tests.length === 128 && (
        <small>Showing the first 128 tests.</small>
      )}
      {mode === 'Data' && catalog?.databases.length === 64 && (
        <small>Showing the first 64 databases.</small>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export function Tree({ call, handle, active }: { call: Call; handle: string; active: boolean }) {
  const [sample, show] = useState<Sample>();
  const [error, fail] = useState('');
  useEffect(() => {
    if (!active) return;
    let live = true,
      timer: number;
    async function read() {
      if (!document.hidden) {
        try {
          const value = await call<Sample>('resources', { handle });
          if (live) {
            show(value);
            fail('');
          }
        } catch (e) {
          if (live) {
            show(undefined);
            fail(String(e));
          }
        }
      }
      if (live) timer = window.setTimeout(read, 4000);
    }
    void read();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [handle, active]);
  function branch(p: Process, depth: number): React.ReactNode {
    if (depth > 32) return null;
    const children = sample?.nodes.filter((c) => c.parent === p.pid) ?? [];
    return (
      <li key={p.pid}>
        <article>
          <strong>{p.name}</strong> <small>PID {p.pid}</small>
          <small>
            {(p.residentBytes / 1048576).toFixed(1)} MiB · {(p.cpuMillis / 1000).toFixed(2)} CPU
            seconds
          </small>
        </article>
        {children.length > 0 && <ul>{children.map((c) => branch(c, depth + 1))}</ul>}
      </li>
    );
  }
  return (
    <section className="runtime-tree" aria-label="Running processes">
      {error ? (
        <small>{error}</small>
      ) : sample ? (
        <>
          <small>
            {sample.processes > sample.nodes.length ? sample.nodes.length + ' of ' : ''}
            {sample.processes} running · Parent and child processes · Updates every 4 seconds
          </small>
          <ul>
            {sample.nodes
              .filter((n) => !sample.nodes.some((p) => p.pid === n.parent))
              .map((p) => branch(p, 0))}
          </ul>
        </>
      ) : (
        <small>Reading processes…</small>
      )}
    </section>
  );
}

export function ServiceTrace({
  rows,
  open,
}: {
  rows: import('./trace').Span[];
  open: (p: string, n: number) => void;
}) {
  const [failures, filter] = useState(false);
  const calls = rows.filter((r) => r.kind !== 'listen');
  const failed = (r: (typeof calls)[number]) => !r.status || r.status >= 400;
  const matches = calls.filter(
    (r) => !failures || failed(r) || calls.some((c) => c.parent === r.id && failed(c)),
  );
  function card(r: (typeof calls)[number]) {
    const [path, line] = r.source?.split(':') ?? [];
    return (
      <article>
        <strong>
          {r.method || 'Fetch'} · Port {r.port}
        </strong>
        <span data-failure={failed(r)}>{r.status || 'Interrupted'}</span>
        <small>{r.ms} ms</small>
        {path && (
          <button className="quiet" onClick={() => open(path, +line)}>
            {r.source}
          </button>
        )}
      </article>
    );
  }
  return (
    <section className="runtime-tree" aria-label="Service trace">
      <header>
        <strong>Local requests</strong>
        <button className="studio-resources quiet" onClick={() => filter(!failures)}>
          {failures ? 'All requests' : 'Failures only'}
        </button>
      </header>
      {!matches.length && (
        <small>{failures ? 'No failures in this sample.' : 'Waiting for a local request…'}</small>
      )}
      <ul>
        {matches
          .filter((r) => !matches.some((p) => p.kind === 'serve' && p.id === r.parent))
          .reverse()
          .map((r) => {
            const children = matches.filter((c) => c.parent === r.id);
            return (
              <li key={r.id}>
                {r.parent != null && <small>Parent outside sample</small>}
                {card(r)}
                {children.length > 0 && (
                  <ul>
                    {children.map((c) => (
                      <li key={c.id}>{card(c)}</li>
                    ))}
                  </ul>
                )}
              </li>
            );
          })}
      </ul>
      <small>
        Recent HTTP requests and local fetch calls · Fetch timing ends at response headers
      </small>
    </section>
  );
}
