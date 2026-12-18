import { expect, test, type Locator } from '@playwright/test';

// Check rendered edges at the scroll limit. Padding alone is unreliable for
// nested flex scrollers and controls with negative margins.
export async function checkEnd(region: Locator, name: string, minimum = 16) {
  const metrics = await region.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    const box = el.getBoundingClientRect();
    const last =
      el.querySelector('.command-area > details:last-child') ??
      Array.from(el.children)
        .reverse()
        .find((child) => child.getClientRects().length);
    if (!last) throw new Error('Nothing to measure in ' + el.className);
    return {
      bottom: box.top + el.clientTop + el.clientHeight - last.getBoundingClientRect().bottom,
      overflow: el.scrollWidth - el.clientWidth,
    };
  });
  expect(metrics.bottom, name + ' bottom inset').toBeGreaterThanOrEqual(minimum - 1);
  expect(metrics.overflow, name + ' horizontal overflow').toBeLessThanOrEqual(1);
  await region.screenshot({ path: test.info().outputPath(name + '.png') });
  await region.evaluate((el) => {
    el.scrollTop = 0;
  });
}
