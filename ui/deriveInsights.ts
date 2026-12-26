import type { Source } from './ArchitectureMap';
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
export function available(row: SessionRow | undefined, folder?: string | null) {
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
      (receipt.params?.folderId &&
        receipt.params.projectRevision !==
          sessions.get(receipt.sessionId)?.projectContext?.revision) ||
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

type Evidence = {
  id: string;
  title: string;
  detail: string;
  status: 'recovered' | 'failed' | 'inconsistent';
  runs: string[];
  at: number;
  matches: string;
};
function scopedRuns(commands: Json[], session: SessionRow, folder?: string) {
  const groups = new Map<string, Json[]>();
  if (!available(session, folder)) return groups;
  for (const c of commands.slice(0, 100)) {
    if (
      c.operation !== 'workspace/run' ||
      c.sessionId !== session.id ||
      !c.id ||
      (c.params?.folderId ?? undefined) !== folder ||
      typeof c.params?.command !== 'string'
    )
      continue;
    if (
      folder &&
      (!session.projectContext?.folders.some((f) => f.id === folder) ||
        c.params.projectRevision !== session.projectContext.revision)
    )
      continue;
    const group = groups.get(c.params.command) ?? [];
    group.push(c);
    groups.set(c.params.command, group);
  }
  return groups;
}

// A changed snapshot and a passing run are evidence, not proof of the cause.
export function relatedChecks(
  commands: Json[],
  session: SessionRow,
  folder: string | undefined,
  paths: string[],
) {
  const evidence = [];
  for (const [command, runs] of scopedRuns(commands, session, folder)) {
    const tokens = new Set(command.replaceAll('\\', '/').split(/[\s'"]+/));
    const path = paths.find((p) => tokens.has(p) || tokens.has('./' + p));
    if (!path) continue;
    const latest = runs[0];
    if (!comparable(latest) || latest.result.outcome !== 'failed') continue;
    let start = latest.result.startedAtMillis;
    for (let i = 1; i < runs.length - 1; i++) {
      const pass = runs[i],
        failure = runs[i + 1];
      if (
        !comparable(pass) ||
        !Number.isSafeInteger(start) ||
        !Number.isSafeInteger(pass.result.completedAtMillis) ||
        pass.result.completedAtMillis > start
      )
        break;
      start = pass.result.startedAtMillis;
      if (pass.result.outcome !== 'passed') continue;
      const previous = recoveries([pass, failure], session, folder)[0];
      if (previous?.status === 'recovered') {
        evidence.push({ id: latest.id, path, previous });
        break;
      }
    }
    if (evidence.length === 4) break;
  }
  return evidence;
}
export function recoveries(commands: Json[], session: SessionRow, folder?: string): Evidence[] {
  const groups = scopedRuns(commands, session, folder);
  const result: Evidence[] = [];
  for (const [command, group] of groups) {
    const [latest, ...prior] = group;
    if (
      !comparable(latest) ||
      !Number.isSafeInteger(latest.result.completedAtMillis) ||
      !Number.isSafeInteger(latest.result.startedAtMillis)
    )
      continue;
    const failures: Json[] = [];
    let start = latest.result.startedAtMillis;
    for (const run of prior) {
      if (
        !comparable(run) ||
        run.result.outcome !== 'failed' ||
        !Number.isSafeInteger(run.result.completedAtMillis) ||
        run.result.completedAtMillis > start ||
        !Number.isSafeInteger(run.result.startedAtMillis)
      )
        break;
      failures.push(run);
      start = run.result.startedAtMillis;
    }
    if (!failures.length) continue;
    const pass = latest.result.outcome === 'passed';
    const changed = failures[0].result.endFilesFingerprint !== latest.result.endFilesFingerprint;
    const runs = [latest, ...failures].map((c) => c.id);
    result.push({
      id: latest.id,
      runs,
      at: latest.result.completedAtMillis,
      status: !pass ? 'failed' : changed ? 'recovered' : 'inconsistent',
      title: !pass
        ? 'Check failed ' + runs.length + ' times'
        : changed
          ? 'Check passed after a change'
          : 'Same files, different results',
      detail: !pass
        ? 'The latest attempt still failed.'
        : changed
          ? 'The same check passed on changed files. The cause is unconfirmed.'
          : 'The same command failed and passed on identical files.',
      matches: command.slice(0, 512),
    });
  }
  return result.slice(0, 8);
}
export type Suggestion = {
  id: string;
  kind: string;
  label: string;
  reason: string;
  reference: string;
  score: number;
  turn?: string;
  file?: string;
  receipt?: Evidence;
};
export function suggestEvidence(
  query: string,
  nodes: Source[],
  selected: string[],
  session: SessionRow,
  commands: Json[],
  folder?: string,
) {
  const terms = [...new Set(query.toLowerCase().match(/[\p{L}\p{N}_-]{3,}/gu) ?? [])].slice(0, 16);
  const match = (s: string) => terms.filter((t) => s.toLowerCase().includes(t));
  const candidates: Suggestion[] = [];
  const linked = new Set(
    nodes.filter((n) => selected.includes(n.path)).flatMap((n) => n.links.map((l) => l.path)),
  );
  for (const node of nodes) {
    const hits = match(node.path);
    const related = linked.has(node.path) || node.links.some((l) => selected.includes(l.path));
    if (!node.digest || (!related && !hits.length) || selected.includes(node.path)) continue;
    candidates.push({
      id: 'file:' + node.path,
      kind: 'File',
      file: node.path,
      label: node.path,
      reason: related ? 'Linked to a selected file' : 'Matches ' + hits.join(', '),
      reference: 'File ' + node.path + ' · ' + node.digest.slice(0, 12),
      score: hits.length + (related ? 2 : 0),
    });
  }
  // Only this session's user-visible prompt titles. No tool outputs or relayed messages.
  const completed = new Set(
    session.state.turns?.filter((t) => t.terminal === 'completed').map((t) => t.turnId),
  );
  for (const item of (session.state.items ?? []).slice(-150).reverse()) {
    if (
      item.kind !== 'userMessage' ||
      !item.turnId ||
      !completed.has(item.turnId) ||
      item.sourceSessionId
    )
      continue;
    const title = String(item.displayText ?? item.text ?? '')
      .trim()
      .split('\n', 1)[0]
      .slice(0, 120);
    const hits = match(title);
    if (hits.length)
      candidates.push({
        id: 'task:' + item.turnId,
        kind: 'Earlier task',
        label: title,
        turn: item.turnId,
        reason: 'Matches ' + hits.join(', '),
        reference: 'Completed task ' + item.turnId + ' · ' + title,
        score: hits.length,
      });
  }
  for (const receipt of recoveries(commands, session, folder)) {
    const hits = match(receipt.matches);
    if (query.trim() && !hits.length) continue;
    candidates.push({
      id: 'run:' + receipt.id,
      kind: 'Validation',
      label: receipt.title,
      receipt,
      reason: receipt.detail,
      reference: receipt.title + ' · Runs ' + receipt.runs.slice(0, 4).join(', '),
      score: hits.length + 1,
    });
  }
  const seen = new Set<string>();
  return candidates
    .sort((a, b) => b.score - a.score)
    .filter((c) => {
      const key = c.kind + ':' + (c.receipt ? c.id : c.label.toLowerCase());
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 8);
}
