"use strict";

const crypto = require("crypto");
const webpush = require("web-push");
const { getRedis } = require("./redis");
const { configureVapid } = require("./vapid");
const whatsapp = require("./whatsapp");

const ALERT_DEVICES_SET = "dagbo:alerts:devices";
const ALERT_EVENTS_PREFIX = "dagbo:alerts:events:";
const ALERT_DATA_PREFIX = "dagbo:push:alerts:";
const DATA_FAIL_STATE_KEY = "dagbo:alerts:datafail:state";

function validSubscription(sub) {
  return !!(sub && typeof sub.endpoint === "string" &&
    sub.endpoint.startsWith("https://") && sub.keys &&
    typeof sub.keys.p256dh === "string" && typeof sub.keys.auth === "string");
}

function getDeviceIdFromSubscription(subscription, fallbackDeviceId) {
  if (subscription && typeof subscription.endpoint === "string" && subscription.endpoint.startsWith("https://")) {
    return crypto.createHash("sha256").update(subscription.endpoint).digest("hex");
  }
  const clean = String(fallbackDeviceId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64);
  return clean || null;
}

function tfExpiryMs(tf) {
  const s = String(tf || "15m").toLowerCase();
  if (s === "1" || s === "1m") return 15 * 60 * 1000;
  if (s === "5" || s === "5m") return 30 * 60 * 1000;
  if (s === "15" || s === "15m") return 60 * 60 * 1000;
  if (s === "30" || s === "30m") return 2 * 60 * 60 * 1000;
  if (s === "60" || s === "1h") return 4 * 60 * 60 * 1000;
  if (s === "240" || s === "4h") return 16 * 60 * 60 * 1000;
  return 24 * 60 * 60 * 1000;
}

function isValidLevelGeometry(direction, entry, stopLoss, takeProfit1, takeProfit2) {
  const dir = String(direction || "").toUpperCase();
  if (dir !== "BUY" && dir !== "SELL") return false;
  const e = Number(entry), sl = Number(stopLoss), tp1 = Number(takeProfit1);
  if (![e, sl, tp1].every(function (n) { return Number.isFinite(n) && n > 0; })) return false;
  if (dir === "BUY") {
    if (!(sl < e && tp1 > e)) return false;
    if (takeProfit2 != null && Number.isFinite(Number(takeProfit2)) && Number(takeProfit2) <= tp1) return false;
    return true;
  }
  if (!(sl > e && tp1 < e)) return false;
  if (takeProfit2 != null && Number.isFinite(Number(takeProfit2)) && Number(takeProfit2) >= tp1) return false;
  return true;
}

function sanitizeAlertItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const pair = String(raw.pair || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 14);
  const condition = String(raw.condition || "").toUpperCase() === "BELOW" ? "BELOW" : "ABOVE";
  const target = Number(raw.target != null ? raw.target : raw.targetPrice);
  if (!pair || !Number.isFinite(target) || target <= 0) return null;
  const status = ["ACTIVE", "TRIGGERED", "PAUSED"].includes(String(raw.status || "ACTIVE").toUpperCase())
    ? String(raw.status || "ACTIVE").toUpperCase()
    : "ACTIVE";
  const trigPrice = raw.triggerPrice != null ? raw.triggerPrice : raw.triggeredPrice;
  return {
    id: String(raw.id || crypto.createHash("sha256").update(pair + ":" + condition + ":" + target).digest("hex").slice(0, 16)),
    pair,
    condition,
    target,
    targetPrice: target,
    note: typeof raw.note === "string" ? raw.note.replace(/[<>]/g, "").slice(0, 120) : "",
    status,
    triggeredAt: raw.triggeredAt || null,
    triggerPrice: Number.isFinite(Number(trigPrice)) ? Number(trigPrice) : null,
    triggeredPrice: Number.isFinite(Number(trigPrice)) ? Number(trigPrice) : null
  };
}

function sanitizeOutcomeItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const pair = String(raw.pair || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 14);
  const dir = String(raw.direction || "").toUpperCase();
  const entry = Number(raw.entry);
  const sl = Number(raw.sl);
  const tp1 = Number(raw.tp1);
  const tp2 = raw.tp2 != null ? Number(raw.tp2) : null;
  if (!pair || !isValidLevelGeometry(dir, entry, sl, tp1, tp2)) return null;
  const tf = String(raw.tf || raw.timeframe || "15m").slice(0, 12);
  const createdAt = raw.createdAt && Number.isFinite(Date.parse(raw.createdAt)) ? raw.createdAt : new Date().toISOString();
  const expiresAt = raw.expiresAt && Number.isFinite(Date.parse(raw.expiresAt))
    ? raw.expiresAt
    : new Date(Date.parse(createdAt) + tfExpiryMs(tf)).toISOString();
  const allowedStatus = ["ACTIVE", "TP1_HIT", "TP2_HIT", "SL_HIT", "EXPIRED", "INVALIDATED"];
  const status = allowedStatus.includes(String(raw.status || "ACTIVE").toUpperCase())
    ? String(raw.status || "ACTIVE").toUpperCase()
    : "ACTIVE";
  return {
    id: String(raw.id || (pair + "_" + dir + "_" + createdAt)).slice(0, 80),
    pair,
    direction: dir,
    tf,
    entry,
    sl,
    tp1,
    tp2: Number.isFinite(tp2) && tp2 > 0 ? tp2 : null,
    status,
    createdAt,
    expiresAt,
    updatedAt: raw.updatedAt || createdAt,
    reason: raw.reason || null
  };
}

async function syncDeviceAlerts({ subscription, deviceId, alerts, outcomes }) {
  const redis = getRedis();
  const id = getDeviceIdFromSubscription(subscription, deviceId);
  if (!id) throw new Error("A valid device push subscription or deviceId is required");

  if (validSubscription(subscription)) {
    await redis.set("dagbo:push:sub:" + id, JSON.stringify(subscription));
    await redis.sadd("dagbo:push:subscriptions", id);
  }

  const safeAlerts = (Array.isArray(alerts) ? alerts : []).map(sanitizeAlertItem).filter(Boolean).slice(0, 60);
  const safeOutcomes = (Array.isArray(outcomes) ? outcomes : []).map(sanitizeOutcomeItem).filter(Boolean).slice(0, 60);
  const rawDeviceId = whatsapp.sanitizeDeviceId(deviceId);
  const record = {
    deviceId: id,
    rawDeviceId: rawDeviceId || id,
    updatedAt: new Date().toISOString(),
    alerts: safeAlerts,
    outcomes: safeOutcomes
  };
  await redis.set(ALERT_DATA_PREFIX + id, JSON.stringify(record), { ex: 60 * 60 * 24 * 30 });
  await redis.sadd(ALERT_DEVICES_SET, id);
  return { deviceId: id, rawDeviceId: rawDeviceId || id, alertCount: safeAlerts.length, outcomeCount: safeOutcomes.length, updatedAt: record.updatedAt };
}

async function appendAlertEvent(deviceId, event) {
  const redis = getRedis();
  const key = ALERT_EVENTS_PREFIX + deviceId;
  let current = [];
  try {
    const raw = await redis.get(key);
    if (raw) current = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(current)) current = [];
  } catch (_) { current = []; }
  current.unshift(Object.assign({ id: "evt_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6), time: new Date().toISOString() }, event));
  current = current.slice(0, 50);
  await redis.set(key, JSON.stringify(current), { ex: 60 * 60 * 24 * 14 });
}

async function getAlertEvents(subscription, deviceId) {
  const id = getDeviceIdFromSubscription(subscription, deviceId);
  if (!id) return [];
  const redis = getRedis();
  try {
    const raw = await redis.get(ALERT_EVENTS_PREFIX + id);
    if (!raw) return [];
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) { return []; }
}

async function pushToDevice(deviceId, payloadObj) {
  const redis = getRedis();
  const subRaw = await redis.get("dagbo:push:sub:" + deviceId);
  if (!subRaw) return false;
  try {
    await configureVapid();
    const sub = typeof subRaw === "string" ? JSON.parse(subRaw) : subRaw;
    await webpush.sendNotification(sub, JSON.stringify(payloadObj), { TTL: 900, urgency: "high" });
    return true;
  } catch (err) {
    if (err && [404, 410].includes(err.statusCode)) {
      await redis.del("dagbo:push:sub:" + deviceId);
      await redis.srem("dagbo:push:subscriptions", deviceId);
    }
    return false;
  }
}

async function evaluateSyncedAlertsForMarket(pair, livePrice, analysisDirection) {
  const cleanPair = String(pair || "").toUpperCase();
  const price = Number(livePrice);
  const now = Date.now();
  const redis = getRedis();
  let triggeredAlerts = 0;
  let resolvedOutcomes = 0;

  let deviceIds = [];
  try {
    deviceIds = await redis.smembers(ALERT_DEVICES_SET);
  } catch (_) { return { triggeredAlerts: 0, resolvedOutcomes: 0 }; }

  for (const deviceId of deviceIds.slice(0, 50)) {
    try {
      const raw = await redis.get(ALERT_DATA_PREFIX + deviceId);
      if (!raw) continue;
      const record = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!record || typeof record !== "object") continue;
      let changed = false;

      if (Number.isFinite(price) && price > 0 && Array.isArray(record.alerts)) {
        for (const alert of record.alerts) {
          if (!alert || alert.status !== "ACTIVE" || alert.pair !== cleanPair) continue;
          const hit = (alert.condition === "ABOVE" && price >= alert.target) ||
            (alert.condition === "BELOW" && price <= alert.target);
          if (!hit) continue;
          alert.status = "TRIGGERED";
          alert.triggerPrice = price;
          alert.triggeredPrice = price;
          alert.triggeredAt = new Date(now).toISOString();
          changed = true;
          triggeredAlerts++;

          const title = "🔔 Price Alert: " + cleanPair + " @ " + price;
          const body = cleanPair + " crossed " + alert.condition.toLowerCase() + " " + alert.target +
            (alert.note ? " (" + alert.note + ")" : "");
          await appendAlertEvent(deviceId, { type: "PRICE_ALERT", alertId: alert.id, pair: cleanPair, price, title, message: body });
          await pushToDevice(deviceId, { title, body, tag: "dagbo-price-" + alert.id, url: "/alerts.html" });
          await whatsapp.notifyDeviceWhatsApp(record.rawDeviceId || deviceId, "alerts", "*" + title + "*\n" + body, "price-" + alert.id).catch(function () {});
        }
      }

      if (Array.isArray(record.outcomes)) {
        for (const out of record.outcomes) {
          if (!out || out.pair !== cleanPair) continue;
          if (out.status !== "ACTIVE" && out.status !== "TP1_HIT") continue;
          const isBuy = out.direction === "BUY";
          const expMs = out.expiresAt ? Date.parse(out.expiresAt) : Infinity;

          let nextStatus = null;
          let title = "";
          let body = "";

          if (Number.isFinite(price) && price > 0) {
            const hitTp2 = out.tp2 != null && (isBuy ? price >= out.tp2 : price <= out.tp2);
            const hitTp1 = isBuy ? price >= out.tp1 : price <= out.tp1;
            const hitSl = isBuy ? price <= out.sl : price >= out.sl;

            if (out.status === "ACTIVE" && hitTp2) {
              nextStatus = "TP2_HIT";
              title = "🎯 TP2 Reached: " + cleanPair + " " + out.direction;
              body = cleanPair + " reached TP2 (" + out.tp2 + ") @ " + price;
            } else if (out.status === "ACTIVE" && hitTp1) {
              nextStatus = "TP1_HIT";
              title = "🎯 TP1 Reached: " + cleanPair + " " + out.direction;
              body = cleanPair + " reached TP1 (" + out.tp1 + ") @ " + price;
            } else if (out.status === "TP1_HIT" && hitTp2) {
              nextStatus = "TP2_HIT";
              title = "🎯 TP2 Reached: " + cleanPair + " " + out.direction;
              body = cleanPair + " completed full target TP2 (" + out.tp2 + ") @ " + price;
            } else if (hitSl) {
              nextStatus = out.status === "ACTIVE" ? "INVALIDATED" : "SL_HIT";
              title = out.status === "ACTIVE"
                ? "❌ Setup Invalidated / SL Hit: " + cleanPair
                : "🛑 Stop Loss Hit: " + cleanPair;
              body = cleanPair + " " + out.direction + " crossed invalidation/SL (" + out.sl + ") @ " + price;
            }
          }

          if (!nextStatus && out.status === "ACTIVE" && analysisDirection && (analysisDirection === "BUY" || analysisDirection === "SELL") && analysisDirection !== out.direction) {
            nextStatus = "INVALIDATED";
            title = "❌ Signal Invalidated: " + cleanPair;
            body = cleanPair + " setup (" + out.direction + ") invalidated by opposing " + analysisDirection + " structure.";
          }

          if (!nextStatus && out.status === "ACTIVE" && Number.isFinite(expMs) && now >= expMs) {
            nextStatus = "EXPIRED";
            title = "⌛ Signal Expired: " + cleanPair + " (" + out.tf + ")";
            body = cleanPair + " " + out.direction + " setup expired after validity window without reaching TP1 or SL.";
          }

          if (nextStatus && nextStatus !== out.status) {
            out.status = nextStatus;
            out.updatedAt = new Date(now).toISOString();
            out.hitPrice = Number.isFinite(price) && price > 0 ? price : null;
            out.hitAt = out.updatedAt;
            out.reason = body;
            changed = true;
            resolvedOutcomes++;
            await appendAlertEvent(deviceId, { type: nextStatus, outcomeId: out.id, pair: cleanPair, price: out.hitPrice, title, message: body });
            await pushToDevice(deviceId, { title, body, tag: "dagbo-outcome-" + out.id + "-" + nextStatus, url: "/alerts.html" });
            await whatsapp.notifyDeviceWhatsApp(record.rawDeviceId || deviceId, "alerts", "*" + title + "*\n" + body, "outcome-" + out.id + "-" + nextStatus).catch(function () {});
          }
        }
      }

      if (changed) {
        record.updatedAt = new Date(now).toISOString();
        await redis.set(ALERT_DATA_PREFIX + deviceId, JSON.stringify(record), { ex: 60 * 60 * 24 * 30 });
      }
    } catch (_) {}
  }

  return { triggeredAlerts, resolvedOutcomes };
}

async function notifyMarketDataFailure(pairs, errorMessage) {
  const cleanPairs = Array.from(new Set((Array.isArray(pairs) ? pairs : [pairs]).map(function (p) {
    return String(p || "").toUpperCase();
  }).filter(Boolean)));
  if (!cleanPairs.length) return { notified: false };

  const redis = getRedis();
  const signature = cleanPairs.slice().sort().join(",");
  try {
    const prevRaw = await redis.get(DATA_FAIL_STATE_KEY);
    const prev = prevRaw ? (typeof prevRaw === "string" ? JSON.parse(prevRaw) : prevRaw) : null;
    if (prev && prev.signature === signature && Date.now() - Number(prev.at || 0) < 60 * 60 * 1000) {
      return { notified: false, deduplicated: true };
    }
    await redis.set(DATA_FAIL_STATE_KEY, JSON.stringify({ signature, at: Date.now() }), { ex: 60 * 60 * 24 });
  } catch (_) {}

  const title = "⚠️ Market Data Alert: " + cleanPairs.join(", ");
  const body = "Live market feed failed or returned stale candles for " + cleanPairs.join(", ") +
    (errorMessage ? " (" + String(errorMessage).slice(0, 100) + ")" : "") +
    ". Automated signals paused for affected instruments until live feed recovers.";

  let subIds = [];
  try { subIds = await redis.smembers("dagbo:push:subscriptions"); } catch (_) {}
  let sent = 0;
  for (const id of subIds) {
    await appendAlertEvent(id, { type: "DATA_ERROR", pair: cleanPairs[0], title, message: body }).catch(function () {});
    if (await pushToDevice(id, { title, body, tag: "dagbo-data-error", url: "/alerts.html" })) {
      sent++;
    }
  }
  const waData = await whatsapp.broadcastWhatsAppEvent({
    category: "alerts",
    dedupeSeed: "datafail|" + signature,
    title,
    body,
    dedupeSeconds: 3600
  }).catch(function () { return { sent: 0 }; });
  return { notified: sent > 0 || (waData && waData.sent > 0), sent, whatsappSent: waData ? waData.sent : 0 };
}

async function clearMarketDataFailure() {
  const redis = getRedis();
  try { await redis.del(DATA_FAIL_STATE_KEY); } catch (_) {}
}

module.exports = {
  tfExpiryMs,
  isValidLevelGeometry,
  syncDeviceAlerts,
  getAlertEvents,
  appendAlertEvent,
  evaluateSyncedAlertsForMarket,
  notifyMarketDataFailure,
  clearMarketDataFailure
};
