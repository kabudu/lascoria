import { useEffect, useRef, useState } from 'react';
import { Terminal as Console } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { request } from '../api';
import { traceStream, warnings, type Span } from './trace';
import { Launch, Tree, ServiceTrace, type Run } from './Runtime';
import type { Scope, DocumentState } from './document';

type Script = { name: string; command: string };
type Scripts = { revision?: string; scripts: Script[] };
type Log = {
  cursor: number;
  data: string;
  pid: number;
  exit: number | null;
  retained: number;
  lost: boolean;
};
type Running = Run & { handle: string };
type Props = {
  scope: Scope;
  task: string;
  doc?: DocumentState;
  owner?: string;
  revealTask?: () => void;
  folder: string;
  visible: boolean;
  open: (path: string, line: number) => void;
  preview: (url: string) => void;
};
const held = new Map<string, Running>();
export default function Terminal({
  scope,
  task,
  doc,
  owner,
  revealTask,
  folder,
  visible,
  open,
  preview,
}: Props) {
  const key = JSON.stringify([scope, task]);
  const box = useRef<HTMLDivElement>(null);
  const [list, setList] = useState<Scripts>({ scripts: [] });
  const [name, choose] = useState(held.get(key)?.script ?? '');
  const [current, show] = useState(() => held.get(key));
  const [error, fail] = useState('');
  const [inspect, sample] = useState(false);
  const [mode, setMode] = useState('Launch');
  const [rows, setRows] = useState<Span[]>([]);
  const [tools, reveal] = useState(false);
  const [environment, setEnvironment] = useState('');
  const [events, record] = useState<ReturnType<typeof warnings>>([]);
  const [paused, ready] = useState(false);
  const [log, update] = useState<Log>();
  const [busy, working] = useState(false);
  const [links, link] = useState<string[]>([]);
  const [frames, trace] = useState<string[]>([]);
  const cmd = list.scripts.find((s) => s.name === name);
  function call<T>(action: string, params: object = {}) {
    return request<T>('studio/runtime', { ...scope, task, action, ...params });
  }
  function report(e: unknown) {
    fail(e instanceof Error ? e.message : String(e));
  }
  useEffect(() => {
    let live = true;
    if (!current && visible)
      void call<Scripts>('scripts')
        .then((v) => {
          if (live) {
            setList(v);
            if (!v.scripts.some((s) => s.name === name)) choose('');
          }
        })
        .catch(report);
    return () => {
      live = false;
    };
  }, [visible, current]);
  async function stop() {
    if (!current) return;
    try {
      await call('stop', { handle: current.handle });
    } catch (e) {
      if (!String(e).includes('This terminal has closed')) throw e;
    }
    setRows([]);
    held.delete(key);
    sample(false);
    record([]);
    ready(false);
    show(undefined);
    update(undefined);
    link([]);
    trace([]);
  }
  async function launch(restart: boolean, options?: Run) {
    working(true);
    fail('');
    try {
      if (current) await stop();
      if (!current || restart) {
        const settings: Run = current
          ? {
              mode: current.mode,
              script: current.script,
              entry: current.entry,
              line: current.line,
              environment: current.environment,
              revision:
                current.mode &&
                current.entry === doc?.path &&
                doc &&
                !doc.external &&
                doc.text === doc.base
                  ? doc.revision
                  : current.revision,
            }
          : {
              environment: environment || undefined,
              ...(options ?? { script: name || undefined, revision: list.revision }),
            };
        const run = await call<Running>('start', { confirmed: true, ...settings });
        const next = { ...settings, handle: run.handle };
        setEnvironment('');
        reveal(false);
        if (held.size >= 16) held.delete(held.keys().next().value!);
        held.set(key, next);
        show(next);
      }
    } catch (e) {
      report(e);
    } finally {
      working(false);
    }
  }
  useEffect(() => {
    if (!current || !box.current) return;
    const { handle, script } = current;
    let live = true,
      timer: number | undefined,
      cursor = 0,
      tail = '',
      failures = 0,
      pending = Promise.resolve();
    const term = new Console({
      disableStdin: false,
      scrollback: 500,
      screenReaderMode: true,
      fontSize: 13,
      theme: { background: '#181a29', foreground: '#f0f0ff', cursor: '#cec6ff' },
      allowProposedApi: false,
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(box.current);
    term.parser.registerOscHandler(52, () => true);
    term.parser.registerOscHandler(8, () => true);
    const observer = new ResizeObserver(() => {
      if (box.current?.clientWidth) fit.fit();
    });
    observer.observe(box.current);
    term.onResize((dim) => {
      void call('resize', { ...dim, handle }).catch(report);
    });
    term.onData((input) => {
      if ((script || current?.mode) && input !== '\x03') return;
      pending = pending
        .then(async () => {
          if (live) await call('input', { handle, input });
        })
        .catch(report);
    });
    const stream = traceStream();
    const decoder = new TextDecoder();
    const root = folder.replaceAll('\\', '/').replace(/\/$/, '') + '/';
    // Escape metacharacters in project names. Only drive and UNC paths ignore case.
    const prefix = new RegExp(
      root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
      /^(?:[a-z]:|\/\/)/i.test(root) ? 'gi' : 'g',
    );
    async function poll() {
      try {
        const frame = await call<Log>('read', { cursor, handle });
        if (!live) return;
        if (failures) {
          failures = 0;
          fail('');
        }
        if (frame.lost) term.writeln('[Earlier output expired]');
        const bytes = Uint8Array.from(atob(frame.data), (s) => s.charCodeAt(0));
        if (bytes.length || (current?.mode === 'trace' && frame.exit !== null)) {
          const chunk = decoder.decode(bytes, { stream: frame.exit === null });
          if (current?.mode !== 'trace') term.write(bytes);
          tail = (tail + chunk).slice(-12000).replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
          if (current?.mode === 'debug')
            ready(tail.lastIndexOf('Ready to step') > tail.lastIndexOf('Resuming execution'));
          record(warnings(tail));
          const urls: string[] =
            tail.match(/http:\/\/(?:127\.0\.0\.1|localhost):[0-9]{2,5}(?![\w.])/g) ?? [];
          if (current?.mode === 'trace') {
            const { rows, ports, output } = stream(chunk, frame.lost, frame.exit !== null);
            setRows(rows);
            if (output) term.write(output);
            for (const port of ports) urls.push('http://127.0.0.1:' + port);
          }
          link(Array.from(new Set(urls)).slice(-3));
          const paths =
            tail
              .replaceAll('\\', '/')
              .replace(prefix, ' ')
              .match(/(?:^|[\s(])([\w.-]+(?:\/[\w.-]+)*\.[a-z]+:\d{1,7})(?=[:)\s]|$)/gm) ?? [];
          trace(
            current?.mode === 'trace'
              ? []
              : Array.from(
                  new Set(
                    (current?.mode === 'debug' ? paths.slice(-1) : paths).map((s) =>
                      s.replace(/^[\s(]/, ''),
                    ),
                  ),
                ).slice(-4),
          );
        }
        cursor = frame.cursor;
        update((old) => (old?.cursor === cursor && old.exit === frame.exit ? old : frame));
        if (frame.exit === null || bytes.length)
          timer = window.setTimeout(
            poll,
            !document.hidden && box.current?.closest('.studio-run')?.clientWidth
              ? bytes.length
                ? 90
                : 500
              : 5000,
          );
      } catch (e) {
        if (live) {
          if (String(e).includes('This terminal has closed')) {
            setRows([]);
            held.delete(key);
            show(undefined);
            update(undefined);
            sample(false);
            record([]);
            ready(false);
            link([]);
            trace([]);
            report(e);
          } else {
            // A read failure says nothing about the process. Keep Stop available.
            if (++failures === 3) report(e);
            timer = window.setTimeout(poll, Math.min(5000, 250 * 2 ** Math.min(failures, 5)));
          }
        }
      }
    }
    void poll();
    return () => {
      live = false;
      observer.disconnect();
      window.clearTimeout(timer);
      term.dispose();
    };
  }, [current]);
  return (
    <section hidden={!visible} className="studio-run" aria-label="Task terminal">
      <div>
        {current ? (
          <>
            <strong>
              {current.entry
                ? (current.mode === 'test'
                    ? 'Tests · '
                    : current.mode === 'trace'
                      ? 'Trace · '
                      : 'Debug · ') + current.entry
                : current.script
                  ? 'npm run ' + current.script
                  : 'Local shell'}
            </strong>
            <small>
              {log?.exit != null
                ? 'Exited · ' + log.exit
                : paused
                  ? 'Paused'
                  : log
                    ? 'Running'
                    : 'Starting…'}
            </small>
            {log?.exit == null && (
              <button
                className="quiet studio-resources"
                aria-expanded={inspect}
                onClick={() => sample(!inspect)}
              >
                Resources
              </button>
            )}
            {current.mode === 'debug' &&
              log?.exit == null &&
              Object.entries({
                next: 'Step over',
                into: 'Step in',
                out: 'Step out',
                resume: 'Continue',
              }).map(([action, label]) => (
                <button
                  key={action}
                  disabled={!paused || busy}
                  onClick={() => {
                    ready(false);
                    void call('input', { handle: current.handle, input: action + '\r' }).catch(
                      (e) => {
                        ready(true);
                        report(e);
                      },
                    );
                  }}
                >
                  {label}
                </button>
              ))}
            {(current.script || current.mode) && (
              <button disabled={busy} onClick={() => void launch(true)}>
                {current.mode === 'test' ? 'Rerun' : 'Restart'}
              </button>
            )}
            <button disabled={busy} onClick={() => void launch(false)}>
              Stop
            </button>
          </>
        ) : (
          <>
            <button aria-expanded={tools} onClick={() => reveal(!tools)}>
              Runtime
            </button>
            {(!tools || mode === 'Launch') && (
              <>
                <select
                  aria-label="Run in folder"
                  value={name}
                  onChange={(e) => choose(e.target.value)}
                >
                  <option value="">Interactive shell</option>
                  {list.scripts.map((s) => (
                    <option value={s.name} key={s.name}>
                      npm run {s.name}
                    </option>
                  ))}
                </select>
                <button className="primary" disabled={busy} onClick={() => void launch(false)}>
                  {cmd ? 'Run script' : 'Start shell'}
                </button>
              </>
            )}
          </>
        )}
      </div>
      {current?.environment && <small>NODE_ENV={current.environment}</small>}
      {current && inspect && log?.exit == null && (
        <Tree handle={current.handle} active={visible} call={call} />
      )}
      {!current && tools && (
        <Launch
          mode={mode}
          set={setMode}
          environment={environment}
          setEnvironment={setEnvironment}
          busy={busy}
          call={call}
          doc={doc}
          run={(options) => void launch(false, options)}
        />
      )}
      {!current && (!tools || mode !== 'Launch') && environment && (
        <small>NODE_ENV={environment}</small>
      )}
      {!current && (!tools || mode === 'Launch') && (
        <>
          <code>{folder}</code>
          {cmd && <code>{cmd.command}</code>}
          <small>
            Runs with your computer permissions, without automatic npm hooks. Only start code you
            trust.
          </small>
        </>
      )}
      {current && (
        <>
          <div className="runtime-links">
            {links.map((u) => (
              <button key={u} onClick={() => preview(u)}>
                Preview {u.slice(7)}
              </button>
            ))}
            {frames.map((f) => (
              <button
                key={f}
                onClick={() => {
                  const [p, n] = f.split(':');
                  open(p, Number(n));
                }}
              >
                {f}
              </button>
            ))}
          </div>
          {current.mode === 'trace' && <ServiceTrace rows={rows} open={open} />}
          {current.mode === 'trace' ? (
            <details className="runtime-output">
              <summary>Server output</summary>
              <div className="studio-xterm" ref={box} />
            </details>
          ) : (
            <div className="studio-xterm" ref={box} />
          )}
          {!!events.length && (
            <details className="runtime-log">
              <summary>Warnings and errors ({events.length})</summary>
              {events.map((e, i) => (
                <article key={i}>
                  <pre>{e.message}</pre>
                  {e.file && e.line && (
                    <button className="quiet" onClick={() => open(e.file!, e.line!)}>
                      Open {e.file}:{e.line}
                    </button>
                  )}
                </article>
              ))}
            </details>
          )}
          <div>
            {revealTask && (
              <button className="quiet" onClick={revealTask}>
                Show task on map{owner ? ' · ' + owner : ''}
              </button>
            )}
            <small>Stops 90 seconds after you leave Studio. Reopen this task to reconnect.</small>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
