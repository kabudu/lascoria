import type { Json } from './types';

// Only the renderer that received the developer's launch gesture can drive this run.
// Reopening a saved plan never registers an executor.
const active = new Map<string, string>();
export const driving = (project: string, id: string) => active.get(project) === id;
export function stopRun(project: string) {
  active.delete(project);
}
export function drive(
  projectId: string,
  runId: string,
  revision: number,
  request: typeof import('./api').request,
) {
  active.set(projectId, runId);
  const current = () => driving(projectId, runId);
  const notify = () =>
    window.dispatchEvent(new CustomEvent('mission-progress', { detail: projectId }));
  let lastWait: string | undefined;
  async function step() {
    if (!current()) return;
    let attempted: { requestId: string; revision: number } | undefined;
    try {
      const result = await request('mission/advance', { projectId, runId });
      if (!current()) return;
      if (result.stop) stopRun(projectId);
      else if (result.launch) {
        attempted = { requestId: result.launch.id, revision: result.revision };
        const receipt = await request('mission/launch', result.launch.params, result.launch.id);
        if (receipt.status === 'waitingForSlot') {
          if (current()) window.setTimeout(step, 2500);
          return;
        }
        if (!['applied', 'accepted'].includes(receipt.status)) throw Error('Check launch receipt');
      }
      if (
        result.stop ||
        result.launch ||
        revision !== result.revision ||
        lastWait !== result.waitingForOutcome
      )
        notify();
      else if (result.telemetry)
        window.dispatchEvent(
          new CustomEvent('mission-sample', {
            detail: { projectId, revision, ...result.telemetry },
          }),
        );
      lastWait = result.waitingForOutcome;
      revision = result.revision;
      if (current()) window.setTimeout(step, result.launch ? 450 : 2500);
    } catch {
      if (!current()) return;
      const failure = await request('mission/failed', { projectId, runId, ...attempted }).catch(
        () => null,
      );
      if (!current()) return;
      if (failure?.changed) window.setTimeout(step, 2500);
      else stopRun(projectId);
      notify();
    }
  }
  window.setTimeout(step, 400);
}

export type Spec = {
  id: string;
  title: string;
  brief: string;
  criteria: string;
  dependsOn: string[];
  sessionId: string | null;
};
export function proposal(raw: string, existing: Spec[]): Spec[] {
  if (raw.length > 32000) throw Error('The proposal is too long.');
  const parsed: unknown = JSON.parse(
    raw
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/\s*```$/, ''),
  );
  if (!Array.isArray(parsed) || !parsed.length || parsed.length + existing.length > 12)
    throw Error('A mission can have up to 12 tasks.');
  const ids = parsed.map(() => crypto.randomUUID());
  const field = (v: unknown, max: number) => {
    if (typeof v !== 'string' || !v.trim() || v.length > max)
      throw Error('Check the task title, brief and acceptance criteria.');
    return v.trim();
  };
  return parsed.map((v, i) => {
    if (
      !Array.isArray(v?.dependsOn) ||
      v.dependsOn.length > 6 ||
      new Set(v.dependsOn).size !== v.dependsOn.length
    )
      throw Error('Invalid dependencies.');
    const dependsOn = v.dependsOn.map((n: number) => {
      if (!Number.isInteger(n) || n < 1 || n > existing.length + i)
        throw Error('Dependencies must refer to earlier tasks.');
      return n <= existing.length ? existing[n - 1].id : ids[n - existing.length - 1];
    });
    return {
      id: ids[i],
      title: field(v.title, 96),
      brief: field(v.brief, 2400),
      criteria: field(v.criteria, 1200),
      dependsOn,
      sessionId: null,
    };
  });
}

export function longest(tasks: Spec[], states: Json[]) {
  const ids = new Set(tasks.map((t) => t.id));
  const paths = new Map<string, string[]>();
  let best: string[] = [];
  for (let pass = 0; pass < tasks.length; pass++) {
    tasks.forEach((task, i) => {
      const dependencies = task.dependsOn.filter((id) => ids.has(id));
      if (paths.has(task.id) || dependencies.some((id) => !paths.has(id))) return;
      const prior =
        dependencies.map((id) => paths.get(id)!).sort((a, b) => b.length - a.length)[0] ?? [];
      const path = states[i]?.state === 'accepted' ? [] : [...prior, task.id];
      paths.set(task.id, path);
      if (path.length > best.length) best = path;
    });
  }
  return best;
}

export function revise(tasks: Spec[], additions: Spec[], before: string) {
  if (!before) return [...tasks, ...additions];
  const updated = [...tasks, ...additions].map((t) =>
    t.id === before ? { ...t, dependsOn: [...t.dependsOn, ...additions.map((a) => a.id)] } : t,
  );
  const graph = new Map(updated.map((t) => [t.id, t.dependsOn]));
  if (!graph.has(before) || graph.get(before)!.length > 6)
    throw Error('Choose a task with room for these dependencies.');
  const done = new Set<string>();
  const visit = (id: string, seen: Set<string>) => {
    if (done.has(id)) return;
    if (seen.has(id)) throw Error('The proposal creates a dependency cycle. Try another plan.');
    seen.add(id);
    for (const parent of graph.get(id) ?? []) visit(parent, seen);
    seen.delete(id);
    done.add(id);
  };
  visit(before, new Set());
  return updated;
}
