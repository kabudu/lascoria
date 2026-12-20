import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { day, daysBetween, preset, previous } from '../../ui/usageDates';
import { serialize } from '../../ui/usageData';

test('local calendar boundaries and safe exports', () => {
  const old = process.env.TZ;
  try {
    for (const zone of ['America/New_York', 'Asia/Kathmandu', 'Australia/Lord_Howe']) {
      process.env.TZ = zone;
      for (const now of [
        new Date(2024, 1, 29, 12, 35),
        new Date(2024, 2, 10, 12, 35),
        new Date(2024, 10, 3, 12, 35),
      ]) {
        const r = preset('Last 7 days', +now, null);
        expect(daysBetween(r.start, r.end)).toBe(7);
        expect(new Date(previous(r, +now).end).getHours()).toBe(12);
        expect(new Date(r.start).getMinutes()).toBe(0);
      }
    }
  } finally {
    if (old) process.env.TZ = old;
    else delete process.env.TZ;
  }
  expect(serialize([{ turn: '-1+1' } as any], { zone: 'UTC' }, 'csv')).toContain("'-1+1");
});

test('explore usage, select custom dates, inspect outcomes and manage retention', async ({
  page,
}) => {
  const now = Date.now();
  const status = {
    pid: 1,
    version: 'v1',
    features: ['usageHistory'],
    commands: [],
    sessions: ['s1', 's2', 's3'].map((id, i) => ({
      id,
      workspace: '/repo',
      displayName: ['Checkout', 'Review workflow', 'Design examples'][i],
      projectContext:
        i === 2 ? undefined : { id: 'proj', name: 'Storefront', folders: [], revision: 1 },
      generation: 1,
      lifecycle: i === 1 ? 'archived' : 'connected',
      interruptions: [],
      state: {
        current: true,
        approvals: [],
        userInputs: [],
        totalItems: 1,
        turns: [{ turnId: 't1', terminal: 'completed', state: 'settled' }],
        items: [
          ...(id === 's1'
            ? [1, 2].map((k) => ({
                itemId: 'child' + k,
                kind: 'subagent',
                turnId: 't1',
                childSessionId: 's2',
                revision: 1,
                status: 'completed',
                usage: { inputTokens: 999, outputTokens: 1 },
              }))
            : []),
          {
            itemId: 'u1',
            kind: 'userMessage',
            text: 'Review token layout',
            status: 'completed',
            revision: 1,
            turnId: 't1',
          },
        ],
      },
    })),
  };
  let rows = Array.from({ length: 63 }, (_, i) =>
    ['model', 'tool', 'task', 'image', 'video', 'approval', 'retry', 'delegate'].map((kind, j) => ({
      at: day(now, -i - 1) + (kind === 'model' ? 300000 : 43200000) + j,
      kind,
      session: 's' + (1 + (i % 3)),
      project: i % 3 === 2 ? null : 'proj',
      turn: 't1',
      model: 'Muse Ember',
      status: kind === 'tool' && i % 4 === 0 ? 'failed' : 'completed',
      label:
        kind === 'tool'
          ? ['bash', 'edit', 'read', 'grep', 'Check preview'][i % 5]
          : kind === 'model'
            ? null
            : 'Generate',
      prompt: j === 0 ? 1000 * (1 + (i % 7)) : 0,
      output: j === 0 ? 200 + i * 11 : 0,
      read: j === 0 ? 320 : null,
      write: null,
      reasoning: null,
      duration: 200,
    })),
  ).flat();
  let paused = false,
    days = 0;
  let exported = '';
  await page.exposeFunction('usageBridge', async (command: string, args: any) => {
    if (command === 'connect_supervisor' || args?.operation === 'status') return status;
    if (command === 'export_usage') {
      exported = args.contents;
      return true;
    }
    if (args?.operation === 'mission/get')
      return {
        plan: {
          tasks: [
            { spec: { id: 'a', sessionId: 's1', title: 'Build checkout', dependsOn: [] } },
            { spec: { id: 'b', sessionId: 's2', title: 'Audit checkout', dependsOn: ['a'] } },
          ],
        },
        tasks: [{ turnId: 't1' }, { turnId: 't1' }],
      };
    if (args?.operation === 'usage/history') {
      const { action, confirmed } = args.params;
      if (action === 'clear' && confirmed) rows = [];
      if (action === 'pause' || action === 'resume') paused = action === 'pause';
      if (action === 'retention' && confirmed) days = args.params.days;
      return {
        records: JSON.stringify(rows),
        paused,
        days,
        lost: 0,
        first: rows.at(-1)?.at ?? null,
        epoch: 1,
        before: null,
      };
    }
    if (args?.operation === 'presentation/get')
      return { revision: 0, value: { sessionId: 's1', selection: 's1:t1' } };
    if (args?.operation === 'review/list') return { artifacts: [], evidence: [] };
    return {};
  });
  await page.addInitScript(() => {
    (window as any).__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args: any) => (window as any).usageBridge(cmd, args),
    };
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open command palette' }).click();
  await page.getByText('/insights · Usage insights').click();
  const dialog = page.locator('.u-dialog');
  const click = (name: string) => dialog.getByRole('button', { name, exact: true }).click();
  await expect(dialog.locator('.u-total')).toBeVisible();
  const shot = async (name: string) => {
    await expect
      .poll(() => dialog.evaluate((el) => el.scrollWidth - el.clientWidth))
      .toBeLessThanOrEqual(1);
    await page.screenshot({ path: '.dev/usage16-' + name + '.png' });
  };
  for (const [theme, width] of [
    ['light', 1280],
    ['dark', 820],
    ['light', 390],
    ['dark', 390],
    ['light', 820],
    ['dark', 1280],
  ] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate((t) => (document.documentElement.dataset.theme = t), theme);
    const size = width + '-' + theme;
    await shot('overview-' + size);
    await click('Last 30 days');
    await expect(dialog.locator('.u-calendar')).toBeVisible();
    await shot('calendar-' + size);
    await page.keyboard.press('Escape');
    await expect(dialog.locator('.u-calendar')).toBeHidden();
    await click('Efficiency');
    await shot('efficiency-' + size);
    await expect(dialog.locator('.u-heat button')).toHaveCount(30);
    await expect(dialog.locator('.u-heat button').last()).toHaveText(
      String(new Date(now).getDate()),
    );
    await click('Explore');
    await shot('map-' + size);
    await click('History');
    await shot('history-' + size);
    await dialog.evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(dialog).not.toHaveAttribute('data-more', '');
    await expect(dialog.locator('footer button')).toBeInViewport({ ratio: 1 });
    expect(
      await dialog.evaluate(
        (el) =>
          el.getBoundingClientRect().bottom -
          el.querySelector('footer')!.getBoundingClientRect().bottom,
      ),
    ).toBeGreaterThan(24);
    await shot('footer-' + size);
    await dialog.evaluate((el) => (el.scrollTop = 0));
    await click('Overview');
  }
  for (const [width, height] of [
    [390, 480],
    [390, 600],
    [820, 580],
  ]) {
    await page.setViewportSize({ width, height });
    await click('Last 30 days');
    const calendar = dialog.locator('.u-calendar');
    const apply = calendar.getByRole('button', { name: 'Apply dates' });
    await expect(apply).toBeInViewport({ ratio: 1 });
    expect(
      await calendar.evaluate(
        (el) =>
          el.getBoundingClientRect().bottom -
          el.querySelector('.u-primary')!.getBoundingClientRect().bottom,
      ),
    ).toBeGreaterThanOrEqual(14);
    await calendar
      .locator('.u-calendar-content')
      .evaluate((el) => (el.scrollTop = el.scrollHeight));
    await expect(calendar.locator('.u-days button').last()).toBeInViewport({ ratio: 1 });
    await expect(apply).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await click('Efficiency');
  const cells = dialog.locator('.u-heat button');
  await expect(dialog.locator('.u-heat button[tabindex="0"]')).toHaveCount(1);
  await cells.first().press('ArrowDown');
  await expect(cells.nth(7)).toBeFocused();
  await cells.nth(7).press('End');
  await expect(cells.last()).toBeFocused();
  await click('Overview');
  await dialog.locator('.u-bars button').first().press('ArrowRight');
  await expect(dialog.locator('.u-bars button').nth(1)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('button', { name: 'Explore', exact: true })).toBeFocused();
  await click('‹ Back');
  await expect(dialog.getByRole('button', { name: 'Overview', exact: true })).toBeFocused();
  await page.setViewportSize({ width: 1300, height: 980 });
  expect((await new AxeBuilder({ page }).include('.u-dialog').analyze()).violations).toEqual([]);
  await click('Last 30 days');
  await expect(dialog.locator('.u-calendar')).toBeVisible();
  expect((await new AxeBuilder({ page }).include('.u-calendar').analyze()).violations).toEqual([]);
  const first = dialog.locator('.u-days button:enabled').first();
  await first.click();
  await first.press('ArrowRight');
  await page.keyboard.press('Enter');
  await click('Apply dates');
  await expect(dialog.locator('.u-bars button')).toHaveCount(2);
  await click('‹ Back');
  await click('Explore');
  await dialog
    .locator('.u-branch')
    .filter({ hasText: 'Checkout' })
    .locator('div button')
    .first()
    .click();
  await expect(
    dialog.locator('.u-card').filter({ hasText: 'Delegated sessions' }).locator('.u-rank'),
  ).toHaveCount(1);
  await expect(dialog.getByRole('button', { name: /View session activity/ })).toBeVisible();
  await dialog.locator('.u-entry').first().click();
  await expect(dialog.locator('.u-entry[aria-expanded=true]')).toHaveCount(1);
  await click('Needed by · Audit checkout');
  await expect(dialog.getByRole('button', { name: 'Open task on canvas' })).toHaveCount(0);
  await click('Depends on · Build checkout');
  await click('Open task on canvas');
  await expect(dialog).toBeHidden();
  await page.getByRole('button', { name: 'Open command palette' }).click();
  await page.getByText('/insights · Usage insights').click();
  await click('Last 30 days');
  await click('Yesterday');
  await click('Apply dates');
  await dialog.locator('.u-bars button').first().click();
  await click('Overview');
  await expect(dialog.getByLabel('Group by').locator('option')).toHaveCount(1);
  await click('Media');
  await click('Explore');
  await expect(dialog.locator('.u-map')).toHaveCount(0);
  await expect(dialog.getByText(/No media recorded/)).toBeVisible();
  await click('‹ Back');
  await click('‹ Back');
  await click('Tools');
  await expect(dialog.locator('.u-total')).toHaveText('29');
  await click('Media');
  await expect(dialog.locator('.u-total')).toHaveText('58');
  await click('Tokens');
  await dialog.locator('.u-bars button').first().click();
  await expect(dialog.locator('.u-map')).toBeVisible();
  await click('‹ Back');
  await click('History');
  await click('Save JSON');
  await expect.poll(() => JSON.parse(exported).observations.length).toBe(232);
  expect(
    JSON.parse(exported).observations.reduce((sum: number, e: any) => sum + e.prompt + e.output, 0),
  ).toBe(
    rows.filter((e) => e.at >= day(now, -29)).reduce((sum, e) => sum + e.prompt + e.output, 0),
  );
  await click('Save CSV');
  await expect.poll(() => exported.split('\r\n').length).toBe(233);
  await click('Pause collection');
  await click('Resume collection');
  await dialog.getByLabel('Keep history').selectOption('7');
  await click('Save retention');
  await click('Apply retention');
  await click('Clear history…');
  await click('Delete history');
  await expect(dialog.getByText('Usage history cleared.')).toBeVisible();
  await click('Overview');
  await expect(dialog.locator('.u-total')).toHaveText('0');
});
