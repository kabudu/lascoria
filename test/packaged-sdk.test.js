import test from 'node:test';
import assert from 'node:assert/strict';
import { Session } from '../.dev/bundle-runtime/node_modules/@muse-code/sdk/dist/src/index.js';

test('packaged SDK releases only text superseded by a terminal revision', () => {
  const sessionId = 'fixture';
  const session = new Session({ sessionId, durability: { kind: 'durable' } });
  let cursor = 0;
  const event = (method, params) => ({
    method,
    params: { sessionId, viewCursor: `v:${sessionId}:${++cursor}`, ...params },
  });
  const applyItem = (method, itemId, revision, status, text) => {
    const frame = event(method, {
      item: { itemId, kind: 'agentMessage', revision, status, text },
    });
    session.apply(frame);
    return frame;
  };
  const delta = (itemId, value, field = 'text') =>
    session.apply(event('item/delta', { itemId, delta: value, field }));
  const items = session.fold.items;
  applyItem('item/started', 'message', 2, 'inProgress', '');
  delta('message', 'hello ');
  delta('message', 'world');
  delta('message', 'separate data', 'other');
  applyItem('item/completed', 'message', 1, 'completed', 'hello world');
  assert.equal(items.accumulated('message'), 'hello world', 'ignore stale completion');
  assert.equal(items.get('message').status, 'inProgress');
  const terminal = applyItem('item/completed', 'message', 3, 'completed', 'hello world');
  session.apply(terminal);
  assert.equal(items.accumulated('message'), undefined);
  assert.equal(items.accumulated('message', 'other'), 'separate data');
  assert.equal(items.get('message').text, 'hello world');

  const replay = new Session({ sessionId, durability: { kind: 'durable' } });
  replay.apply(terminal);
  assert.deepEqual(replay.fold.items.get('message'), items.get('message'));
  assert.equal(replay.fold.items.accumulated('message'), undefined);

  applyItem('item/started', 'partial', 1, 'inProgress', '');
  delta('partial', 'unsuperseded stream');
  applyItem('item/completed', 'partial', 2, 'cancelled', '');
  assert.equal(items.accumulated('partial'), 'unsuperseded stream');
});
