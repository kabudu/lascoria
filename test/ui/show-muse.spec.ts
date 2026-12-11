import { expect, test } from '@playwright/test';

test('Show Muse carries only the reviewed steps into a new isolated session', async ({
  page,
}, testInfo) => {
  const task = 'checkout';
  const source = {
    id: 'source',
    workspace: '/fixture',
    displayName: 'Checkout fixture',
    lifecycle: 'connected',
    generation: 1,
    interruptions: [],
    state: {
      current: true,
      turns: [{ turnId: task, terminal: 'completed' }],
      items: [],
      approvals: [],
      userInputs: [],
      totalItems: 0,
    },
  };
  const check = {
    id: 'reproduction',
    url: 'http://localhost:3000/',
    recipe: { steps: ['Open order', 'Save order'], expected: 'Saved' },
    problem: 'Save leaves the order unfinished',
  };
  let phase: 'recording' | 'finished' | undefined;
  let prefs = {
    sessionId: source.id,
    selection: `${source.id}:${task}`,
    panels: { inspector: { x: 880, y: 128, collapsed: false } },
  };
  let revision = 0;
  let started = false;
  let inspectSavedReplay = false;
  await page.exposeFunction('showMuseBridge', async (command: string, args: any) => {
    const { operation, params } = args ?? {};
    if (command === 'browser_preview_enabled') return !inspectSavedReplay;
    if (command === 'browser_tab_begin') return { id: 'fixture-tab' };
    if (command === 'browser_tab_observe') {
      return {
        paired: true,
        frame: null,
        recording: phase ? { phase, steps: ['Open order', 'Only for setup', 'Save order'] } : null,
      };
    }
    if (command === 'browser_tab_record') {
      phase = args.control === 'start' ? 'recording' : 'finished';
      return {};
    }
    if (command === 'browser_tab_replay') {
      expect(args).toEqual({ id: 'fixture-tab', selected: [0, 2], expected: 'Saved' });
      return { outcome: 'failed', completed: 2 };
    }
    if (command === 'browser_reproduction_save') {
      expect(args).toEqual({
        id: 'fixture-tab',
        sessionId: source.id,
        sourceTurnId: task,
        problem: check.problem,
      });
      return check;
    }
    if (command === 'connect_supervisor' || operation === 'status')
      return {
        pid: 1,
        features: ['browserReproduction', 'linkedBrowserVerification', 'taskWorkspaces'],
        sessions: [inspectSavedReplay ? { ...source, browserReproductionId: check.id } : source],
        commands: [],
      };
    if (operation === 'presentation/get') return { revision, value: prefs };
    if (operation === 'presentation/save') {
      prefs = params.value;
      return { revision: ++revision, value: prefs };
    }
    if (operation === 'browser/reproductionList') return { checks: [] };
    if (operation === 'browser/reproductionCompare')
      return { check, after: { url: check.url, result: { outcome: 'passed', completed: 2 } } };
    if (operation === 'review/list') return { artifacts: [], evidence: [] };
    if (operation === 'start') {
      expect(params).toMatchObject({
        workspace: source.workspace,
        isolated: true,
        browserReproductionId: check.id,
      });
      started = true;
      return { status: 'applied', sessionId: 'fix' };
    }
    if (operation === 'turn') {
      expect(params.text).toContain(check.problem);
      expect(params.text).not.toContain('Only for setup');
      return { status: 'accepted', result: { turnId: 'fix-turn' } };
    }
    return {};
  });
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__ = {
      invoke: (command: string, args: any) => (window as any).showMuseBridge(command, args),
    };
  });
  await page.goto('/');
  const preview = page.locator('.linked-preview');
  await preview.getByText('Check a shared preview', { exact: true }).click();
  await preview.getByLabel('Local preview address').fill(check.url);
  await preview.getByRole('button', { name: 'Open preview', exact: true }).click();
  await preview.getByRole('button', { name: 'Start recording' }).click();
  await preview.getByRole('button', { name: 'Finish recording' }).click();
  const remove = preview.getByRole('button', { name: 'Remove press 2: Only for setup' });
  await remove.focus();
  await remove.press('Enter');
  await expect(preview.getByRole('button', { name: 'Remove press 2: Save order' })).toBeFocused();
  await preview.getByLabel('Expected visible text').fill(check.recipe.expected);
  await preview.getByRole('button', { name: 'Replay check' }).click();
  await expect(preview.getByText(/expected text did not appear/)).toBeVisible();
  await page.setViewportSize({ width: 800, height: 620 });
  await preview.getByLabel('What went wrong?').fill(check.problem);
  const prepare = preview.getByRole('button', { name: 'Prepare Muse session' });
  await prepare.scrollIntoViewIfNeeded();
  await expect(prepare).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('show-muse-review-narrow.png') });
  await prepare.click();
  const prompt = page.getByLabel('Initial task');
  await expect(prompt).toHaveValue(/Save leaves the order unfinished/);
  await expect(prompt).not.toHaveValue(/Only for setup/);
  await expect(page.getByRole('checkbox', { name: /isolated task worktree/ })).toBeChecked();
  expect(started).toBe(false);
  await page.getByRole('button', { name: 'Start session', exact: true }).click();
  await expect.poll(() => started).toBe(true);

  inspectSavedReplay = true;
  prefs = { ...prefs, sessionId: source.id, selection: `${source.id}:${task}` };
  await page.reload();
  await page.getByText('Replay the browser issue', { exact: true }).click();
  await page.getByText('Replay on a local server', { exact: true }).click();
  const after = page.getByRole('region', { name: 'After the fix' });
  await expect(after.getByText('Passed', { exact: true })).toBeVisible();
  await expect(page.getByText(/Git revision is unverified/)).toBeVisible();
  await expect(page.getByLabel('Fix worktree preview address')).toHaveCount(0);
});
