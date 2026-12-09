import { expect, test } from '@playwright/test';

for (const picker of ['system picker', 'window list', 'Wayland portal'] as const) {
  test(`Computer Use stays quiet when off and can stop a share from the header (${picker})`, async ({
    page,
  }) => {
    const windowList = picker === 'window list';
    const interactionSupported = picker !== 'Wayland portal';
    const session = {
      id: 'window-qa',
      displayName: 'Window sharing QA',
      workspace: '/fixture',
      lifecycle: 'connected',
      generation: 2,
      interruptions: [],
      state: {
        current: true,
        relayToolsAvailable: true,
        items: [],
        totalItems: 0,
        approvals: [],
        userInputs: [],
      },
    };
    let enabled = false;
    let name: string | null = null;
    let shares = 0;
    let permissionRequests = 0;
    const snapshot = {
      pid: 1,
      features: ['desktopWindowSharing'],
      sessions: [session],
      commands: [],
      version: 'fixture:1',
    };
    await page.exposeFunction('computerUseBridge', (command: string, args: any) => {
      switch (command) {
        case 'connect_supervisor':
          return snapshot;
        case 'computer_use_status':
          return {
            enabled,
            supported: true,
            windowList,
            interactionSupported,
            accessibilityAllowed: picker !== 'system picker' || permissionRequests > 0,
            interacts: false,
            sessionId: name && session.id,
            name,
          };
        case 'computer_use_set_enabled':
          enabled = args.enabled;
          if (!enabled) name = null;
          return {};
        case 'computer_use_targets':
          expect(windowList && enabled).toBe(true);
          return [{ id: 'editor-ticket', title: 'Fixture editor' }];
        case 'computer_use_request_accessibility':
          expect(picker).toBe('system picker');
          expect(enabled).toBe(true);
          permissionRequests++;
          return {};
        case 'computer_use_share':
          expect(enabled).toBe(true);
          expect(args).toEqual({
            sessionId: session.id,
            generation: 2,
            interacts: false,
            ...(windowList && { target: 'editor-ticket' }),
          });
          shares++;
          name = 'Fixture editor';
          return {};
        case 'computer_use_stop':
          name = null;
          return {};
      }
      switch (args?.operation) {
        case 'status':
          return snapshot;
        case 'review/list':
          return { artifacts: [], evidence: [] };
        case 'presentation/get':
          return {
            revision: 0,
            value: {
              sessionId: session.id,
              panels: { inspector: { x: 390, y: 140, collapsed: false } },
            },
          };
        case 'presentation/save':
          return { revision: 1, value: args.params.value };
        default:
          return {};
      }
    });
    await page.addInitScript(() => {
      (window as any).__TAURI_INTERNALS__ = {
        invoke: (command: string, args: any) => (window as any).computerUseBridge(command, args),
      };
    });
    await page.setViewportSize({ width: 820, height: 700 });
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Window sharing QA' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Share a window' })).toHaveCount(0);
    await page.getByLabel('Workspace menu').click();
    await page.getByRole('button', { name: 'Settings…' }).click();
    await page.getByRole('button', { name: 'Computer Use', exact: true }).click();
    const setting = page.getByRole('switch', { name: 'Allow Computer Use' });
    await expect(setting).not.toBeChecked();
    await setting.click();
    await expect(setting).toBeChecked();
    await page.getByRole('button', { name: 'Close dialog' }).click();

    await page.getByRole('button', { name: 'Share a window' }).click();
    const observe = page.getByRole('button', { name: 'Observe', exact: true });
    if (!interactionSupported) {
      await expect(page.getByRole('button', { name: 'Interact', exact: true })).toHaveCount(0);
      await expect(
        page.getByText('Choose one window in the system picker. Muse can view it.'),
      ).toBeVisible();
    } else if (picker === 'system picker') {
      await page.getByRole('button', { name: 'Allow interaction…' }).click();
      await expect(page.getByRole('button', { name: 'Interact', exact: true })).toBeEnabled();
      expect(permissionRequests).toBe(1);
      expect(shares).toBe(0);
    }
    if (windowList) {
      await expect(observe).toBeDisabled();
      await page.getByLabel('Window to share').selectOption('editor-ticket');
    }
    await observe.click();
    await expect(page.getByText('Fixture editor')).toBeVisible();
    await expect(page.getByText('Observe only')).toBeVisible();
    const stop = page.getByRole('button', { name: 'Window shared. Stop sharing' });
    await expect(stop).toBeVisible();
    await page.getByRole('button', { name: 'Collapse Task inspector panel' }).click();
    await stop.click();
    await expect(stop).toHaveCount(0);
    await page.getByRole('button', { name: 'Expand Task inspector panel' }).click();
    await expect(page.getByRole('button', { name: 'Share a window' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(shares).toBe(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
  });
}
