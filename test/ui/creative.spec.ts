import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
for (const width of [1440, 900, 640, 480, 360]) {
  test('Creative review, draft and permissions ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width < 600 ? 720 : 920 });
    await page.addInitScript(() => {
      const status = {
        pid: 1,
        version: 'e1:1',
        features: ['creativeWorkspace', 'accounts', 'taskWorkspaces'],
        commands: [],
        sessions: [
          {
            id: 's',
            workspace: '/demo',
            projectContext:
              innerWidth === 480
                ? {
                    revision: 1,
                    folders: [
                      { id: 'app', name: 'App', path: '/demo' },
                      { id: 'site', name: 'Site', path: '/site' },
                    ],
                  }
                : undefined,
            displayName: 'Paper harbour',
            generation: 1,
            lifecycle: 'connected',
            interruptions: [],
            state: {
              current: true,
              modelRoute: { modelId: 'muse-wonder-1.0' },
              permissions: { current: true, permissionState: { profileId: ':ask-me' } },
              approvals: [],
              userInputs: [],
              items: [],
              turns: innerWidth === 640 ? [{ turnId: 't', terminal: 'completed' }] : [],
            },
          },
        ],
      };
      const paths = ['generated_images/harbour.png', 'generated_images/boat.png'];
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d')!;
      let book: any = { history: [], revision: 0 };
      (window as any).__TAURI_INTERNALS__ = {
        invoke: async (c: string, a: any) => {
          if (c === 'connect_supervisor' || a?.operation === 'status') return status;
          if (a?.operation === 'account/status')
            return { managed: true, mode: 'subscription', authenticated: true };
          if (a?.operation === 'presentation/get')
            return {
              revision: 0,
              value: {
                sessionId: 's',
                selection: innerWidth === 640 ? 's:t' : undefined,
                theme: [900, 480].includes(innerWidth) ? 'dark' : 'light',
              },
            };
          if (a?.operation === 'review/list') return { artifacts: [], evidence: [] };
          if (a?.operation === 'workspace/files') return { paths: [] };
          if (a?.operation === 'creative/job') {
            if (a.params.action === 'generate') {
              (window as any).sent = a.params;
              if (a.params.path) return { id: 'variation', state: 'running', kind: 'image' };
              throw Error('Subscription unavailable');
            }
            if ((window as any).sent?.path && innerWidth === 640 && !(window as any).finish)
              return { id: 'variation', state: 'running', kind: 'image' };
            if ((window as any).sent?.path)
              return {
                id: 'variation',
                state: 'complete',
                reference: (window as any).sent.path,
                path: 'generated_images/variation.png',
              };
            return {};
          }
          if (a?.operation === 'creative/assets') {
            const { path, action, note } = a.params;
            const gradient = ctx.createLinearGradient(0, 0, 640, 360);
            gradient.addColorStop(0, path === paths[0] ? '#38366e' : '#005d66');
            gradient.addColorStop(1, '#fcb9a2');
            ctx.fillStyle = gradient;
            ctx.fillRect(0, 0, 640, 360);
            ctx.fillStyle = '#fff';
            ctx.beginPath();
            ctx.moveTo(254, 149);
            ctx.lineTo(421, 99);
            ctx.lineTo(306, 213);
            ctx.closePath();
            ctx.fill();
            const asset = {
              path,
              width: 640,
              height: 360,
              bytes: 20480,
              mime: 'image/png',
              digest: path === paths[0] ? 'first123' : 'second456',
            };
            if (action === 'approve')
              book = { revision: 1, history: [{ action, asset, note, at: Date.now() }] };
            return { ...book, ...asset, paths, data: canvas.toDataURL().split(',')[1] };
          }
          return {};
        },
      };
    });
    await page.goto('/');
    await page.locator('#message').fill('Existing draft');
    await page.keyboard.press('Control+k');
    await page.getByRole('dialog').getByRole('button', { name: 'Creative Workspace' }).click();
    const view = page.locator('.creative-dialog');
    if (width === 480) await view.getByLabel('Project folder').selectOption('site');
    await view.getByPlaceholder(/paper boat/).fill('At sunset');
    await view.getByText('Generate image…', { exact: true }).click();
    await expect(view.getByText('Confirm generation')).toBeVisible();
    await expect(view.getByRole('status').filter({ hasText: 'auto-review' })).toContainText(
      'session permissions stay the same',
    );
    expect(await page.evaluate(() => (window as any).sent)).toBeUndefined();
    await view.getByText('Confirm generation').click();
    await expect(view.getByRole('alert')).toContainText('Subscription unavailable');
    await view.getByText('Compare', { exact: true }).click();
    await view.getByLabel('Option A').selectOption({ index: 1 });
    await view.getByLabel('Option B').selectOption({ index: 2 });
    await view.getByLabel('Review note').fill('Warmer lighting');
    await view.getByRole('button', { name: 'Approve this revision' }).click();
    await expect(view.getByText('Approved revision', { exact: true })).toBeVisible();
    await view.evaluate((e) => (e.scrollTop = 0));
    expect(await view.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1);
    await page.screenshot({ path: info.outputPath('review.png') });
    const findings = await new AxeBuilder({ page })
      .include('.creative-dialog')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(findings.violations).toEqual([]);
    if (width === 640) {
      await view.getByText('Create variation…', { exact: true }).click();
      await view.getByText('Confirm generation').click();
      const busy = page.locator('.task-node[aria-busy="true"] .node-activity-label');
      await expect(busy).toHaveAttribute('title', 'Generating image');
      await expect(busy).toContainText('Generating image');
      await page.evaluate(() => {
        (window as any).finish = true;
      });
      await view.getByText('Review result').click();
      await expect(busy).toHaveCount(0);
      await expect(view.getByLabel('Option A')).toHaveValue('generated_images/variation.png');
      await expect(view.getByLabel('Option B')).toHaveValue('generated_images/boat.png');
      await view.getByRole('button', { name: 'Select B', exact: true }).click();
    }
    if (width === 900) {
      await view.getByRole('button', { name: 'Compare' }).click();
      await view.getByText('Create variation…', { exact: true }).click();
      await view.getByText('Confirm generation').click();
      await view.getByText('Review result').click();
      await expect(view.getByLabel('Option A')).toHaveValue('generated_images/boat.png');
      await expect(view.getByLabel('Option B')).toHaveValue('generated_images/variation.png');
      await view.getByRole('button', { name: 'Select A', exact: true }).click();
    }
    if (width === 480) {
      await view.getByText('Review changes').click();
      await expect(page.locator('.developer-workspace .snapshot-folder select')).toHaveValue(
        'site',
      );
      const tab = page.locator('#tab-workspace');
      await expect(tab).toHaveAttribute('aria-selected', 'true');
      expect(
        await tab.evaluate(
          (el) =>
            el.getBoundingClientRect().right <= el.parentElement!.getBoundingClientRect().right,
        ),
      ).toBe(true);
      return;
    }
    await view.getByText('Draft implementation').click();
    await expect(page.locator('#message')).not.toHaveValue(/At sunset/);
    await expect(page.locator('#message')).toHaveValue(/Warmer lighting/);
    await expect(page.locator('#message')).toHaveValue(
      /^Existing draft\s+Use the approved local file generated_images\/boat.png/,
    );
  });
}
