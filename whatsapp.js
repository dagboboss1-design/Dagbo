"use strict";

const crypto = require("crypto");
const { getRedis } = require("./redis");

const WA_SUBSCRIBERS_SET = "dagbo:whatsapp:subscribers";
const WA_SUB_PREFIX = "dagbo:whatsapp:sub:";
const WA_SECRET_PREFIX = "dagbo:whatsapp:secret:";
const WA_EVENTS_PREFIX = "dagbo:whatsapp:events:";
const WA_DEDUPE_PREFIX = "dagbo:whatsapp:dedupe:";
const SUB_TTL_SECONDS = 60 * 60 * 24 * 180;

function sanitizeSecret(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").trim();
  if (!cleaned || cleaned.length < 4) return "";
  if (/^(missing|undefined|null|none|changeme|placeholder|your[_-])/i.test(cleaned)) return "";
  if (cleaned.startsWith("<") && cleaned.endsWith(">")) return "";
  return cleaned;
}

function normalizePhoneNumber(raw) {
  if (raw == null) return null;
  let cleaned = String(raw).trim();
  if (!cleaned) return null;
  cleaned = cleaned.replace(/^whatsapp:/i, "").replace(/[\s\-().]/g, "");
  if (cleaned.startsWith("00")) {
    cleaned = "+" + cleaned.slice(2);
  }
  if (/^[1-9]\d{6,14}$/.test(cleaned)) {
    cleaned = "+" + cleaned;
  }
  if (!/^\+[1-9]\d{6,14}$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function digitsOnly(phone) {
  const norm = normalizePhoneNumber(phone);
  return norm ? norm.slice(1) : "";
}

function maskPhone(phone) {
  const norm = normalizePhoneNumber(phone);
  if (!norm) return "";
  if (norm.length <= 7) return norm.slice(0, 2) + "••••" + norm.slice(-2);
  return norm.slice(0, 4) + "••••" + norm.slice(-4);
}

function sanitizeDeviceId(raw) {
  const clean = String(raw || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 96);
  return clean.length >= 4 ? clean : null;
}

function sanitizeMessageText(raw, maxLen) {
  const cap = Number.isFinite(maxLen) ? maxLen : 1800;
  return String(raw || "")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "")
    .trim()
    .slice(0, cap);
}

function buildWaMeUrl(phone, text) {
  const digits = digitsOnly(phone);
  const safeText = sanitizeMessageText(text, 1400);
  const base = digits ? ("https://wa.me/" + digits) : "https://wa.me/";
  return safeText ? (base + "?text=" + encodeURIComponent(safeText)) : base;
}

function getProviderStatus() {
  const metaToken = sanitizeSecret(process.env.WHATSAPP_CLOUD_TOKEN || process.env.META_WHATSAPP_TOKEN);
  const metaPhoneId = sanitizeSecret(process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_WHATSAPP_PHONE_ID);
  const twilioSid = sanitizeSecret(process.env.TWILIO_ACCOUNT_SID);
  const twilioToken = sanitizeSecret(process.env.TWILIO_AUTH_TOKEN);
  const twilioFrom = sanitizeSecret(process.env.TWILIO_WHATSAPP_FROM);
  const callmebotGlobal = sanitizeSecret(process.env.CALLMEBOT_APIKEY || process.env.CALLMEBOT_API_KEY);

  const metaCloud = Boolean(metaToken && metaPhoneId);
  const twilio = Boolean(twilioSid && twilioToken && twilioFrom);
  const callmebotServerKey = Boolean(callmebotGlobal);

  const activeProviders = [];
  if (metaCloud) activeProviders.push("meta-cloud");
  if (twilio) activeProviders.push("twilio");
  if (callmebotServerKey) activeProviders.push("callmebot");

  return {
    metaCloud,
    twilio,
    callmebotServerKey,
    anyServerProvider: activeProviders.length > 0,
    activeProviders
  };
}

function formatSignalWhatsAppText(sig) {
  const pair = String((sig && sig.pair) || "XAUUSD").toUpperCase();
  const signalName = String((sig && (sig.signal || sig.direction || sig.final)) || "SETUP").toUpperCase();
  const tf = String((sig && (sig.timeframeLabel || sig.timeframe)) || "15m");
  const entry = sig && sig.entry != null ? sig.entry : "--";
  const sl = sig && (sig.sl != null ? sig.sl : sig.stopLoss) != null ? (sig.sl != null ? sig.sl : sig.stopLoss) : "--";
  const tp1 = sig && (sig.tp1 != null ? sig.tp1 : (sig.takeProfit != null ? sig.takeProfit : sig.tp)) != null
    ? (sig.tp1 != null ? sig.tp1 : (sig.takeProfit != null ? sig.takeProfit : sig.tp))
    : "--";
  const tp2 = sig && sig.tp2 != null ? sig.tp2 : null;
  const conf = sig && Number.isFinite(Number(sig.confidence)) ? (Number(sig.confidence) + "%") : "";
  const provider = (sig && (sig.provider || sig.quoteProvider)) || "Live Feed";
  const lagosTime = new Intl.DateTimeFormat("en-NG", {
    timeZone: "Africa/Lagos",
    dateStyle: "short",
    timeStyle: "short",
    hourCycle: "h23"
  }).format(new Date()) + " WAT";

  const lines = [
    "◈ *DAGBO SIGNAL* · *" + pair + "* (" + tf + ")",
    "Signal: *" + signalName + "*" + (conf ? " · " + conf + " conf" : ""),
    "Entry: `" + entry + "`",
    "Stop Loss: `" + sl + "`",
    "Take Profit 1: `" + tp1 + "`",
    tp2 != null ? ("Take Profit 2: `" + tp2 + "`") : null,
    "Feed: " + provider + " · " + lagosTime,
    "Confirm structure & spreads on your broker before trading."
  ].filter(Boolean);
  return lines.join("\n");
}

async function sendViaMetaCloud(toDigits, message) {
  const token = sanitizeSecret(process.env.WHATSAPP_CLOUD_TOKEN || process.env.META_WHATSAPP_TOKEN);
  const phoneId = sanitizeSecret(process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_WHATSAPP_PHONE_ID);
  if (!token || !phoneId) {
    throw new Error("Meta WhatsApp Cloud API is not configured");
  }
  const graphVersion = String(process.env.WHATSAPP_GRAPH_VERSION || "v21.0").replace(/[^a-zA-Z0-9._-]/g, "");
  const url = "https://graph.facebook.com/" + graphVersion + "/" + encodeURIComponent(phoneId) + "/messages";
  const body = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: toDigits,
    type: "text",
    text: { preview_url: false, body: sanitizeMessageText(message, 4000) }
  };

  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + token
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000)
  });
  const data = await res.json().catch(function () { return {}; });
  if (res.ok && data && Array.isArray(data.messages) && data.messages[0] && data.messages[0].id) {
    return { ok: true, provider: "meta-cloud", messageId: data.messages[0].id };
  }

  const errCode = data && data.error && Number(data.error.code);
  const templateName = sanitizeSecret(process.env.WHATSAPP_TEMPLATE_NAME || "");
  // If outside 24h customer-care window (131047) and a fallback approved template is configured, send template
  if (errCode === 131047 && templateName) {
    const templateLang = sanitizeSecret(process.env.WHATSAPP_TEMPLATE_LANG || "") || "en_US";
    const tplRes = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + token
      },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to: toDigits,
        type: "template",
        template: {
          name: templateName,
          language: { code: templateLang },
          components: [{
            type: "body",
            parameters: [{ type: "text", text: sanitizeMessageText(message, 1000) }]
          }]
        }
      }),
      signal: AbortSignal.timeout(10000)
    });
    const tplData = await tplRes.json().catch(function () { return {}; });
    if (tplRes.ok && tplData && Array.isArray(tplData.messages) && tplData.messages[0] && tplData.messages[0].id) {
      return { ok: true, provider: "meta-cloud-template", messageId: tplData.messages[0].id };
    }
  }

  const errMsg = (data && data.error && data.error.message) || ("Meta WhatsApp HTTP " + res.status);
  throw new Error(String(errMsg).slice(0, 220));
}

async function sendViaTwilio(toPhone, message) {
  const sid = sanitizeSecret(process.env.TWILIO_ACCOUNT_SID);
  const authToken = sanitizeSecret(process.env.TWILIO_AUTH_TOKEN);
  const fromRaw = sanitizeSecret(process.env.TWILIO_WHATSAPP_FROM);
  if (!sid || !authToken || !fromRaw) {
    throw new Error("Twilio WhatsApp API is not configured");
  }
  const fromPhone = normalizePhoneNumber(fromRaw) || fromRaw;
  const fromFormatted = fromPhone.startsWith("whatsapp:") ? fromPhone : ("whatsapp:" + fromPhone);
  const toFormatted = "whatsapp:" + toPhone;

  const form = new URLSearchParams();
  form.set("To", toFormatted);
  form.set("From", fromFormatted);
  form.set("Body", sanitizeMessageText(message, 1550));

  const auth = Buffer.from(sid + ":" + authToken).toString("base64");
  const url = "https://api.twilio.com/2010-04-01/Accounts/" + encodeURIComponent(sid) + "/Messages.json";
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: "Basic " + auth
    },
    body: form.toString(),
    signal: AbortSignal.timeout(10000)
  });
  const data = await res.json().catch(function () { return {}; });
  if (!res.ok || !data || !data.sid) {
    const errMsg = (data && (data.message || data.detail)) || ("Twilio WhatsApp HTTP " + res.status);
    throw new Error(String(errMsg).slice(0, 220));
  }
  return { ok: true, provider: "twilio", messageId: data.sid };
}

async function sendViaCallMeBot(toDigits, apiKey, message) {
  const key = sanitizeSecret(apiKey || process.env.CALLMEBOT_APIKEY || process.env.CALLMEBOT_API_KEY);
  if (!key) {
    throw new Error("CallMeBot API key is not configured");
  }
  const url = "https://api.callmebot.com/whatsapp.php?phone=" + encodeURIComponent(toDigits) +
    "&text=" + encodeURIComponent(sanitizeMessageText(message, 1500)) +
    "&apikey=" + encodeURIComponent(key);

  const res = await fetch(url, {
    method: "GET",
    signal: AbortSignal.timeout(12000)
  });
  const text = await res.text().catch(function () { return ""; });
  const lowered = text.toLowerCase();
  if (!res.ok || /\b(error|invalid|wrong|paused|blocked|banned|not found)\b/i.test(lowered)) {
    const cleanErr = text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 180);
    throw new Error(cleanErr || ("CallMeBot HTTP " + res.status));
  }
  if (!/(message queued|queued|sent|success)/i.test(lowered) && text.trim().length > 0 && res.status >= 400) {
    throw new Error("CallMeBot returned an unexpected response (" + res.status + ")");
  }
  return { ok: true, provider: "callmebot", messageId: "cmb_" + Date.now() };
}

async function appendDeliveryEvent(deviceId, event) {
  const id = sanitizeDeviceId(deviceId);
  if (!id) return;
  const redis = getRedis();
  const key = WA_EVENTS_PREFIX + id;
  let current = [];
  try {
    const raw = await redis.get(key);
    if (raw) current = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(current)) current = [];
  } catch (_) { current = []; }
  current.unshift(Object.assign({
    id: "wa_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    time: new Date().toISOString()
  }, event));
  current = current.slice(0, 30);
  await redis.set(key, JSON.stringify(current), { ex: 60 * 60 * 24 * 14 });
}

async function getDeliveryEvents(deviceId) {
  const id = sanitizeDeviceId(deviceId);
  if (!id) return [];
  const redis = getRedis();
  try {
    const raw = await redis.get(WA_EVENTS_PREFIX + id);
    if (!raw) return [];
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) { return []; }
}

async function getPersonalGatewayKey(deviceId) {
  const id = sanitizeDeviceId(deviceId);
  if (!id) return "";
  const redis = getRedis();
  try {
    const raw = await redis.get(WA_SECRET_PREFIX + id);
    if (!raw) return "";
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    return sanitizeSecret(parsed && parsed.callmebotApiKey);
  } catch (_) {
    return "";
  }
}

async function connectSubscriber({ deviceId, phone, enabled, categories, pairs, callmebotApiKey, clearCallmebotKey }) {
  const id = sanitizeDeviceId(deviceId);
  if (!id) throw new Error("A valid deviceId is required");

  const normPhone = normalizePhoneNumber(phone);
  if (!normPhone) {
    throw new Error("Enter a valid WhatsApp phone number with country code (e.g. +2348012345678).");
  }

  const redis = getRedis();
  const existingRaw = await redis.get(WA_SUB_PREFIX + id).catch(function () { return null; });
  let existing = null;
  try { existing = existingRaw ? (typeof existingRaw === "string" ? JSON.parse(existingRaw) : existingRaw) : null; } catch (_) {}

  let personalKey = await getPersonalGatewayKey(id);
  if (clearCallmebotKey === true) {
    await redis.del(WA_SECRET_PREFIX + id);
    personalKey = "";
  } else if (typeof callmebotApiKey === "string" && callmebotApiKey.trim()) {
    const cleanKey = sanitizeSecret(callmebotApiKey);
    if (!cleanKey) {
      throw new Error("Invalid gateway API key format.");
    }
    await redis.set(WA_SECRET_PREFIX + id, JSON.stringify({ callmebotApiKey: cleanKey, updatedAt: new Date().toISOString() }), { ex: SUB_TTL_SECONDS });
    personalKey = cleanKey;
  }

  const safeCategories = {
    signals: categories && typeof categories.signals === "boolean"
      ? categories.signals
      : (existing && existing.categories ? existing.categories.signals !== false : true),
    alerts: categories && typeof categories.alerts === "boolean"
      ? categories.alerts
      : (existing && existing.categories ? existing.categories.alerts !== false : true),
    news: categories && typeof categories.news === "boolean"
      ? categories.news
      : (existing && existing.categories ? existing.categories.news !== false : true)
  };

  const safePairs = Array.isArray(pairs)
    ? Array.from(new Set(pairs.map(function (p) { return String(p || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 14); }).filter(Boolean))).slice(0, 30)
    : (existing && Array.isArray(existing.pairs) ? existing.pairs : []);

  const record = {
    deviceId: id,
    phone: normPhone,
    digits: digitsOnly(normPhone),
    enabled: typeof enabled === "boolean" ? enabled : true,
    categories: safeCategories,
    pairs: safePairs,
    hasPersonalKey: Boolean(personalKey),
    updatedAt: new Date().toISOString()
  };

  await redis.set(WA_SUB_PREFIX + id, JSON.stringify(record), { ex: SUB_TTL_SECONDS });
  await redis.sadd(WA_SUBSCRIBERS_SET, id);

  const providers = getProviderStatus();
  return {
    connected: record.enabled,
    automatedReady: Boolean(providers.anyServerProvider || personalKey),
    phoneMasked: maskPhone(record.phone),
    digits: record.digits,
    enabled: record.enabled,
    categories: record.categories,
    hasPersonalKey: record.hasPersonalKey,
    waMeUrl: buildWaMeUrl(record.phone),
    updatedAt: record.updatedAt
  };
}

async function disconnectSubscriber(deviceId) {
  const id = sanitizeDeviceId(deviceId);
  if (!id) throw new Error("A valid deviceId is required");
  const redis = getRedis();
  await redis.del(WA_SUB_PREFIX + id);
  await redis.del(WA_SECRET_PREFIX + id);
  await redis.srem(WA_SUBSCRIBERS_SET, id);
  return { disconnected: true };
}

async function getSubscriberStatus(deviceId) {
  const id = sanitizeDeviceId(deviceId);
  if (!id) return null;
  const redis = getRedis();
  try {
    const raw = await redis.get(WA_SUB_PREFIX + id);
    if (!raw) return null;
    const rec = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!rec || !rec.phone) return null;
    const personalKey = await getPersonalGatewayKey(id);
    const providers = getProviderStatus();
    return {
      deviceId: id,
      connected: rec.enabled !== false,
      automatedReady: Boolean(providers.anyServerProvider || personalKey),
      phoneMasked: maskPhone(rec.phone),
      enabled: rec.enabled !== false,
      categories: rec.categories || { signals: true, alerts: true, news: true },
      pairs: Array.isArray(rec.pairs) ? rec.pairs : [],
      hasPersonalKey: Boolean(personalKey),
      waMeUrl: buildWaMeUrl(rec.phone),
      updatedAt: rec.updatedAt || null
    };
  } catch (_) {
    return null;
  }
}

async function sendWhatsAppMessage({ to, message, category, dedupeSeed, dedupeSeconds, deviceId }) {
  const normPhone = normalizePhoneNumber(to);
  if (!normPhone) {
    throw new Error("Valid E.164 recipient WhatsApp phone number is required");
  }
  const cleanMsg = sanitizeMessageText(message, 1800);
  if (!cleanMsg) {
    throw new Error("Message text is required");
  }

  const redis = getRedis();
  if (dedupeSeed) {
    const dedupeHash = crypto.createHash("sha256")
      .update(digitsOnly(normPhone) + "|" + String(dedupeSeed))
      .digest("hex")
      .slice(0, 32);
    const claimed = await redis.set(WA_DEDUPE_PREFIX + dedupeHash, "1", {
      nx: true,
      ex: Number.isFinite(dedupeSeconds) ? Math.max(30, dedupeSeconds) : 7200
    });
    if (claimed !== "OK") {
      return { ok: true, duplicate: true, skipped: true };
    }
  }

  const toDigits = digitsOnly(normPhone);
  const providers = getProviderStatus();
  const personalCallMeBotKey = deviceId ? await getPersonalGatewayKey(deviceId) : "";
  const effectiveCallMeBotKey = personalCallMeBotKey || sanitizeSecret(process.env.CALLMEBOT_APIKEY || process.env.CALLMEBOT_API_KEY);

  const attempts = [];
  if (providers.metaCloud) {
    attempts.push(function () { return sendViaMetaCloud(toDigits, cleanMsg); });
  }
  if (providers.twilio) {
    attempts.push(function () { return sendViaTwilio(normPhone, cleanMsg); });
  }
  if (effectiveCallMeBotKey) {
    attempts.push(function () { return sendViaCallMeBot(toDigits, effectiveCallMeBotKey, cleanMsg); });
  }

  if (!attempts.length) {
    const err = new Error("No automated WhatsApp delivery key configured yet (Meta Cloud, Twilio, or personal CallMeBot key).");
    err.code = "WHATSAPP_PROVIDER_UNCONFIGURED";
    throw err;
  }

  let lastError = null;
  for (const runAttempt of attempts) {
    try {
      const result = await runAttempt();
      if (deviceId) {
        await appendDeliveryEvent(deviceId, {
          category: category || "message",
          status: "SENT",
          provider: result.provider,
          messageId: result.messageId || null,
          preview: cleanMsg.slice(0, 120)
        }).catch(function () {});
      }
      return result;
    } catch (err) {
      lastError = err;
    }
  }

  if (deviceId) {
    await appendDeliveryEvent(deviceId, {
      category: category || "message",
      status: "FAILED",
      error: lastError ? String(lastError.message || "Delivery failed").slice(0, 160) : "Delivery failed",
      preview: cleanMsg.slice(0, 120)
    }).catch(function () {});
  }
  throw lastError || new Error("WhatsApp delivery failed");
}

async function notifyDeviceWhatsApp(deviceId, category, message, dedupeSeed) {
  const id = sanitizeDeviceId(deviceId);
  if (!id) return { sent: false, reason: "no_device_id" };
  const redis = getRedis();
  let rec = null;
  try {
    const raw = await redis.get(WA_SUB_PREFIX + id);
    if (raw) rec = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch (_) {}

  if (!rec || rec.enabled === false || !rec.phone) {
    return { sent: false, reason: "not_connected" };
  }
  const cat = category || "alerts";
  if (rec.categories && rec.categories[cat] === false) {
    return { sent: false, reason: "category_disabled" };
  }
  try {
    const res = await sendWhatsAppMessage({
      to: rec.phone,
      message,
      category: cat,
      dedupeSeed: dedupeSeed || null,
      deviceId: id
    });
    return Object.assign({ sent: !res.duplicate }, res);
  } catch (err) {
    return { sent: false, error: err && err.message ? err.message : String(err) };
  }
}

async function broadcastWhatsAppEvent({ category = "signals", dedupeSeed, title, body, pair, message, dedupeSeconds = 7200 }) {
  const redis = getRedis();
  let ids = [];
  try {
    ids = await redis.smembers(WA_SUBSCRIBERS_SET);
  } catch (_) {
    return { sent: 0, skipped: 0, failed: 0, subscribers: 0 };
  }
  if (!ids.length) return { sent: 0, skipped: 0, failed: 0, subscribers: 0 };

  const text = sanitizeMessageText(
    message || ((title ? ("*" + String(title).trim() + "*\n") : "") + String(body || "")),
    1800
  );
  if (!text) return { sent: 0, skipped: 0, failed: 0, subscribers: ids.length };

  const cleanPair = pair ? String(pair).toUpperCase().replace(/[^A-Z0-9]/g, "") : "";
  let sent = 0, skipped = 0, failed = 0;

  for (const id of ids.slice(0, 50)) {
    try {
      const raw = await redis.get(WA_SUB_PREFIX + id);
      if (!raw) {
        await redis.srem(WA_SUBSCRIBERS_SET, id);
        continue;
      }
      const rec = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (!rec || rec.enabled === false || !rec.phone) {
        skipped++;
        continue;
      }
      if (rec.categories && rec.categories[category] === false) {
        skipped++;
        continue;
      }
      if (cleanPair && Array.isArray(rec.pairs) && rec.pairs.length > 0 && !rec.pairs.includes(cleanPair)) {
        skipped++;
        continue;
      }

      const out = await sendWhatsAppMessage({
        to: rec.phone,
        message: text,
        category,
        dedupeSeed,
        dedupeSeconds,
        deviceId: id
      });
      if (out.duplicate) skipped++;
      else sent++;
    } catch (_) {
      failed++;
    }
  }

  return { sent, skipped, failed, subscribers: ids.length };
}

module.exports = {
  normalizePhoneNumber,
  digitsOnly,
  maskPhone,
  sanitizeDeviceId,
  sanitizeMessageText,
  buildWaMeUrl,
  getProviderStatus,
  formatSignalWhatsAppText,
  connectSubscriber,
  disconnectSubscriber,
  getSubscriberStatus,
  getDeliveryEvents,
  sendWhatsAppMessage,
  notifyDeviceWhatsApp,
  broadcastWhatsAppEvent
};
