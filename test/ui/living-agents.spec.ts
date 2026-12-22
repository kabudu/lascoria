import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
for (const [width, theme, kind] of [
  [1440, 'light', 'turn'],
  [1440, 'dark', 'turn'],
  [390, 'dark', 'workflow'],
  [390, 'light', 'helper'],
  [820, 'light', 'helper'],
  [820, 'dark', 'helper'],
  [390, 'light', 'workflow'],
] as const) {
  test('Living Agents ' + kind + ' controls at ' + width + ' ' + theme, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 960 });
    const calls: any[] = [];
    const handoff = Promise.withResolvers<void>();
    const missing = kind === 'helper' && width === 390;
    let reads = 0;
    const state = {
      current: true,
      activeTurnId: 'work',
      turns: [{ turnId: 't', terminal: 'completed' }, { turnId: 'work' }],
      items: [
        {
          kind: 'userMessage',
          itemId: 'p',
          turnId: 't',
          text: 'Review checkout',
          status: 'completed',
          revision: 1,
        },
        {
          kind: 'subagent',
          itemId: 'h',
          subagentId: 'agent',
          result: {
            summary: 'Reviewed the checkout path.',
            text: theme === 'dark' ? '  ' : 'Check the declined card message.',
            evidenceRefs: ['private-reference'],
          },
          objective: 'Audit payment states',
          turnId: 'work',
          revision: 1,
          status: 'inProgress',
        },
        {
          kind: 'workflow',
          itemId: 'w',
          workflowRunId: 'run',
          turnId: 'work',
          label: 'Check receipt',
          status: 'inProgress',
          revision: 2,
          children: [
            {
              childId: 'invoice',
              label: 'Invoice validation',
              attempt: 2,
              status: 'terminal',
              terminal: 'failed',
              failureKind: 'timeout',
            },
          ],
        },
      ],
      approvals: [],
      userInputs: [],
      totalItems: 3,
      living: { queue: [] },
    };
    const status = {
      pid: 1,
      version: 'v:1',
      features: ['livingAgents'],
      commands: [],
      sessions: [
        {
          id: 's',
          generation: 7,
          displayName: 'Checkout',
          workspace: '/fixture',
          durability: 'durable',
          lifecycle: 'connected',
          interruptions: [],
          state,
        },
      ],
    };
    if (missing) state.items.push({ ...state.items[1], itemId: 'newer', result: undefined });
    let value: any = {
      theme,
      sessionId: 's',
      selection: kind === 'turn' ? 's:t' : kind === 'workflow' ? 's:w:invoice:2' : 's:h',
      panels: { inspector: { collapsed: false, x: Math.max(8, width - 445), y: 104 } },
    };
    const selected = value.selection;
    let revision = 0;
    await page.exposeFunction('agentBridge', async (cmd: string, args: any) => {
      if (cmd === 'connect_supervisor' || args?.operation === 'status') return status;
      if (args?.operation === 'presentation/get') return { value, revision };
      if (args?.operation === 'presentation/save') {
        value = args.params.value;
        return { value, revision: ++revision };
      }
      if (args?.operation === 'review/list') return { artifacts: [], evidence: [] };
      if (args?.operation === 'drafts/get') return { drafts: {} };
      if (args?.operation === 'agentInventory') {
        reads++;
        return {
          agents: [
            {
              id: 'agent',
              name: 'Audit payment states',
              status: calls.length ? (theme === 'dark' ? 'closed' : 'resultReady') : 'running',
              resultReady: calls.length > 0 && theme !== 'dark',
            },
          ],
          tasks: [],
        };
      }
      if (args?.operation === 'agentControl') {
        calls.push(args.params);
        if (kind === 'turn') {
          await handoff.promise;
          return theme === 'dark'
            ? { status: 'outcomeUnknown', error: { message: 'session/fork timed out' } }
            : { status: 'applied', result: { branchId: 'branch' } };
        }
        return { status: 'accepted' };
      }
      return {};
    });
    await page.addInitScript(() => {
      (window as any).__TAURI_INTERNALS__ = {
        invoke: (c: string, a: any) => (window as any).agentBridge(c, a),
      };
    });
    await page.goto('/');
    await page.locator('[id="node-' + selected + '"]').focus();
    await page.keyboard.press('Enter');
    const controls = page.locator('.living-agents');
    await expect(controls).toBeVisible();
    expect(reads).toBe(0);
    await controls.locator('summary').first().click();
    const button = controls.getByRole('button', {
      name: kind === 'turn' ? 'Fork here' : kind === 'helper' ? 'Message' : 'Retry step',
      exact: true,
    });
    await expect(button).toBeVisible();
    await expect.poll(() => reads).toBe(1);
    await button.scrollIntoViewIfNeeded();
    const footer = await page.locator('.surface-foot').boundingBox();
    const navigation = await page.locator('.canvas-discovery').boundingBox();
    expect(footer).toBeTruthy();
    expect(navigation).toBeTruthy();
    expect(footer!.y).toBeGreaterThan(navigation!.y + navigation!.height);
    expect(footer!.x + footer!.width).toBeLessThanOrEqual(width);

    await page.screenshot({ path: info.outputPath('open.png') });
    expect(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    expect((await new AxeBuilder({ page }).include('.living-agents').analyze()).violations).toEqual(
      [],
    );
    await button.focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await expect(controls.locator('.agent-review')).toHaveCount(0);
    const heading = controls.locator('summary').first();
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport({ ratio: 1 });
    await button.click();
    if (kind === 'helper') await controls.getByRole('textbox').fill('Check the declined card path');
    await page.screenshot({ path: info.outputPath('review.png') });
    expect(calls.length).toBe(0);
    if (kind === 'helper') await expect(controls).toContainText('Audit payment states');
    expect((await new AxeBuilder({ page }).include('.living-agents').analyze()).violations).toEqual(
      [],
    );
    await controls
      .getByRole('button', {
        name: kind === 'helper' ? 'Send message' : kind === 'turn' ? 'Create fork' : 'Retry step',
      })
      .click();
    await expect.poll(() => calls.length).toBe(1);
    if (missing) {
      await controls.getByRole('button', { name: 'Request result' }).click();
      await expect(controls).not.toContainText('Check the declined card message.');
      await controls
        .locator('.agent-review')
        .getByRole('button', { name: 'Request result' })
        .click();
      await expect.poll(() => calls.length).toBe(2);
      expect(calls[1]).toMatchObject({
        action: 'subagent/readResult',
        target: 'agent',
        expected: 'resultReady',
      });
    } else if (kind === 'helper') {
      await controls.getByLabel('Helper result from Audit payment states').click();
      await expect(
        controls.getByText(
          theme === 'dark' ? 'Reviewed the checkout path.' : 'Check the declined card message.',
        ),
      ).toBeVisible();
      await expect(controls).not.toContainText('private-reference');
      await expect(controls).not.toContainText('Request result');
      await page.screenshot({ path: info.outputPath('result.png') });
      expect(calls).toHaveLength(1);
    }
    if (kind === 'turn') {
      await expect(controls.getByText('Creating conversation…')).toBeDisabled();
      handoff.resolve();
      if (theme === 'dark') {
        await expect(controls).toContainText('Could not confirm the new conversation');
        await expect(controls).not.toContainText('session/fork');
      } else {
        await expect(controls.getByText('Open new conversation')).toBeVisible();
      }
    }
    await expect(page.getByRole('button', { name: 'Dismiss notification' })).toHaveCount(0);
    expect(calls[0]).toMatchObject({
      sessionId: 's',
      generation: 7,
      ...(kind === 'turn'
        ? { action: 'session/fork', target: 't' }
        : kind === 'helper'
          ? {
              action: 'subagent/sendMessage',
              target: 'agent',
              text: 'Check the declined card path',
            }
          : {
              action: 'workflow/childControl',
              target: 'w',
              attempt: 2,
              childId: 'invoice',
              choice: 'retry',
            }),
    });
  });
}
