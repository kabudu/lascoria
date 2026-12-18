// Only used on disposable hosted Windows runners with the controlled provider.
// The release binary attaches to the existing isolated fixture supervisor.
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { copyFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function attach(app, profile) {
  for (let i = 0; i < 150; i++) {
    assert.equal(app.exitCode, null, 'Desktop exited before WebView2 started');
    for (const folder of [profile, join(profile, 'EBWebView')]) {
      const file = await readFile(join(folder, 'DevToolsActivePort'), 'utf8').catch(() => '');
      const [port, path] = file.trim().split(/\r?\n/);
      if (/^\d+$/.test(port) && /^\/devtools\/browser\/[0-9a-f-]+$/i.test(path)) {
        return chromium.connectOverCDP('ws://127.0.0.1:' + port + path, { timeout: 10000 });
      }
    }
    await delay(200);
  }
  throw new Error('WebView2 did not create its temporary debugging endpoint');
}

export async function checkStudio(installed, directory) {
  const output = join(process.env.RUNNER_TEMP, 'studio-visual');
  const profile = join(directory, 'qa-profile');
  await mkdir(output, { recursive: true });
  await mkdir(profile);
  const exe = join(installed, 'Lascoria.exe');
  await copyFile('src-tauri/target/release/spatial-constellation-desktop.exe', exe);
  const app = spawn(exe, [], {
    stdio: 'ignore',
    env: {
      ...Object.fromEntries(
        Object.entries(process.env).filter(([name]) =>
          /^(appdata|comspec|homedrive|homepath|localappdata|path|pathext|programdata|programfiles.*|systemdrive|systemroot|temp|tmp|userprofile|username|windir)$/i.test(
            name,
          ),
        ),
      ),
      SCH_STATE_DIR: directory,
      WEBVIEW2_USER_DATA_FOLDER: profile,
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:
        '--remote-debugging-address=127.0.0.1 --remote-debugging-port=0',
    },
  });
  const exit = new Promise((resolve) => app.once('exit', resolve));
  let browser;
  try {
    browser = await attach(app, profile);
    const current = () =>
      browser
        .contexts()
        .flatMap((c) => c.pages())
        .find((p) => /^https?:\/\/tauri\.localhost\//.test(p.url()));
    await expect.poll(() => !!current(), { timeout: 15000 }).toBe(true);
    const page = current();
    page.setDefaultTimeout(12000);
    await page
      .getByLabel('Session controls for Studio harbour', { exact: true })
      .waitFor({ state: 'attached' });
    await page.keyboard.press('Control+k');
    await page.getByRole('button', { name: 'Living Studio', exact: true }).click();
    const studio = page.getByRole('dialog', { name: 'Living Studio' });
    const button = (name) => studio.getByRole('button', { name, exact: true });
    await button('shared.ts').click();
    await expect(studio.locator('.cm-content')).toContainText('Paper harbour');
    async function capture(name) {
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await expect(studio.locator('.studio-bar')).toBeInViewport({ ratio: 0.99 });
      assert.ok(await studio.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      await studio.screenshot({ path: join(output, name + '.png'), animations: 'disabled' });
    }
    await capture('editor');
    await button('Search project').click();
    await studio
      .getByRole('button', { name: /^Include / })
      .first()
      .click();
    await studio.getByLabel('Task instruction').fill('Check the harbour title');
    await capture('draft');
    await page.setViewportSize({ width: 800, height: 600 });
    await capture('compact');
  } finally {
    await browser?.close().catch(() => {});
    if (app.exitCode === null) app.kill();
    await exit;
  }
}
