"use strict";

const crypto = require("crypto");
const webpush = require("web-push");
const { getRedis } = require("./redis");
const { configureVapid } = require("./vapid");
const alertMonitor = require("./alert-monitor");
const whatsapp = require("./whatsapp");
const confluence = require("../public/dagbo-confluence.js");
const {
  normalizePair,
  normalizeTf,
  validCandle,
  getLiveQuote,
  getLiveCandles,
  getApiCreditStatus,
  BINANCE_SYMBOLS,
  YAHOO_SYMBOLS
} = require("./live-market-feed");

const DEFAULT_WATCHLIST = [
  "XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USDJPY", "GBPJPY",
  "AUDUSD", "USDCHF", "USDCAD", "NZDUSD", "EURJPY", "EURGBP",
  "US30", "US100", "US500", "BTCUSD", "ETHUSD"
];
const TF_MS = { "5": 300000, "15": 900000, "30": 1800000, "60": 3600000, "240": 14400000 };
const TF_LABELS = { "5": "5m", "15": "15m", "30": "30m", "60": "1h", "240": "4h" };

const state = {
  enabled: true,
  scanning: false,
  intervalSec: 45,
  timeframe: "15",
  watchlist: DEFAULT_WATCHLIST.slice(),
  cursor: 0,
  activePair: null,
  lastTickAt: null,
  lastSuccessAt: null,
  lastError: null,
  lastProvider: null,
  consecutiveFailures: 0,
  scansCompleted: 0,
  signalsFoundCount: 0,
  latestByPair: Object.create(null),
  history: [],
  timer: null,
  bootTimer: null
};

function isSupportedPair(raw) {
  const pair = normalizePair(raw);
  return Boolean(pair && (BINANCE_SYMBOLS[pair] || YAHOO_SYMBOLS[pair]));
}

function decimalsForPair(pair) {
  const p = String(pair || "").toUpperCase();
  if (p === "XAUUSD" || p === "GOLD") return 2;
  if (p === "XAGUSD" || p === "SILVER" || p.includes("JPY")) return 3;
  if (p.includes("BTC") || p.includes("ETH") || /^(US30|US100|NAS100|US500)$/.test(p)) return 1;
  return 5;
}

function isMarketOpen(pair, now) {
  const p = String(pair || "").toUpperCase();
  if (p.includes("BTC") || p.includes("ETH")) return true;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(now || new Date());
  const v = {};
  parts.forEach(function (x) { v[x.type] = x.value; });
  const day = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[v.weekday];
  const minute = Number(v.hour) * 60 + Number(v.minute);
  if (/^(US30|US100|NAS100|US500)$/.test(p)) {
    return (day === 0 && minute >= 1080) || (day >= 1 && day <= 4) || (day === 5 && minute < 1020);
  }
  return (day === 0 && minute >= 1020) || (day >= 1 && day <= 4) || (day === 5 && minute < 1020);
}

async function resolveActiveWatchlist() {
  const redis = getRedis();
  const combined = new Set(state.watchlist);
  try {
    const ids = await redis.smembers("dagbo:push:subscriptions");
    for (const id of ids.slice(0, 12)) {
      const raw = await redis.get("dagbo:scan:pairs:" + id);
      if (!raw) continue;
      const list = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (Array.isArray(list)) {
        list.forEach(function (item) {
          const clean = normalizePair(item);
          if (isSupportedPair(clean)) combined.add(clean);
        });
      }
    }
  } catch (_) {}
  const list = Array.from(combined).slice(0, 24);
  return list.length ? list : DEFAULT_WATCHLIST.slice();
}

function parseClosedCandles(values, tfKey) {
  const barMs = TF_MS[tfKey] || 900000;
  const now = Date.now();
  return (Array.isArray(values) ? values : []).map(function (c) {
    const raw = String(c.datetime || "");
    const stamp = Date.parse(raw.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? "" : "Z"));
    return {
      datetime: c.datetime,
      stamp: stamp,
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number(c.volume || 0)
    };
  }).filter(function (c) {
    return Number.isFinite(c.stamp) &&
      c.stamp + barMs <= now &&
      validCandle(c);
  }).sort(function (a, b) {
    return a.stamp - b.stamp;
  }).slice(-110);
}

async function confirmLazyHtfDirection(pair, primaryTf) {
  const htf = primaryTf === "240" ? "1day" : (primaryTf === "60" ? "240" : "60");
  try {
    const feed = await getLiveCandles(pair, htf, 90, { autoScan: true });
    const closes = (feed && Array.isArray(feed.values) ? feed.values : [])
      .map(function (c) { return Number(c.close); })
      .filter(function (v) { return Number.isFinite(v) && v > 0; });
    if (closes.length < 50) return "WAIT";
    const ema = function (arr, period) {
      const k = 2 / (period + 1);
      let v = arr[0];
      for (let i = 1; i < arr.length; i++) v = arr[i] * k + v * (1 - k);
      return v;
    };
    const fast = ema(closes, 20), slow = ema(closes, 50), last = closes[closes.length - 1];
    return fast > slow && last > fast ? "BUY" : (fast < slow && last < fast ? "SELL" : "WAIT");
  } catch (_) {
    return "WAIT";
  }
}

async function broadcastPushEvent(dedupeSeed, title, body, tag, url, waOpts) {
  const waTask = whatsapp.broadcastWhatsAppEvent({
    category: (waOpts && waOpts.category) || "alerts",
    dedupeSeed: "autoscan|" + dedupeSeed,
    title: title,
    body: body,
    message: waOpts && waOpts.message ? waOpts.message : undefined,
    pair: waOpts && waOpts.pair ? waOpts.pair : undefined,
    dedupeSeconds: 7200
  }).catch(function () { return { sent: 0 }; });

  await configureVapid();
  const redis = getRedis();
  const dedupeHash = crypto.createHash("sha256").update(dedupeSeed).digest("hex").slice(0, 32);
  const claimed = await redis.set("dagbo:autoscan:push:" + dedupeHash, "1", { nx: true, ex: 7200 });
  if (claimed !== "OK") {
    const waRes = await waTask;
    return { sent: 0, duplicate: true, whatsapp: waRes };
  }
  const ids = await redis.smembers("dagbo:push:subscriptions");
  let sent = 0, failed = 0;
  const payload = JSON.stringify({ title, body, tag, url: url || "/signals.html" });

  for (const id of ids) {
    try {
      const raw = await redis.get("dagbo:push:sub:" + id);
      if (!raw) { await redis.srem("dagbo:push:subscriptions", id); continue; }
      const sub = typeof raw === "string" ? JSON.parse(raw) : raw;
      await webpush.sendNotification(sub, payload, { TTL: 900, urgency: "high" });
      sent++;
    } catch (err) {
      failed++;
      if (err && [404, 410].includes(err.statusCode)) {
        await redis.del("dagbo:push:sub:" + id);
        await redis.srem("dagbo:push:subscriptions", id);
      }
    }
  }
  const waRes = await waTask;
  return { sent, failed, devices: ids.length, whatsapp: waRes };
}

async function broadcastAutoSignal(item) {
  const dedupeSeed = [item.pair, item.timeframe, item.direction, item.candleTime || item.eventId].join("|");
  return broadcastPushEvent(
    dedupeSeed,
    "⚡ " + item.signal + " · " + item.pair + " (" + item.timeframeLabel + ")",
    "Entry " + item.entry + " · SL " + item.sl + " · TP1 " + item.tp1 + " · " + item.confidence + "% conf (" + item.provider + ")",
    "dagbo-auto-" + item.pair + "-" + item.direction + "-" + (item.candleTime || item.eventId),
    "/signals.html",
    {
      category: "signals",
      pair: item.pair,
      message: whatsapp.formatSignalWhatsAppText(item)
    }
  );
}

async function scanSinglePair(pair, tfKey) {
  if (!isMarketOpen(pair)) {
    const closedSnapshot = {
      pair: pair,
      timeframe: tfKey,
      timeframeLabel: TF_LABELS[tfKey] || tfKey,
      signal: "MARKET CLOSED",
      direction: "WAIT",
      marketClosed: true,
      scannedAt: new Date().toISOString()
    };
    state.latestByPair[pair] = closedSnapshot;
    return closedSnapshot;
  }

  // Free public feeds first, then credit-guarded Twelve Data failover if free feeds fail or return stale candles
  const candleData = await getLiveCandles(pair, tfKey, 120, { autoScan: true });
  if (candleData && candleData.stale) {
    throw new Error("Rejected stale candles for " + pair);
  }
  const closed = parseClosedCandles(candleData && candleData.values, tfKey);
  const minBars = tfKey === "5" ? 35 : 60;
  if (closed.length < minBars) {
    throw new Error("Insufficient valid closed bars (" + closed.length + "/" + minBars + ") for " + pair);
  }

  const profile = tfKey === "5" ? "scalp" : (tfKey === "240" ? "swing" : "intraday");
  const analysis = confluence.analyze(closed, pair, profile, {
    enabledGroups: ["Trend", "Momentum", "Volatility", "Volume", "Chart pattern", "Market structure"],
    confidenceThreshold: tfKey === "5" ? 65 : (tfKey === "240" ? 75 : 70)
  });
  if (!analysis) {
    throw new Error("Confluence analyzer returned empty result for " + pair);
  }

  let finalSignal = String(analysis.signal || "NO TRADE");
  let direction = finalSignal.indexOf("BUY") >= 0 ? "BUY" : (finalSignal.indexOf("SELL") >= 0 ? "SELL" : "WAIT");
  const dp = decimalsForPair(pair);
  let entry = analysis.entry != null ? Number(Number(analysis.entry).toFixed(dp)) : null;
  let sl = analysis.stopLoss != null ? Number(Number(analysis.stopLoss).toFixed(dp)) : null;
  let tp1 = analysis.takeProfit != null ? Number(Number(analysis.takeProfit).toFixed(dp)) : null;
  let tp2 = analysis.tp2 != null ? Number(Number(analysis.tp2).toFixed(dp)) : null;
  let quoteProvider = null;

  const liveQuote = await getLiveQuote(pair, { autoScan: true }).catch(function () { return null; });
  const latestReferencePrice = (liveQuote && Number.isFinite(Number(liveQuote.price)) && Number(liveQuote.price) > 0)
    ? Number(liveQuote.price)
    : Number(closed[closed.length - 1].close);

  // Lazy HTF confirmation + live quote alignment & geometry check when a setup appears
  if (direction === "BUY" || direction === "SELL") {
    const htfDir = await confirmLazyHtfDirection(pair, tfKey);
    if (htfDir !== "WAIT" && htfDir !== direction) {
      finalSignal = "NO TRADE";
      direction = "WAIT";
      entry = null;
      sl = null;
      tp1 = null;
      tp2 = null;
    } else {
      if (liveQuote && Number.isFinite(Number(liveQuote.price)) && entry !== null && sl !== null && tp1 !== null) {
        const shift = Number(liveQuote.price) - entry;
        entry = Number(Number(liveQuote.price).toFixed(dp));
        sl = Number((sl + shift).toFixed(dp));
        tp1 = Number((tp1 + shift).toFixed(dp));
        if (tp2 !== null) tp2 = Number((tp2 + shift).toFixed(dp));
        quoteProvider = liveQuote.provider;
      }
      if (!alertMonitor.isValidLevelGeometry(direction, entry, sl, tp1, tp2)) {
        finalSignal = "NO TRADE";
        direction = "WAIT";
        entry = null;
        sl = null;
        tp1 = null;
        tp2 = null;
      }
    }
  }

  // Evaluate background synced alerts and signal outcomes for this instrument using latest live price
  await alertMonitor.evaluateSyncedAlertsForMarket(pair, latestReferencePrice, direction).catch(function () {});

  const prev = state.latestByPair[pair] || null;
  const nowIso = new Date().toISOString();
  const expiresAt = (direction === "BUY" || direction === "SELL")
    ? new Date(Date.now() + alertMonitor.tfExpiryMs(tfKey)).toISOString()
    : null;

  const snapshot = {
    pair: pair,
    timeframe: tfKey,
    timeframeLabel: TF_LABELS[tfKey] || tfKey,
    signal: finalSignal,
    direction: direction,
    confidence: Number(analysis.confidence) || 0,
    quality: analysis.quality || "",
    entry: entry,
    sl: sl,
    tp1: tp1,
    tp2: tp2,
    expiresAt: expiresAt,
    candleTime: analysis.candleTime || (closed[closed.length - 1] && closed[closed.length - 1].datetime) || null,
    latestCandleTime: candleData.latestCandleTime || (closed[closed.length - 1] && closed[closed.length - 1].datetime) || null,
    candleAgeSeconds: Number.isFinite(candleData.candleAgeMs) ? Math.round(candleData.candleAgeMs / 1000) : null,
    marketDataType: candleData.marketDataType || "DIRECT",
    evidence: Array.isArray(analysis.evidence) ? analysis.evidence.slice(0, 4) : [],
    provider: quoteProvider || candleData.provider || "Public Feed",
    scannedAt: nowIso
  };

  // Detect lifecycle transitions for previously active signal (invalidated / expired)
  if (prev && (prev.direction === "BUY" || prev.direction === "SELL") && !prev.lifecycleNotified) {
    const crossedSl = prev.sl != null && Number.isFinite(latestReferencePrice) &&
      ((prev.direction === "BUY" && latestReferencePrice <= prev.sl) ||
       (prev.direction === "SELL" && latestReferencePrice >= prev.sl));
    const flipped = (direction === "BUY" || direction === "SELL") && direction !== prev.direction;
    const expired = prev.expiresAt && Date.now() >= Date.parse(prev.expiresAt) && direction === "WAIT";

    if (crossedSl || flipped) {
      prev.lifecycleNotified = true;
      await broadcastPushEvent(
        ["invalidated", pair, prev.direction, prev.candleTime || ""].join("|"),
        "❌ Signal Invalidated · " + pair,
        pair + " " + prev.direction + " setup invalidated (" + (crossedSl ? "price crossed SL " + prev.sl : "structure flipped to " + direction) + ").",
        "dagbo-invalidated-" + pair,
        "/alerts.html"
      ).catch(function () {});
    } else if (expired) {
      prev.lifecycleNotified = true;
      await broadcastPushEvent(
        ["expired", pair, prev.direction, prev.candleTime || ""].join("|"),
        "⌛ Signal Expired · " + pair,
        pair + " " + prev.direction + " (" + prev.timeframeLabel + ") validity window expired.",
        "dagbo-expired-" + pair,
        "/alerts.html"
      ).catch(function () {});
    }
  }

  state.latestByPair[pair] = snapshot;
  state.lastProvider = snapshot.provider;
  state.lastSuccessAt = nowIso;
  state.lastError = null;
  state.consecutiveFailures = 0;
  await alertMonitor.clearMarketDataFailure().catch(function () {});

  const sameCandleAndDirection = prev &&
    prev.direction === snapshot.direction &&
    prev.timeframe === snapshot.timeframe &&
    prev.candleTime &&
    snapshot.candleTime &&
    prev.candleTime === snapshot.candleTime;

  if ((direction === "BUY" || direction === "SELL") && !sameCandleAndDirection) {
    const eventId = "auto_" + pair + "_" + direction + "_" + Date.now();
    const alertItem = Object.assign({ eventId: eventId, detectedAt: snapshot.scannedAt }, snapshot);
    state.history.unshift(alertItem);
    if (state.history.length > 30) state.history = state.history.slice(0, 30);
    state.signalsFoundCount += 1;

    try {
      const redis = getRedis();
      await redis.set("dagbo:autoscan:history", JSON.stringify(state.history.slice(0, 30)), { ex: 60 * 60 * 24 * 3 });
    } catch (_) {}

    await broadcastAutoSignal(alertItem).catch(function () {});
  }

  return snapshot;
}

async function scanNextNow(pairOverride) {
  if (state.scanning) return { skipped: true, reason: "Scan already in progress" };
  state.scanning = true;
  let targetPair = null;
  try {
    const list = await resolveActiveWatchlist();
    targetPair = pairOverride ? normalizePair(pairOverride) : null;
    if (!targetPair || !isSupportedPair(targetPair)) {
      const openList = list.filter(function (p) { return isMarketOpen(p); });
      const pool = openList.length ? openList : list;
      targetPair = pool[state.cursor % pool.length];
      state.cursor = (state.cursor + 1) % Math.max(1, pool.length);
    }
    state.activePair = targetPair;
    state.lastTickAt = new Date().toISOString();
    const res = await scanSinglePair(targetPair, state.timeframe);
    state.scansCompleted += 1;
    return res;
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    state.consecutiveFailures += 1;
    state.lastError = { pair: targetPair || state.activePair, message: msg, at: new Date().toISOString() };
    if (targetPair || state.activePair) {
      const errPair = targetPair || state.activePair;
      state.latestByPair[errPair] = {
        pair: errPair,
        timeframe: state.timeframe,
        timeframeLabel: TF_LABELS[state.timeframe] || state.timeframe,
        signal: "DATA UNAVAILABLE",
        direction: "WAIT",
        marketDataUnavailable: true,
        error: msg,
        scannedAt: new Date().toISOString()
      };
      if (state.consecutiveFailures >= 2) {
        await alertMonitor.notifyMarketDataFailure([errPair], msg).catch(function () {});
      }
    }
    return { pair: targetPair || state.activePair, error: msg, marketDataUnavailable: true };
  } finally {
    state.scanning = false;
  }
}

function scheduleTimer() {
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
  if (!state.enabled) return;
  state.timer = setInterval(function () {
    scanNextNow().catch(function () {});
  }, Math.max(20000, state.intervalSec * 1000));
  if (typeof state.timer.unref === "function") state.timer.unref();
}

async function hydrateFromRedis() {
  try {
    const redis = getRedis();
    const raw = await redis.get("dagbo:autoscan:history");
    if (raw) {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (Array.isArray(parsed) && !state.history.length) {
        state.history = parsed.slice(0, 30);
      }
    }
  } catch (_) {}
}

function startAutoScanner() {
  hydrateFromRedis().catch(function () {});
  scheduleTimer();
  if (!state.bootTimer && state.enabled) {
    state.bootTimer = setTimeout(function () {
      scanNextNow().catch(function () {});
    }, 6000);
    if (typeof state.bootTimer.unref === "function") state.bootTimer.unref();
  }
  return getStatus();
}

function stopAutoScanner() {
  state.enabled = false;
  if (state.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
  if (state.bootTimer) {
    clearTimeout(state.bootTimer);
    state.bootTimer = null;
  }
}

function configure(opts) {
  const o = opts || {};
  if (typeof o.enabled === "boolean") state.enabled = o.enabled;
  if (o.intervalSec != null && Number.isFinite(Number(o.intervalSec))) {
    state.intervalSec = Math.max(20, Math.min(300, Math.round(Number(o.intervalSec))));
  }
  if (o.timeframe != null) {
    const normTf = normalizeTf(o.timeframe);
    if (normTf && TF_MS[normTf]) state.timeframe = normTf;
  }
  if (Array.isArray(o.pairs) && o.pairs.length) {
    const filtered = Array.from(new Set(o.pairs.map(normalizePair).filter(isSupportedPair))).slice(0, 24);
    if (filtered.length) state.watchlist = filtered;
  }
  scheduleTimer();
  return getStatus();
}

function getStatus() {
  const pool = state.watchlist.length ? state.watchlist : DEFAULT_WATCHLIST;
  const nextPair = pool[state.cursor % pool.length];
  return {
    enabled: state.enabled,
    paused: !state.enabled,
    scanning: state.scanning,
    intervalSec: state.intervalSec,
    timeframe: state.timeframe,
    timeframeLabel: TF_LABELS[state.timeframe] || state.timeframe,
    activePair: state.activePair,
    nextPair: nextPair,
    watchlist: pool,
    latestByPair: state.latestByPair,
    history: state.history,
    lastTickAt: state.lastTickAt,
    lastSuccessAt: state.lastSuccessAt,
    lastError: state.lastError,
    lastProvider: state.lastProvider,
    consecutiveFailures: state.consecutiveFailures,
    scansCompleted: state.scansCompleted,
    signalsFoundCount: state.signalsFoundCount,
    creditGuard: getApiCreditStatus()
  };
}

module.exports = {
  DEFAULT_WATCHLIST,
  startAutoScanner,
  stopAutoScanner,
  configure,
  getStatus,
  scanNextNow,
  scanSinglePair
};
