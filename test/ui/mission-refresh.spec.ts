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
  const resumes: number[] = [];
  let pauseReads = 0;
  let resumeReads = 0;
  let readCount = 0;
  let finishClosingRead!: () => void;
  const closing = new Promise<void>((resolve) => {
    finishClosingRead = resolve;
  });
  let staleStarted = false;
  let rejectStale!: () => void;
  const stale = new Promise<void>((resolve) => {
    rejectStale = resolve;
  });
  let finishResume!: () => void;
  const resuming = new Promise<void>((resolve) => {
    finishResume = resolve;
  });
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
      if (params.revision !== revision) throw Error('Stale mission revision');
      if (params.action === 'resume') {
        resumes.push(params.revision);
        if (resumes.length === 1) {
          revision++; // A concurrent edit must be re-read before the next gesture.
          throw Error('Stale mission revision');
        }
      }
      armed = params.action !== 'pause';
      revision++;
      stage = armed ? 'running' : 'paused';
      if (armed)
        Object.assign(run, { id: 'run-' + revision, started: Date.now(), limits: params.limits });
      return { runId: run.id, revision };
    }
    if (operation === 'mission/advance') return { revision, stop: false };
    if (operation === 'mission/get') {
      readCount++;
      if (stage === 'closing') {
        await closing;
        throw Error('Dialog closed');
      }
      if (stage === 'loading') {
        await pending;
        throw Error('Mission unavailable. Please try again.');
      }
      if (stage === 'stale') {
        staleStarted = true;
        await stale;
        throw Error('Superseded request');
      }
      if (stage === 'failed') throw Error('x'.repeat(300));
      if (stage === 'paused') {
        pauseReads++;
        await paused;
      }
      if (stage === 'running' && resumes.length) {
        resumeReads++;
        await resuming;
      }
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
  const progress = () =>
    page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('mission-progress', { detail: 'project' }));
    });
  await expect(dialog.getByRole('alert')).toHaveText('Mission unavailable. Please try again.');
  await capture('error');
  stage = 'failed';
  await button('Try again').press('Enter');
  await expect(dialog.getByRole('alert')).toHaveText('x'.repeat(300));
  await capture('long-error');
  stage = 'stale';
  await progress();
  await expect.poll(() => staleStarted).toBe(true);
  const beforeBurst = readCount;
  stage = 'empty';
  await progress();
  await progress();
  await progress();
  await capture('pending-refresh');
  expect(readCount).toBe(beforeBurst);
  rejectStale();
  await expect(dialog.getByText('Start with a task')).toBeVisible();
  expect(readCount).toBe(beforeBurst + 1);
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await capture('empty');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  stage = 'ready';
  await button('Refresh mission').click();
  await button('Run mission').click();
  await button('Enable guided run').click();
  await button('Pause new starts').click();
  // The updated session must render while the post-pause mission read is pending.
  await expect(dialog.getByText('Updated session', { exact: false }).first()).toBeVisible();
  await expect(button('Resume saved limits')).toBeDisabled();
  await expect.poll(() => pauseReads).toBe(1);
  await progress();
  await progress();
  release();
  await expect.poll(() => pauseReads).toBe(2);
  await expect(button('Resume saved limits')).toBeEnabled();
  await expect(dialog.getByRole('status')).toContainText('Paused');
  await button('Resume saved limits').click();
  await expect(dialog.getByRole('alert')).toHaveText('Stale mission revision');
  await expect.poll(() => pauseReads).toBe(3);
  await expect(dialog.getByRole('alert')).toBeVisible();
  await button('Resume saved limits').click();
  await expect.poll(() => resumeReads).toBe(1);
  await expect(button('Resume saved limits')).toBeDisabled();
  finishResume();
  await expect(button('Pause new starts')).toBeEnabled();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  expect(resumes).toEqual([2, 3]);

  await button('Pause new starts').click();
  await expect(button('Resume saved limits')).toBeEnabled();
  stage = 'closing';
  const beforeClose = readCount;
  await progress();
  await expect.poll(() => readCount).toBe(beforeClose + 1);
  await progress();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  stage = 'empty';
  finishClosingRead();
  await trigger.click();
  await expect(dialog.getByText('Start with a task')).toBeVisible();
  expect(readCount).toBe(beforeClose + 2);
});
