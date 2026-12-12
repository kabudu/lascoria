import { test, expect } from '@playwright/test';
for (const width of [1440, 640]) {
  test('Architecture draft ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      const status = {
        pid: 1,
        appVersion: '0.9.1',
        version: 'e1:1',
        features: ['architecture'],
        commands: [],
        sessions: [
          {
            id: 's1',
            workspace: '/repo',
            displayName: 'Authentication',
            generation: 1,
            lifecycle: 'connected',
            interruptions: [],
            state: {
              current: true,
              approvals: [],
              userInputs: [],
              turns: [{ turnId: 't1', terminal: 'completed' }],
              items: [],
            },
          },
        ],
      };
      (window as any).__TAURI_INTERNALS__ = {
        invoke: async (c: string, a: any) => {
          if (c === 'connect_supervisor' || a?.operation === 'status') return status;
          if (a?.operation === 'presentation/get')
            return { revision: 0, value: { sessionId: 's1', canvasControlsCollapsed: false } };
          if (a?.operation === 'review/list') return { artifacts: [], evidence: [] };
          if (a?.operation === 'architecture/read')
            return {
              partial: false,
              nodes: [
                { path: 'auth/login.ts', changed: true, links: [] },
                {
                  path: 'ui/session.tsx',
                  changed: false,
                  links: [{ path: 'auth/login.ts', line: 4 }],
                },
              ],
            };
          return {};
        },
      };
    });
    await page.goto('/');
    const button = page.getByRole('button', { name: 'Architecture', exact: true });
    await expect(button).toBeVisible();
    await page.locator('#message').fill('Original draft');
    await button.click();
    await page.locator('.arch-file').first().click();
    await expect(page.getByText('Possible dependants · 1')).toBeVisible();
    await page.locator('.arch-grid aside summary').first().click();
    await expect(page.getByText('Line 4 → auth/login.ts')).toBeVisible();
    await page.screenshot({ path: info.outputPath('architecture.png') });
    expect(
      await page.locator('.architecture-dialog').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBeTruthy();
    await page.getByRole('button', { name: 'Add to draft', exact: true }).click();
    await expect(page.locator('.architecture-dialog')).not.toBeVisible();
    await expect(page.locator('#message')).toHaveValue(
      /^Original draft\n\nExplain[\s\S]*auth\/login.ts/,
    );
  });
}
