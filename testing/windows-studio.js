// Only used on disposable hosted Windows runners with the controlled provider.
// The release binary attaches to the existing isolated fixture supervisor.
import { chromium, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { copyFile, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { once } from 'node:events';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

// WebView2 does not consistently write DevToolsActivePort for port zero.
// Reserve a loopback port on this single-use runner before launching the app.
async function availablePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function attach(app, port) {
  const endpoint = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 150; i++) {
    assert.equal(app.exitCode, null, 'Desktop exited before WebView2 started');
    if (
      await fetch(endpoint + '/json/version', {
        signal: AbortSignal.timeout(750),
        redirect: 'error',
      }).then(
        (r) => r.ok,
        () => false,
      )
    ) {
      return chromium.connectOverCDP(endpoint, { timeout: 10000 });
    }
    await delay(200);
  }
  throw new Error('The WebView2 loopback endpoint did not become ready');
}

export async function checkStudio(installed, directory) {
  assert.equal(process.env.RUNNER_ENVIRONMENT, 'github-hosted');
  assert.equal(process.env.LASCORIA_WINDOWS_VISUAL, '1');
  assert.equal(installed && resolve(installed), resolve('.dev/native-qa'));
  const output = join(process.env.RUNNER_TEMP, 'studio-visual');
  const profile = join(directory, 'qa-profile');
  await mkdir(output, { recursive: true });
  await mkdir(profile);
  const exe = join(installed, 'Lascoria.exe');
  await copyFile(
    'src-tauri/target/release/spatial-constellation-desktop.exe',
    exe,
    constants.COPYFILE_EXCL,
  );
  const port = await availablePort();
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
        '--remote-debugging-address=127.0.0.1 --remote-debugging-port=' + port,
    },
  });
  await once(app, 'spawn');
  const exit = once(app, 'exit');
  let browser;
  try {
    browser = await attach(app, port);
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
    await page.bringToFront();
    await page.keyboard.press('Control+k');
    await page.getByRole('button', { name: 'Living Studio', exact: true }).click();
    const studio = page.getByRole('dialog', { name: 'Living Studio' });
    const button = (name) => studio.getByRole('button', { name, exact: true });
    await button('shared.ts').click();
    await expect(studio.locator('.cm-content')).toContainText('Paper harbour');
    async function capture(name) {
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await expect(studio.locator('.studio-bar')).toBeInViewport({ ratio: 0.99 });
      expect(
        await studio.evaluate((el) => el.scrollWidth - el.clientWidth),
        name + ' overflow',
      ).toBeLessThanOrEqual(1);
      if (name !== 'editor') {
        await expect(button('Add to draft')).toBeInViewport({ ratio: 0.99 });
        await expect(studio.getByLabel('Task instruction')).toBeFocused();
      }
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
    await expect.poll(() => page.evaluate(() => [innerWidth, innerHeight])).toEqual([800, 600]);
    await capture('compact');
    await page.keyboard.press('Escape');
    await expect(studio.locator('.studio-memory')).toBeHidden();
    await expect(studio.locator('.cm-content')).toBeInViewport();
    await studio.locator('.cm-content').click();
    await page.keyboard.press('Escape');
    await expect(studio).toBeHidden();
  } finally {
    await browser?.close().catch(() => {});
    if (app.exitCode === null) app.kill();
    await Promise.race([
      exit,
      delay(5000, undefined, { ref: false }).then(() => {
        throw new Error('Windows test desktop did not exit');
      }),
    ]);
  }
}
