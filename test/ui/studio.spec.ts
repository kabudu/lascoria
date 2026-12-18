import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
for (const width of [1440, 820, 390, 1920]) {
  test('Studio edit, split and return ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width < 900 ? 760 : 950 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      const status = {
        pid: 1,
        version: 'e1:1',
        features: ['livingStudio', 'accounts', 'taskWorkspaces'],
        commands: [],
        sessions: [
          {
            id: 's',
            workspace: '/demo',
            displayName: 'Paper harbour',
            generation: 1,
            lifecycle: 'connected',
            interruptions: [],
            state: {
              current: true,
              permissions: { current: true, permissionState: { profileId: ':ask-me' } },
              items: [],
              approvals: [],
              userInputs: [],
              turns: [],
            },
          },
        ],
      };
      const files: Record<string, string> = {
        'src/Welcome.tsx': 'export function Welcome() {\n  return <h1>Welcome aboard</h1>;\n}\n',
        'src/harbour.css': '.welcome {\n  color: #534b9f;\n}\n',
        'test/welcome-screen-with-a-very-long-filename-that-would-challenge-narrow-layouts.spec.ts':
          '// check',
      };
      let transfer = '';
      (window as any).files = files;
      (window as any).__TAURI_INTERNALS__ = {
        invoke: async (c: string, a: any) => {
          if (c === 'connect_supervisor' || a?.operation === 'status') return status;
          if (a?.operation === 'account/status')
            return { managed: true, mode: 'subscription', authenticated: true };
          if (a?.operation === 'presentation/get')
            return {
              revision: 0,
              value: { sessionId: 's', theme: innerWidth === 820 ? 'dark' : 'light' },
            };
          if (c === 'studio_frame') {
            a = a.request;
            if (a.stop) return null;
            const canvas = document.createElement('canvas');
            canvas.width = a.width;
            canvas.height = a.height;
            const ctx = canvas.getContext('2d')!;
            ctx.fillStyle = '#e3efe8';
            ctx.fillRect(0, 0, a.width, a.height);
            ctx.fillStyle = '#294841';
            ctx.font = 'bold 32px system-ui';
            ctx.fillText('Paper harbour', 30, 75);
            ctx.font = '18px system-ui';
            ctx.fillText('Your next voyage starts here.', 30, 112);
            return {
              handle: 'frame',
              width: a.width,
              height: a.height,
              image: canvas.toDataURL('image/jpeg').split(',')[1],
              element: a.point
                ? { tag: 'h1', hint: 'src/Welcome.tsx:2', rect: [25, 36, 280, 54] }
                : undefined,
              issues: a.reload ? [] : [{ label: 'Console error', line: 2 }],
            };
          }
          if (a?.operation === 'studio/runtime') {
            if (a.params.action === 'scripts')
              return { revision: 'one', scripts: [{ name: 'dev', command: 'vite' }] };
            if (a.params.action === 'start') return { handle: 'shell' };
            if (a.params.action === 'read')
              return {
                data: a.params.cursor ? '' : btoa('Listening on http://localhost:3300/\r\n'),
                pid: 88,
                retained: 38,
                cursor: 38,
                exit: null,
              };
            return {};
          }
          if (a?.operation === 'studio/recall')
            return {
              results: [
                { kind: 'Decision', topic: 'Harbour', note: 'Use the accessible shade of violet.' },
              ],
              impact: [],
            };
          if (a?.operation === 'creative/assets') return { paths: [], history: [], revision: 1 };
          if (a?.operation === 'review/list') return { artifacts: [], evidence: [] };
          if (a?.operation === 'workspace/files')
            return { paths: Object.keys(files).filter((f) => f.includes(a.params.query || '')) };
          if (a?.operation === 'studio/edit') {
            const { path, action, text } = a.params;
            if (action === 'open') return { text: files[path], revision: files[path] };
            if (action === 'check') return { revision: files[path] };
            if (action === 'claim') return { lease: 'holder' };
            if (action === 'chunk') transfer += text;
            if (action === 'save') {
              files[path] = transfer;
              transfer = '';
              return { revision: files[path] };
            }
          }
          return {};
        },
      };
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await expect(page.locator('#message')).toBeAttached();
    await page.keyboard.press('Control+k');
    await page.getByRole('button', { name: 'Living Studio' }).click();
    const view = page.getByRole('dialog', { name: 'Living Studio' });
    const button = (name: string) => view.getByRole('button', { name, exact: true });
    await button('src/Welcome.tsx').click();
    await expect(view.locator('.cm-content')).toContainText('Welcome aboard');
    await button('Edit file').click();
    const code = view.locator('.cm-content').first();
    await code.click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
    await page.keyboard.type('// Sample');
    await expect(button('Save')).toBeEnabled();
    await page.keyboard.press('Escape');
    await button('Keep editing').click();
    await button('Save').click();
    await expect(view.getByRole('status')).toContainText('Saved');
    expect(await page.evaluate(() => (window as any).files['src/Welcome.tsx'])).toContain(
      '// Sample',
    );
    if (width === 1440) {
      await code.click();
      await page.keyboard.press('ControlOrMeta+z');
      await expect(button('Save')).toBeEnabled();
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect(button('Save')).toBeDisabled();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowUp' : 'Control+Home');
      await page.keyboard.press('ArrowRight', { delay: 10 });
      for (let i = 0; i < 16; i++) await page.keyboard.press('ArrowRight');
      await button('Inspect code').click();
      await expect(view.getByRole('button', { name: /Definition/ })).toBeVisible();
      await view.getByRole('button', { name: /Definition/ }).click();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
      await page.keyboard.press('Enter');
      await page.keyboard.type('const sample = Math.ab');
      await button('Inspect code').click();
      await button('abs').click();
      await expect(code).toContainText('Math.abs');
      await button('Save').click();
      await expect(button('Save')).toBeDisabled();
    }
    await button('Find a file').click();
    await button('Open beside src/harbour.css').click();
    await expect(view.locator('.cm-content')).toHaveCount(2);
    await expect
      .poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await view.screenshot({ path: info.outputPath('studio.png') });
    const axe = await new AxeBuilder({ page })
      .include('.studio')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
    await button('Terminal').click();
    await view.getByRole('combobox', { name: 'Run in folder' }).selectOption('dev');
    await button('Run script').click();
    await expect(button('Preview localhost:3300')).toBeVisible();
    expect(
      await view.evaluate(
        (el) =>
          el.querySelector('.studio-panes')!.getBoundingClientRect().bottom -
          el.querySelector('.studio-run')!.getBoundingClientRect().top,
      ),
    ).toBeLessThanOrEqual(1);
    await view.screenshot({ path: info.outputPath('run.png') });
    await button('Preview localhost:3300').click();
    await button('Open preview').click();
    await expect(view.getByAltText('Current local preview')).toBeVisible();
    await view.getByRole('combobox', { name: 'Viewport' }).selectOption('Phone');
    await button('Keep before').click();
    await view.getByRole('slider').press('ArrowRight');
    await expect(view.getByRole('slider')).toHaveValue('51');
    await button('End comparison').click();
    await button('Inspect element at pointer or centre').click();
    await expect(button('Open src/Welcome.tsx:2')).toBeVisible();
    await view.screenshot({ path: info.outputPath('preview.png') });
    await button('Recheck').click();
    await expect(view.getByText(/No matching error on reload/)).toBeVisible();
    await button('Close preview').click();
    await button('Terminal').click();
    await button('Stop').click();
    await button('Terminal').click();
    await button('Search project').click();
    await view.getByRole('button', { name: /^Include / }).click();
    await view.getByLabel('Task instruction').fill('Follow that decision');
    await expect(view.locator('.studio-memory pre')).toContainText('accessible shade');
    await view.screenshot({ path: info.outputPath('search.png') });
    await view.getByLabel('Search project and session').fill('another query');
    await expect(view.locator('.studio-memory pre')).toHaveCount(0);
    await button('Close search').click();
    await button('Ask Muse').click();
    await view
      .getByRole('textbox', { name: /Ask about|Hand your/ })
      .fill('Check the fallback colour');
    await button('Add to draft').click();
    await expect(view).not.toBeVisible();
    await expect(page.locator('#message')).toHaveValue(/Check the fallback colour/);
    expect(errors).toEqual([]);
  });
}
