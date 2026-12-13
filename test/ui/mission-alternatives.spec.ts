import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { request } from '../../src/client.js';
import { provider } from '../../testing/provider.js';

const exec = promisify(execFile);

test('compare two isolated Muse approaches and carry one current result into a mission', async ({
  browser,
}, testInfo) => {
  test.setTimeout(180000);
  const root = await mkdtemp(join(tmpdir(), 'lsc-alternatives-'));
  const directory = join(root, 'state');
  const repo = join(root, 'source');
  const git = (cwd: string, ...args: string[]) =>
    exec('git', ['-C', cwd, ...args]).then(({ stdout }) => stdout.trim());
  await mkdir(repo);
  await git(repo, 'init', '-b', 'main');
  await git(repo, 'config', 'user.name', 'Alternative Fixture');
  await git(repo, 'config', 'user.email', 'alternatives@example.invalid');
  await writeFile(join(repo, 'value.txt'), 'baseline\n');
  await writeFile(
    join(repo, 'check.mjs'),
    "import { readFileSync } from 'node:fs';\nconst ok = readFileSync('value.txt', 'utf8').trim() === 'idempotent';\nconsole.log(ok ? 'Invariant holds' : 'Invariant failed');\nif (!ok) process.exitCode = 1;\n",
  );
  await git(repo, 'add', '.');
  await git(repo, 'commit', '-qm', 'Common baseline');
  const base = await git(repo, 'rev-parse', 'HEAD');
  const model = await provider(root);
  const env = {
    ...process.env,
    ...model.env,
    SCH_STATE_DIR: directory,
    SCH_PROVIDER: 'meta',
    SCH_AUTH_MANAGED: '0',
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CACHE_HOME: join(root, 'cache'),
  };
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const launch = () =>
    spawn(resolve('supervisor/target/debug/constellation-supervisor' + suffix), [], {
      env,
      stdio: 'ignore',
    });
  let daemon = launch();
  const stop = async () => {
    if (daemon.exitCode !== null || daemon.signalCode !== null) return;
    const done = new Promise((done) => daemon.once('exit', done));
    daemon.kill();
    await done;
  };
  const call = (op: string, params: object = {}, id?: string) => request(directory, op, params, id);
  const status = () => call('status');
  const ready = () =>
    expect.poll(async () => (await status().catch(() => ({}))).pid).toBe(daemon.pid);
  const projectId = randomUUID();
  const taskId = randomUUID();
  const upstreamId = randomUUID();
  const project = { projectId, taskId };
  const comparison = () => call('mission/alternativeGet', project);
  const mission = () => call('mission/get', { projectId });
  const state = async (index: number, expected: string) =>
    expect
      .poll(async () => (await comparison()).approaches[index].state, { timeout: 30000 })
      .toBe(expected);
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const originalTask = {
    id: taskId,
    title: 'Make the worker safe to retry',
    brief: 'Find a way to prevent duplicate fulfilment.',
    criteria: 'A retried job fulfils the order once.',
    dependsOn: [upstreamId],
    sessionId: null,
  };
  try {
    await ready();
    await call('project/save', {
      id: projectId,
      expectedRevision: 0,
      name: 'Job runner project',
      folders: [{ id: randomUUID(), name: 'Worker', path: repo }],
    });
    const home = await call('start', {
      projectId,
      projectRevision: 1,
      name: 'Job runner overview',
      isolated: true,
    });
    expect(home.status).toBe('applied');
    await call('mission/save', {
      projectId,
      revision: 0,
      goal: 'Make fulfilment reliable',
      tasks: [
        originalTask,
        {
          id: upstreamId,
          title: 'Define the retry contract',
          brief: 'Summarise the retry contract without changing any files.',
          criteria: 'Describe the observable retry result.',
          dependsOn: [],
          sessionId: home.sessionId,
        },
      ],
    });
    const upstream = { projectId, taskId: upstreamId, sessionId: home.sessionId };
    await call('mission/launch', { ...upstream, revision: (await mission()).plan.revision });
    await expect
      .poll(async () => (await mission()).tasks[1].state, { timeout: 30000 })
      .toBe('readyToAccept');
    const acceptUpstream = async (note: string) => {
      const input = { ...upstream, note, revision: (await mission()).plan.revision };
      const preview = await call('mission/evidencePreview', input);
      await call('mission/accept', { ...input, preview });
    };
    await acceptUpstream('First retry contract.');
    let inFlight = 0;
    let peakComparisons = 0;
    await context.exposeBinding('alternativeBridge', async (_source, command, args) => {
      const input =
        command === 'connect_supervisor'
          ? { operation: 'status', params: {}, id: 'connect' }
          : args;
      const comparing = input?.operation === 'mission/alternativeGet';
      if (comparing) peakComparisons = Math.max(peakComparisons, ++inFlight);
      try {
        const { stdout } = await exec(
          resolve('src-tauri/target/debug/spatial-constellation-desktop' + suffix),
          ['--bridge-json', JSON.stringify(input)],
          { env, timeout: 45000, maxBuffer: 12 * 1024 * 1024 },
        ).catch((error) => {
          if (error.code === 1 && error.stdout) return { stdout: error.stdout };
          throw error;
        });
        const message = JSON.parse(stdout);
        if (message.error) throw Error(message.error);
        return message.result;
      } finally {
        if (comparing) inFlight--;
      }
    });
    await context.addInitScript(() => {
      (window as any).__TAURI_INTERNALS__ = {
        invoke: (command: string, args: any) => (window as any).alternativeBridge(command, args),
      };
    });
    const page = await context.newPage();
    await page.goto('/');
    await page.locator('.session-card').filter({ hasText: 'Job runner overview' }).click();
    await page.getByRole('button', { name: 'Project Mission', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Project Mission' });
    const button = (name: string) => dialog.getByRole('button', { name, exact: true });
    await dialog.getByRole('button', { name: /^Make the worker safe to retry,/ }).click();
    await button('Explore alternatives').click();
    await expect(dialog.getByRole('heading', { name: 'Explore alternatives' })).toBeFocused();
    const longBrief =
      'Evaluate handling duplicate deliveries in the worker. Keep the implementation bounded, and think through a restart immediately after fulfilment. Explain the trade-offs the operator needs to consider before changing the job retry policy.';
    for (const [i, name] of ['Database uniqueness', 'Idempotent worker'].entries()) {
      const fields = dialog.getByRole('group', { name: 'Approach ' + (i + 1) });
      await fields.getByLabel('Name', { exact: true }).fill(name);
      await fields
        .getByLabel('What should Muse try?')
        .fill(i === 1 ? longBrief : 'Evaluate ' + name.toLowerCase() + '.');
    }
    await dialog.getByLabel('Shared check command').fill('node check.mjs');
    await button('Create comparison').click();
    const left = dialog.getByRole('region', { name: 'Database uniqueness' });
    const right = dialog.getByRole('region', { name: 'Idempotent worker' });
    await expect(left).toBeVisible();
    expect((await comparison()).base).toBe(base);

    await left.getByRole('button', { name: 'Open isolated session' }).click();
    await expect(left.getByRole('button', { name: 'Start this approach' })).toBeVisible();
    await writeFile(join(repo, 'source-only.txt'), 'Unsynced project change\n');
    await git(repo, 'add', 'source-only.txt');
    await git(repo, 'commit', '-qm', 'Advance source independently');
    const advanced = await git(repo, 'rev-parse', 'HEAD');
    await right.getByRole('button', { name: 'Open isolated session' }).click();
    await expect(right.getByRole('button', { name: 'Start this approach' })).toBeVisible();
    const started = (await comparison()).approaches;
    const [a, b] = started.map((side: any) => side.sessionId);
    expect(a).not.toBe(b);
    const repeat = await call(
      'mission/alternativeStart',
      { ...project, approach: 0 },
      started[0].startId,
    );
    expect(repeat.sessionId).toBe(a);
    const rows = (await status()).sessions;
    const pathFor = (id: string) => rows.find((r: any) => r.id === id).workspace as string;
    const cwdA = pathFor(a);
    const cwdB = pathFor(b);
    await expect(readFile(join(cwdB, 'source-only.txt'))).rejects.toThrow(/ENOENT/);
    expect(await git(cwdA, 'rev-parse', 'HEAD')).toBe(base);
    expect(await git(cwdB, 'rev-parse', 'HEAD')).toBe(base);
    await expect(
      call('workspace/run', {
        sessionId: a,
        command: 'node check.mjs',
        missionAlternativeCheck: 'spoof',
      }),
    ).rejects.toThrow(/Unsupported check field/);

    await left.getByRole('button', { name: 'Open session', exact: true }).click();
    await expect(dialog).not.toBeVisible();
    await page.getByRole('button', { name: 'Project Mission', exact: true }).click();
    await expect(dialog.getByRole('heading', { name: 'Explore alternatives' })).toBeVisible();
    await left.getByRole('button', { name: 'Start this approach' }).click();
    await state(0, 'prepareCommit');
    await acceptUpstream('Updated retry contract.');
    await button('Refresh comparison').click();
    await right.getByRole('button', { name: 'Start this approach' }).click();
    await state(0, 'upstreamChanged');
    await state(1, 'prepareCommit');
    expect((await comparison()).approaches[0].turnId).toBeTruthy();
    const change = async (cwd: string, text: string) => {
      await writeFile(join(cwd, 'value.txt'), text + '\n');
      await git(cwd, 'add', 'value.txt');
      await git(cwd, 'commit', '-qm', 'Implement ' + text);
    };
    await change(cwdA, 'unique index');
    await change(cwdB, 'non-idempotent prototype');
    await button('Refresh comparison').click();
    await expect(left.getByText('Upstream evidence changed', { exact: true })).toBeVisible();
    await expect(left.getByRole('button', { name: 'Run shared check' })).toHaveCount(0);
    await left.getByRole('button', { name: 'Prepare a fresh Muse turn' }).click();
    await left.getByRole('button', { name: 'Start this approach' }).click();
    await state(0, 'checkRequired');
    await button('Refresh comparison').click();
    await left.getByRole('button', { name: 'Run shared check' }).click();
    await right.getByRole('button', { name: 'Run shared check' }).click();
    await expect(left.getByText('Check failed', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(right.getByText('Check failed', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(
      dialog.getByText('Both checks failed. Revise an approach or leave the decision open.'),
    ).toBeVisible();
    await expect(button('Carry this forward')).toHaveCount(0);
    await change(cwdB, 'idempotent');
    await button('Refresh comparison').click();
    await right.getByRole('button', { name: 'Run shared check' }).click();
    await expect(right.getByText('Check passed', { exact: true })).toBeVisible({ timeout: 20000 });
    await expect(left.getByRole('button', { name: 'Carry this forward' })).toHaveCount(0);
    if (!(await left.getByRole('button', { name: 'Add review note' }).isVisible())) {
      await left.getByText('More actions', { exact: true }).click();
    }
    await left.getByRole('button', { name: 'Add review note' }).click();
    await left
      .getByRole('textbox', { name: 'Review note' })
      .fill('The uniqueness constraint leaves retries unresolved.');
    await left.getByRole('button', { name: 'Save review note' }).click();
    await expect(left.getByRole('textbox', { name: 'Review note' })).toHaveCount(0, {
      timeout: 20_000,
    });
    await expect(left.locator('summary').filter({ hasText: /^Review note$/ })).toBeVisible();

    const first = await comparison();
    expect(first.approaches[0].review.note).toContain('leaves retries unresolved');
    await stop();
    daemon = launch();
    await ready();
    const recovered = await comparison();
    expect(recovered.approaches.map((s: any) => s.proof)).toEqual(
      first.approaches.map((s: any) => s.proof),
    );
    await dialog.getByText('Criteria and check', { exact: true }).click();
    await button('Edit shared criteria').click();
    await dialog
      .getByLabel('Shared acceptance criteria')
      .fill('A retry fulfils the order once, even after a worker restart.');
    await button('Save shared criteria').click();
    await expect(button('Carry this forward')).toHaveCount(0);
    await expect(left.getByText('Needs a check', { exact: true })).toBeVisible({ timeout: 20000 });
    await left.getByRole('button', { name: 'Run shared check' }).click();
    await right.getByRole('button', { name: 'Run shared check' }).click();
    await expect(right.getByRole('button', { name: 'Carry this forward' })).toBeVisible({
      timeout: 20000,
    });

    await dialog.getByText('Criteria and check', { exact: true }).click();
    await page.setViewportSize({ width: 820, height: 680 });
    await dialog.evaluate((element) => (element.scrollTop = 0));
    await expect(right.getByRole('button', { name: 'Carry this forward' })).toBeInViewport({
      ratio: 1,
    });
    await expect(right.getByText(longBrief, { exact: true })).toBeHidden();
    await right.getByText('Approach brief', { exact: true }).click();
    await expect(right.getByText(longBrief, { exact: true })).toBeVisible();
    await right.getByText('Approach brief', { exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 900 });

    const compared = await comparison();
    const choice = {
      ...project,
      revision: compared.revision,
      approach: 1,
      sessionId: b,
      proofs: compared.approaches.map((s: any) => s.proof),
      reason: 'Retries stay safe even after a restart.',
    };
    await writeFile(join(cwdB, 'unreviewed.txt'), 'New uncommitted change\n');
    await expect(call('mission/alternativeChoose', choice)).rejects.toThrow(/evidence changed/i);
    await rm(join(cwdB, 'unreviewed.txt'));
    await expect(
      call('mission/alternativeChoose', { ...choice, approach: 0, sessionId: a }),
    ).rejects.toThrow(/passing shared check/i);
    await button('Refresh comparison').click();
    await right.getByRole('button', { name: 'Carry this forward' }).click();
    await expect(
      dialog.getByRole('heading', { name: 'Carry forward Idempotent worker' }),
    ).toBeFocused();
    await dialog.getByLabel('Why this approach?').fill(choice.reason);
    await button('Record decision').click();
    await expect(
      dialog.getByRole('heading', { name: 'Idempotent worker carried forward' }),
    ).toBeVisible();
    const after = await mission();
    expect(after.tasks[0].state).toBe('accepted');
    expect(after.plan.tasks[0].spec.sessionId).toBe(b);
    expect(await git(repo, 'rev-parse', 'HEAD')).toBe(advanced);
    expect(await git(repo, 'status', '--porcelain')).toBe('');
    expect((await readFile(join(repo, 'value.txt'), 'utf8')).trim()).toBe('baseline');
    expect(await git(cwdA, 'rev-parse', 'HEAD')).toBe(compared.approaches[0].proof.head);
    expect(await git(cwdB, 'rev-parse', 'HEAD')).toBe(compared.approaches[1].proof.head);
    await expect(call('workspace/push', { sessionId: b })).rejects.toThrow(/mission integration/i);
    await expect(call('workspace/pullRequest', { sessionId: a })).rejects.toThrow(
      /mission integration/i,
    );
    await call('resume', { sessionId: b });
    const integration = await call('start', {
      projectId,
      projectRevision: 1,
      name: 'Integration rehearsal',
      isolated: true,
    });
    const scope = { projectId, sessionId: integration.sessionId, revision: after.plan.revision };
    const preview = await call('mission/integrationPreview', { ...scope, taskIds: [taskId] });
    expect(preview.sources.map((source: any) => source.head)).toEqual([
      compared.approaches[1].proof.head,
    ]);
    await call('mission/assemble', { ...scope, taskIds: [taskId], preview });
    const integrated = (await status()).sessions.find((r: any) => r.id === integration.sessionId);
    expect((await readFile(join(integrated.workspace, 'value.txt'), 'utf8')).trim()).toBe(
      'idempotent',
    );
    expect((await readFile(join(cwdA, 'value.txt'), 'utf8')).trim()).toBe('unique index');

    const expectLayout = async (width: number, height: number) => {
      await page.setViewportSize({ width, height });
      const bounds = await dialog.evaluate((e) => ({
        fits: e.scrollWidth <= e.clientWidth + 1,
        sideBySide: [...e.querySelectorAll('.alternative-grid > section')].every(
          (card, i, all) =>
            i === 0 ||
            Math.abs(card.getBoundingClientRect().top - all[0].getBoundingClientRect().top) < 2,
        ),
      }));
      expect(bounds).toEqual({ fits: true, sideBySide: width > 560 });
      const axe = await new AxeBuilder({ page })
        .include('.mission-alternatives')
        .withTags(['wcag2a', 'wcag2aa'])
        .analyze();
      expect(axe.violations).toEqual([]);
    };
    expect(peakComparisons).toBe(1);
    await expectLayout(1440, 900);
    await page.screenshot({ path: testInfo.outputPath('alternatives-wide.png') });
    await page.locator('html').evaluate((el) => el.setAttribute('data-theme', 'dark'));
    await expectLayout(680, 740);
    await expect(dialog.getByRole('button', { name: 'Close dialog' })).toBeInViewport();
    await page.screenshot({ path: testInfo.outputPath('alternatives-narrow.png') });
    await expectLayout(430, 740);
    await button('← Mission plan').click();
    await expect(button('View alternatives')).toBeFocused();
    await expect(dialog.getByText('Evidence accepted', { exact: true }).last()).toBeVisible();
  } finally {
    await context.close();
    await stop();
    await model.close();
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
