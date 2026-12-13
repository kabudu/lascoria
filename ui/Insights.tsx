import { useEffect, useState, useMemo, useRef } from 'react';
import { request } from './api';
import type { Status, SessionRow } from './types';
import type { Snapshot } from './ArchitectureHistory';
import type { HandoffLink, OverlapScan } from './TaskHandoffs';
import {
  insights,
  revisionInsight,
  dismissInsight,
  type Insight,
  type Destination,
} from './deriveInsights';
import './insights.css';

// Only a finished turn or a workspace operation warrants an automatic inspection.
// Ignore streaming deltas, polling versions and navigation between tasks.
function signalFor(session: SessionRow | undefined, status: Status) {
  if (
    !session ||
    session.lifecycle === 'archived' ||
    session.workspaceDiscarded ||
    session.state.activeTurnId
  )
    return '';
  const last = session.state.turns?.at(-1);
  // A slower check may finish after a more recent operation in another folder.
  // Include every visible receipt transition, never its arguments or output.
  const operations = status.commands
    .slice(0, 100)
    .filter((c) => c.sessionId === session.id && c.operation?.startsWith('workspace/'))
    .map((c) => [c.id, c.status]);
  if (!last?.terminal && !operations.length) return '';
  return JSON.stringify([
    status.pid,
    session.id,
    session.generation,
    session.projectContext?.revision,
    last?.turnId,
    last?.terminal,
    operations,
  ]);
}

export function useInsights(
  session: SessionRow | undefined,
  status: Status,
  enabled: boolean,
  paused: boolean,
  overlaps: OverlapScan | undefined,
  links: HandoffLink[],
) {
  const [hidden, hide] = useState<string[]>([]);
  const [retry, refresh] = useState(0);
  const [scan, setScan] = useState<{ key: string; items: Insight[]; incomplete: boolean }>();
  const signal = enabled ? signalFor(session, status) : '';
  const key = signal && JSON.stringify([signal, retry]);
  const current = scan?.key === key ? scan : undefined;
  const busy = !!key && !current;
  const pending = useRef<Promise<unknown> | null>(null);
  const scope = JSON.stringify(session?.projectContext?.folders.map((f) => f.id) ?? [null]);
  const sessionId = session?.id,
    projectRevision = session?.projectContext?.revision;
  useEffect(() => {
    if (!busy || paused || !sessionId) return;
    let cancelled = false,
      started = false;
    let timer: number | undefined;
    async function inspect() {
      if (started || cancelled || document.hidden) return;
      started = true;
      if (pending.current) await pending.current.catch(() => {});
      const items: Insight[] = [];
      let incomplete = false;
      for (const folderId of JSON.parse(scope) as (string | null)[]) {
        if (cancelled) return;
        if (document.hidden) {
          started = false;
          return;
        }
        const target = { sessionId: sessionId!, folderId: folderId ?? undefined };
        try {
          const read = request<Snapshot>('architecture/read', { ...target, projectRevision });
          pending.current = read;
          const snapshot = await read;
          if (cancelled) return;
          const item = revisionInsight(snapshot, target);
          if (item) items.push(item);
          incomplete ||= snapshot.partial;
        } catch {
          incomplete = true;
        } finally {
          pending.current = null;
        }
      }
      if (!cancelled) setScan({ key, items, incomplete });
    }
    function schedule() {
      window.clearTimeout(timer);
      if (!document.hidden && !started) timer = window.setTimeout(() => void inspect(), 900);
    }
    schedule();
    document.addEventListener('visibilitychange', schedule);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [key, busy, paused, sessionId, projectRevision, scope]);
  useEffect(() => {
    hide([]);
    setScan(undefined);
  }, [status.pid, enabled]);
  const list = useMemo(
    () => (enabled ? [...insights(status, overlaps, links), ...(current?.items ?? [])] : []),
    [enabled, status, overlaps, links, current],
  );
  return {
    items: list.filter((i) => !hidden.includes(i.key)),
    dismissed: list.filter((i) => hidden.includes(i.key)).length,
    restore: () => hide([]),
    dismiss: (item: Insight) => hide((old) => dismissInsight(old, item.key)),
    busy,
    incomplete: current?.incomplete,
    refresh: () => refresh((n) => n + 1),
    canRefresh: !!signal,
  };
}

export function Insights({
  data,
  label,
  jump,
}: {
  data: ReturnType<typeof useInsights>;
  label: (target: Destination) => string;
  jump: (target: Destination, item: Insight) => void;
}) {
  const [limit, setLimit] = useState(6);
  const summary = useRef<HTMLParagraphElement>(null);
  return (
    <section className="insights">
      <p className="muted" ref={summary} tabIndex={-1}>
        Recent checks and linked work across sessions. File impact is checked in the selected
        session.
      </p>
      {data.items.length === 0 && !data.busy && (
        <p role="status">
          {data.dismissed ? 'No other suggestions.' : 'No suggestions from recent activity.'}
        </p>
      )}
      {data.items.slice(0, limit).map((item) => (
        <article key={item.key}>
          <div className="insight-heading">
            <h3>{item.title}</h3>{' '}
            <button
              className="insight-dismiss"
              aria-label={'Dismiss ' + item.title}
              onClick={() => {
                data.dismiss(item);
                summary.current?.focus();
              }}
            >
              Dismiss
            </button>
          </div>
          <p>{item.detail}</p>
          <div className="insight-actions">
            {item.targets.map((target, index) => (
              <button key={index} title={label(target)} onClick={() => jump(target, item)}>
                <span>
                  {item.kind === 'revision'
                    ? 'View impact'
                    : item.runs
                      ? item.runs.length === 2
                        ? 'Compare checks'
                        : 'View check'
                      : item.focus === 'handoffs'
                        ? index === 0
                          ? 'Source'
                          : 'Dependent'
                        : 'Compare'}{' '}
                  ·{' '}
                </span>
                <span className="insight-target">{label(target)}</span>
                <span aria-hidden="true">↗</span>
              </button>
            ))}
          </div>
        </article>
      ))}
      {data.items.length > limit && (
        <button onClick={() => setLimit(limit + 6)}>Show more ({data.items.length - limit})</button>
      )}
      {data.busy ? (
        <p role="status">Checking file impact…</p>
      ) : data.incomplete ? (
        <p role="status">Some files could not be checked.</p>
      ) : null}
      <div className="insight-actions insight-footer">
        {data.canRefresh && (
          <button disabled={data.busy} onClick={data.refresh}>
            Refresh file impact
          </button>
        )}
        {!!data.dismissed && (
          <button onClick={data.restore}>Show dismissed ({data.dismissed})</button>
        )}
      </div>
    </section>
  );
}
