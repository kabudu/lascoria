import { useEffect, useState, useMemo } from 'react';

export type NetworkEntry = {
  id: number;
  port: number;
  method: string;
  type: string;
  from?: number;
  line?: number;
  source?: string;
  status?: number;
  ms?: number;
  bytes?: number;
  failed?: boolean;
};

export function RequestTrace({
  entries,
  open,
}: {
  entries: NetworkEntry[];
  open: (path: string, line: number) => void;
}) {
  const [errors, filter] = useState(false);
  const rows = entries.filter((r) => !errors || r.failed || (r.status ?? 0) >= 400);
  return (
    <details className="runtime-trace">
      <summary>Local requests ({entries.length})</summary>
      <button onClick={() => filter(!errors)}>
        {errors ? 'Show all requests' : 'Failures only'}
      </button>
      {!rows.length && <p>No failed requests in this sample.</p>}
      {rows
        .slice()
        .reverse()
        .map((r) => (
          <article key={r.id}>
            <header>
              <small>#{r.id}</small>
              <strong>
                {r.method} · {r.type}
              </strong>
              <span>
                {r.failed ? 'Failed' : (r.status ?? (r.ms == null ? 'Pending' : 'Unknown'))}
              </span>
            </header>
            <small>
              {r.from ? 'Redirect from #' + r.from : 'Preview'} → Port {r.port}
              {r.ms != null ? ' · ' + r.ms + ' ms' : ''}
              {r.bytes != null ? ' · ' + r.bytes.toLocaleString() + ' bytes' : ''}
            </small>
            {r.source && r.line && (
              <button onClick={() => open(r.source!, r.line!)}>
                Open caller {r.source}:{r.line}
              </button>
            )}
          </article>
        ))}
      <small>Latest 32 local page and API requests. Timings cover the browser only.</small>
    </details>
  );
}

async function pixels(src: string) {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d');
  if (!ctx || canvas.width * canvas.height > 1280 * 800) throw Error();
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
export function Difference({ a, b }: { a: string; b: string }) {
  const [label, set] = useState('');
  const baseline = useMemo(() => pixels(a), [a]);
  useEffect(() => {
    let live = true;
    set('');
    void Promise.all([baseline, pixels(b)])
      .then(async ([first, next]) => {
        if (!live) return;
        if (first.width !== next.width || first.height !== next.height) throw Error();
        let changes = 0;
        for (let i = 0; i < first.data.length; i += 4) {
          if (i && i % 524288 === 0) {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            if (!live) return;
          }
          for (let k = i; k < i + 3; k++)
            if (Math.abs(first.data[k] - next.data[k]) > 24) {
              changes++;
              break;
            }
        }
        set(
          changes
            ? changes.toLocaleString() +
                ' pixels changed (' +
                ((400 * changes) / first.data.length).toLocaleString(undefined, {
                  maximumFractionDigits: 2,
                }) +
                '%)'
            : 'No visible pixel changes',
        );
      })
      .catch(() => {
        if (live) set('Could not compare these frames.');
      });
    return () => {
      live = false;
    };
  }, [baseline, b]);
  return (
    <small>
      {label || 'Comparing frames…'}
      {label && !label.startsWith('Could') ? ' · Minor colour differences ignored' : ''}
    </small>
  );
}
