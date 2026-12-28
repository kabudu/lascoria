import test from 'node:test';
import { insights, revisionInsight, recoveries, suggestEvidence } from '../ui/deriveInsights.ts';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, realpath, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
const installed = process.env.LASCORIA_PROJECT_APP;
const supervisor = installed
  ? join(
      installed,
      'runtime',
      `constellation-supervisor${process.platform === 'win32' ? '.exe' : ''}`,
    )
  : resolve('supervisor/target/debug/constellation-supervisor');
const { request } = await import(
  installed ? pathToFileURL(join(installed, 'runtime/workers/client.js')).href : '../src/client.js'
);
const { bounded } = await import(
  installed
    ? pathToFileURL(join(installed, 'runtime/workers/runtime.js')).href
    : '../src/runtime.js'
);
import { provider } from '../testing/provider.js';
const exec = promisify(execFile);
const git = async (cwd, ...args) => (await exec('git', args, { cwd })).stdout.trim();
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, predicate, attempts = 200) {
  let value;
  for (let i = 0; i < attempts; i++) {
    try {
      value = await fn();
      if (predicate(value)) return value;
    } catch (e) {
      value = String(e);
    }
    await delay(50);
  }
  throw new Error('Architecture fixture did not converge');
}

async function fixture(t, extra = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'la-map-')));
  const directory = join(root, 'state');
  const repos = { app: join(root, 'app'), api: join(root, 'api') };
  for (const path of Object.values(repos)) {
    await mkdir(path);
    await git(path, 'init', '-q');
    await git(path, 'config', 'core.autocrlf', 'false');

    await writeFile(join(path, 'app.ts'), "import './shared';\n");
    await writeFile(join(path, 'shared.ts'), 'export const key=1;\n');
    await git(path, 'add', '.');
    await git(
      path,
      '-c',
      'user.name=QA',
      '-c',
      'user.email=qa@example.test',
      'commit',
      '-qm',
      'init',
    );
  }
  const model = await provider(root, { responseDelayMs: 20 });
  const launch = () =>
    spawn(supervisor, [], {
      env: {
        ...process.env,
        ...model.env,
        ...extra,
        SCH_STATE_DIR: directory,
        SCH_PROVIDER: 'meta',
        SCH_AUTH_MANAGED: '0',
        ...(installed
          ? { SCH_RESOURCES: join(installed, 'runtime'), SCH_NODE: process.execPath }
          : {}),
        GIT_AUTHOR_NAME: 'QA',
        GIT_AUTHOR_EMAIL: 'qa@example.test',
        GIT_COMMITTER_NAME: 'QA',
        GIT_COMMITTER_EMAIL: 'qa@example.test',
        XDG_CONFIG_HOME: join(root, 'config'),
        XDG_DATA_HOME: join(root, 'data'),
        XDG_CACHE_HOME: join(root, 'cache'),
      },
      stdio: 'ignore',
    });
  let daemon = launch();
  t.after(async () => {
    if (daemon.exitCode === null && daemon.signalCode === null) {
      const exit = new Promise((r) => daemon.once('exit', r));
      daemon.kill('SIGTERM');
      await bounded(exit, 10000).catch(() => {});
      if (daemon.exitCode === null && daemon.signalCode === null) daemon.kill('SIGKILL');
    }
    await model.close();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  const status = () => request(directory, 'status');
  await until(status, (s) => s.pid === daemon.pid);
  assert.ok((await status()).features.includes('architecture'));
  const restart = async () => {
    const sessions = (await status()).sessions.map(({ id }) => id);
    const exit = new Promise((resolve) => daemon.once('exit', resolve));
    assert.equal((await request(directory, 'stop', { sessions })).stopping, true);
    await bounded(exit, 20000);
    daemon = launch();
    await until(status, (s) => s.pid === daemon.pid);
  };
  return { directory, model, status, repos, restart };
}

test(
  'Architecture scopes changes, decisions and validation across three isolated Muse sessions',
  { timeout: process.platform === 'win32' ? 240000 : 120000 },
  async (t) => {
    const { directory, model, status, repos } = await fixture(t);
    const folders = [
      { id: randomUUID(), name: 'App', path: repos.app },
      { id: randomUUID(), name: 'API', path: repos.api },
    ];
    const project = await request(
      directory,
      'project/save',
      {
        id: randomUUID(),
        name: 'Isolated pair',
        goal: 'Keep both in step',
        expectedRevision: 0,
        folders,
      },
      'save',
    );

    const ids = [];
    for (let index = 0; index < 3; index++) {
      const start = await request(
        directory,
        'start',
        { projectId: project.id, projectRevision: 1, isolated: true },
        'create-' + index,
      );
      assert.equal(start.status, 'applied', JSON.stringify(start));
      const sessionId = start.sessionId;
      ids.push(sessionId);
      const find = (s) => s.sessions.find((row) => row.id === sessionId);
      await until(status, (s) => find(s)?.state.current);
      await request(
        directory,
        'turn',
        { sessionId, text: 'Inspect shared.ts for task ' + index },
        'prompt-' + index,
      );
      const state = await until(
        status,
        (s) => find(s)?.state.turns?.at(-1)?.terminal === 'completed',
      );
      if (index < 2)
        await writeFile(
          join(find(state).workspace, 'shared.ts'),
          'export const key=' + (index + 2) + ';\n',
        );
    }
    const scope = (index) => ({
      sessionId: ids[index],
      folderId: folders[0].id,
      projectRevision: 1,
    });
    const read = (index) => request(directory, 'architecture/read', scope(index));
    const overlaps = await request(directory, 'workspace/overlap');
    assert.deepEqual(
      overlaps.matches.map((m) => m.path),
      ['shared.ts'],
    );
    assert.deepEqual(
      overlaps.matches[0].owners.map((o) => o.sessionId).sort(),
      ids.slice(0, 2).sort(),
    );
    assert.equal(overlaps.peersPartial, false);
    const hint = overlaps.peers.find((m) => m.path === 'shared.ts');
    assert.deepEqual(hint.owners, overlaps.matches[0].owners);
    assert.equal(hint.readers.length, 1);
    assert.equal(hint.readers[0].sessionId, ids[2]);
    assert.equal(hint.readers[0].folderId, folders[0].id);
    const first = await read(0);
    assert.equal(first.nodes[0].links[0].path, 'shared.ts');
    assert.equal(first.nodes[1].changed, true);
    assert.equal((await read(2)).nodes[1].changed, false);
    const source = { ...scope(0), path: 'shared.ts', digest: first.nodes[1].digest };
    const local = (patch = {}) =>
      request(directory, 'architecture/source', { ...source, ...patch });
    assert.equal((await local()).text, 'export const key=2;\n');
    await assert.rejects(local({ digest: 'stale' }));
    await assert.rejects(local({ path: '../shared.ts' }));
    await assert.rejects(local({ projectRevision: 0 }));
    await assert.rejects(local(scope(2)));
    const before = model.requests.length;
    const notes = (i, patch = {}) =>
      request(directory, 'architecture/knowledge', { ...scope(i), action: 'read', ...patch });
    const marker = { action: 'visit', activityRevision: 0, revisionKey: first.revisionKey };
    await assert.rejects(notes(0, { ...marker, revisionKey: 'stale' }), /Map changed/);
    await assert.rejects(notes(0, { ...marker, files: {} }), /current local map/);
    const marked = await notes(0, marker);
    assert.equal(marked.visit.files['shared.ts'], source.digest);
    assert.equal(marked.revision, 0);
    await assert.rejects(notes(0, marker), /Memory changed/);
    await notes(0, { action: 'clearActivity', activityRevision: marked.activityRevision });
    const change = {
      action: 'save',
      kind: 'Constraint',
      topic: 'Authentication',
      note: 'Use the system keychain',
      path: source.path,
      digest: source.digest,
      revision: 0,
    };
    const book = await notes(0, change);
    const generations = (await status()).sessions;
    const recall = (i, query, patch = {}) =>
      request(directory, 'studio/recall', {
        ...scope(i),
        generation: generations.find((s) => s.id === ids[i]).generation,
        query,
        focus: 'shared.ts',
        ...patch,
      });
    assert.ok((await recall(0, 'keychain')).results.some((e) => e.note === change.note));
    assert.ok(
      !(await recall(1, 'keychain')).results.some((e) => e.note === change.note),
      'require the current source digest',
    );
    await assert.rejects(recall(0, 'shared', { generation: null }), /Refresh the session/);
    await assert.rejects(recall(0, 'shared', { generation: -1 }), /Refresh the session/);
    await assert.rejects(recall(0, '?'), /two letters/);
    const disabled = await notes(0, {
      action: 'settings',
      settingsRevision: book.settingsRevision,
      disabled: ['recall'],
    });
    await assert.rejects(recall(0, 'keychain'), /off in Settings/);
    await notes(0, {
      action: 'settings',
      settingsRevision: disabled.settingsRevision,
      disabled: [],
    });
    const next = await notes(0);
    const noSuggestions = await notes(0, {
      action: 'settings',
      settingsRevision: next.settingsRevision,
      disabled: ['suggestions'],
    });
    await assert.rejects(recall(0, 'keychain'), /off in Settings/);
    await notes(0, {
      action: 'settings',
      settingsRevision: noSuggestions.settingsRevision,
      disabled: [],
    });
    const ranked = await recall(0, 'shared');
    assert.ok(ranked.results.some((e) => e.kind === 'Task' && e.note.includes('task 0')));
    assert.ok(!ranked.results.some((e) => e.kind === 'Task' && e.note.includes('task 1')));
    assert.ok(ranked.results.some((e) => e.path === 'shared.ts'));
    assert.ok(ranked.impact.some((e) => e.path === 'app.ts'));
    assert.equal(model.requests.length, before);
    assert.equal(book.entries[0].session, ids[0]);
    assert.equal((await notes(1, { query: 'keychain' })).hits[0].id, book.entries[0].id);
    assert.deepEqual((await notes(2, { folderId: folders[1].id })).entries, []);
    await assert.rejects(notes(1, change));
    await assert.rejects(notes(1, { projectRevision: 0 }));
    assert.equal(
      (await notes(2, { action: 'forget', revision: 1, id: book.entries[0].id })).entries.length,
      0,
    );
    assert.deepEqual((await notes(0, { query: 'keychain' })).hits, []);
    await request(directory, 'architecture/save', {
      ...scope(0),
      pins: ['shared.ts'],
      decisions: [{ path: 'shared.ts', note: 'local decision' }],
      revision: 0,
    });
    assert.deepEqual((await request(directory, 'architecture/memory', scope(1))).pins, [
      'shared.ts',
    ]);
    assert.deepEqual(
      (await request(directory, 'architecture/memory', { ...scope(1), folderId: folders[1].id }))
        .pins,
      [],
    );
    assert.equal(model.requests.length, before);
    await assert.rejects(
      request(directory, 'architecture/read', { ...scope(0), projectRevision: 0 }),
      /Refresh the project/,
    );
    await assert.rejects(
      request(directory, 'architecture/read', { ...scope(0), commit: 'HEAD' }),
      /recent commit/,
    );
    await request(
      directory,
      'workspace/run',
      { ...scope(0), command: 'git status --short' },
      'check-1',
    );
    await until(
      status,
      (s) => s.commands.find((c) => c.id === 'check-1')?.result?.outcome === 'passed',
    );
    assert.equal((await read(0)).validation.state, 'passed');
    assert.equal((await read(1)).validation.state, 'missing');
    const row = (await status()).sessions.find((s) => s.id === ids[0]);
    await writeFile(join(row.workspace, 'shared.ts'), 'export const key=4;\n');
    assert.equal((await read(0)).validation.state, 'stale');
    assert.equal(
      (await request(directory, 'architecture/read', { ...scope(0), commit: first.history[0].id }))
        .validation.state,
      'missing',
    );
    const risk = revisionInsight(await read(0), scope(0));
    assert.equal(risk?.kind, 'revision');
    assert.match(risk.detail, /1 other file/);
    const grouped = insights(await status(), overlaps);
    const shared = grouped.find((i) => i.kind === 'overlap');
    assert.deepEqual(shared.targets.map((t) => t.sessionId).sort(), ids.slice(0, 2).sort());
    const verify = async (id, outcome) => {
      await request(
        directory,
        'workspace/run',
        { ...scope(0), command: 'git grep -q key=4 -- shared.ts' },
        id,
      );
      await until(status, (s) => s.commands.find((c) => c.id === id)?.result?.outcome === outcome);
    };
    await verify('check-pass', 'passed');
    assert.equal(revisionInsight(await read(0), scope(0)), undefined);
    await writeFile(join(row.workspace, 'shared.ts'), 'export const key=5;\n');
    await verify('check-fail', 'failed');
    const regression = insights(await status()).find((i) => i.kind === 'regression');
    assert.deepEqual(regression?.runs, ['check-fail', 'check-pass']);
    assert.equal(regression.targets[0].folderId, folders[0].id);
    const stale = await status();
    stale.commands.find((item) => item.id === 'check-pass').params.projectRevision = 0;
    assert.equal(
      insights(stale).some((i) => i.kind === 'regression'),
      false,
    );
    await verify('check-fail-again', 'failed');
    const results = async () => recoveries((await status()).commands, row, folders[0].id);
    assert.equal((await results())[0]?.status, 'failed');
    await writeFile(join(row.workspace, 'shared.ts'), 'export const key=4;\n');
    await verify('check-fixed', 'passed');
    assert.deepEqual(insights(await status()), []);
    assert.deepEqual((await results())[0].runs, ['check-fixed', 'check-fail-again', 'check-fail']);
    assert.equal((await results())[0].status, 'recovered');
    assert.deepEqual(recoveries((await status()).commands, row, folders[1].id), []);
    assert.equal(model.requests.length, before);
    await request(
      directory,
      'project/save',
      {
        id: project.id,
        name: 'API only',
        expectedRevision: 1,
        folders: [folders[1]],
      },
      'remove-app',
    );
    for (const attempt of [
      () => read(0),
      () => local({}),
      () => recall(0, 'shared'),
      () => notes(1, {}),
      () => request(directory, 'architecture/memory', scope(2)),
      () =>
        request(directory, 'architecture/save', {
          ...scope(0),
          pins: [],
          decisions: [],
          revision: 1,
        }),
    ])
      await assert.rejects(attempt(), /Project changed|Folder no longer available/);
    assert.equal(await readFile(join(repos.app, 'shared.ts'), 'utf8'), 'export const key=1;\n');
  },
);

test('Evidence recommendations exclude unrelated activity, unstable checks and duplicate task titles', () => {
  const session = {
    id: 'current',
    state: {
      turns: ['a', 'b', 'c'].map((turnId) => ({ turnId, terminal: 'completed' })),
      items: ['a', 'b', 'c'].map((turnId) => ({
        turnId,
        kind: 'userMessage',
        text: turnId === 'c' ? 'Login private' : 'Login test',
        sourceSessionId: turnId === 'c' ? 'unrelated' : undefined,
      })),
    },
  };
  const run = (id, passed, time) => ({
    sessionId: 'current',
    operation: 'workspace/run',
    id,
    status: 'applied',
    params: { command: 'check login --private' },
    result: {
      startedAtMillis: time,
      completedAtMillis: time + 1,
      contentUnchanged: true,
      outcome: passed ? 'passed' : 'failed',
      exitCode: passed ? 0 : 1,
      endFilesFingerprint: id,
    },
  });
  const commands = [run('new', true, 5), run('old', false, 1)];
  const evidence = suggestEvidence('Login', [], [], session, commands);
  assert.equal(evidence.filter((e) => e.turn).length, 1);
  assert.equal(evidence[0].receipt.status, 'recovered');
  assert.ok(!JSON.stringify(evidence.map((e) => e.reference)).includes('private'));
  commands[0].result.contentUnchanged = false;
  assert.deepEqual(recoveries(commands, session), []);
  commands[0].result.contentUnchanged = true;
  commands[0].result.startedAtMillis = 1;
  assert.deepEqual(recoveries(commands, session), []);
  commands[0].result.startedAtMillis = 5;
  commands[0].sessionId = 'other';
  assert.deepEqual(recoveries(commands, session), []);
});

test(
  'Independent missions enforce prerequisites and shared execution limits without copying project data',
  { timeout: process.platform === 'win32' ? 240000 : 120000 },
  async (t) => {
    const { directory, model, status, repos, restart } = await fixture(t);
    const call = (op, p) => request(directory, op, p, randomUUID());
    const members = [];
    const state = [];
    for (const [index, path] of Object.values(repos).entries()) {
      const projectId = randomUUID();
      const folderId = randomUUID();
      await call('project/save', {
        id: projectId,
        name: 'Mission ' + index,
        goal: 'Local goal ' + index,
        expectedRevision: 0,
        folders: [{ id: folderId, name: 'Code', path }],
      });
      const start = await call('start', { projectId, projectRevision: 1, isolated: true });
      assert.equal(start.status, 'applied', JSON.stringify(start));
      const { sessionId } = start;
      const row = (s) => s.sessions.find((r) => r.id === sessionId);
      const live = await until(
        status,
        (s) => row(s)?.state.current && row(s)?.state.permissions?.current,
      );
      const id = randomUUID();
      const saved = await call('mission/save', {
        projectId,
        revision: 0,
        goal: 'Local goal ' + index,
        tasks: [
          {
            id,
            sessionId,
            title: 'Inspect source',
            brief: 'Only local information ' + index,
            criteria: 'Identify function',
            dependsOn: [],
          },
        ],
      });
      state.push({
        folderId,
        projectId,
        sessionId,
        taskId: id,
        revision: saved.revision,
        permissions: { [sessionId]: row(live).state.permissions.key },
        workspace: row(live).workspace,
      });
      members.push({ project: projectId, revision: 1, after: index ? [state[0].projectId] : [] });
    }
    const outcome = {
      revision: 0,
      members,
      title: 'Paired implementation',
      parallel: 1,
      launches: 2,
      tokens: 500000,
    };
    await call('workspace/outcome', { action: 'save', revision: 0, outcome, confirm: true });
    for (const item of state) {
      const { runId, revision } = await call('mission/control', {
        projectId: item.projectId,
        action: 'start',
        permissions: item.permissions,
        revision: item.revision,
        limits: { guided: true, launches: 2, tokens: 500000, minutes: 5, parallel: 1 },
      });
      Object.assign(item, { runId, revision });
    }
    const params = ({ projectId, sessionId, revision, runId, taskId }) => ({
      projectId,
      sessionId,
      revision,
      runId,
      taskId,
      guided: true,
    });
    const [a, b] = state;
    await assert.rejects(call('mission/launch', params(b)), /prerequisite/);
    assert.equal(model.requests.length, 0);
    const run = async (item) => {
      const result = await call('mission/launch', params(item));
      assert.ok(['accepted', 'applied'].includes(result.status));
      await until(
        status,
        (s) =>
          s.sessions.find((r) => r.id === item.sessionId)?.state.turns.at(-1)?.terminal ===
          'completed',
      );
      const {
        plan: { revision },
      } = await call('mission/get', { projectId: item.projectId });
      item.revision = revision;
    };
    const path = 'generated_images/approved.png';
    const file = join(a.workspace, path);
    const original = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD0cAAAAASUVORK5CYII=',
      'base64',
    );
    await mkdir(join(a.workspace, 'generated_images'));
    await writeFile(file, original);
    const asset = (item, action, params = {}) =>
      call('creative/assets', {
        sessionId: item.sessionId,
        folderId: item.folderId,
        projectRevision: 1,
        action,
        path,
        ...params,
      });
    const { digest } = await asset(a, 'preview');
    await asset(a, 'approve', { digest, revision: 0, note: 'Private design rationale' });
    assert.equal((await asset(a, 'use', { digest, revision: 1 })).digest, digest);
    assert.deepEqual((await asset(b, 'list')).history, []);
    await assert.rejects(asset(b, 'preview'));
    await run(a);
    await call('mission/advance', { projectId: a.projectId, runId: a.runId });
    a.revision = (await call('mission/get', { projectId: a.projectId })).plan.revision;
    const proof = { ...params(a), note: 'Private account decision' };
    const preview = await call('mission/evidencePreview', proof);
    await call('mission/accept', { ...proof, preview });
    await writeFile(file, Buffer.concat([original, Buffer.from('changed')]));
    await assert.rejects(asset(a, 'use', { digest, revision: 1 }));
    await assert.rejects(call('mission/launch', params(b)), /prerequisite/);
    await writeFile(file, original);
    const source = join(a.workspace, 'shared.ts');
    const text = await readFile(source, 'utf8');
    await writeFile(source, 'export const changed=42;\n');
    await assert.rejects(call('mission/launch', params(b)), /prerequisite/);
    await writeFile(source, text);
    const before = model.requests.length;
    await run(b);
    assert.ok(model.requests.length > before);
    assert.doesNotMatch(
      JSON.stringify(model.requests.slice(before)),
      /Private account decision|Only local information 0/,
    );
    assert.ok(!JSON.stringify(model.requests.slice(before)).includes(digest));
    assert.doesNotMatch(
      JSON.stringify(model.requests.slice(before)),
      /Private design rationale|approved\.png/,
    );
    await call('mission/advance', { projectId: b.projectId, runId: b.runId });
    b.revision = (await call('mission/get', { projectId: b.projectId })).plan.revision;
    const second = { ...params(b), note: 'Checked dependent work' };
    await call('mission/accept', {
      ...second,
      preview: await call('mission/evidencePreview', second),
    });
    const view = await call('workspace/outcome', { action: 'read' });
    assert.equal(view.usage.launches, 2);
    assert.equal(view.trace[0].receipts.length, 1);
    assert.deepEqual(view.trace[0].dependants, [b.projectId]);
    assert.doesNotMatch(
      JSON.stringify(view.trace),
      /Private account decision|Only local information|shared\.ts/,
    );
    const requests = model.requests.length;
    await restart();
    const restored = await call('workspace/outcome', { action: 'read' });
    assert.equal(restored.usage.launches, 2);
    assert.equal(restored.trace[1].receipts.length, 1);
    assert.doesNotMatch(JSON.stringify(restored.trace), /Private design rationale|approved\.png/);
    assert.deepEqual(restored.trace[0].dependants, [b.projectId]);
    assert.equal(restored.trace[0].receipts.length, 1);
    assert.doesNotMatch(
      JSON.stringify(restored.trace),
      /Private account decision|Only local information|shared\.ts/,
    );
    await assert.rejects(call('mission/launch', params(b)));
    assert.equal(model.requests.length, requests);
  },
);

test('Context budgets include references, skip exact repeats and keep a new session self-contained', async () => {
  const { literal, memoryContext } = await import('../ui/memoryContext.ts');
  const note = 'Use strict mode\nReference: a';
  const first = memoryContext([note, note], '', false);
  assert.equal(first.context.split(note).length, 2);
  assert.equal(first.estimate, Math.ceil(first.context.length / 4));
  const repeat = memoryContext([note], first.context, false);
  assert.equal(repeat.canAppend, false);
  assert.equal(repeat.fresh, first.context);
  assert.equal(repeat.canStart, true);
  const full = note + 'x'.repeat(4000 - first.context.length);
  assert.equal(memoryContext([full], '', false).canAppend, true);
  assert.equal(memoryContext([full + 'x'], '', false).canStart, false);
  assert.equal(memoryContext([full], 'x'.repeat(11999), false).canAppend, false);
  assert.equal(literal('![x](u)<a>'), String.raw`\!\[x\]\(u\)\<a\>`);
});

test('Creative choices are bound to a session, folder and exact bytes, including after restart', async (t) => {
  const { directory, repos, model, restart } = await fixture(t);
  const folders = Object.entries(repos).map(([name, path]) => ({ id: randomUUID(), name, path }));
  const projectId = randomUUID();
  await request(directory, 'project/save', {
    id: projectId,
    name: 'Art',
    folders,
    expectedRevision: 0,
  });
  const { sessionId } = await request(directory, 'start', {
    projectId,
    projectRevision: 1,
    permissionProfile: ':read-only',
  });
  assert.ok(sessionId);
  const scope = { sessionId, folderId: folders[0].id, projectRevision: 1 };
  const run = (action, params = {}) =>
    request(directory, 'creative/assets', { ...scope, action, ...params });
  const dir = join(repos.app, 'generated_images');
  await mkdir(dir);
  const path = 'generated_images/boat.png';
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD0cAAAAASUVORK5CYII=',
    'base64',
  );
  await writeFile(join(dir, 'boat.png'), png);
  const { symlink, link, truncate } = await import('node:fs/promises');
  await writeFile(join(dir, 'fake.png'), 'not an image');
  await writeFile(join(dir, 'huge.png'), png);
  await truncate(join(dir, 'huge.png'), 13 * 1024 * 1024);
  if (process.platform !== 'win32') {
    await symlink(join(dir, 'boat.png'), join(dir, 'alias.png'));
    await link(join(dir, 'fake.png'), join(dir, 'link.png'));
  }
  const count = model.requests.length;
  const listed = await run('list');
  assert(listed.paths.includes(path));
  for (const bad of [
    '../boat.png',
    'generated_images/../boat.png',
    'generated_images/a/b.png',
    'generated_images/alias.png',
    'generated_images/huge.png',
    'generated_images/fake.png',
    'generated_images/CON.png',
    'generated_images/boat.png:foo.png',
  ])
    await assert.rejects(run('preview', { path: bad }));
  for (const params of [
    { projectRevision: 2 },
    { folderId: randomUUID() },
    { sessionId: randomUUID() },
    { folderId: folders[1].id },
  ])
    await assert.rejects(run('preview', { path, ...params }));
  const { digest, data } = await run('preview', { path });
  assert.deepEqual(Buffer.from(data, 'base64'), png);
  await assert.rejects(run('use', { path, digest, revision: 0 }));
  const choices = await Promise.allSettled(
    ['a', 'b'].map((note) => run('approve', { path, digest, revision: 0, note })),
  );
  assert.equal(choices.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await run('use', { path, digest, revision: 1 })).digest, digest);
  const other = await run('list', { folderId: folders[1].id });
  assert.deepEqual(other.history, []);
  assert.equal(other.revision, 0);
  await writeFile(join(dir, 'mismatch.jpg'), png);
  await assert.rejects(run('preview', { path: 'generated_images/mismatch.jpg' }));
  await assert.rejects(
    request(directory, 'creative/job', {
      ...scope,
      action: 'generate',
      confirmed: true,
      kind: 'image',
      brief: 'test',
      frame: 'Square',
    }),
  );
  assert.equal(model.requests.length, count);
  await restart();
  assert.equal((await run('list')).history[0].asset.digest, digest);
  await writeFile(join(dir, 'boat.png'), Buffer.concat([png, Buffer.from('changed')]));
  await assert.rejects(run('use', { path, digest, revision: 1 }));
  await assert.rejects(run('approve', { path, digest, revision: 1 }));
  assert.equal((await run('revoke', { revision: 1 })).revision, 2);
});

test(
  'Living Studio holds a session, saves only reviewed bytes and releases Muse',
  { timeout: 120000 },
  async (t) => {
    const { directory, repos, status } = await fixture(t);
    const { sessionId } = await request(directory, 'start', { workspace: repos.app }, 'edit-start');
    const state = await until(
      status,
      (s) => s.sessions.find((x) => x.id === sessionId)?.state.permissions?.current,
    );
    const { generation } = state.sessions.find((x) => x.id === sessionId);
    // Muse may omit empty sessions from durable history. Establish a real
    // completed turn before testing resume with an edit hold and terminal.
    const seed = await request(
      directory,
      'turn',
      { sessionId, text: 'Inspect app.ts' },
      'studio-seed',
    );
    assert.ok(['applied', 'accepted'].includes(seed.status));
    await until(
      status,
      (s) =>
        s.sessions.find((x) => x.id === sessionId)?.state.turns?.at(-1)?.terminal === 'completed',
    );
    const path = 'src/nested/app.ts',
      file = join(repos.app, path);
    await mkdir(join(repos.app, 'src/nested'), { recursive: true });
    await writeFile(file, 'initial');
    const op = (action, params = {}) =>
      request(directory, 'studio/edit', { sessionId, generation, path, action, ...params });
    const snapshot = await op('open');
    assert.equal(snapshot.text, await readFile(file, 'utf8'));
    await assert.rejects(op('open', { path: '../api/app.ts' }));
    await assert.rejects(op('claim', { revision: snapshot.revision, generation: generation + 1 }));
    const { lease } = await op('claim', { revision: snapshot.revision });
    await assert.rejects(op('claim', { revision: snapshot.revision }));
    await assert.rejects(
      request(directory, 'turn', { sessionId, text: 'Do not send' }, 'held-turn'),
      /Studio/,
    );
    await assert.rejects(op('renew', { lease, generation: generation + 1 }));
    const other = await request(directory, 'start', { workspace: repos.app }, 'studio-peer');
    await until(
      status,
      (s) => s.sessions.find((x) => x.id === other.sessionId)?.state.permissions?.current,
    );
    await assert.rejects(
      request(directory, 'turn', { sessionId: other.sessionId, text: 'Wait' }, 'held-peer'),
      /Studio/,
    );
    const save = async (revision, text) => {
      const transfer = randomUUID();
      const meta = { revision, transfer, lease };
      await op('chunk', { ...meta, offset: 0, text: '// π\n' });
      await assert.rejects(op('chunk', { ...meta, offset: 1, text }));
      await op('chunk', { ...meta, offset: 6, text });
      return op('save', { ...meta, bytes: 6 + Buffer.byteLength(text) });
    };
    const text = 'x'.repeat(20000);
    const saved = await save(snapshot.revision, text);
    assert.equal(await readFile(file, 'utf8'), '// π\n' + text);
    await writeFile(file, 'other edit');
    await assert.rejects(save(saved.revision, 'stale'), /changed/);
    assert.equal(await readFile(file, 'utf8'), 'other edit');
    const terminal = await request(directory, 'studio/runtime', {
      sessionId,
      generation,
      task: 'reset',
      action: 'start',
      confirmed: true,
    });
    // A recovered host must not leave a stale edit hold on this file.
    await request(directory, 'resume', { sessionId }, 'studio-recover');
    const resumed = await until(status, (s) =>
      s.sessions.some(
        (x) => x.id === sessionId && x.generation > generation && x.state.permissions?.current,
      ),
    );
    await assert.rejects(
      request(directory, 'studio/runtime', {
        sessionId,
        generation,
        task: 'reset',
        action: 'stop',
        handle: terminal.handle,
      }),
      /closed/,
    );
    const nextGeneration = resumed.sessions.find((x) => x.id === sessionId).generation;
    await assert.rejects(op('renew', { lease, generation: nextGeneration }));
    const latest = await op('open', { generation: nextGeneration });
    const fresh = await op('claim', { generation: nextGeneration, revision: latest.revision });
    await op('release', fresh);
    const peer = resumed.sessions.find((x) => x.id === other.sessionId);
    const peerEdit = {
      sessionId: other.sessionId,
      generation: peer.generation,
      path,
      action: 'claim',
      revision: latest.revision,
    };
    await request(directory, 'studio/edit', peerEdit);
    await request(
      directory,
      'session/archive',
      { sessionId: other.sessionId },
      'studio-archive-peer',
    );
    const afterArchive = await op('claim', {
      generation: nextGeneration,
      revision: latest.revision,
    });
    await op('release', afterArchive);
    await assert.rejects(op('renew', { ...fresh, generation: nextGeneration }));
    const result = await request(
      directory,
      'turn',
      { sessionId, text: 'Inspect app.ts' },
      'after-edit',
    );
    assert.ok(['applied', 'accepted'].includes(result.status));
  },
);
test(
  'Living Runtime executes covered tests and debug steps in a scoped PTY',
  { timeout: 90000 },
  async (t) => {
    const { directory, repos, status } = await fixture(t);
    const { sessionId } = await request(directory, 'start', { workspace: repos.app }, 'runtime');
    const state = await until(
      status,
      (s) => s.sessions.find((x) => x.id === sessionId)?.state.permissions?.current,
    );
    const { generation } = state.sessions.find((x) => x.id === sessionId);
    const scope = { sessionId, generation, task: 'checkout' };
    const op = (action, p = {}) => request(directory, 'studio/runtime', { ...scope, action, ...p });
    const server = 'local.cjs';
    const serverFile = join(repos.app, server);
    const broken = [
      "const http=require('node:http');",
      'const app=http.createServer(async(req,res)=>{',
      "if(req.url==='/'){const response=await fetch('http://127.0.0.1:'+app.address().port+'/inventory?private');res.writeHead(response.status)}",
      'else res.writeHead(503);res.end();});',
      "app.listen(0,'127.0.0.1',async()=>{await fetch('http://127.0.0.1:'+app.address().port+'/');app.close()});",
    ].join('\n');
    await writeFile(serverFile, broken);
    const edit = (action, extra = {}) =>
      request(directory, 'studio/edit', { ...scope, path: server, action, ...extra });
    const check = async (revision, status) => {
      const handle = await op('start', {
        mode: 'trace',
        entry: server,
        revision,
        cols: 16,
        confirmed: true,
      });
      try {
        const result = await until(
          () => op('read', handle),
          (r) => r.exit !== null,
        );
        const text = Buffer.from(result.data, 'base64').toString();
        assert.equal(result.exit, 0, text);
        assert.doesNotMatch(text, /inventory|private/);
        const { traceStream } = await import('../ui/studio/trace.ts');
        const { rows, output } = traceStream()(text, false, true);
        assert.doesNotMatch(output, /\[runtime\]/);
        const call = rows.find((r) => r.kind === 'fetch' && r.parent);
        assert.equal(call?.source, 'local.cjs:3', text);
        assert.equal(call.status, status);
        assert.equal(rows.find((r) => r.id === call.parent)?.status, status);
      } finally {
        await op('stop', handle);
      }
    };
    const initial = await edit('open');
    await check(initial.revision, 503);
    const { lease } = await edit('claim', { revision: initial.revision });
    const meta = { lease, transfer: randomUUID(), revision: initial.revision };
    const fixed = broken.replace('503', '200');
    await edit('chunk', { ...meta, offset: 0, text: fixed });
    const saved = await edit('save', { ...meta, bytes: Buffer.byteLength(fixed) });
    assert.equal(await readFile(serverFile, 'utf8'), fixed);
    await edit('release', { lease });
    await assert.rejects(
      op('start', { mode: 'trace', entry: server, revision: initial.revision, confirmed: true }),
    );
    await check(saved.revision, 200);
    const entry = 'checkout.cjs';
    await writeFile(
      join(repos.app, entry),
      'function total(n){\n  const price=n*3;\n  console.log(price);\n}\ntotal(7);',
    );
    await writeFile(
      join(repos.app, 'checkout.test.cjs'),
      "require('node:test')('environment',()=>require('node:assert/strict').equal(process.env.NODE_ENV,'test'));",
    );
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(join(repos.app, 'checkout.db'));
    db.exec("CREATE TABLE orders AS SELECT 21 AS total,'private' AS token");
    db.close();
    const catalog = await op('discover');
    assert.ok(catalog.tests.includes('checkout.test.cjs'));
    assert.ok(catalog.databases.includes('checkout.db'));
    assert.deepEqual((await op('database', { path: 'checkout.db', table: 'orders' })).rows, [
      ['21', 'Hidden'],
    ]);
    await assert.rejects(op('database', { path: '../checkout.db' }));
    await assert.rejects(op('start', { confirmed: true, environment: 'NODE_OPTIONS' }));
    const { revision } = await request(directory, 'studio/edit', {
      ...scope,
      action: 'open',
      path: entry,
    });
    const config = { confirmed: true, mode: 'debug', entry, line: 2, cols: 16, revision };
    await assert.rejects(op('start', { ...config, revision: 'stale' }));
    const debug = await op('start', config);
    const output = (r) => Buffer.from(r.data, 'base64').toString();
    try {
      const first = await until(
        () => op('read', debug),
        (r) => r.exit !== null || output(r).includes('Ready to step'),
      );
      assert.match(output(first), /Source: checkout\.cjs:2/);
      assert.match(output(first), /n = 7/);
      assert.ok((await op('resources', debug)).nodes.some((p) => p.pid === first.pid));
      await assert.rejects(op('input', { ...debug, input: 'eval\r' }));
      await op('input', { ...debug, input: 'next\r' });
      await until(
        () => op('read', debug),
        (r) => output(r).includes('price = 21'),
      );
      await op('input', { ...debug, input: 'resume\r' });
      assert.equal(
        (
          await until(
            () => op('read', debug),
            (r) => r.exit !== null,
          )
        ).exit,
        0,
      );
    } finally {
      await op('stop', debug);
    }
    const run = await op('start', {
      confirmed: true,
      mode: 'test',
      revision: (await op('testRevision', { entry: 'checkout.test.cjs' })).revision,
      entry: 'checkout.test.cjs',
      environment: 'test',
    });
    try {
      const last = await until(
        () => op('read', run),
        (r) => r.exit !== null,
      );
      assert.equal(last.exit, 0, output(last));
      assert.match(output(last), /coverage/i);
    } finally {
      await op('stop', run);
    }
  },
);
test(
  'Living Studio only starts a confirmed shell or reviewed script and isolates output',
  { timeout: 90000 },
  async (t) => {
    const { directory, repos, status } = await fixture(t);
    const { sessionId } = await request(directory, 'start', { workspace: repos.app }, 'studio-pty');
    const state = await until(
      status,
      (s) => s.sessions.find((x) => x.id === sessionId)?.state.permissions?.current,
    );
    const { generation } = state.sessions.find((x) => x.id === sessionId);
    const op = (action, p = {}) =>
      request(directory, 'studio/runtime', { action, sessionId, generation, task: 'demo', ...p });
    await writeFile(
      join(repos.app, 'package.json'),
      JSON.stringify({ scripts: { 'dev:app': 'echo OK', 'bad;run': 'echo oops' } }),
    );
    const { scripts, revision } = await op('scripts');
    assert.deepEqual(
      scripts.map((s) => s.name),
      ['dev:app'],
    );
    await assert.rejects(op('start'));
    await assert.rejects(op('start', { script: 'dev:app', confirmed: true, revision: 'stale' }));
    await assert.rejects(op('start', { script: 'bad;run', confirmed: true, revision }));
    const marker = randomUUID().slice(0, 12);
    await writeFile(join(repos.app, 'studio-check.txt'), marker + '\n');
    const { handle } = await op('start', { confirmed: true });
    try {
      await assert.rejects(op('read', { task: 'different', handle }));
      const [search, frame] = await Promise.all([
        request(directory, 'studio/recall', {
          sessionId,
          generation,
          query: 'shared',
          focus: 'shared.ts',
        }),
        op('read', { handle }),
        op('resize', { handle, cols: 88, rows: 20 }),
      ]);
      assert.ok(search.results.some((hit) => hit.path === 'shared.ts'));
      assert.equal(frame.exit, null);
      assert.ok((await op('resources', { handle })).processes >= 1);
      await op('input', {
        handle,
        input: process.platform === 'win32' ? 'type studio-check.txt\r' : 'cat studio-check.txt\r',
      });
      // Only the correct working directory can supply the unpredictable marker.
      // Terminal echo alone cannot satisfy this check.
      let last;
      try {
        await until(
          () => op('read', { handle }),
          (r) => {
            last = r;
            return Buffer.from(r.data, 'base64').toString().includes(marker);
          },
        );
      } catch (error) {
        throw new Error(
          `Terminal did not read project marker (exit ${last?.exit ?? 'pending'}, ${last?.retained ?? 0} bytes)`,
          { cause: error },
        );
      }
    } finally {
      await op('stop', { handle });
    }
    await assert.rejects(op('read', { handle }));
    if (process.platform !== 'win32') {
      // The leader exits before Stop. Its background job ignores HUP and TERM.
      const shell = await op('start', { confirmed: true });
      try {
        await op('input', {
          ...shell,
          input: "(trap '' HUP TERM; exec sleep 30) & echo $! > bg.pid; sleep 0.2; exit\r",
        });
        const pid = await until(
          async () => Number(await readFile(join(repos.app, 'bg.pid'), 'utf8')),
          (n) => n > 1,
        );
        await until(
          () => op('read', shell),
          (r) => r.exit !== null,
        );
        await until(async () => {
          try {
            process.kill(pid, 0);
            return false;
          } catch (e) {
            return e.code === 'ESRCH';
          }
        }, Boolean);
      } finally {
        await op('stop', shell);
      }
    }
    const run = await op('start', { script: 'dev:app', confirmed: true, revision });
    try {
      const end = await until(
        () => op('read', run),
        (r) => r.exit !== null,
      );
      assert.equal(end.exit, 0, Buffer.from(end.data, 'base64').toString());
      assert.match(Buffer.from(end.data, 'base64').toString(), /OK/);
    } finally {
      await op('stop', run);
    }
  },
);

test('Studio budgets whole context records in UTF-8 and skips prior evidence without rewriting instructions', async () => {
  const { pack, bytes } = await import('../ui/studio/context.ts');
  const entry = { kind: 'Decision', topic: 'Permissions', note: 'Keep approvals local 🔒' };
  const large = { ...entry, note: 'あ'.repeat(800) };
  const task = 'Check that approval prompts are clear.';
  const result = pack(task, [entry, entry, large], 1200);
  assert.equal(result.repeated, 1);
  assert.equal(result.omitted, 1);
  assert.ok(result.text.startsWith(task));
  assert.ok(result.added <= 1200);
  assert.ok(bytes(result.text) < bytes(JSON.stringify([entry, entry, large])) / 10);
  assert.equal(pack(task, [entry], 1200, result.text).text, task);
});
test(
  'Living Studio inserts only the approved asset and cannot replace a destination',
  { timeout: 60000 },
  async (t) => {
    const { directory, repos, status } = await fixture(t);
    const { sessionId } = await request(
      directory,
      'start',
      { workspace: repos.app },
      'insert-demo',
    );
    const state = await until(
      status,
      (s) => s.sessions.find((x) => x.id === sessionId)?.state.permissions?.current,
    );
    const { generation } = state.sessions.find((x) => x.id === sessionId);
    const path = 'generated_images/boat.png',
      destination = 'public/images/ship.png';
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD0cAAAAASUVORK5CYII=',
      'base64',
    );
    for (const d of ['generated_images', 'public', 'public/images'])
      await mkdir(join(repos.app, d));
    await writeFile(join(repos.app, path), png);
    const { digest } = await request(directory, 'creative/assets', {
      sessionId,
      path,
      action: 'preview',
    });
    const insert = (params = {}) =>
      request(directory, 'studio/insert', {
        sessionId,
        generation,
        path,
        destination,
        digest,
        revision: 1,
        ...params,
      });
    await assert.rejects(insert());
    await request(directory, 'creative/assets', {
      sessionId,
      path,
      action: 'approve',
      revision: 0,
      digest,
    });
    await assert.rejects(insert({ destination: '../outside.png' }));
    await assert.rejects(insert({ destination: 'public/file.exe' }));
    await insert();
    assert.deepEqual(await readFile(join(repos.app, destination)), png);
    await writeFile(join(repos.app, destination), 'preserved');
    await assert.rejects(insert());
    assert.equal(await readFile(join(repos.app, destination), 'utf8'), 'preserved');
    await writeFile(join(repos.app, path), Buffer.concat([png, Buffer.from('changed')]));
    await assert.rejects(insert({ destination: 'public/again.png' }));
  },
);

test('Studio suggestions bind to an exact session, folder, revision and unique selection', async () => {
  const { proposal, observedWrite } = await import('../ui/studio/proposal.ts');
  const doc = { path: 'index.ts', revision: 'abc', base: 'first\r\nunique' };
  const proposed = { ...doc, folderId: 'app', before: 'unique', after: 'refined' };
  const agent = { kind: 'agentMessage', status: 'completed', text: JSON.stringify(proposed) };
  assert.equal(proposal(doc, [agent], 's', 'app').from, 6);
  assert.equal(proposal(doc, [agent], 's', 'other'), undefined);
  assert.equal(proposal({ ...doc, revision: 'def' }, [agent], 's', 'app'), undefined);
  assert.equal(proposal({ ...doc, base: 'unique unique' }, [agent], 's', 'app'), undefined);
  assert.equal(proposal(doc, [{ ...agent, sourceSessionId: 'other' }], 's', 'app'), undefined);
  const item = {
    kind: 'toolCall',
    tool: 'edit',
    args: JSON.stringify({ file_path: '/demo/index.ts' }),
    status: 'completed',
  };
  const session = { id: 's', state: { items: [item] } };
  assert.ok(observedWrite('index.ts', '/demo', session));
  assert.ok(!observedWrite('index.ts', '/another', session));
});

test(
  'Living Agents transfers forks and side chats, preserves the parent and rejects stale targets',
  { timeout: 120000 },
  async (t) => {
    const { directory, repos, status } = await fixture(t);
    const { sessionId } = await request(directory, 'start', { workspace: repos.app }, 'parent');
    const current = async (id) =>
      (
        await until(status, (s) => s.sessions.find((row) => row.id === id)?.state.current)
      ).sessions.find((r) => r.id === id);
    const { generation } = await current(sessionId);
    const control = (action, params = {}, id = randomUUID()) =>
      request(directory, 'agentControl', { sessionId, generation, action, ...params }, id);
    await assert.rejects(
      control('session/sideChat', { generation: generation + 1 }),
      /reconnected/,
    );
    const inventory = await request(directory, 'agentInventory', { sessionId });
    assert.deepEqual(inventory, { tasks: [], agents: [] });
    const turn = await request(directory, 'turn', { sessionId, text: 'Give one short greeting.' });
    await until(status, (s) => s.sessions[0].state.turns.some((t) => t.terminal === 'completed'));
    const target = turn.result.turnId;
    const fork = await control('session/fork', { target }, 'fork-request');
    assert.ok(fork.result?.branchId, JSON.stringify(fork));
    const replay = await control('session/fork', { target }, 'fork-request');
    assert.equal(replay.result.branchId, fork.result.branchId);
    const forkRow = await current(fork.result.branchId);
    assert.equal(forkRow.branchSource.turnId, target);
    assert.ok(forkRow.state.turns.some((t) => t.terminal === 'completed'));
    const side = await control('session/sideChat');
    assert.ok(side.result?.branchId, JSON.stringify(side));
    const sideRow = await current(side.result.branchId);
    assert.equal(sideRow.state.turns.length, 0);
    assert.equal(sideRow.branchSource.sessionId, sessionId);
    assert.equal((await current(sessionId)).generation, generation);
    assert.equal((await status()).sessions.length, 3);
    assert.equal(
      (await control('session/declareExternalWait', { text: 'Waiting for a check' })).result
        .declared,
      true,
    );
    const waitState = (s) => s.sessions.find((r) => r.id === sessionId)?.state.living?.wait;
    await until(status, (s) => waitState(s)?.reason === 'Waiting for a check');
    assert.equal((await control('session/clearExternalWait')).result.declared, false);
    await until(status, (s) => waitState(s) === null);
    await control('recap/request');
    await until(
      status,
      (s) =>
        s.sessions.find((r) => r.id === sessionId)?.state.living?.recap?.status === 'completed',
    );
  },
);

test(
  'Living Agents queues and withdraws a turn, clarifies a question and tracks a goal',
  { timeout: 90000 },
  async (t) => {
    const { directory, repos, status } = await fixture(t);
    const { sessionId } = await request(
      directory,
      'start',
      { workspace: repos.app },
      'agent-session',
    );
    const read = async () => (await status()).sessions.find((s) => s.id === sessionId).state;
    await until(read, (s) => s.permissions?.current);
    const control = async (action, details = {}) => {
      const receipt = await request(directory, 'agentControl', {
        sessionId,
        generation: 1,
        action,
        ...details,
      });
      assert.ok(['accepted', 'applied'].includes(receipt.status), JSON.stringify(receipt.error));
      return receipt.result;
    };
    const first = await request(directory, 'turn', { sessionId, text: 'STAGE_A_INPUT' });
    const pending = await until(read, (s) => s.userInputs.length > 0);
    const queued = await control('turn/start', {
      target: first.result.turnId,
      text: 'Save for later',
    });
    assert.equal(queued.disposition, 'queued');
    await until(read, (s) => s.living.queue.length === 1);
    await control('turn/unqueue', { target: queued.turnId });
    await until(read, (s) => s.living.queue.length === 0);
    await control('userInput/clarify', {
      target: pending.userInputs[0].userInputId,
      text: 'Explain which entry is available first.',
    });
    await until(read, (s) => !s.activeTurnId && !s.userInputs.length);
    await control('goal/set', { text: 'Review the project', expected: null });
    const goal = async () => (await read()).sessionState?.['session/goalChanged']?.goal;
    const initial = await until(goal, (g) => g?.objective === 'Review the project');
    await control('goal/pause', { expected: initial.updatedAtMs });
    const paused = await until(goal, (g) => g?.status === 'paused');
    await control('goal/edit', { text: 'Review the app', expected: paused.updatedAtMs });
    const edited = await until(goal, (g) => g?.objective === 'Review the app');
    await control('goal/clear', { expected: edited.updatedAtMs });
    await until(read, (s) => !s.sessionState?.['session/goalChanged']?.goal);
  },
);

test(
  'Project intelligence isolates linked evidence and restores corrected decisions',
  { timeout: 180000 },
  async (t) => {
    const { directory, status, repos, restart, model } = await fixture(t);
    const call = (op, p) => request(directory, op, p, randomUUID());
    const query = 'What would replacing our authentication provider affect?';
    const scopes = [],
      members = [];
    const unrelated = join(repos.app, '..', 'unrelated');
    await mkdir(unrelated);
    await git(unrelated, 'init', '-q');
    const roots = [repos.app, repos.api, unrelated];
    for (const [index, path] of roots.entries()) {
      const projectId = randomUUID(),
        folderId = randomUUID();
      const content = [
        '// Decision: Use OIDC because sessions are short\nexport const login = true;\n',
        '// Convention: Always validate identity locally\nexport const sso = true;\n',
        'export const privateLoginMarker=true;\n',
      ][index];
      await writeFile(join(path, 'shared.ts'), content);
      await writeFile(join(path, 'app.test.ts'), "import './app';\n");
      await git(path, 'add', '.');
      await git(
        path,
        '-c',
        'user.name=QA',
        '-c',
        'user.email=qa@example.test',
        'commit',
        '-qm',
        'Initial fixture',
      );
      await call('project/save', {
        id: projectId,
        name: 'Source ' + index,
        goal: 'Review access',
        expectedRevision: 0,
        folders: [{ id: folderId, name: 'Code', path }],
      });
      const { sessionId } = await call('start', { projectId, projectRevision: 1 });
      const row = (s) => s.sessions.find((r) => r.id === sessionId);
      const live = await until(status, (s) => row(s)?.state.current);
      scopes.push({ sessionId, folderId, generation: row(live).generation, projectRevision: 1 });
      members.push({ project: projectId, revision: 1, after: [] });
    }
    // Empty sessions can be omitted from Muse history. Give the two linked
    // sessions durable turns through the controlled provider before exploring.
    for (const { sessionId } of scopes.slice(0, 2)) {
      const seed = await call('turn', { sessionId, text: 'Inspect app.ts' });
      assert.ok(['applied', 'accepted'].includes(seed.status));
      await until(
        status,
        (s) =>
          s.sessions.find((r) => r.id === sessionId)?.state.turns?.at(-1)?.terminal === 'completed',
      );
    }
    const beforeExploring = model.requests.length;
    const scan = (selected = scopes.slice(0, 2), q = query) =>
      call('architecture/intelligence', { query: q, scopes: selected, outcomeRevision: 1 });
    await assert.rejects(scan(), /Linked projects changed/);
    await call('workspace/outcome', {
      action: 'save',
      revision: 0,
      confirm: true,
      outcome: {
        revision: 0,
        members: members.slice(0, 2),
        title: 'Authentication upgrade',
        parallel: 1,
        launches: 2,
        tokens: 50000,
      },
    });
    await assert.rejects(scan(scopes), /Linked projects changed/);
    await assert.rejects(scan([scopes[0], scopes[0]]), /once/);
    await assert.rejects(scan([{ ...scopes[0], generation: -1 }]), /Refresh/);
    const initial = await scan();
    assert.equal(initial.results.length, 2);
    for (const result of initial.results) {
      assert.ok(
        result.hits.some((h) => h.path === 'shared.ts'),
        JSON.stringify(result.hits),
      );
      assert.ok(
        result.nodes.find((n) => n.path === 'app.test.ts').links.some((l) => l.path === 'app.ts'),
      );
    }
    assert.ok(!JSON.stringify(initial).includes('privateLoginMarker'));
    assert.equal(initial.results[1].examples[0].kind, 'Convention');
    assert.match(
      initial.results[0].hits.find((h) => h.path === 'shared.ts').note,
      /export const login/,
    );
    const comments = await scan([scopes[0]], 'short');
    assert.equal(comments.results[0].hits.find((h) => h.path === 'shared.ts').line, 1);
    assert.ok((await scan([scopes[0]], '')).results[0].hits.some((h) => h.path === 'app.ts'));
    const save = {
      ...scopes[0],
      action: 'save',
      revision: 0,
      kind: 'Decision',
      topic: 'Authentication',
      note: 'Use short sessions',
      why: 'Limit exposure',
      rejected: 'Static credentials',
      path: 'shared.ts',
      digest: initial.results[0].examples[0].digest,
      imports: [],
    };
    await assert.rejects(
      call('architecture/knowledge', { ...save, imports: 'invalid' }),
      /Invalid reviewed imports/,
    );
    const stored = await call('architecture/knowledge', save);
    const verify = () =>
      call('architecture/intelligence', {
        query,
        scopes: scopes.slice(0, 2),
        outcomeRevision: 1,
        validateOnly: true,
      });
    const policy = async (settingsRevision, disabled) =>
      call('architecture/knowledge', {
        ...scopes[0],
        action: 'settings',
        settingsRevision,
        disabled,
      });
    const off = await policy(stored.settingsRevision, ['recall']);
    const sourceOnly = await scan();
    assert.ok(sourceOnly.results[0].hits.some((h) => h.kind === 'Source'));
    assert.ok(!JSON.stringify(sourceOnly).includes(save.note));
    assert.deepEqual(await verify(), { authority: sourceOnly.authority });
    const noSuggestions = await policy(off.settingsRevision, ['suggestions']);
    assert.notEqual((await verify()).authority, sourceOnly.authority);
    assert.deepEqual((await scan()).results[0].examples, []);
    await policy(noSuggestions.settingsRevision, []);
    const before = await scan();
    assert.ok(before.results[0].hits.some((h) => h.note === save.note));
    await writeFile(join(repos.app, 'shared.ts'), "import './app';\nexport const login=true;\n");
    const drift = (await scan()).results[0];
    assert.deepEqual(drift.warnings[0].added, ['app.ts']);
    assert.ok(!drift.hits.some((h) => h.note === save.note));
    const changed = {
      ...save,
      id: stored.entries[0].id,
      revision: stored.revision,
      digest: drift.nodes.find((n) => n.path === 'shared.ts').digest,
      note: 'Rotate sessions',
      imports: ['app.ts'],
    };
    await call('architecture/knowledge', changed);
    await assert.rejects(call('architecture/knowledge', changed), /changed/);
    const baseline = await Promise.all(roots.map((path) => git(path, 'status', '--porcelain')));
    await restart();
    // The supervisor can answer status before session recovery has run.
    const linked = scopes.slice(0, 2);
    const restored = await until(
      status,
      (s) =>
        linked.every((scope) => {
          const row = s.sessions.find((r) => r.id === scope.sessionId);
          return row?.generation > scope.generation && row.state.current;
        }),
      600, // Two hosts can recover concurrently on a cold Windows runner.
    );
    await assert.rejects(scan(), /Refresh/);
    for (const scope of linked)
      scope.generation = restored.sessions.find((row) => row.id === scope.sessionId).generation;
    const current = await scan();
    assert.ok(current.results[0].hits.some((h) => h.note === changed.note));
    assert.ok(!JSON.stringify(current).includes(save.note));
    const history = await call('architecture/knowledge', { ...scopes[0], action: 'read' });
    assert.equal(history.entries[0].history.at(-1).note, save.note);
    await call('workspace/outcome', { action: 'clear', confirm: true, revision: 1 });
    await assert.rejects(scan(), /Linked projects changed/);
    await assert.rejects(verify(), /Linked projects changed/);
    assert.equal(model.requests.length, beforeExploring);
    assert.deepEqual(
      await Promise.all(roots.map((path) => git(path, 'status', '--porcelain'))),
      baseline,
    );
  },
);

test(
  'Agent ecosystem binds selected instructions once and isolates grants',
  { timeout: 180000 },
  async (t) => {
    const { directory, model, status, repos } = await fixture(t);
    const call = (op, p, id = randomUUID()) => request(directory, op, p, id);
    const library = (p, id) => call('agent/library', p, id);
    assert.ok((await status()).features.includes('agentEcosystem'));
    const projects = [];
    for (const name of ['App', 'API', 'Excluded']) {
      projects.push(
        await call('project/save', {
          id: randomUUID(),
          name,
          expectedRevision: 0,
          folders: [{ id: randomUUID(), name, path: name === 'API' ? repos.api : repos.app }],
        }),
      );
    }
    const project = projects[0].id;
    const skill = {
      id: randomUUID(),
      project,
      name: 'Triage',
      text: 'Inspect the signature SAMPLE_TRIAGE.',
    };
    const p = {
      id: randomUUID(),
      project,
      name: 'Reviewer',
      permission: ':read-only',
      instructions: 'Start with SAMPLE_REVIEW.',
      model: 'stage-a-fixture',
      effort: 'medium',
      skills: [skill.id],
      servers: [],
    };
    const team = {
      id: randomUUID(),
      name: 'Pair',
      project,
      goal: 'Review changes',
      criteria: 'One example',
      steps: [{ profile: p.id, task: 'Verify' }],
    };
    const value = { profiles: [p], skills: [skill], servers: [], teams: [team] };
    const save = { action: 'save', revision: 0, confirmed: true, value };
    await assert.rejects(library({ ...save, confirmed: false }));
    await assert.rejects(
      library({ ...save, value: { ...value, profiles: [{ ...p, project: '' }] } }),
      /unavailable skill/,
    );
    await assert.rejects(
      library({
        ...save,
        value: {
          ...value,
          servers: [
            { id: randomUUID(), project, name: 'Bad', url: 'https:\/\/example.test/?test=1' },
          ],
        },
      }),
      /HTTPS/,
    );
    const result = await library(save, 'agent-library-1');
    assert.equal(result.revision, 1);
    assert.deepEqual(await library(save, 'agent-library-1'), result);
    await assert.rejects(library(save), /changed/);
    const params = {
      projectId: project,
      projectRevision: 1,
      modelId: p.model,
      permissionProfile: p.permission,
      specialist: { id: p.id, revision: 1, confirmed: true, team: team.id, step: 0 },
    };
    for (const x of projects.slice(1))
      await assert.rejects(call('start', { ...params, projectId: x.id }), /not available/);
    await assert.rejects(
      call('start', {
        ...params,
        permissionProfile: ':unrestricted',
        permissionProfileConfirmed: true,
      }),
      /permission/,
    );
    const started = await call('start', params, 'reviewer-1');
    assert.equal(started.status, 'applied', JSON.stringify(started));
    const sessionId = started.sessionId;
    const current = (s) => s.sessions.find((x) => x.id === sessionId);
    assert.equal(current(await status()).specialist.assignment.team, team.id);
    assert.equal(current(await status()).state.modelRoute.modelId, p.model);
    assert.equal(current(await status()).effortPreset.preset, 'specialist');
    const revised = await library({
      ...save,
      revision: 1,
      value: { ...value, profiles: [{ ...p, instructions: 'New version' }] },
    });
    assert.equal(revised.history[0].value.profiles[0].instructions, p.instructions);
    await assert.rejects(call('start', params), /current specialist/);
    const before = model.requests.length;
    await call('turn', { sessionId, text: 'Check the file' });
    await until(status, (s) => current(s)?.state.turns.at(-1)?.terminal === 'completed');
    const observed = JSON.stringify(model.requests.slice(before));
    assert.ok(observed.includes('SAMPLE_REVIEW') && observed.includes('SAMPLE_TRIAGE'));
    assert.equal(current(await status()).specialistBriefed, true);
    const other = await call('start', { projectId: projects[1].id, projectRevision: 1 });
    const second = other.sessionId;
    assert.equal(other.status, 'applied');
    assert.equal((await status()).sessions.find((x) => x.id === second).specialist, undefined);
    const cursor = model.requests.length;
    await call('turn', { sessionId: second, text: 'Inspect shared.ts' });
    await until(
      status,
      (s) => s.sessions.find((x) => x.id === second)?.state.turns.at(-1)?.terminal === 'completed',
    );
    assert.doesNotMatch(
      JSON.stringify(model.requests.slice(cursor)),
      /SAMPLE_REVIEW|SAMPLE_TRIAGE/,
    );
    const restored = await library({ ...save, revision: 2, value: revised.history[0].value });
    assert.equal(restored.revision, 3);
    assert.deepEqual(restored.value, value);
    assert.equal(await git(repos.api, 'status', '--porcelain'), '');
    assert.equal(await git(repos.app, 'status', '--porcelain'), '');
    await call('session/archive', { sessionId });
    assert.equal(current(await status()).lifecycle, 'archived');
    await assert.rejects(call('resume', { sessionId }));
    assert.equal((await status()).sessions.find((x) => x.id === second).lifecycle, 'connected');
  },
);
test(
  'Specialist connections require trust and only contact the approved server',
  { timeout: 180000 },
  async (t) => {
    const { createServer } = await import('node:http');
    let probing = true;
    const methods = [];
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405);
        res.end();
        return;
      }
      let text = '';
      for await (const chunk of req) text += chunk;
      const { method, id, params } = JSON.parse(text);
      methods.push(method);
      if (!id && id !== 0) {
        res.writeHead(202);
        res.end();
        return;
      }
      const result =
        method === 'initialize'
          ? {
              protocolVersion: params.protocolVersion,
              serverInfo: { name: 'Example', version: '1' },
              capabilities: { tools: {} },
            }
          : method === 'tools/list'
            ? {
                tools: [
                  {
                    name: 'read_example',
                    description: 'Read the fixture',
                    inputSchema: { type: 'object', properties: {} },
                  },
                ],
              }
            : {};
      if (probing) {
        res.writeHead(200, { 'Content-Type': 'Text/Event-Stream; charset=utf-8' });
        res.end('data: ' + JSON.stringify({ jsonrpc: '2.0', id, result }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    t.after(() => {
      server.closeAllConnections();
      server.close();
    });
    const url = 'http://127.0.0.1:' + server.address().port + '/mcp';
    const { directory, status, repos, model } = await fixture(t);
    const call = (op, p) => request(directory, op, p, randomUUID());
    await assert.rejects(call('agent/probe', { url }), /Confirm/);
    assert.equal(methods.length, 0);
    const tools = await call('agent/probe', { url, confirmed: true });
    assert.equal(tools.tools[0].name, 'read_example');
    assert.deepEqual(methods, ['initialize', 'notifications/initialized', 'tools/list']);
    probing = false;
    methods.length = 0;
    const conn = { id: randomUUID(), name: 'Example', url, project: '' };
    const profile = {
      id: randomUUID(),
      name: 'Reviewer',
      permission: ':ask-me',
      project: '',
      instructions: 'Review one example.',
      model: '',
      effort: '',
      skills: [],
      servers: [conn.id],
    };
    await call('agent/library', {
      action: 'save',
      revision: 0,
      confirmed: true,
      value: { profiles: [profile], servers: [conn], skills: [], teams: [] },
    });
    const { sessionId } = await call('start', {
      workspace: repos.app,
      permissionProfile: profile.permission,
      specialist: { id: profile.id, revision: 1, confirmed: true },
    });
    const find = (s) => s.sessions.find((r) => r.id === sessionId);
    const chat = async (n) => {
      await call('turn', { sessionId, text: 'Review ' + n });
      await until(
        status,
        (s) => find(s).state.turns.filter((t) => t.terminal === 'completed').length === n,
      );
    };
    await chat(1);
    assert.equal(methods.length, 0);
    const trust = (trusted) =>
      call('relay/workspaceTrust', {
        sessionId,
        workspace: repos.app,
        trusted,
        ...(trusted ? { agentConnections: [conn.id] } : {}),
      });
    await trust(true);
    await chat(2);
    assert.ok(methods.includes('tools/list'));
    assert.ok(JSON.stringify(model.requests.at(-1)).includes('read_example'));
    const resumeId = randomUUID();
    const resume = () => request(directory, 'resume', { sessionId }, resumeId);
    const receipt = await resume();
    const generation = find(await status()).generation;
    assert.equal((await resume()).commandId, receipt.commandId);
    assert.equal(find(await status()).generation, generation);
    await assert.rejects(
      request(directory, 'resume', { sessionId, computerUse: true }, resumeId),
      /different payload/,
    );
    await chat(3);
    assert.ok(JSON.stringify(model.requests.at(-1)).includes('read_example'));
    await trust(false);
    await chat(4);
    assert.ok(!JSON.stringify(model.requests.at(-1)).includes('read_example'));
    assert.equal(methods.includes('tools/call'), false);
  },
);
test(
  'Review plugin content and lifecycle in an isolated Muse user catalog',
  { timeout: 180000 },
  async (t) => {
    const { directory, repos } = await fixture(t);
    const call = (action, params = {}) =>
      request(directory, 'agent/catalog', { action, ...params }, randomUUID());
    const apply = async (action, params) => {
      const review = await call(action, params);
      assert.ok(review.review);
      assert.equal((await call(action, { ...params, confirm: review.review })).applied, true);
    };
    const path = join(repos.app, 'plug');
    const name = 'example';
    await mkdir(join(path, '.muse-plugin'), { recursive: true });
    await mkdir(join(path, 'skills', 'fixture'), { recursive: true });
    const skill = join(path, 'skills', 'fixture', 'SKILL.md');
    const content = '---\nname: fixture\ndescription: QA fixture\n---\nOnly reply HELLO.\n';
    await writeFile(skill, content);
    await writeFile(
      join(path, '.muse-plugin', 'plugin.json'),
      JSON.stringify({
        schemaVersion: 1,
        id: name,
        name,
        version: '1.0.0',
        description: 'Example',
        compat: { manifestDir: '.muse-plugin' },
        capabilities: { skills: [{ path: './skills/fixture/SKILL.md', id: 'fixture' }] },
      }),
    );
    const review = await call('install', { path, name });
    assert.ok(review.capabilities.includes('skills: fixture'));
    await writeFile(skill, content + 'Changed');
    await assert.rejects(call('install', { path, name, confirm: review.review }), /changed/);
    await writeFile(skill, content);
    assert.ok(!(await call('plugins')).items.some((x) => x.id === name));
    await apply('install', { path, name });
    assert.ok((await call('plugins')).items.find((x) => x.id === name).enabled);
    const installed = (await call('skills')).items.find((x) => x.name === 'plugin:example:fixture');
    assert.equal(installed.scope, 'plugin');
    await apply('skillManual', { name: installed.name, scope: installed.scope });
    await apply('skillOn', { name: installed.name, scope: installed.scope });
    await apply('disable', { name });
    assert.ok(!(await call('plugins')).items.find((x) => x.id === name).enabled);
    await apply('enable', { name });
    await apply('update', { name });
    const { stdout } = await exec(
      process.env.MUSE_BIN || 'muse',
      ['plugins', 'inspect', name, '--json'],
      {
        cwd: repos.app,
        env: {
          ...process.env,
          XDG_DATA_HOME: join(directory, '..', 'data'),
          XDG_CONFIG_HOME: join(directory, '..', 'config'),
        },
      },
    );
    const digest = JSON.parse(stdout).record.package_sha256;
    await apply('remove', { name });
    const market = join(repos.app, 'market.json');
    await writeFile(
      market,
      JSON.stringify({
        schemaVersion: 1,
        name: 'demo',
        source: 'local',
        plugins: [
          {
            name,
            version: '1.0.0',
            description: 'Example',
            availability: { status: 'available' },
            install: { transport: 'local-path', source: './plug' },
            integrity: { digest },
          },
        ],
      }),
    );
    await apply('marketAdd', { name: 'demo', path: market });
    await apply('marketUpdate', { name: 'demo' });
    assert.ok((await call('marketplaces')).items.find((x) => x.name === 'demo'));
    const available = (await call('available')).items.find((x) => x.name === name);
    assert.equal(available.scope, 'demo');
    await apply('installAvailable', { market: 'demo', name });
    await apply('remove', { name });
    await apply('marketRemove', { name: 'demo' });
  },
);

test(
  'Living Delivery binds a review to a task, rejects stale approvals and recovers a conflict',
  { timeout: 180000 },
  async (t) => {
    const { directory, repos, status } = await fixture(t);
    const root = repos.app;
    const g = (...args) => git(root, ...args);
    await g('config', 'user.name', 'QA');
    await g('config', 'user.email', 'qa@example.test');
    const branch = await g('branch', '--show-current');
    await g('checkout', '-qb', 'other');
    const file = join(root, 'shared.ts');
    await writeFile(file, 'export const key=2;\n');
    await writeFile(join(root, 'a-large.txt'), 'x'.repeat(530000));
    await g('add', 'a-large.txt');
    await g('commit', '-qam', 'feat: other');
    await g('checkout', branch);
    await writeFile(file, 'export const key=3;\n');
    await g('commit', '-qam', 'fix: current');
    const { sessionId } = await request(directory, 'start', { workspace: root }, randomUUID());
    await until(status, (s) => s.sessions.some((v) => v.id === sessionId && v.state.current));
    const call = (action, params = {}, id = randomUUID()) =>
      request(directory, 'workspace/ship', { action, sessionId, ...params }, id);
    async function apply(action, p = {}) {
      const { confirm } = await call(action, p);
      assert.ok(confirm);
      const id = randomUUID();
      const receipt = await call(action, { ...p, confirm }, id);
      assert.equal(receipt.status, 'applied', JSON.stringify(receipt));
      assert.deepEqual(await call(action, { ...p, confirm }, id), receipt);
      return receipt.result;
    }
    const map = await call('map');
    assert.equal(map.branch, branch);
    const first = await call('compare', { from: 'HEAD', to: 'other' });
    assert.deepEqual(first.files, ['a-large.txt', 'shared.ts']);
    assert.equal(first.patch, '');
    const diff = await call('compare', { from: 'HEAD', to: 'other', path: 'shared.ts' });
    assert.deepEqual(diff.overlap, ['shared.ts']);
    await apply('comment', {
      from: diff.from,
      to: diff.to,
      path: diff.path,
      line: 5,
      text: 'Two branches edit the same export.',
    });
    assert.equal((await call('map')).notes.length, 1);
    const { confirm } = await call('merge', { target: 'other' });
    await writeFile(file, 'keep me');
    await assert.rejects(call('merge', { target: 'other', confirm }));
    await apply('stash');
    const stash = (await call('map')).stashes[0][1];
    await apply('applyStash', { target: stash });
    assert.equal(await readFile(file, 'utf8'), 'keep me');
    await apply('stash');
    assert.equal((await apply('merge', { target: 'other' })).conflicts, true);
    const info = await call('conflict', { path: 'shared.ts' });
    assert.match(info.ours, /key=3/);
    assert.match(info.theirs, /key=2/);
    await apply('resolve', {
      path: 'shared.ts',
      revision: info.revision,
      text: 'export const key=4;\n',
    });
    await apply('continue');
    assert.equal((await call('map')).dirty, false);
    await apply('restore', { target: map.head, path: 'shared.ts' });
    assert.match(await readFile(file, 'utf8'), /key=3/);
    await apply('stash');
    await apply('create', { name: 'example' });
    await apply('rename', { name: 'example', newName: 'another' });
    await apply('delete', { name: 'another' });
    await assert.rejects(call('create', { name: 'lascoria/other' }));
    await g('checkout', '-qb', 'replay', map.head);
    assert.equal((await apply('rebase', { target: 'other' })).conflicts, true);
    const rebase = await call('conflict', { path: 'shared.ts' });
    await apply('resolve', {
      path: 'shared.ts',
      revision: rebase.revision,
      text: 'export const key=5;\n',
    });
    await apply('continue');
    assert.equal((await call('map')).branch, 'replay');
    const ref = (await call('map')).refs.find(([r]) =>
      r.startsWith('refs/lascoria/checkpoints/'),
    )[0];
    await apply('forget', { reference: ref });
    await assert.rejects(call('forget', { reference: 'refs/heads/other' }));
  },
);

test(
  'Living Delivery reconciles lost dispatch across restart and requires fresh rollback evidence',
  { skip: process.platform === 'win32', timeout: 240000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'ship-test-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const file = join(dir, 'journal.json');
    const { directory, repos, status, restart } = await fixture(t, {
      SCH_GH_BIN: resolve('testing/delivery-github.js'),
      SCH_SHIP_FIXTURE: file,
    });
    const g = (...args) => git(repos.app, ...args);
    await g('remote', 'add', 'origin', 'https://github.com/example/store.git');
    await writeFile(
      file,
      JSON.stringify({ failed: true, sha: await g('rev-parse', 'HEAD'), runs: [], tags: {} }),
    );
    const state = async () => JSON.parse(await readFile(file, 'utf8'));
    const { sessionId } = await request(directory, 'start', { workspace: repos.app }, randomUUID());
    await until(status, (s) => s.sessions.some((v) => v.id === sessionId && v.state.current));
    const call = (action, params = {}, id = randomUUID()) =>
      request(directory, 'workspace/ship', { action, sessionId, ...params }, id);
    async function apply(action, p = {}, expected = 'applied') {
      const { confirm } = await call(action, p);
      assert.ok(confirm);
      const id = randomUUID();
      const receipt = await call(action, { ...p, confirm }, id);
      assert.equal(receipt.status, expected, JSON.stringify(receipt));
      assert.deepEqual(await call(action, { ...p, confirm }, id), receipt);
    }
    assert.equal((await call('checks')).runs[0].conclusion, 'failure');
    assert.equal((await call('jobs', { run: 1 })).jobs[0].failed[0], 'checkout');
    const log = (await call('log', { job: 2 })).text;
    assert.match(log, /checkout.ts:32/);
    assert.doesNotMatch(log, /hidden-value/);
    const first = { mode: 'deploy', environment: 'staging', tag: 'v1.0.0' };
    const release = { tag: first.tag, notes: 'First release' };
    await assert.rejects(call('publish', release));
    await apply('rerun', { run: 1 });
    await apply('publish', release);
    await apply('configure', { environment: 'staging', workflow: 'site.yml' });
    // A session with no completed turn may not be retained by Muse.
    await request(directory, 'turn', { sessionId, text: 'Inspect shared.ts' }, randomUUID());
    await until(
      status,
      (s) =>
        s.sessions.find((v) => v.id === sessionId)?.state.turns?.at(-1)?.terminal === 'completed',
    );
    await apply('dispatch', first, 'outcomeUnknown');
    await restart();
    const history = async () => (await call('history')).history;
    assert.equal((await history())[0].state, 'verified');
    assert.equal((await state()).runs.length, 1);
    await assert.rejects(call('dispatch', first));
    const row = (await status()).sessions.find((v) => v.id === sessionId);
    if (!row.state.current) await request(directory, 'resume', { sessionId }, randomUUID());
    await until(status, (s) => s.sessions.some((v) => v.id === sessionId && v.state.current));
    await g(
      '-c',
      'user.name=QA',
      '-c',
      'user.email=qa@example.test',
      'commit',
      '--allow-empty',
      '-qm',
      'fix: next',
    );
    await apply('publish', { tag: 'v1.0.1', notes: 'Change' });
    await apply('dispatch', { ...first, tag: 'v1.0.1' });
    assert.equal((await history())[0].state, 'verified');
    const [fix, initial] = await history();
    const input = 'measurements.jsonl';
    const times = [-500, -400, -300, -200, 1, 2];
    const values = [100, 105, 101, 600, 112, 110];
    await delay(10);
    await writeFile(
      join(repos.app, input),
      times
        .map((n, i) =>
          JSON.stringify({
            at: fix.verifiedAt + n,
            latency: values[i],
            revision: n < 0 ? initial.sha : fix.sha,
          }),
        )
        .join('\n'),
    );
    const config = {
      name: 'Shop',
      metric: 'latency',
      component: 'app.ts',
      input,
      series: '',
      kind: 'log',
      limit: 500,
      change: 50,
      days: 7,
      port: 9090,
      auto: false,
      notify: false,
      environment: 'staging',
      dependsOn: [],
    };
    const op = (params) =>
      request(directory, 'workspace/operations', { sessionId, ...params }, randomUUID());
    const added = await op({ action: 'add', revision: 0, config });
    const sampled = await op({
      action: 'sample',
      revision: added.revision,
      id: added.services[0].id,
    });
    const { health } = await import('../ui/operationsModel.ts');
    const service = sampled.services[0];
    assert.equal(service.deployments.length, 2);
    assert.equal(health(service, fix.verifiedAt + 1).active.normal, fix.verifiedAt + 1);
    assert.equal(health(service, Date.now()).incidents[0].verified.sha, fix.sha);
    const rollback = { ...first, mode: 'rollback' };
    await assert.rejects(call('dispatch', rollback));
    await apply('dispatch', { ...first, mode: 'rehearse' });
    assert.equal((await history())[0].state, 'rehearsed');
    await apply('dispatch', rollback);
    await writeFile(file, JSON.stringify({ ...(await state()), hideLast: true }));
    assert.equal((await history())[0].state, 'unverified');
    await writeFile(file, JSON.stringify({ ...(await state()), hideLast: false }));
    assert.equal((await history())[0].state, 'verified');
    assert.equal((await state()).runs.length, 4);
  },
);
test(
  'Living Delivery binds one trusted commit to a staged tree and the exact hook',
  { timeout: 120000, skip: process.platform === 'win32' },
  async (t) => {
    const { directory, repos, status } = await fixture(t);
    const { sessionId } = await request(
      directory,
      'start',
      { workspace: repos.app, isolated: true },
      randomUUID(),
    );
    const s = await until(status, (s) =>
      s.sessions.some((v) => v.id === sessionId && v.state.current),
    );
    const work = s.sessions.find((v) => v.id === sessionId).managedWorkspace.path;
    const g = (...args) => git(work, ...args);
    await g('config', 'user.name', 'QA');
    await g('config', 'user.email', 'qa@example.test');
    const hooks = join(repos.app, '.git', 'qa-hooks');
    await mkdir(hooks);
    await g('config', 'core.hooksPath', hooks);
    // Installed filter drivers on unrelated paths must not veto an ordinary commit.
    await g('config', 'filter.unused.clean', 'false');
    const hook = join(hooks, 'pre-commit');
    await writeFile(hook, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeFile(join(work, 'shared.ts'), 'export const price=1;\n');
    await g('add', 'shared.ts');
    const call = (extra = {}) =>
      request(
        directory,
        'workspace/ship',
        { action: 'commit', sessionId, message: 'fix: price', trust: true, ...extra },
        randomUUID(),
      );
    await assert.rejects(call({ trust: false }));
    await g('config', 'gpg.ssh.defaultKeyCommand', 'ignored');
    await assert.rejects(call());
    await g('config', '--unset', 'gpg.ssh.defaultKeyCommand');
    const before = await call();
    await writeFile(hook, '#!/bin/sh\necho changed > shared.ts\ngit add shared.ts\n');
    await assert.rejects(call({ confirm: before.confirm }));
    const result = await call({ confirm: (await call()).confirm });
    assert.equal(result.status, 'applied', JSON.stringify(result));
    assert.equal(result.result.changed, true);
  },
);

test(
  'Operations bounds, redacts and retains measurements without sending a turn',
  { timeout: 90000 },
  async (t) => {
    const { directory, repos, status, restart } = await fixture(t);
    const root = repos.app,
      sha = await git(root, 'rev-parse', 'HEAD');
    const { sessionId } = await request(directory, 'start', { workspace: root }, randomUUID());
    await until(status, (s) => s.sessions.some((v) => v.id === sessionId && v.state.current));
    let revision = 0;
    const call = (action, p = {}) =>
      request(
        directory,
        'workspace/operations',
        { sessionId, revision, action, ...p },
        randomUUID(),
      );
    const config = {
      name: 'Checkout',
      component: 'shared.ts',
      metric: 'latency',
      input: 'metrics/traffic.jsonl',
      series: '',
      kind: 'log',
      limit: 500,
      change: 40,
      days: 7,
      port: 9090,
      auto: false,
      notify: false,
      environment: '',
      dependsOn: [],
    };
    for (const patch of [
      { input: '../traffic.jsonl' },
      { kind: 'prometheus', input: 'foo&url=abc' },
      { kind: 'sentry', input: 'a/b', port: 80 },
      { days: 0 },
      { dependsOn: ['other'] },
    ]) {
      await assert.rejects(call('add', { config: { ...config, ...patch } }));
    }
    const at = Date.now() - 10000;
    const rows = Array.from({ length: 300 }, (_, i) =>
      JSON.stringify({
        service: 'Checkout',
        at: at + i,
        latency: i,
        path: 'shared.ts',
        line: 1,
        revision: sha,
        detail: 'private-content',
      }),
    );
    await mkdir(join(root, 'metrics'));
    await writeFile(join(root, config.input), [...rows, rows.at(-1), '{bad'].join('\n'));
    const created = await call('add', { config });
    const { id } = created.services[0];
    await assert.rejects(call('remove', { id }), /changed/i);
    revision = created.revision;
    const sampled = await call('sample', { id });
    const s = sampled.services[0];
    assert.equal(s.points.length, 240);
    assert.equal(s.points[0].value, 60);
    assert.ok(!JSON.stringify(sampled).includes('private-content'));
    revision = sampled.revision;
    const trace = await call('evidence', { id, at: at + 299 });
    assert.equal(trace.frame.text, 'export const key=1;');
    assert.equal(trace.frame.sha, sha);
    const saved = await call('report', { id, at: at + 299, text: 'Verify checkout' });
    await restart();
    assert.deepEqual(await call('read'), saved);
    revision = saved.revision;
    assert.deepEqual((await call('remove', { id })).services, []);
  },
);
