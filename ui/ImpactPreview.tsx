import { useState } from 'react';
import type { Source } from './ArchitectureMap';

// Reverse breadth-first traversal retains one shortest explanation per file, even for cycles.
export function impact(nodes: Source[], roots: string[]) {
  const callers = new Map<string, { path: string; line: number }[]>();
  for (const source of nodes)
    for (const link of source.links) {
      const list = callers.get(link.path) ?? [];
      list.push({ path: source.path, line: link.line });
      callers.set(link.path, list);
    }
  const affected = new Set(roots);
  const via = new Map<string, { path: string; line: number }>();
  for (const target of affected) {
    for (const caller of callers.get(target) ?? []) {
      if (affected.has(caller.path)) continue;
      affected.add(caller.path);
      via.set(caller.path, { path: target, line: caller.line });
    }
  }
  return { affected, via };
}
export function ImpactPreview({
  nodes,
  selected,
  trace,
  partial,
}: {
  nodes: Source[];
  selected: string[];
  trace: (path: string) => void;
  partial: boolean;
}) {
  const [expanded, show] = useState(false);
  const [page, move] = useState(0);
  if (!selected.length) return null;
  const current = nodes.filter((n) => n.changed).map((n) => n.path);
  const baseline = impact(nodes, current);
  const next = impact(nodes, [...current, ...selected]);
  const added = nodes.filter((n) => next.affected.has(n.path) && !baseline.affected.has(n.path));
  const visible = [...added, ...nodes.filter((n) => baseline.affected.has(n.path))];
  const offset = Math.min(page * 8, Math.max(0, Math.floor((visible.length - 1) / 8) * 8));
  const group = (n: Source) =>
    n.package ?? n.service ?? (n.path.includes('/') ? n.path.split('/')[0] : 'Root');
  return (
    <details className="impact-preview" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>Preview change impact</summary>
      {expanded && (
        <div>
          <strong>
            {baseline.affected.size} → {next.affected.size} files in scope
          </strong>
          <p>
            Adding the selection to local changes reaches {added.length} more{' '}
            {added.length === 1 ? 'file' : 'files'} across {new Set(visible.map(group)).size}{' '}
            {new Set(visible.map(group)).size === 1 ? 'component' : 'components'} in total.
          </p>
          <small>
            {partial ? 'Partial map. ' : ''}Estimates follow local imports and Rust modules. Runtime
            links and external consumers may be missing.
          </small>
          {visible.slice(offset, offset + 8).map((n) => {
            const chain: string[] = [];
            let at = n.path;
            while (next.via.has(at) && chain.length < 6) {
              const edge = next.via.get(at)!;
              chain.push(at + ':' + edge.line);
              at = edge.path;
            }
            return (
              <section key={n.path}>
                <button onClick={() => trace(n.path)}>{n.path}</button>
                <small>
                  {group(n)} ·{' '}
                  {n.changed
                    ? 'Changed'
                    : selected.includes(n.path)
                      ? 'Proposed'
                      : baseline.affected.has(n.path)
                        ? 'Already affected'
                        : 'New dependency risk'}
                </small>
                {chain.length > 0 && (
                  <small>
                    {[...chain, at].join(' → ')}
                    {next.via.has(at) ? ' …' : ''}
                  </small>
                )}
              </section>
            );
          })}
          {visible.length > 8 && (
            <div className="arch-actions">
              <button disabled={!offset} onClick={() => move(offset / 8 - 1)}>
                Previous
              </button>
              <button disabled={offset + 8 >= visible.length} onClick={() => move(offset / 8 + 1)}>
                Next
              </button>
            </div>
          )}
        </div>
      )}
    </details>
  );
}
