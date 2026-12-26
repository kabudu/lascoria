import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { checkEnd } from './panel-spacing';

for (const width of [1440, 480, 375, 820]) {
  test('Project intelligence ' + width, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 860 });
    await page.addInitScript(() => {
      const sessions = ['Checkout', 'Identity', 'Unrelated'].map((name, i) => ({
        id: 's' + i,
        displayName: name,
        generation: 1,
        workspace: '/repo' + i,
        lifecycle: 'connected',
        interruptions: [],
        projectContext: {
          id: 'p' + i,
          revision: 1,
          name,
          folders: [{ id: 'src', name: 'Source', path: '/repo' + i }],
        },
        state: {
          current: true,
          approvals: [],
          userInputs: [],
          turns: [{ turnId: 't1', terminal: 'completed' }],
          items: [
            {
              kind: 'userMessage',
              turnId: 't1',
              itemId: 'i',
              status: 'completed',
              text: 'Review sign in',
              revision: 1,
            },
          ],
        },
      }));
      const status = {
        version: 'e1:1',
        pid: 1,
        appVersion: '0.19.0',
        features: ['architecture', 'livingWorkspace', 'projectIntelligence'],
        commands: [3, 2, 1].map((n) => ({
          id: 'receipt-' + n,
          operation: 'workspace/run',
          sessionId: 's0',
          status: 'applied',
          params: { command: 'node main.test.ts', folderId: 'src', projectRevision: 1 },
          result: {
            contentUnchanged: true,
            endFilesFingerprint: 'files' + n,
            startedAtMillis: n * 1000,
            completedAtMillis: n * 1000 + 100,
            exitCode: n === 2 ? 0 : 1,
            outcome: n === 2 ? 'passed' : 'failed',
          },
        })),
        sessions,
      };
      const nodes = ['auth/login.ts', 'main.ts', 'main.test.ts'].map((path, i, paths) => ({
        path,
        service: 'Checkout',
        changed: false,
        digest: 'abc',
        links: i ? [{ path: paths[i - 1], line: 2 }] : [],
      }));
      const example = {
        kind: 'Decision',
        digest: 'abc',
        path: 'auth/login.ts',
        note: 'Use OIDC for customer sign-in',
        line: 3,
      };
      const probe = ((window as any).pi = { revision: 1, changed: false, saved: false });
      (window as any).__TAURI_INTERNALS__ = {
        invoke: async (c: string, a: any) => {
          if (c === 'connect_supervisor' || a?.operation === 'status') return status;
          if (a?.operation === 'presentation/get')
            return {
              revision: 0,
              value: {
                theme: innerWidth === 480 || innerWidth === 820 ? 'dark' : 'light',
                sessionId: 's0',
              },
            };
          if (a?.operation === 'review/list') return { artifacts: [], evidence: [] };
          if (a?.operation === 'architecture/source')
            return { path: a.params.path, text: 'a\nb\nc\nd\ne\nf\nreturn identity(user);' };
          if (a?.operation === 'architecture/read')
            return { nodes, partial: false, revisionKey: 'abc' };
          if (a?.operation === 'architecture/memory')
            return { revision: 0, pins: [], decisions: [] };
          if (a?.operation === 'architecture/knowledge') {
            if (a.params.action === 'save') probe.saved = true;
            return { revision: 0, entries: [], disabled: [], hits: [] };
          }
          if (a?.operation === 'workspace/outcome')
            return {
              outcome: {
                revision: probe.revision,
                members:
                  probe.revision === 1
                    ? [
                        { project: 'p0', revision: 1 },
                        { project: 'p1', revision: 1 },
                      ]
                    : [],
              },
            };
          if (a?.operation === 'architecture/intelligence' && a.params.validateOnly) {
            if (probe.revision !== 1) throw Error('Linked projects changed');
            return { authority: 'fixture' };
          }
          if (a?.operation === 'architecture/intelligence')
            return {
              authority: 'fixture',
              results: a.params.scopes.map((s: any) => ({
                key: probe.changed ? 'changed' : 'abc',
                bytes: 4200,
                revision: 0,
                checked: Date.now(),
                nodes,
                partial: false,
                examples: [example],
                warnings: [
                  { reason: 'Source changed', added: ['token.ts'], topic: 'Refresh tokens' },
                ],
                hits: [
                  {
                    id: 'auth',
                    kind: 'Source',
                    line: 7,
                    path: 'auth/login.ts',
                    note:
                      s.sessionId === 's0' ? 'return login(customer);' : 'return identity(user);',
                    matched: 'login',
                  },
                  {
                    id: 'guide',
                    kind: 'Decision',
                    topic: 'Session lifetime',
                    note: 'Rotate sessions every hour.',
                    updated: Date.now(),
                    why: 'Limit risk on shared devices.',
                    rejected: 'Persistent sessions',
                    matches: ['authentication'],
                  },
                ],
              })),
            };
          return {};
        },
      };
    });
    await page.goto('/');
    const draft = page.locator('#message');
    await draft.fill('Original draft');
    await page.getByRole('button', { name: 'Open command palette' }).click();
    await page.getByRole('button', { name: 'Explore architecture', exact: true }).click();
    await page.getByRole('button', { name: 'Explore impact', exact: true }).click();
    const pane = page.locator('.pi');
    await pane.getByText(/Choose scope/).click();
    await expect(pane).not.toContainText('Unrelated');
    await pane.getByRole('button', { name: /Identity/ }).click();
    await pane.getByText(/Choose scope/).click();
    await pane.getByRole('searchbox').fill('Replace the authentication provider');
    await pane.getByRole('button', { name: 'Explore', exact: true }).click();
    await expect(pane.locator('article')).toHaveCount(2);
    await pane.getByRole('button', { name: 'Include auth/login.ts' }).first().click();
    await pane.getByRole('button', { name: 'Remove auth/login.ts' }).first().click();
    await expect(pane.locator('pre')).toHaveCount(0);
    await pane.getByRole('button', { name: 'Include auth/login.ts' }).first().click();
    await expect(pane.locator('pre')).toContainText('login(customer)');
    await expect(pane.locator('pre')).not.toContainText('identity(user)');
    await page.screenshot({ path: info.outputPath('overview.png') });
    const linked = pane.locator('article').last();
    await linked.getByRole('button', { name: 'auth/login.ts:7', exact: true }).click();
    await expect(linked.locator('pre')).toContainText('7  return identity(user)');
    await linked.getByRole('button', { name: 'auth/login.ts:7', exact: true }).click();
    await pane.getByText('Explore connections').first().click();
    await expect(pane.getByRole('button', { name: 'Inspect main.ts' })).toBeVisible();
    await pane.getByRole('button', { name: 'Inspect main.ts' }).click();
    await expect(pane.getByLabel('Simulate changes to').first()).toHaveValue('main.ts');
    await page.screenshot({ path: info.outputPath('map.png') });
    await pane.getByText('Explore connections').first().click();
    await expect(pane.getByText('Simulating a change to main.ts')).toBeVisible();
    await pane.getByRole('button', { name: 'Reset simulation' }).click();
    await pane
      .getByText(/needs? review/)
      .first()
      .click();
    await expect(pane.getByText(/New imports/).first()).toBeVisible();
    await pane.getByText('Checks failing again').click();
    await expect(pane.getByText(/The same check for this test/)).toBeVisible();
    await expect(pane.getByRole('button', { name: 'Review checks' })).toBeEnabled();
    await pane.getByRole('button', { name: /Review draft/ }).click();
    const draftBox = pane.locator('#pi-draft');
    await expect(draftBox).toBeFocused();
    const inset = await draftBox.evaluate((footer) => {
      const dialog = footer.closest('dialog')!;
      return dialog.getBoundingClientRect().bottom - footer.getBoundingClientRect().bottom;
    });
    expect(inset).toBeGreaterThanOrEqual(14);
    await page.screenshot({ path: info.outputPath('draft.png') });
    await checkEnd(page.locator('dialog.architecture-dialog'), 'impact');
    const axe = await new AxeBuilder({ page }).include('.pi').analyze();
    expect(axe.violations.map((v) => [v.id, v.nodes.map((n) => n.target)])).toEqual([]);
    if (width === 1440) {
      await page.evaluate(() => {
        (window as any).pi.changed = true;
      });
      await pane.getByRole('button', { name: 'Add to draft' }).click();
      await expect(pane.getByRole('alert')).toContainText('changed');
      await expect(pane.locator('pre')).toHaveCount(0);
      await pane.getByText(/Review suggestions/).click();
      await pane.getByText('Review decision', { exact: true }).click();
      await pane.getByLabel('Topic').fill('Identity');
      await pane.getByLabel('Reason').fill('Short sessions');
      await pane.getByLabel('Alternatives considered').fill('Passwords');
      await page.screenshot({ path: info.outputPath('review.png') });
      await pane.getByText('Save to memory').click();
      await expect.poll(() => page.evaluate(() => (window as any).pi.saved)).toBe(true);
      await expect(pane.getByText('Saved to project memory.')).toBeVisible();
      await page.evaluate(() => {
        (window as any).pi.revision++;
        window.dispatchEvent(new Event('focus'));
      });
      await expect(pane.locator('article')).toHaveCount(0);
    } else {
      await pane.getByRole('button', { name: 'Add to draft' }).click();
      await expect(draft).toHaveValue(/^Original draft\n\nReplace.*login\(customer\);$/s);
    }
  });
}
