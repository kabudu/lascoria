export type Commit = [string, string, string, string];
export function proposal(commits: Commit[], refs: string[][], head?: string) {
  const tags = refs.filter(([r]) => /^refs\/tags\/v\d+\.\d+\.\d+$/.test(r));
  const byId = new Map(commits.map((c) => [c[0], c]));
  let current: Commit | undefined = head ? byId.get(head) : commits[0];
  const changes: string[] = [];
  let base = '0.0.0';
  while (current && changes.length < 60) {
    const sha: string = current[0];
    const tag = tags.find((t) => t[1] === sha);
    if (tag) {
      base = tag[0].slice(11);
      break;
    }
    changes.push(current[3]);
    current = byId.get(current[1].split(' ')[0]);
  }
  const [a, b, c] = base.split('.').map(Number);
  const major = changes.some((v) => /^[\w-]+(?:\(.+?\))?!:|BREAKING CHANGE/.test(v));
  const minor = changes.some((v) => /^feat(?:\(.+?\))?:/.test(v));
  return {
    tag: major
      ? 'v' + (a + 1) + '.0.0'
      : minor
        ? 'v' + a + '.' + (b + 1) + '.0'
        : 'v' + a + '.' + b + '.' + (c + 1),
    reason: major ? 'Breaking change' : minor ? 'New feature' : 'Patch',
    base,
    notes: changes.map((s) => '- ' + s).join('\n'),
  };
}
export function impact(path: string, patch: string) {
  const additions = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'));
  const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---'));
  const hints: string[] = [];
  if (removed.some((l) => /^-\s*(?:export|pub|public)\b/.test(l)))
    hints.push('Public declarations changed. Check callers.');
  if (/migration|schema|\.sql$/i.test(path)) hints.push('Check data migration and recovery.');
  if (/test|spec/i.test(path)) hints.push('Review the expectations and run the affected tests.');
  if (/\.github\/workflows/.test(path)) hints.push('Review workflow permissions before running.');
  return [`+${additions.length}   −${removed.length}`, ...hints].join(' · ');
}
export function pairs(patch: string, split: boolean) {
  const lines = patch.split('\n');
  const rows: number[][] = [];
  for (let i = 0; i < lines.length;) {
    if (!split || !lines[i].startsWith('-') || lines[i].startsWith('--- ')) {
      rows.push([i++]);
      continue;
    }
    const start = i;
    while (lines[i]?.startsWith('-')) i++;
    const next = i;
    while (lines[i]?.startsWith('+')) i++;
    for (let j = 0; j < Math.max(next - start, i - next); j++)
      rows.push([start + j < next ? start + j : -1, next + j < i ? next + j : -1]);
  }
  return rows;
}

export function failureInfo(log: string) {
  const reference = log.match(/(?:^|\s)((?:[\w-]+\/)*[\w.-]+\.[a-z0-9]+):(\d+)(?::\d+)?\b/im);
  const hints: [RegExp, string][] = [
    [
      /cannot find module|module not found|unresolved import/i,
      'A dependency or import could not be resolved. Check the dependency versions and file path.',
    ],
    [
      /timed? ?out|timeout/i,
      'The step ran out of time. Check what it was waiting for before rerunning.',
    ],
    [
      /assertion|expected .+ received|assert_eq/i,
      'A test received an unexpected result. Compare the expected and actual values.',
    ],
    [
      /permission denied|forbidden/i,
      'The runner was refused access. Check the affected resource and workflow permissions.',
    ],
    [
      /type error|error TS\d+|mismatched types/i,
      'A type check failed. Review the declaration and its caller.',
    ],
  ];
  return {
    path: reference?.[1],
    line: reference ? Number(reference[2]) : undefined,
    hint:
      hints.find(([re]) => re.test(log))?.[1] ??
      'Review the first reported failure before rerunning this job.',
  };
}

// Maintain a lane until its parent appears. Filtered histories never draw a false edge.
export function lanes(rows: Commit[]) {
  const visible = new Set(rows.map((c) => c[0]));
  let paths: string[] = [];
  return rows.map(([sha, parents]) => {
    if (!paths.includes(sha)) paths.push(sha);
    const here = paths.indexOf(sha);
    const next = paths.filter((v) => v !== sha);
    const targets = parents.split(' ').filter((id) => visible.has(id));
    for (const id of targets.slice().reverse()) if (!next.includes(id)) next.splice(here, 0, id);
    const edges = paths.flatMap((id, i) =>
      (id === sha ? targets : [id]).map((target) => [i, next.indexOf(target)]),
    );
    const starts = paths.map((_, i) => i);
    paths = next;
    return { here, starts, edges };
  });
}
