import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { request } from '../src/client.js';
import { observeBrowserControl } from '../src/session-worker.js';

test('browser ownership cannot be restored by replaying an older acquisition', () => {
  const acquired = observeBrowserControl(undefined, { kind: 'acquired', epoch: 4 });
  const lost = observeBrowserControl(acquired, {
    kind: 'lost',
    epoch: 4,
    reason: 'takenOver',
    bySessionId: 'peer',
    windowTitle: 'private',
  });
  assert.deepEqual(lost, { kind: 'lost', epoch: 4, bySessionId: 'peer' });
  assert.equal(observeBrowserControl(lost, acquired), lost);
  assert.deepEqual(observeBrowserControl(lost, { kind: 'acquired', epoch: 5 }), {
    kind: 'acquired',
    epoch: 5,
  });
});

test(
  'Computer Use availability leaves ordinary Muse sessions usable',
  { timeout: 90000 },
  async (t) => {
    for (const mode of ['shared', 'dedicated', 'off']) {
      await t.test(mode, { timeout: 45000 }, async (t) => {
        const root = await mkdtemp(join(tmpdir(), 'lascoria-cua-test-'));
        const state = join(root, 'state');
        const workspace = join(root, 'repo');
        await mkdir(workspace);
        const { META_API_KEY, MUSE_EXPERIMENTAL_CUA, ...base } = process.env;
        const binary =
          process.platform === 'win32'
            ? 'constellation-supervisor.exe'
            : 'constellation-supervisor';
        const child = spawn(resolve('supervisor/target/debug', binary), [], {
          env: {
            ...base,
            SCH_STATE_DIR: state,
            SCH_PROVIDER: 'echo',
            SCH_AUTH_MANAGED: '0',
            MUSE_NO_AUTO_UPDATE: '1',
            SCH_DEDICATED_WORKERS: mode === 'dedicated' ? '1' : undefined,
            ...(mode === 'off' ? { MUSE_EXPERIMENTAL_CUA: '0' } : {}),
            XDG_CONFIG_HOME: join(root, 'config'),
            XDG_DATA_HOME: join(root, 'data'),
            XDG_CACHE_HOME: join(root, 'cache'),
          },
          stdio: ['ignore', 'ignore', 'inherit'],
        });
        const exit = once(child, 'exit');
        t.after(async () => {
          if (child.exitCode === null && child.signalCode === null) {
            try {
              const active = await request(state, 'status');
              await request(state, 'stop', { sessions: active.sessions.map(({ id }) => id) });
            } catch {
              child.kill();
            }
            await exit;
          }
          await rm(root, { recursive: true, force: true });
        });
        let status;
        for (let i = 0; i < 100 && !status; i++) {
          status = await request(state, 'status').catch(() => undefined);
          if (!status) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.equal(status.pid, child.pid);
        const { sessionId } = await request(state, 'start', { workspace });
        const { setup } = await request(state, 'browserSetupRead', { sessionId });
        assert.equal(setup, 'unavailable');
        const result = await request(state, 'browserSetupStart', { sessionId });
        assert.equal(result.status, 'rejected');
        assert.match(result.error.message, /does not offer Computer Use/);
        const turn = await request(state, 'turn', { sessionId, text: 'A normal Echo task' });
        assert.ok(turn.result.turnId);
        if (process.platform !== 'darwin') {
          await assert.rejects(
            request(state, 'resume', { sessionId, computerUse: true }),
            /only be changed for a session on macOS/,
          );
          return;
        }
        let completed = false;
        for (let i = 0; i < 100 && !completed; i++) {
          const { sessions } = await request(state, 'status');
          completed = sessions[0].state.turns.some(
            (entry) => entry.turnId === turn.result.turnId && entry.terminal === 'completed',
          );
          if (!completed) await new Promise((resolve) => setTimeout(resolve, 50));
        }
        assert.ok(completed);
        const choice = { sessionId, computerUse: true };
        const resumed = await request(state, 'resume', choice, 'enable-computer-use');
        assert.equal(resumed.status, 'applied');
        assert.deepEqual(await request(state, 'resume', choice, 'enable-computer-use'), resumed);
        assert.equal(
          (await request(state, 'browserSetupRead', { sessionId })).setup,
          mode === 'off' ? 'unavailable' : 'dormant',
        );
        const peer = await request(state, 'start', { workspace });
        assert.equal(
          (await request(state, 'browserSetupRead', { sessionId: peer.sessionId })).setup,
          'unavailable',
        );
        assert.equal((await request(state, 'status')).sessions[0].generation, 2);
        assert.equal(
          (await request(state, 'resume', { sessionId, computerUse: false })).status,
          'applied',
        );
        assert.equal(
          (await request(state, 'browserSetupRead', { sessionId })).setup,
          'unavailable',
        );
      });
    }
  },
);
