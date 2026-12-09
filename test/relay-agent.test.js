import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import readline from 'node:readline';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
const app = process.env.LASCORIA_RELAY_APP;
const supervisor = app
  ? join(app, 'runtime', `constellation-supervisor${process.platform === 'win32' ? '.exe' : ''}`)
  : resolve('supervisor/target/debug/constellation-supervisor');
const { request } = await import(
  app ? pathToFileURL(join(app, 'runtime/workers/client.js')).href : '../src/client.js'
);
import { provider } from '../testing/provider.js';
const { bounded } = await import(
  app ? pathToFileURL(join(app, 'runtime/workers/runtime.js')).href : '../src/runtime.js'
);
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(action, predicate, label) {
  let last;
  for (let i = 0; i < 200; i++) {
    try {
      last = await action();
      if (predicate(last)) return last;
    } catch (e) {
      last = e.message;
    }
    await delay(100);
  }
  throw Error(`${label}: ${JSON.stringify(last)}`);
}
async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const done = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  try {
    await bounded(done, 8000);
  } catch {
    child.kill('SIGKILL');
    await bounded(done, 2000);
  }
}
async function helper(session, env) {
  const child = spawn(supervisor, ['--relay-mcp', session], {
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let seq = 0;
  const lines = readline.createInterface({ input: child.stdout });
  lines.on('line', (line) => {
    const r = JSON.parse(line);
    pending.get(r.id)?.(r);
    pending.delete(r.id);
  });
  const call = async (method, params = {}) => {
    const id = ++seq;
    const result = new Promise((r) => pending.set(id, r));
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    return await bounded(result, 15000);
  };
  try {
    const initialized = await call('initialize', {
      protocolVersion: '2025-11-25',
      capabilities: {},
      clientInfo: { name: 'test', version: '1' },
    });
    assert.equal(initialized.result.protocolVersion, '2025-11-25');
  } catch (error) {
    await stop(child);
    throw error;
  }
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  return {
    child,
    call,
    tool: async (name, args = {}) => {
      const r = await call('tools/call', { name, arguments: args });
      assert.ok(r.result, JSON.stringify(r));
      return r.result;
    },
  };
}
test(
  'real Muse calls session-scoped MCP relay tools with explicit peer permission and bounded exchanges',
  { timeout: 120000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'lascoria-agent-relay-'));
    const directory = join(root, 'state'),
      workspace = join(root, 'work');
    await mkdir(workspace);
    const model = await provider(root, { relay: true });
    const env = {
      ...process.env,
      ...(app ? { SCH_RESOURCES: join(app, 'runtime'), SCH_NODE: process.execPath } : {}),
      SCH_STATE_DIR: directory,
      SCH_PROVIDER: 'meta',
      ...model.env,
      XDG_CONFIG_HOME: join(root, 'config'),
      XDG_DATA_HOME: join(root, 'data'),
      XDG_CACHE_HOME: join(root, 'cache'),
    };
    let daemon = spawn(supervisor, [], {
      env,
      stdio: 'ignore',
    });
    const helpers = [];
    t.after(async () => {
      for (const h of helpers) await stop(h.child);
      await stop(daemon);
      await model.close();
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    });
    const api = (op, params = {}, id) => request(directory, op, params, id);
    await until(
      () => api('status'),
      (s) => s.pid === daemon.pid,
      'boot',
    );
    const otherWorkspace = join(root, 'other-workspace');
    await mkdir(otherWorkspace);
    const a = (await api('start', { workspace }, 'start-a')).sessionId,
      b = (await api('start', { workspace }, 'start-b')).sessionId,
      c = (await api('start', { workspace: otherWorkspace }, 'start-c')).sessionId;
    const status = await api('status');
    assert.ok(status.sessions.every((s) => !s.state.relayToolsAvailable));
    await assert.rejects(
      api('relay/workspaceTrust', { sessionId: a, workspace: root, trusted: true }),
      /workspace changed/,
    );
    for (const sessionId of [a, b]) {
      await api('turn', { sessionId, text: 'Create an isolated session checkpoint' });
      await until(
        () => api('status'),
        (s) =>
          s.sessions.find((r) => r.id === sessionId).state.turns?.at(-1)?.terminal === 'completed',
        'session checkpoint',
      );
    }
    await api('relay/workspaceTrust', {
      sessionId: a,
      workspace: await realpath(workspace),
      trusted: true,
    });
    await until(
      () => api('status'),
      (s) => s.sessions.find((r) => r.id === a).state.relayToolsAvailable,
      'relay listed',
    );
    assert.ok(
      (await api('status')).sessions
        .filter((r) => r.id !== a)
        .every((r) => !r.state.relayToolsAvailable),
    );
    await api('relay/workspaceTrust', {
      sessionId: b,
      workspace: await realpath(workspace),
      trusted: true,
    });
    await until(
      () => api('status'),
      (s) => s.sessions.find((r) => r.id === b).state.relayToolsAvailable,
      'peer relay listed',
    );
    const ha = await helper(a, env);
    helpers.push(ha);
    const hc = await helper(c, env);
    helpers.push(hc);
    assert.deepEqual(
      (await ha.call('tools/list')).result.tools.map((t) => t.name),
      [
        'check_shared_preview',
        'local_peers',
        'read_messages',
        'send_message',
        ...(['darwin', 'linux', 'win32'].includes(process.platform)
          ? ['observe_shared_window', 'press_shared_window_button']
          : []),
      ],
    );
    assert.equal(JSON.parse((await ha.tool('local_peers')).content[0].text).peers.length, 0);
    await api('relay/connect', { sessionId: a, peerId: b, expectedRevision: 0 });
    assert.equal(
      (
        await ha.tool('send_message', {
          peerId: b,
          messageId: 'before-permission',
          body: 'not authorised',
        })
      ).isError,
      true,
    );
    let inbox = await api('relay/get', { sessionId: a });
    await api('relay/connect', {
      sessionId: a,
      peerId: b,
      expectedRevision: inbox.revision,
      allowAgentMessages: true,
    });
    assert.equal(JSON.parse((await ha.tool('local_peers')).content[0].text).peers[0].sessionId, b);
    async function turn(id, text, command) {
      const admitted = await api('turn', { sessionId: id, text }, command);
      const end = await until(
        async () => {
          const s = await api('status');
          const row = s.sessions.find((s) => s.id === id);
          for (const p of row.state.approvals) {
            const choice = p.requested.availableChoices.find((x) => x.decision === 'approved');
            assert.ok(choice, 'scoped test MCP permission must offer approval');
            const decided = await api(
              'decide',
              {
                sessionId: id,
                approvalId: p.approvalId,
                requirementId: p.requested.currentRequirementId,
                choiceId: choice.choiceId,
              },
              'approve-' + p.approvalId,
            );
            assert.ok(['accepted', 'applied'].includes(decided.status), JSON.stringify(decided));
          }
          return row;
        },
        (r) =>
          !r.state.activeTurnId &&
          r.state.turns.some((t) => t.commandId === admitted.commandId && t.state === 'settled'),
        command,
      );
      assert.equal(end.state.turns.at(-1).terminal, 'completed', JSON.stringify(end.state.turns));
    }
    await turn(a, `STAGE_RELAY_SEND_TO:${b}:agent-note-a`, 'send-a');
    inbox = await api('relay/get', { sessionId: b });
    if (!inbox.messages.length)
      await writeFile(
        join(root, 'relay-agent-failure.json'),
        JSON.stringify(
          {
            sessions: (await api('status')).sessions,
            modelInputs: model.requests.map((body) => JSON.parse(body).input),
          },
          null,
          2,
        ),
      );
    assert.equal(inbox.messages[0]?.body, 'Selected evidence from agent-note-a');
    assert.equal(inbox.messages[0].from, a);
    assert.equal(inbox.messages[0].origin, 'agent');
    await turn(b, `STAGE_RELAY_READ_FROM:${a}:read-one`, 'read-b');
    assert.ok(
      model.requests.some((body) =>
        JSON.parse(body).input?.some(
          (i) =>
            i.type === 'function_call_output' &&
            JSON.stringify(i.output).includes('Selected evidence from agent-note-a'),
        ),
      ),
      'real Muse passed peer text through the MCP result to the model',
    );
    await turn(b, `STAGE_RELAY_SEND_TO:${a}:agent-note-b`, 'send-b');
    await turn(a, `STAGE_RELAY_READ_FROM:${b}:read-two`, 'read-a');
    assert.equal((await api('relay/get', { sessionId: a })).messages.length, 2);
    assert.equal(
      (await hc.tool('read_messages', { peerId: a })).isError,
      true,
      'unconnected session cannot read another exchange',
    );
    assert.equal(
      (
        await hc.call('tools/call', {
          name: 'send_message',
          arguments: { sessionId: a, peerId: b, messageId: 'spoof', body: 'spoofed' },
        })
      ).error.code,
      -32602,
      'model arguments cannot replace owning session',
    );
    assert.deepEqual(JSON.parse((await hc.tool('local_peers')).content[0].text).peers, []);
    for (let i = 0; i < 6; i++) {
      const r = await ha.tool('send_message', {
        peerId: b,
        messageId: `bounded-${i}`,
        body: 'bounded evidence',
      });
      assert.ok(!r.isError, JSON.stringify(r));
    }
    assert.equal(
      (await ha.tool('send_message', { peerId: b, messageId: 'too-many', body: 'overflow' }))
        .isError,
      true,
    );
    assert.ok(
      !(
        await ha.tool('send_message', {
          peerId: b,
          messageId: 'agent-note-a',
          body: 'Selected evidence from agent-note-a',
        })
      ).isError,
      'identical retry remains possible after quota',
    );
    inbox = await api('relay/get', { sessionId: a });
    assert.equal(inbox.messages.length, 8);
    await api('relay/disconnect', { sessionId: a, peerId: b, expectedRevision: inbox.revision });
    assert.equal((await ha.tool('read_messages', { peerId: b })).isError, true);
    assert.ok(
      !(
        await ha.tool('send_message', {
          peerId: b,
          messageId: 'agent-note-a',
          body: 'Selected evidence from agent-note-a',
        })
      ).isError,
      'lost reply reconciles after revocation without another message',
    );
    await api('relay/workspaceTrust', {
      sessionId: a,
      workspace: await realpath(workspace),
      trusted: false,
    });
    const revoked = (await api('status')).sessions.find((row) => row.id === a);
    assert.equal(revoked.state.relayWorkspaceTrusted, false);
    assert.equal(revoked.state.relayToolsAvailable, false);
    // Installed-platform proof: the durable composer survives a real supervisor restart.
    const draftInput = {
      sessionId: a,
      peerId: b,
      text: 'Retained after native restart',
      expectedRevision: 0,
    };
    const viewedMessage = (await api('relay/get', { sessionId: b })).messages.find(
      (m) => m.to === b,
    );
    await api('relay/markViewed', { sessionId: b, messageIds: [viewedMessage.id] });
    const draft = await api('relay/draftSave', draftInput, 'restart-draft');
    assert.equal(draft.revision, 1);
    await Promise.all(helpers.map((h) => stop(h.child)));
    await stop(daemon);
    daemon = spawn(supervisor, [], { env, stdio: 'ignore' });
    await until(
      () => api('status'),
      (s) => s.pid === daemon.pid,
      'restart',
    );
    assert.equal((await api('relay/draftsGet')).drafts[`${a}:${b}`].text, draftInput.text);
    assert.ok(
      (await api('relay/get', { sessionId: b })).messages.find((m) => m.id === viewedMessage.id)
        .viewedAtMillis,
    );
    await api('resume', { sessionId: a }, 'resume-a');
    assert.equal(
      (await api('status')).sessions.find((r) => r.id === a).state.relayToolsAvailable,
      false,
    );
    await api('resume', { sessionId: b }, 'resume-b');
    const resumed = await helper(a, env);
    helpers.push(resumed);
    assert.deepEqual(
      JSON.parse((await resumed.tool('local_peers')).content[0].text).peers,
      [],
      'revocation survives restart',
    );
    assert.equal((await resumed.tool('read_messages', { peerId: b })).isError, true);
    const sendDraft = { sessionId: a, peerId: b, body: draftInput.text, draftRevision: 1 };
    await assert.rejects(api('relay/send', sendDraft, 'restart-draft'), /Connect/);
    inbox = await api('relay/get', { sessionId: a });
    await api('relay/connect', { sessionId: a, peerId: b, expectedRevision: inbox.revision });
    const sent = await api('relay/send', sendDraft, 'restart-draft');
    assert.equal(sent.origin, 'user');
    assert.deepEqual(await api('relay/send', sendDraft, 'restart-draft'), sent);
    assert.equal((await api('relay/draftsGet')).drafts[`${a}:${b}`].text, '');
    assert.equal((await api('relay/get', { sessionId: a })).messages.length, 9);
  },
);

test(
  'real Muse requests a one-shot linked preview click and receives revision-bound evidence',
  { timeout: 90000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'lascoria-linked-browser-'));
    const state = join(root, 'state');
    const workspace = join(root, 'demo');
    await mkdir(workspace);
    execFileSync('git', ['-C', workspace, 'init', '-q']);
    await writeFile(join(workspace, 'demo.txt'), 'linked browser fixture');
    execFileSync('git', ['-C', workspace, 'add', 'demo.txt']);
    execFileSync('git', [
      '-C',
      workspace,
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.invalid',
      'commit',
      '-qm',
      'Initial preview',
    ]);

    const model = await provider(root, { linkedBrowser: true, responseDelayMs: 100 });
    const env = {
      ...process.env,
      ...(app ? { SCH_RESOURCES: join(app, 'runtime'), SCH_NODE: process.execPath } : {}),
      SCH_STATE_DIR: state,
      SCH_PROVIDER: 'meta',
      ...model.env,
      XDG_CONFIG_HOME: join(root, 'config'),
      XDG_DATA_HOME: join(root, 'data'),
      XDG_CACHE_HOME: join(root, 'cache'),
    };
    const child = spawn(supervisor, [], { env, stdio: 'ignore' });
    t.after(async () => {
      await stop(child);
      await model.close();
      await rm(root, { recursive: true, force: true });
    });
    const api = (op, params = {}) => request(state, op, params);
    const row = async () => (await api('status')).sessions.find((item) => item.id === sessionId);
    await until(
      () => api('status'),
      (s) => s.pid === child.pid,
      'supervisor ready',
    );
    const { sessionId } = await api('start', { workspace: await realpath(workspace) });
    const source = await api('turn', {
      sessionId,
      text: 'Create completed preview implementation',
    });
    const sourceTurnId = source.result.turnId;
    await until(
      row,
      (r) => r.state.turns.some((x) => x.turnId === sourceTurnId && x.terminal === 'completed'),
      'source completed',
    );
    await api('relay/workspaceTrust', {
      sessionId,
      workspace: await realpath(workspace),
      trusted: true,
    });
    await until(row, (r) => r.state.relayToolsAvailable, 'Muse MCP tools listed');
    const artifact = await api('artifact/capture', { sessionId, taskId: sourceTurnId });
    const linkId = randomUUID();
    const url = 'http://127.0.0.1:43210/';
    await api('browser/linkedBind', {
      linkId,
      sessionId,
      sourceTurnId,
      artifactId: artifact.id,
      url,
      button: 'Run check',
      expected: 'Passed',
    });
    const started = await api('turn', {
      sessionId,
      text: 'Browser verification',
      browserCheck: {
        sourceTurnId,
        artifactId: artifact.id,
        url,
        criteria: 'Expected text appears',
        linkedTabId: linkId,
      },
    });
    assert.ok(started.result?.turnId, JSON.stringify(started.error ?? {}));
    const approved = new Set();
    const pending = await until(
      async () => {
        const current = await row();
        for (const { requested } of current.state.approvals ?? []) {
          if (approved.has(requested.approvalId)) continue;
          approved.add(requested.approvalId);
          const choice = requested.availableChoices.find((item) => item.decision === 'approved');
          assert.ok(choice, 'Muse must allow an explicit MCP tool approval');
          await api('decide', {
            sessionId,
            approvalId: requested.approvalId,
            requirementId: requested.currentRequirementId,
            choiceId: choice.choiceId,
          });
        }
        return api('browser/linkedPoll', { linkId });
      },
      (entry) => entry.requestId,
      'Muse requests browser click',
    );
    assert.equal(pending.button, 'Run check');
    const receipt = { linkId, requestId: pending.requestId, outcome: 'matched' };
    await assert.rejects(api('browser/linkedResult', receipt), /no longer current/);
    await assert.rejects(
      api('browser/linkedApprove', { ...receipt, requestId: randomUUID(), approve: true }),
      /expired|handled/,
    );
    await api('browser/linkedApprove', { ...receipt, approve: true });
    await assert.rejects(
      api('browser/linkedApprove', { ...receipt, approve: true }),
      /expired|handled/,
    );
    await api('browser/linkedResult', receipt);
    const after = await until(
      row,
      (r) =>
        r.state.turns.some((x) => x.turnId === started.result.turnId && x.terminal === 'completed'),
      'browser turn completed',
    );
    assert.deepEqual(
      after.browserChecks.find((check) => check.turnId === started.result.turnId).observation,
      { button: 'Run check', expected: 'Passed', outcome: 'matched' },
    );
    assert.equal(
      after.browserChecks.find((check) => check.turnId === started.result.turnId).artifactId,
      artifact.id,
    );
    assert.ok(
      model.requests.some((body) => body.includes('\\\"outcome\\\":\\\"matched\\\"')),
      'Muse model receives the actual tool outcome',
    );
  },
);
