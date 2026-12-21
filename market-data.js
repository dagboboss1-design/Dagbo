"use strict";

const { getRedis } = require("../lib/redis");
const {
  normalizePair,
  normalizeTf,
  getLiveQuote,
  getLiveCandles,
  getApiCreditStatus,
  YAHOO_SYMBOLS,
  BINANCE_SYMBOLS
} = require("../lib/live-market-feed");

const memoryCache = new Map();
const inflightRequests = new Map();
const QUOTE_CACHE_SECONDS = 20;

function cacheSecondsForTf(tf) {
  if (tf === "1" || tf === "5") return 60;
  if (tf === "15") return 180;
  if (tf === "30") return 300;
  if (tf === "60") return 600;
  if (tf === "240") return 1200;
  return 1800;
}

async function readCache(key) {
  const local = memoryCache.get(key);
  if (local) return local;
  try {
    if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
      const redis = getRedis();
      const value = await Promise.race([
        redis.get(key),
        new Promise(function (_, reject) { setTimeout(function () { reject(new Error("Cache read timeout")); }, 1200); })
      ]);
      if (value) {
        const parsed = typeof value === "string" ? JSON.parse(value) : value;
        memoryCache.set(key, parsed);
        return parsed;
      }
    }
  } catch (_) {}
  return null;
}

async function writeCache(key, value, ttlSec) {
  if (memoryCache.size > 150) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey !== undefined) memoryCache.delete(oldestKey);
  }
  memoryCache.set(key, value);
  try {
    if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
      const redis = getRedis();
      await Promise.race([
        redis.set(key, JSON.stringify(value), { ex: Math.max(60, Number(ttlSec) || 600) }),
        new Promise(function (_, reject) { setTimeout(function () { reject(new Error("Cache write timeout")); }, 1200); })
      ]);
    }
  } catch (_) {}
}

function dedupeInflight(key, loader) {
  if (inflightRequests.has(key)) return inflightRequests.get(key);
  const promise = Promise.resolve().then(loader).finally(function () {
    inflightRequests.delete(key);
  });
  inflightRequests.set(key, promise);
  return promise;
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });

  if (String((req.query && req.query.status) || "") === "1") {
    return res.status(200).json({ success: true, creditGuard: getApiCreditStatus() });
  }

  const rawPair = String((req.query && req.query.pair) || "").toUpperCase().trim();
  const pair = normalizePair(rawPair);
  const tf = normalizeTf((req.query && req.query.tf) || "15");
  if (!tf) {
    return res.status(400).json({ error: "Unsupported timeframe. Use 1, 5, 15, 30, 60, 240, 1day, 1week, or 1month." });
  }

  const isIndex = ["US30", "US100", "US500"].includes(pair);
  const isAutoScan = String((req.query && req.query.auto) || "") === "1";
  const forceSkipTwelve = String((req.query && req.query.skipTwelveData) || "") === "1";

  if (!BINANCE_SYMBOLS[pair] && !YAHOO_SYMBOLS[pair]) {
    return res.status(400).json({ error: "Unsupported market pair: " + pair });
  }

  // Live quote endpoint with 20s cache + in-flight dedupe (free feeds first, credit-guarded Twelve Data fallback)
  if (String((req.query && req.query.quote) || "") === "1") {
    const qCacheKey = "dagbo:quote:live:v1:" + pair;
    const qCached = await readCache(qCacheKey);
    const qAge = qCached ? Date.now() - Number(qCached.savedAt || 0) : Infinity;
    if (qCached && qAge <= QUOTE_CACHE_SECONDS * 1000) {
      return res.status(200).json(Object.assign({}, qCached.payload, { cache: "hit", stale: false }));
    }
    try {
      const quote = await dedupeInflight("q:" + pair, function () {
        return getLiveQuote(pair, { autoScan: isAutoScan, skipTwelveData: forceSkipTwelve });
      });
      const payload = {
        pair,
        symbol: quote.symbol,
        price: quote.price,
        bid: quote.bid || null,
        ask: quote.ask || null,
        provider: quote.provider,
        quoteTime: quote.quoteTime,
        marketDataType: isIndex ? "INDEX_FUTURES" : "DIRECT",
        stale: false
      };
      await writeCache(qCacheKey, { savedAt: Date.now(), payload }, 120);
      return res.status(200).json(Object.assign({}, payload, { cache: "miss" }));
    } catch (error) {
      if (!isAutoScan && qCached && qAge <= 5 * 60 * 1000) {
        return res.status(200).json(Object.assign({}, qCached.payload, { cache: "stale-fallback", stale: true }));
      }
      return res.status(503).json({
        error: "LIVE QUOTE UNAVAILABLE · " + String(error.message || error),
        pair,
        marketDataType: "UNAVAILABLE"
      });
    }
  }

  const limit = Number(req.query && req.query.limit) || 140;
  const cacheSeconds = cacheSecondsForTf(tf);
  const cacheKey = "dagbo:market:live:v3:" + pair + ":" + tf + ":" + limit;
  const cached = await readCache(cacheKey);
  const cacheAge = cached ? Date.now() - Number(cached.savedAt || 0) : Infinity;
  const forceRefresh = String((req.query && req.query.refresh) || "") === "1" && cacheAge > 25000;
  if (!forceRefresh && cached && cacheAge <= cacheSeconds * 1000 && !cached.payload?.stale) {
    res.setHeader("Cache-Control", "s-maxage=15, stale-while-revalidate=30");
    return res.status(200).json(Object.assign({}, cached.payload, {
      cache: "hit",
      stale: false,
      cachedAt: new Date(cached.savedAt).toISOString()
    }));
  }

  try {
    const payload = await dedupeInflight("c:" + pair + ":" + tf + ":" + limit, function () {
      return getLiveCandles(pair, tf, limit, { autoScan: isAutoScan, skipTwelveData: forceSkipTwelve });
    });
    await writeCache(cacheKey, { savedAt: Date.now(), payload }, Math.max(600, cacheSeconds * 2));
    res.setHeader("Cache-Control", "s-maxage=15, stale-while-revalidate=30");
    return res.status(200).json(Object.assign({}, payload, { cache: "miss" }));
  } catch (error) {
    if (!isAutoScan && cached && cacheAge <= 20 * 60 * 1000) {
      return res.status(200).json(Object.assign({}, cached.payload, {
        cache: "stale-fallback",
        stale: true,
        cacheAgeSeconds: Math.round(cacheAge / 1000),
        error: "Live public feed temporarily busy. Cached candles are stale."
      }));
    }
    return res.status(503).json({
      error: "DATA UNAVAILABLE · " + String(error.message || "Market feeds returned no valid fresh candles."),
      errorCode: error && error.code ? String(error.code) : null,
      retryable: Boolean(!error || error.code !== "UNSUPPORTED"),
      provider: "DAGBO Live Feed (Binance / Swissquote / Yahoo / Twelve Data)",
      pair,
      timeframe: tf
    });
  }
};
