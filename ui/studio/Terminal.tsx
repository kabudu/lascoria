import { useEffect, useRef, useState } from 'react';
import { Terminal as Console } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { request } from '../api';
import type { Scope } from './document';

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
type Running = { handle: string; revision?: string; script?: string };
type Props = {
  scope: Scope;
  task: string;
  folder: string;
  visible: boolean;
  open: (path: string, line: number) => void;
  preview: (url: string) => void;
};
const held = new Map<string, Running>();
export default function Terminal({ scope, task, folder, visible, open, preview }: Props) {
  const key = JSON.stringify([scope, task]);
  const box = useRef<HTMLDivElement>(null);
  const [list, setList] = useState<Scripts>({ scripts: [] });
  const [name, choose] = useState(held.get(key)?.script ?? '');
  const [current, show] = useState(() => held.get(key));
  const [error, fail] = useState('');
  const [stats, sample] = useState('');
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
    held.delete(key);
    sample('');
    show(undefined);
    update(undefined);
    link([]);
    trace([]);
  }
  async function launch(restart: boolean) {
    working(true);
    fail('');
    try {
      if (current) await stop();
      if (!current || restart) {
        const run = await call<Running>('start', {
          confirmed: true,
          script: name || undefined,
          revision: current?.revision ?? list.revision,
        });
        const next = {
          ...run,
          revision: current?.revision ?? list.revision,
          script: name || undefined,
        };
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
      if (script && input !== '\x03') return;
      pending = pending
        .then(async () => {
          if (live) await call('input', { handle, input });
        })
        .catch(report);
    });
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
        if (bytes.length) {
          term.write(bytes);
          tail = (tail + decoder.decode(bytes, { stream: true }))
            .slice(-12000)
            .replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
          const urls = tail.match(/http:\/\/(?:127\.0\.0\.1|localhost):[0-9]{2,5}(?![\w.])/g) ?? [];
          link(Array.from(new Set(urls)).slice(-3));
          const paths =
            tail
              .replaceAll('\\', '/')
              .replace(prefix, ' ')
              .match(/(?:^|[\s(])([\w.-]+(?:\/[\w.-]+)*\.[a-z]+:\d{1,7})(?=[:)\s]|$)/gm) ?? [];
          trace(Array.from(new Set(paths.map((s) => s.replace(/^[\s(]/, '')))).slice(-4));
        }
        cursor = frame.cursor;
        update((old) => (old?.cursor === cursor && old.exit === frame.exit ? old : frame));
        if (frame.exit === null || bytes.length)
          timer = window.setTimeout(
            poll,
            box.current?.clientWidth ? (bytes.length ? 90 : 500) : 5000,
          );
      } catch (e) {
        if (live) {
          if (String(e).includes('This terminal has closed')) {
            held.delete(key);
            show(undefined);
            update(undefined);
            sample('');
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
            <strong>{current.script ? 'npm run ' + current.script : 'Local shell'}</strong>
            <small>
              {log?.exit != null ? 'Exited · ' + log.exit : log ? 'Running' : 'Starting…'}
            </small>
            {log?.exit == null && (
              <button
                className="quiet studio-resources"
                onClick={() =>
                  void call<{ residentBytes: number; processes: number; cpuMillis: number }>(
                    'resources',
                    { handle: current.handle },
                  )
                    .then((r) =>
                      sample(
                        (log
                          ? 'PID ' +
                            log.pid +
                            ' · ' +
                            Math.ceil(log.retained / 1024) +
                            ' KiB log · '
                          : '') +
                          (r.residentBytes / 1048576).toFixed(1) +
                          ' MiB resident · ' +
                          (r.cpuMillis / 1000).toFixed(2) +
                          ' CPU seconds · ' +
                          r.processes +
                          (r.processes === 1 ? ' process' : ' processes'),
                      ),
                    )
                    .catch(report)
                }
              >
                Resources
              </button>
            )}
            {current.script && (
              <button disabled={busy} onClick={() => void launch(true)}>
                Restart
              </button>
            )}
            <button disabled={busy} onClick={() => void launch(false)}>
              Stop
            </button>
          </>
        ) : (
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
      </div>
      {current && stats && <small role="status">{stats}</small>}
      {!current && (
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
          <div className="studio-xterm" ref={box} />
          <div>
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
          <small>Stops 90 seconds after you leave Studio. Reopen this task to reconnect.</small>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
