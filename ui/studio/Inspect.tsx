import { useEffect, useState } from 'react';
import type { Analysis } from './language.worker';
import type { DocumentState } from './document';
type Props = {
  docs: DocumentState[];
  doc: DocumentState;
  select: (path: string, offset: number) => void;
  complete: (name: string) => void;
  close: () => void;
};
export default function Inspect({ docs, doc, select, complete, close }: Props) {
  const [result, set] = useState<Analysis | string>('Checking open files…');
  const input = JSON.stringify({
    files: docs.map(({ path, text }) => ({ path, text })),
    path: doc.path,
    cursor: doc.cursor ?? 0,
  });
  const [original] = useState(input);
  const stale = original !== input;
  useEffect(() => {
    if (stale) return;
    const worker = new Worker(new URL('./language.worker.ts', import.meta.url), { type: 'module' });
    function stop() {
      worker.terminate();
      clearTimeout(timer);
    }
    const fail = () => {
      stop();
      set('Language tools unavailable for this file.');
    };
    const timer = setTimeout(fail, 8000);
    worker.onmessage = (e) => {
      stop();
      set(e.data);
    };
    worker.onerror = fail;
    worker.postMessage(JSON.parse(original));
    return stop;
  }, [original, stale]);
  return (
    <section className="studio-analysis" aria-label="Code insights">
      <div>
        <strong>Code insights</strong>
        <button className="quiet" onClick={close}>
          Close
        </button>
      </div>
      <small>TypeScript checks open files only. Other imports may appear unresolved.</small>
      {stale ? (
        <p>Selection changed. Run the check again.</p>
      ) : typeof result === 'string' ? (
        <p>{result}</p>
      ) : (
        <>
          {result.definitions.map((d) => (
            <button key={d.path + d.offset} onClick={() => select(d.path, d.offset)}>
              Definition · {d.path}:{d.line}
            </button>
          ))}
          {result.errors.length ? (
            result.errors.map((e, i) => (
              <button key={i} onClick={() => select(e.path, e.offset)}>
                Line {e.line} · {e.message}
              </button>
            ))
          ) : (
            <p>No issues found in this file.</p>
          )}
          {doc.lease && !doc.external && result.suggestions.length > 0 && (
            <div>
              <small>Complete</small>
              {result.suggestions.map((s) => (
                <button key={s} onClick={() => complete(s)}>
                  {s}
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
