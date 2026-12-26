"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Isolate test environment: use in-memory Redis & deterministic keys
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
process.env.TWELVE_DATA_API_KEY = "test_twelve_data_key_123456";
process.env.SIGNAL_PUSH_SECRET = "test_cron_secret_token";
process.env.CRON_SECRET = "test_cron_secret_token";
process.env.VAPID_PUBLIC_KEY = "BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U";
process.env.VAPID_PRIVATE_KEY = "test_vapid_private_key_value_for_unit_tests";
process.env.VAPID_SUBJECT = "mailto:test@dagbosignal.example";

const webpush = require("web-push");
const pushSentLog = [];
webpush.setVapidDetails = function () {};
webpush.sendNotification = async function (sub, payload) {
  pushSentLog.push({ endpoint: sub && sub.endpoint, payload: JSON.parse(payload) });
  return { statusCode: 201 };
};

const feed = require("../lib/live-market-feed");
const alertMonitor = require("../lib/alert-monitor");
const autoScanner = require("../lib/auto-scanner");
const { getRedis } = require("../lib/redis");
const marketDataHandler = require("../api/market-data");
const pushHandler = require("../api/push");
const calendarHandler = require("../api/calendar");
const cronScanHandler = require("../api/cron-scan");
const cronSignalsHandler = require("../api/cron-signals");
const macroCountdowns = require("../lib/macro-countdowns");
const whatsapp = require("../lib/whatsapp");
const whatsappHandler = require("../api/whatsapp");

function makeRes() {
  const out = {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(c) { this.statusCode = c; return this; },
    json(v) { this.body = v; return this; },
    send(v) { this.body = v; return this; },
    end(v) { if (v !== undefined) this.body = v; return this; }
  };
  return out;
}

function makeFreshCandles(count, stepMs, nowMs, basePrice = 2650, trendDir = 1) {
  const endAligned = Math.floor(nowMs / stepMs) * stepMs - stepMs;
  const rows = [];
  let price = basePrice;
  for (let i = count - 1; i >= 0; i--) {
    const t = endAligned - i * stepMs;
    const delta = trendDir * 0.4 + Math.sin(i * 0.7) * 0.25;
    const o = price;
    const c = Number((o + delta).toFixed(4));
    const h = Number((Math.max(o, c) + 0.5).toFixed(4));
    const l = Number((Math.min(o, c) - 0.5).toFixed(4));
    rows.push({
      datetime: new Date(t).toISOString().slice(0, 19).replace("T", " "),
      open: String(o),
      high: String(h),
      low: String(l),
      close: String(c),
      volume: String(120 + (count - i) * 5)
    });
    price = c;
  }
  return rows;
}

function jsonResponse(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

async function runTests() {
  const origFetch = global.fetch;
  const fetchCalls = [];
  const fixedOpenNow = Date.parse("2026-12-15T14:30:00Z"); // Tuesday NY session open

  try {
    // ── 1. Candle validation: reject stale, future, flat, malformed, insufficient ──
    {
      const fresh = makeFreshCandles(30, 900000, fixedOpenNow);
      const okRes = feed.validateCandleSeries(fresh, "15", "XAUUSD", { nowMs: fixedOpenNow, minBars: 15, forceOpenCheck: true });
      assert.equal(okRes.ok, true);
      assert.equal(okRes.stale, false);

      const staleBars = makeFreshCandles(25, 900000, fixedOpenNow - 4 * 3600000);
      const staleRes = feed.validateCandleSeries(staleBars, "15", "XAUUSD", { nowMs: fixedOpenNow, minBars: 15, forceOpenCheck: true });
      assert.equal(staleRes.ok, false);
      assert.equal(staleRes.stale, true);

      const flatBars = fresh.map(b => Object.assign({}, b, { high: b.close, low: b.close, open: b.close }));
      const flatRes = feed.validateCandleSeries(flatBars, "15", "XAUUSD", { nowMs: fixedOpenNow, minBars: 15, forceOpenCheck: true });
      assert.equal(flatRes.ok, false);

      const futureOnly = [{ datetime: new Date(fixedOpenNow + 3600000).toISOString(), open: "1.1", high: "1.2", low: "1.0", close: "1.1" }];
      const futRes = feed.validateCandleSeries(futureOnly, "15", "EURUSD", { nowMs: fixedOpenNow, minBars: 5, forceOpenCheck: true });
      assert.equal(futRes.ok, false);
    }

    // ── 2. Free feed preference & intelligent autoScan Twelve Data failover + credit guard ──
    {
      feed.resetCreditStateForTest();
      fetchCalls.length = 0;

      // Case A: Binance succeeds for BTCUSD -> 0 Twelve Data credits spent
      global.fetch = async (url) => {
        fetchCalls.push(String(url));
        if (String(url).includes("data-api.binance.vision/api/v3/klines")) {
          const candles = makeFreshCandles(70, 900000, Date.now(), 95000);
          return jsonResponse(candles.map(c => [Date.parse(c.datetime + "Z"), c.open, c.high, c.low, c.close, c.volume]));
        }
        return jsonResponse({ error: "unexpected" }, 500);
      };
      const btcRes = await feed.getLiveCandles("BTCUSD", "15", 70, { autoScan: true });
      assert.equal(btcRes.provider, "Binance Public Spot Feed");
      assert.equal(btcRes.stale, false);
      assert.equal(feed.getApiCreditStatus().paidCreditsUsedToday, 0);

      // Case B: Yahoo returns 503 during autoScan for EURUSD -> fails over to Twelve Data and records credit
      feed.resetCreditStateForTest();
      global.fetch = async (url) => {
        const u = String(url);
        fetchCalls.push(u);
        if (u.includes("query1.finance.yahoo.com")) return jsonResponse({}, 503);
        if (u.includes("api.twelvedata.com/time_series")) {
          return jsonResponse({
            status: "ok",
            values: makeFreshCandles(80, 900000, Date.now(), 1.08).reverse()
          });
        }
        return jsonResponse({}, 500);
      };
      const eurAuto = await feed.getLiveCandles("EURUSD", "15", 80, { autoScan: true });
      assert.equal(eurAuto.provider, "Twelve Data API");
      assert.equal(eurAuto.stale, false);
      assert.equal(feed.getApiCreditStatus().autoScanCreditsUsedToday, 1);

      // Explicit skipTwelveData:true prevents Twelve Data call
      await assert.rejects(
        () => feed.getLiveCandles("EURUSD", "15", 80, { autoScan: true, skipTwelveData: true }),
        /Yahoo Finance|No fresh live candles/i
      );

      // 429 from Twelve Data trips the 1h circuit breaker so subsequent call doesn't hammer API
      global.fetch = async (url) => {
        const u = String(url);
        fetchCalls.push(u);
        if (u.includes("query1.finance.yahoo.com")) return jsonResponse({}, 503);
        if (u.includes("api.twelvedata.com")) return jsonResponse({ status: "error", message: "API credits limit exceeded" }, 429);
        return jsonResponse({}, 500);
      };
      await assert.rejects(() => feed.getLiveCandles("GBPUSD", "15", 80, { autoScan: true }));
      assert.equal(feed.getApiCreditStatus().circuitBreakerActive, true);
      const beforeCount = fetchCalls.filter(u => u.includes("twelvedata")).length;
      await assert.rejects(() => feed.getLiveCandles("USDJPY", "15", 80, { autoScan: true }));
      const afterCount = fetchCalls.filter(u => u.includes("twelvedata")).length;
      assert.equal(afterCount, beforeCount);
    }

    // ── 3. /api/market-data respects auto=1 (no stale fallback, status telemetry) ──
    {
      feed.resetCreditStateForTest();
      const statusReq = { method: "GET", query: { status: "1" }, headers: {} };
      const statusRes = makeRes();
      await marketDataHandler(statusReq, statusRes);
      assert.equal(statusRes.statusCode, 200);
      assert.equal(statusRes.body.creditGuard.autoScanUsesPaidCredits, true);

      global.fetch = async () => jsonResponse({}, 503);
      const failRes = makeRes();
      await marketDataHandler({ method: "GET", query: { pair: "US30", tf: "15", auto: "1" }, headers: {} }, failRes);
      assert.equal(failRes.statusCode, 503);
      assert.match(failRes.body.error, /DATA UNAVAILABLE/);
    }

    // ── 4. Auto-scanner scans 17 pairs/indices, checks geometry & no duplicate signals ──
    {
      feed.resetCreditStateForTest();
      assert.equal(autoScanner.DEFAULT_WATCHLIST.length, 17);
      for (const reqPair of ["XAUUSD", "XAGUSD", "EURUSD", "US30", "US100", "US500", "BTCUSD", "ETHUSD"]) {
        assert.ok(autoScanner.DEFAULT_WATCHLIST.includes(reqPair), "Missing instrument in DEFAULT_WATCHLIST: " + reqPair);
      }

      // Mock BTCUSD live candles + quote + HTF candles -> scanner completes & sets lastProvider/lastSuccessAt
      global.fetch = async (url) => {
        const u = String(url);
        if (u.includes("data-api.binance.vision/api/v3/ticker/price")) {
          return jsonResponse({ symbol: "BTCUSDT", price: "95120.50" });
        }
        if (u.includes("data-api.binance.vision/api/v3/klines")) {
          const candles = makeFreshCandles(125, 900000, Date.now(), 94000, 1);
          return jsonResponse(candles.map(c => [Date.parse(c.datetime + "Z"), c.open, c.high, c.low, c.close, c.volume]));
        }
        return jsonResponse({}, 500);
      };
      const scanRes = await autoScanner.scanNextNow("BTCUSD");
      assert.equal(scanRes.pair, "BTCUSD");
      assert.equal(scanRes.provider, "Binance Public Spot Feed");
      const st = autoScanner.getStatus();
      assert.equal(st.lastProvider, "Binance Public Spot Feed");
      assert.ok(st.lastSuccessAt);
      if (scanRes.direction === "BUY" || scanRes.direction === "SELL") {
        assert.equal(alertMonitor.isValidLevelGeometry(scanRes.direction, scanRes.entry, scanRes.sl, scanRes.tp1, scanRes.tp2), true);
        assert.ok(scanRes.expiresAt);
      }
    }

    // ── 5. Cron workers run in-process without loopback HTTP self-fetch ──
    {
      const selfFetchUrls = [];
      global.fetch = async (url) => {
        const u = String(url);
        if (u.includes("/api/market-data")) selfFetchUrls.push(u);
        if (u.includes("data-api.binance.vision/api/v3/ticker/price")) return jsonResponse({ symbol: "BTCUSDT", price: "95000" });
        if (u.includes("data-api.binance.vision/api/v3/klines")) {
          const candles = makeFreshCandles(100, 900000, Date.now(), 94000);
          return jsonResponse(candles.map(c => [Date.parse(c.datetime + "Z"), c.open, c.high, c.low, c.close, c.volume]));
        }
        if (u.includes("nfs.faireconomy.media")) return jsonResponse([], 200);
        return jsonResponse({}, 503);
      };
      const cronRes = makeRes();
      await cronScanHandler({
        method: "GET",
        query: { pairs: "BTCUSD" },
        headers: { authorization: "Bearer test_cron_secret_token" }
      }, cronRes);
      assert.equal(cronRes.statusCode, 200);
      assert.equal(cronRes.body.success, true);
      assert.equal(selfFetchUrls.length, 0, "cron-scan must never call /api/market-data over loopback HTTP");
    }

    // ── 6. Background Push Alerts, Expiry, Invalidation, Data-Failure Monitoring ──
    {
      pushSentLog.length = 0;
      const testSub = {
        endpoint: "https://fcm.googleapis.com/fcm/send/test-device-12345",
        keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7Dk=", auth: "tBHItJI5svbpez7KI4CCXg==" }
      };
      const expiredIso = new Date(Date.now() - 60000).toISOString();
      const syncRes = makeRes();
      await pushHandler({
        method: "POST",
        query: { action: "sync-alerts" },
        headers: {},
        body: {
          subscription: testSub,
          alerts: [{ id: "al_test_1", pair: "XAUUSD", condition: "ABOVE", targetPrice: 2660, note: "Breakout" }],
          outcomes: [
            { id: "out_tp1", pair: "XAUUSD", direction: "BUY", timeframe: "15m", entry: 2650, sl: 2640, tp1: 2662, tp2: 2675, status: "ACTIVE" },
            { id: "out_inv", pair: "XAUUSD", direction: "SELL", timeframe: "15m", entry: 2650, sl: 2660, tp1: 2635, status: "ACTIVE" },
            { id: "out_exp", pair: "EURUSD", direction: "BUY", timeframe: "5m", entry: 1.085, sl: 1.080, tp1: 1.092, status: "ACTIVE", expiresAt: expiredIso }
          ]
        }
      }, syncRes);
      assert.equal(syncRes.statusCode, 200);
      assert.equal(syncRes.body.alertCount, 1);
      assert.equal(syncRes.body.outcomeCount, 3);
      const devId = syncRes.body.deviceId;

      // Price moves to 2663 -> triggers ABOVE 2660, TP1 on BUY, and INVALIDATED on SELL (crossed SL 2660)
      const evalXau = await alertMonitor.evaluateSyncedAlertsForMarket("XAUUSD", 2663, "BUY");
      assert.equal(evalXau.triggeredAlerts, 1);
      assert.equal(evalXau.resolvedOutcomes, 2);

      // Expired signal expires cleanly even on heartbeat price check
      const evalEur = await alertMonitor.evaluateSyncedAlertsForMarket("EURUSD", 1.086, "WAIT");
      assert.equal(evalEur.resolvedOutcomes, 1);

      // Verify data-failure alert delivery
      const failPush = await alertMonitor.notifyMarketDataFailure(["US30"], "Stale feed");
      assert.ok(failPush.sent >= 1);

      const evRes = makeRes();
      await pushHandler({ method: "GET", query: { action: "alert-events", deviceId: devId }, headers: {} }, evRes);
      assert.equal(evRes.statusCode, 200);
      const types = evRes.body.events.map(e => e.type);
      assert.ok(types.includes("PRICE_ALERT"));
      assert.ok(types.includes("TP1_HIT"));
      assert.ok(types.includes("INVALIDATED"));
      assert.ok(types.includes("EXPIRED"));
      assert.ok(types.includes("DATA_ERROR"));
      assert.ok(pushSentLog.length >= 4);
    }

    // ── 7. News, Calendar & Lagos Time Verification ──
    {
      const upcomingIso = new Date(Date.now() + 30 * 60 * 1000).toISOString();
      global.fetch = async (url) => {
        if (String(url).includes("nfs.faireconomy.media")) {
          return jsonResponse([
            { title: "US CPI m/m", country: "USD", impact: "High", date: upcomingIso, forecast: "0.3%", previous: "0.2%" }
          ]);
        }
        return jsonResponse({}, 503);
      };

      const calRes = makeRes();
      await calendarHandler({ method: "GET", headers: {} }, calRes);
      assert.equal(calRes.statusCode, 200);
      assert.equal(calRes.body.timezone, "Africa/Lagos");
      assert.match(calRes.body.nowLagos, /WAT$/);
      assert.ok(calRes.body.events.length >= 1);
      assert.match(calRes.body.events[0].lagosTime, /WAT$/);
      assert.equal(calRes.body.isLiveFeed, true);

      // Cron-signals authorization + live event Lagos time verification
      const unauthRes = makeRes();
      await cronSignalsHandler({ method: "GET", headers: {} }, unauthRes);
      assert.equal(unauthRes.statusCode, 401);

      const authRes = makeRes();
      await cronSignalsHandler({
        method: "GET",
        headers: { authorization: "Bearer test_cron_secret_token" }
      }, authRes);
      assert.equal(authRes.statusCode, 200);
      assert.equal(authRes.body.success, true);
      assert.match(authRes.body.lagosTime, /WAT$/);
      assert.equal(authRes.body.nextEvent, "US CPI m/m");

      assert.match(macroCountdowns.formatLagosTime(new Date("2026-12-15T12:00:00Z")), /WAT$/);
    }

    // ── 8. Navigation, Heatmap & News HTML Integrity Checks + Secret Hygiene ──
    {
      const forbidden = [
        "trader-score.html",
        "strategy-lab.html",
        "strategy-profiles.html",
        "learn-examples.html",
        "signal-insights.html",
        "higher-timeframe-hedging.html"
      ];
      for (const file of ["navigation.js", "index.html", "signals.html", "journal.html", "service-worker.js"]) {
        const content = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
        for (const bad of forbidden) {
          assert.equal(content.includes(bad), false, file + " must not reference removed page " + bad);
        }
      }
      const navSrc = fs.readFileSync(path.join(__dirname, "..", "navigation.js"), "utf8");
      assert.ok(navSrc.includes("market-heatmap.html"));
      assert.ok(navSrc.includes("alerts.html"));

      const heatmapSrc = fs.readFileSync(path.join(__dirname, "..", "market-heatmap.html"), "utf8");
      assert.ok(heatmapSrc.includes("/api/auto-scan"));
      assert.ok(heatmapSrc.includes("/api/market-data"));
      assert.ok(heatmapSrc.includes("&tf="), "market-heatmap.html must pass &tf= to /api/market-data");
      assert.equal(heatmapSrc.includes("&interval="), false, "market-heatmap.html must not pass ignored &interval= parameter");
      assert.ok(heatmapSrc.includes("Africa/Lagos"));
      assert.ok(heatmapSrc.includes("'LIVE'") && heatmapSrc.includes("'OLD'") && heatmapSrc.includes("'UNAVAIL'"));

      const rootConfluence = require("../dagbo-confluence");
      const publicConfluence = require("../public/dagbo-confluence");
      const trendBars = makeFreshCandles(90, 900000, Date.now(), 2650, 1);
      const rootOut = rootConfluence.analyze(trendBars, "XAUUSD", "day", { enabledGroups: ["Trend", "Momentum", "Volatility", "Volume", "Chart pattern", "Market structure"] });
      const pubOut = publicConfluence.analyze(trendBars, "XAUUSD", "day", { enabledGroups: ["Trend", "Momentum", "Volatility", "Volume", "Chart pattern", "Market structure"] });
      assert.equal(rootOut.signal, pubOut.signal);
      assert.equal(rootOut.confidence, pubOut.confidence);

      const sigSrc = fs.readFileSync(path.join(__dirname, "..", "signals.html"), "utf8");
      assert.ok(sigSrc.includes("lifecycleDemoted"), "signals.html must only collapse cards on actual checkpoint/expiry demotion");

      const newsSrc = fs.readFileSync(path.join(__dirname, "..", "news.html"), "utf8");
      assert.ok(newsSrc.includes("Africa/Lagos"));
      assert.equal(newsSrc.includes("new Date(calendarFetchedAt).toLocaleTimeString('en-NG')"), false);

      const cronSigSrc = fs.readFileSync(path.join(__dirname, "..", "api/cron-signals.js"), "utf8");
      assert.equal(cronSigSrc.includes("new Date(year, month, 12"), false, "Synthetic 12th CPI date must stay removed");
      assert.equal(cronSigSrc.includes("new Date(year, month, 18"), false, "Synthetic 18th FOMC date must stay removed");

      const envExample = fs.readFileSync(path.join(__dirname, "..", ".env.example"), "utf8");
      assert.doesNotMatch(envExample, /\b(sk-|gsk_|AIza|pk_live|re_)/);
    }

    // ── 9. WhatsApp Connection, Secret Isolation, Providers & Alert/Signal Delivery ──
    {
      assert.equal(whatsapp.normalizePhoneNumber("+234 801 234 5678"), "+2348012345678");
      assert.equal(whatsapp.normalizePhoneNumber("00447911123456"), "+447911123456");
      assert.equal(whatsapp.normalizePhoneNumber("invalid"), null);

      const waSentCalls = [];
      global.fetch = async (url, init) => {
        const u = String(url);
        waSentCalls.push({ url: u, method: (init && init.method) || "GET", body: init && init.body });
        if (u.includes("api.callmebot.com/whatsapp.php")) {
          return new Response("Message queued. OK", { status: 200 });
        }
        if (u.includes("graph.facebook.com")) {
          return jsonResponse({ messaging_product: "whatsapp", messages: [{ id: "wamid.test.123" }] });
        }
        if (u.includes("api.twilio.com")) {
          return jsonResponse({ sid: "SMtest123456" });
        }
        return jsonResponse({}, 500);
      };

      const devId = "dev_wa_test_device_01";
      // Test connect with personal CallMeBot key -> secret must never appear in GET/connect response
      const connectRes = makeRes();
      await whatsappHandler({
        method: "POST",
        query: { action: "connect" },
        headers: {},
        body: {
          deviceId: devId,
          phone: "+234 801 234 5678",
          enabled: true,
          categories: { signals: true, alerts: true, news: false },
          pairs: ["XAUUSD", "BTCUSD"],
          callmebotApiKey: "cmb_secret_key_998877"
        }
      }, connectRes);
      assert.equal(connectRes.statusCode, 200);
      assert.equal(connectRes.body.success, true);
      assert.equal(connectRes.body.subscriber.automatedReady, true);
      assert.equal(connectRes.body.subscriber.hasPersonalKey, true);
      assert.equal(JSON.stringify(connectRes.body).includes("cmb_secret_key_998877"), false);

      const statusRes = makeRes();
      await whatsappHandler({ method: "GET", query: { deviceId: devId }, headers: {} }, statusRes);
      assert.equal(statusRes.statusCode, 200);
      assert.equal(statusRes.body.subscriber.connected, true);
      assert.equal(JSON.stringify(statusRes.body).includes("cmb_secret_key_998877"), false);

      // Test message via personal CallMeBot gateway
      const testRes = makeRes();
      await whatsappHandler({ method: "POST", query: { action: "test" }, headers: {}, body: { deviceId: devId } }, testRes);
      assert.equal(testRes.statusCode, 200);
      assert.equal(testRes.body.provider, "callmebot");
      assert.ok(waSentCalls.some(c => c.url.includes("api.callmebot.com/whatsapp.php") && c.url.includes("2348012345678")));

      // Verify Meta Cloud priority & Twilio fallback when server env vars are configured
      process.env.WHATSAPP_CLOUD_TOKEN = "wa_cloud_test_token";
      process.env.WHATSAPP_PHONE_NUMBER_ID = "1234567890";
      const metaOut = await whatsapp.sendWhatsAppMessage({
        to: "+2348012345678",
        message: "Test Meta Cloud signal",
        category: "signals",
        dedupeSeed: "meta-dedupe-1",
        deviceId: devId
      });
      assert.equal(metaOut.provider, "meta-cloud");
      // Same dedupeSeed must skip duplicate send
      const dupOut = await whatsapp.sendWhatsAppMessage({
        to: "+2348012345678",
        message: "Test Meta Cloud signal",
        category: "signals",
        dedupeSeed: "meta-dedupe-1",
        deviceId: devId
      });
      assert.equal(dupOut.duplicate, true);
      delete process.env.WHATSAPP_CLOUD_TOKEN;
      delete process.env.WHATSAPP_PHONE_NUMBER_ID;

      // Test Twilio delivery
      process.env.TWILIO_ACCOUNT_SID = "ACtest00000000000000000000000000";
      process.env.TWILIO_AUTH_TOKEN = "twilio_test_auth_token";
      process.env.TWILIO_WHATSAPP_FROM = "+14155238886";
      const twilioOut = await whatsapp.sendWhatsAppMessage({
        to: "+2348012345678",
        message: "Test Twilio signal",
        category: "signals",
        dedupeSeed: "twilio-dedupe-1",
        deviceId: devId
      });
      assert.equal(twilioOut.provider, "twilio");
      delete process.env.TWILIO_ACCOUNT_SID;
      delete process.env.TWILIO_AUTH_TOKEN;
      delete process.env.TWILIO_WHATSAPP_FROM;

      // Price Alert triggers WhatsApp notification through rawDeviceId mapping
      waSentCalls.length = 0;
      const syncWaAlertRes = makeRes();
      await pushHandler({
        method: "POST",
        query: { action: "sync-alerts" },
        headers: {},
        body: {
          subscription: {
            endpoint: "https://fcm.googleapis.com/fcm/send/wa-mapped-device",
            keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7Dk=", auth: "tBHItJI5svbpez7KI4CCXg==" }
          },
          deviceId: devId,
          alerts: [{ id: "al_wa_1", pair: "XAUUSD", condition: "ABOVE", targetPrice: 2700, note: "WA Break" }],
          outcomes: []
        }
      }, syncWaAlertRes);
      assert.equal(syncWaAlertRes.statusCode, 200);
      await alertMonitor.evaluateSyncedAlertsForMarket("XAUUSD", 2705, "BUY");
      assert.ok(waSentCalls.some(c => c.url.includes("api.callmebot.com") && c.url.includes("XAUUSD")));

      // Verify UI & local browser persistence integration presence
      const settingsHtml = fs.readFileSync(path.join(__dirname, "..", "settings.html"), "utf8");
      assert.ok(settingsHtml.includes("id=\"whatsappCard\"") && settingsHtml.includes("id=\"inWaPhone\""));
      assert.ok(settingsHtml.includes("id=\"btnExportBackup\"") && settingsHtml.includes("id=\"inImportBackup\""));
      const appControlSrc = fs.readFileSync(path.join(__dirname, "..", "dagbo-app-control.js"), "utf8");
      assert.ok(appControlSrc.includes("syncWhatsAppConnection") && appControlSrc.includes("https://wa.me/"));

      await whatsapp.disconnectSubscriber(devId);
    }

    // ── 10. Mobile & Browser Resilience Layer Checks ──
    {
      const resiliencePath = path.join(__dirname, "..", "dagbo-resilience.js");
      assert.ok(fs.existsSync(resiliencePath), "dagbo-resilience.js must exist");
      const resilienceSrc = fs.readFileSync(resiliencePath, "utf8");
      ["safeStorage", "safeFetch", "safeJson", "friendlyError", "onAppResume", "confirm", "unhandledrejection"].forEach(token => {
        assert.ok(resilienceSrc.includes(token), `dagbo-resilience.js must implement ${token}`);
      });

      const primaryPages = [
        "index.html", "signals.html", "chart.html", "news.html",
        "boss1.html", "ai.html", "journal.html", "market-heatmap.html",
        "alerts.html", "settings.html", "replay.html"
      ];
      for (const page of primaryPages) {
        const html = fs.readFileSync(path.join(__dirname, "..", page), "utf8");
        assert.ok(html.includes("dagbo-resilience.js"), `${page} must load dagbo-resilience.js`);
      }

      const settingsHtml = fs.readFileSync(path.join(__dirname, "..", "settings.html"), "utf8");
      const journalHtml = fs.readFileSync(path.join(__dirname, "..", "journal.html"), "utf8");
      assert.ok(!/(^|[^\w.])(alert|confirm)\s*\(/.test(settingsHtml), "settings.html must not use blocking alert/confirm dialogs");
      assert.ok(!/(^|[^\w.])(alert|confirm)\s*\(/.test(journalHtml), "journal.html must not use blocking alert/confirm dialogs");

      const swSrc = fs.readFileSync(path.join(__dirname, "..", "service-worker.js"), "utf8");
      assert.ok(swSrc.includes("dagbo-resilience.js"), "service-worker.js must precache dagbo-resilience.js");

      const serverSrc = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
      assert.ok(serverSrc.includes("entity.parse.failed") && serverSrc.includes("unhandledRejection"), "server.js must handle malformed JSON and unhandledRejection");

      // Trade Replay visibility & DUM Chat Reply UI checks
      const navSrc = fs.readFileSync(path.join(__dirname, "..", "navigation.js"), "utf8");
      const indexHtml = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
      const chartHtml = fs.readFileSync(path.join(__dirname, "..", "chart.html"), "utf8");
      const replayHtml = fs.readFileSync(path.join(__dirname, "..", "replay.html"), "utf8");
      const aiHtml = fs.readFileSync(path.join(__dirname, "..", "ai.html"), "utf8");
      assert.ok(navSrc.includes("replay.html"), "navigation.js must include Trade Replay link");
      assert.ok(indexHtml.includes("replay.html"), "index.html must include Trade Replay link");
      assert.ok(chartHtml.includes("replay.html"), "chart.html must include Replay link");
      assert.ok(replayHtml.includes("navigation.js"), "replay.html must load navigation.js");
      assert.ok(aiHtml.includes("id=\"dumReplyBar\"") && aiHtml.includes("setReplyTarget"), "ai.html must provide message Reply bar and handler");
      assert.ok(aiHtml.includes("speakDumText") && settingsHtml.includes("speakDumText"), "ai.html and settings.html must share DagboAppControl voice playback");

      // Verify DUM Voice engine via vm context
      const vm = require("vm");
      const appCtrlSrc = fs.readFileSync(path.join(__dirname, "..", "dagbo-app-control.js"), "utf8");
      const mockStorage = new Map();
      const mockWin = {
        addEventListener: () => {},
        localStorage: {
          getItem: (k) => (mockStorage.has(k) ? mockStorage.get(k) : null),
          setItem: (k, v) => mockStorage.set(k, String(v))
        }
      };
      mockWin.window = mockWin;
      vm.runInNewContext(appCtrlSrc, {
        window: mockWin,
        localStorage: mockWin.localStorage,
        document: undefined,
        setInterval: () => 0,
        clearInterval: () => {},
        setTimeout: () => 0,
        clearTimeout: () => {},
        console
      });
      const ctrlApi = mockWin.DagboAppControl;
      assert.ok(ctrlApi && typeof ctrlApi.resolveDumSpeechParams === "function");
      const pMale = ctrlApi.resolveDumSpeechParams({ dumVoice: "male", dumVoiceSpeed: 1, dumVoicePitch: 1, language: "en" });
      const pFemale = ctrlApi.resolveDumSpeechParams({ dumVoice: "female", dumVoiceSpeed: 1, dumVoicePitch: 1, language: "en" });
      const pCalm = ctrlApi.resolveDumSpeechParams({ dumVoice: "calm", dumVoiceSpeed: 1.15, dumVoicePitch: 1, language: "pidgin" });
      assert.ok(pMale.pitch < pFemale.pitch, "Male voice pitch must be lower than Female voice pitch");
      assert.ok(pCalm.rate > 0.86, "Custom speed slider must scale preset rate cleanly");
      const androidVoices = [
        { name: "English United States 1", lang: "en-US" },
        { name: "English United Kingdom 2", lang: "en-GB" },
        { name: "English Nigeria", lang: "en-NG" }
      ];
      const vPidgin = ctrlApi.pickDumSpeechVoice("pidgin", "en-NG", androidVoices);
      const vMale = ctrlApi.pickDumSpeechVoice("male", "en-NG", androidVoices);
      const vFemale = ctrlApi.pickDumSpeechVoice("female", "en-NG", androidVoices);
      assert.equal(vPidgin.lang, "en-NG", "Pidgin voice must select Nigerian English voice when installed");
      assert.notEqual(vMale.name, vFemale.name, "Male and Female fallback modes must pick distinct voices on multi-voice devices");
      const spoken = ctrlApi.formatDumSpeechText("**XAUUSD BUY** `2650`\n# Entry Plan\n```js\nconst x=1;\n```\nhttps://example.com");
      assert.equal(spoken.includes("**"), false);
      assert.equal(spoken.includes("https://"), false);
    }

    // Cleanup test Redis keys cleanly
    const redis = getRedis();
    await redis.del("dagbo:push:subscriptions");
    await redis.del("dagbo:whatsapp:subscribers");

    console.log("Integration tests passed (all 10 suites covering Twelve Data, scanner, cron, nav cleanup, heatmap, alerts, news WAT, hygiene, WhatsApp, and resilience).");
  } finally {
    global.fetch = origFetch;
  }
}

runTests().catch((err) => {
  console.error("Integration test failure:", err);
  process.exit(1);
});
