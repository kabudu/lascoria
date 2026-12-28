import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { health, affected, regression, due } from '../ui/operationsModel.ts';

const service = (values, metric = 'latency') => ({
  id: 'a',
  config: {
    metric,
    limit: metric === 'throughput' ? 50 : 500,
    change: 50,
    auto: true,
    dependsOn: [],
  },
  points: values.map((value, i) => ({ value, at: (i + 1) * 60000 })),
  maintenance: [],
  muted: 0,
  checked: 0,
  failures: 0,
  deployments: [],
});
test('Replay hides future evidence, requires two observations after the latest verified fix and separates recurrence', () => {
  const s = service([100, 102, 99, 190, 1100, 110, 105, 101, 640]);
  s.deployments = [
    { at: 330000, sha: 'a' },
    { at: 375000, sha: 'b' },
  ];
  assert.equal(health(s, 180000).incidents.length, 0);
  const first = health(s, 240000);
  assert.equal(first.active.baseline, 100);
  assert.equal(first.active.critical, false);
  assert.equal(first.releases.length, 0);
  assert.equal(health(s, 300000).priority, 2);
  assert.equal(health(s, 420000).active.normal, 420000);
  const fixed = health(s, 480000);
  assert.equal(fixed.active, undefined);
  assert.equal(fixed.incidents[0].verified.sha, 'b');
  assert.equal(health(s, 540000).incidents.length, 2);
  assert.equal(health(s, 1700000).priority, 1);
});
test('Suppression, backoff and dependency traversal are bounded', () => {
  const s = service([110, 104, 105, 48, 39], 'throughput');
  s.maintenance = [[240000, 300000]];
  s.muted = 310000;
  assert.equal(health(s, 250000).label, 'Maintenance');
  assert.equal(health(s, 300000).priority, 0);
  assert.equal(health(s, 310000).priority, 1);
  assert.ok(due(s, 310000));
  s.failures = 999;
  assert.ok(!due(s, 600000));
  assert.ok(due(s, 900000));
  const b = { id: 'b', config: { dependsOn: ['a'] } },
    c = { id: 'c', config: { dependsOn: ['b'] } };
  assert.deepEqual(affected([s, c, b], 'a'), [c, b]);
});
test('The generated regression fixture fails at the observed value and passes for an in-budget measurement', async () => {
  const s = service([100, 100, 100, 200]);
  const testCase = regression(s.config, health(s, 240000).active);
  const run = (script) =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', script]);
  await assert.rejects(
    run(testCase),
    (err) => err.code === 1 && err.stdout.includes('latency stays within budget'),
  );
  await run(testCase.replace('observed = 200', 'observed = 104'));
});

test('Stale alerts persist, conflicting revision evidence never certifies recovery', () => {
  const s = service([100, 102, 99, 1010, 107, 109]);
  s.deployments = [{ at: 260000, sha: 'candidate' }];
  s.points[4].sha = 'other';
  assert.equal(health(s, 400000).active, undefined);
  assert.equal(health(s, 400000).incidents[0].verified, undefined);
  s.points.length = 4;
  assert.equal(health(s, 1500000).priority, 2);
  assert.equal(health(s, 1500000).label, 'Critical · stale');
  const cpu = service([100], 'cpu');
  cpu.config.limit = 80;
  assert.equal(health(cpu, 61000).priority, 2);
});
