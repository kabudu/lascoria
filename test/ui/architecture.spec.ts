import AxeBuilder from '@axe-core/playwright';
import { test, expect } from '@playwright/test';
for (const width of [1440, 640, 1024, 480]) {
  test('Architecture draft ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(() => {
      const dense = innerWidth === 1024 || innerWidth === 480;
      let memory: any = { revision: 0, pins: [], decisions: [] };
      const books: any[] = [0, 1].map(() => ({
        revision: 0,
        activityRevision: 0,
        entries: [],
        disabled: [],
        hits: [],
        bytes: 128,
      }));
      const status = {
        pid: 1,
        appVersion: '0.9.1',
        version: 'e1:1',
        features: ['architecture', 'taskWorkspaces', 'livingWorkspace', 'livingStudio'],
        commands: [],
        sessions: [
          {
            id: 's1',
            workspace: '/repo',
            displayName: 'Authentication',
            generation: 1,
            lifecycle: 'connected',
            interruptions: [],
            state: {
              current: true,
              approvals: [],
              userInputs: [],
              turns: [{ turnId: 't1', terminal: 'completed' }],
              items: [
                ...['t1', 't2'].map((turnId) => ({
                  kind: 'userMessage',
                  turnId,
                  itemId: 'p' + turnId,
                  status: 'completed',
                  text: 'Always include a test',
                  revision: 1,
                })),
                {
                  kind: 'agentMessage',
                  status: 'completed',
                  itemId: 'a',
                  revision: 1,
                  turnId: 't1',
                  text: 'See `ui/session.tsx:4`, `ui/session.tsx:999`, `../../escape.ts:2`.',
                },
              ],
            },
          },
        ],
      };
      const probe = ((window as any).architectureProbe = {
        reads: 0,
        status,
        opened: null as unknown,
      });
      (window as any).__TAURI_INTERNALS__ = {
        invoke: async (c: string, a: any) => {
          if (c === 'open_in_editor') {
            probe.opened = a;
            return;
          }
          if (a?.operation === 'studio/edit') {
            if (a.params.path !== 'ui/session.tsx' || a.params.sessionId !== 's1')
              throw Error('Wrong Studio scope');
            return { revision: 'abc', text: 'one\ntwo\nthree\nfour' };
          }
          if (a?.operation === 'architecture/read') probe.reads++;
          if (c === 'connect_supervisor' || a?.operation === 'status') return probe.status;
          if (a?.operation === 'presentation/get')
            return {
              revision: 0,
              value: {
                theme: dense ? 'dark' : 'light',
                sessionId: 's1',
                canvasControlsCollapsed: false,
              },
            };
          if (a?.operation === 'review/list') return { artifacts: [], evidence: [] };
          if (a?.operation === 'architecture/knowledge') {
            const { action, global, revision, ...fields } = a.params;
            if (action === 'save' && (window as any).failSave) throw Error();
            const book = books[Number(global)];
            if (action === 'read' && (window as any).failRefresh && book.entries.length)
              throw Error();
            if (action !== 'read') {
              if (action === 'visit' || action === 'clearActivity') {
                if (fields.activityRevision !== book.activityRevision) throw Error();
                ++book.activityRevision;
              } else {
                if (book.revision !== revision) throw Error();
                ++book.revision;
              }
              if (action === 'save')
                book.entries = [
                  {
                    ...fields,
                    id: 'note1',
                    eligible: true,
                    updated: 1700001000000,
                    session: global ? null : 's1',
                  },
                ];
              if (action === 'visit') {
                if (fields.files || !fields.revisionKey) throw Error();
                book.visit = {
                  at: Date.now(),
                  files: {
                    'auth/login.ts': (window as any).changedFile ? 'changed' : 'login',
                    'ui/session.tsx': 'session',
                  },
                };
                book.activityBytes = 128;
              }
              if (action === 'clearActivity') {
                delete book.visit;
                book.activityBytes = 0;
              }
              if (action === 'dismiss') book.dismissed = [fields.fingerprint];
              if (action === 'forget') book.entries = [];
              if (action === 'settings') book.disabled = fields.disabled;
            }
            return structuredClone(book);
          }
          if (a?.operation === 'architecture/memory') return memory;
          if (a?.operation === 'architecture/save') {
            if ((window as any).conflict) {
              (window as any).conflict = false;
              memory = {
                ...memory,
                revision: memory.revision + 1,
                decisions: [{ path: 'auth/login.ts', note: 'Updated elsewhere' }],
              };
            }
            if (memory.revision !== a.params.revision) throw Error('Conflict');
            memory = {
              revision: memory.revision + 1,
              pins: a.params.pins,
              decisions: a.params.decisions,
            };
            return memory;
          }
          if (a?.operation === 'architecture/source')
            return {
              path: a.params.path,
              text:
                a.params.path === 'auth/login.ts'
                  ? 'export function login(user: User) {\n  return authorize(user);\n}'
                  : "import {login} from '../auth/login';\nlogin(user);",
            };
          if (a?.operation === 'architecture/read')
            return {
              revisionKey: (window as any).changedFile ? 'new' : 'original',
              partial: !!(window as any).changedFile,
              history: [
                { id: 'a'.repeat(40), author: 'Author A', title: 'Refactor login', at: 1700001000 },
                { id: 'b'.repeat(40), author: 'Author B', title: 'Add sessions', at: 1700000000 },
              ],
              commit: a.params.commit,
              validation: { state: a.params.commit ? 'passed' : 'stale' },
              nodes: [
                {
                  path: 'auth/login.ts',
                  digest: (window as any).changedFile ? 'changed' : 'login',
                  changed: true,
                  links: dense ? [{ path: 'core/session.ts', line: 2 }] : [],
                },
                ...(dense
                  ? [
                      { path: 'core/session.ts', changed: false, links: [] },
                      ...Array.from({ length: 7 }, (_, i) => ({
                        path: 'features/accounts/' + i + '-long-name-'.repeat(9) + '.ts',
                        changed: false,
                        links: [{ path: 'auth/login.ts', line: 4 }],
                      })),
                    ]
                  : []),
                {
                  path: 'ui/session.tsx',
                  digest: 'session',
                  lines: 9,
                  changed: false,
                  links: [{ path: 'auth/login.ts', line: 4 }],
                },
              ],
            };
          return {};
        },
      };
    });
    await page.goto('/');
    const button = page.getByRole('button', { name: 'Architecture', exact: true });
    await expect(button).toBeVisible();
    await page.locator('#message').fill('Original draft');
    await button.click();
    await page.getByRole('button', { name: 'Select auth/login.ts' }).click();
    const arch = page.locator('.architecture');
    await expect(arch.getByText('Files changed since check')).toBeVisible();
    const impact = arch.locator('.impact-preview');
    await impact.getByText('Preview change impact').click();
    await expect(impact.getByText(/files in scope/)).toBeVisible();
    if (width === 1440 || width === 640)
      await expect(impact).toContainText('ui/session.tsx:4 → auth/login.ts');
    await impact.getByText('Preview change impact').click();
    const notes = arch.locator('.knowledge');
    await arch.getByLabel('Map overlay').selectOption('Knowledge');
    await expect(arch.getByText('Saved notes unavailable.')).toHaveCount(0);
    await arch.getByLabel('Map overlay').selectOption('Dependencies');
    await notes.getByText('Session memory').click();
    const field = await notes.getByLabel('Find relevant context').boundingBox();
    const submit = await notes.getByRole('button', { name: 'Find', exact: true }).boundingBox();
    expect(submit?.y).toBeCloseTo(field!.y, 0);
    expect(submit?.height).toBe(field?.height);
    await notes.getByText('Review preference').click();
    await expect(notes.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue(
      'Always include a test',
    );
    await notes.getByText('Cancel').click();
    await notes.getByText('Dismiss', { exact: true }).click();
    await expect(notes.getByText('Repeated instruction', { exact: true })).toHaveCount(0);
    if (width === 480 || width === 1440) {
      await notes.getByText('Add note').click();
      await notes.getByLabel('Topic').fill('Retry');
      await notes.getByRole('textbox', { name: 'Note', exact: true }).fill('Keep this draft');
      await page.evaluate(() => {
        (window as any).failSave = true;
      });
      await notes.getByText('Save note').click();
      await expect(notes.getByRole('alert')).toContainText('Could not confirm');
      await expect(notes.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue(
        'Keep this draft',
      );
      await page.evaluate(() => {
        (window as any).failSave = false;
      });
      await notes.getByRole('button', { name: 'Reload memory' }).click();
      await expect(notes.getByRole('textbox', { name: 'Note', exact: true })).toHaveValue(
        'Keep this draft',
      );
      await page.evaluate(() => {
        (window as any).failRefresh = true;
      });
      await notes.getByText('Save note').click();
      await expect(notes.getByRole('alert')).toContainText('Note saved');
      await expect(notes.getByText('Save note')).toHaveCount(0);
      await page.evaluate(() => {
        (window as any).failRefresh = false;
      });
      await notes.getByRole('button', { name: 'Reload memory' }).click();
      await expect(notes.getByText('Keep this draft', { exact: true })).toBeVisible();
    }
    await notes.getByText('Add note').click();
    await notes.getByLabel('Category').selectOption('Decision');
    await notes.getByLabel('Topic').fill('Authentication');
    await notes
      .getByRole('textbox', { name: 'Note', exact: true })
      .fill('Use the system keychain.');
    await notes.getByLabel('Reason').fill('Keep credentials out of the workspace.');
    await notes.getByLabel('Watch a selected file').selectOption('auth/login.ts');
    await notes.getByRole('switch', { name: 'Pin note' }).click();
    await notes.getByText('Save note').click();
    const overlay = arch.getByLabel('Map overlay');
    for (const [view, reason] of [
      ['Knowledge', 'Decision · Authentication'],
      ['Ownership', 'This session'],
      ['Changes', 'Changed here'],
      ['Risk', 'Change needs validation'],
    ]) {
      await overlay.selectOption(view);
      await arch.getByLabel('Trace highlighted file').selectOption('auth/login.ts');
      await expect(arch.locator('.arch-node[data-pivot=true] small')).toHaveText(reason);
      await expect(arch.getByRole('button', { name: 'Select auth/login.ts' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    }
    await arch.locator('.arch-map').evaluate((el) => el.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: info.outputPath('risk.png') });
    await overlay.selectOption('Dependencies');
    await notes.getByText('Include', { exact: true }).click();
    await notes.getByText(/Related work/).click();
    await notes.getByText('Include file').click();
    await expect(notes.getByLabel('Review selected notes')).toHaveValue(/File ui\/session.tsx/);
    await notes
      .locator('details')
      .filter({ hasText: 'Related work' })
      .getByText('Remove from review')
      .click();
    await expect(notes.getByLabel('Review selected notes')).not.toHaveValue(/File ui\/session.tsx/);
    await notes.getByText('Preview Markdown').click();
    await expect(notes.getByLabel('Review selected notes')).toHaveValue(/## Authentication/);

    await notes.getByText('Review draft').scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('notes.png') });
    expect(await notes.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    const auditNotes = await new AxeBuilder({ page })
      .include('.knowledge')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(auditNotes.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
    if (width === 1440) {
      await notes.getByText('Activity timeline').click();
      await notes.getByRole('button', { name: /Decision · Authentication/ }).click();
      await expect(notes.locator('#memory-note1')).toBeFocused();
      await notes.getByRole('button', { name: 'Mark as reviewed' }).click();
      await expect(notes.getByText(/^Reviewed [0-9]/)).toBeVisible();
      await expect(notes.getByText('Since your last visit')).toHaveCount(0);
      await page.evaluate(() => {
        (window as any).changedFile = true;
      });
      await arch.getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect(notes.getByText(/File changed. Check/)).toBeVisible();
      await expect(notes.getByText('Include', { exact: true })).toHaveCount(0);
      await expect(notes.getByRole('button', { name: 'Mark as reviewed' })).toBeEnabled();
      await expect(notes.getByText(/Comparison covers mapped files/)).toBeVisible();
      await notes.getByText('Since your last visit').click();
      await expect(notes.getByText('Changed · auth/login.ts')).toBeVisible();
      await notes.getByText('Session memory').click();
      await notes.getByText('Session memory').click();
      await expect(notes.getByText('Changed · auth/login.ts')).toBeVisible();
      await expect(notes.getByText('Checking memory…')).toHaveCount(0);
      await notes.getByText('Session memory').click();
      await notes.getByText('Session memory').click();
      await expect(notes.getByText('Since your last visit')).toHaveCount(0);
      await notes.getByText('Memory settings').click();
      await notes.getByRole('button', { name: /Clear comparison/ }).click();
      await expect(notes.getByText('Since your last visit')).toHaveCount(0);
      await notes.getByRole('switch', { name: 'Show recent activity' }).click();
      await expect(notes.getByText('Activity timeline')).toHaveCount(0);
      await page.evaluate(() => {
        (window as any).changedFile = false;
      });
      await arch.getByRole('button', { name: 'Refresh', exact: true }).click();
      await expect(notes.getByText('Include', { exact: true })).toBeVisible();
    }
    await notes.getByText('Forget…').click();
    await notes.getByText('Forget note').click();
    await expect(notes.getByText('Authentication', { exact: true })).toHaveCount(0);
    await notes.getByLabel('Scope').selectOption('1');
    await notes.getByText('Add preference').click();
    await notes.getByLabel('Topic').fill('Style');
    await notes.getByRole('textbox', { name: 'Note', exact: true }).fill('Prefer short summaries');
    await expect(notes.getByText('Save note')).toBeDisabled();
    await notes.getByRole('switch', { name: /Share this preference/ }).click();
    await notes.getByText('Save note').click();
    await expect(notes.getByText('Style', { exact: true })).toBeVisible();
    if (width === 640) {
      await notes.getByText('Memory settings').click();
      await notes.getByRole('switch', { name: 'Suggest relevant notes' }).click();
      await notes.getByLabel('Scope').selectOption('0');
      await expect(notes.getByRole('switch', { name: 'Suggest relevant notes' })).toBeDisabled();
      await expect(notes.getByLabel('Find relevant context')).toHaveCount(0);
    }
    await notes.getByText('Session memory').click();
    await arch.getByRole('button', { name: 'Read auth/login.ts' }).click();
    await arch.getByLabel('Compare connected file').selectOption('ui/session.tsx');
    await expect(arch.locator('.source-lines')).toHaveCount(2);
    await arch.getByLabel('Find a symbol').fill('login');
    await expect(arch.getByLabel('Symbol matches').locator('option').nth(1)).toContainText(
      'Possible definition',
    );
    await arch.getByLabel('Symbol matches').selectOption('2');
    await expect(
      arch.getByRole('button', { name: 'Select line 2 in ui/session.tsx' }),
    ).toHaveAttribute('aria-pressed', 'true');
    await page.screenshot({ path: info.outputPath('source.png') });
    expect(
      await page.locator('.architecture-dialog').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    const sourceAudit = await new AxeBuilder({ page })
      .include('.source-desk')
      .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
      .analyze();
    expect(sourceAudit.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
    if (width === 480) {
      await arch.getByLabel('Request for Muse').selectOption('Refactor');
      await arch.getByText('Add selection to draft').click();
      await expect(page.locator('#message')).toHaveValue(
        /Original draft[\s\S]*Refactor[\s\S]*"source":"login\(user\);"/,
      );
      await button.click();
      await page.getByRole('button', { name: 'Select auth/login.ts' }).click();
    } else await arch.getByRole('button', { name: /Back to architecture/ }).click();
    if (width === 1440) {
      await arch.getByRole('button', { name: 'Open auth/login.ts ↗' }).click();
      expect(await page.evaluate(() => (window as any).architectureProbe.opened)).toEqual({
        sessionId: 's1',
        path: 'auth/login.ts',
        editor: 'system',
      });
      const before = await page.evaluate(() => {
        const probe = (window as any).architectureProbe;
        probe.status = { ...probe.status, version: 'e1:2' };
        probe.status.sessions[0].state.totalItems = 2;
        return probe.reads;
      });
      await expect
        .poll(() => page.evaluate(() => (window as any).architectureProbe.reads))
        .toBeGreaterThan(before);
      await expect(arch.getByRole('button', { name: 'Remove auth/login.ts' })).toBeVisible();
    }
    await arch.getByRole('button', { name: 'History', exact: true }).click();
    await expect(arch.getByText('Check passed')).toBeVisible();
    await arch.getByLabel('View commit').selectOption('b'.repeat(40));
    await expect(arch.getByText(/Read only · Author B/)).toBeVisible();
    await expect(arch.getByRole('button', { name: 'Add to draft' })).toHaveCount(0);
    await expect(arch.getByRole('button', { name: 'Review workspace changes' })).toHaveCount(0);
    const rows = arch.locator('.arch-history-files button');
    const first = await rows.first().boundingBox();
    const second = await rows.nth(1).boundingBox();
    expect(first!.width).toBeGreaterThan(200);
    expect(first!.height).toBeLessThan(80);
    expect(second!.y).toBeGreaterThanOrEqual(first!.y + first!.height);
    await page.screenshot({ path: info.outputPath('history.png') });
    await arch.getByRole('button', { name: /Working copy/ }).click();
    await expect(arch.getByRole('button', { name: 'Select auth/login.ts' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    if (width === 1024 || width === 480) {
      await page.screenshot({ path: info.outputPath('architecture.png') });
      await expect(page.locator('.arch-side.side-0 .arch-node')).toHaveCount(3);
      await page.locator('.arch-page').getByText('Next').click();
      await expect(page.locator('.arch-side.side-0 .arch-node')).toHaveCount(3);
      expect(
        await page
          .locator('.architecture-dialog')
          .evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      if (width === 1024) {
        const bounds = await page
          .locator('.arch-scroll')
          .evaluate((el) => [el.scrollWidth - el.clientWidth, el.scrollHeight - el.clientHeight]);
        expect(bounds).toEqual([0, 0]);
      }
      expect(
        await page.locator('.arch-grid aside').evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1);
      if (width === 1024)
        await expect(page.locator('.arch-selection .primary')).toBeInViewport({ ratio: 1 });
      const report = await new AxeBuilder({ page })
        .include('.architecture-dialog')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa'])
        .analyze();
      expect(report.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
      return;
    }
    await page.getByText('Muse references · 1').click();
    await page.getByRole('button', { name: 'Open line 4 in Studio' }).click();
    const studio = page.getByRole('dialog', { name: 'Living Studio' });
    await expect(studio.getByText('Line 4', { exact: true })).toBeVisible();
    await studio.getByRole('button', { name: /Back/ }).click();
    await expect(page.getByRole('button', { name: 'Open line 4 in Studio' })).toBeFocused();
    await page.getByRole('button', { name: 'Trace ui/session.tsx:4' }).click();
    await expect(page.getByRole('button', { name: /Trace .*999|Trace .*escape/ })).toHaveCount(0);
    await page.getByText('Muse references · 1').click();
    await page.getByRole('button', { name: 'Trace auth/login.ts', exact: true }).click();
    await page.getByRole('button', { name: 'Trace ui/session.tsx', exact: true }).click();
    await expect(page.locator('.arch-center')).toContainText('session.tsx');
    if (width > 760) {
      await page.locator('.architecture').getByRole('button', { name: 'Zoom in' }).click();
      await page.locator('.architecture').getByRole('button', { name: 'Reset zoom' }).click();
    }
    await page
      .locator('.architecture')
      .getByRole('button', { name: 'Refresh', exact: true })
      .click();
    await expect(page.getByRole('button', { name: 'Select auth/login.ts' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.locator('.architecture').getByRole('button', { name: 'Files', exact: true }).click();
    await expect(page.locator('.arch-file').first()).toHaveAttribute('aria-pressed', 'true');
    await page.locator('.architecture').getByRole('button', { name: 'Map', exact: true }).click();
    await expect(page.getByText('Possible dependants · 1')).toBeVisible();
    await page.locator('.arch-grid aside summary').filter({ hasText: 'ui/session.tsx' }).click();
    await expect(page.getByText('Line 4 → auth/login.ts')).toBeVisible();
    await page.screenshot({ path: info.outputPath('architecture.png') });
    expect(
      await page.locator('.architecture-dialog').evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBeTruthy();
    const memory = page.locator('.arch-memory');
    await memory.locator('summary').click();
    await memory.getByText('Pin selection').click();
    await memory.getByText('Add decision').click();
    await memory.getByLabel('Decision for auth/login.ts').fill('Keep cookies local');
    await memory.getByText('Save decision').click();
    await expect(memory.getByText('Keep cookies local')).toBeVisible();
    await expect(memory.locator('summary')).toHaveText('Saved context · 1 pinned · 1 decision');
    await page.getByRole('button', { name: 'Close dialog' }).click();
    await button.click();
    await page.locator('.arch-memory summary').click();
    await memory.getByText('Use pinned files').click();
    const prompt = page.locator('.arch-grid aside details').filter({ hasText: 'Review prompt' });
    await prompt.locator('summary').click();
    await expect(prompt).not.toContainText('Keep cookies local');
    await memory.getByText('Include in prompt').click();
    await expect(prompt).toContainText('Keep cookies local');
    if (width === 640) {
      await memory.getByText('Edit decision').click();
      const note = memory.getByLabel('Decision for auth/login.ts');
      await note.fill('Local edit');
      await page.evaluate(() => {
        (window as any).conflict = true;
      });
      await memory.getByText('Save decision').click();
      await expect(memory.getByRole('alert')).toBeVisible();
      await expect(prompt).not.toContainText('Keep cookies local');
      await memory.getByRole('button', { name: 'Reload' }).click();
      await expect(memory.getByText('Updated elsewhere')).toBeVisible();
      await expect(note).toHaveValue('Local edit');
      await memory.getByText('Save decision').click();
      await expect(prompt).not.toContainText('Local edit');
      await memory.getByText('Include in prompt').click();
      await expect(prompt).toContainText('Local edit');
      await memory.getByText('Edit decision').click();
      await memory.getByText('Remove decision').click();
      await expect(memory.locator('summary')).toContainText('0 decisions');
      await expect(prompt).not.toContainText('Local edit');
      await arch.getByRole('button', { name: 'Files', exact: true }).click();
      await page.locator('.arch-file').filter({ hasText: 'ui/session.tsx' }).click();
      await expect(prompt).toContainText('ui/session.tsx');
      await arch.getByRole('button', { name: 'Remove ui/session.tsx' }).click();
      await expect(prompt).not.toContainText('ui/session.tsx');
      await expect(prompt).not.toContainText('Keep cookies local');
    }
    await page.getByRole('button', { name: 'Add to draft', exact: true }).click();
    await expect(page.locator('.architecture-dialog')).not.toBeVisible();
    await expect(page.locator('#message')).toBeFocused();
    await expect(page.locator('#message')).toBeInViewport({ ratio: 0.99 });
    if (width === 1024) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect
        .poll(async () => (await page.locator('.inspector-window').boundingBox())?.x)
        .toBeGreaterThan(950);
      await page.setViewportSize({ width: 820, height: 740 });
      await expect
        .poll(async () => (await page.locator('.inspector-window').boundingBox())?.height)
        .toBeLessThan(450);
      await expect(page.locator('#message')).toBeFocused();
      await expect(page.locator('#message')).toBeInViewport({ ratio: 0.99 });
    }
    await expect(page.locator('#message')).toHaveValue(
      /^Original draft\n\nExplain[\s\S]*auth\/login.ts/,
    );
    if (width === 640) {
      await button.click();
      await page.getByRole('button', { name: 'Select auth/login.ts' }).click();
      await page.getByRole('button', { name: 'Prepare isolated session…' }).click();
      await expect(page.getByLabel('Initial task')).toHaveValue(/auth\/login.ts/);
    }
    if (width === 1440) {
      await button.click();
      await page.getByRole('button', { name: 'Select auth/login.ts' }).click();
      await notes.getByText('Session memory').click();
      await notes.getByText(/Related work/).click();
      await notes.getByText('Include file').click();
      await expect(notes.getByText(/additional tokens/)).toBeVisible();
      await notes.getByText('New session…').click();
      await expect(page.getByLabel('Initial task')).toHaveValue(/File ui\/session.tsx/);
      await page.getByLabel('Initial task').fill('Review the session view.');
      await expect(page.getByLabel('Initial task')).toHaveValue('Review the session view.');
      await expect(page.getByRole('button', { name: 'Start session and send' })).toBeVisible();
      await expect(page.locator('[name=isolated]')).toBeChecked();
      await expect(page.locator('[name=isolated]')).toBeDisabled();
    }
  });
}

test('Architecture handles failed, empty and partial scans without sending a stale draft', async ({
  page,
}) => {
  await page.setViewportSize({ width: 520, height: 720 });
  await page.addInitScript(() => {
    const status = {
      pid: 1,
      version: 'e1:1',
      features: ['architecture'],
      commands: [],
      sessions: [
        {
          id: 's',
          workspace: '/test',
          generation: 1,
          lifecycle: 'connected',
          interruptions: [],
          // A new session may have no projected history yet.
          state: { current: true, approvals: [], userInputs: [] },
        },
      ],
    };
    const mock = ((window as any).mapQA = { scans: 0, finish: undefined as any });
    (window as any).__TAURI_INTERNALS__ = {
      invoke: async (c: string, a: any) => {
        if (c === 'connect_supervisor' || a?.operation === 'status') return status;
        if (a?.operation === 'presentation/get')
          return { revision: 0, value: { sessionId: 's', canvasControlsCollapsed: false } };
        if (a?.operation === 'review/list') return { artifacts: [], evidence: [] };
        if (a?.operation === 'architecture/memory') return { revision: 0, pins: [], decisions: [] };
        if (a?.operation === 'architecture/read') {
          mock.scans++;
          if (mock.scans === 1 || mock.scans === 4) throw Error('unavailable');
          if (mock.scans === 2)
            return new Promise((resolve) => {
              mock.finish = () => resolve({ nodes: [], partial: false });
            });
          return { nodes: [{ path: 'entry.ts', links: [], changed: true }], partial: true };
        }
        return {};
      },
    };
  });
  await page.goto('/');
  await page.locator('#message').fill('Unsent');
  await page.getByRole('button', { name: 'Architecture', exact: true }).click();
  const arch = page.locator('.architecture');
  await expect(arch.getByRole('alert')).toContainText('Couldn’t read');
  const refresh = arch.getByRole('button', { name: 'Refresh', exact: true });
  await refresh.click();
  await expect(arch.getByText('Mapping tracked files…')).toBeVisible();
  await page.evaluate(() => (window as any).mapQA.finish());
  await expect(arch.getByText(/No supported source files/)).toBeVisible();
  await refresh.click();
  await expect(arch.getByText(/Partial map/)).toBeVisible();
  await arch.getByRole('button', { name: 'Select entry.ts' }).click();
  await refresh.click();
  await expect(arch.getByRole('alert')).toContainText('Refresh failed');
  const add = arch.getByRole('button', { name: 'Add to draft' });
  await expect(add).toBeDisabled();
  await refresh.click();
  await expect(add).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(arch).not.toBeVisible();
  await expect(page.locator('#message')).toHaveValue('Unsent');
});
