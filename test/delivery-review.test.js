import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lanes, proposal, impact, failureInfo, pairs } from '../ui/deliveryReview.ts';

test('Delivery traces parents across branches and proposes from the selected HEAD only', () => {
  const rows = [
    ['other', 'base', '42', 'feat!: different release'],
    ['current', 'base other', '41', 'feat: show tax'],
    ['base', '', '38', 'initial'],
  ];
  const next = proposal(rows, [['refs/tags/v1.3.0', 'base']], 'current');
  assert.equal(next.tag, 'v1.4.0');
  assert.doesNotMatch(next.notes, /different/);
  assert.equal(proposal(rows, [], 'other').tag, 'v1.0.0');
  const graph = lanes([rows[1], rows[0], rows[2]]);
  assert.equal(graph[0].edges.length, 2);
  assert.equal(graph[1].edges.length, 2);
  assert.equal(graph[2].edges.length, 0);
  assert.equal(lanes([rows[1]])[0].edges.length, 0);
});
test('Review keeps line positions and recognises source references and likely impact', () => {
  assert.deepEqual(pairs('@@\n-a\n-b\n+c', true), [[0], [1, 3], [2, -1]]);
  assert.match(impact('example.ts', '-export const tax = 5'), /Public/);
  const info = failureInfo('error TS1344 src/checkout.ts:32:2');
  assert.equal(info.path, 'src/checkout.ts');
  assert.equal(info.line, 32);
  assert.match(info.hint, /type check/);
});
