import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';

test('manual reconnect cancels the pending outage delay and resumes status reads', async ({
  page,
}) => {
  let reads = 0;
  let offline = false;
  const status = { pid: 1, version: 'a', sessions: [], commands: [], features: [] };
  await page.exposeFunction('recoveryBridge', async (command: string, args: any) => {
    if (command === 'connect_supervisor' || args?.operation === 'status') {
      if (offline) throw Error('Temporary outage');
      if (args?.operation === 'status') reads++;
      return status;
    }
    if (args?.operation === 'presentation/get') return { revision: 0, value: {} };
    return {};
  });
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__ = {
      invoke: (command: string, args: any) => (window as any).recoveryBridge(command, args),
    };
  });
  await page.goto('/');
  await expect.poll(() => reads).toBeGreaterThan(0);
  offline = true;
  const banner = page.getByRole('alert').filter({ hasText: 'restore the workspace' });
  await expect(banner).toBeVisible({ timeout: 9000 });
  offline = false;
  const before = reads;
  await banner.getByRole('button', { name: 'Try again' }).click();
  await expect(banner).toHaveCount(0);
  await expect.poll(() => reads, { timeout: 1800 }).toBeGreaterThan(before);
});

// R7/R13: a failed task says what happened and what to do, with Muse's own wording kept
// under Details rather than as the headline.
test('a task that could not reach the model says to check the connection', async ({ page }) => {
  const status = {
    pid: 1,
    version: 'v1',
    features: [],
    commands: [],
    sessions: [
      {
        id: 'session-a',
        workspace: '/repo',
        generation: 1,
        lifecycle: 'connected',
        interruptions: [],
        state: {
          current: true,
          items: [
            {
              itemId: 'u1',
              kind: 'userMessage',
              status: 'completed',
              revision: 1,
              turnId: 't1',
              text: 'Fix the tests',
            },
          ],
          turns: [
            {
              turnId: 't1',
              commandId: 'c1',
              state: 'settled',
              terminal: 'failed',
              error: {
                kind: 'modelError',
                message:
                  'transport error: error sending request for url (http://127.0.0.1:1/responses) (after 4 provider attempts)',
                retryable: false,
              },
            },
          ],
          approvals: [],
          userInputs: [],
        },
      },
    ],
  };
  await page.exposeFunction('failureBridge', async (command: string, args: any) => {
    if (command === 'connect_supervisor') return status;
    if (args.operation === 'status')
      return args.params?.since === status.version
        ? { unchanged: true, version: status.version, pid: 1 }
        : status;
    if (args.operation === 'presentation/get')
      return { revision: 0, value: { sessionId: 'session-a' } };
    if (args.operation === 'review/list') return { artifacts: [], evidence: [] };
    return {};
  });
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__ = {
      invoke: (command: string, args: any) => (window as any).failureBridge(command, args),
    };
  });
  await page.goto('/');
  const failure = page.getByRole('region', { name: 'Task failure' });
  await expect(failure.getByText('Muse could not reach the model')).toBeVisible();
  await expect(failure).toContainText('Check your internet connection');
  await expect(failure.getByText(/transport error/)).toBeHidden();
  // Both themes and a narrow window keep the notice readable (WCAG 2.1 AA).
  for (const theme of ['light', 'dark']) {
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    for (const width of [1280, 820]) {
      await page.setViewportSize({ width, height: 800 });
      const audit = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze();
      expect(audit.violations.map((v) => `${theme} ${width}: ${v.id}`)).toEqual([]);
    }
  }
  await page.evaluate(() => (document.documentElement.dataset.theme = 'light'));
  await failure.getByText('Details from Muse').click();
  await expect(failure.getByText(/modelError: transport error/)).toBeVisible();
});
