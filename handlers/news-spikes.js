"use strict";

let Redis = null;
try { ({ Redis } = require("@upstash/redis")); }
catch (error) { console.error("DAGBO Redis SDK unavailable:", error.message); }

const LATEST_KEY = "dagbo:news:spike:latest";
const HISTORY_KEY = "dagbo:news:spike:history";
const MARKET_LATEST_KEY = "dagbo:news:spike:market-latest";
const MARKET_HISTORY_KEY = "dagbo:news:spike:market-history";
let client = null;

function getRedis() {
  if (!Redis) return null;
  if (client) return client;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  client = new Redis({ url, token });
  return client;
}

function parseRecord(value) {
  if (!value) return null;
  let record = value;
  if (typeof value === "string") {
    try { record = JSON.parse(value); } catch (_) { return null; }
  }
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  if (!Array.isArray(record.mappedAssets) || !record.mappedAssets.length) return null;
  if (!record.title || !record.id) return null;
  return record;
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ success: false, error: "GET required" });
  }

  try {
    const redis = getRedis();
    if (!redis) {
      return res.status(200).json({
        success: true, available: false, latest: null, history: [],
        reason: "redis-not-configured", degraded: true
      });
    }
    const [latestRaw, historyRaw, marketLatestRaw, marketHistoryRaw] = await Promise.all([
      redis.get(LATEST_KEY),
      redis.lrange(HISTORY_KEY, 0, 49),
      redis.get(MARKET_LATEST_KEY),
      redis.lrange(MARKET_HISTORY_KEY, 0, 49)
    ]);
    const latest = parseRecord(latestRaw);
    const history = (Array.isArray(historyRaw) ? historyRaw : [])
      .map(parseRecord)
      .filter(Boolean)
      .sort((a, b) => Date.parse(b.observedAt || 0) - Date.parse(a.observedAt || 0));
    let marketScanner = marketLatestRaw;
    if (typeof marketScanner === "string") {
      try { marketScanner = JSON.parse(marketScanner); } catch (_) { marketScanner = null; }
    }
    if (!marketScanner || typeof marketScanner !== "object" || !Array.isArray(marketScanner.pairs)) marketScanner = null;
    const marketHistory = (Array.isArray(marketHistoryRaw) ? marketHistoryRaw : []).map(value => {
      if (typeof value !== "string") return value;
      try { return JSON.parse(value); } catch (_) { return null; }
    }).filter(value => value && typeof value === "object" && Array.isArray(value.pairs));
    return res.status(200).json({
      success: true,
      available: !!(latest || history.length || marketScanner || marketHistory.length),
      latest: latest || history[0] || null,
      history,
      marketScanner,
      marketHistory,
      engine: "DAGBO_INDEPENDENT_NEWS_SPIKE_INTELLIGENCE",
      engineVersion: "1.1.0",
      scoreType: "EVIDENCE_SCORE_NOT_CALIBRATED_PROBABILITY"
    });
  } catch (error) {
    console.error("DAGBO news spike intelligence read:", error.message);
    return res.status(200).json({
      success: true, available: false, latest: null, history: [],
      reason: "news-spike-store-unavailable", degraded: true
    });
  }
};
