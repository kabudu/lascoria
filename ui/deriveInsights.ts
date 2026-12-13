// Derive suggestions only from bounded snapshots already collected by the workspace.
// Never re-run commands, persist command text, notify externally or mutate an approval.
import type { Status, SessionRow, Json } from './types';
import type { HandoffLink, OverlapScan } from './TaskHandoffs';

export type Destination = { sessionId: string; folderId?: string; turnId?: string };
export type Insight = {
  key: string;
  runs?: string[];
  kind:
    'revision' | 'regression' | 'inconsistent' | 'failed' | 'unverified' | 'overlap' | 'handoff';
  title: string;
  detail: string;
  focus: 'delivery' | 'overlap' | 'handoffs';
  targets: Destination[];
};
function available(row: SessionRow | undefined, folder?: string | null) {
  if (!row || row.lifecycle === 'archived' || row.workspaceDiscarded) return false;
  return folder != null
    ? !!row.projectContext?.folders.some((f) => f.id === folder)
    : !row.projectContext;
}
function comparable(run: Json) {
  const r = run.result;
  return (
    run.status === 'applied' &&
    r?.contentUnchanged === true &&
    typeof r.endFilesFingerprint === 'string' &&
    r.endFilesFingerprint.length > 0 &&
    ((r.outcome === 'passed' && r.exitCode === 0) ||
      (r.outcome === 'failed' && Number.isInteger(r.exitCode) && r.exitCode !== 0))
  );
}
function checkInsight(group: Json[]): Insight | undefined {
  const run = group[0],
    r = run.result;
  if (!r || run.status !== 'applied' || !['passed', 'failed', 'timedOut'].includes(r.outcome))
    return;
  const base = {
    key: 'check:' + run.id,
    runs: [run.id],
    focus: 'delivery' as const,
    targets: [{ sessionId: run.sessionId, folderId: run.params?.folderId ?? undefined }],
  };
  if (!comparable(run))
    return {
      ...base,
      kind: 'unverified',
      title: r.outcome === 'timedOut' ? 'Check timed out' : 'Check needs another look',
      detail:
        'The run did not establish a stable result for these files. Review it before relying on it.',
    };
  if (r.outcome === 'passed') return;
  const previous = group
    .slice(1)
    .find(
      (c) => typeof run.params?.command === 'string' && c.params?.command === run.params.command,
    );
  const fallback: Insight = {
    ...base,
    kind: 'failed',
    title: 'Check failed',
    detail: 'Inspect the run and compare it with the files in this workspace.',
  };
  if (
    !previous ||
    !comparable(previous) ||
    previous.result.outcome !== 'passed' ||
    !Number.isSafeInteger(previous.result.completedAtMillis) ||
    !Number.isSafeInteger(r.startedAtMillis) ||
    previous.result.completedAtMillis > r.startedAtMillis
  )
    return fallback;
  if (previous.result.endFilesFingerprint === r.endFilesFingerprint)
    return {
      ...base,
      kind: 'inconsistent',
      runs: [run.id, previous.id],
      title: 'Same files, different result',
      detail:
        'The same command passed before. Review the environment and output before changing code.',
    };
  return {
    ...base,
    kind: 'regression',
    runs: [run.id, previous.id],
    title: 'Possible regression',
    detail:
      'The same command passed on earlier files and failed after a change. Compare the results before delivery.',
  };
}
export function insights(
  status: Status,
  overlaps?: OverlapScan,
  links: HandoffLink[] = [],
): Insight[] {
  const sessions = new Map(status.sessions.map((s) => [s.id, s]));
  const observations: Insight[] = [];
  const groups = new Map<string, Json[]>();
  for (const receipt of status.commands.slice(0, 100)) {
    if (
      receipt.operation !== 'workspace/run' ||
      !receipt.id ||
      !available(sessions.get(receipt.sessionId), receipt.params?.folderId)
    )
      continue;
    const k = JSON.stringify([
      receipt.sessionId,
      receipt.params?.folderId,
      receipt.params?.command,
    ]);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(receipt);
  }
  for (const group of groups.values()) {
    const item = checkInsight(group);
    if (item) observations.push(item);
  }
  const conflicts = new Map<string, { targets: Destination[]; paths: string[] }>();
  for (const match of overlaps?.matches.slice(0, 32) ?? []) {
    const targets = match.owners
      .filter((o) => available(sessions.get(o.sessionId), o.folderId))
      .map((o) => ({
        sessionId: o.sessionId,
        folderId: o.folderId ?? undefined,
        turnId: o.turnId ?? undefined,
      }))
      .sort((a, b) => a.sessionId.localeCompare(b.sessionId));
    if (new Set(targets.map((t) => t.sessionId)).size < 2) continue;
    const id = JSON.stringify(targets);
    if (!conflicts.has(id)) conflicts.set(id, { targets, paths: [] });
    conflicts.get(id)!.paths.push(match.path);
  }
  for (const [id, { targets, paths }] of conflicts) {
    const active = targets.filter((t) => sessions.get(t.sessionId)?.state.activeTurnId).length;
    observations.push({
      key: JSON.stringify(['overlap', id, paths.sort(), active]),
      kind: 'overlap',
      title: active > 1 ? 'Active sessions share changes' : 'Overlapping changes',
      detail:
        paths.length === 1
          ? paths[0]
          : paths.length + ' paths in the same repository. Compare before combining work.',
      targets,
      focus: 'overlap',
    });
  }
  for (const link of links.slice(0, 64)) {
    const { source, target } = link;
    const from = sessions.get(source.sessionId),
      to = sessions.get(target.sessionId);
    if (
      !available(from, source.folderId) ||
      !available(to, target.folderId) ||
      to?.state.activeTurnId
    )
      continue;
    const completed = from?.state.turns?.find((t) => t.turnId === source.turnId);
    const waiting = to?.state.turns?.find((t) => t.turnId === target.turnId);
    if (completed?.terminal !== 'completed' || !waiting || waiting.terminal === 'completed')
      continue;
    observations.push({
      key: 'handoff:' + link.id,
      kind: 'handoff',
      title: 'Source task finished',
      detail: 'Review the linked handoff before continuing the dependent task.',
      targets: [source, target],
      focus: 'handoffs',
    });
  }
  return observations;
}

// A cue describes the last inspection only, and never marks a worktree ready.
// Keep only the counts and receipt identity after the map closes.
import type { Snapshot } from './ArchitectureHistory';
export function revisionInsight(snapshot: Snapshot, target: Destination): Insight | undefined {
  if (snapshot.commit || !snapshot.observedAtMillis || !snapshot.revisionKey) return;
  const modified = snapshot.nodes.filter((n) => n.changed);
  if (!modified.length) return;
  const state = snapshot.validation?.state;
  if (state === 'passed' || state === 'running' || state === 'failed') return;
  const incoming = new Map<string, Set<string>>();
  for (const node of snapshot.nodes) {
    for (const link of node.links) {
      if (!incoming.has(link.path)) incoming.set(link.path, new Set());
      incoming.get(link.path)!.add(node.path);
    }
  }
  const seen = new Set(modified.map((n) => n.path));
  for (const file of seen) for (const consumer of incoming.get(file) ?? []) seen.add(consumer);
  const linked = seen.size - modified.length;
  if (!linked && state !== 'stale') return;
  const changes = modified.length === 1 ? 'One changed file' : modified.length + ' changed files';
  const impact = linked
    ? ' may affect ' + linked + ' other ' + (linked === 1 ? 'file' : 'files')
    : '';
  return {
    key: JSON.stringify([
      'revision',
      target.sessionId,
      target.folderId,
      snapshot.revisionKey,
      state,
      snapshot.validation?.id,
    ]),
    kind: 'revision',
    focus: 'delivery',
    targets: [target],
    title: state === 'stale' ? 'Files changed after validation' : 'Review possible impact',
    detail:
      'At the last scan: ' +
      changes +
      impact +
      '. ' +
      (snapshot.partial ? 'Only part of this folder was mapped. ' : '') +
      'Check the current files before delivery.',
  };
}
export function dismissInsight(keys: readonly string[], key: string) {
  return [...keys.filter((k) => k !== key), key].slice(-64);
}
