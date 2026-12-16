import { expect, test } from '@playwright/test';

test('mission snapshots survive activity changes while pausing and resuming', async ({
  page,
}, testInfo) => {
  const projectContext = {
    id: 'project',
    name: 'Checkout',
    revision: 1,
    folders: [{ id: 'folder', name: 'Shop', path: '/fixture' }],
  };
  const sessionId = 'design';
  const spec = {
    id: 'task',
    title: 'Review checkout',
    sessionId,
    brief: 'Review checkout',
    criteria: 'Order saved',
    dependsOn: [],
  };
  const run: any = { id: '', holds: [], history: [], attempts: [], memory: [] };
  let stage = 'loading';
  let revision = 0;
  let armed = false;
  let resumedAt;
  let failRead!: () => void;
  const pending = new Promise<void>((resolve) => {
    failRead = resolve;
  });
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.setViewportSize({ width: 820, height: 720 });
  await page.exposeFunction('missionBridge', async (command: string, args: any) => {
    const { operation, params } = args ?? {};
    if (command === 'connect_supervisor' || operation === 'status')
      return {
        pid: 1,
        features: ['projectMission'],
        commands: [],
        sessions: [
          {
            id: sessionId,
            displayName: stage === 'paused' ? 'Updated session' : 'Design',
            projectContext,
            workspace: '/fixture',
            lifecycle: 'connected',
            generation: stage === 'paused' ? 2 : 1,
            interruptions: [],
            state: {
              current: true,
              turns: [],
              items: [],
              approvals: [],
              userInputs: [],
              totalItems: 0,
            },
          },
        ],
      };
    if (operation === 'presentation/get')
      return { revision: 1, value: { sessionId, theme: 'light' } };
    if (operation === 'review/list') return { artifacts: [], evidence: [] };
    if (operation === 'project/list') return { projects: [projectContext] };
    if (operation === 'mission/control') {
      armed = params.action !== 'pause';
      if (params.action === 'resume') resumedAt = params.revision;
      if (params.revision !== revision) throw Error('Stale mission revision');
      revision++;
      stage = armed ? 'running' : 'paused';
      if (armed)
        Object.assign(run, { id: 'run-' + revision, started: Date.now(), limits: params.limits });
      return { runId: run.id, revision };
    }
    if (operation === 'mission/advance') return { revision, stop: false };
    if (operation === 'mission/get') {
      if (stage === 'loading') {
        await pending;
        throw Error('Mission unavailable. Please try again.');
      }
      if (stage === 'paused') await paused;
      const empty = stage === 'empty';
      return {
        projectName: projectContext.name,
        plan: {
          revision,
          goal: empty ? '' : 'Check the order',
          run,
          tasks: empty ? [] : [{ spec }],
        },
        runStatus: { armed, tokens: 0, capacity: 1, reason: stage === 'paused' ? 'Paused' : '' },
        tasks: empty ? [] : [{ state: 'running', waitingFor: [] }],
      };
    }
    return {};
  });
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__ = {
      invoke: (command: string, args: any) => (window as any).missionBridge(command, args),
    };
  });
  await page.goto('/');
  const trigger = page.getByRole('button', { name: 'Project Mission', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Project Mission' });
  const button = (name: string) => dialog.getByRole('button', { name, exact: true });
  const capture = async (name: string) => {
    expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: testInfo.outputPath(name + '.png') });
  };
  await trigger.click();
  await expect(dialog.getByText(/Loading the project mission/)).toBeVisible();
  await capture('loading');
  failRead();
  await expect(dialog.getByRole('alert')).toContainText('Mission unavailable');
  await capture('error');
  stage = 'empty';
  await button('Try again').press('Enter');
  await expect(dialog.getByText('Start with a task')).toBeVisible();
  await capture('empty');
  stage = 'ready';
  await button('Refresh mission').click();
  await button('Run mission').click();
  await button('Enable guided run').click();
  await button('Pause new starts').click();
  // The updated session must render while the post-pause mission read is pending.
  await expect(dialog.getByText('Updated session', { exact: false }).first()).toBeVisible();
  await expect(button('Resume saved limits')).toBeDisabled();
  release();
  await expect(button('Resume saved limits')).toBeEnabled();
  await expect(dialog.getByRole('status')).toContainText('Paused');
  await button('Resume saved limits').click();
  await expect(button('Pause new starts')).toBeVisible();
  expect(resumedAt).toBe(2);
});
