// Only warm-up can settle. Once measurement starts, every sample counts.
export function sameTree(baseline, sample) {
  const parents = new Map(baseline.map((p) => [p.pid, p.ppid]));
  return sample.length === baseline.length && sample.every((p) => parents.get(p.pid) === p.ppid);
}

export async function settledBaseline(read, root, expected, pause) {
  let previous;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const rows = await read();
    const workers = rows.filter((p) => p.ppid === root);
    const ready =
      rows.some((p) => p.pid === root) &&
      workers.length === expected &&
      workers.every((p) => /^node(?:\.exe)?$/i.test(p.name));
    if (ready && previous && sameTree(previous, rows)) return rows;
    previous = ready ? rows : undefined;
    if (attempt === 6)
      throw Error(
        `Process tree did not settle: supervisor present=${rows.some((p) => p.pid === root)}, direct children=${workers.length}, expected Node workers=${expected}, total processes=${rows.length}`,
      );
    await pause();
  }
}
