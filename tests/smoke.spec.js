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

test('DUM identifies itself correctly and provides per-message read aloud', async ({ page }) => {
  await page.goto('/ai.html', { waitUntil: 'domcontentloaded' });
  const replies = await page.evaluate(() => [compose('Are you DUM?'), compose('What is your name?'), compose('How are you DUM?')]);
  expect(replies[0]).toBe('I’m DUM, the DAGBO SIGNAL AI assistant.');
  expect(replies[1]).toBe('I’m DUM, the DAGBO SIGNAL AI assistant.');
  expect(replies[2]).toContain('I dey fine');
  await page.evaluate(() => addMessage('ai', 'DUM read aloud test response.'));
  await expect(page.locator('.chat-bubble.ai .dum-read-aloud').last()).toBeVisible();
});

test('TradingView chart exposes market and timeframe controls and persists selections', async ({ page }) => {
  await page.route('https://s3.tradingview.com/**', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
  await page.goto('/chart.html', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#chartPair')).toBeVisible();
  await expect(page.locator('#chartTimeframes button')).toHaveCount(7);
  await page.locator('#chartPair').selectOption('EURUSD');
  await page.locator('#chartTimeframes button[data-tf="30"]').click();
  const state = await page.evaluate(() => JSON.parse(localStorage.getItem('dagbo_chart_state')));
  expect(state).toMatchObject({ pair: 'EURUSD', interval: '30' });
  const widgetConfig = await page.locator('#tradingview_chart').getAttribute('data-widget-config').then(JSON.parse);
  expect(widgetConfig.symbol).toBe('OANDA:EURUSD');
  expect(widgetConfig.interval).toBe('30');
  expect(widgetConfig.timezone).toBe('Africa/Lagos');
});


test('DUM chart reader loads market candles and saves drawing notes', async ({ page }) => {
  await page.route('**/api/market-data?*', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      pair: 'XAUUSD', timeframe: '15', provider: 'Twelve Data', assetType: 'DIRECT',
      values: [
        { datetime: '2026-12-06 10:00:00', open: '4200', high: '4205', low: '4198', close: '4203', volume: '100' },
        { datetime: '2026-12-06 10:15:00', open: '4203', high: '4208', low: '4201', close: '4207', volume: '120' }
      ]
    })
  }));
  await page.route('https://s3.tradingview.com/**', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
  await page.goto('/chart.html', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#dumChartStatus')).toContainText('2 candles loaded from Twelve Data');
  const snapshot = await page.evaluate(() => JSON.parse(localStorage.getItem('dagbo_chart_candle_snapshot')));
  expect(snapshot).toMatchObject({ pair: 'XAUUSD', interval: '15', source: 'Twelve Data' });
  expect(snapshot.candles).toHaveLength(2);
  await page.locator('#dumDrawingNotes').fill('Rising trendline; resistance at 4210.');
  await page.locator('#dumSaveDrawingNotes').click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('dagbo_chart_drawing_notes'))).toBe('Rising trendline; resistance at 4210.');
});

test('DUM can queue a TradingView market and timeframe command', async ({ page }) => {
  await page.goto('/ai.html', { waitUntil: 'domcontentloaded' });
  const result = await page.evaluate(() => compose('Switch chart to GBPUSD 30m'));
  expect(result.type).toBe('chart-command');
  const command = await page.evaluate(() => JSON.parse(localStorage.getItem('dagbo_chart_command')));
  expect(command).toMatchObject({ pair: 'GBPUSD', interval: '30', source: 'DUM' });
});

test('TradingView chart applies a queued DUM command without changing its feed', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('dagbo_chart_command', JSON.stringify({
      id: 'test-command-1', pair: 'GBPUSD', interval: '30', source: 'DUM'
    }));
  });
  await page.route('https://s3.tradingview.com/**', route => route.fulfill({ status: 200, contentType: 'application/javascript', body: '' }));
  await page.goto('/chart.html', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#chartPair')).toHaveValue('GBPUSD');
  await expect(page.locator('#chartTimeframes button[data-tf="30"]')).toHaveAttribute('aria-pressed', 'true');
  const state = await page.evaluate(() => JSON.parse(localStorage.getItem('dagbo_chart_state')));
  expect(state).toMatchObject({ pair: 'GBPUSD', interval: '30', feed: 'TradingView' });
  const result = await page.evaluate(() => JSON.parse(localStorage.getItem('dagbo_chart_command_result')));
  expect(result.status).toBe('applied');
});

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
    'ai.html',
    'journal.html',
    'settings.html',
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


test('DUM sends the selected chart candle snapshot and drawing notes to its AI endpoint', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined });
    localStorage.setItem('dagbo_chart_state', JSON.stringify({ pair: 'XAUUSD', interval: '15' }));
    localStorage.setItem('dagbo_chart_candle_snapshot', JSON.stringify({
      pair: 'XAUUSD', interval: '15', source: 'Twelve Data', marketDataType: 'DIRECT',
      fetchedAt: '2026-12-06T10:30:00.000Z',
      candles: [{ time: 1796551200, open: 4200, high: 4205, low: 4198, close: 4203, volume: 100 }]
    }));
    localStorage.setItem('dagbo_chart_drawing_notes', 'Rising trendline; resistance at 4210.');
  });
  let requestBody;
  await page.route('**/api/push*', async route => {
    requestBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({ success: true, answer: 'Chart context received.', provider: 'test' })
    });
  });
  await page.goto(new URL('/ai.html', baseURL).toString(), { waitUntil: 'domcontentloaded' });
  await page.evaluate(async () => await window.askAI('Analyse my chart'));
  expect(requestBody.chartSnapshot.pair).toBe('XAUUSD');
  expect(requestBody.chartSnapshot.candles).toHaveLength(1);
  expect(requestBody.chartDrawings).toContain('Rising trendline');
});

test('AI Commander sends a question and displays a successful AI response', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined });
  });

  let requestBody;
  await page.route('**/api/push*', async route => {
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
  const question = 'Explain the imaginary Zorblax starlight accumulator.';
  const result = await page.evaluate(async value => await window.askAI(value), question);
  expect(result.answer).toBe('Mock AI response: live market data was not requested by this test.');
  expect(requestBody).toBeTruthy();
  expect(requestBody.question).toBe(question);
});

test('AI Commander displays a clear error when its AI endpoint fails', async ({ page, baseURL }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: undefined });
  });

  await page.route('**/api/push*', async route => {
    await route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'AI service temporarily unavailable' }),
    });
  });

  await page.goto(new URL('/ai.html', baseURL).toString(), { waitUntil: 'domcontentloaded' });
  const message = await page.evaluate(async value => {
    try { await window.askAI(value); return ''; }
    catch (error) { return error.message; }
  }, 'Explain the imaginary Zorblax starlight accumulator.');
  expect(message).toBe('AI service temporarily unavailable');
});

test("News department displays independent 5M market spike scan separately from headline impact", async ({ page }) => {
  await page.route("**/api/news-spikes", async route => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        success: true,
        available: true,
        history: [{
          id: "headline-1", title: "Central bank policy update", source: "Test feed",
          eventCategory: "CENTRAL_BANK", currency: "USD", impactBand: "CRITICAL",
          headlineImpactScore: 92, mappedAssets: ["EURUSD"], direction: "UNKNOWN"
        }],
        marketScanner: {
          status: "HEALTHY", scanned: 1, checkedAt: new Date().toISOString(),
          pairs: [{
            pair: "EURUSD", status: "CONFIRMED_SPIKE", direction: "BUY", score: 86,
            trade: { entry: 1.08, stopLoss: 1.07, tp1: 1.09, tp2: 1.10, tp3: 1.11 }
          }],
          errors: []
        }
      })
    });
  });
  await page.goto("/news.html", { waitUntil: "domcontentloaded" });
  await expect(page.getByText("Live 5M Market Spike Scanner")).toBeVisible();
  await expect(page.getByText("EURUSD · CONFIRMED_SPIKE")).toBeVisible();
  await expect(page.getByText(/Entry 1\.08 · SL 1\.07 · TP1 1\.09/)).toBeVisible();
  await expect(page.getByText(/Direction: UNKNOWN until verified market reaction confirms it/)).toBeVisible();
});

for (const route of routes) {
  test("Sentry initializes and captures a verification exception: " + route, async ({ page, baseURL }) => {
    await page.route("https://browser.sentry-cdn.com/**", routeRequest => routeRequest.fulfill({
      status: 200,
      contentType: "application/javascript",
      body: "window.Sentry={client:null,init:function(options){window.__SENTRY_INIT_COUNT__=(window.__SENTRY_INIT_COUNT__||0)+1;window.__SENTRY_OPTIONS__=options;this.client={};},getClient:function(){return this.client;},captureException:function(){window.__SENTRY_CAPTURE_COUNT__=(window.__SENTRY_CAPTURE_COUNT__||0)+1;}};"
    }));

    const url = new URL(route + (route === "/" ? "?sentry_test=1" : ""), baseURL).toString();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => window.__DAGBO_SENTRY_READY__ === true), {
      message: "Sentry bootstrap did not initialize on " + route,
      timeout: 10000
    }).toBe(true);

    const result = await page.evaluate(() => ({
      initCount: window.__SENTRY_INIT_COUNT__ || 0,
      dsn: window.__SENTRY_OPTIONS__ && window.__SENTRY_OPTIONS__.dsn,
      sendDefaultPii: window.__SENTRY_OPTIONS__ && window.__SENTRY_OPTIONS__.sendDefaultPii,
      captures: window.__SENTRY_CAPTURE_COUNT__ || 0
    }));
    expect(result.initCount, "Sentry must initialize exactly once on " + route).toBe(1);
    expect(result.dsn).toContain("sentry.io/4512551139082240");
    expect(result.sendDefaultPii).toBe(false);
    if (route === "/") expect(result.captures).toBe(1);
  });
}
