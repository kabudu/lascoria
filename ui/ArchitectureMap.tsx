import { useState } from 'react';

export type Source = {
  service?: string | null;
  lines?: number;
  digest?: string | null;
  package?: string | null;
  path: string;
  changed: boolean;
  links: { path: string; line: number }[];
};

type Props = {
  labels?: Map<string, string>;
  tools?: React.ReactNode;
  nodes: Source[];
  selected: string[];
  affected: Set<string>;
  collisions: Set<string>;
  nearby?: Set<string>;
  historical?: boolean;
  pivot: string;
  focus: (path: string) => void;
  toggle: (path: string) => void;
};

const pageSize = 3;
const short = (path: string) => path.split('/').at(-1);

// Show one neighbourhood at a time. Each column has a fixed upper bound even for a
// barrel imported by hundreds of files. Columns repeated across a cycle stay distinct.
export function ArchitectureMap({
  labels,
  tools,
  nodes,
  selected,
  affected,
  collisions,
  nearby,
  historical,
  pivot,
  focus,
  toggle,
}: Props) {
  const [scale, zoom] = useState(1);
  const [pages, move] = useState([0, 0]);
  const center =
    nodes.find((n) => n.path === pivot) ??
    nodes.find((n) => n.changed) ??
    nodes.find((n) => n.links.length) ??
    nodes[0];
  if (!center) return <p>No supported source files found in this folder.</p>;
  const incoming = nodes.filter((n) => n.links.some((l) => l.path === center.path));
  const outgoing = nodes.filter((n) => center.links.some((l) => l.path === n.path));
  const sides = [incoming, outgoing];
  const visible = sides.map((side, i) => {
    const start = Math.min(pages[i], Math.max(0, Math.ceil(side.length / pageSize) - 1)) * pageSize;
    return side.slice(start, start + pageSize);
  });
  const height = Math.max(240, ...visible.map((side) => side.length * 98 + 48));
  const button = (node: Source, primary = false) => {
    const path = node.path;
    const chosen = selected.includes(path);
    return (
      <div className="arch-node" key={path} data-pivot={primary} data-impact={affected.has(path)}>
        <button
          className="arch-pick"
          title={labels?.has(path) ? path + ' · ' + labels.get(path) : path}
          aria-label={(historical ? 'Inspect ' : 'Select ') + path}
          aria-pressed={historical ? primary : chosen}
          disabled={!chosen && selected.length >= 12}
          onClick={() => toggle(path)}
        >
          <small>
            {labels
              ? (labels.get(path) ?? 'No match')
              : collisions.has(path)
                ? 'Overlap'
                : nearby?.has(path)
                  ? 'Changed elsewhere'
                  : node.changed
                    ? 'Changed'
                    : affected.has(path) && !chosen
                      ? 'Possible impact'
                      : path.includes('/')
                        ? path.slice(0, path.lastIndexOf('/'))
                        : 'Root'}
          </small>
          <strong>{short(path)}</strong>
        </button>
        {!primary && !historical && (
          <button
            className="arch-focus"
            aria-label={'Trace ' + path}
            title="Trace connections"
            onClick={() => {
              focus(path);
              move([0, 0]);
            }}
          >
            ◎
          </button>
        )}
      </div>
    );
  };
  return (
    <section className="arch-map" aria-label="Import map">
      {tools}
      <div className="arch-zoom">
        <strong>{center.path}</strong>
        <button
          aria-label="Zoom out"
          disabled={scale <= 0.7}
          onClick={() => zoom(Math.max(0.7, scale - 0.15))}
        >
          −
        </button>
        <button aria-label="Reset zoom" onClick={() => zoom(1)}>
          {Math.round(scale * 100)}%
        </button>
        <button
          aria-label="Zoom in"
          disabled={scale >= 1.6}
          onClick={() => zoom(Math.min(1.6, scale + 0.15))}
        >
          +
        </button>
      </div>
      <div className="arch-scroll" tabIndex={0} aria-label="Scrollable connections" role="region">
        <div className="arch-plane" style={{ zoom: scale }}>
          <div className="arch-graph" style={{ height }}>
            <svg viewBox={'0 0 660 ' + height} preserveAspectRatio="none" aria-hidden="true">
              {visible.flatMap((side, i) =>
                side.map((n, j) => {
                  const y = height / 2 + (j - (side.length - 1) / 2) * 98;
                  const x = i ? 424 : 236;
                  const end = i ? 472 : 188;
                  return (
                    <path
                      key={i + n.path}
                      d={`M${x} ${height / 2} C${x + (end - x) * 0.65} ${height / 2},${end + (x - end) * 0.65} ${y},${end} ${y}`}
                    />
                  );
                }),
              )}
            </svg>
            {visible.map((side, i) => (
              <div key={i} className={'arch-side side-' + i}>
                <span>
                  {i ? 'Imports' : 'Used by'} · {sides[i].length}
                </span>
                {side.map((n) => button(n))}
              </div>
            ))}
            <div className="arch-center">{button(center, true)}</div>
          </div>
        </div>
      </div>
      {sides.map(
        (side, i) =>
          side.length > pageSize && (
            <div className="arch-page" key={i}>
              {i ? 'Imports' : 'Used by'}
              <button
                disabled={!pages[i]}
                onClick={() => move(pages.map((p, j) => (i === j ? p - 1 : p)))}
              >
                Previous
              </button>
              <button
                disabled={(pages[i] + 1) * pageSize >= side.length}
                onClick={() => move(pages.map((p, j) => (i === j ? p + 1 : p)))}
              >
                Next
              </button>
            </div>
          ),
      )}
      <small>
        {historical
          ? 'Choose a file to trace its connections.'
          : 'Select files to ask Muse. Use ◎ to trace a neighbour.'}{' '}
        Links are inferred from imports and module declarations.
      </small>
    </section>
  );
}
