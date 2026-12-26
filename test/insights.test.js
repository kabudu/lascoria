import { test } from 'node:test';
import assert from 'node:assert/strict';
import { insights } from '../ui/deriveInsights.ts';
const run = (id, files, outcome = 'failed', command = 'check') => ({
  id,
  operation: 'workspace/run',
  sessionId: 's',
  params: { command },
  status: 'applied',
  result: {
    outcome,
    exitCode: outcome === 'passed' ? 0 : 1,
    contentUnchanged: true,
    endFilesFingerprint: files,
    startedAtMillis: id * 10,
    completedAtMillis: id * 10 + 2,
  },
});
const sessions = ['s', 'b', 'c'].map((id) => ({
  id,
  state: { turns: [] },
  lifecycle: 'connected',
}));
const observe = (...commands) => insights({ sessions, commands });
test('compares only matching commands and scopes, independent of transcript or logs', () => {
  const pass = run(1, 'a', 'passed'),
    fail = run(2, 'b');
  assert.equal(observe(fail, pass)[0].kind, 'regression');
  assert.equal(observe(run(2, 'a'), pass)[0].kind, 'inconsistent');
  assert.equal(observe(fail, { ...pass, sessionId: 'b' })[0].kind, 'failed');
  assert.equal(observe(fail, run(1, 'a', 'passed', 'other'))[0].kind, 'failed');
  assert.equal(observe({ ...fail, status: 'running' }, pass).length, 0);
  assert.equal(observe(run(3, 'c', 'passed'), fail, pass).length, 0);
  assert.equal(
    observe({ ...fail, result: { ...fail.result, contentUnchanged: false } }, pass)[0].kind,
    'unverified',
  );
  assert.equal(
    observe({ ...fail, result: { ...fail.result, startedAtMillis: 11 } }, pass)[0].kind,
    'failed',
  );
  assert.doesNotMatch(
    JSON.stringify(observe(run(2, 'b', 'failed', 'do not expose'))),
    /do not expose/,
  );
});
test('groups equivalent overlap reports and replaces the key for new evidence', () => {
  const owners = sessions.slice(0, 2).map((s) => ({ sessionId: s.id }));
  const matches = [
    { path: 'a', owners },
    { path: 'b', owners: [...owners].reverse() },
  ];
  const scan = (sessions, matches) =>
    insights({ sessions, commands: [] }, { matches, incomplete: false });
  const first = scan(sessions, matches);
  assert.equal(first.length, 1);
  assert.equal(first[0].key, scan(sessions, [...matches].reverse())[0].key);
  assert.notEqual(first[0].key, scan(sessions, matches.slice(0, 1))[0].key);
  assert.equal(scan([sessions[0], { ...sessions[1], lifecycle: 'archived' }], matches).length, 0);
});
test('a completed dependency only suggests review for a waiting, available target', () => {
  const source = { sessionId: 's', turnId: 'first' },
    target = { sessionId: 'b', turnId: 'second' };
  const link = { source, target, id: 'handoff' };
  const check = (state = {}, lifecycle = 'connected') =>
    insights(
      {
        commands: [],
        sessions: [
          { ...sessions[0], state: { turns: [{ turnId: 'first', terminal: 'completed' }] } },
          {
            ...sessions[1],
            state: { turns: [{ turnId: 'second', terminal: 'failed' }], ...state },
            lifecycle,
          },
        ],
      },
      undefined,
      [link],
    );
  assert.equal(check()[0].kind, 'handoff');
  assert.equal(check({ activeTurnId: 'other' }).length, 0);
  assert.equal(check({ turns: [{ turnId: 'second', terminal: 'completed' }] }).length, 0);
  assert.equal(check({}, 'archived').length, 0);
  assert.equal(check({ turns: [] }).length, 0);
  assert.equal(check({ turns: undefined }).length, 0);
});
import { revisionInsight, dismissInsight } from '../ui/deriveInsights.ts';
test('risk follows changed files through cycles, treats partial results cautiously and never claims coverage', () => {
  const target = { sessionId: 'a' };
  const snapshot = {
    observedAtMillis: 1,
    revisionKey: '1',
    partial: true,
    nodes: [
      { path: 'private', changed: true, links: [{ path: 'b' }] },
      { path: 'b', links: [{ path: 'private' }] },
      { path: 'c', links: [{ path: 'b' }, { path: 'private' }] },
    ],
    validation: { state: 'stale' },
  };
  const first = revisionInsight(snapshot, target);
  assert.match(first.detail, /2 other files/);
  assert.match(first.detail, /part of/);
  assert.doesNotMatch(JSON.stringify(first), /private/);
  assert.equal(first.key, revisionInsight({ ...snapshot, observedAtMillis: 2 }, target).key);
  assert.notEqual(first.key, revisionInsight({ ...snapshot, revisionKey: '2' }, target).key);
  assert.equal(revisionInsight({ ...snapshot, commit: 'historical' }, target), undefined);
  for (const state of ['passed', 'running', 'failed'])
    assert.equal(revisionInsight({ ...snapshot, validation: { state } }, target), undefined);
  assert.equal(revisionInsight({ ...snapshot, nodes: [] }, target), undefined);
});
test('dismissals are bounded and specific to one observation', () => {
  let keys = [];
  for (let i = 0; i < 123; i++) keys = dismissInsight(keys, 'receipt:' + i);
  assert.equal(keys.length, 64);
  assert.equal(keys.includes('receipt:0'), false);
  assert.deepEqual(dismissInsight(keys, 'receipt:122'), keys);
});
test('a passing check cannot hide a failure from a different command in the same folder', () => {
  const results = observe(run(4, 'd', 'passed', 'lint'), run(3, 'c'), run(2, 'b', 'passed'));
  assert.equal(results.length, 1);
  assert.equal(results[0].kind, 'regression');
  assert.deepEqual(results[0].runs, [3, 2]);
});
test('receipts cannot follow a removed folder or compare across project folders', () => {
  const session = { ...sessions[0], projectContext: { folders: [{ id: 'app' }, { id: 'lib' }] } };
  const check = (id, folderId, outcome) => {
    const receipt = run(id, 'files' + id, outcome);
    receipt.params.folderId = folderId;
    return receipt;
  };
  const commands = [
    check(3, 'removed', 'failed'),
    check(2, 'app', 'failed'),
    check(1, 'lib', 'passed'),
  ];
  const items = insights({ sessions: [session], commands });
  assert.deepEqual(
    items.map((i) => [i.kind, i.targets[0].folderId]),
    [['failed', 'app']],
  );
  session.projectContext.folders.shift();
  assert.deepEqual(insights({ sessions: [session], commands }), []);
});

import { relatedChecks } from '../ui/deriveInsights.ts';
import { contextFor, reviewedImports } from '../ui/impactEvidence.ts';
test('Project intelligence connects a recurring check only to a matching verified recovery', () => {
  const paths = ['auth.test.ts'];
  const command = 'node auth.test.ts';
  const history = [
    run(3, 'c', 'failed', command),
    run(2, 'b', 'passed', command),
    run(1, 'a', 'failed', command),
  ];
  const find = (rows) => relatedChecks(rows, sessions[0], undefined, paths);
  assert.deepEqual(find(history)[0].previous.runs, [2, 1]);
  assert.equal(find([history[0], { ...history[1], sessionId: 'b' }, history[2]]).length, 0);
  assert.equal(find([history[0], history[1], run(1, 'b', 'failed', command)]).length, 0);
  assert.equal(
    find([history[0], history[1], { ...history[2], params: { command, folderId: 'other' } }])
      .length,
    0,
  );
  assert.equal(relatedChecks(history, sessions[0], undefined, ['other.test.ts']).length, 0);
});
test('Project intelligence bounds drafts by bytes and never includes other evidence or partial import sets', () => {
  const hit = { id: 'a', kind: 'Source', path: 'a.ts', line: 1, note: 'selected' };
  const draft = (note, prior = '') =>
    contextFor(
      [
        {
          hits: [
            { ...hit, note },
            { ...hit, id: 'b', note: 'excluded' },
          ],
        },
      ],
      [{ name: 'Example' }],
      ['0:a'],
      prior,
      'Try this',
    );
  const first = draft(hit.note);
  assert.match(first.content, /a.ts:1/);
  assert.doesNotMatch(first.content, /excluded/);
  assert.equal(draft(hit.note, first.content).content, '');
  assert.equal(draft('あ'.repeat(1400)).fits, false);
  assert.equal(draft(hit.note, 'x'.repeat(15999)).fits, false);
  assert.equal(
    reviewedImports({ links: Array.from({ length: 17 }, (_, i) => ({ path: String(i) })) }),
    undefined,
  );
  assert.equal(reviewedImports({ links: [{ path: 'あ'.repeat(81) }] }), undefined);
});
