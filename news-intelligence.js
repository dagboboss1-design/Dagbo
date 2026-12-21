"use strict";

let Redis = null;
try { ({ Redis } = require("@upstash/redis")); }
catch (error) { console.error("DAGBO Redis SDK unavailable:", error.message); }

const KEY = "dagbo:news:intelligence:latest";
const READ_TIMEOUT_MS = 1500;
const MAX_REPORT_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_SNAPSHOTS = 50;
let client = null;

function getRedis() {
  if (!Redis) return null;
  if (client) return client;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || ! token) return null;
  client = new Redis({ url, token });
  return client;
}

function timed(promise, ms) {
  let timer;
  const pending = Promise.resolve(promise);
  pending.catch(() => {});
  return Promise.race([
    pending,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Redis read timed out")), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

function unavailable(res, reason, degraded) {
  return res.status(200).json({
    success: true, available: false, report: null,
    reason, ...(degraded ? { degraded: true } : {})
  });
}

function dateValue(value) {
  if (typeof value !== "string" && typeof value !== "number" && !(value instanceof Date)) return NaN;
  return Date.parse(value);
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ success: false, error: "GET required" });
  }

  let redis;
  try { redis = getRedis(); }
  catch (error) {
    console.error("DAGBO news intelligence Redis init:", error.message);
    return unavailable(res, "redis-initialization-failed", true);
  }
  if (!redis) return unavailable(res, "redis-not-configured", true);

  try {
    const raw = await timed(redis.get(KEY), READ_TIMEOUT_MS);
    if (raw === null || raw === undefined || raw === "") return unavailable(res, "no-report", false);

    let report = raw;
    if (typeof raw === "string") {
      try { report = JSON.parse(raw); }
      catch (_) { return unavailable(res, "malformed-report", true); }
    }
    if (!report || typeof report !== "object" || Array.isArray(report) || !Array.isArray(report.snapshots)) {
      return unavailable(res, "invalid-report-shape", true);
    }

    const now = Date.now();
    // Older monitor builds wrote updatedAt but omitted generatedAt.
    // Accept that existing record format while all new writes include both fields.
    const generatedAt = dateValue(report.generatedAt || report.updatedAt || report.createdAt);
    if (!Number.isFinite(generatedAt)) return unavailable(res, "invalid-generated-at", true);
    if (generatedAt > now + 5 * 60 * 1000) return unavailable(res, "generated-at-in-future", true);

    const configuredAge = Number(report.staleAfterMs);
    const maxAge = Number.isFinite(configuredAge) && configuredAge > 0
      ? Math.min(configuredAge, MAX_STALE_AFTER_MS)
      : MAX_REPORT_AGE_MS;
    if (now - generatedAt > maxAge) return unavailable(res, "report-stale", false);

    const snapshots = report.snapshots.filter(item => {
      if (!item || typeof item !== "object" || Array.isArray(item)) return false;
      const expiresAt = dateValue(item.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= now) return false;
      const created = item.createdAt || item.generatedAt;
      if (created !== undefined && created !== null) {
        const createdAt = dateValue(created);
        if (!Number.isFinite(createdAt) || createdAt > now + 5 * 60 * 1000) return false;
      }
      return true;
    }).sort((a, b) => dateValue(b.createdAt || b.generatedAt || 0) - dateValue(a.createdAt || a.generatedAt || 0))
      .slice(0, MAX_SNAPSHOTS);

    if (!snapshots.length) return unavailable(res, "no-valid-unexpired-snapshots", false);
    return res.status(200).json({
      success: true, available: true,
      report: { ...report, snapshots, snapshotCount: snapshots.length }
    });
  } catch (error) {
    console.error("DAGBO news intelligence read:", error.message);
    return unavailable(res, /timed out/i.test(error.message) ? "redis-timeout" : "redis-read-failed", true);
  }
};
