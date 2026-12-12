import type { Json, SessionRow } from './types';
import type { OverlapScan, FileOverlap } from './TaskHandoffs';

// Observe transitions, not streamed output. The supervisor performs the actual
// fingerprint comparison. An unrelated folder must never trigger a rescan.
export function workspaceActivity(commands: Json[], session: string, folder?: string) {
  return commands
    .slice(0, 100)
    .filter(
      (c) =>
        c.sessionId === session &&
        (c.params?.folderId ?? undefined) === folder &&
        typeof c.operation === 'string' &&
        c.operation.startsWith('workspace/'),
    )
    .map((c) => [c.id, c.status, c.result?.outcome]);
}

export function nearbyChanges(
  scan: OverlapScan | undefined,
  sessions: SessionRow[],
  sessionId: string,
  folder: string | undefined,
  paths: Set<string>,
) {
  const current = (owner: FileOverlap['owners'][number]) =>
    owner.sessionId === sessionId && (owner.folderId ?? undefined) === folder;
  const open = new Set(
    sessions
      .filter(
        (row) => row.lifecycle !== 'archived' && !row.workspaceDiscarded && row.id !== sessionId,
      )
      .map((row) => row.id),
  );
  const entries = (matches: FileOverlap[]) =>
    matches
      .filter((m) => paths.has(m.path))
      .map((m) => ({ path: m.path, owners: m.owners.filter((o) => open.has(o.sessionId)) }))
      .filter((m) => m.owners.length > 0);
  return {
    shared: entries((scan?.matches ?? []).filter((m) => m.owners.some(current))),
    nearby: entries((scan?.peers ?? []).filter((m) => m.readers.some(current))),
  };
}
