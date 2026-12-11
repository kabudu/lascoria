import { expect, test } from '@playwright/test';

test('project checks replay current worktree previews and keep stale evidence readable', async ({
  page,
}, testInfo) => {
  const projectId = 'checkout-project';
  const sessionId = 'isolated-checkout';
  const owner = { id: 'checkout-owner', turnId: 'checkout-owner-turn' };
  const bystander = { id: 'checkout-bystander', turnId: 'checkout-bystander-turn' };
  const check = {
    id: 'saved-check',
    projectId,
    folderId: 'folder',
    name: 'Save order',
    path: '/checkout',
    directory: 'public',
    recipe: { steps: ['Open order', 'Save'], expected: 'Order saved' },
    version: 2,
  };
  const folder = { id: 'folder', name: 'Shop', path: '/fixture' };
  const projectContext = {
    id: projectId,
    name: 'Checkout project',
    revision: 1,
    folders: [folder],
  };
  const session = {
    id: sessionId,
    displayName: 'Checkout fix',
    projectContext,
    workspace: '/fixture/worktree',
    managedWorkspaces: [{ folderId: folder.id, source: folder.path, path: '/fixture/worktree' }],
    lifecycle: 'connected',
    generation: 1,
    interruptions: [],
    state: { current: true, turns: [], items: [], approvals: [], userInputs: [], totalItems: 0 },
  };
  const prior = {
    checkVersion: 1,
    commit: 'a'.repeat(40),
    result: { outcome: 'failed', completed: 2 },
  };
  const next = {
    checkVersion: 2,
    commit: 'b'.repeat(40),
    result: { outcome: 'passed', completed: 2 },
  };
  const linkedSessions = [owner, bystander].map(({ id, turnId }) => ({
    ...session,
    id,
    displayName: id,
    state: { ...session.state, turns: [{ turnId, terminal: 'completed' }] },
  }));
  const task = (id: string, title: string, assigned: string) => ({
    spec: {
      id,
      title,
      brief: 'Checkout changes',
      criteria: '',
      dependsOn: [],
      sessionId: assigned,
    },
  });
  let ran = false;
  let changed = false;
  let rehearsing = false;
  let exported = false;
  let revision = 0;
  let prefs: any = { sessionId, theme: 'light' };
  await page.exposeFunction('projectCheckBridge', async (command: string, args: any) => {
    const { operation, params } = args ?? {};
    if (command === 'connect_supervisor' || operation === 'status')
      return {
        pid: 1,
        features: ['projectMission', 'linkedBrowserVerification', 'projectBrowserChecks'],
        sessions: [session, ...linkedSessions],
        commands: [],
      };
    if (operation === 'presentation/get') return { revision, value: prefs };
    if (operation === 'presentation/save') {
      prefs = params.value;
      return { revision: ++revision, value: prefs };
    }
    if (command === 'browser_preview_enabled') return true;
    if (operation === 'review/list') return { artifacts: [], evidence: [] };
    if (operation === 'project/list') return { projects: [projectContext] };
    if (operation === 'mission/get')
      return {
        projectName: projectContext.name,
        plan: {
          revision: 1,
          goal: 'Ship checkout',
          tasks: [
            task('checkout-task', 'Checkout owner', owner.id),
            task('bystander-task', 'Unrelated task', bystander.id),
          ],
          rehearsal: {
            sessionId,
            head: next.commit,
            next: 1,
            preview: { sources: [{ taskId: 'checkout-task', title: 'Checkout owner' }] },
          },
        },
        tasks: [
          { state: 'accepted', turnId: owner.turnId, waitingFor: [] },
          { state: 'accepted', turnId: bystander.turnId, waitingFor: [] },
        ],
        integration: { status: 'assembled', sourcesCurrent: true },
      };
    if (operation === 'browser/projectCheckList') {
      expect(params).toEqual({ projectId });
      return { checks: [check] };
    }
    if (operation === 'browser/projectCheckStatus') {
      expect(params).toEqual({ projectId, checkId: check.id, sessionId });
      if (rehearsing)
        return {
          commit: next.commit,
          receipt: { ...next, result: { outcome: 'failed', completed: 2 } },
          freshness: 'current',
          history: [],
        };
      return {
        commit: changed ? 'c'.repeat(40) : next.commit,
        receipt: ran ? next : prior,
        freshness: changed ? 'previewChanged' : ran ? 'current' : 'checkChanged',
        history: ran ? [next, prior] : [prior],
      };
    }
    if (command === 'browser_project_check_run') {
      expect(args).toEqual({ projectId, checkId: check.id, sessionId });
      ran = true;
      return next;
    }
    if (operation === 'browser/projectCheckExportPreview') {
      expect(params).toEqual({ projectId, checkId: check.id, version: check.version });
      return { content: "await page.goto('/checkout');" };
    }
    if (command === 'export_project_browser_test') {
      expect(args).toEqual({ projectId, checkId: check.id, version: check.version });
      exported = true;
      return true;
    }
    return {};
  });
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__ = {
      invoke: (command: string, args: any) => (window as any).projectCheckBridge(command, args),
    };
  });
  await page.goto('/');
  const missionTrigger = page.getByRole('button', { name: 'Project Mission', exact: true });
  await missionTrigger.click();
  await page.keyboard.press('Escape');
  await expect(missionTrigger).toBeFocused();
  await missionTrigger.press('Enter');
  await page.getByText('Project browser checks', { exact: true }).click();
  await page.getByLabel('Run on a project worktree').selectOption(sessionId);
  const detail = page.getByText(check.name, { exact: true });
  await detail.click();
  await expect(page.getByText('The check has a newer version', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Run browser check' }).click();
  await expect(
    page.getByText('Matches the current committed preview', { exact: true }),
  ).toBeVisible();
  await page.getByText('Earlier versions', { exact: true }).click();
  await expect(page.getByText(/v1 · Expected text missing/)).toBeVisible();
  changed = true;
  await page.getByRole('button', { name: 'Refresh preview status' }).click();
  await expect(page.getByText('The committed preview changed. Run the check again')).toBeVisible();
  await page.getByText('Steps and portable test', { exact: true }).click();
  await page.getByRole('button', { name: 'Preview Playwright test' }).click();
  await expect(page.getByRole('textbox', { name: 'Playwright test', exact: true })).toHaveValue(
    /\/checkout/,
  );
  expect(exported).toBe(false);
  await page.getByRole('button', { name: 'Save Playwright test…' }).click();
  await expect(
    page.getByRole('status').filter({ hasText: 'Playwright test saved.' }),
  ).toBeVisible();
  await page.setViewportSize({ width: 800, height: 650 });
  await page.getByRole('button', { name: 'Save Playwright test…' }).scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('project-check-export-narrow.png') });
  rehearsing = true;
  await page.getByRole('button', { name: 'Integration & review' }).click();
  const rehearsal = page.getByRole('region', { name: 'Integration rehearsal' });
  const library = page.locator('.mission-integration > .mission-browser-library');
  const review = page.getByRole('region', { name: 'Independent review' });
  for (const width of [1440, 800]) {
    await page.setViewportSize({ width, height: 650 });
    const [assembly, checks, independent] = await Promise.all([
      rehearsal.boundingBox(),
      library.boundingBox(),
      review.boundingBox(),
    ]);
    if (width > 960) {
      expect(checks!.x).toBeGreaterThan(assembly!.x);
      expect(checks!.y).toBe(assembly!.y);
    } else {
      expect(checks!.x).toBe(assembly!.x);
      expect(checks!.y).toBeGreaterThan(assembly!.y);
    }
    expect(independent!.y).toBeGreaterThan(checks!.y);
  }
  await page.getByText('Project browser checks', { exact: true }).click();
  await page.getByText(check.name, { exact: true }).click();
  await page.getByText('Hand off this result', { exact: true }).click();
  const assigned = page.getByLabel('Owning task');
  await expect(assigned.getByRole('option', { name: 'Checkout owner' })).toHaveCount(1);
  await expect(assigned.getByRole('option', { name: 'Unrelated task' })).toHaveCount(0);
  await assigned.selectOption({ label: 'Checkout owner' });
  await page.getByRole('button', { name: 'Prepare handoff' }).click();
  await expect(page.getByRole('dialog', { name: 'Project Mission' })).not.toBeVisible();
  await expect(page.getByRole('textbox', { name: 'New task for this session' })).toHaveValue(
    /Browser check result[\s\S]*Expected text missing/,
  );
});
