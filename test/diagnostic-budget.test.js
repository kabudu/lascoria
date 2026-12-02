import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { request } from '../src/client.js';
import { bounded } from '../src/runtime.js';
import { provider } from '../testing/provider.js';

for (const limit of ['count', 'bytes']) {
  test(
    `diagnostic ${limit} traffic does not interrupt a real Muse turn`,
    { timeout: 90000 },
    async (t) => {
      const root = await mkdtemp(join(tmpdir(), 'sch-diagnostics-'));
      const directory = join(root, 'state');
      const workspace = join(root, 'workspace');
      const socketPath = join(root, 'egress.sock');
      await mkdir(workspace);
      const model = await provider(root);
      const daemon = spawn(resolve('supervisor/target/debug/constellation-supervisor'), {
        env: {
          ...process.env,
          XDG_CONFIG_HOME: join(root, 'config'),
          XDG_DATA_HOME: join(root, 'data'),
          XDG_CACHE_HOME: join(root, 'cache'),
          SCH_STATE_DIR: directory,
          SCH_PROVIDER: 'meta',
          ...model.env,
          MUSE_BIN: resolve('testing/native-egress-proxy.js'),
          SCH_NATIVE_MUSE: process.env.MUSE_BIN ?? 'muse',
          SCH_SATURATION_SOCKET: socketPath,
        },
        stdio: 'ignore',
      });
      t.after(async () => {
        if (daemon.exitCode === null && daemon.signalCode === null) {
          const exited = new Promise((resolve) => daemon.once('exit', resolve));
          daemon.kill('SIGTERM');
          await bounded(exited, 10000);
        }
        await model.close();
        await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
      });

      const control = async (operation) => {
        const socket = net.createConnection(socketPath);
        try {
          return await bounded(
            new Promise((resolve, reject) => {
              let text = '';
              socket.setEncoding('utf8');
              socket.on('error', reject);
              socket.on('connect', () => socket.write(JSON.stringify({ operation, limit }) + '\n'));
              socket.on('data', (chunk) => (text += chunk));
              socket.on('end', () => {
                try {
                  resolve(JSON.parse(text));
                } catch (error) {
                  reject(error);
                }
              });
            }),
            15000,
          );
        } finally {
          socket.destroy();
        }
      };
      const wait = async (check, label, inspect = () => {}) => {
        const deadline = Date.now() + 20000;
        let last;
        while (Date.now() < deadline) {
          last = await request(directory, 'status', {}, undefined, 2000).catch(() => null);
          if (last) inspect(last);
          if (last && check(last)) return last;
          await delay(50);
        }
        assert.fail(
          `${label}: ${JSON.stringify(
            last?.sessions.map((row) => ({
              generation: row.generation,
              lifecycle: row.lifecycle,
              failure: row.state.failure,
              count: row.state.eventCount,
              bytes: row.state.eventBytes,
            })),
          )}`,
        );
      };
      await wait((state) => state.pid === daemon.pid, 'supervisor ready');
      const { sessionId } = await request(directory, 'start', { workspace }, 'diagnostic-start');
      const question = limit === 'count';
      const turn = await request(
        directory,
        'turn',
        {
          sessionId,
          text: question ? 'STAGE_A_INPUT' : 'STAGE_A_APPROVAL',
        },
        'diagnostic-turn',
      );
      const pending = (row) =>
        question ? row.state.userInputs[0] : row.state.approvals[0]?.requested;
      const before = (await wait((state) => pending(state.sessions[0]), 'Muse asks for input'))
        .sessions[0];
      const decision = pending(before);
      const host = await control('status');
      const modelCalls = model.requests.length;
      await control('diagnosticBurst').catch(async (error) => {
        // An old worker can close the proxy before the diagnostic burst acknowledges.
        const state = await request(directory, 'status');
        throw new Error(JSON.stringify(state.sessions[0].interruptions), { cause: error });
      });
      const sameHost = (state) => {
        const [row] = state.sessions;
        assert.deepEqual(row.interruptions, before.interruptions);
        assert.equal(row.generation, before.generation);
      };
      const after = (
        await wait(
          ({ sessions: [{ state }] }) =>
            question ? state.eventCount > 10000 : state.eventBytes > 32 * 1024 * 1024,
          'the former limit was crossed',
          sameHost,
        )
      ).sessions[0];
      assert.ok(
        question ? after.state.eventBytes < 32 * 1024 * 1024 : after.state.eventCount < 10000,
      );
      assert.equal(after.state.current, true);
      assert.equal(after.state.activeTurnId, turn.result.turnId);
      assert.deepEqual(pending(after), decision);
      assert.equal((await control('status')).hostPid, host.hostPid);
      assert.equal(model.requests.length, modelCalls);

      const params = question
        ? {
            sessionId,
            userInputId: decision.userInputId,
            answers: [{ questionId: decision.questions[0].id, selectedLabel: 'Alpha' }],
          }
        : {
            sessionId,
            approvalId: decision.approvalId,
            requirementId: decision.currentRequirementId,
            choiceId: decision.availableChoices.find((choice) => choice.decision === 'approved')
              .choiceId,
          };
      const operation = question ? 'answer' : 'decide';
      const response = await request(directory, operation, params, 'diagnostic-decision');
      assert.ok(['accepted', 'applied'].includes(response.status), JSON.stringify(response));
      const terminal = (row) =>
        row.state.turns.find(({ turnId }) => turnId === turn.result.turnId)?.terminal;
      const completed = (
        await wait(
          ({ sessions: [row] }) => terminal(row) === 'completed' && !pending(row),
          'turn completed',
          sameHost,
        )
      ).sessions[0];
      const repeated = await request(directory, operation, params, 'diagnostic-decision');
      assert.equal(repeated.commandId, response.commandId);
      assert.equal(repeated.status, 'applied');
      assert.ok(
        completed.state.items.some(
          (item) => item.kind === 'agentMessage' && item.text === 'stage-a reply',
        ),
      );
      if (!question)
        assert.equal(await readFile(join(workspace, 'approval-count.txt'), 'utf8'), 'approved');
      const callsAtCompletion = model.requests.length;
      assert.equal(callsAtCompletion, modelCalls + 1);
      await request(directory, 'resume', { sessionId }, 'diagnostic-resume');
      const reopened = (
        await wait(
          ({ sessions: [row] }) => row.state.current && row.generation === before.generation + 1,
          'durable session reopened',
        )
      ).sessions[0];
      assert.equal(terminal(reopened), 'completed');
      assert.equal(pending(reopened), undefined);
      assert.deepEqual(reopened.state.items, completed.state.items);
      assert.equal(model.requests.length, callsAtCompletion);
    },
  );
}
