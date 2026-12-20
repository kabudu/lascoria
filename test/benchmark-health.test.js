import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sameTree, settledBaseline } from '../testing/benchmark-health.js';

const supervisor = { pid: 1, ppid: 0, name: 'supervisor' };
const worker = { pid: 2, ppid: 1, name: 'node.exe' };
const child = { pid: 3, ppid: 2, name: 'muse.exe' };
const tree = [supervisor, worker, child];

test('warm-up requires consecutive matching inventories after transient children leave', async () => {
  const samples = [
    [supervisor],
    [...tree, { pid: 4, ppid: 1, name: 'git.exe' }],
    tree,
    [supervisor, worker],
    tree,
    tree.toReversed(),
  ];
  const result = await settledBaseline(
    () => samples.shift(),
    1,
    1,
    () => {},
  );
  assert.equal(samples.length, 0);
  assert.ok(sameTree(result, tree));
  assert.ok(!sameTree(result, [supervisor, worker, { ...child, ppid: 1 }]));
  assert.ok(!sameTree(result, [supervisor, worker, { ...child, pid: 5 }]));
  assert.ok(!sameTree(result, [supervisor, worker]));
});
test('missing supervisor, wrong worker and persistent extra children fail after bounded sampling', async () => {
  for (const sample of [
    [worker],
    [supervisor, { ...worker, name: 'git.exe' }],
    [...tree, { pid: 5, ppid: 1, name: 'node.exe' }],
  ]) {
    let count = 0;
    await assert.rejects(
      settledBaseline(
        () => {
          count++;
          return sample;
        },
        1,
        1,
        () => {},
      ),
      /did not settle/,
    );
    assert.equal(count, 6);
  }
  await assert.rejects(
    settledBaseline(
      () => {
        throw Error('CIM failure');
      },
      1,
      1,
      () => {},
    ),
    /CIM failure/,
  );
});
