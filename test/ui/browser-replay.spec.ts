import { expect, test } from '@playwright/test';
import { replayButtons } from '../../src/browser-preview-replay.js';

test('the same check distinguishes a broken and a fixed preview', async ({ page }) => {
  const reproduction = {
    page: page.url(),
    steps: ['Open settings', 'Save'],
    expected: 'Saved',
  };
  for (const fixed of [false, true]) {
    await page.setContent(`
      <button type="button" id="open">Open <span>settings</span></button>
      <button type="button" id="save" hidden>Save</button>
      <p id="result"></p>
      <script>
        document.querySelector('#open').onclick = () => {
          setTimeout(() => { document.querySelector('#save').hidden = false }, 120)
        };
        document.querySelector('#save').onclick = () => {
          document.querySelector('#result').textContent = '${fixed ? 'Saved' : 'Error'}';
        };
      </script>
    `);
    await expect(
      page.evaluate(replayButtons, { ...reproduction, expiresAtMillis: Date.now() + 6000 }),
    ).resolves.toEqual({ outcome: fixed ? 'passed' : 'failed', completed: 2 });
  }
});

test('an ambiguous step blocks replay without clicking either candidate', async ({ page }) => {
  await page.setContent(`
    <button onclick="document.body.textContent = 'wrong'">Save</button>
    <button onclick="document.body.textContent = 'wrong'">Save</button>
  `);
  await expect(
    page.evaluate(replayButtons, {
      page: page.url(),
      steps: ['Save'],
      expected: 'Saved',
      expiresAtMillis: Date.now() + 6000,
    }),
  ).resolves.toEqual({ outcome: 'blocked', completed: 0, reason: 'buttonUnavailable' });
  await expect(page.getByRole('button', { name: 'Save' })).toHaveCount(2);
});
