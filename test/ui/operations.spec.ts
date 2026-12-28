import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { checkEnd } from './panel-spacing';
for (const width of [1440, 820, 375])
  test('Living Operations at ' + width, async ({ page }, info) => {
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
      features: ['livingOperations', 'livingDelivery'],
      commands: [],
      sessions: [session],
    };
    const at = Date.now() - 480000;
    let services: any[] = [];
    let revision = 0;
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
      if (args?.operation === 'workspace/operations') {
        const { action, config } = args.params;
        if (action !== 'read') {
          writes.push(action);
          revision++;
        }
        if (action === 'add')
          services = ['Checkout', 'Storefront', 'Payments'].map((name, k) => ({
            id: name,
            config: { ...config, name, dependsOn: k === 1 ? ['Checkout'] : [] },
            points: [131, 129, 126, 140, 252, 552, 1050, 860].map((value, i) => ({
              at: at + i * 60000,
              value: k ? 125 : value,
            })),
            deployments: [{ at: at + 215000, sha: 'ce3ae905'.repeat(5), mode: 'deploy' }],
            muted: 0,
            checked: at,
            failures: 0,
            maintenance: [],
            reports: [],
          }));
        return { services, revision, seen: 0 };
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
    await btn('Operations').first().click();
    const d = page.locator('dialog.operations-dialog');

    async function capture(name: string) {
      await d.evaluate((el) => (el.scrollTop = 0));
      await d.screenshot({ path: info.outputPath(name + '.png') });
      await checkEnd(d, name + '-end');
      const violations = (
        await new AxeBuilder({ page }).include('dialog.operations-dialog').analyze()
      ).violations;
      expect(violations.map((v) => [v.id, v.nodes[0]?.target])).toEqual([]);
    }

    await capture('empty');
    await btn('Connect a source').click();
    await d.getByLabel('Service', { exact: true }).fill('Checkout');
    await d.getByLabel('File in project').fill('app.jsonl');
    await capture('form');
    await btn('Save source').click();
    await d.getByRole('button', { name: /Checkout Latency/ }).click();
    await expect(d.getByText(/Critical · Above/)).toBeVisible();
    await capture('incident');
    await btn('Replay').click();
    await expect(d.getByText(/Above budget/)).toHaveCount(0);
    await expect(btn('Check now')).toHaveCount(0);
    await d.getByRole('slider').press('End');
    await expect(d.getByText(/Critical · Above/)).toBeVisible();
    await capture('replay');
    await btn('Return to live').click();
    expect(writes).toEqual(['add']);
    await d.getByText('Investigate & reproduce').click();
    await d.getByRole('switch', { name: 'Include failing test fixture' }).click();
    await expect(d.locator('pre')).toContainText('1050');
    await d.getByText('Compare fixes & rehearse').click();
    await d.getByText('Report & lessons').click();
    await d.getByText('Source & alerts').click();
    await capture('expanded');
    await btn('Add to draft').click();
    await expect(page.locator('#message')).toHaveValue(/1050/);
  });
