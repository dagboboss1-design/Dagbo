"use strict";

const { getLiveCandles, normalizePair, normalizeTf, YAHOO_SYMBOLS, BINANCE_SYMBOLS } = require("../lib/live-market-feed");

const memoryCache = new Map();
const CACHE_SECONDS = 45;

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const pair = normalizePair(req.query && req.query.pair ? req.query.pair : "XAUUSD");
  const rawInterval = String((req.query && req.query.interval) || "15");
  const tf = normalizeTf(rawInterval);
  const clientKey = req.headers["x-twelve-data-key"] || req.query.twelveKey;

  const cacheKey = "dagbo:chart:v3:" + pair + ":" + tf + ":" + (clientKey ? "custom" : "default");
  const cached = memoryCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return res.status(200).json(cached.data);
  }

  try {
    const feed = await getLiveCandles(pair, tf, 220, {
      overrideKey: clientKey || undefined,
      skipTwelveData: !clientKey
    });
    const candles = feed.values.map(function (c) {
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

    if (!candles.length) {
      return res.status(502).json({ error: "Market provider returned no valid candles." });
    }

    const result = {
      pair,
      interval: rawInterval,
      candles,
      source: feed.provider,
      marketDataType: feed.marketDataType || "DIRECT",
      timezone: "UTC"
    };
    memoryCache.set(cacheKey, { data: result, expiresAt: Date.now() + CACHE_SECONDS * 1000 });
    return res.status(200).json(result);
  } catch (error) {
    console.error("DAGBO chart data error:", error.message);
    return res.status(502).json({ error: "Could not retrieve live candles: " + error.message });
  }
};
