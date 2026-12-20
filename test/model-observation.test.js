import test from 'node:test';
import assert from 'node:assert/strict';
import { modelObservation } from '../src/session-worker.js';

test('Insights sends a narrow model observation without content or cache double counting', () => {
  const input = {
    sessionId: 'ignored',
    turnId: 'turn1',
    viewCursor: 'c',
    modelId: 'muse-next',
    reportedModelId: 'model-2',
    promptTokens: 100,
    totalTokens: 120,
    usage: { outputTokens: 20, cacheReadTokens: 35, reasoningTokens: 3, other: 'secret' },
    text: 'private',
    refusal: { reason: 'private' },
  };
  const frame = modelObservation(input, 123);
  assert.deepEqual(JSON.parse(JSON.stringify(frame)), {
    kind: 'insight',
    observed: 123,
    turn: 'turn1',
    cursor: 'c',
    model: 'muse-next',
    serving: 'model-2',
    prompt: 100,
    output: 20,
    total: 120,
    read: 35,
    reasoning: 3,
  });
  for (const bad of [
    { viewCursor: '' },
    { promptTokens: -1 },
    { totalTokens: 155 },
    { usage: {} },
    { turnId: 'x'.repeat(129) },
  ])
    assert.equal(modelObservation({ ...input, ...bad }, 123), undefined);
});

import { activityObservation } from '../src/activity.js';
test('activity records fixed categories without arguments, decisions or custom names leaking content', () => {
  const item = {
    kind: 'toolCall',
    itemId: 'i',
    turnId: 't',
    revision: 2,
    status: 'completed',
    tool: 'mcp__private__private',
    arguments: 'private',
  };
  const obs = activityObservation({ method: 'item/completed', params: { item } }, 100);
  assert.equal(obs.label, 'External tool');
  assert.ok(!JSON.stringify(obs).includes('private'));
  assert.equal(activityObservation({ method: 'item/delta', params: { item } }, 100), undefined);
  for (const [method, activity] of [
    ['turn/completed', 'task'],
    ['turn/modelRetryScheduled', 'retry'],
    ['approval/resolved', 'approval'],
  ]) {
    assert.equal(
      activityObservation(
        { method, params: { turnId: 't', viewCursor: 'v', approvalId: 'a' } },
        111,
      ).activity,
      activity,
    );
  }
});
