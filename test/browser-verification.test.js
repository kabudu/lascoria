import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { request } from '../src/client.js';

test(
  'an unavailable native Computer Use grant leaves the ordinary Muse session usable',
  { timeout: 45000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'lascoria-cua-test-'));
    const state = join(root, 'state');
    const workspace = join(root, 'repo');
    await mkdir(workspace);
    const { META_API_KEY, ...base } = process.env;
    const binary =
      process.platform === 'win32' ? 'constellation-supervisor.exe' : 'constellation-supervisor';
    const child = spawn(resolve('supervisor/target/debug', binary), [], {
      env: {
        ...base,
        SCH_STATE_DIR: state,
        SCH_PROVIDER: 'echo',
        SCH_AUTH_MANAGED: '0',
        MUSE_NO_AUTO_UPDATE: '1',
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
    if (setup === 'unavailable') {
      const result = await request(state, 'browserSetupStart', { sessionId });
      assert.equal(result.status, 'rejected');
      assert.match(result.error.message, /does not offer Computer Use/);
    }
    const turn = await request(state, 'turn', { sessionId, text: 'A normal Echo task' });
    assert.ok(turn.result.turnId);
    const after = await request(state, 'status');
    assert.equal(after.sessions[0].generation, 1);
  },
);
