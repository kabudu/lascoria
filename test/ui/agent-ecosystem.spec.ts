import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { checkEnd } from './panel-spacing';
for (const width of [1440, 375, 820])
  test('specialist settings at ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 840 });
    let book: any = {
      value: { profiles: [], servers: [], skills: [], teams: [] },
      revision: 0,
      history: [],
    };
    const session: any = {
      id: 'session-a',
      workspace: '/repo',
      generation: 1,
      lifecycle: 'connected',
      interruptions: [],
      state: { current: true, items: [], totalItems: 0, turns: [], approvals: [], userInputs: [] },
    };
    const status = {
      pid: 1,
      version: 'v1',
      features: [
        'agentEcosystem',
        'projects',
        'sessionPermissions',
        'modelSelection',
        'usage',
        'usageLatest',
        'dataLifecycle',
        'supportReport',
      ],
      commands: [],
      sessions: [session],
    };
    const opened: any[] = [];
    let failEditor = false;
    let value: any = { theme: width === 820 ? 'dark' : 'light', sessionId: 'session-a' };
    let revision = 0;
    await page.exposeFunction('settingsBridge', async (command: string, args: any) => {
      if (command === 'connect_supervisor') return status;
      if (command === 'list_editors')
        return [
          { id: 'system', name: 'File manager (folders only)', available: true },
          { id: 'vscode', name: 'Visual Studio Code', available: true },
          { id: 'zed', name: 'Zed', available: false },
        ];
      if (command === 'open_in_editor') {
        opened.push(args);
        if (failEditor) throw new Error('Choose an editor in Settings to open files');
        return null;
      }
      switch (args?.operation) {
        case 'agent/library':
          if (args.params.value?.teams?.length === 2) args.params.value.teams[1].id = 'imported';
          if (args.params.action === 'save')
            book = {
              revision: book.revision + 1,
              value: args.params.value,
              history: book.revision ? [book] : [],
            };
          return book;
        case 'project/list':
          return { projects: [{ id: 'p', name: 'Checkout' }] };
        case 'agent/catalog':
          return { items: [], total: 0 };
        case 'status':
          return args.params?.since === status.version
            ? { unchanged: true, version: status.version, pid: 1 }
            : status;
        case 'presentation/get':
          return { revision, value };
        case 'presentation/save':
          revision++;
          value = args.params.value;
          return { revision, value };
        case 'review/list':
          return { artifacts: [], evidence: [] };
        case 'usage/history':
          return {
            records: JSON.stringify(
              ['task', 'task', 'retry', 'retry'].map((kind) => ({
                kind,
                session: 'session-a',
                duration: 320,
                status: 'completed',
              })),
            ),
          };
        case 'usage/latest':
          return { usage: null };
        default:
          return {};
      }
    });
    await page.addInitScript(() => {
      (window as any).__TAURI_INTERNALS__ = {
        invoke: (command: string, args: any) => (window as any).settingsBridge(command, args),
      };
    });
    session.specialist = {
      assignment: { team: 'imported', step: 0 },
      id: 'fixture',
      name: 'Verifier',
      connections: [],
      bytes: 131,
      permission: ':read-only',
      revision: 1,
    };
    session.specialistBriefed = true;
    session.state.items = [
      {
        kind: 'agentMessage',
        status: 'completed',
        text: 'Approved result and private note',
        turnId: 'one',
        itemId: 'msg',
        revision: 1,
      },
      {
        kind: 'toolCall',
        itemId: 'tool',
        turnId: 'one',
        status: 'completed',
        tool: 'read',
        revision: 1,
      },
      {
        kind: 'skillRead',
        selector: 'inspect',
        status: 'completed',
        itemId: 'skill',
        turnId: 'one',
        revision: 1,
      },
    ];
    session.state.sessionState = {
      'session/tokenUsage': {
        cumulative: { ...(width === 820 ? {} : { totalTokens: 5020 }), cost: { usd: 0.14 } },
      },
    };
    await page.goto('/');
    await page.getByLabel('Workspace menu', { exact: true }).click();
    await page.getByRole('button', { name: 'Settings…', exact: true }).click();
    const dialog = page.getByRole('dialog');
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    await button('Agents & integrations').click();
    await dialog.getByLabel('Agent library').selectOption({ label: 'Results' });
    await expect(dialog.getByText(/Repeated retries/)).toBeVisible();
    await expect(dialog.getByText(/read · \/inspect/)).toBeVisible();
    await expect(dialog.getByText(/131 bytes/)).toBeVisible();
    if (width === 820) await expect(dialog.getByText(/Tokens unavailable/)).toBeVisible();
    await expect(dialog.getByText(/NaN/)).toHaveCount(0);
    await expect(dialog.getByText(/0.1400/)).toBeVisible();
    await checkEnd(dialog.locator('.settings-section'), 'results');
    await dialog.getByLabel('Agent library').selectOption({ label: 'Specialists' });
    await button('Reviewer').click();
    const panel = dialog.locator('.settings-section');
    await checkEnd(panel, 'editor');
    await dialog.getByLabel('Available in').selectOption('p');
    await button('Review changes').click();
    await checkEnd(panel, 'review');
    await button('Confirm changes').click();
    await expect(button('Clone')).toBeVisible();
    await button('Clone').click();
    await dialog.getByLabel('Name', { exact: true }).fill('LongName'.repeat(8));
    await button('Review changes').click();
    await button('Confirm changes').click();
    await expect(dialog.getByText('LongName'.repeat(8))).toBeVisible();
    await checkEnd(panel, 'list');
    expect(book.value.profiles[0].name).toBe('Reviewer');
    const result = await new AxeBuilder({ page }).include('.settings-section').analyze();
    expect(
      result.violations
        .filter((x) => ['serious', 'critical'].includes(x.impact || ''))
        .map((v) => v.id),
    ).toEqual([]);
    await dialog.getByLabel('Agent library').selectOption({ label: 'Teams' });
    await button('New team').click();
    await dialog.getByLabel('Available in').selectOption('p');
    await dialog.getByLabel('Step 1').selectOption({ label: 'Reviewer' });
    await checkEnd(panel, 'team');
    await dialog.getByLabel('Name', { exact: true }).fill('Delivery');
    await dialog.getByLabel('Responsibility').fill('Review scope');
    await button('Add step').click();
    await dialog.getByLabel('Step 2').selectOption({ label: 'Reviewer' });
    await dialog.getByLabel('Responsibility').last().fill('Validate the result');
    await button('Review changes').click();
    await button('Confirm changes').click();
    await dialog.getByLabel('Agent library').selectOption({ label: 'Connections' });
    await button('New connection').click();
    await dialog.getByLabel(/MCP address/).fill('https://example.test/fixture');
    await checkEnd(panel, 'server');
    await button('Cancel').click();
    await dialog.getByLabel('Agent library').selectOption({ label: 'History' });
    await dialog.getByText('Share a team template').click();
    await button('Export template').click();
    const json = await dialog.getByLabel('Template JSON').inputValue();
    expect(json).not.toContain('LongName');
    expect(json).not.toContain('instructions');
    await dialog.getByLabel('Template JSON').fill('{');
    await button('Review import').click();
    await expect(dialog.getByText(/Check the template format/)).toBeVisible();
    await dialog.getByLabel('Template JSON').fill(json);
    await button('Review import').click();
    await expect(dialog.getByText(/Check the template format/)).toHaveCount(0);
    await checkEnd(panel, 'import');
    await button('Confirm changes').click();
    expect(book.value.profiles).toHaveLength(4);
    await dialog.getByLabel('Agent library').selectOption({ label: 'Teams' });
    await dialog.getByText('Run team').last().click();
    await button('Review step 2…').click();
    await dialog.getByRole('combobox', { name: 'Earlier results' }).selectOption({ index: 1 });
    const excerpt = dialog.getByLabel('Handoff excerpt (optional)');
    await expect(excerpt).toHaveValue(/private note/);
    await excerpt.fill('Approved result');
    await expect(dialog.getByText('Add to task for review')).toBeVisible();
    await button('Add to task for review').click();
    await expect(dialog.getByLabel('Initial task')).toHaveValue(/Review the change/);
    await expect(dialog.getByLabel('Initial task')).toHaveValue(/Approved result/);
    await expect(dialog.getByLabel('Initial task')).not.toHaveValue(/private note/);
    await button('Project').click();
    await button('Session').click();
    await expect(dialog.getByRole('combobox', { name: 'Specialist', exact: true })).toHaveValue('');
    await expect(dialog.getByLabel('Permission profile', { exact: true })).toBeEnabled();
    await dialog.getByLabel('Initial task').fill('Review authentication');
    await expect(dialog.getByText(/Consider Reviewer/)).toBeVisible();
  });
