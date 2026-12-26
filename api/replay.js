"use strict";

const { getLiveCandles, normalizePair, normalizeTf, YAHOO_SYMBOLS, BINANCE_SYMBOLS } = require("../lib/live-market-feed");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  const pair = normalizePair(req.query && req.query.pair ? req.query.pair : "XAUUSD");
  const interval = String((req.query && req.query.interval) || "15");
  const tf = normalizeTf(interval);
  const start = String((req.query && req.query.start) || "");
  const end = String((req.query && req.query.end) || "");

  if (!BINANCE_SYMBOLS[pair] && !YAHOO_SYMBOLS[pair]) return res.status(400).json({ error: "Unsupported replay market" });
  if (!tf) return res.status(400).json({ error: "Unsupported timeframe" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    return res.status(400).json({ error: "Choose a valid start and end date" });
  }
  const from = Date.parse(start + "T00:00:00Z");
  const to = Date.parse(end + "T23:59:59Z");
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to || to > Date.now() + 86400000) {
    return res.status(400).json({ error: "Invalid date range" });
  }
  if (to - from > 31 * 86400000) return res.status(400).json({ error: "Choose a range of 31 days or less" });

  try {
    const feed = await getLiveCandles(pair, tf, 300);
    const candles = feed.values.filter(function (c) {
      const raw = String(c.datetime || "");
      const stamp = Date.parse(raw.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? "" : "Z"));
      return Number.isFinite(stamp) && stamp >= from && stamp <= to;
    }).map(function (c) {
      return {
        time: c.datetime,
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume || 0)
      };
    });
    const list = candles.length ? candles : feed.values.slice(-120).map(function (c) {
      return {
        time: c.datetime,
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume || 0)
      };
    });
    return res.status(200).json({
      pair,
      interval,
      candles: list,
      source: feed.provider,
      sourceSymbol: feed.symbol,
      marketDataType: feed.marketDataType || "DIRECT",
      timezone: "UTC"
    });
  } catch (e) {
    return res.status(502).json({ error: "Could not retrieve replay candles: " + e.message });
  }
};
