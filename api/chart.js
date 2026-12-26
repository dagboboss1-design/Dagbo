"use strict";

const { getLiveCandles, normalizePair, normalizeTf, isInstrumentMarketOpen, YAHOO_SYMBOLS, BINANCE_SYMBOLS, TIMEFRAME_MAP } = require("../lib/live-market-feed");

const memoryCache = new Map();
const CACHE_SECONDS = 45;

function parseBars(values) {
  return (Array.isArray(values) ? values : []).map(function (c) {
    const raw = String(c.datetime || "");
    const stamp = Date.parse(raw.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? "" : "Z"));
    return {
      time: Math.floor(stamp / 1000),
      open: Number(c.open),
      high: Number(c.high),
      low: Number(c.low),
      close: Number(c.close),
      volume: Number(c.volume || 0)
    };
  }).filter(function (c) {
    return Number.isFinite(c.time) && [c.open, c.high, c.low, c.close].every(Number.isFinite);
  }).sort(function (a, b) { return a.time - b.time; });
}

async function fetchHistoricalFallback(pair, tf, count) {
  const cfg = TIMEFRAME_MAP && TIMEFRAME_MAP[tf];
  const ySym = YAHOO_SYMBOLS && YAHOO_SYMBOLS[pair];
  if (ySym && cfg) {
    const url = "https://query1.finance.yahoo.com/v8/finance/chart/" +
      encodeURIComponent(ySym) + "?interval=" + encodeURIComponent(cfg.yahoo) + "&range=" + encodeURIComponent(cfg.range);
    const resp = await fetch(url, { headers: { "User-Agent": "DAGBO-Signal/1.0" } });
    if (resp.ok) {
      const data = await resp.json();
      const result = data && data.chart && data.chart.result && data.chart.result[0];
      const ts = result && Array.isArray(result.timestamp) ? result.timestamp : [];
      const q = result && result.indicators && result.indicators.quote && result.indicators.quote[0];
      if (ts.length && q) {
        let bars = [];
        for (let i = 0; i < ts.length; i++) {
          const o = Number(q.open && q.open[i]);
          const h = Number(q.high && q.high[i]);
          const l = Number(q.low && q.low[i]);
          const c = Number(q.close && q.close[i]);
          const v = Number((q.volume && q.volume[i]) || 0);
          if ([o, h, l, c].every(function (x) { return Number.isFinite(x) && x > 0; })) {
            bars.push({ time: Number(ts[i]), open: o, high: h, low: l, close: c, volume: Number.isFinite(v) ? v : 0 });
          }
        }
        if (cfg.aggregateFrom1h && bars.length) {
          const buckets = new Map();
          bars.forEach(function (b) {
            const k = Math.floor(b.time / 14400) * 14400;
            const prev = buckets.get(k);
            if (!prev) buckets.set(k, { time: k, open: b.open, high: b.high, low: b.low, close: b.close, volume: b.volume });
            else {
              prev.high = Math.max(prev.high, b.high);
              prev.low = Math.min(prev.low, b.low);
              prev.close = b.close;
              prev.volume += b.volume;
            }
          });
          bars = Array.from(buckets.values()).sort(function (a, b) { return a.time - b.time; });
        }
        if (bars.length >= 20) {
          return { candles: bars.slice(-count), source: "Yahoo Finance (Historical · Market Closed)" };
        }
      }
    }
  }
  return null;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const pair = normalizePair(req.query && req.query.pair ? req.query.pair : "XAUUSD");
  const rawInterval = String((req.query && req.query.interval) || "15");
  const tf = normalizeTf(rawInterval);
  const clientKey = req.headers["x-twelve-data-key"] || req.query.twelveKey;
  const allowHistorical = String((req.query && req.query.allowHistorical) || "") === "1";
  const reqCount = Number((req.query && (req.query.count || req.query.limit)) || 260) || 260;
  const count = Math.max(40, Math.min(400, reqCount));

  const cacheKey = "dagbo:chart:v5:" + pair + ":" + tf + ":" + count + ":" + (allowHistorical ? "hist" : "live") + ":" + (clientKey ? "custom" : "default");
  const cached = memoryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.status(200).json(cached.data);
  }

  try {
    const feed = await getLiveCandles(pair, tf, count, {
      overrideKey: clientKey || undefined,
      skipTwelveData: !clientKey
    });
    const candles = parseBars(feed.values);
    if (!candles.length) {
      return res.status(502).json({ error: "Market provider returned no valid candles." });
    }
    const marketOpen = typeof feed.marketOpen === "boolean" ? feed.marketOpen : isInstrumentMarketOpen(pair);

    const result = {
      pair,
      interval: rawInterval,
      candles,
      source: feed.provider,
      symbol: feed.symbol || pair,
      marketDataType: feed.marketDataType || "DIRECT",
      marketOpen,
      marketClosed: !marketOpen,
      stale: !marketOpen,
      historicalOnly: !marketOpen,
      latestCandleTime: feed.latestCandleTime || null,
      timezone: "UTC"
    };
    memoryCache.set(cacheKey, { data: result, expiresAt: Date.now() + CACHE_SECONDS * 1000 });
    return res.status(200).json(result);
  } catch (error) {
    const errMsg = String((error && error.message) || "");
    const isStaleClosed = /Stale candles/i.test(errMsg);
    if (allowHistorical || isStaleClosed) {
      try {
        const hist = await fetchHistoricalFallback(pair, tf, count);
        if (hist && hist.candles.length) {
          const histResult = {
            pair,
            interval: rawInterval,
            candles: hist.candles,
            source: hist.source,
            marketDataType: "HISTORICAL",
            stale: true,
            historicalOnly: true,
            marketClosed: isStaleClosed,
            note: errMsg || "Live market closed",
            timezone: "UTC"
          };
          memoryCache.set(cacheKey, { data: histResult, expiresAt: Date.now() + CACHE_SECONDS * 1000 });
          return res.status(200).json(histResult);
        }
      } catch (_) {}
    }
    console.error("DAGBO chart data error:", errMsg);
    return res.status(502).json({ error: "Could not retrieve live candles: " + errMsg });
  }
};
