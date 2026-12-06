const { Redis } = require("@upstash/redis");
const webpush = require("web-push");
const crypto = require("crypto");
const { normalizeTradeTimeframe } = require("../lib/trade-timeframes");

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN
});
const SUBSCRIPTIONS = "dagbo:push:subscriptions";

function endpointDeviceId(endpoint) {
  return crypto.createHash("sha256").update(endpoint).digest("hex");
}
function journalDeviceId(key) {
  return crypto.createHash("sha256").update("dagbo-journal:" + key).digest("hex");
}
function validSubscription(sub) {
  return !!(sub && typeof sub.endpoint === "string" && sub.endpoint.startsWith("https://") &&
    sub.keys && typeof sub.keys.p256dh === "string" && typeof sub.keys.auth === "string");
}
function validDeviceKey(key) {
  return typeof key === "string" && key.length >= 32 && key.length <= 256;
}
function positive(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; }

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") return res.status(405).json({ error: "POST required" });
  try {
    const body = req.body || {};
    const subscription = body.subscription;
    const hasSubscription = validSubscription(subscription);
    const hasDeviceKey = validDeviceKey(body.deviceKey);
    if (!hasSubscription && !hasDeviceKey) {
      return res.status(400).json({ error: "A valid DAGBO device key is required. Enable push only if you want phone alerts." });
    }

    let id;
    if (hasDeviceKey) {
      id = journalDeviceId(body.deviceKey);
      if (hasSubscription) {
        const registered = await redis.sismember(SUBSCRIPTIONS, endpointDeviceId(subscription.endpoint));
        if (!registered) return res.status(403).json({ error: "Enable push notifications again to receive alerts." });
        await redis.set("dagbo:push:sub:" + id, JSON.stringify(subscription), { ex: 60 * 60 * 24 * 90 });
        await redis.sadd(SUBSCRIPTIONS, id);
      }
    } else {
      id = endpointDeviceId(subscription.endpoint);
      const registered = await redis.sismember(SUBSCRIPTIONS, id);
      if (!registered) return res.status(403).json({ error: "This device is not registered for push notifications. Enable notifications again." });
    }

    const action = req.query && req.query.action;
    const setKey = "dagbo:trades:device:" + id;

    if (action === "preferences") {
      const allowed = new Set(["XAUUSD","GOLD","EURUSD","GBPUSD","USDJPY","GBPJPY","AUDUSD","USDCHF","USDCAD","NZDUSD","EURJPY","EURGBP","US30","US100","NAS100","US500","BTCUSD","BTC","ETHUSD","ETH"]);
      const pairs = Array.isArray(body.pairs) ? body.pairs.map(x => String(x).toUpperCase()).filter(x => allowed.has(x)) : [];
      const unique = Array.from(new Set(pairs)).slice(0, 6);
      if (!unique.length) return res.status(400).json({ error: "Choose at least one supported market." });
      await redis.set("dagbo:scan:pairs:" + id, JSON.stringify(unique), { ex: 60 * 60 * 24 * 90 });
      return res.status(200).json({ success: true, pairs: unique, maxPairs: 6 });
    }

    if (action === "open") {
      const pair = String(body.pair || "").toUpperCase();
      const direction = String(body.direction || "").toUpperCase();
      const entry = positive(body.entry), stopLoss = positive(body.stopLoss), takeProfit = positive(body.takeProfit);
      const lotSize = positive(body.lotSize) || 0.01;
      const timeframe = normalizeTradeTimeframe(body.timeframe);
      if (!timeframe) return res.status(400).json({ error: "Unsupported trade timeframe. Use 1m, 5m, 15m, 30m, 1H, 4H, Daily or Weekly." });
      if (!/^[A-Z0-9]{3,12}$/.test(pair) || !["BUY","SELL"].includes(direction) ||
          entry === null || stopLoss === null || takeProfit === null ||
          (direction === "BUY" && !(stopLoss < entry && takeProfit > entry)) ||
          (direction === "SELL" && !(stopLoss > entry && takeProfit < entry))) {
        return res.status(400).json({ error: "Invalid trade details or SL/TP direction." });
      }
      const journalTradeId = String(body.journalTradeId || "");
      const ids = await redis.smembers(setKey);
      for (const tradeId of ids) {
        const raw = await redis.get("dagbo:trade:" + id + ":" + tradeId);
        if (!raw) continue;
        const old = typeof raw === "string" ? JSON.parse(raw) : raw;
        if (journalTradeId && old.journalTradeId === journalTradeId) {
          return res.status(200).json({ success: true, trade: old, alreadyTracked: true });
        }
        if (old.status === "OPEN" && old.pair === pair) {
          return res.status(409).json({ error: "An open trade already exists for " + pair + ".", trade: old });
        }
      }
      const tradeId = crypto.randomUUID();
      const trade = {
        id: tradeId, journalTradeId, pair, direction, entry, stopLoss, takeProfit, lotSize, timeframe,
        status: "OPEN", result: "OPEN", pnl: 0,
        dateOpened: new Date().toISOString(), dateClosed: null
      };
      await redis.set("dagbo:trade:" + id + ":" + tradeId, JSON.stringify(trade), { ex: 60 * 60 * 24 * 90 });
      await redis.sadd(setKey, tradeId);
      await redis.sadd("dagbo:trades:devices", id);

      if (hasSubscription && process.env.VAPID_SUBJECT && process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
        try {
          webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
          await webpush.sendNotification(subscription, JSON.stringify({
            title: "📌 TRADE ADDED TO DAGBO",
            body: pair + " " + direction + " has been added to your trade tracker. This does not place a broker order.",
            url: "/journal.html", tag: "trade-open-" + tradeId
          }), { TTL: 300, urgency: "high" });
        } catch (pushError) { console.error("DAGBO trade-open push error:", pushError.message); }
      }
      return res.status(201).json({ success: true, trade, pushEnabled: hasSubscription });
    }

    if (action === "close") {
      const tradeId = String(body.tradeId || "");
      if (!/^[a-f0-9-]{20,40}$/i.test(tradeId)) return res.status(400).json({ error: "Invalid trade ID" });
      const key = "dagbo:trade:" + id + ":" + tradeId;
      const raw = await redis.get(key);
      if (!raw) return res.status(404).json({ error: "Trade not found" });
      const trade = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (trade.status !== "OPEN") {
        return res.status(200).json({ success: true, trade, alreadyClosed: true });
      }
      const exit = positive(body.exit);
      trade.status = "CLOSED";
      trade.result = ["WIN","LOSS","BREAKEVEN"].includes(body.result) ? body.result : "CLOSED";
      trade.pnl = Number.isFinite(Number(body.pnl)) ? Number(body.pnl) : 0;
      if (exit !== null) trade.exit = exit;
      trade.dateClosed = new Date().toISOString();
      trade.closeReason = "MANUAL";
      await redis.set(key, JSON.stringify(trade), { ex: 60 * 60 * 24 * 90 });
      return res.status(200).json({ success: true, trade });
    }

    if (action === "list") {
      const ids = await redis.smembers(setKey);
      const result = [];
      for (const tradeId of ids) {
        const raw = await redis.get("dagbo:trade:" + id + ":" + tradeId);
        if (raw) result.push(typeof raw === "string" ? JSON.parse(raw) : raw);
      }
      return res.status(200).json({ success: true, trades: result });
    }

    return res.status(404).json({ error: "Unknown trade action" });
  } catch (error) {
    console.error("DAGBO trade tracker error:", error.message);
    return res.status(500).json({ error: "Trade tracking service failed" });
  }
};