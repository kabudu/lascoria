import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspaceActivity, nearbyChanges } from '../ui/architectureActivity.ts';
test('map refresh follows status, not log writes or checks in another folder', () => {
  const run = {
    sessionId: 'a',
    id: 'cmd',
    operation: 'workspace/run',
    params: { folderId: 'f' },
    status: 'running',
    result: { stdout: 'text' },
  };
  const key = (c) => workspaceActivity([c], 'a', 'f');
  assert.deepEqual(key({ ...run, params: { folderId: 'g' } }), []);
  assert.deepEqual(key({ ...run, result: { stdout: 'different' } }), key(run));
  assert.notDeepEqual(key({ ...run, status: 'applied' }), key(run));
});
test('clean peers see other work before editing and archived sessions never appear', () => {
  const sessions = ['a', 'b', 'c'].map((id) => ({
    id,
    projectContext: { folders: [{ id: id === 'a' ? 'f' : 'g' }] },
    lifecycle: id === 'c' ? 'archived' : 'connected',
  }));
  const peer = { sessionId: 'b', folderId: 'g' };
  const scan = {
    peers: [
      {
        path: 'file.ts',
        owners: [peer, { sessionId: 'c' }],
        readers: [{ sessionId: 'a', folderId: 'f' }],
      },
    ],
  };
  const read = (id, folder) => nearbyChanges(scan, sessions, id, folder, new Set(['file.ts']));
  assert.deepEqual(read('a', 'f'), { shared: [], nearby: [{ path: 'file.ts', owners: [peer] }] });
  assert.deepEqual(read('a', 'g').nearby, []);
  assert.deepEqual(read('b', 'g').nearby, []);
  sessions[1].projectContext.folders = [];
  assert.deepEqual(read('a', 'f').nearby, []);
  scan.matches = [{ path: 'file.ts', owners: [...scan.peers[0].readers, peer] }];
  assert.deepEqual(read('a', 'f').shared, []);
});
