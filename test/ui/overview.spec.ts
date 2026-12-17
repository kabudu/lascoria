import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
for (const width of [1440, 480, 850]) {
  test('Workspace overview and shared outcome ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 850 });
    await page.addInitScript(() => {
      const projects = ['Accounts API', 'Checkout', 'Independent reporting'].map((name, i) => ({
        id: 'p' + i,
        name,
        revision: 1,
        folders: [{ id: 'f' + i, name, path: '/test/' + i }],
      }));
      const status = {
        version: 'e1:1',
        appVersion: '0.13.0',
        features: ['livingWorkspace', 'projectMission'],
        commands: [],
        sessions: projects.map((projectContext, i) => ({
          projectContext,
          id: 's' + i,
          workspace: '/test/' + i,
          displayName: ['Review authentication', 'Update the checkout form', 'Refresh charts'][i],
          generation: 1,
          lifecycle: 'connected',
          interruptions: [],
          state: {
            current: true,
            activeTurnId: i === 1 ? 't' : undefined,
            approvals: [],
            userInputs: [],
            turns: [
              { turnId: 't', terminal: i === 1 ? undefined : i === 2 ? 'failed' : 'completed' },
            ],
            items: [
              {
                itemId: 'u',
                kind: 'userMessage',
                turnId: 't',
                text: 'Task in ' + projectContext.name,
                status: 'completed',
              },
            ],
          },
        })),
      };
      let outcome: any = {
        title: '',
        members: [],
        parallel: 1,
        tokens: 30000,
        launches: 6,
        revision: 0,
      };
      (window as any).__TAURI_INTERNALS__ = {
        invoke: async (c: string, a: any) => {
          if (c === 'connect_supervisor' || a?.operation === 'status') return status;
          if (a?.operation === 'project/list') return { projects };
          if (a?.operation === 'workspace/outcome') {
            if (a.params.action === 'save') {
              if (!a.params.confirm || a.params.revision !== outcome.revision)
                throw Error('Confirm');
              outcome = { ...a.params.outcome, revision: outcome.revision + 1 };
            }
            return { outcome, usage: { active: 0, launches: 0, tokens: 0, unknown: false } };
          }
          if (a?.operation === 'presentation/get')
            return {
              revision: 0,
              value: { sessionId: 's0', theme: innerWidth === 850 ? 'dark' : 'light' },
            };
          if (a?.operation === 'review/list') return { artifacts: [], evidence: [] };
          return {};
        },
      };
    });
    await page.goto('/');
    const open = async () => {
      await page.getByRole('button', { name: 'Open command palette' }).click();
      await page.getByRole('button', { name: 'Workspace overview' }).click();
    };
    await open();
    const view = page.locator('.overview');
    await expect(view.getByText('Working')).toBeVisible();
    await expect(view.getByText('Take me there')).toBeVisible();
    await view.getByText('Link missions…').click();
    await view.getByLabel('Shared outcome').fill('Deliver passwordless checkout');
    await view.getByRole('switch', { name: 'Accounts API' }).click();
    await view.getByRole('switch', { name: 'Checkout' }).click();
    await view
      .getByRole('group', { name: 'Checkout prerequisites' })
      .getByText('Accounts API')
      .click();
    const toggle = view.getByRole('switch', { name: 'Checkout' });
    expect((await toggle.boundingBox())?.height).toBe(24);
    await page.screenshot({ path: info.outputPath('links.png') });
    await view.getByText('Review limits').click();
    await view.getByText('Confirm and save').click();
    await expect(view.getByText('Waits for Accounts API')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Close dialog' })).toBeInViewport({ ratio: 1 });
    await expect(view.locator('.ov-next')).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: info.outputPath('overview.png') });
    expect(
      await page.locator('.overview-dialog').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    const audit = await new AxeBuilder({ page })
      .include('.overview-dialog')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(audit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
    await view.getByText('Later').click();
    await expect(view.getByText('Take me there')).toHaveCount(0);
    await view.getByRole('button', { name: 'Tasks in Update the checkout form' }).click();
    await view.getByText(/Task in Checkout/).click();
    await expect(view).not.toBeVisible();
    await expect(page.locator('.task-node').filter({ hasText: 'Task in Checkout' })).toBeVisible();
    await open();
    await view.getByText('Take me there').click();
    await expect(
      page.locator('.task-node').filter({ hasText: 'Task in Independent reporting' }),
    ).toBeVisible();
  });
}
