import type { Snapshot } from './ArchitectureHistory';
import type { Book } from './ProjectKnowledge';
import type { SessionRow, Json } from './types';
import { available, recoveries } from './deriveInsights';

type Props = {
  session: SessionRow;
  folder?: string;
  commands: Json[];
  snapshot: Snapshot;
  book: Book;
  openRevision: (id: string) => void;
  openNote: (id: string) => void;
  trace: (path: string) => void;
  check: () => void;
  save: () => void;
  blocked: boolean;
};
type Event = { key: string; title: string; at: number; go: () => void };
export function MemoryActivity({
  session,
  folder,
  commands,
  snapshot,
  book,
  openRevision,
  openNote,
  trace,
  check,
  save,
  blocked,
}: Props) {
  const files = Object.fromEntries(
    snapshot.nodes.flatMap((n) => (n.digest ? [[n.path, n.digest]] : [])),
  );
  const visit = snapshot.commit ? undefined : book.visit;
  const changed = visit
    ? Object.keys(files).filter(
        (path) => !Object.hasOwn(visit.files, path) || files[path] !== visit.files[path],
      )
    : [];
  const missing = visit
    ? Object.keys(visit.files).filter((path) => !Object.hasOwn(files, path))
    : [];
  const events: Event[] = [];
  for (const rev of snapshot.history ?? [])
    events.push({
      key: 'git:' + rev.id,
      title: 'Commit · ' + rev.title,
      at: rev.at * 1000,
      go: () => openRevision(rev.id),
    });
  for (const e of book.entries)
    events.push({
      key: 'note:' + e.id,
      title: e.kind + ' · ' + e.topic,
      at: e.updated,
      go: () => openNote(e.id),
    });
  const evidence = recoveries(commands, session, folder);
  for (const run of commands.slice(0, 100)) {
    if (
      !available(session, folder) ||
      typeof run.id !== 'string' ||
      !run.id ||
      run.operation !== 'workspace/run' ||
      run.sessionId !== session.id ||
      (run.params?.folderId ?? undefined) !== folder ||
      run.status !== 'applied' ||
      !Number.isSafeInteger(run.result?.completedAtMillis) ||
      (folder && run.params.projectRevision !== session.projectContext?.revision)
    )
      continue;
    const recovered = evidence.find((e) => e.id === run.id);
    if (run.result.outcome === 'failed' || recovered)
      events.push({
        key: 'run:' + run.id,
        title: (recovered?.title ?? 'Check failed') + ' · ' + run.id.slice(0, 10),
        at: run.result.completedAtMillis,
        go: check,
      });
  }
  const timeline = events.sort((a, b) => b.at - a.at).slice(0, 24);
  const recent = visit ? timeline.filter((e) => e.at > visit.at) : [];
  return (
    <>
      {visit && !!(recent.length + changed.length + missing.length) && (
        <details className="activity">
          <summary>Since your last visit</summary>
          <section>
            <small>{new Date(visit.at).toLocaleString()} · Compared with the latest map</small>
            {changed.slice(0, 8).map((path) => (
              <button key={path} onClick={() => trace(path)}>
                {Object.hasOwn(visit.files, path) ? 'Changed' : 'New to map'} · {path}
              </button>
            ))}
            {changed.length > 8 && <small>And {changed.length - 8} more files</small>}
            {missing.length > 0 && (
              <small>
                {missing.length} no longer mapped. They may be unavailable or outside this scan.
              </small>
            )}
            {recent.length > 5 && (
              <small>Showing the latest 5 of {recent.length} recent events</small>
            )}
            {recent.slice(0, 5).map((e) => (
              <button key={e.key} onClick={e.go}>
                {e.title}
              </button>
            ))}
          </section>
        </details>
      )}
      <details className="activity">
        <summary>Activity timeline</summary>
        <section>
          <small>
            Up to 24 recent events. Mark as reviewed to compare files each time you open memory.
            Only paths and fingerprints are saved. Clear comparison data to stop.
          </small>
          <button
            disabled={
              blocked || !!snapshot.commit || !snapshot.revisionKey || !Object.keys(files).length
            }
            onClick={save}
          >
            Mark as reviewed
          </button>
          {(snapshot.partial || visit?.partial) && (
            <small>Comparison covers mapped files only. Some files are outside the scan.</small>
          )}
          {visit && <small>Reviewed {new Date(visit.at).toLocaleString()}</small>}
          {timeline.map((e) => (
            <button key={e.key} onClick={e.go}>
              <small>{new Date(e.at).toLocaleString()}</small> {e.title}
            </button>
          ))}
        </section>
      </details>
    </>
  );
}
