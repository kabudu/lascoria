import { test } from 'node:test';
import assert from 'node:assert/strict';
import { proposal, revise, longest, drive, driving } from '../ui/missionEngine.ts';

const item = {
  title: 'API',
  brief: 'Document the contract',
  criteria: 'One example',
  dependsOn: [],
};
test('proposals are unassigned drafts even when Muse injects authority', () => {
  const [draft] = proposal(
    JSON.stringify([
      { ...item, sessionId: 'another', permissionProfile: ':unrestricted', launch: true },
    ]),
    [],
  );
  assert.equal(draft.sessionId, null);
  assert.equal(Object.hasOwn(draft, 'permissionProfile'), false);
  assert.equal(Object.hasOwn(draft, 'launch'), false);
  for (const dependsOn of [[1], [-1], [1, 1], [1.1], ['1']])
    assert.throws(() => proposal(JSON.stringify([{ ...item, dependsOn }]), []));
  for (const raw of ['[]', 'no', ' '.repeat(32001), JSON.stringify(Array(13).fill(item))])
    assert.throws(() => proposal(raw, []));
});
test('a replanned diamond retains identity and only unfinished dependencies are critical', () => {
  const roots = proposal(JSON.stringify([item]), []);
  const follow = proposal(
    '```json\n' +
      JSON.stringify([[1], [1], [2, 3]].map((dependsOn) => ({ ...item, dependsOn }))) +
      '\n```',
    roots,
  );
  const tasks = [...roots, ...follow];
  assert.deepEqual(longest(tasks, []), [roots[0].id, follow[0].id, follow[2].id]);
  assert.deepEqual(longest(tasks, [{ state: 'accepted' }]), [follow[0].id, follow[2].id]);
  assert.deepEqual(
    longest(
      tasks,
      tasks.map(() => ({ state: 'accepted' })),
    ),
    [],
  );
});
test('the desktop retires an ambiguous dispatch without replaying it', async () => {
  const calls = [],
    pending = [];
  const old = globalThis.window;
  try {
    globalThis.window = { setTimeout: (f) => pending.push(f), dispatchEvent: () => {} };
    drive('p', 'r', 1, async (op) => {
      calls.push(op);
      if (op === 'mission/advance') return { revision: 1, launch: { params: {}, id: 'id' } };
      if (op === 'mission/launch') return { status: 'outcomeUnknown' };
    });
    await pending.shift()();
    assert.deepEqual(calls, ['mission/advance', 'mission/launch', 'mission/failed']);
    assert.equal(pending.length, 0);
    assert.equal(driving('p', 'r'), false);
  } finally {
    if (old === undefined) delete globalThis.window;
    else globalThis.window = old;
  }
});
test('proposed prerequisites preserve started work and reject downstream cycles', () => {
  const tasks = proposal(JSON.stringify([item, { ...item, dependsOn: [1] }]), []);
  const extra = proposal(JSON.stringify([item]), tasks);
  const plan = revise(tasks, extra, tasks[1].id);
  assert.equal(plan[0], tasks[0]);
  assert.deepEqual(plan[1].dependsOn, [tasks[0].id, extra[0].id]);
  assert.deepEqual(tasks[1].dependsOn, [tasks[0].id]);
  assert.throws(
    () =>
      revise(tasks, proposal(JSON.stringify([{ ...item, dependsOn: [2] }]), tasks), tasks[0].id),
    /cycle/,
  );
  assert.deepEqual(
    longest([{ ...tasks[0], dependsOn: ['deleted'] }, tasks[1]], []),
    tasks.map((t) => t.id),
  );
});
