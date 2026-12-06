const { test, expect } = require('@playwright/test');

// Every standalone HTML page present in the production repository.
const routes = [
  '/',
  '/ai.html',
  '/alerts.html',
  '/boss1.html',
  '/chart.html',
  '/higher-timeframe-hedging.html',
  '/journal.html',
  '/learn.html',
  '/market-heatmap.html',
  '/news.html',
  '/replay.html',
  '/settings.html',
  '/signal-insights.html',
  '/signals.html',
  '/strategy-lab.html',
  '/strategy-profiles.html',
  '/trader-score.html',
];

for (const route of routes) {
  test(`production page loads without browser errors: ${route}`, async ({ page, baseURL }) => {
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

test('main navigation opens and exposes the app departments', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  const menuButton = page.getByRole('button', { name: 'Open navigation' });
  await expect(menuButton).toBeVisible();
  await menuButton.click();

  const menu = page.locator('#dagboSideMenu');
  await expect(menu).toBeVisible();
  await expect(menu).toHaveAttribute('aria-label', 'Main navigation');

  for (const destination of [
    'index.html',
    'signals.html',
    'chart.html',
    'news.html',
    'boss1.html',
    'ai.html',
    'journal.html',
    'settings.html',
    'trader-score.html',
    'strategy-lab.html',
    'strategy-profiles.html',
    'learn.html',
    'signal-insights.html',
  ]) {
    await expect(menu.locator(`a[href="${destination}"]`)).toHaveCount(1);
  }
});

test('main navigation closes with Escape', async ({ page }) => {
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Open navigation' }).click();
  await expect(page.locator('#dagboSideMenu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('body')).not.toHaveClass(/dagbo-menu-open/);
});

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


test('AI Commander sends a question and displays a successful AI response', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    // Keep this test independent of browser push-subscription permissions.
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined });
  });

  let requestBody;
  await page.route('**/api/push?action=ask-ai', async route => {
    requestBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        answer: 'Mock AI response: live market data was not requested by this test.',
        provider: 'test',
      }),
    });
  });

  await page.goto(new URL('/ai.html', baseURL).toString(), { waitUntil: 'domcontentloaded' });
  // Force the AI route in this integration test; knowledge-base matching is tested separately.
  await page.evaluate(() => { window.compose = input => ({ type: 'ai', query: input }); });
  const question = 'Explain the imaginary Zorblax starlight accumulator.';
  await page.locator('#chatInput').fill(question);
  await page.locator('.send-btn').click();

  await expect(page.locator('.chat-bubble.me').filter({ hasText: question })).toBeVisible();
  await expect(page.locator('.chat-bubble.ai').filter({
    hasText: 'Mock AI response: live market data was not requested by this test.',
  })).toBeVisible({ timeout: 10000 });
  expect(requestBody).toBeTruthy();
  expect(requestBody.question).toBe(question);
});

test('AI Commander displays a clear error when its AI endpoint fails', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined });
  });

  await page.route('**/api/push?action=ask-ai', async route => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'AI service temporarily unavailable' }),
    });
  });

  await page.goto(new URL('/ai.html', baseURL).toString(), { waitUntil: 'domcontentloaded' });
  // Force the AI route in this integration test; knowledge-base matching is tested separately.
  await page.evaluate(() => { window.compose = input => ({ type: 'ai', query: input }); });
  const question = 'Explain the imaginary Zorblax starlight accumulator.';
  await page.locator('#chatInput').fill(question);
  await page.locator('.send-btn').click();

  await expect(page.locator('.chat-bubble.ai').filter({
    hasText: 'Error: AI service temporarily unavailable',
  })).toBeVisible({ timeout: 10000 });
});
