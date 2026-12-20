// One V8 heap, at most ten independent SDK/Muse session contexts. Private Rust transport.
import readline from 'node:readline';
import { createSession } from './session-worker.js';
const slots = new Map();
let closing = false;
const FRAME_LIMIT = 4 * 1024 * 1024;
// One pipe write at a time. While the reader is busy, keep just the
// newest unsent projection per slot, plus all its command receipts.
const outbox = [];
const pendingStates = new Map();
const pendingUsage = new Map();
let writing = false;
let finishOutput;
function pump() {
  if (writing) return;
  const next = outbox.shift();
  if (!next) {
    finishOutput?.();
    return;
  }
  if (next.slot) pendingStates.delete(next.slot);
  if (next.usageSlot) pendingUsage.delete(next.usageSlot);
  writing = true;
  process.stdout.write(next.line + '\n', (error) => {
    writing = false;
    if (error) process.exit(1); // The transport itself is gone.
    pump();
  });
}
function write(line) {
  outbox.push({ line });
  pump();
}
const send = (value) => {
  // Preserve the slot's state-before-response order.
  const pending = pendingStates.get(value.slot);
  if (pending) {
    pending.slot = undefined;
    pendingStates.delete(value.slot);
  }
  write(JSON.stringify(value));
};
function stateLine(frame, line) {
  const pending = pendingStates.get(frame.slot);
  if (pending) {
    const facts = new Map(pending.facts.map((fact) => [fact.commandId + ':' + fact.method, fact]));
    for (const fact of frame.facts ?? []) facts.set(fact.commandId + ':' + fact.method, fact);
    const merged = { ...frame, facts: [...facts.values()] };
    const encoded = JSON.stringify(merged);
    if (facts.size > 2000 || Buffer.byteLength(encoded) > FRAME_LIMIT) return false;
    pending.facts = merged.facts;
    pending.line = encoded;
  } else {
    const next = { line, slot: frame.slot, facts: frame.facts ?? [] };
    pendingStates.set(frame.slot, next);
    outbox.push(next);
    pump();
  }
  return true;
}
function emitSlot(key, frame) {
  const entry = slots.get(key);
  if (!entry || entry.dead) return;
  // A stalled pipe must never let optional accounting displace session state.
  if (frame.kind === 'insight' && outbox.length >= 64) return;
  const addressed = { ...frame, slot: key };
  const line = JSON.stringify(addressed);
  if (
    Buffer.byteLength(line) <= FRAME_LIMIT &&
    (frame.kind !== 'state' || stateLine(addressed, line))
  ) {
    if (frame.kind === 'usage') {
      const pending = pendingUsage.get(key);
      if (pending) pending.line = line;
      else {
        const next = { line, usageSlot: key };
        pendingUsage.set(key, next);
        outbox.push(next);
        pump();
      }
    } else if (frame.kind === 'insight') write(line);
    else if (frame.kind !== 'state') send(addressed);
  } else if (frame.kind === 'response') {
    // The operation may already have executed. Do not report it as rejected.
    send({
      kind: 'response',
      slot: key,
      id: frame.id,
      error: { message: 'Muse reply exceeds the display limit' },
    });
  } else {
    entry.dead = true;
    const exit = {
      kind: 'projectionUnavailable',
      message: 'Muse session update exceeds the display limit',
    };
    if (entry.closing) {
      entry.checkpointError = exit;
    } else {
      send({ kind: 'death', slot: key, exit });
      void closeEntry(entry).catch(() => {});
    }
  }
}
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on('line', (line) => {
  if (closing || Buffer.byteLength(line) > 65536) process.exit(1);
  void (async () => {
    let message;
    try {
      message = JSON.parse(line);
      const { slot: key, sessionId, generation } = message;
      if (
        typeof key !== 'string' ||
        key !== `${sessionId}:${generation}` ||
        !Number.isSafeInteger(generation) ||
        generation < 1
      )
        throw Error('Invalid broker slot');
      const emit = (frame) => emitSlot(key, frame);
      if (message.operation === 'open') {
        if (slots.has(key) || slots.size >= 10) throw Error('Broker slot limit or duplicate open');
        const reservation = { session: null, opening: null, dead: false };
        slots.set(key, reservation);
        try {
          reservation.opening = createSession(
            emit,
            (exit) => {
              if (slots.get(key) === reservation && !reservation.closing) {
                emit({ kind: 'death', exit });
                reservation.dead = true;
              }
            },
            message.request.trustWorkspace === true,
            message.request.computerUse === true,
          );
          reservation.session = await reservation.opening;
          if (
            closing ||
            reservation.closing ||
            reservation.dead ||
            slots.get(key) !== reservation
          ) {
            await closeEntry(reservation);
            throw Error('Slot closed during initialization');
          }
          emit({ kind: 'response', id: message.id, result: reservation.session.ready });
        } catch (error) {
          if (slots.get(key) === reservation) slots.delete(key);
          throw error;
        }
      } else if (message.operation === 'close') {
        const entry = slots.get(key);
        if (entry) {
          entry.closing = true;
          // Closing emits a final checkpoint. Keep the slot routable until it is sent.
          try {
            await closeEntry(entry);
          } finally {
            if (slots.get(key) === entry) slots.delete(key);
          }
        }
        send({
          kind: 'response',
          slot: key,
          id: message.id,
          result: {
            closed: true,
            ...(entry?.checkpointError ? { checkpointError: entry.checkpointError } : {}),
          },
        });
      } else {
        const entry = slots.get(key);
        if (!entry?.session || entry.closing || entry.dead)
          throw Error('Session context unavailable');
        emit(await entry.session.handle(message.request));
      }
    } catch (error) {
      send({
        kind: 'response',
        slot: message?.slot,
        id: message?.id,
        error: { message: error.message.slice(0, 4096) },
      });
    }
  })();
});
async function closeEntry(entry) {
  entry.closePromise ??= (async () => {
    const session = entry.session ?? (await entry.opening?.catch(() => null));
    await session?.close();
  })();
  await entry.closePromise;
}
async function close() {
  if (closing) return;
  closing = true;
  input.close();
  await Promise.allSettled([...slots.values()].map(closeEntry));
  slots.clear();
  await new Promise((resolve) => {
    finishOutput = resolve;
    pump();
  });
  process.stdout.end(() => process.exit(0));
}
input.on('close', () => {
  void close();
});
process.on('SIGTERM', () => {
  void close();
});
