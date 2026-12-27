import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { checkEnd } from './panel-spacing';
for (const width of [1440, 820, 375])
  test('Living Delivery at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 820 ? 600 : 840 });
    const session = {
      id: 'a',
      workspace: '/repo',
      displayName: 'Checkout',
      generation: 1,
      lifecycle: 'connected',
      interruptions: [],
      state: { current: true, items: [], totalItems: 0, turns: [], approvals: [], userInputs: [] },
    };
    const status = {
      pid: 1,
      version: 'v1',
      features: ['livingDelivery'],
      commands: [],
      sessions: [session],
    };
    const head = '09e334714'.repeat(4) + 'bbbb',
      other = 'ac133118'.repeat(5);
    const map = {
      head,
      branch: 'main',
      commits: [
        [head, other, '1781338000', 'feat: keep cart changes across devices'],
        [other, '', '1781335000', 'Improve checkout validation'],
      ],
      refs: [
        ['refs/heads/main', head],
        ['refs/heads/checkout', other],
        ['refs/tags/v1.3.0', other],
      ],
      trees: [
        { name: 'Store', branch: 'main' },
        { name: 'Payments', branch: 'checkout' },
      ],
      stashes: [],
      profiles: { staging: { repository: 'example/shop', workflow: 'deploy.yml' } },
    };
    const writes: string[] = [];
    await page.exposeFunction('bridge21', (cmd: string, args: any) => {
      if (cmd === 'connect_supervisor' || args?.operation === 'status') return status;
      if (args?.operation === 'review/list') return { artifacts: [], evidence: [] };
      if (args?.operation === 'presentation/get')
        return {
          revision: 0,
          value: {
            theme: width === 820 ? 'dark' : 'light',
            sessionId: 'a',
            canvasControlsCollapsed: false,
          },
        };
      if (args?.operation === 'workspace/ship') {
        const p = args.params;
        if (p.confirm) writes.push(p.action);
        switch (p.action) {
          case 'map':
            return map;
          case 'checks':
            return {
              sha: head,
              repository: 'example/shop',
              complete: true,
              runs: [
                { id: 2, name: 'Windows · integration', conclusion: 'failure' },
                { id: 3, name: 'Build', conclusion: 'success' },
              ],
            };
          case 'jobs':
            return {
              jobs: [{ id: 4, name: 'Windows', conclusion: 'failure', failed: ['Test checkout'] }],
            };
          case 'log':
            return { text: 'Checkout failed at src/checkout.ts:32' };
          case 'history':
            return {
              history: [
                {
                  request: other,
                  sha: head,
                  tag: 'v1.4.0',
                  mode: 'deploy',
                  time: 1781338000000,
                  workflow: 'deploy.yml',
                  environment: 'staging',
                  state: 'verified',
                },
              ],
            };
          case 'compare':
            return {
              from: head,
              to: other,
              files: ['src/cart.ts'],
              path: 'src/cart.ts',
              patch:
                '@@ -1,2 +1,2 @@\n-export const retry = 1;\n+export const retry = 3;\n ' +
                'a'.repeat(180),
              overlap: ['src/cart.ts'],
            };
          default:
            return {
              confirm: 'preview',
              head,
              branch: 'main',
              preview: { repository: 'example/shop' },
            };
        }
      }
      return {};
    });
    await page.addInitScript(() => {
      (window as any).__TAURI_INTERNALS__ = {
        invoke: (c: string, a: any) => (window as any).bridge21(c, a),
      };
    });
    await page.goto('/');
    const btn = (name: string) => page.getByRole('button', { name, exact: true });
    await btn('Delivery').first().click();
    const d = page.locator('dialog.ship-dialog');
    await expect(d.getByText('Recent commits')).toBeVisible();
    async function capture(name: string) {
      await d.evaluate((el) => (el.scrollTop = 0));
      await d.screenshot({ path: info.outputPath(name + '.png') });
      await checkEnd(d, name + '-end');
      const violations = (await new AxeBuilder({ page }).include('dialog.ship-dialog').analyze())
        .violations;
      expect(violations.map((v) => [v.id, v.nodes[0]?.target])).toEqual([]);
    }
    await capture('map');
    await btn('Compare').click();
    await btn('Split view').click();
    await capture('review');
    await btn('Checks').click();
    await btn('Check this commit').click();
    await btn('Inspect failure').click();
    await d.getByText(/View logs/).click();
    await expect(btn('Draft investigation')).toBeVisible();
    await capture('checks');
    await btn('Release').click();
    await expect(d.getByLabel('Release tag')).toHaveValue('v1.4.0');
    await capture('release');
    await btn('Review publication…').click();
    await expect(btn('Cancel')).toBeVisible();
    await capture('confirm');
    await btn('Cancel').click();
    await btn('Deploy').click();
    await btn('Refresh history').click();
    await expect(d.getByText('verified')).toBeVisible();
    await capture('deploy');
    expect(writes).toEqual([]);
  });
