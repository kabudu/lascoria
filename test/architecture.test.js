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
async function until(fn, predicate) {
  let value;
  for (let i = 0; i < 200; i++) {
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

test(
  'Architecture scopes changes, decisions and validation across three isolated Muse sessions',
  { timeout: 120000 },
  async (t) => {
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
    const daemon = spawn(supervisor, [], {
      env: {
        ...process.env,
        ...model.env,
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
