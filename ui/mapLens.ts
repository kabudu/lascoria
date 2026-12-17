import type { Book } from './ProjectKnowledge';
import type { Snapshot } from './ArchitectureHistory';
export const lenses = ['Dependencies', 'Knowledge', 'Ownership', 'Changes', 'Risk'] as const;
export type Lens = (typeof lenses)[number];

export function mapLabels(
  lens: Lens,
  snapshot: Snapshot,
  book: Book | undefined,
  overlaps: Set<string>,
  owners: Map<string, string[]>,
  affected: Set<string>,
  drift: boolean,
) {
  const labels = new Map<string, string>();
  if (lens === 'Dependencies') return labels;
  const digests = new Map(snapshot.nodes.map((n) => [n.path, n.digest]));
  if (lens === 'Knowledge' || lens === 'Risk') {
    for (const note of book?.entries ?? []) {
      if (!note.path || !digests.has(note.path)) continue;
      const stale =
        !note.eligible || (drift && (!note.digest || note.digest !== digests.get(note.path)));
      if (lens === 'Knowledge' || stale) {
        const text = stale ? 'Review note' : note.kind;
        if (!labels.has(note.path) || stale) labels.set(note.path, text + ' · ' + note.topic);
      }
    }
  }
  for (const n of snapshot.nodes) {
    const other = owners.get(n.path) ?? [];
    const local = n.changed ? ['This session'] : [];
    if (lens === 'Ownership' && (local.length || other.length))
      labels.set(n.path, [...local, ...other].join(' + '));
    if (lens === 'Changes' && (n.changed || other.length))
      labels.set(
        n.path,
        n.changed ? (other.length ? 'Here and elsewhere' : 'Changed here') : 'Changed elsewhere',
      );
    if (lens === 'Risk') {
      const reason = overlaps.has(n.path)
        ? 'Overlapping edits'
        : (labels.get(n.path) ??
          (n.changed && snapshot.validation?.state !== 'passed'
            ? 'Change needs validation'
            : affected.has(n.path) && !n.changed
              ? 'Possible impact'
              : ''));
      if (reason) labels.set(n.path, reason);
    }
  }
  return labels;
}
