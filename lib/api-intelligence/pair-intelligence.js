"use strict";

let Redis = null;
try { ({ Redis } = require("@upstash/redis")); }
catch (error) { console.error("DAGBO Redis SDK unavailable for pair-intelligence:", error.message); }

const SNAPSHOT_KEYS = [
  "dagbo:scan:pair-intelligence:latest",
  "dagbo:pair-intelligence:last"
];
const READ_TIMEOUT_MS = 1500;
const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
const FUTURE_TOLERANCE_MS = 5 * 60 * 1000;
const MAX_COMBOS = 100;
const MAX_HTF_SIGNALS = 200;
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

function timed(promise) {
  let timer;
  const pending = Promise.resolve(promise);
  pending.catch(() => {});
  return Promise.race([
    pending,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("pair-intelligence read timed out")), READ_TIMEOUT_MS);
    })
  ]).finally(() => clearTimeout(timer));
}

function unavailable(res, reason, extra) {
  return res.status(200).json(Object.assign({
    success: true, snapshot: null, reason
  }, extra || {}));
}

function parse(raw) {
  let value = raw;
  if (typeof value === "string") {
    try { value = JSON.parse(value); }
    catch (_) { return null; }
  }
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function validate(snapshot) {
  const now = Date.now();
  const updatedAt = Date.parse(snapshot.updatedAt || "");
  if (!Number.isFinite(updatedAt)) return { reason: "snapshot-undated", stale: true };
  if (updatedAt > now + FUTURE_TOLERANCE_MS) return { reason: "snapshot-timestamp-in-future", stale: true };
  if (now - updatedAt > STALE_AFTER_MS) return { reason: "snapshot-stale", stale: true };

  return { value: {
    ...snapshot,
    updatedAt: new Date(updatedAt).toISOString(),
    combos: Array.isArray(snapshot.combos)
      ? snapshot.combos.filter(x => x && typeof x === "object" && !Array.isArray(x)).slice(0, MAX_COMBOS)
      : [],
    htfSignals: Array.isArray(snapshot.htfSignals)
      ? snapshot.htfSignals.filter(x => x && typeof x === "object" && !Array.isArray(x)).slice(0, MAX_HTF_SIGNALS)
      : []
  }};
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Pragma", "no-cache");
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ success: false, error: "GET required" });
  }

  let redis;
  try { redis = getRedis(); }
  catch (error) {
    console.error("DAGBO pair-intelligence Redis init:", error.message);
    return unavailable(res, "storage-initialization-failed", { degraded: true });
  }
  if (!redis) return unavailable(res, "storage-not-configured", { degraded: true });

  try {
    let raw = null;
    for (const key of SNAPSHOT_KEYS) {
      raw = await timed(redis.get(key));
      if (raw !== null && raw !== undefined && raw !== "") break;
    }
    if (raw === null || raw === undefined || raw === "") return unavailable(res, "no-snapshot-yet");

    const snapshot = parse(raw);
    if (!snapshot) return unavailable(res, "malformed-snapshot", { degraded: true });
    const checked = validate(snapshot);
    if (!checked.value) return unavailable(res, checked.reason, { stale: !!checked.stale });
    return res.status(200).json({ success: true, snapshot: checked.value, degraded: false });
  } catch (error) {
    console.error("DAGBO pair-intelligence read:", error.message);
    return unavailable(res, /timed out/i.test(error.message) ? "read-timeout" : "storage-read-failed", { degraded: true });
  }
};
