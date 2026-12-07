import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  compareItems,
  previewWindow,
  ProjectionWindow,
  transcriptPage,
} from '../src/projection-window.js';

test('live tail matches full sort after revisions, late arrivals and a fold rebuild', () => {
  const items = new Map();
  const store = { get: (id) => items.get(id), list: () => [...items.values()] };
  const window = new ProjectionWindow();
  const check = () =>
    assert.deepEqual(window.items(store), store.list().sort(compareItems).slice(-100));
  for (let i = 0; i < 350; i++) {
    const item = { itemId: String(i) };
    items.set(item.itemId, item);
    window.update(store, item.itemId);
    check();
  }
  for (const itemId of ['30', '9', '280']) {
    items.set(itemId, { itemId, recordedAt: '2026-12-06' });
    window.update(store, itemId);
    check();
    items.set(itemId, { itemId, recordedAt: '' });
    window.update(store, itemId);
    check();
  }
  items.clear();
  window.reset();
  check();
});

test('bounds JSON-encoded live previews and pages without gaps', () => {
  const large = '\\"😀'.repeat(12000);
  const items = Array.from({ length: 100 }, (_, index) => ({
    itemId: String(index),
    status: 'inProgress',
    text: large,
  }));
  const preview = previewWindow(items, () => large);
  assert.ok(preview.previewLimited);
  assert.ok(Buffer.byteLength(JSON.stringify(preview)) < 257 * 1024);
  assert.equal(preview.items.at(-1).itemId, items.at(-1).itemId);
  assert.deepEqual(
    preview.items.map((item) => item.itemId),
    items.slice(-preview.items.length).map((item) => item.itemId),
  );
  const updated = previewWindow(items, () => large + 'stream continued');
  assert.match(updated.provisionalText['99'], /stream continued$/);
  const seen = [];
  let offset = 0;
  do {
    const page = transcriptPage(items, offset);
    assert.ok(Buffer.byteLength(JSON.stringify(page)) < 4 * 1024 * 1024);
    seen.push(...page.items);
    offset = page.nextOffset;
  } while (offset !== null);
  assert.deepEqual(seen, items);
  const oversized = { ...items[0], text: large.repeat(100), outputRef: { id: 'output' } };
  const first = transcriptPage([oversized, items[1]], 0);
  assert.deepEqual(first.items[0].outputRef, oversized.outputRef);
  assert.equal(first.nextOffset, 1);
});

test(
  'an oversized slot frame leaves the shared broker and its peer usable',
  { timeout: 10000 },
  async (t) => {
    const stub = `export async function createSession(send, _death, slow) {
    if (slow) await new Promise(resolve => setTimeout(resolve, 50));
    let oversized = false;
    return { ready: true, close: async () => send({ kind: 'state', state: oversized ? { text: 'x'.repeat(5 * 1024 * 1024) } : { checkpoint: true } }), handle: async (request) => {
      if (request.operation === 'prepare') oversized = true;
      if (request.operation === 'flood') {
        const payload = 'z'.repeat(250 * 1024);
        for (let index = 0; index < 60; index++) send({ kind: 'state', state: { index, payload },
          facts: [{ commandId: 'turn-' + index, method: 'turn/completed' }] });
      }
      if (request.operation === 'large') send({ kind: 'state', state: { text: 'x'.repeat(5 * 1024 * 1024) } });
      return { kind: 'response', id: request.operation, result: true };
    } };
  }`;
    const hook = `
    import { registerHooks } from 'node:module';
    registerHooks({ load(url, ctx, next) {
      if (url.endsWith('/session-worker.js'))
        return { format: 'module', shortCircuit: true, source: ${JSON.stringify(stub)} };
      return next(url, ctx);
    } });
  `;
    const broker = spawn(
      process.execPath,
      [
        '--import',
        'data:text/javascript,' + encodeURIComponent(hook),
        fileURLToPath(new URL('../src/broker.js', import.meta.url)),
      ],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    );
    const exit = once(broker, 'exit');
    t.after(() => broker.kill());
    const lines = createInterface({ input: broker.stdout })[Symbol.asyncIterator]();
    const next = async () => JSON.parse((await lines.next()).value);
    const send = (sessionId, operation, request = {}) =>
      broker.stdin.write(
        JSON.stringify({
          id: sessionId,
          sessionId,
          generation: 1,
          slot: sessionId + ':1',
          operation,
          request,
        }) + '\n',
      );
    send('a', 'open');
    assert.equal((await next()).slot, 'a:1');
    send('b', 'open');
    assert.equal((await next()).slot, 'b:1');
    send('a', 'execute', { operation: 'large' });
    assert.deepEqual(await next(), {
      kind: 'death',
      slot: 'a:1',
      exit: {
        kind: 'projectionUnavailable',
        message: 'Muse session update exceeds the display limit',
      },
    });
    send('b', 'execute', { operation: 'status' });
    assert.equal((await next()).slot, 'b:1');
    send('b', 'execute', { operation: 'flood' });
    const seen = [];
    let out = await next();
    while (out.kind === 'state') {
      seen.push(...out.facts.map(({ commandId }) => commandId));
      out = await next();
    }
    assert.equal(out.id, 'flood');
    assert.equal(seen.length, 60);
    assert.equal(new Set(seen).size, 60);

    send('c', 'open', { trustWorkspace: true });
    send('c', 'close');
    const raced = [await next(), await next(), await next()];
    assert.equal(
      raced.some((frame) => frame.result === true),
      false,
    );
    assert.ok(raced.some((frame) => frame.result?.closed));

    send('d', 'open');
    assert.equal((await next()).slot, 'd:1');
    send('d', 'execute', { operation: 'prepare' });
    assert.equal((await next()).slot, 'd:1');
    send('d', 'close');
    const closed = await next();
    assert.equal(closed.result.closed, true);
    assert.equal(closed.result.checkpointError.kind, 'projectionUnavailable');

    send('b', 'close');
    assert.deepEqual(await next(), { kind: 'state', state: { checkpoint: true }, slot: 'b:1' });
    assert.equal((await next()).result.closed, true);
    broker.stdin.end();
    assert.deepEqual(await exit, [0, null]);
  },
);
