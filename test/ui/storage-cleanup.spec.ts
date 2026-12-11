import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { stat, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { request } from '../../src/client.js';

const exec = promisify(execFile);
test('storage cleanup opens from both shortcuts and removes only the reviewed partial download', async ({
  page,
}) => {
  const root = await mkdtemp(join(tmpdir(), 'lsc-storage-'));
  const directory = join(root, 'state');
  const runtime = join(directory, 'runtime', '1.4.28-R10562.1');
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const partial = join(runtime, 'muse.partial');
  const installed = join(runtime, 'muse' + suffix);
  const env = { ...process.env, SCH_STATE_DIR: directory, SCH_AUTH_MANAGED: '0' };
  const daemon = spawn(resolve('supervisor/target/debug/constellation-supervisor' + suffix), [], {
    env,
    stdio: 'ignore',
  });
  try {
    await expect
      .poll(async () => {
        try {
          return (await request(directory, 'status')).pid;
        } catch {
          return null;
        }
      })
      .toBe(daemon.pid);
    await mkdir(runtime, { recursive: true });
    await writeFile(join(runtime, 'install.lock'), '');
    await writeFile(installed, 'installed fixture');
    await writeFile(partial, Buffer.alloc(4096));
    let finishCleanup: (() => void) | undefined;
    let pauseCleanup = true;
    await page.exposeFunction('cleanupBridge', async (command: string, args: any) => {
      if (command !== 'connect_supervisor' && command !== 'supervisor_request') return null;
      const input =
        command === 'connect_supervisor'
          ? { operation: 'status', params: {}, id: 'connect' }
          : args;
      if (input.operation === 'storage/clean' && pauseCleanup) {
        pauseCleanup = false;
        await new Promise<void>((done) => {
          finishCleanup = done;
        });
      }
      const { stdout } = await exec(
        resolve('src-tauri/target/debug/spatial-constellation-desktop' + suffix),
        ['--bridge-json', JSON.stringify(input)],
        { env, timeout: 35000 },
      ).catch((failure) => {
        if (failure.code === 1 && failure.stdout) return { stdout: failure.stdout };
        throw failure;
      });
      const result = JSON.parse(stdout);
      if (result.error) throw new Error(result.error);
      return result.result;
    });
    await page.addInitScript(() => {
      (window as any).__TAURI_INTERNALS__ = {
        invoke: (command: string, args: any) => (window as any).cleanupBridge(command, args),
      };
    });
    await page.setViewportSize({ width: 520, height: 640 });
    await page.goto('/');
    await page.getByLabel('Workspace menu').click();
    await page.getByRole('button', { name: 'Clean up storage…' }).click();
    const modal = page.getByRole('dialog', { name: 'Clean up storage' });
    await expect(modal).toContainText('4 KB selected');
    await expect(modal.getByRole('checkbox')).toBeChecked();
    await modal.getByRole('checkbox').uncheck();
    await expect(modal.getByRole('button', { name: 'Clean selected' })).toBeDisabled();
    await modal.getByRole('checkbox').check();
    expect(
      (
        await new AxeBuilder({ page })
          .include('.storage-dialog')
          .withTags(['wcag2a', 'wcag2aa'])
          .analyze()
      ).violations,
    ).toEqual([]);
    await modal.screenshot({ path: '.dev/storage-cleanup-narrow.png' });

    await writeFile(partial, Buffer.alloc(8192));
    await modal.getByRole('button', { name: 'Clean selected' }).click();
    await expect(modal.getByRole('button', { name: 'Close dialog' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(modal).toBeVisible();
    await expect.poll(() => Boolean(finishCleanup)).toBe(true);
    finishCleanup?.();
    await expect(modal.getByRole('status')).toContainText('1 skipped');
    await expect(stat(partial)).resolves.toHaveProperty('size', 8192);
    await modal.getByRole('button', { name: 'Done' }).click();

    await page.getByRole('button', { name: 'Open command palette' }).click();
    await page.getByRole('button', { name: 'Clean up storage…' }).click();
    await expect(modal).toContainText('8 KB selected');
    await modal.getByRole('button', { name: 'Clean selected' }).click();
    await expect(modal.getByRole('status')).toContainText('8 KB removed');
    await modal.getByText('View cleanup details').click();
    await expect(modal.getByText('Removed · Interrupted Muse Code download')).toBeVisible();
    await modal.screenshot({ path: '.dev/storage-cleanup-receipt.png' });
    await expect(stat(partial)).rejects.toHaveProperty('code', 'ENOENT');
    await expect(stat(installed)).resolves.toHaveProperty('size', 17);
  } finally {
    if (daemon.exitCode === null && daemon.signalCode === null) {
      const exited = new Promise((done) => daemon.once('exit', done));
      daemon.kill();
      await exited;
    }
    await rm(root, { recursive: true, force: true });
  }
});
