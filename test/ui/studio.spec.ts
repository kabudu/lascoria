import { checkEnd } from './panel-spacing';
import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
for (const width of [1440, 820, 390, 1920, 720, 2560]) {
  test('Studio edit, split and return ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: width === 720 ? 450 : width < 900 ? 760 : 950 });
    // 720x450 CSS pixels models the layout of a 1440x900 window at 200% zoom.
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      const status = {
        pid: 1,
        version: 'e1:1',
        features: ['livingStudio', 'accounts', 'taskWorkspaces', 'attachments'],
        commands: [],
        sessions: [
          {
            id: 's',
            workspace: innerWidth === 1440 ? 'C:\\Demo' : '/demo',
            displayName: 'Paper harbour',
            generation: 1,
            lifecycle: 'connected',
            interruptions: [],
            state: {
              current: true,
              permissions: { current: true, permissionState: { profileId: ':ask-me' } },
              items:
                innerWidth === 1440
                  ? [
                      {
                        id: 'suggestion',
                        itemId: 'suggestion',
                        kind: 'agentMessage',
                        status: 'completed',
                        text: JSON.stringify({
                          path: 'src/Welcome.tsx',
                          revision:
                            'export function Welcome() {\n  return <h1>Welcome aboard</h1>;\n}\n',
                          before: 'Welcome aboard',
                          after: 'Welcome back',
                        }),
                      },
                    ]
                  : [],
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
            if ((window as any).changedFrame) ctx.fillRect(0, 0, 64, 64);
            ctx.font = '18px system-ui';
            ctx.fillText('Your next voyage starts here.', 30, 112);
            return {
              handle: 'frame',
              requests: [
                {
                  id: 2,
                  port: 3300,
                  type: 'Fetch',
                  method: 'GET',
                  status: 503,
                  ms: 29,
                  source: 'src/Welcome.tsx',
                  line: 2,
                },
              ],
              check: a.expected === 'Paper harbour',
              width: a.width,
              height: a.height,
              image: canvas.toDataURL('image/jpeg').split(',')[1],
              element: a.point
                ? { tag: 'h1', hint: 'src/Welcome.tsx:2', rect: [25, 36, 280, 54] }
                : undefined,
              issues: a.reload ? [] : [{ label: 'Console error', line: 2 }],
            };
          }
          if (a?.operation === 'attachment/list')
            return {
              attachments: [],
              limits: { imageBytes: 5242880, perTurn: 4, perSession: 8, chunkBase64: 45056 },
            };
          if (a?.operation === 'attachment/finish')
            return {
              id: a.params.attachmentId,
              name: 'studio-preview.jpg',
              bytes: 8192,
              kind: 'image',
            };
          if (a?.operation === 'studio/runtime') {
            if (a.params.action === 'testRevision') return { revision: 'test-v1' };
            if (a.params.action === 'discover')
              return { tests: ['src/checkout.test.js'], databases: ['checkout.db'] };
            if (a.params.action === 'resources')
              return {
                processes: 2,
                nodes: [
                  { pid: 88, name: 'npm', residentBytes: 44040192, cpuMillis: 350 },
                  { pid: 90, parent: 88, name: 'node', residentBytes: 69206016, cpuMillis: 1250 },
                ],
              };
            if (a.params.action === 'database' && a.params.table === 'unavailable')
              throw new Error('Table unavailable');
            if (a.params.action === 'database')
              return {
                tables: ['orders', 'unavailable'],
                columns: ['id', 'total', 'status'],
                rows: [
                  ['1', '21', 'Pending'],
                  ['2', '44', 'Complete'],
                ],
              };
            if (a.params.action === 'scripts')
              return { revision: 'one', scripts: [{ name: 'dev', command: 'vite' }] };
            if (a.params.action === 'start') return { handle: 'shell' };
            if (a.params.action === 'read') {
              if (innerWidth === 1440 && !(window as any).failedRead) {
                (window as any).failedRead = true;
                throw Error('Session request queue full');
              }
              return {
                data: a.params.cursor
                  ? ''
                  : btoa(
                      '{"level":"error","message":"Checkout unavailable","file":"src/Welcome.tsx","line":2,"secret":"private"}\r\n' +
                        'Listening on http://localhost:3300/\r\n' +
                        (innerWidth === 1440 ? 'c:\\demo\\' : '') +
                        'src\\Welcome.tsx:2\r\n',
                    ),
                pid: 88,
                retained: 38,
                cursor: 38,
                exit: null,
              };
            }
            if (a.params.action === 'stop' && innerWidth === 1440)
              throw Error('This terminal has closed');
            return {};
          }
          if (a?.operation === 'studio/recall')
            return {
              results: [
                { kind: 'Decision', topic: 'Harbour', note: 'Use the accessible shade of violet.' },
              ],
              impact: [],
            };
          if (a?.operation === 'architecture/read')
            return {
              nodes: [
                { path: 'src/Welcome.tsx', links: [] },
                { path: 'welcome.test.ts', links: [{ path: 'src/Welcome.tsx', line: 5 }] },
              ],
            };
          if (a?.operation === 'creative/job')
            return {
              id: 'receipt1',
              state: 'complete',
              path: 'images/one.png',
              brief: 'Paint the harbour',
            };
          if (a?.operation === 'creative/assets') {
            const asset = { path: 'images/one.png', digest: '123', mime: 'image/png', revision: 1 };
            if (a.params.path === 'images/clip.mp4')
              return {
                ...asset,
                path: a.params.path,
                mime: 'video/mp4',
                data: btoa('synthetic clip'),
              };
            if (a.params.action === 'preview')
              return {
                ...asset,
                path: a.params.path,
                data: document.createElement('canvas').toDataURL().split(',')[1],
              };
            return {
              paths: [asset.path, 'images/two.png', 'images/clip.mp4'],
              history: [
                {
                  asset,
                  action: 'approve',
                  note: 'Approved violet',
                  at: innerWidth === 820 ? undefined : Date.UTC(2026, 10, 20, 12),
                },
              ],
              revision: 1,
            };
          }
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
    expect(
      await page.evaluate(() =>
        performance.getEntriesByType('resource').some((r) => r.name.includes('/studio/Studio.tsx')),
      ),
    ).toBe(false);
    await page.keyboard.press('Control+k');
    await page.getByRole('button', { name: 'Living Studio' }).click();
    const view = page.getByRole('dialog', { name: 'Living Studio' });
    const button = (name: string) => view.getByRole('button', { name, exact: true });
    const capture = async (name: string) => {
      await expect(view.locator('.studio-bar')).toBeInViewport({ ratio: 0.99 });
      expect(await view.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await view.screenshot({ path: info.outputPath(name + '.png') });
    };
    const find = view.getByLabel('Find a project file');
    await expect(button('src/Welcome.tsx')).toBeVisible();
    await capture('files');
    await find.fill('file-that-cannot-exist');
    await page.keyboard.press('Enter');
    await expect(view.getByText(/No matching files/)).toBeVisible();
    await capture('empty');
    await find.fill('');
    await button('src/Welcome.tsx').click();
    await expect(view.locator('.cm-content')).toContainText('Welcome aboard');
    await button('Edit file').click();
    const code = view.locator('.cm-content').first();
    if (width === 1440) {
      await view.getByText('Suggested edit from Muse · Review').click();
      await view.getByLabel('Replacement').fill('Welcome again');
      await capture('proposal');
      await button('Apply to editor').click();
      await expect(code).toContainText('Welcome again');
      await page.keyboard.press('ControlOrMeta+z');
      await expect(code).toContainText('Welcome aboard');
      await view.getByText('Suggested edit from Muse · Review').click();
      await button('Reject').click();
      await expect(view.getByText('Suggested edit from Muse · Review')).toHaveCount(0);
    }
    await code.click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
    await page.keyboard.type('// Sample');
    await expect(button('Save')).toBeEnabled();
    if (width === 720) {
      await button('Ask Muse').click();
      await capture('ask-dirty');
      await expect(view.locator('.studio-ask textarea')).toBeInViewport({ ratio: 0.99 });
      await button('Ask Muse').click();
    }
    await page.keyboard.press('Escape');
    await expect(button('Keep editing')).toBeFocused();
    await capture('discard');
    await page.keyboard.press('Control+k');
    await expect(button('Keep editing')).toBeFocused();
    await expect(page.getByRole('dialog', { name: 'Command palette' })).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(button('Discard and close')).toBeFocused();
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
      await expect(button('abs')).toBeVisible();
      await capture('inspect');
      await button('abs').click();
      await expect(code).toContainText('Math.abs');
      await button('Save').click();
      await expect(button('Save')).toBeDisabled();
      await code.click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type('// local change');
      await expect(button('Save')).toBeEnabled();
      await page.evaluate(() => {
        (window as any).files['src/Welcome.tsx'] += '// external change';
        window.dispatchEvent(new Event('focus'));
      });
      await view.getByText('File changed on disk · Review').click();
      await expect(button('Save')).toBeDisabled();
      await capture('changed');
      await button('Replace disk version on next save').click();
      expect(await page.evaluate(() => (window as any).files['src/Welcome.tsx'])).toContain(
        '// external change',
      );
      await button('Save and replace').click();
      await expect(button('Save')).toBeDisabled();
      expect(await page.evaluate(() => (window as any).files['src/Welcome.tsx'])).toContain(
        '// local change',
      );
    }
    await button('Impact').click();
    await expect(button('Test · welcome.test.ts:5')).toBeVisible();
    await capture('impact');
    await button('Close impact').click();
    await button('Find a file').click();
    await button('Open beside src/harbour.css').click();
    await expect(view.locator('.cm-content')).toHaveCount(2);
    await expect
      .poll(() => view.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await expect(button('Ask Muse')).toBeInViewport({ ratio: 0.99 });
    await capture('studio');
    const axe = await new AxeBuilder({ page })
      .include('.studio')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
    await button('Terminal').click();
    await expect(button('Start shell')).toBeVisible();
    await capture('launcher');
    await button('Runtime').click();
    await capture('environment');
    await button('Tests').click();
    await expect(button('Run with coverage')).toBeVisible();
    await capture('tests');
    await button('Data').click();
    await button('View tables').click();
    await view.getByRole('combobox', { name: 'Table', exact: true }).selectOption('unavailable');
    await button('View tables').click();
    await view.getByRole('combobox', { name: 'Table', exact: true }).selectOption('orders');
    await expect(view.getByRole('cell', { name: 'Pending' })).toBeVisible();
    await capture('data');
    await button('Runtime').click();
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
    await expect(button('Stop')).toBeInViewport({ ratio: 0.99 });
    await expect(button('Preview localhost:3300')).toBeInViewport({ ratio: 0.99 });
    await checkEnd(view.locator('.studio-run'), 'run-end');
    await capture('run');
    const warnings = view.locator('.runtime-log');
    await warnings.locator('summary').click();
    await expect(warnings).toContainText('Checkout unavailable');
    await expect(warnings).not.toContainText('private');
    await expect(warnings.getByRole('button')).toHaveText('Open src/Welcome.tsx:2');
    await warnings.locator('summary').click();
    await button('Resources').click();
    await expect(view.getByText('PID 90')).toBeVisible();
    await capture('resources');
    await button('Resources').click();
    await expect(button('src/Welcome.tsx:2')).toBeVisible();
    if (width === 1440) {
      await button('Stop').click();
      await expect(button('Run script')).toBeVisible();
      await button('Run script').click();
    }
    await button('Preview localhost:3300').click();
    await button('Open preview').click();
    await expect(view.getByAltText('Current local preview')).toBeVisible();
    await view.getByRole('combobox', { name: 'Viewport' }).selectOption('Phone');
    // Selection starts an asynchronous preview capture. Compare the fitted and
    // enlarged widths of the same frame, even when the desktop capture is slow.
    await expect(view.getByText(/390 × 844 · Live/)).toBeVisible();
    const frame = view.locator('.studio-frame');
    const fit = (await frame.boundingBox())!.width;
    await button('Enlarge preview').click();
    expect((await frame.boundingBox())!.width).toBeGreaterThan(fit);
    await button('Fit preview').click();
    await button('Compare changes').click();
    await view.getByRole('slider').press('ArrowRight');
    await expect(view.getByRole('slider')).toHaveValue('51');
    const labelClearance = await view.getByRole('slider').evaluate((input) => {
      const label = document.createRange();
      label.selectNodeContents(input.parentElement!.firstChild!);
      const style = getComputedStyle(input);
      return (
        input.getBoundingClientRect().top -
        label.getBoundingClientRect().bottom -
        parseFloat(style.outlineWidth) -
        parseFloat(style.outlineOffset)
      );
    });
    expect(labelClearance).toBeGreaterThanOrEqual(7);
    await expect(view.getByText(/No visible pixel changes/)).toBeVisible();
    await capture('comparison');
    if (width === 1440) {
      await page.evaluate(() => {
        (window as any).changedFrame = true;
      });
      await expect(view.getByText(/pixels changed/)).toBeVisible();
    }
    await view.getByText('Local requests (1)').click();
    await button('Failures only').click();
    await expect(button('Open caller src/Welcome.tsx:2')).toBeVisible();
    await capture('requests');
    await button('End comparison').click();
    await button('Inspect element at pointer or centre').click();
    await expect(button('Open src/Welcome.tsx:2')).toBeVisible();
    await capture('preview');
    await checkEnd(view.locator('.studio-preview'), 'preview-end');
    if ([1440, 820, 390, 720].includes(width)) {
      await view.getByText('Try project assets').click();
      const select = view.getByLabel('Preview asset');
      await select.selectOption('images/clip.mp4');
      await expect(view.locator('video')).toHaveAttribute('src', /^blob:/);
      await expect(view.locator('video')).toBeInViewport({ ratio: 0.99 });
      const clip = await view.locator('video').getAttribute('src');
      await select.selectOption('images/two.png');
      expect(
        await page.evaluate(
          async (src) =>
            fetch(src!).then(
              () => true,
              () => false,
            ),
          clip,
        ),
      ).toBe(false);
      await expect(view.getByAltText('Asset placement preview')).toBeVisible();
      await expect(button('Insert copy')).toHaveCount(0);
      await select.selectOption('images/one.png');
      await expect(button('Insert copy')).toBeEnabled();
      const approval = view.locator('summary').filter({ hasText: 'Approval details' });
      if (width === 820) await expect(approval.locator('time')).toHaveCount(0);
      else await expect(approval.locator('time')).toContainText('2026');
      await approval.click();
      await expect(view).not.toContainText('Invalid Date');
      await expect(view.getByText(/Paint the harbour/)).toBeInViewport({ ratio: 0.99 });
      await expect(button('Insert copy')).toBeInViewport({ ratio: 0.99 });
      if (width === 720) await expect(select).toBeInViewport({ ratio: 0.99 });
      await capture('assets');
    }
    await button('Recheck').click();
    await expect(view.getByText(/No matching error on reload/)).toBeVisible();
    await view.getByText('Check for text on reload').click();
    await view.getByLabel('Expected page text').fill('Paper harbour');
    await button('Reload and check').click();
    await expect(view.getByText('Expected text found on reload.')).toBeVisible();
    await view.getByText('Check for text on reload').click();
    await button('Recheck').click();
    await expect(view.getByText('No earlier error to check')).toBeVisible();
    if (width === 820) {
      await view.getByText('Ask Muse about this view').click();
      await view.getByLabel('Investigation request').fill('Check this view');
      await button('Include screenshot').click();
      await button('Add to draft').click();
      await expect(page.locator('#message')).toHaveValue(/Check this view/);
      await expect(page.getByText('studio-preview.jpg', { exact: true }).first()).toBeVisible();
      await page.keyboard.press('Control+k');
      await page.getByRole('button', { name: 'Living Studio' }).click();
      await expect(view.getByLabel('Local preview address')).toHaveValue('http://localhost:3300');
    }
    await button('Close preview').click();
    await button('Terminal').click();
    await button('Restart').click();
    await expect(button('Preview localhost:3300')).toBeVisible();
    await button('Stop').click();
    await button('Terminal').click();
    await button('Search project').click();
    await expect(view.locator('.studio-memory')).not.toContainText(/mnemara|sqlite|supervisor/i);
    await view.getByRole('button', { name: /^Include / }).click();
    await view.getByLabel('Task instruction').fill('Follow that decision');
    await expect(view.locator('.studio-memory pre')).toContainText('accessible shade');
    await expect(button('Add to draft')).toBeInViewport({ ratio: 0.99 });
    await expect(view.getByLabel('Task instruction')).toBeInViewport({ ratio: 0.99 });
    await capture('search');
    await checkEnd(view.locator('.studio-memory'), 'search-end');
    if (width === 720) {
      await expect(view.getByLabel('Context size')).toBeHidden();
      await button('Context & preview').click();
      await expect(view.getByLabel('Context size')).toBeFocused();
      await expect(view.locator('.studio-memory pre')).toBeInViewport();
      await capture('review');
      await button('Edit instruction').click();
      await expect(view.getByLabel('Task instruction')).toBeFocused();
      await expect(view.getByLabel('Context size')).toBeHidden();
      await expect(view.getByLabel('Task instruction')).toHaveValue('Follow that decision');
    }
    if (width === 1920) {
      await view.getByText('Preview draft').click();
      const outgoing = await view.locator('.studio-memory pre').innerText();
      await button('Add to draft').click();
      await expect(page.locator('#message')).toHaveValue(outgoing);
      await page.evaluate(() => {
        (window as any).files['src/harbour.css'] += '/* changed */';
      });
      await page.keyboard.press('Control+k');
      await page.getByRole('button', { name: 'Living Studio' }).click();
      await expect(view.locator('.cm-content')).toHaveCount(2);
      await expect(view.getByText(/Changed since your last visit/)).toContainText('harbour.css');
      await button('Search project').click();
    }
    await view.getByLabel('Search project and session').fill('another query');
    await expect(view.locator('.studio-memory pre')).toHaveCount(0);
    await button('Close search').click();
    await button('Ask Muse').click();
    await view
      .getByRole('textbox', { name: /Ask about|Hand your/ })
      .fill('Check the fallback colour');
    if (width >= 720) {
      const field = await view.locator('.studio-ask textarea').boundingBox();
      const action = await button('Add to draft').boundingBox();
      expect(Math.abs(field!.y + field!.height - action!.y - action!.height)).toBeLessThan(2);
    }
    await capture('ask');
    await page.keyboard.press('Control+p');
    await expect(find).toBeVisible();
    await expect(view.locator('.studio-ask')).toBeHidden();
    await button('Find a file').click();
    await expect(view.locator('.studio-ask textarea')).toHaveValue('Check the fallback colour');
    await checkEnd(view.locator('.studio-ask'), 'ask-end');
    await button('Add to draft').click();
    await expect(view).not.toBeVisible();
    await expect(page.locator('#message')).toHaveValue(/Check the fallback colour/);
    expect(errors).toEqual([]);
  });
}
