"use strict";

const BINANCE_SYMBOLS = {
  BTC: "BTCUSDT",
  BTCUSD: "BTCUSDT",
  BTCUSDT: "BTCUSDT",
  ETH: "ETHUSDT",
  ETHUSD: "ETHUSDT",
  ETHUSDT: "ETHUSDT"
};

const SWISSQUOTE_PAIRS = {
  XAUUSD: ["XAU", "USD"],
  GOLD: ["XAU", "USD"],
  XAGUSD: ["XAG", "USD"],
  SILVER: ["XAG", "USD"],
  EURUSD: ["EUR", "USD"],
  GBPUSD: ["GBP", "USD"],
  USDJPY: ["USD", "JPY"],
  GBPJPY: ["GBP", "JPY"],
  AUDUSD: ["AUD", "USD"],
  USDCHF: ["USD", "CHF"],
  USDCAD: ["USD", "CAD"],
  NZDUSD: ["NZD", "USD"],
  EURJPY: ["EUR", "JPY"],
  EURGBP: ["EUR", "GBP"]
};

const YAHOO_SYMBOLS = {
  XAUUSD: "GC=F",
  GOLD: "GC=F",
  XAGUSD: "SI=F",
  SILVER: "SI=F",
  EURUSD: "EURUSD=X",
  GBPUSD: "GBPUSD=X",
  USDJPY: "JPY=X",
  GBPJPY: "GBPJPY=X",
  AUDUSD: "AUDUSD=X",
  USDCHF: "CHF=X",
  USDCAD: "CAD=X",
  NZDUSD: "NZDUSD=X",
  EURJPY: "EURJPY=X",
  EURGBP: "EURGBP=X",
  USDSEK: "SEK=X",
  DXY: "DX-Y.NYB",
  US30: "YM=F",
  US100: "NQ=F",
  NAS100: "NQ=F",
  US500: "ES=F"
};

const TWELVE_DATA_SYMBOLS = {
  XAUUSD: "XAU/USD",
  GOLD: "XAU/USD",
  XAGUSD: "XAG/USD",
  SILVER: "XAG/USD",
  EURUSD: "EUR/USD",
  GBPUSD: "GBP/USD",
  USDJPY: "USD/JPY",
  GBPJPY: "GBP/JPY",
  AUDUSD: "AUD/USD",
  USDCHF: "USD/CHF",
  USDCAD: "USD/CAD",
  NZDUSD: "NZD/USD",
  EURJPY: "EUR/JPY",
  EURGBP: "EUR/GBP",
  BTCUSD: "BTC/USD",
  ETHUSD: "ETH/USD",
  US30: "DJI",
  US100: "IXIC",
  NAS100: "IXIC",
  US500: "SPX"
};

const TWELVE_TF_MAP = {
  "1": "1min",
  "5": "5min",
  "15": "15min",
  "30": "30min",
  "60": "1h",
  "240": "4h",
  "D": "1day",
  "1day": "1day",
  "W": "1week",
  "1week": "1week",
  "M": "1month",
  "1month": "1month"
};

const TIMEFRAME_MAP = {
  "1": { binance: "1m", yahoo: "1m", range: "1d", ms: 60000, fcs: "1m" },
  "5": { binance: "5m", yahoo: "5m", range: "5d", ms: 300000, fcs: "5m" },
  "15": { binance: "15m", yahoo: "15m", range: "5d", ms: 900000, fcs: "15m" },
  "30": { binance: "30m", yahoo: "30m", range: "1mo", ms: 1800000, fcs: "30m" },
  "60": { binance: "1h", yahoo: "1h", range: "1mo", ms: 3600000, fcs: "1h" },
  "240": { binance: "4h", yahoo: "1h", range: "3mo", ms: 14400000, fcs: "4h", aggregateFrom1h: true },
  "1day": { binance: "1d", yahoo: "1d", range: "1y", ms: 86400000, fcs: "1D" },
  "D": { binance: "1d", yahoo: "1d", range: "1y", ms: 86400000, fcs: "1D" },
  "1week": { binance: "1w", yahoo: "1wk", range: "5y", ms: 604800000, fcs: "1W" },
  "W": { binance: "1w", yahoo: "1wk", range: "5y", ms: 604800000, fcs: "1W" },
  "1month": { binance: "1M", yahoo: "1mo", range: "10y", ms: 2592000000, fcs: "1M" },
  "M": { binance: "1M", yahoo: "1mo", range: "10y", ms: 2592000000, fcs: "1M" }
};

function normalizePair(raw) {
  const clean = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean === "GOLD") return "XAUUSD";
  if (clean === "SILVER") return "XAGUSD";
  if (clean === "BTC") return "BTCUSD";
  if (clean === "ETH") return "ETHUSD";
  if (clean === "NAS100") return "US100";
  return clean;
}

function normalizeTf(raw) {
  const s = String(raw || "15").trim();
  const low = s.toLowerCase();
  if (low === "1m" || low === "1min") return "1";
  if (low === "5m" || low === "5min") return "5";
  if (low === "15m" || low === "15min") return "15";
  if (low === "30m" || low === "30min") return "30";
  if (low === "1h" || low === "60m" || low === "1hour") return "60";
  if (low === "4h" || low === "240m" || low === "4hour") return "240";
  if (low === "1d" || low === "d" || low === "daily" || low === "1day") return "1day";
  if (low === "1w" || low === "w" || low === "weekly" || low === "1week") return "1week";
  if (low === "1mo" || low === "mo" || low === "m" || low === "monthly" || low === "1month") return "1month";
  return TIMEFRAME_MAP[s] ? s : null;
}

async function fetchJsonWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, timeoutMs || 8500);
  try {
    const response = await fetch(url, Object.assign({
      headers: { "Accept": "application/json", "User-Agent": "Mozilla/5.0 DAGBO-SIGNAL" }
    }, options || {}, { signal: controller.signal }));
    const raw = await response.text();
    let data = {};
    try { data = raw ? JSON.parse(raw) : {}; }
    catch (_) { data = { message: String(raw || "Non-JSON provider response").slice(0, 240) }; }
    return { response, data };
  } finally {
    clearTimeout(timer);
  }
}

function formatUtcDatetime(ms) {
  return new Date(ms).toISOString().slice(0, 19).replace("T", " ");
}

function validCandle(c) {
  if (!c) return false;
  const o = Number(c.open), h = Number(c.high), l = Number(c.low), cl = Number(c.close);
  return [o, h, l, cl].every(Number.isFinite) && o > 0 && h > 0 && l > 0 && cl > 0 &&
    h >= l && h >= Math.max(o, cl) && l <= Math.min(o, cl);
}

function parseCandleTimestampMs(rawDatetime) {
  const raw = String(rawDatetime || "").trim();
  if (!raw) return NaN;
  const iso = raw.includes("T") ? raw : raw.replace(" ", "T");
  const withTz = /(?:Z|[+-]\d\d:?\d\d)$/i.test(iso) ? iso : iso + "Z";
  return Date.parse(withTz);
}

function isInstrumentMarketOpen(pair, nowDate) {
  const p = normalizePair(pair);
  if (p.includes("BTC") || p.includes("ETH")) return true;
  const now = nowDate instanceof Date ? nowDate : new Date(nowDate || Date.now());
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    weekday: "short",
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(now);
  const v = {};
  parts.forEach(function (x) { v[x.type] = x.value; });
  const day = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[v.weekday];
  const month = Number(v.month);
  const dayOfMonth = Number(v.day);
  const minute = Number(v.hour) * 60 + Number(v.minute);

  // Global major market holidays (metals, FX, US indices)
  if (month === 12 && dayOfMonth === 24 && minute >= 13 * 60) return false; // Christmas Eve early close
  if (month === 12 && dayOfMonth === 25 && minute < 18 * 60) return false;  // Christmas Day closure
  if (month === 12 && dayOfMonth === 31 && minute >= 17 * 60) return false; // New Year's Eve close
  if (month === 1 && dayOfMonth === 1 && minute < 18 * 60) return false;    // New Year's Day closure

  if (/^(US30|US100|US500)$/.test(p)) {
    return (day === 0 && minute >= 1080) || (day >= 1 && day <= 4) || (day === 5 && minute < 1020);
  }
  return (day === 0 && minute >= 1020) || (day >= 1 && day <= 4) || (day === 5 && minute < 1020);
}

function maxOpenStaleMsForTf(tfKey) {
  if (tfKey === "1") return 25 * 60 * 1000;
  if (tfKey === "5") return 45 * 60 * 1000;
  if (tfKey === "15") return 90 * 60 * 1000;
  if (tfKey === "30") return 3 * 60 * 60 * 1000;
  if (tfKey === "60") return 6 * 60 * 60 * 1000;
  if (tfKey === "240") return 16 * 60 * 60 * 1000;
  if (tfKey === "1day" || tfKey === "D") return 5 * 86400000;
  if (tfKey === "1week" || tfKey === "W") return 14 * 86400000;
  return 45 * 86400000;
}

function validateCandleSeries(values, tfKey, pair, opts) {
  const o = opts || {};
  const now = Number.isFinite(o.nowMs) ? o.nowMs : Date.now();
  const cfg = TIMEFRAME_MAP[tfKey] || { ms: 900000 };
  const barMs = cfg.ms || 900000;
  const maxFutureMs = Math.max(barMs * 2, 15 * 60 * 1000);
  const byTime = new Map();

  for (const row of (Array.isArray(values) ? values : [])) {
    if (!validCandle(row)) continue;
    const ms = parseCandleTimestampMs(row.datetime);
    if (!Number.isFinite(ms)) continue;
    if (ms > now + maxFutureMs) continue;
    byTime.set(ms, {
      datetime: formatUtcDatetime(ms),
      open: String(row.open),
      high: String(row.high),
      low: String(row.low),
      close: String(row.close),
      volume: String(row.volume || 0),
      _ms: ms
    });
  }

  const sorted = Array.from(byTime.values()).sort(function (a, b) { return a._ms - b._ms; });
  const minBars = Number.isFinite(o.minBars) ? o.minBars : 15;
  if (sorted.length < minBars) {
    return { ok: false, reason: "Insufficient valid candles (" + sorted.length + "/" + minBars + ") for " + pair, stale: true, values: [] };
  }

  // Reject flat/frozen feed (e.g. >= 85% of the last 12 bars having zero high-low range)
  const sampleTail = sorted.slice(-Math.min(12, sorted.length));
  const flatBars = sampleTail.filter(function (c) { return Number(c.high) === Number(c.low); }).length;
  if (sampleTail.length >= 10 && flatBars / sampleTail.length >= 0.85 && tfKey !== "1") {
    return { ok: false, reason: "Flat or frozen candle feed detected for " + pair, stale: true, values: [] };
  }

  const latest = sorted[sorted.length - 1];
  const ageSinceBarEndMs = Math.max(0, now - (latest._ms + barMs));
  const marketOpen = o.forceOpenCheck === true ? true : isInstrumentMarketOpen(pair, new Date(now));
  const staleLimitMs = Number.isFinite(o.maxStaleMs) ? o.maxStaleMs : maxOpenStaleMsForTf(tfKey);
  const isStale = Boolean(marketOpen && o.checkFreshness !== false && ageSinceBarEndMs > staleLimitMs);

  const cleaned = sorted.map(function (c) {
    return { datetime: c.datetime, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume };
  });

  if (isStale) {
    return {
      ok: false,
      stale: true,
      ageMs: ageSinceBarEndMs,
      latestCandleTime: latest.datetime,
      reason: "Stale candles for " + pair + " (" + tfKey + "): latest bar " + latest.datetime + " is " + Math.round(ageSinceBarEndMs / 60000) + "m old",
      values: cleaned
    };
  }

  return {
    ok: true,
    stale: false,
    ageMs: ageSinceBarEndMs,
    latestCandleTime: latest.datetime,
    values: cleaned
  };
}

function aggregateFourHourCandles(hourly) {
  const buckets = new Map();
  for (const bar of hourly) {
    const ms = Date.parse(String(bar.datetime).replace(" ", "T") + "Z");
    if (!Number.isFinite(ms)) continue;
    const bucketStart = Math.floor(ms / 14400000) * 14400000;
    const existing = buckets.get(bucketStart);
    const o = Number(bar.open), h = Number(bar.high), l = Number(bar.low), c = Number(bar.close), v = Number(bar.volume || 0);
    if (!existing) {
      buckets.set(bucketStart, { datetime: formatUtcDatetime(bucketStart), open: o, high: h, low: l, close: c, volume: v });
    } else {
      existing.high = Math.max(existing.high, h);
      existing.low = Math.min(existing.low, l);
      existing.close = c;
      existing.volume += v;
    }
  }
  return Array.from(buckets.values()).map(function (b) {
    return {
      datetime: b.datetime,
      open: String(b.open),
      high: String(b.high),
      low: String(b.low),
      close: String(b.close),
      volume: String(b.volume)
    };
  });
}

const TWELVE_DATA_DAILY_CAP = 150;
const TWELVE_DATA_AUTOSCAN_DAILY_CAP = 90;
const TWELVE_DATA_MINUTE_CAP = 6;
const TWELVE_DATA_AUTOSCAN_MINUTE_CAP = 5;
const creditState = {
  day: new Date().toISOString().slice(0, 10),
  dailyCount: 0,
  autoScanDailyCount: 0,
  minuteTimestamps: [],
  autoScanMinuteTimestamps: [],
  blockedUntil: 0,
  lastBlockReason: null,
  freeCallsCount: 0,
  lastProviderUsed: null,
  lastTwelveDataAt: null,
  lastFallbackReason: null
};

function getTwelveDataKey(overrideKey) {
  const candidate = String(overrideKey || process.env.TWELVE_DATA_API_KEY || process.env.TWELVE_DATA_KEY || "").trim();
  if (!candidate || candidate.length < 10 || /^(your_|placeholder|changeme|none|null)/i.test(candidate)) return "";
  return candidate;
}

function resetCreditDayIfNeeded() {
  const today = new Date().toISOString().slice(0, 10);
  if (creditState.day !== today) {
    creditState.day = today;
    creditState.dailyCount = 0;
    creditState.autoScanDailyCount = 0;
  }
}

function twelveDataBlockReason(opts) {
  const o = opts || {};
  if (o.skipTwelveData === true) return { code: "SKIPPED", message: "Failover skipped for this request" };
  if (!getTwelveDataKey(o.overrideKey)) return { code: "NO_KEY", message: "Twelve Data API key not configured" };
  const now = Date.now();
  if (now < creditState.blockedUntil) return { code: "CIRCUIT_OPEN", message: creditState.lastBlockReason || "Twelve Data credit guard paused" };
  resetCreditDayIfNeeded();
  if (creditState.dailyCount >= TWELVE_DATA_DAILY_CAP) return { code: "DAILY_CAP", message: "Daily Twelve Data failover cap reached" };
  creditState.minuteTimestamps = creditState.minuteTimestamps.filter(function (ts) { return now - ts < 60000; });
  creditState.autoScanMinuteTimestamps = creditState.autoScanMinuteTimestamps.filter(function (ts) { return now - ts < 60000; });
  if (o.autoScan) {
    if (creditState.autoScanDailyCount >= TWELVE_DATA_AUTOSCAN_DAILY_CAP) return { code: "DAILY_CAP", message: "Daily auto-scan failover cap reached" };
    if (creditState.autoScanMinuteTimestamps.length >= TWELVE_DATA_AUTOSCAN_MINUTE_CAP) return { code: "RATE_LIMITED", message: "Per-minute auto-scan failover limit reached (" + TWELVE_DATA_AUTOSCAN_MINUTE_CAP + "/min). Retry in under a minute." };
  }
  if (creditState.minuteTimestamps.length >= TWELVE_DATA_MINUTE_CAP) {
    return { code: "RATE_LIMITED", message: "Per-minute failover limit reached (" + TWELVE_DATA_MINUTE_CAP + "/min). Retry in under a minute." };
  }
  return null;
}

function canUseTwelveDataCredit(opts) {
  return twelveDataBlockReason(opts) === null;
}

function recordTwelveDataCall(opts) {
  resetCreditDayIfNeeded();
  const now = Date.now();
  creditState.dailyCount += 1;
  creditState.minuteTimestamps.push(now);
  creditState.lastTwelveDataAt = new Date(now).toISOString();
  if (opts && opts.autoScan) {
    creditState.autoScanDailyCount += 1;
    creditState.autoScanMinuteTimestamps.push(now);
  }
}

function tripTwelveDataCircuit(reason) {
  creditState.blockedUntil = Date.now() + 60 * 60 * 1000;
  creditState.lastBlockReason = String(reason || "Rate/credit limit protection active").slice(0, 140);
}

function recordFreeFeedCall(providerName) {
  creditState.freeCallsCount += 1;
  if (providerName) creditState.lastProviderUsed = providerName;
}

function getApiCreditStatus() {
  resetCreditDayIfNeeded();
  const now = Date.now();
  creditState.minuteTimestamps = creditState.minuteTimestamps.filter(function (ts) { return now - ts < 60000; });
  creditState.autoScanMinuteTimestamps = creditState.autoScanMinuteTimestamps.filter(function (ts) { return now - ts < 60000; });
  const keyConfigured = Boolean(getTwelveDataKey());
  return {
    feedMode: keyConfigured
      ? "Free Public Feeds First + Credit-Guarded Twelve Data Failover"
      : "Zero-Credit Public Feeds (Binance / Swissquote / Yahoo)",
    twelveDataConfigured: keyConfigured,
    autoScanUsesPaidCredits: keyConfigured,
    paidCreditsUsedToday: creditState.dailyCount,
    autoScanCreditsUsedToday: creditState.autoScanDailyCount,
    autoScanDailyCap: TWELVE_DATA_AUTOSCAN_DAILY_CAP,
    paidDailyCap: TWELVE_DATA_DAILY_CAP,
    paidMinuteCap: TWELVE_DATA_MINUTE_CAP,
    paidCallsLastMinute: creditState.minuteTimestamps.length,
    circuitBreakerActive: now < creditState.blockedUntil,
    circuitBreakerReason: now < creditState.blockedUntil ? creditState.lastBlockReason : null,
    freeFeedCalls: creditState.freeCallsCount,
    lastProviderUsed: creditState.lastProviderUsed,
    lastTwelveDataAt: creditState.lastTwelveDataAt,
    lastFallbackReason: creditState.lastFallbackReason
  };
}

async function fetchTwelveDataQuote(pair, overrideKey, opts) {
  if (!canUseTwelveDataCredit(Object.assign({}, opts, { overrideKey }))) return null;
  const apiKey = getTwelveDataKey(overrideKey);
  if (!apiKey) return null;
  recordTwelveDataCall(opts);
  const sym = TWELVE_DATA_SYMBOLS[pair] || pair;
  const url = "https://api.twelvedata.com/price?symbol=" + encodeURIComponent(sym) + "&apikey=" + encodeURIComponent(apiKey);
  const { response, data } = await fetchJsonWithTimeout(url, {}, 5500);
  if (response.status === 429 || (data && data.status === "error" && /credit|limit|quota|exceeded|too many/i.test(String(data.message || "")))) {
    tripTwelveDataCircuit((data && data.message) || ("HTTP " + response.status));
    return null;
  }
  const price = Number(data && data.price);
  if (response.ok && Number.isFinite(price) && price > 0) {
    creditState.lastProviderUsed = "Twelve Data API";
    return {
      pair,
      symbol: sym,
      price,
      provider: "Twelve Data API",
      quoteTime: new Date().toISOString()
    };
  }
  return null;
}

async function fetchTwelveDataCandles(pair, tfKey, limit, overrideKey, opts) {
  if (!canUseTwelveDataCredit(Object.assign({}, opts, { overrideKey }))) {
    throw new Error("Twelve Data credit guard active or API key unavailable");
  }
  const apiKey = getTwelveDataKey(overrideKey);
  if (!apiKey) throw new Error("TWELVE_DATA_API_KEY is not configured");
  recordTwelveDataCall(opts);
  const sym = TWELVE_DATA_SYMBOLS[pair] || pair;
  const interval = TWELVE_TF_MAP[tfKey] || "15min";
  const count = Math.max(30, Math.min(300, Number(limit) || 120));
  const url = "https://api.twelvedata.com/time_series?symbol=" + encodeURIComponent(sym) +
    "&interval=" + encodeURIComponent(interval) + "&outputsize=" + count + "&apikey=" + encodeURIComponent(apiKey);
  const { response, data } = await fetchJsonWithTimeout(url, {}, 8500);
  if (response.status === 429 || (data && data.status === "error" && /credit|limit|quota|exceeded|too many/i.test(String(data.message || "")))) {
    tripTwelveDataCircuit((data && data.message) || ("HTTP " + response.status));
    throw new Error((data && data.message) || "Twelve Data credit limit reached");
  }
  if (!response.ok || data.status === "error" || !Array.isArray(data.values)) {
    throw new Error((data && data.message) || "Twelve Data returned invalid candle response");
  }
  const validated = validateCandleSeries(data.values.map(function (row) {
    return {
      datetime: String(row.datetime || ""),
      open: String(row.open),
      high: String(row.high),
      low: String(row.low),
      close: String(row.close),
      volume: String(row.volume || 0)
    };
  }), tfKey, pair, { minBars: 15 });

  if (!validated.ok) {
    throw new Error("Twelve Data candles rejected for " + pair + ": " + validated.reason);
  }
  creditState.lastProviderUsed = "Twelve Data API";
  return {
    pair,
    symbol: sym,
    timeframe: tfKey,
    provider: "Twelve Data API",
    providerExchange: "TwelveData",
    marketDataType: "DIRECT",
    marketOpen: isInstrumentMarketOpen(pair),
    latestCandleTime: validated.latestCandleTime,
    candleAgeMs: validated.ageMs,
    stale: false,
    values: validated.values
  };
}

const TV_METAL_TICKERS = {
  XAUUSD: "OANDA:XAUUSD",
  GOLD: "OANDA:XAUUSD",
  XAGUSD: "OANDA:XAGUSD",
  SILVER: "OANDA:XAGUSD"
};

async function fetchTradingViewMetalAnchor(pair, tfKey) {
  const ticker = TV_METAL_TICKERS[pair];
  if (!ticker) return null;
  const tvColSuffix = { "1": "|1", "5": "|5", "15": "|15", "30": "|30", "60": "|60", "240": "|240", "1day": "", "D": "" };
  const suffix = Object.prototype.hasOwnProperty.call(tvColSuffix, tfKey || "1day") ? tvColSuffix[tfKey || "1day"] : "";
  const columns = ["open" + suffix, "high" + suffix, "low" + suffix, "close" + suffix, "time"];
  const { response, data } = await fetchJsonWithTimeout("https://scanner.tradingview.com/cfd/scan", {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": "Mozilla/5.0 DAGBO-SIGNAL" },
    body: JSON.stringify({ symbols: { tickers: [ticker] }, columns })
  }, 4500);
  const row = response.ok && data && Array.isArray(data.data) && data.data[0] && Array.isArray(data.data[0].d) ? data.data[0].d : null;
  if (!row || row.length < 5) return null;
  const open = Number(row[0]), high = Number(row[1]), low = Number(row[2]), close = Number(row[3]), timeSec = Number(row[4]);
  if (![open, high, low, close].every(function (x) { return Number.isFinite(x) && x > 0; })) return null;
  if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) return null;
  return {
    pair,
    ticker,
    symbol: ticker,
    open,
    high,
    low,
    close,
    price: Number(close.toFixed(pair === "XAUUSD" ? 2 : 3)),
    timeSec: Number.isFinite(timeSec) && timeSec > 0 ? timeSec : null,
    provider: "TradingView OANDA Spot Feed",
    quoteTime: Number.isFinite(timeSec) && timeSec > 0 ? new Date(timeSec * 1000).toISOString() : new Date().toISOString()
  };
}

async function fetchSwissquoteSpot(pair) {
  const parts = SWISSQUOTE_PAIRS[pair];
  if (!parts) return null;
  const url = "https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/" + parts[0] + "/" + parts[1];
  const { response, data } = await fetchJsonWithTimeout(url, {}, 5000);
  if (!response.ok || !Array.isArray(data) || !data.length) return null;
  const profile = data[0] && Array.isArray(data[0].spreadProfilePrices) ? data[0].spreadProfilePrices[0] : null;
  if (!profile) return null;
  const bid = Number(profile.bid), ask = Number(profile.ask);
  if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) return null;
  const mid = (bid + ask) / 2;
  return {
    pair,
    symbol: parts[0] + "/" + parts[1],
    price: Number(mid.toFixed(pair === "XAUUSD" ? 2 : (pair === "XAGUSD" || /JPY$/.test(pair)) ? 3 : 5)),
    bid,
    ask,
    provider: "Swissquote Real-Time Spot Feed",
    quoteTime: new Date().toISOString()
  };
}

async function fetchBinanceQuote(pair) {
  const binanceSymbol = BINANCE_SYMBOLS[pair];
  if (!binanceSymbol) return null;
  const url = "https://data-api.binance.vision/api/v3/ticker/price?symbol=" + encodeURIComponent(binanceSymbol);
  const { response, data } = await fetchJsonWithTimeout(url, {}, 6000);
  const price = Number(data && data.price);
  if (!response.ok || !Number.isFinite(price) || price <= 0) {
    throw new Error("Binance public ticker returned no valid live quote");
  }
  return {
    pair,
    symbol: binanceSymbol,
    price,
    provider: "Binance Public Spot Feed",
    quoteTime: new Date().toISOString()
  };
}

async function fetchYahooQuote(pair) {
  const ySym = YAHOO_SYMBOLS[pair];
  if (!ySym) return null;
  const url = "https://query1.finance.yahoo.com/v8/finance/chart/" + encodeURIComponent(ySym) + "?interval=1m&range=1d";
  const { response, data } = await fetchJsonWithTimeout(url, {}, 6500);
  const meta = data && data.chart && data.chart.result && data.chart.result[0] && data.chart.result[0].meta;
  const price = Number(meta && meta.regularMarketPrice);
  if (!response.ok || !Number.isFinite(price) || price <= 0) return null;
  const marketTimeSec = Number(meta && meta.regularMarketTime);
  if (Number.isFinite(marketTimeSec) && marketTimeSec > 0 && isInstrumentMarketOpen(pair)) {
    const ageMs = Date.now() - marketTimeSec * 1000;
    if (ageMs > 2 * 60 * 60 * 1000) {
      throw new Error("Yahoo quote for " + pair + " is stale (" + Math.round(ageMs / 60000) + "m old)");
    }
  }
  return {
    pair,
    symbol: ySym,
    price,
    provider: "Yahoo Finance Public Feed",
    quoteTime: Number.isFinite(marketTimeSec) && marketTimeSec > 0
      ? new Date(marketTimeSec * 1000).toISOString()
      : new Date().toISOString()
  };
}

async function getLiveQuote(rawPair, keyOrOptions) {
  const pair = normalizePair(rawPair);
  const opts = typeof keyOrOptions === "string" ? { overrideKey: keyOrOptions } : (keyOrOptions || {});

  // 1. Always prefer unlimited zero-credit public feeds first
  if (BINANCE_SYMBOLS[pair]) {
    try {
      const bq = await fetchBinanceQuote(pair);
      if (bq) { recordFreeFeedCall(bq.provider); return bq; }
    } catch (err) {
      creditState.lastFallbackReason = String(err && err.message || err);
    }
  }
  if (TV_METAL_TICKERS[pair]) {
    try {
      const tvq = await fetchTradingViewMetalAnchor(pair, "1");
      if (tvq) { recordFreeFeedCall(tvq.provider); return tvq; }
    } catch (err) {
      creditState.lastFallbackReason = String(err && err.message || err);
    }
  }
  if (SWISSQUOTE_PAIRS[pair]) {
    try {
      const sq = await fetchSwissquoteSpot(pair);
      if (sq) { recordFreeFeedCall(sq.provider); return sq; }
    } catch (err) {
      creditState.lastFallbackReason = String(err && err.message || err);
    }
  }
  try {
    const yq = await fetchYahooQuote(pair);
    if (yq) { recordFreeFeedCall(yq.provider); return yq; }
  } catch (err) {
    creditState.lastFallbackReason = String(err && err.message || err);
  }

  // 2. Credit-guarded Twelve Data failover when free public feeds failed or went stale
  if (canUseTwelveDataCredit(opts)) {
    try {
      const td = await fetchTwelveDataQuote(pair, opts.overrideKey, opts);
      if (td) return td;
    } catch (err) {
      creditState.lastFallbackReason = String(err && err.message || err);
    }
  }
  throw new Error("No live public price available for " + pair);
}

async function fetchBinanceCandles(pair, tfKey, limit) {
  const binanceSymbol = BINANCE_SYMBOLS[pair];
  const cfg = TIMEFRAME_MAP[tfKey];
  if (!binanceSymbol || !cfg) throw new Error("Unsupported crypto pair or timeframe");
  const count = Math.max(60, Math.min(250, Number(limit) || 120));
  const url = "https://data-api.binance.vision/api/v3/klines?symbol=" +
    encodeURIComponent(binanceSymbol) + "&interval=" + encodeURIComponent(cfg.binance) + "&limit=" + count;
  const { response, data } = await fetchJsonWithTimeout(url, {}, 8500);
  if (!response.ok || !Array.isArray(data) || data.length < 20) {
    throw new Error((data && data.msg) || "Binance returned insufficient candles");
  }
  const rawValues = data.map(function (row) {
    return {
      datetime: formatUtcDatetime(Number(row[0])),
      open: String(row[1]),
      high: String(row[2]),
      low: String(row[3]),
      close: String(row[4]),
      volume: String(row[5] || 0)
    };
  });
  const validated = validateCandleSeries(rawValues, tfKey, pair, { minBars: 20 });
  if (!validated.ok) throw new Error(validated.reason);
  return {
    pair,
    symbol: binanceSymbol,
    timeframe: tfKey,
    provider: "Binance Public Spot Feed",
    providerExchange: "Binance",
    marketDataType: "DIRECT",
    marketOpen: true,
    latestCandleTime: validated.latestCandleTime,
    candleAgeMs: validated.ageMs,
    stale: false,
    values: validated.values
  };
}

async function fetchYahooCandles(pair, tfKey, limit) {
  const ySym = YAHOO_SYMBOLS[pair];
  const cfg = TIMEFRAME_MAP[tfKey];
  if (!ySym || !cfg) throw new Error("Unsupported market or timeframe");
  const url = "https://query1.finance.yahoo.com/v8/finance/chart/" +
    encodeURIComponent(ySym) + "?interval=" + encodeURIComponent(cfg.yahoo) + "&range=" + encodeURIComponent(cfg.range);
  const { response, data } = await fetchJsonWithTimeout(url, {}, 8500);
  const result = data && data.chart && data.chart.result && data.chart.result[0];
  const timestamps = result && Array.isArray(result.timestamp) ? result.timestamp : [];
  const quote = result && result.indicators && result.indicators.quote && result.indicators.quote[0];
  if (!response.ok || !timestamps.length || !quote) {
    throw new Error("Yahoo Finance returned no candle history for " + pair);
  }
  const opens = quote.open || [], highs = quote.high || [], lows = quote.low || [], closes = quote.close || [], vols = quote.volume || [];
  const rawStepSec = cfg.aggregateFrom1h ? 3600 : Math.floor((cfg.ms || 60000) / 1000);
  let values = [];
  for (let i = 0; i < timestamps.length; i++) {
    const tsSec = Number(timestamps[i]);
    const ms = tsSec * 1000;
    const o = Number(opens[i]), h = Number(highs[i]), l = Number(lows[i]), cl = Number(closes[i]), vol = Number(vols[i] || 0);
    const isSyntheticCloseTick = rawStepSec <= 3600 && Number.isFinite(tsSec) && (tsSec % rawStepSec !== 0) &&
      o === h && h === l && l === cl && vol === 0;
    if (isSyntheticCloseTick) continue;
    const bar = {
      datetime: formatUtcDatetime(ms),
      open: String(opens[i]),
      high: String(highs[i]),
      low: String(lows[i]),
      close: String(closes[i]),
      volume: String(vols[i] || 0)
    };
    if (validCandle(bar)) values.push(bar);
  }
  if (cfg.aggregateFrom1h) {
    values = aggregateFourHourCandles(values);
  }

  let spotAligned = false;
  let spotProviderLabel = "Yahoo Finance Public Feed";
  if ((pair === "XAUUSD" || pair === "XAGUSD") && values.length) {
    const decimals = pair === "XAUUSD" ? 2 : 3;
    let tvAnchor = null;
    try {
      tvAnchor = await fetchTradingViewMetalAnchor(pair, tfKey);
    } catch (_) {}

    if (tvAnchor && Number.isFinite(tvAnchor.price)) {
      const lastClose = Number(values[values.length - 1].close);
      if (lastClose > 0 && Math.abs(tvAnchor.price - lastClose) / tvAnchor.price < 0.03) {
        const offset = tvAnchor.price - lastClose;
        values = values.map(function (b, idx) {
          if (idx === values.length - 1 && ["1", "5", "15", "30", "60", "240", "1day", "D"].includes(tfKey)) {
            return {
              datetime: b.datetime,
              open: tvAnchor.open.toFixed(decimals),
              high: tvAnchor.high.toFixed(decimals),
              low: tvAnchor.low.toFixed(decimals),
              close: tvAnchor.close.toFixed(decimals),
              volume: b.volume
            };
          }
          return {
            datetime: b.datetime,
            open: (Number(b.open) + offset).toFixed(decimals),
            high: (Number(b.high) + offset).toFixed(decimals),
            low: (Number(b.low) + offset).toFixed(decimals),
            close: (Number(b.close) + offset).toFixed(decimals),
            volume: b.volume
          };
        });
        spotAligned = true;
        spotProviderLabel = "TradingView OANDA Spot + Yahoo History";
      }
    }

    if (!spotAligned) {
      try {
        const sq = await fetchSwissquoteSpot(pair);
        const lastClose = Number(values[values.length - 1].close);
        if (sq && Number.isFinite(sq.price) && lastClose > 0 && Math.abs(sq.price - lastClose) / sq.price < 0.03) {
          const offset = sq.price - lastClose;
          values = values.map(function (b) {
            return {
              datetime: b.datetime,
              open: (Number(b.open) + offset).toFixed(decimals),
              high: (Number(b.high) + offset).toFixed(decimals),
              low: (Number(b.low) + offset).toFixed(decimals),
              close: (Number(b.close) + offset).toFixed(decimals),
              volume: b.volume
            };
          });
          spotAligned = true;
          spotProviderLabel = "Yahoo Finance + Swissquote Spot";
        }
      } catch (_) {}
    }
  }

  const maxCount = Math.max(40, Math.min(300, Number(limit) || 140));
  if (values.length > maxCount) values = values.slice(-maxCount);
  const validated = validateCandleSeries(values, tfKey, pair, { minBars: 15 });
  if (!validated.ok) {
    throw new Error(validated.reason);
  }

  return {
    pair,
    symbol: spotAligned && TV_METAL_TICKERS[pair] && spotProviderLabel.indexOf("TradingView") === 0 ? TV_METAL_TICKERS[pair] : ySym,
    timeframe: tfKey,
    provider: spotProviderLabel,
    providerExchange: spotAligned && spotProviderLabel.indexOf("TradingView") === 0 ? "OANDA" : ((result.meta && result.meta.exchangeName) || "Public Market Feed"),
    marketDataType: ["US30", "US100", "US500"].includes(pair) ? "INDEX_FUTURES" : "DIRECT",
    marketOpen: isInstrumentMarketOpen(pair),
    latestCandleTime: validated.latestCandleTime,
    candleAgeMs: validated.ageMs,
    stale: false,
    values: validated.values
  };
}

async function fetchFcsCandles(pair, tfKey) {
  const key = process.env.FCS_API_KEY || process.env.FCS_ACCESS_KEY || process.env.FCS_API_ACCESS_KEY || process.env.FCSAPI_ACCESS_KEY;
  const cfg = TIMEFRAME_MAP[tfKey];
  if (!key || !cfg || !cfg.fcs) return null;
  const isMetal = pair === "XAUUSD" || pair === "XAGUSD";
  const fcsSymbol = pair === "XAGUSD" ? "SILVER" : pair;
  const type = isMetal ? "&type=commodity" : "";
  const url = "https://api-v4.fcsapi.com/forex/history?symbol=" + encodeURIComponent(fcsSymbol) +
    "&period=" + encodeURIComponent(cfg.fcs) + "&length=120&is_chart=0" + type +
    "&access_key=" + encodeURIComponent(key);
  const { response, data } = await fetchJsonWithTimeout(url, {}, 4000);
  if (!response.ok || data.status === false || data.status === "error" || (data.code !== undefined && Number(data.code) !== 200)) {
    return null;
  }
  const source = data && data.response;
  const rows = Array.isArray(source) ? source : (source && typeof source === "object" ? Object.values(source) : []);
  const mapped = rows.map(function (row) {
    const rawTime = row.tm || row.datetime || row.date || row.time;
    const numericTime = Number(row.t || row.timestamp || rawTime);
    const date = Number.isFinite(numericTime) && numericTime > 1000000000
      ? new Date(numericTime * (numericTime < 100000000000 ? 1000 : 1))
      : new Date(String(rawTime || ""));
    if (!Number.isFinite(date.getTime())) return null;
    return {
      datetime: formatUtcDatetime(date.getTime()),
      open: String(row.o ?? row.open),
      high: String(row.h ?? row.high),
      low: String(row.l ?? row.low),
      close: String(row.c ?? row.close),
      volume: String(row.v ?? row.volume ?? 0)
    };
  }).filter(Boolean);
  const validated = validateCandleSeries(mapped, tfKey, pair, { minBars: 20 });
  if (!validated.ok) return null;
  creditState.lastProviderUsed = "FCS Public API";
  return {
    pair,
    symbol: fcsSymbol,
    timeframe: tfKey,
    provider: "FCS Public API",
    providerExchange: "FCS",
    marketDataType: "DIRECT",
    marketOpen: isInstrumentMarketOpen(pair),
    latestCandleTime: validated.latestCandleTime,
    candleAgeMs: validated.ageMs,
    stale: false,
    values: validated.values
  };
}

async function getLiveCandles(rawPair, rawTf, limit, keyOrOptions) {
  const pair = normalizePair(rawPair);
  const tfKey = normalizeTf(rawTf);
  if (!tfKey) throw new Error("Unsupported timeframe");
  const opts = typeof keyOrOptions === "string" ? { overrideKey: keyOrOptions } : (keyOrOptions || {});

  let primaryError = null;

  // 1. Always try unlimited zero-credit public feeds first
  if (BINANCE_SYMBOLS[pair]) {
    try {
      const bc = await fetchBinanceCandles(pair, tfKey, limit);
      if (bc) { recordFreeFeedCall(bc.provider); return bc; }
    } catch (err) {
      primaryError = err;
    }
  }
  if (YAHOO_SYMBOLS[pair]) {
    try {
      const yc = await fetchYahooCandles(pair, tfKey, limit);
      if (yc) { recordFreeFeedCall(yc.provider); return yc; }
    } catch (yahooErr) {
      primaryError = yahooErr;
    }
  }

  creditState.lastFallbackReason = primaryError ? String(primaryError.message || primaryError) : "Primary public feed returned no usable bars";

  // 2. Free FCS fallback before consuming any Twelve Data credit
  const fcs = await fetchFcsCandles(pair, tfKey).catch(function () { return null; });
  if (fcs) return fcs;

  // 3. Intelligent credit-guarded Twelve Data failover (supports both manual and autoScan)
  const blockReason = twelveDataBlockReason(opts);
  if (!blockReason) {
    try {
      const tdCandles = await fetchTwelveDataCandles(pair, tfKey, limit, opts.overrideKey, opts);
      if (tdCandles) return tdCandles;
    } catch (tdErr) {
      creditState.lastFallbackReason = String(tdErr && tdErr.message || tdErr);
    }
  } else if (blockReason.code === "RATE_LIMITED") {
    const rateErr = new Error(blockReason.message + (primaryError ? " (" + primaryError.message + ")" : ""));
    rateErr.code = "RATE_LIMITED";
    throw rateErr;
  }

  const finalErr = primaryError || new Error("No fresh live candles available for " + pair + " (" + tfKey + ")");
  if (!finalErr.code && /Stale candles/i.test(String(finalErr.message || ""))) {
    finalErr.code = "STALE_DATA";
  }
  throw finalErr;
}

async function getUsdNgnRate() {
  try {
    const { response, data } = await fetchJsonWithTimeout("https://open.er-api.com/v6/latest/USD", {}, 5000);
    const rate = Number(data && data.rates && data.rates.NGN);
    if (response.ok && Number.isFinite(rate) && rate > 0) {
      return {
        base: "USD",
        quote: "NGN",
        usdNgn: rate,
        timestamp: Number(data.time_last_update_unix) || Math.floor(Date.now() / 1000),
        updatedAt: new Date().toISOString(),
        provider: "Open Exchange Rates"
      };
    }
  } catch (_) {}
  const y = await getLiveQuote("USDJPY", { skipTwelveData: true }).catch(function () { return null; });
  throw new Error(y ? "USD/NGN quote temporarily unavailable" : "USD/NGN feed unavailable");
}

function resetCreditStateForTest() {
  creditState.day = new Date().toISOString().slice(0, 10);
  creditState.dailyCount = 0;
  creditState.autoScanDailyCount = 0;
  creditState.minuteTimestamps = [];
  creditState.autoScanMinuteTimestamps = [];
  creditState.blockedUntil = 0;
  creditState.lastBlockReason = null;
  creditState.freeCallsCount = 0;
  creditState.lastProviderUsed = null;
  creditState.lastTwelveDataAt = null;
  creditState.lastFallbackReason = null;
}

module.exports = {
  BINANCE_SYMBOLS,
  SWISSQUOTE_PAIRS,
  YAHOO_SYMBOLS,
  TWELVE_DATA_SYMBOLS,
  TIMEFRAME_MAP,
  normalizePair,
  normalizeTf,
  validCandle,
  validateCandleSeries,
  isInstrumentMarketOpen,
  canUseTwelveDataCredit,
  getLiveQuote,
  getLiveCandles,
  getUsdNgnRate,
  getApiCreditStatus,
  resetCreditStateForTest
};
