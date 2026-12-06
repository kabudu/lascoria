import { expect, test } from '@playwright/test';

test('browser verification captures before launch, then routes a native browser approval to Attention', async ({
  page,
}) => {
  const implementation = { turnId: 'implementation', terminal: 'completed' };
  const session: any = {
    id: 's',
    workspace: '/fixture',
    lifecycle: 'connected',
    generation: 1,
    interruptions: [],
    state: {
      current: true,
      turns: [implementation],
      items: [],
      approvals: [],
      userInputs: [],
      totalItems: 0,
    },
  };
  let revision = 0;
  let value: any = {
    sessionId: 's',
    selection: 's:implementation',
    panels: {
      attention: { x: 16, y: 300, collapsed: false },
      inspector: { x: 980, y: 150, collapsed: false },
    },
  };
  const actions: string[] = [];
  const artifact = {
    id: 'capture',
    sessionId: 's',
    taskId: 'implementation',
    fingerprint: 'sha256:fixture',
    head: 'test',
    patch: '',
    untracked: [],
  };
  await page.exposeFunction('browserCheckBridge', async (command: string, args: any) => {
    const { operation, params } = args ?? {};
    if (command === 'open_browser_preview') {
      expect(args.url).toBe('http://localhost:3000/manual');
      actions.push('open preview');
      return {};
    }
    if (command === 'connect_supervisor' || operation === 'status')
      return { pid: 1, features: ['browserVerification'], sessions: [session], commands: [] };
    switch (operation) {
      case 'presentation/get':
        return { revision, value };
      case 'presentation/save':
        value = params.value;
        return { revision: ++revision, value };
      case 'browserSetupRead':
        return { setup: 'readyForTarget' };
      case 'review/list':
        return { artifacts: actions.includes('capture') ? [artifact] : [], evidence: [] };
      case 'artifact/read':
        return artifact;
      case 'artifact/check':
        return { fresh: true, fingerprint: artifact.fingerprint, checkedAtMillis: Date.now() };
      case 'artifact/capture':
        expect(params.taskId).toBe('implementation');
        actions.push('capture');
        return artifact;
      case 'turn':
        expect(actions).toEqual(['capture']);
        expect(params.browserCheck).toMatchObject({
          artifactId: 'capture',
          sourceTurnId: 'implementation',
          url: 'http://localhost:3000/cart',
          criteria: 'The checkout button opens payment details.',
        });
        actions.push('turn');
        session.browserChecks = [{ ...params.browserCheck, turnId: 'verification' }];
        session.state.turns.push({ turnId: 'verification' });
        session.state.activeTurnId = 'verification';
        session.state.approvals = [
          {
            requested: {
              approvalId: 'browser-action',
              turnId: 'verification',
              toolName: 'computer',
              subject: { kind: 'tool' },
              currentRequirementId: { sourceIndex: 0 },
              rawArgs: 'HIDDEN_BROWSER_ARGUMENT',
              availableChoices: [
                { choiceId: 'once', scope: 'once', decision: 'approved', label: 'Approve once' },
                {
                  choiceId: 'always',
                  scope: 'session',
                  decision: 'approvedForSession',
                  label: 'Always allow',
                },
              ],
              cuaCardFacts: {
                page: { host: 'localhost', hostAscii: 'localhost' },
                windowTitle: 'Test checkout',
                steps: [
                  { step: 1, action: 'Click', label: 'Checkout', effect: 'Opens payment details' },
                ],
              },
            },
          },
        ];
        return { status: 'accepted', result: { turnId: 'verification' } };
      case 'decide':
        expect(params.choiceId).toBe('once');
        actions.push('approve');
        session.state.approvals = [];
        session.state.activeTurnId = undefined;
        session.state.turns[1].terminal = 'completed';
        session.state.items.push({
          itemId: 'browser-result',
          turnId: 'verification',
          revision: 1,
          kind: 'agentMessage',
          status: 'completed',
          text: 'Checkout opened payment details.',
        });
        return { status: 'applied' };
      default:
        return {};
    }
  });
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__ = {
      invoke: (command: string, args: any) => (window as any).browserCheckBridge(command, args),
    };
  });
  await page.goto('/');
  await page.getByText('Verify in browser', { exact: true }).click();
  await expect(
    page.getByText(/This Muse host does not offer Computer Use for this session/),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Capture revision and open preview' }),
  ).toBeVisible();
  await page.getByLabel('Local preview address').fill('http://localhost:3000/manual');
  await page.getByRole('button', { name: 'Capture revision and open preview' }).click();
  await expect.poll(() => actions.slice()).toEqual(['capture', 'open preview']);
  await expect(page.getByRole('tab', { name: 'evidence' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  actions.length = 0;
  session.state.browserSetupSupported = true;
  await expect(page.getByLabel('Local preview address')).toBeVisible();
  await page.getByLabel('Local preview address').fill('https://example.com/');
  await page.getByLabel('Expected behaviour').fill('The checkout button opens payment details.');
  await page.getByRole('button', { name: 'Capture revision and verify' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'localhost' })).toBeVisible();
  expect(actions).toEqual([]);
  await page.getByLabel('Local preview address').fill('http://localhost:3000/cart');
  await page.getByRole('button', { name: 'Capture revision and verify' }).click();
  await expect(page.locator('[id="node-s:verification"]')).toContainText('Browser verification');
  const attention = page.getByRole('region', { name: 'Attention panel', exact: true });
  await expect(attention.getByRole('heading', { name: 'Computer Use approval' })).toBeVisible();
  await expect(attention.getByText('Opens payment details', { exact: false })).toBeVisible();
  await expect(page.getByText('HIDDEN_BROWSER_ARGUMENT', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Always allow' })).toHaveCount(0);
  await attention.getByRole('button', { name: 'Approve once', exact: true }).click();
  await expect.poll(() => actions).toEqual(['capture', 'turn', 'approve']);
  await page.getByRole('tab', { name: 'evidence', exact: true }).click();
  await expect(page.getByText('Use this check’s observed result.', { exact: false })).toBeVisible();
  await page.getByText('Repeat browser verification', { exact: true }).click();
  await expect(page.getByLabel('Local preview address')).toHaveValue('http://localhost:3000/cart');
  await expect(page.getByLabel('Expected behaviour')).toHaveValue(
    'The checkout button opens payment details.',
  );
});
