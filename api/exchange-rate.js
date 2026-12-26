"use strict";

const { getRedis: getSharedRedis } = require("../lib/redis");
const { getUsdNgnRate } = require("../lib/live-market-feed");

const CACHE_KEY = "dagbo:fx:usd-ngn:v2";
const FRESH_MS = 10 * 60 * 1000;
const MAX_STALE_MS = 60 * 60 * 1000;
let memoryCache = null;

function normalizeCache(value) {
  if (!value) return null;
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || !parsed.payload || !Number.isFinite(Number(parsed.savedAt))) return null;
  return { payload: parsed.payload, savedAt: Number(parsed.savedAt) };
}

async function readCache(redis) {
  if (redis) {
    try {
      const value = normalizeCache(await redis.get(CACHE_KEY));
      if (value) {
        memoryCache = value;
        return value;
      }
    } catch (_) {}
  }
  return memoryCache;
}

async function writeCache(redis, value) {
  memoryCache = value;
  if (redis) {
    try { await redis.set(CACHE_KEY, JSON.stringify(value), { ex: 30 * 60 }); } catch (_) {}
  }
}

module.exports = async function (req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "GET required" });
  res.setHeader("Cache-Control", "public, s-maxage=300, stale-while-revalidate=900");

  const now = Date.now();
  let redis = null;
  try { redis = getSharedRedis(); } catch (_) {}

  const cached = await readCache(redis);
  const cacheAge = cached ? now - cached.savedAt : Infinity;
  if (cached && cacheAge <= FRESH_MS) {
    return res.status(200).json(Object.assign({}, cached.payload, { cached: true }));
  }

  try {
    const payload = await getUsdNgnRate();
    await writeCache(redis, { savedAt: now, payload });
    return res.status(200).json(payload);
  } catch (error) {
    if (cached && cacheAge <= MAX_STALE_MS) {
      return res.status(200).json(Object.assign({}, cached.payload, { cached: true, stale: true }));
    }
    res.setHeader("Cache-Control", "no-store");
    return res.status(503).json({ error: "Live USD/NGN rate is temporarily unavailable" });
  }
};
