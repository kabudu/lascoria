import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
for (const [width, theme, kind] of [
  [1440, 'light', 'turn'],
  [820, 'dark', 'helper'],
  [390, 'light', 'workflow'],
] as const) {
  test('Living Agents ' + kind + ' controls at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 960 });
    const calls: any[] = [];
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
          agents: [{ id: 'agent', name: 'Audit payment states', status: 'running' }],
          tasks: [],
        };
      }
      if (args?.operation === 'agentControl') {
        calls.push(args.params);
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
    await controls.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    await page.screenshot({ path: info.outputPath('open.png') });
    expect(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBeTruthy();
    expect((await new AxeBuilder({ page }).include('.living-agents').analyze()).violations).toEqual(
      [],
    );
    await button.focus();
    await page.keyboard.press('Enter');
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
