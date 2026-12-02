"use strict";

const crypto = require("crypto");
const runScanner = require("./cron-scan");
const runNewsMonitor = require("./news-monitor");

let Redis = null;
try { ({ Redis } = require("@upstash/redis")); }
catch (error) { console.error("DAGBO Redis SDK unavailable:", error.message); }

const LOCK_KEY = "dagbo:cron:dispatcher:lock";
const LOCK_TTL_SECONDS = 600;
const REDIS_TIMEOUT_MS = 2500;
const RENEW_EVERY_MS = 60000;
let redisClient = null;

function getRedis() {
  if (!Redis) return null;
  if (redisClient) return redisClient;
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) return null;
  redisClient = new Redis({ url, token });
  return redisClient;
}

function timed(promise, ms, label) {
  let timer;
  const pending = Promise.resolve(promise);
  pending.catch(() => {});
  return Promise.race([
    pending,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error((label || "Redis operation") + " timed out")), ms);
    })
  ]).finally(() => clearTimeout(timer));
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function authorized(req) {
  const env = process.env;
  const secrets = [
    env.DAGBO_CRON_SECRET, env.CRON_SECRET, env.SIGNAL_PUSH_SECURITY,
    env.Signal_push_security, env.SIGNAL_PUSH_SECRET
  ].filter(value => typeof value === "string" && value.length);
  if (!secrets.length) return false;

  const headers = req.headers || {};
  const authHeader = headers.authorization || headers.Authorization || "";
  const auth = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const match = String(auth).trim().match(/^Bearer\\s+(.+)$/i);
  const candidates = [
    match ? match[1].trim() : "",
    headers["x-dagbo-cron-secret"], headers["x-cron-secret"]
  ].flatMap(value => Array.isArray(value) ? value : [value])
    .filter(value => typeof value === "string" && value.trim())
    .map(value => value.trim());
  return candidates.some(candidate => secrets.some(secret => safeEqual(candidate, secret)));
}

function invoke(handler, req) {
  let statusCode = 200;
  let payload = null;
  const response = {
    setHeader() { return this; },
    status(code) { statusCode = Number(code) || 200; return this; },
    json(value) { payload = value; return this; },
    send(value) { payload = value; return this; },
    end(value) { if (value !== undefined) payload = value; return this; }
  };
  return Promise.resolve().then(() => handler(req, response)).then(() => ({
    status: statusCode, result: payload
  }));
}

function normalize(settled) {
  if (settled.status === "fulfilled") return settled.value;
  return { status: 500, result: { success: false, error: String(settled.reason && settled.reason.message || settled.reason) } };
}

function workerOk(worker) {
  if (!worker || worker.status < 200 || worker.status >= 300) return false;
  const result = worker.result;
  return !(result && typeof result === "object" && (result.error || result.success === false));
}

async function acquire(redis, token) {
  const result = await timed(redis.set(LOCK_KEY, token, { nx: true, ex: LOCK_TTL_SECONDS }), REDIS_TIMEOUT_MS, "Cron lock acquisition");
  return result === "OK";
}

async function renew(redis, token) {
  const result = await timed(redis.eval(
    "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('expire', KEYS[1], ARGV[2]) else return 0 end",
    [LOCK_KEY], [token, String(LOCK_TTL_SECONDS)]
  ), REDIS_TIMEOUT_MS, "Cron lock renewal");
  return Number(result) === 1;
}

async function release(redis, token) {
  return timed(redis.eval(
    "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
    [LOCK_KEY], [token]
  ), REDIS_TIMEOUT_MS, "Cron lock release");
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ success: false, error: "Method not allowed" });
  }
  if (!authorized(req)) {
    return res.status(401).json({ success: false, error: "Unauthorized. Send Authorization: Bearer <cron secret>." });
  }

  let redis;
  try { redis = getRedis(); }
  catch (error) {
    console.error("DAGBO cron Redis initialization:", error.message);
    return res.status(503).json({ success: false, error: "Upstash Redis could not be initialized" });
  }
  if (!redis) return res.status(503).json({ success: false, error: "Upstash Redis is not configured" });

  const token = typeof crypto.randomUUID === "function" ? crypto.randomUUID() : crypto.randomBytes(24).toString("hex");
  let acquired = false;
  let timer = null;
  let renewing = false;
  let lockLost = false;

  try {
    acquired = await acquire(redis, token);
    if (!acquired) {
      return res.status(200).json({ success: true, skipped: true, reason: "DAGBO scan and news monitor are already running." });
    }

    timer = setInterval(async () => {
      if (renewing || lockLost) return;
      renewing = true;
      try {
        if (!await renew(redis, token)) {
          lockLost = true;
          console.error("DAGBO cron dispatcher no longer owns its Redis lock");
        }
      } catch (error) {
        lockLost = true;
        console.error("DAGBO cron lock renewal failed:", error.message);
      } finally { renewing = false; }
    }, RENEW_EVERY_MS);
    if (timer.unref) timer.unref();

    const settled = await Promise.allSettled([
      invoke(runScanner, req),
      invoke(runNewsMonitor, req)
    ]);
    const scanner = normalize(settled[0]);
    const news = normalize(settled[1]);
    const success = workerOk(scanner) && workerOk(news) && !lockLost;
    const payload = {
      success, checkedAt: new Date().toISOString(),
      lock: lockLost ? "ownership-lost" : "held",
      scanner, newsMonitor: news
    };
    if (!success) {
      console.error("DAGBO cron worker failure:", JSON.stringify(payload));
      return res.status(502).json(payload);
    }
    return res.status(200).json(payload);
  } catch (error) {
    console.error("DAGBO cron dispatcher failed:", error.message);
    return res.status(502).json({ success: false, error: "DAGBO scheduled workers failed", detail: String(error.message || error) });
  } finally {
    if (timer) clearInterval(timer);
    if (acquired) {
      try { await release(redis, token); }
      catch (error) { console.error("DAGBO cron lock cleanup failed:", error.message); }
    }
  }
};
