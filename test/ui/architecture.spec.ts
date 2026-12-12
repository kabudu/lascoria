import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
for (const width of [1440, 640, 1024, 480]) {
  test('Architecture draft ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      const dense = innerWidth === 1024 || innerWidth === 480;
      let memory: any = { revision: 0, pins: [], decisions: [] };
      const status = {
        pid: 1,
        appVersion: '0.9.1',
        version: 'e1:1',
        features: ['architecture', 'taskWorkspaces'],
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
              items: [
                {
                  kind: 'agentMessage',
                  status: 'completed',
                  itemId: 'a',
                  revision: 1,
                  turnId: 't1',
                  text: 'See `ui/session.tsx:4`, `ui/session.tsx:999`, `../../escape.ts:2`.',
                },
              ],
            },
          },
        ],
      };
      (window as any).__TAURI_INTERNALS__ = {
        invoke: async (c: string, a: any) => {
          if (c === 'connect_supervisor' || a?.operation === 'status') return status;
          if (a?.operation === 'presentation/get')
            return {
              revision: 0,
              value: {
                theme: dense ? 'dark' : 'light',
                sessionId: 's1',
                canvasControlsCollapsed: false,
              },
            };
          if (a?.operation === 'review/list') return { artifacts: [], evidence: [] };
          if (a?.operation === 'architecture/memory') return memory;
          if (a?.operation === 'architecture/save') {
            if (memory.revision !== a.params.revision) throw Error('Conflict');
            memory = {
              revision: memory.revision + 1,
              pins: a.params.pins,
              decisions: a.params.decisions,
            };
            return memory;
          }
          if (a?.operation === 'architecture/read')
            return {
              partial: false,
              history: [
                { id: 'a'.repeat(40), author: 'Author A', title: 'Refactor login', at: 1700001000 },
                { id: 'b'.repeat(40), author: 'Author B', title: 'Add sessions', at: 1700000000 },
              ],
              commit: a.params.commit,
              validation: { state: a.params.commit ? 'passed' : 'stale' },
              nodes: [
                {
                  path: 'auth/login.ts',
                  changed: true,
                  links: dense ? [{ path: 'core/session.ts', line: 2 }] : [],
                },
                ...(dense
                  ? [
                      { path: 'core/session.ts', changed: false, links: [] },
                      ...Array.from({ length: 7 }, (_, i) => ({
                        path: 'features/accounts/' + i + '-long-name-'.repeat(9) + '.ts',
                        changed: false,
                        links: [{ path: 'auth/login.ts', line: 4 }],
                      })),
                    ]
                  : []),
                {
                  path: 'ui/session.tsx',
                  lines: 9,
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
    await page.getByRole('button', { name: 'Select auth/login.ts' }).click();
    const arch = page.locator('.architecture');
    await expect(arch.getByText('Files changed since check')).toBeVisible();
    await arch.getByRole('button', { name: 'History', exact: true }).click();
    await expect(arch.getByText('Check passed')).toBeVisible();
    await arch.getByLabel('View commit').selectOption('b'.repeat(40));
    await expect(arch.getByText(/Read only · Author B/)).toBeVisible();
    await expect(arch.getByRole('button', { name: 'Add to draft' })).toHaveCount(0);
    await expect(arch.getByRole('button', { name: 'Review workspace changes' })).toHaveCount(0);
    const rows = arch.locator('.arch-history-files button');
    const first = await rows.first().boundingBox();
    const second = await rows.nth(1).boundingBox();
    expect(first!.width).toBeGreaterThan(200);
    expect(first!.height).toBeLessThan(80);
    expect(second!.y).toBeGreaterThanOrEqual(first!.y + first!.height);
    await page.screenshot({ path: info.outputPath('history.png') });
    await arch.getByRole('button', { name: /Working copy/ }).click();
    await expect(arch.getByRole('button', { name: 'Select auth/login.ts' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    if (width === 1024 || width === 480) {
      await page.screenshot({ path: info.outputPath('architecture.png') });
      await expect(page.locator('.arch-side.side-0 .arch-node')).toHaveCount(3);
      await page.locator('.arch-page').getByText('Next').click();
      await expect(page.locator('.arch-side.side-0 .arch-node')).toHaveCount(3);
      expect(
        await page
          .locator('.architecture-dialog')
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      if (width === 1024) {
        const bounds = await page
          .locator('.arch-scroll')
          .evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
        expect(bounds).toEqual([0, 0]);
      }
      expect(
        await page.locator('.arch-grid aside').evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      if (width === 1024)
        await expect(page.locator('.arch-selection .primary')).toBeInViewport({ ratio: 1 });
      const report = await new AxeBuilder({ page })
        .include('.architecture-dialog')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze();
      expect(report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
      return;
    }
    await page.getByText('Muse references · 1').click();
    await page.getByRole('button', { name: 'Trace ui/session.tsx:4' }).click();
    await expect(page.getByRole('button', { name: /Trace .*999|Trace .*escape/ })).toHaveCount(0);
    await page.getByText('Muse references · 1').click();
    await page.getByRole('button', { name: 'Trace auth/login.ts', exact: true }).click();
    await page.getByRole('button', { name: 'Trace ui/session.tsx', exact: true }).click();
    await expect(page.locator('.arch-center')).toContainText('session.tsx');
    if (width > 760) {
      await page.locator('.architecture').getByRole('button', { name: 'Zoom in' }).click();
      await page.locator('.architecture').getByRole('button', { name: 'Reset zoom' }).click();
    }
    await page
      .locator('.architecture')
      .getByRole('button', { name: 'Refresh', exact: true })
      .click();
    await expect(page.getByRole('button', { name: 'Select auth/login.ts' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.locator('.architecture').getByRole('button', { name: 'Files', exact: true }).click();
    await expect(page.locator('.arch-file').first()).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.architecture').getByRole('button', { name: 'Map', exact: true }).click();
    await expect(page.getByText('Possible dependants · 1')).toBeVisible();
    await page.locator('.arch-grid aside summary').filter({ hasText: 'ui/session.tsx' }).click();
    await expect(page.getByText('Line 4 → auth/login.ts')).toBeVisible();
    await page.screenshot({ path: info.outputPath('architecture.png') });
    expect(
      await page.locator('.architecture-dialog').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBeTruthy();
    const memory = page.locator('.arch-memory');
    await memory.locator('summary').click();
    await memory.getByText('Pin selection').click();
    await memory.getByText('Add decision').click();
    await memory.getByLabel('Decision for auth/login.ts').fill('Keep cookies local');
    await memory.getByText('Save decision').click();
    await expect(memory.getByText('Keep cookies local')).toBeVisible();
    await expect(memory.locator('summary')).toHaveText('Saved context · 1 pinned · 1 decision');
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await button.click();
    await page.locator('.arch-memory summary').click();
    await memory.getByText('Use pinned files').click();
    const prompt = page.locator('.arch-grid aside details').filter({ hasText: 'Review prompt' });
    await prompt.locator('summary').click();
    await expect(prompt).not.toContainText('Keep cookies local');
    await memory.getByText('Include in prompt').click();
    await expect(prompt).toContainText('Keep cookies local');
    if (width === 640) {
      await memory.getByText('Included in prompt').click();
      await expect(prompt).not.toContainText('Keep cookies local');
    }
    await page.getByRole('button', { name: 'Add to draft', exact: true }).click();
    await expect(page.locator('.architecture-dialog')).not.toBeVisible();
    await expect(page.locator('#message')).toBeFocused();
    await expect(page.locator('#message')).toBeInViewport({ ratio: 0.99 });
    if (width === 1024) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect
        .poll(async () => (await page.locator('.inspector-window').boundingBox())?.x)
        .toBeGreaterThan(950);
      await page.setViewportSize({ width: 820, height: 740 });
      await expect
        .poll(async () => (await page.locator('.inspector-window').boundingBox())?.height)
        .toBeLessThan(450);
      await expect(page.locator('#message')).toBeFocused();
      await expect(page.locator('#message')).toBeInViewport({ ratio: 0.99 });
    }
    await expect(page.locator('#message')).toHaveValue(
      /^Original draft\n\nExplain[\s\S]*auth\/login.ts/,
    );
    if (width === 1440) {
      await button.click();
      await page.getByRole('button', { name: 'Select auth/login.ts' }).click();
      await page.getByRole('button', { name: 'Prepare isolated session…' }).click();
      await expect(page.getByLabel('Initial task')).toHaveValue(/auth\/login.ts/);
      await expect(page.getByRole('button', { name: 'Start session and send' })).toBeVisible();
      await expect(page.locator('[name=isolated]')).toBeChecked();
      await expect(page.locator('[name=isolated]')).toBeDisabled();
    }
  });
}
