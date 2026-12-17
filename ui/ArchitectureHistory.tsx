import { useEffect, useState } from 'react';
import { request } from './api';
import { ArchitectureMap, type Source } from './ArchitectureMap';

const checkLabels = {
  missing: 'No matching check',
  unverified: 'Check could not be verified',
  stale: 'Files changed since check',
  passed: 'Check passed',
  failed: 'Check failed',
  running: 'Check running',
  incomplete: 'Check incomplete',
};
type Check = { state: keyof typeof checkLabels; time?: number; id?: string };
type Revision = { id: string; title: string; author: string; at: number };
export type Snapshot = {
  nodes: Source[];
  partial: boolean;
  history?: Revision[];
  validation?: Check;
  commit?: string;
  committedHere?: boolean;
  revisionKey?: string;
  observedAtMillis?: number;
};

export function CheckState({ snapshot }: { snapshot: Snapshot }) {
  const { validation: check, observedAtMillis } = snapshot;
  if (!check) return null;
  return (
    <details className="arch-check">
      <summary data-state={check.state}>{checkLabels[check.state]}</summary>
      <p>
        {check.time ? 'Run ' + new Date(check.time).toLocaleString() + '. ' : ''}
        {snapshot.commit
          ? 'Checks are matched against the committed files in this session.'
          : 'Compares the latest recorded check with the files at scan time.'}{' '}
        Only recent local runs are considered. Dependencies outside this folder are not verified.
        {observedAtMillis
          ? ' Scanned ' + new Date(observedAtMillis).toLocaleTimeString() + '.'
          : ''}
      </p>
    </details>
  );
}

type Props = {
  sessionId: string;
  folderId?: string;
  projectRevision?: number;
  entries: Revision[];
  initial?: string;
  back: () => void;
};
export function ArchitectureHistory({
  sessionId,
  folderId,
  projectRevision,
  entries,
  initial,
  back,
}: Props) {
  const [commit, choose] = useState(entries.find((e) => e.id === initial)?.id ?? entries[0].id);
  const [snapshot, set] = useState<Snapshot>();
  const [failed, fail] = useState(false);
  const [attempt, retry] = useState(0);
  const [pivot, focus] = useState('');
  const [filter, search] = useState('');
  useEffect(() => {
    let active = true;
    set(undefined);
    fail(false);
    void request<Snapshot>('architecture/read', {
      sessionId,
      folderId,
      projectRevision,
      commit,
    }).then(
      (value) => {
        if (!active) return;
        if (value.commit !== commit) {
          fail(true);
          return;
        }
        set(value);
      },
      () => {
        if (active) fail(true);
      },
    );
    return () => {
      active = false;
    };
  }, [sessionId, folderId, projectRevision, commit, attempt]);
  const entry = entries.find((item) => item.id === commit)!;
  const current = snapshot?.commit === commit ? snapshot : undefined;
  const list =
    current?.nodes
      .filter((node) => node.path.toLowerCase().includes(filter.toLowerCase()))
      .sort((a, b) => Number(b.changed) - Number(a.changed)) ?? [];
  const changed = current?.nodes.filter((n) => n.changed).length;
  return (
    <>
      <div className="arch-history-actions">
        <button onClick={back}>← Working copy</button>
        <select
          aria-label="View commit"
          value={commit}
          disabled={!failed && !current}
          onChange={(event) => {
            choose(event.target.value);
            focus('');
            search('');
          }}
        >
          {entries.map((item) => (
            <option key={item.id} value={item.id}>
              {item.id.slice(0, 8)} · {item.title}
            </option>
          ))}
        </select>
      </div>
      {failed ? (
        <p role="alert">
          This revision couldn’t be read. It may have moved out of recent history.{' '}
          <button onClick={() => retry(attempt + 1)}>Retry</button>
        </p>
      ) : !current ? (
        <p role="status">Reading committed files…</p>
      ) : (
        <>
          <small>
            Read only · {entry.author} · {new Date(entry.at * 1000).toLocaleString()} · {changed}{' '}
            mapped {changed === 1 ? 'file' : 'files'} changed in this commit
            {current.committedHere && ' · Recorded in this session'}
          </small>
          {current.partial && (
            <p role="status">Partial map. Some files or links are unavailable.</p>
          )}
          <div className="arch-grid">
            <ArchitectureMap
              key={commit}
              nodes={current.nodes}
              selected={[]}
              affected={new Set()}
              collisions={new Set()}
              pivot={pivot}
              focus={focus}
              toggle={focus}
              historical
            />
            <aside>
              <CheckState snapshot={current} />
              <input
                type="search"
                aria-label="Find a committed file"
                placeholder="Find a committed file…"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
              <div className="arch-history-files">
                {list.map((node) => (
                  <button
                    key={node.path}
                    className="arch-file"
                    title={node.path}
                    aria-pressed={node.path === pivot}
                    onClick={() => focus(node.path)}
                  >
                    <span>{node.path}</span>
                    {node.changed && <small>Changed</small>}
                  </button>
                ))}
                {!list.length && <p>No matching files.</p>}
              </div>
            </aside>
          </div>
        </>
      )}
    </>
  );
}
