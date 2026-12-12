import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

for (const width of [480, 1440]) {
  test(
    'Workspace insights follow revision evidence without sending or polling ' + width,
    async ({ page }, info) => {
      await page.setViewportSize({ width, height: 820 });
      await page.addInitScript(() => {
        const run = (id: number, passed: boolean) => ({
          operation: 'workspace/run',
          id: 'r' + id,
          sessionId: 's',
          params: { command: 'test --private-argument' },
          status: 'applied',
          result: {
            outcome: passed ? 'passed' : 'failed',
            exitCode: passed ? 0 : 1,
            contentUnchanged: true,
            endFilesFingerprint: 'files' + id,
            startedAtMillis: 10 * id,
            completedAtMillis: 10 * id + 1,
          },
        });
        const state = {
          pid: 5,
          version: '5:1',
          features: ['taskWorkspaces', 'architecture'],
          commands: [run(2, false), run(1, true)],
          sessions: [
            {
              id: 's',
              workspace: '/repo',
              displayName: 'Authentication' + (innerWidth < 500 ? '-long-name'.repeat(10) : ''),
              generation: 1,
              lifecycle: 'connected',
              interruptions: [],
              state: {
                current: true,
                approvals: [],
                userInputs: [],
                turns: [{ turnId: 'one', terminal: 'completed' }],
                items: [],
              },
            },
          ],
        };
        const qa = ((window as any).qa = {
          reads: 0,
          revision: 1,
          sent: 0,
          hidden: true,
          fail: false,
        });
        Object.defineProperty(document, 'hidden', { get: () => qa.hidden });
        (window as any).__TAURI_INTERNALS__ = {
          invoke: async (c: string, a: any) => {
            if (c === 'connect_supervisor' || a?.operation === 'status') return state;
            if (a?.operation === 'presentation/get')
              return {
                revision: 1,
                value: { theme: innerWidth < 500 ? 'dark' : 'light', sessionId: 's' },
              };
            if (a?.operation === 'review/list') return { artifacts: [], evidence: [] };
            if (a?.operation === 'turn') qa.sent++;
            if (a?.operation === 'architecture/read') {
              qa.reads++;
              if (qa.fail) throw Error('unavailable');
              return {
                revisionKey: String(qa.revision),
                observedAtMillis: 10,
                validation: { state: 'stale' },
                partial: false,
                nodes: [
                  { path: 'config.ts', changed: true, links: [] },
                  { path: 'main.ts', links: [{ path: 'config.ts', line: 1 }] },
                ],
              };
            }
            return {};
          },
        };
      });
      await page.goto('/');
      await page.getByRole('button', { name: 'Open command palette' }).click();
      await page.getByRole('button', { name: 'Workspace insights', exact: true }).click();
      const panel = page.locator('.insights');
      await expect(panel.getByText('Possible regression')).toBeVisible();
      await expect(panel).not.toContainText('private-argument');
      await page.waitForTimeout(1200);
      expect(await page.evaluate(() => (window as any).qa.reads)).toBe(0);
      await page.evaluate(() => {
        (window as any).qa.hidden = false;
        document.dispatchEvent(new Event('visibilitychange'));
      });
      const risk = panel.getByText('Files changed after validation');
      await expect(risk).toBeVisible();
      await expect(panel.getByText(/may affect 1 other file/)).toBeVisible();
      expect(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
      await page.screenshot({ path: info.outputPath('insights.png') });
      const checks = await new AxeBuilder({ page }).include('.insights').analyze();
      expect(checks.violations).toEqual([]);
      await panel.getByRole('button', { name: 'Dismiss Files changed after validation' }).click();
      await expect(risk).toHaveCount(0);
      await page.waitForTimeout(1200);
      expect(await page.evaluate(() => (window as any).qa.reads)).toBe(1);
      const refresh = panel.getByRole('button', { name: 'Refresh file impact' });
      await refresh.click();
      await expect(refresh).toBeEnabled();
      await expect(risk).toHaveCount(0);
      await page.evaluate(() => {
        (window as any).qa.revision++;
      });
      await refresh.click();
      await expect(risk).toBeVisible();
      await page.evaluate(() => {
        (window as any).qa.fail = true;
      });
      await refresh.click();
      await expect(panel.getByText('Some files could not be checked.')).toBeVisible();
      await expect(risk).toHaveCount(0);
      await panel.getByRole('button', { name: 'Dismiss Possible regression' }).click();
      await panel.getByRole('button', { name: /Show dismissed/ }).click();
      await panel.getByRole('button', { name: /Compare checks · Authentication/ }).click();
      await expect(page.locator('#tab-workspace')).toHaveAttribute('aria-selected', 'true');
      await expect(
        page.locator('details[open] > summary').filter({ hasText: 'private-argument' }),
      ).toHaveCount(2);
      expect(await page.evaluate(() => (window as any).qa.sent)).toBe(0);
    },
  );
}

test('distinguishes equal session names and opens the exact overlapping worktree and dependent task', async ({
  page,
}, info) => {
  await page.addInitScript(() => {
    const sessions = ['a', 'b', 'c'].map((id, i) => ({
      id: 'local-session-' + id.repeat(8),
      displayName: 'API',
      workspace: '/repo/' + id,
      generation: 1,
      lifecycle: 'connected',
      interruptions: [],
      managedWorkspace: {
        source: '/repo',
        path: '/repo/' + id,
        branch: 'work/' + id,
        base: 'main',
      },
      state: {
        current: true,
        approvals: [],
        userInputs: [],
        items: [],
        turns: [{ turnId: 'task-' + id, terminal: i === 2 ? 'failed' : 'completed' }],
      },
    }));
    const refs = sessions.map((s) => ({ sessionId: s.id, turnId: s.state.turns[0].turnId }));
    const link = { id: 'one', source: refs[0], target: refs[2] };
    const state = {
      pid: 7,
      version: '7:1',
      features: ['architecture', 'taskWorkspaces', 'parallelDelivery'],
      commands: [],
      sessions,
    };
    (window as any).__TAURI_INTERNALS__ = {
      invoke: async (c: string, a: any) => {
        if (c === 'connect_supervisor' || a?.operation === 'status') return state;
        switch (a?.operation) {
          case 'presentation/get':
            return { revision: 0, value: { sessionId: sessions[0].id } };
          case 'handoff/links':
            return { links: [link] };
          case 'handoff/list':
            return { handoffs: [] };
          case 'review/list':
            return { artifacts: [], evidence: [] };
          case 'workspace/overlap':
            return {
              matches: [{ path: 'routing.ts', owners: refs.slice(0, 2) }],
              observedAtMillis: 100,
            };
          case 'architecture/read':
            return { nodes: [], partial: false, revisionKey: 'key', observedAtMillis: 100 };
          default:
            throw Error('Fixture does not implement this operation');
        }
      },
    };
  });
  await page.goto('/');
  await page.locator('.insight-entry').click();
  const panel = page.locator('.insights');
  await expect(panel.getByText('Overlapping changes')).toBeVisible();
  await expect(panel.getByText('Source task finished')).toBeVisible();
  await page.screenshot({ path: info.outputPath('coordination.png') });
  await panel.getByRole('button', { name: /Compare · BBBBBBBB/ }).click();
  await expect(page.locator('.file-overlaps[open]')).toContainText('routing.ts');
  await expect(page.getByRole('heading', { name: 'work/b' })).toBeVisible();
  await page.locator('.insight-entry').click();
  await panel.getByRole('button', { name: /Dependent · CCCCCCCC/ }).click();
  await expect(page.getByRole('heading', { name: 'work/c' })).toBeVisible();
  await expect(
    page.locator('details[open] > summary').filter({ hasText: 'Task handoffs' }),
  ).toBeVisible();
});
