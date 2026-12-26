"use strict";

const crypto = require("crypto");
const whatsapp = require("../lib/whatsapp");
const { getRedis } = require("../lib/redis");

const RATE_LIMIT_MAX = 15;
const RATE_LIMIT_WINDOW_SEC = 600;
const rateFallback = new Map();

function authorized(req) {
  const secrets = [
    process.env.DAGBO_CRON_SECRET,
    process.env.CRON_SECRET,
    process.env.SIGNAL_PUSH_SECURITY,
    process.env.Signal_push_security,
    process.env.SIGNAL_PUSH_SECRET
  ].filter(function (v) { return typeof v === "string" && v.length > 0; });
  if (!secrets.length) return false;
  const authHeader = String((req.headers && req.headers.authorization) || "").trim();
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();
  if (!token) return false;
  return secrets.some(function (secret) {
    const a = Buffer.from(token);
    const b = Buffer.from(secret);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  });
}

async function checkRateLimit(req, tag) {
  const forwarded = (req.headers && req.headers["x-real-ip"]) ||
    (req.headers && typeof req.headers["x-forwarded-for"] === "string"
      ? req.headers["x-forwarded-for"].split(",")[0].trim()
      : "");
  const ip = String(forwarded || "local").slice(0, 80);
  const hash = crypto.createHash("sha256").update(tag + "|" + ip).digest("hex").slice(0, 24);
  const key = "dagbo:wa:rate:" + hash;

  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    try {
      const redis = getRedis();
      const count = Number(await redis.eval(
        "local c = redis.call('INCR', KEYS[1]); if c == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]); end; return c",
        [key],
        [RATE_LIMIT_WINDOW_SEC]
      ));
      if (Number.isFinite(count) && count > 0) {
        return { allowed: count <= RATE_LIMIT_MAX };
      }
    } catch (_) {}
  }

  const now = Date.now();
  const entry = rateFallback.get(key);
  if (!entry || now - entry.at >= RATE_LIMIT_WINDOW_SEC * 1000) {
    rateFallback.set(key, { at: now, count: 1 });
    return { allowed: true };
  }
  entry.count += 1;
  return { allowed: entry.count <= RATE_LIMIT_MAX };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const action = String((req.query && req.query.action) || (req.body && req.body.action) || "status").toLowerCase();

  try {
    if (req.method === "GET") {
      const deviceId = whatsapp.sanitizeDeviceId(req.query && req.query.deviceId);
      const providers = whatsapp.getProviderStatus();
      const subscriber = deviceId ? await whatsapp.getSubscriberStatus(deviceId) : null;
      const deliveries = deviceId ? await whatsapp.getDeliveryEvents(deviceId) : [];
      return res.status(200).json({
        success: true,
        providers: providers,
        subscriber: subscriber,
        deliveries: deliveries,
        callMeBotSetupSteps: [
          "Save +34 644 71 98 54 as 'CallMeBot' in your phone contacts.",
          "Send the exact WhatsApp message: I allow callmebot to send me messages",
          "Paste the API key CallMeBot replies with into Settings → WhatsApp Connection."
        ]
      });
    }

    if (req.method !== "POST") {
      return res.status(405).json({ error: "Method not allowed" });
    }

    const body = req.body || {};

    if (action === "connect") {
      const result = await whatsapp.connectSubscriber({
        deviceId: body.deviceId,
        phone: body.phone,
        enabled: typeof body.enabled === "boolean" ? body.enabled : true,
        categories: body.categories,
        pairs: body.pairs,
        callmebotApiKey: body.callmebotApiKey,
        clearCallmebotKey: body.clearCallmebotKey === true
      });
      return res.status(200).json({
        success: true,
        providers: whatsapp.getProviderStatus(),
        subscriber: result,
        message: result.automatedReady
          ? "WhatsApp connected for automatic signal & alert delivery."
          : "WhatsApp number saved for 1-tap signal sharing. Add a CallMeBot key or server WhatsApp credentials for automatic background delivery."
      });
    }

    if (action === "disconnect") {
      const deviceId = whatsapp.sanitizeDeviceId(body.deviceId);
      if (!deviceId) return res.status(400).json({ error: "Valid deviceId is required" });
      await whatsapp.disconnectSubscriber(deviceId);
      return res.status(200).json({ success: true, disconnected: true, message: "WhatsApp disconnected for this device." });
    }

    if (action === "test") {
      const rate = await checkRateLimit(req, "test");
      if (!rate.allowed) {
        return res.status(429).json({ error: "Too many WhatsApp test requests. Please wait a few minutes." });
      }
      const deviceId = whatsapp.sanitizeDeviceId(body.deviceId);
      if (!deviceId) {
        return res.status(400).json({ error: "Valid deviceId is required" });
      }
      const redis = getRedis();
      const rawSub = await redis.get("dagbo:whatsapp:sub:" + deviceId).catch(function () { return null; });
      let storedSub = null;
      try { storedSub = rawSub ? (typeof rawSub === "string" ? JSON.parse(rawSub) : rawSub) : null; } catch (_) {}

      const recipient = (storedSub && storedSub.phone) || whatsapp.normalizePhoneNumber(body.phone);
      if (!recipient) {
        return res.status(400).json({ error: "Save a valid WhatsApp phone number with country code first." });
      }

      const testText = "◈ *DAGBO SIGNAL — WhatsApp Test*\nYour WhatsApp connection is active! Live BUY/SELL setups, price alerts, and TP/SL updates will arrive here.\nOpen App: " +
        String(process.env.APP_URL || "https://ais-pre-3z35piol7safmlfpdkma45-1035267885215.europe-west2.run.app");

      try {
        const delivery = await whatsapp.sendWhatsAppMessage({
          to: recipient,
          message: testText,
          category: "test",
          deviceId: deviceId
        });
        return res.status(200).json({
          success: true,
          provider: delivery.provider,
          messageId: delivery.messageId,
          waMeUrl: whatsapp.buildWaMeUrl(recipient, testText),
          message: "Test message sent via " + delivery.provider + ". Check your WhatsApp."
        });
      } catch (err) {
        const needsSetup = err && err.code === "WHATSAPP_PROVIDER_UNCONFIGURED";
        return res.status(needsSetup ? 503 : 502).json({
          success: false,
          needsProviderSetup: needsSetup,
          fallbackWaMeUrl: whatsapp.buildWaMeUrl(recipient, testText),
          error: err && err.message ? err.message : "Could not send automated WhatsApp test message."
        });
      }
    }

    if (action === "send") {
      const rate = await checkRateLimit(req, "send");
      if (!rate.allowed) {
        return res.status(429).json({ error: "Too many WhatsApp send requests." });
      }
      const isBearerAuth = authorized(req);
      const deviceId = whatsapp.sanitizeDeviceId(body.deviceId);
      const text = body.signal && typeof body.signal === "object"
        ? whatsapp.formatSignalWhatsAppText(body.signal)
        : whatsapp.sanitizeMessageText(body.message, 1800);

      if (!text) {
        return res.status(400).json({ error: "Provide a message or valid signal payload." });
      }

      if (isBearerAuth && body.broadcast === true) {
        const summary = await whatsapp.broadcastWhatsAppEvent({
          category: String(body.category || "signals"),
          dedupeSeed: body.dedupeSeed || null,
          message: text,
          pair: body.signal && body.signal.pair ? body.signal.pair : body.pair
        });
        return res.status(200).json(Object.assign({ success: true }, summary));
      }

      if (isBearerAuth && body.to) {
        const out = await whatsapp.sendWhatsAppMessage({
          to: body.to,
          message: text,
          category: String(body.category || "signals"),
          dedupeSeed: body.dedupeSeed || null,
          deviceId: deviceId || undefined
        });
        return res.status(200).json(Object.assign({ success: true }, out));
      }

      if (!deviceId) {
        return res.status(401).json({ error: "Connect your WhatsApp on this device or provide authorization." });
      }
      const redis = getRedis();
      const rawSub = await redis.get("dagbo:whatsapp:sub:" + deviceId).catch(function () { return null; });
      const storedSub = rawSub ? (typeof rawSub === "string" ? JSON.parse(rawSub) : rawSub) : null;
      if (!storedSub || !storedSub.phone || storedSub.enabled === false) {
        return res.status(400).json({ error: "No active WhatsApp number registered for this device." });
      }
      try {
        const out = await whatsapp.sendWhatsAppMessage({
          to: storedSub.phone,
          message: text,
          category: String(body.category || "signals"),
          deviceId: deviceId
        });
        return res.status(200).json(Object.assign({ success: true }, out));
      } catch (err) {
        return res.status(err && err.code === "WHATSAPP_PROVIDER_UNCONFIGURED" ? 503 : 502).json({
          success: false,
          needsProviderSetup: Boolean(err && err.code === "WHATSAPP_PROVIDER_UNCONFIGURED"),
          fallbackWaMeUrl: whatsapp.buildWaMeUrl(storedSub.phone, text),
          error: err && err.message ? err.message : "WhatsApp send failed"
        });
      }
    }

    return res.status(400).json({ error: "Unknown action" });
  } catch (err) {
    return res.status(400).json({ error: err && err.message ? err.message : "WhatsApp request failed" });
  }
};
