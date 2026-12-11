import { expect, test } from '@playwright/test';
import { recordButtons } from '../../src/browser-preview-recording.js';

test('a recording contains only user presses on unambiguous visible buttons', async ({ page }) => {
  await page.route('http://127.0.0.1:3030/', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `
        <button type="button">Open <span>details</span></button>
        <button type="button">Duplicate</button>
        <button type="button">Duplicate</button>
        <form><input aria-label="Note"><button type="button">Form action</button></form>
        <button type="button">Close details</button>
      `,
    }),
  );
  await page.goto('http://127.0.0.1:3030/');
  const recording = { page: page.url(), id: 'fixture' };
  await expect(page.evaluate(recordButtons, recording)).resolves.toEqual({
    phase: 'recording',
    steps: [],
  });
  await page.getByRole('textbox').fill('does not leave the page');
  await page.getByRole('button', { name: 'Form action' }).click();
  await page.getByRole('button', { name: 'Duplicate' }).first().click();
  await page.getByRole('button', { name: 'Close details' }).evaluate((el) => el.click());
  await page.getByText('details', { exact: true }).click();
  await page.getByRole('button', { name: 'Close details' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.evaluate(recordButtons, { ...recording, finish: true })).resolves.toEqual({
    phase: 'finished',
    steps: ['Open details', 'Close details'],
  });
  await page.getByRole('button', { name: 'Open details' }).click();
  await expect(page.evaluate(recordButtons, { ...recording, finish: true })).resolves.toEqual({
    phase: 'finished',
    steps: ['Open details', 'Close details'],
  });
});

test('navigation or cancellation interrupts the recording', async ({ page }) => {
  await page.setContent('<button type="button">Accept</button>');
  const original = page.url();
  const recording = { page: original, id: 'first' };
  await page.evaluate(recordButtons, recording);
  await page.getByRole('button').click();
  await expect(page.evaluate(recordButtons, { page: original, id: null })).resolves.toEqual({
    phase: 'interrupted',
    steps: [],
  });
  await page.evaluate(recordButtons, { page: original, id: 'second' });
  await page.getByRole('button').click();
  await page.evaluate(() => (location.hash = 'changed'));
  await expect(
    page.evaluate(recordButtons, { page: original, id: 'second', finish: true }),
  ).resolves.toEqual({ phase: 'interrupted', steps: [] });
});
