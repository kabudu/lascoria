import { expect, test } from '@playwright/test';

test('browser verification captures before launch, then routes a native browser approval to Attention', async ({
  page,
}, testInfo) => {
  const implementation = { turnId: 'implementation', terminal: 'completed' };
  const session: any = {
    id: 's',
    workspace: '/fixture',
    lifecycle: 'connected',
    generation: 1,
    durability: 'durable',
    interruptions: [],
    state: {
      current: true,
      relayToolsAvailable: true,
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
    // Revealing the approval pans the earlier card behind the workspace title.
    positions: {
      's:implementation': { x: 500, y: 420 },
      's:shared-verification': { x: 1070, y: 640 },
    },
    panels: {
      attention: { x: 16, y: 300, collapsed: false },
      inspector: { x: 980, y: 112, collapsed: false },
    },
  };
  const actions: string[] = [];
  let setup = 'dormant';
  const features = [
    'browserVerification',
    'browserJourneys',
    'browserEvidence',
    'linkedBrowserVerification',
    'sessionNames',
    'transcriptExport',
  ];
  const steps = ['Open the cart', 'Choose Checkout'];
  const image = { id: 'shot', createdAtMillis: 1_700_000_000_000 };
  const preview = await page.context().newPage();
  await preview.setViewportSize({ width: 640, height: 360 });
  await preview.setContent(`<main style="margin: 40px; font: 20px system-ui; color: #23283d">
    <h1>Checkout</h1><p>One notebook · £12.00</p>
    <h2>Payment details</h2><p>Test checkout ready for review.</p>
  </main>`);
  const previewImage = (await preview.screenshot()).toString('base64');
  await preview.close();
  let screenshots: (typeof image)[] = [];
  let screenshotRequests = 0;
  const liveFrame = (await page.screenshot({ type: 'jpeg' })).toString('base64');
  let tabLinked = false;
  let previewEnabled = false;
  let previewLaunches = 0;
  let focusRequests = 0;
  let endedLinks = 0;
  let sharedApproval: 'tool' | 'click' | 'complete' | undefined;
  const opened: string[] = [];
  const peer = {
    ...session,
    id: 'peer',
    displayName: 'Preview review',
    state: { ...session.state, turns: [], browserControl: { kind: 'acquired', epoch: 1 } },
  };
  const artifact = {
    id: 'capture',
    sessionId: 's',
    taskId: 'implementation',
    fingerprint: 'sha256:fixture',
    provenance: 'userAttested',
    head: 'test',
    patch: '',
    untracked: [],
  };
  await page.exposeFunction('browserCheckBridge', async (command: string, args: any) => {
    const { operation, params } = args ?? {};
    if (command === 'browser_preview_enabled') return previewEnabled;
    if (command === 'browser_preview_set_enabled') {
      previewEnabled = args.enabled;
      return {};
    }
    if (command === 'browser_tab_begin') {
      expect(previewEnabled).toBe(true);
      previewLaunches++;
      expect(args.url).toBe('http://localhost:3000/cart');
      return { id: 'fixture-link' };
    }
    if (command === 'browser_tab_observe') {
      expect(args.id).toBe('fixture-link');
      return { paired: tabLinked, frame: tabLinked ? liveFrame : null };
    }
    if (command === 'browser_tab_focus') {
      expect(args.id).toBe('fixture-link');
      focusRequests++;
      return {};
    }
    if (command === 'browser_tab_check') {
      expect(args).toEqual({ id: 'fixture-link', requestId: 'fixture-click', approve: true });
      expect(sharedApproval).toBe('click');
      sharedApproval = 'complete';
      return {};
    }
    if (command === 'browser_tab_end') {
      expect(args.id).toBe('fixture-link');
      endedLinks++;
      return {};
    }
    if (command === 'save_browser_screenshot') {
      expect(args).toMatchObject({ sessionId: 's', turnId: 'verification', artifactId: 'capture' });
      screenshots = [image];
      return image;
    }
    if (command === 'open_browser_preview') {
      expect(['http://localhost:3000/manual', 'http://localhost:3000/cart']).toContain(args.url);
      opened.push(args.url);
      if (args.url.endsWith('/manual')) actions.push('open preview');
      return {};
    }
    if (command === 'connect_supervisor' || operation === 'status')
      return { pid: 1, features, sessions: [session, peer], commands: [] };
    switch (operation) {
      case 'presentation/get':
        return { revision, value };
      case 'presentation/save':
        value = params.value;
        return { revision: ++revision, value };
      case 'browserSetupRead':
        return { setup };
      case 'browser/screenshotList':
        screenshotRequests++;
        expect(params).toEqual({ sessionId: 's', turnId: 'verification', artifactId: 'capture' });
        return { images: screenshots };
      case 'browser/screenshotRead':
        screenshotRequests++;
        expect(params.screenshotId).toBe(image.id);
        return {
          mediaType: 'image/png',
          base64: previewImage,
        };
      case 'browser/screenshotRemove':
        expect(params.screenshotId).toBe(image.id);
        screenshots = [];
        return { removed: true };
      case 'browserSetupStart':
        return {
          status: 'applied',
          result: {
            setup: 'dormant',
            refused: 'setup.not_local_interactive',
            message: 'Computer Use runs only in a local session on this Mac.',
          },
        };
      case 'resume':
        if (params.computerUse !== undefined) {
          expect(params).toEqual({
            sessionId: 's',
            computerUse: !session.browserComputerUseEnabled,
          });
          session.browserComputerUseEnabled = params.computerUse;
          session.state.browserSetupSupported = params.computerUse;
        } else {
          expect(params).toEqual({ sessionId: 's' });
          setup = 'readyForTarget';
        }
        session.generation++;
        return { status: 'applied' };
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
      case 'browser/linkedBind':
        expect(params).toMatchObject({
          linkId: 'fixture-link',
          sessionId: 's',
          sourceTurnId: 'implementation',
          artifactId: 'capture',
          button: 'Run check',
          expected: 'Passed',
        });
        return {};
      case 'browser/linkedPoll':
        expect(params.linkId).toBe('fixture-link');
        if (sharedApproval === 'complete') return { outcome: 'matched' };
        if (sharedApproval === 'click')
          return { requestId: 'fixture-click', button: 'Run check', expected: 'Passed' };
        return {};
      case 'turn':
        if (params.browserCheck.linkedTabId) {
          expect(params.browserCheck.linkedTabId).toBe('fixture-link');
          session.browserChecks = [{ ...params.browserCheck, turnId: 'shared-verification' }];
          session.state.turns.push({ turnId: 'shared-verification' });
          session.state.activeTurnId = 'shared-verification';
          session.state.approvals = [
            {
              requested: {
                approvalId: 'shared-tool',
                turnId: 'shared-verification',
                toolName: 'mcp__lascoria_local__check_shared_preview',
                subject: { kind: 'tool', toolName: 'mcp__lascoria_local__check_shared_preview' },
                currentRequirementId: { sourceIndex: 0 },
                availableChoices: [
                  { choiceId: 'once', scope: 'once', decision: 'approved', label: 'Allow once' },
                ],
              },
            },
          ];
          sharedApproval = 'tool';
          return { status: 'accepted', result: { turnId: 'shared-verification' } };
        }
        expect(actions).toEqual(['capture']);
        expect(params.browserCheck).toMatchObject({
          artifactId: 'capture',
          sourceTurnId: 'implementation',
          url: 'http://localhost:3000/cart',
          criteria: 'The checkout button opens payment details.',
          steps,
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
              subject: { kind: 'computerUseTakeover', holder: { sessionLabel: 'Preview review' } },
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
                page: { host: 'preview.example.invalid', hostAscii: 'preview.example.invalid' },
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
        if (sharedApproval === 'tool') {
          sharedApproval = 'click';
          session.state.approvals = [];
          return { status: 'applied' };
        }
        actions.push('approve');
        peer.state.browserControl = { kind: 'lost', epoch: 1 };
        session.state.browserControl = { kind: 'acquired', epoch: 2 };
        session.state.approvals = [];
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
  const chrome = page.getByRole('region', { name: 'Canvas controls' });
  const inspector = page.getByRole('region', { name: 'Task inspector panel' });
  await expect
    .poll(async () => {
      const [top, controls] = await Promise.all([inspector.boundingBox(), chrome.boundingBox()]);
      return top!.y - controls!.y - controls!.height;
    })
    .toBeGreaterThanOrEqual(8);
  const sharedPreview = page.locator('.linked-preview');
  await sharedPreview.getByText('Check a shared preview', { exact: true }).click();
  await sharedPreview.getByRole('button', { name: 'Browser settings…' }).click();
  await page.getByRole('switch', { name: 'Allow browser previews' }).click();
  await expect(page.getByRole('switch', { name: 'Allow browser previews' })).toBeChecked();
  await page.keyboard.press('Escape');
  for (const [width, height] of [
    [1440, 900],
    [520, 680],
  ]) {
    await page.setViewportSize({ width, height });
    const address = sharedPreview.getByLabel('Local preview address');
    const label = sharedPreview.getByLabel('Button text');
    const expected = sharedPreview.getByLabel('Expected text');
    const open = sharedPreview.getByRole('button', { name: 'Open preview', exact: true });
    await address.fill('http://localhost:3000/cart');
    await label.fill('Run check');
    await expected.fill('Passed');
    await open.scrollIntoViewIfNeeded();
    await expect(open).toBeInViewport();
    const [a, b, c, d] = await Promise.all(
      [address, label, expected, open].map((locator) => locator.boundingBox()),
    );
    expect(Math.abs(a!.x - b!.x)).toBeLessThan(2);
    expect(d!.y).toBeGreaterThanOrEqual(c!.y + c!.height + 8);
    expect(a!.x + a!.width).toBeLessThan(width);
    await page.screenshot({ path: testInfo.outputPath(`shared-preview-form-${width}.png`) });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await sharedPreview.getByRole('button', { name: 'Open preview', exact: true }).click();
  await expect.poll(() => previewLaunches).toBe(1);
  tabLinked = true;
  await expect(sharedPreview.getByRole('img', { name: 'Live tab preview' })).toBeVisible();
  await expect(sharedPreview.getByRole('button', { name: 'Run check with Muse' })).toBeVisible();
  await expect(sharedPreview.getByLabel('Pairing code')).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath('shared-preview-live.png') });
  await sharedPreview.getByRole('button', { name: 'Edit check' }).click();
  await expect(sharedPreview.getByLabel('Expected text')).toHaveValue('Passed');
  await expect.poll(() => endedLinks).toBe(1);
  tabLinked = false;
  // Reproduce a scrolled inspector after resizing, without Playwright centering the button.
  await sharedPreview.locator('form').evaluate((form: HTMLFormElement) => {
    let body: HTMLElement = form;
    while (body.parentElement && body.scrollHeight <= body.clientHeight) body = body.parentElement;
    body.scrollTop = body.scrollHeight;
    form.requestSubmit();
  });
  await expect.poll(() => previewLaunches).toBe(2);
  await expect(sharedPreview.getByRole('region', { name: 'Browser' })).toBeInViewport();
  tabLinked = true;
  await sharedPreview.getByRole('button', { name: 'Run check with Muse' }).click();
  await page.getByRole('button', { name: /Needs your input/ }).click();
  const identity = page.locator('.workspace-title > :first-child');
  const canvasBackground = await page
    .locator('.task-surface')
    .evaluate((canvas) => getComputedStyle(canvas).backgroundColor);
  const source = page.locator('.task-node.selected');
  await expect
    .poll(async () => {
      const title = await identity.boundingBox();
      const card = await source.boundingBox();
      return (
        !!title &&
        !!card &&
        card.x < title.x + title.width &&
        card.x + card.width > title.x &&
        card.y < title.y + title.height &&
        card.y + card.height > title.y
      );
    })
    .toBe(true);
  await expect(identity).toHaveCSS('background-color', canvasBackground);
  const target = page.locator('.task-node[data-needs-input]');
  await expect(target).toHaveCount(1);
  await expect
    .poll(() =>
      target.evaluate((card) => {
        const bounds = card.getBoundingClientRect();
        return card.contains(
          document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2),
        );
      }),
    )
    .toBe(true);
  await page.screenshot({ path: testInfo.outputPath('shared-preview-attention.png') });
  const attentionPanel = page.getByRole('region', { name: 'Attention panel', exact: true });
  await attentionPanel.getByRole('button', { name: 'Allow once', exact: true }).click();
  await sharedPreview.getByRole('button', { name: 'Approve click', exact: true }).click();
  await expect(sharedPreview.getByText('Expected text appeared', { exact: true })).toBeVisible();
  expect(endedLinks).toBe(1);
  await sharedPreview.getByRole('button', { name: 'Close preview', exact: true }).click();
  await expect.poll(() => endedLinks).toBe(2);
  session.browserChecks = [];
  session.state.turns = [implementation];
  session.state.activeTurnId = undefined;
  actions.length = 0;
  tabLinked = false;
  endedLinks = 0;
  await sharedPreview.getByText('Check a shared preview', { exact: true }).click();
  const verification = page.getByText('Verify in browser', { exact: true });
  await verification.focus();
  await verification.press('Enter');
  const form = page.locator('#creative-verification form');
  await expect(form).toBeVisible();
  expect(
    await form.evaluate((element) => {
      const summary = element.previousElementSibling!;
      const style = getComputedStyle(summary);
      const edge =
        summary.getBoundingClientRect().bottom +
        Math.max(0, parseFloat(style.outlineOffset) + parseFloat(style.outlineWidth));
      return element.getBoundingClientRect().top - edge;
    }),
  ).toBeGreaterThanOrEqual(8);
  await expect(page.getByText(/Computer Use is unavailable in this session/)).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Capture revision and open preview' }),
  ).toBeVisible();
  await page
    .getByRole('textbox', { name: 'Local preview address' })
    .fill('http://localhost:3000/manual');
  await page.getByRole('button', { name: 'Capture revision and open preview' }).click();
  await expect.poll(() => actions.slice()).toEqual(['capture', 'open preview']);
  await expect(page.getByRole('tab', { name: 'evidence' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  actions.length = 0;
  features.push('browserComputerUseOptIn');
  await page.getByRole('button', { name: 'Enable Computer Use' }).click();
  await page.getByRole('button', { name: 'Set up Computer Use' }).click();
  await expect(
    page
      .getByRole('status')
      .filter({ hasText: 'Muse could not confirm an interactive Mac session' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Open preview myself' }).click();
  await expect(
    page.getByRole('button', { name: 'Capture revision and open preview' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Verify with Muse instead' }).click();
  setup = 'restartRequired';
  await page.getByRole('button', { name: 'Refresh status' }).click();
  await page.getByRole('button', { name: 'Reconnect session' }).click();
  await expect(page.getByRole('textbox', { name: 'Local preview address' })).toBeVisible();
  await expect(
    page.getByText('Muse reports browser control in Preview review.', { exact: false }),
  ).toBeVisible();
  await page.getByRole('textbox', { name: 'Local preview address' }).fill('https://example.com/');
  await page.getByLabel('Expected behaviour').fill('The checkout button opens payment details.');
  await page.getByText('Browser steps', { exact: false }).click();
  await page.getByLabel('Steps, one per line').fill(steps.join('\n'));
  await page.getByRole('button', { name: 'Capture revision and verify' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'localhost' })).toBeVisible();
  expect(actions).toEqual([]);
  await page
    .getByRole('textbox', { name: 'Local preview address' })
    .fill('http://localhost:3000/cart');
  await page.getByRole('button', { name: 'Capture revision and verify' }).click();
  await expect(page.locator('[id="node-s:verification"]')).toContainText('Browser verification');
  const browserCard = page.getByRole('region', { name: 'Browser', exact: true });
  await expect(browserCard.getByRole('status')).toHaveText('Needs input');
  await expect(browserCard.getByText('Test checkout')).toBeVisible();
  await expect(browserCard.getByText('preview.example.invalid')).toBeVisible();
  expect(screenshotRequests).toBe(0);
  await expect(browserCard.getByRole('button', { name: /Open controlled tab/ })).toHaveCount(0);
  await browserCard.getByRole('button', { name: /Open in browser/ }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => opened.at(-1)).toBe('http://localhost:3000/cart');
  await page.screenshot({ path: testInfo.outputPath('browser-card-attention.png') });
  await browserCard.getByRole('button', { name: 'Open preview window' }).click();
  tabLinked = true;
  await expect(browserCard.getByRole('img', { name: 'Live tab preview' })).toBeVisible();
  await expect(browserCard.getByLabel('Pairing code')).toHaveCount(0);
  await browserCard.getByRole('button', { name: /Focus preview window/ }).click();
  await expect.poll(() => focusRequests).toBe(1);
  screenshots = [image];
  await browserCard.getByRole('button', { name: 'Show saved screenshot' }).click();
  await expect(browserCard.getByRole('img', { name: 'Saved browser screenshot' })).toBeVisible();
  await expect(browserCard.getByRole('img', { name: 'Live tab preview' })).toHaveCount(0);
  await browserCard.getByRole('button', { name: 'Hide screenshot' }).click();
  await expect(browserCard.getByRole('img', { name: 'Live tab preview' })).toBeVisible();
  expect(endedLinks).toBe(0);
  screenshots = [];
  expect(opened).toEqual(['http://localhost:3000/manual', 'http://localhost:3000/cart']);
  await browserCard.getByRole('button', { name: 'Close preview' }).click();
  await expect.poll(() => endedLinks).toBe(1);
  await expect(browserCard.getByRole('img', { name: 'Live tab preview' })).toHaveCount(0);
  const attention = page.getByRole('region', { name: 'Attention panel', exact: true });
  await expect(attention.getByRole('heading', { name: 'Computer Use approval' })).toBeVisible();
  await expect(attention.getByText('Opens payment details', { exact: false })).toBeVisible();
  await expect(attention.getByText('Preview review', { exact: true })).toBeVisible();
  await expect(page.getByText('HIDDEN_BROWSER_ARGUMENT', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Always allow' })).toHaveCount(0);
  await attention.getByRole('button', { name: 'Approve once', exact: true }).click();
  await expect.poll(() => actions).toEqual(['capture', 'turn', 'approve']);
  await expect(browserCard.getByRole('status')).toHaveText('Browser in use');
  await expect(browserCard.getByText('Test checkout')).toHaveCount(0);
  session.state.activeTurnId = undefined;
  session.state.turns[1].terminal = 'completed';
  await expect(browserCard.getByRole('status')).toHaveText('Finished');
  await page.getByRole('tab', { name: 'evidence', exact: true }).click();
  await expect(page.getByText('Use this check’s observed result.', { exact: false })).toBeVisible();
  await page.getByText('Screenshots', { exact: true }).click();
  await page.getByRole('button', { name: 'Add screenshot' }).click();
  await browserCard.getByRole('button', { name: 'Show saved screenshot' }).click();
  await expect(browserCard.getByText('Saved screenshot', { exact: false })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('browser-card-desktop.png') });
  await page.setViewportSize({ width: 820, height: 720 });
  await browserCard.scrollIntoViewIfNeeded();
  await expect(browserCard.getByRole('button', { name: /Open in browser/ })).toBeInViewport();
  await expect(browserCard.getByRole('button', { name: 'Refresh screenshot' })).toBeInViewport({
    ratio: 1,
  });
  await page.screenshot({ path: testInfo.outputPath('browser-card-narrow.png') });
  await page.getByLabel('Workspace menu', { exact: true }).click();
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: testInfo.outputPath('browser-card-dark.png') });
  await page.getByLabel('Workspace menu', { exact: true }).click();
  await page.getByRole('button', { name: 'Light', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'View screenshot 1', exact: true }).click();
  await expect(
    page.getByRole('img', { name: 'Screenshot 1 from this browser check' }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('browser-evidence.png') });
  await page.setViewportSize({ width: 820, height: 720 });
  await page
    .getByRole('img', { name: 'Screenshot 1 from this browser check' })
    .scrollIntoViewIfNeeded();
  await expect(
    page.getByRole('img', { name: 'Screenshot 1 from this browser check' }),
  ).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('browser-evidence-narrow.png') });
  await page.getByLabel('Workspace menu', { exact: true }).click();
  await page.getByRole('button', { name: 'Dark', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.screenshot({ path: testInfo.outputPath('browser-evidence-dark.png') });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByRole('button', { name: 'Remove screenshot 1…', exact: true }).click();
  await page.getByRole('button', { name: 'Remove screenshot 1' }).click();
  await expect(page.getByRole('img', { name: 'Screenshot 1 from this browser check' })).toHaveCount(
    0,
  );
  await expect(browserCard.getByRole('button', { name: 'Show saved screenshot' })).toBeVisible();
  await browserCard.getByRole('button', { name: 'Show saved screenshot' }).click();
  await expect(browserCard.getByText('No screenshot saved for this check.')).toBeVisible();
  await page.getByText('Repeat browser verification', { exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Local preview address' })).toHaveValue(
    'http://localhost:3000/cart',
  );
  await expect(page.getByLabel('Expected behaviour')).toHaveValue(
    'The checkout button opens payment details.',
  );
  await page.getByText('Browser steps', { exact: false }).click();
  await expect(page.getByLabel('Steps, one per line')).toHaveValue(steps.join('\n'));
  await page.getByRole('button', { name: 'Turn off Computer Use for this session' }).click();
  await expect(page.getByRole('button', { name: 'Enable Computer Use' })).toBeVisible();
});
