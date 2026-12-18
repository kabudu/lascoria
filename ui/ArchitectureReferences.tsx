import { useMemo } from 'react';
import type { SessionRow } from './types';
import type { Source } from './ArchitectureMap';

// Match only literal citations. No URL parsing, HTML, shell commands or inferred
// basenames. The model never supplies a path to the editor.
export function references(text: string, nodes: Source[]) {
  const paths = new Map(nodes.map((n) => [n.path, n]));
  const seen = new Set<string>();
  const refs = [];
  const pattern = /`([^`\r\n:]{1,240}):([1-9]\d{0,5})`/g;
  for (const match of text.slice(0, 32768).matchAll(pattern)) {
    const node = paths.get(match[1]);
    const line = Number(match[2]);
    if (!node || line > (node.lines ?? 0) || seen.has(match[0])) continue;
    seen.add(match[0]);
    refs.push({ path: node.path, line });
    if (refs.length === 12) break;
  }
  return refs;
}
export function ArchitectureReferences({
  session,
  turn,
  nodes,
  studio,
  trace,
}: {
  session: SessionRow;
  turn?: string;
  nodes: Source[];
  studio?: (path: string, line: number) => void;
  trace: (path: string) => void;
}) {
  const reply = (session.state.items ?? [])
    .slice(-96)
    .findLast(
      (item) =>
        item.kind === 'agentMessage' &&
        item.status === 'completed' &&
        item.turnId === turn &&
        (!item.sourceSessionId || item.sourceSessionId === session.id),
    );
  const body = reply?.displayText ?? reply?.text;
  const text = typeof body === 'string' ? body : '';
  const refs = useMemo(() => references(text, nodes), [text, nodes]);
  if (!turn || !refs.length) return null;
  return (
    <details className="arch-references">
      <summary>Muse references · {refs.length}</summary>
      <p>
        From the selected task’s latest answer. These locations exist in the scanned folder. The
        code may have changed.
      </p>
      {refs.map(({ path, line }) => (
        <div key={path + ':' + line}>
          <button onClick={() => trace(path)}>
            Trace {path}:{line}
          </button>
          {studio && <button onClick={() => studio(path, line)}>Open line {line} in Studio</button>}
        </div>
      ))}
      <details>
        <summary>Answer excerpt</summary>
        <p>
          {text.slice(0, 1200)}
          {text.length > 1200 ? '…' : ''}
        </p>
      </details>
    </details>
  );
}
