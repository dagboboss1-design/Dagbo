const { test, expect } = require('@playwright/test');

const routes = [
  '/',
  '/signals.html',
  '/chart.html',
  '/news.html',
  '/ai.html',
  '/boss1.html',
  '/journal.html',
  '/settings.html',
];

for (const route of routes) {
  test(`production page loads: ${route}`, async ({ page, baseURL }) => {
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));

    const response = await page.goto(new URL(route, baseURL).toString(), {
      waitUntil: 'domcontentloaded',
    });

    expect(response, 'The browser should receive a response').not.toBeNull();
    expect(response.status(), `Unexpected HTTP status for ${route}`).toBeLessThan(400);
    await expect(page.locator('body')).toBeVisible();
    expect(pageErrors, `Uncaught JavaScript errors on ${route}`).toEqual([]);
  });
}

test('home page remains usable at a mobile viewport', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('body')).toBeVisible();
  const dimensions = await page.evaluate(() => ({
    viewport: document.documentElement.clientWidth,
    page: document.documentElement.scrollWidth,
  }));
  expect(dimensions.page).toBeLessThanOrEqual(dimensions.viewport + 2);
});
