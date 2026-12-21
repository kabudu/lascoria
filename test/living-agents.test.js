import test from 'node:test';
import assert from 'node:assert/strict';
import { livingAgents, AgentError } from '../src/living-agents.js';

function fixture() {
  const events = [];
  const controls = livingAgents(() => {});
  const workflow = {
    kind: 'workflow',
    revision: 4,
    workflowRunId: 'run',
    children: [{ childId: 'a', attempt: 2 }],
  };
  const runtime = {
    profile: { kind: 'durable' },
    session: {
      fold: {
        current: true,
        activeTurnId: 'active',
        turns: () => [],
        items: new Map([['w', workflow]]),
      },
    },
    request: async (method) => {
      if (method === 'task/list')
        return {
          tasks: [
            { taskId: 'tool', tool: 'shell', command: 'secret', executionMode: 'foreground' },
          ],
        };
      if (method === 'subagent/list')
        return {
          subagents: [
            {
              subagentId: 'helper',
              controlStatus: 'running',
              name: 'Reviewer',
              objective: 'private',
            },
          ],
        };
      throw Error('Unexpected request');
    },
    command: async (method, wire, id) => {
      events.push({ method, wire, id });
      return { status: 'accepted' };
    },
  };
  return {
    runtime,
    events,
    controls,
    run: (action, params = {}) => controls.run(runtime, 's', { action, ...params }, 'command'),
  };
}
test('only use identifiers confirmed by current inventories and omit tool arguments', async () => {
  const { runtime, events, controls, run } = fixture();
  const visible = await controls.inventory(runtime, 's');
  assert.doesNotMatch(JSON.stringify(visible), /secret|private/);
  await assert.rejects(
    run('subagent/stop', { target: 'elsewhere', expected: 'running' }),
    AgentError,
  );
  await assert.rejects(run('task/stop', { target: 'tool', expected: 'background' }), AgentError);
  await assert.rejects(run('session/leave'), AgentError);
  await run('subagent/sendMessage', {
    target: 'helper',
    expected: 'running',
    text: ' Review ',
    sessionId: 'wrong',
    stop: true,
  });
  await run('task/background', { target: 'tool', expected: 'foreground' });
  assert.deepEqual(
    events.map((e) => e.wire),
    [
      { sessionId: 's', subagentId: 'helper', body: 'Review' },
      { sessionId: 's', taskId: 'tool' },
    ],
  );
});
test('bind workflow controls to the reviewed revision and latest child attempt', async () => {
  const { events, run, runtime } = fixture();
  const p = { target: 'w', childId: 'a', expected: 4, attempt: 2, choice: 'retry' };
  for (const change of [
    { expected: 1 },
    { attempt: 1 },
    { choice: 'other' },
    { childId: 'unknown' },
  ])
    await assert.rejects(run('workflow/childControl', { ...p, ...change }), AgentError);
  await run('workflow/childControl', p);
  assert.deepEqual(events[0].wire, {
    sessionId: 's',
    workflowRunId: 'run',
    childId: 'a',
    attempt: 2,
    action: 'retry',
  });
  runtime.session.fold.items.get('w').children.push({ childId: 'a', attempt: 3 });
  await assert.rejects(run('workflow/childControl', p), AgentError);
  runtime.session.fold.current = false;
  await assert.rejects(run('workflow/cancel', p), AgentError);
  assert.equal(events.length, 1);
});
test('never release a parent, active or unverified side conversation', async () => {
  for (const override of [
    { sessionId: 's' },
    { activeTurnId: 'busy' },
    { sideFrom: { sessionId: 's', commandId: 'different' } },
    { sideFrom: { sessionId: 'elsewhere', commandId: 'command' } },
  ]) {
    const { run, runtime } = fixture();
    const calls = [];
    runtime.command = async (method) => {
      calls.push(method);
      return {
        session: {
          sessionId: 'child',
          sideFrom: { sessionId: 's', commandId: 'command' },
          ...override,
        },
      };
    };
    await assert.rejects(run('session/sideChat'), /idle conversation/);
    assert.deepEqual(calls, ['session/sideChat']);
  }
});
test('recap attribution, cancellation and queue receipts stay scoped', async () => {
  const { run, controls, runtime } = fixture();
  await run('recap/request');
  await assert.rejects(run('recap/request'), AgentError);
  await assert.rejects(run('recap/cancel', { target: 'wrong' }), AgentError);
  await run('recap/cancel', { target: 'command' });
  const complete = (commandId) =>
    controls.observe({ method: 'recap/completed', params: { commandId, outcome: 'cancelled' } });
  complete('other');
  assert.equal(controls.state().recap.status, 'pending');
  complete('command');
  assert.equal(controls.state().recap.status, 'cancelled');
  runtime.command = async () => ({ turnId: 'next', disposition: 'started' });
  await run('turn/start', { target: 'active', text: 'Review' });
  assert.deepEqual(controls.state().queue, []);
});

test('background a registered foreground target omitted from task/list and stop it only while live', async () => {
  const { runtime, events } = fixture();
  const call = {
    kind: 'toolCall',
    status: 'inProgress',
    itemId: 'call',
    tool: 'bash',
    command: 'private',
    backgroundTarget: { foregroundWaitActive: true, manualReleaseAdmissible: false },
  };
  const controls = livingAgents(
    () => {},
    () => [call],
  );
  runtime.request = async () => ({ tasks: [], subagents: [] });
  const act = (action, expected) =>
    controls.run(runtime, 's', { action, target: 'call', expected }, 'command');
  assert.deepEqual((await controls.inventory(runtime, 's')).tasks, []);
  call.backgroundTarget.manualReleaseAdmissible = true;
  assert.deepEqual(
    (await controls.inventory(runtime, 's')).tasks.map((t) => t.mode),
    ['foreground'],
  );
  await assert.rejects(act('task/stop', 'foreground'), AgentError);
  await act('task/background', 'foreground');
  call.background = true;
  await assert.rejects(act('task/background', 'foreground'), AgentError);
  await act('task/stop', 'background');
  call.status = 'cancelled';
  await assert.rejects(act('task/stop', 'background'), AgentError);
  assert.equal(events.length, 2);
  assert.deepEqual(events[1].wire, { sessionId: 's', taskId: 'call' });
});
