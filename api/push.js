const webpush = require("web-push");
const { Redis } = require("@upstash/redis");
const crypto = require("crypto");
const confluence = require("../public/dagbo-confluence.js");
const { buildDumSystemPrompt, buildDumQuestionGuidance } = require("../lib/dum-brain");
const { getForexMarketStatus, isForexWeekendQuestion, isMarketHoursQuestion, isCurrentTimeQuestion, formatCurrentTime, formatForexStatus, formatForexSundayGuidance } = require("../lib/market-hours.js");

const SUBSCRIPTIONS = "dagbo:push:subscriptions";
const aiRateFallback = new Map();
const AI_RATE_LIMIT = 15;
const AI_RATE_WINDOW_SECONDS = 600;

async function checkAiRateLimit(req) {
  const forwarded = req.headers["x-real-ip"] ||
    (typeof req.headers["x-forwarded-for"] === "string" ? req.headers["x-forwarded-for"].split(",")[0].trim() : "");
  const ip = String(forwarded || "unknown").slice(0, 100);
  const id = crypto.createHash("sha256").update(ip).digest("hex");
  const key = "dagbo:ai:rate:" + id;

  if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
    try {
      const redis = getRedis();
      const count = Number(await redis.eval(
        "local count = redis.call('INCR', KEYS[1]); if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]); end; return count",
        [key],
        [AI_RATE_WINDOW_SECONDS]
      ));
      if (!Number.isFinite(count) || count < 1) throw new Error("AI rate-limit reservation returned an invalid count");
      return { allowed: count <= AI_RATE_LIMIT, remaining: Math.max(0, AI_RATE_LIMIT - count) };
    } catch (error) {
      console.error("DUM rate-limit Redis error:", error.message);
    }
  }

  // Fallback for deployments without Redis; serverless instances may have separate counters.
  const now = Date.now();
  const current = aiRateFallback.get(id);
  if (!current || now - current.startedAt >= AI_RATE_WINDOW_SECONDS * 1000) {
    aiRateFallback.set(id, { startedAt: now, count: 1 });
    return { allowed: true, remaining: AI_RATE_LIMIT - 1 };
  }
  current.count += 1;
  return { allowed: current.count <= AI_RATE_LIMIT, remaining: Math.max(0, AI_RATE_LIMIT - current.count) };
}

function getRedis() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) throw new Error("Push storage is not configured");
  return new Redis({ url, token });
}
const { claimTwelveDataSlot: reserveTwelveDataSlot } = require("../lib/twelve-data-quota");

async function claimTwelveDataSlot() {
  return reserveTwelveDataSlot(getRedis());
}

function configureVapid() {
  const subject = process.env.VAPID_SUBJECT;
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!subject || !publicKey || !privateKey) throw new Error("VAPID keys are not configured");
  webpush.setVapidDetails(subject, publicKey, privateKey);
}

function getId(endpoint) {
  return crypto.createHash("sha256").update(endpoint).digest("hex");
}

function authorized(req) {
  const secret = process.env.SIGNAL_PUSH_SECURITY || process.env.Signal_push_security || process.env.SIGNAL_PUSH_SECRET || process.env.DAGBO_CRON_SECRET || process.env.CRON_SECRET;
  const supplied = req.headers.authorization || "";
  if (!secret) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from("Bearer " + secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function validSubscription(sub) {
  return !!(sub && typeof sub.endpoint === "string" &&
    sub.endpoint.startsWith("https://") && sub.keys &&
    typeof sub.keys.p256dh === "string" && typeof sub.keys.auth === "string");
}


function getConfiguredAIProviders() {
  return {
    openai: !!(process.env.OPENAI_API_KEY || process.env.OPEN_API_KEY),
    claude: !!process.env.ANTHROPIC_API_KEY,
    gemini: !!(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.Gemini_API_Key),
    groq: !!process.env.GROQ_API_KEY
  };
}

function chooseAIProvider(task) {
  const section = String(task || "assistant").toLowerCase();
  if (section === "signals") return "claude";
  if (section === "journal") return "openai";
  if (section === "news") return "gemini";
  if (section === "assistant" || section === "boss1" || section === "fast") return "openai";
  return "openai";
}

function getAIProviderOrder(primary, configured) {
  // Use the configured first-choice provider, then fall back without exposing provider names.
  const order = [primary, "groq", "openai", "gemini", "claude"];
  return order.filter(function(name, index, all) {
    return !!configured[name] && all.indexOf(name) === index;
  });
}

async function callAIProvider(provider, messages, maxTokens, timeoutMs, image) {
  const outputLimit = Number.isInteger(maxTokens) ? Math.max(60, Math.min(500, maxTokens)) : 500;
  const systemMessage = messages.find(function(m) { return m.role === "system"; });
  const conversation = messages.filter(function(m) { return m.role !== "system"; });
  let url, headers = { "Content-Type": "application/json" }, body, model;

  if (provider === "openai") {
    const key = process.env.OPENAI_API_KEY || process.env.OPEN_API_KEY;
    if (!key) throw new Error("OpenAI is not configured");
    model = process.env.OPENAI_MODEL || "gpt-4.1-mini";
    url = "https://api.openai.com/v1/chat/completions";
    headers.Authorization = "Bearer " + key;
    const openAIMessages = messages.map(function(message, index) {
      if (message.role !== "user" || !image || index !== messages.length - 1) return message;
      return { role: "user", content: [
        { type: "text", text: String(message.content || "") },
        { type: "image_url", image_url: { url: "data:" + image.mimeType + ";base64," + image.data, detail: "high" } }
      ] };
    });
    body = { model: model, messages: openAIMessages, temperature: 0.3, max_tokens: outputLimit };
  } else if (provider === "claude") {
    const key = process.env.ANTHROPIC_API_KEY;
    if (!key) throw new Error("Claude is not configured");
    model = process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5-20250929";
    url = "https://api.anthropic.com/v1/messages";
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
    body = {
      model: model,
      max_tokens: outputLimit,
      system: systemMessage ? systemMessage.content : "",
      messages: conversation.map(function(m, index) {
        if (m.role === "user" && image && index === conversation.length - 1) return { role: "user", content: [
          { type: "text", text: String(m.content || "") },
          { type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } }
        ] };
        return { role: m.role === "assistant" ? "assistant" : "user", content: m.content };
      })
    };
  } else if (provider === "gemini") {
    const key = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || process.env.Gemini_API_Key;
    if (!key) throw new Error("Gemini is not configured");
    model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
    url = "https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent?key=" + encodeURIComponent(key);
    body = {
      systemInstruction: systemMessage ? { parts: [{ text: systemMessage.content }] } : undefined,
      contents: conversation.map(function(m, index) {
        const parts = [{ text: m.content }];
        if (m.role === "user" && image && index === conversation.length - 1) parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
        return { role: m.role === "assistant" ? "model" : "user", parts: parts };
      }),
      generationConfig: { temperature: 0.3, maxOutputTokens: outputLimit }
    };
  } else if (provider === "groq") {
    const key = process.env.GROQ_API_KEY;
    if (!key) throw new Error("Groq is not configured");
    model = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
    url = "https://api.groq.com/openai/v1/chat/completions";
    headers.Authorization = "Bearer " + key;
    body = {
      model: model, messages: messages, temperature: 0.5,
      // GPT-OSS uses part of its completion budget for internal reasoning.
      // A 100–300 token cap can be consumed before any user-facing answer is emitted.
      max_completion_tokens: Math.max(outputLimit, 1200),
      reasoning_effort: "low", include_reasoning: false, stream: false
    };
  } else {
    throw new Error("Unsupported AI provider");
  }

  const requestTimeout = Number.isFinite(timeoutMs) ? Math.max(800, Math.min(8000, timeoutMs)) : 6500;
  const response = await fetch(url, {
    method: "POST",
    headers: headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(requestTimeout)
  });
  let data = {};
  try { data = await response.json(); } catch (_) {}
  if (!response.ok) {
    const status = response.status;
    const message = data && data.error && data.error.message;
    throw new Error(provider + " request failed (" + status + ")" + (message ? ": " + String(message).slice(0, 180) : ""));
  }

  let answer = "";
  if (provider === "claude") {
    answer = (data.content || []).filter(function(part) { return part && part.type === "text"; })
      .map(function(part) { return part.text || ""; }).join("\n");
  } else if (provider === "gemini") {
    answer = data.candidates && data.candidates[0] && data.candidates[0].content &&
      data.candidates[0].content.parts ? data.candidates[0].content.parts.map(function(part) { return part.text || ""; }).join("\n") : "";
  } else {
    const message = data.choices && data.choices[0] && data.choices[0].message;
    const content = message && message.content;
    answer = typeof content === "string" ? content :
      Array.isArray(content) ? content.map(function(part) { return typeof part === "string" ? part : (part && part.text) || ""; }).join("\n") : "";
  }
  if (typeof answer !== "string" || !answer.trim()) throw new Error(provider + " returned an empty answer");
  return { answer: answer.trim(), provider: provider, model: model };
}

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const action = req.query && req.query.action;

  try {
    if (req.method === "GET" && action === "market-status") {
      const now = new Date();
      const forex = getForexMarketStatus(now);
      const lagos = new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short", hourCycle: "h23" }).format(now);
      return res.status(200).json({
        success: true,
        serverTime: { lagos: lagos + " WAT", utc: now.toISOString() },
        markets: [
          { market: "FOREX", status: forex.status, isOpen: forex.isOpen, note: "Standard OTC forex week; broker symbol availability and spreads may differ." },
          { market: "CRYPTO", status: "OPEN", isOpen: true, note: "Crypto trades 24/7; exchange maintenance can still interrupt trading." },
          { market: "GOLD / INDICES", status: "UNVERIFIED", isOpen: null, note: "Session depends on broker and instrument contract. Check the broker's live symbol status." }
        ]
      });
    }

    if (req.method === "POST" && action === "generate-image") {
      const body = req.body || {};
      const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 900) : "";
      if (!prompt) return res.status(400).json({ error: "Describe the image you want DUM to create." });
      const key = process.env.OPENAI_API_KEY || process.env.OPEN_API_KEY;
      if (!key) return res.status(503).json({ error: "Image creation is not configured. Add an OpenAI API key on the server." });
      const rate = await checkAiRateLimit(req);
      if (!rate.allowed) return res.status(429).json({ error: "DUM is receiving too many requests. Please wait before creating another image." });
      const imageResponse = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({ model: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2", prompt: prompt, size: "1024x1024", quality: "medium", output_format: "jpeg" }),
        signal: AbortSignal.timeout(50000)
      });
      const imageResult = await imageResponse.json();
      if (!imageResponse.ok) {
        const message = imageResult && imageResult.error && imageResult.error.message;
        console.error("DUM image generation failed:", message || imageResponse.status);
        return res.status(imageResponse.status === 429 ? 429 : 502).json({ error: message || "The image service could not create this image." });
      }
      const encoded = imageResult && imageResult.data && imageResult.data[0] && imageResult.data[0].b64_json;
      if (typeof encoded !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
        return res.status(502).json({ error: "The image service returned no usable image." });
      }
      return res.status(200).json({ success: true, image: "data:image/jpeg;base64," + encoded, prompt: prompt });
    }

    if (req.method === "GET" && action === "health") {
      const aiProviders = getConfiguredAIProviders();
      const checks = {
        ai: Object.keys(aiProviders).some(function(name) { return aiProviders[name]; }),
        aiProviders: aiProviders,
        pushPublicKey: !!process.env.VAPID_PUBLIC_KEY,
        pushPrivateKey: !!process.env.VAPID_PRIVATE_KEY,
        pushSubject: !!process.env.VAPID_SUBJECT,
        pushStorage: !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN),
        marketData: !!process.env.TWELVE_DATA_API_KEY,
        cronSecret: !!(process.env.CRON_SECRET || process.env.SIGNAL_PUSH_SECRET || process.env.DAGBO_CRON_SECRET || process.env.SIGNAL_PUSH_SECURITY || process.env.Signal_push_security)
      };
      return res.status(200).json({
        success: true,
        services: checks,
        ready: {
          ai: checks.ai,
          push: checks.pushPublicKey && checks.pushPrivateKey && checks.pushSubject && checks.pushStorage,
          scanner: checks.marketData && checks.pushPublicKey && checks.pushPrivateKey && checks.pushSubject && checks.pushStorage && checks.cronSecret
        },
        note: "This endpoint reports whether required environment variables exist. It does not test third-party API calls or scheduled job execution."
      });
    }
    if (req.method === "GET" && action === "public-key") {
      if (!process.env.VAPID_PUBLIC_KEY) {
        return res.status(503).json({ error: "Push notifications are not configured on the server" });
      }
      return res.status(200).json({ publicKey: process.env.VAPID_PUBLIC_KEY });
    }

    if (req.method === "POST" && action === "test") {
      const subscription = req.body;
      if (!validSubscription(subscription)) return res.status(400).json({ error: "Invalid subscription" });
      configureVapid();
      await webpush.sendNotification(subscription, JSON.stringify({
        title: "DAGBO SIGNAL — Test",
        body: "Your push notifications are working.",
        url: "/settings.html"
      }), { TTL: 60, urgency: "normal" });
      return res.status(200).json({ success: true, message: "Test notification sent to this device" });
    }

    if (req.method === "POST" && action === "sync-pairs") {
      const { subscription, pairs } = req.body || {};
      if (!validSubscription(subscription)) return res.status(400).json({ error: "A valid device push subscription is required" });
      if (!Array.isArray(pairs)) return res.status(400).json({ error: "Enabled pairs must be an array" });
      const allowedPairs = new Set([
        "XAUUSD","GOLD","XAGUSD","SILVER","EURUSD","GBPUSD","USDJPY","GBPJPY",
        "AUDUSD","USDCHF","USDCAD","NZDUSD","EURJPY","EURGBP","USDSEK",
        "US30","US100","NAS100","US500","BTCUSD","BTC","ETHUSD","ETH"
      ]);
      const safePairs = Array.from(new Set(pairs.map(function(pair) {
        return String(pair || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      }).filter(function(pair) { return allowedPairs.has(pair); })).values()).slice(0, 30);
      if (!safePairs.length) return res.status(400).json({ error: "Select at least one supported market in Settings" });
      const redis = getRedis();
      const id = getId(subscription.endpoint);
      await redis.set("dagbo:scan:pairs:" + id, JSON.stringify(safePairs), { ex: 60 * 60 * 24 * 90 });
      return res.status(200).json({ success: true, pairs: safePairs.length });
    }

    if (req.method === "POST" && action === "subscribe") {
      const subscription = req.body;
      if (!validSubscription(subscription)) return res.status(400).json({ error: "Invalid subscription" });
      const redis = getRedis();
      const id = getId(subscription.endpoint);
      await redis.set("dagbo:push:sub:" + id, JSON.stringify(subscription));
      await redis.sadd(SUBSCRIPTIONS, id);
      return res.status(201).json({ success: true, message: "Notifications enabled" });
    }

    if (req.method === "POST" && action === "unsubscribe") {
      const endpoint = req.body && req.body.endpoint;
      if (typeof endpoint !== "string" || !endpoint.startsWith("https://")) {
        return res.status(400).json({ error: "Invalid endpoint" });
      }
      const redis = getRedis();
      const id = getId(endpoint);
      await redis.del("dagbo:push:sub:" + id);
      await redis.srem(SUBSCRIPTIONS, id);
      return res.status(200).json({ success: true, message: "Notifications disabled" });
    }

    if (req.method === "POST" && action === "send") {
      if (!authorized(req)) return res.status(401).json({ error: "Unauthorized" });
      const { pair, signal, entry, stopLoss, takeProfit, timeframe, signalId } = req.body || {};
      const normalizedPair = typeof pair === "string" ? pair.trim().toUpperCase() : "";
      const normalizedSignal = typeof signal === "string" ? signal.trim().toUpperCase() : "";
      const allowed = ["STRONG BUY", "WEAK BUY", "STRONG SELL", "WEAK SELL"];
      const priceEntry = Number(entry), priceSL = Number(stopLoss), priceTP = Number(takeProfit);
      const isBuy = normalizedSignal.includes("BUY");
      const validPrices = [priceEntry, priceSL, priceTP].every(n => Number.isFinite(n) && n > 0) &&
        (isBuy ? priceSL < priceEntry && priceTP > priceEntry : priceSL > priceEntry && priceTP < priceEntry);
      if (!/^[A-Z0-9]{3,12}$/.test(normalizedPair) ||
          !allowed.includes(normalizedSignal) || !validPrices) {
        return res.status(400).json({ error: "Invalid signal. A valid pair, direction and correctly ordered Entry/SL/TP are required." });
      }
      const safeTimeframe = ["5m", "15m", "30m", "1h", "4h", "1d"].includes(String(timeframe || "").toLowerCase())
        ? String(timeframe).toLowerCase() : "unspecified";
      const dedupeSource = String(signalId || [normalizedPair, normalizedSignal, safeTimeframe, priceEntry, priceSL, priceTP].join("|")).slice(0, 300);
      const dedupeHash = crypto.createHash("sha256").update(dedupeSource).digest("hex");
      configureVapid();
      const redis = getRedis();
      const claimed = await redis.set("dagbo:push:signal:" + dedupeHash, "sent", { nx: true, ex: 60 * 60 * 6 });
      if (claimed !== "OK") {
        return res.status(200).json({ success: true, duplicate: true, sent: 0, message: "This signal notification was already processed." });
      }
      const ids = await redis.smembers(SUBSCRIPTIONS);
      let sent = 0, failed = 0, removed = 0;

      for (const id of ids) {
        const key = "dagbo:push:sub:" + id;
        try {
          const stored = await redis.get(key);
          if (!stored) { await redis.srem(SUBSCRIPTIONS, id); continue; }
          const sub = typeof stored === "string" ? JSON.parse(stored) : stored;
          await webpush.sendNotification(sub, JSON.stringify({
            title: "DAGBO SIGNAL — " + normalizedPair,
            body: normalizedSignal + " signal detected for " + normalizedPair + " (" + safeTimeframe + "). Entry " + priceEntry + ", SL " + priceSL + ", TP " + priceTP + ".",
            pair: normalizedPair, signal: normalizedSignal, timeframe: safeTimeframe,
            entry: priceEntry, stopLoss: priceSL, takeProfit: priceTP,
            url: "/signals.html"
          }), { TTL: 60, urgency: "high", topic: "dagbo-" + normalizedPair });
          sent++;
        } catch (error) {
          failed++;
          if ([404, 410].includes(error.statusCode)) {
            await redis.del(key);
            await redis.srem(SUBSCRIPTIONS, id);
            removed++;
          } else {
            console.error("DAGBO push delivery error:", error.message);
          }
        }
      }
      return res.status(200).json({ success: true, total: ids.length, sent, failed, removed });
    }

    // DUM image generation. OpenAI image credentials remain server-side.
    if (req.method === "POST" && action === "generate-image") {
      const prompt = req.body && typeof req.body.prompt === "string" ? req.body.prompt.trim().slice(0, 1400) : "";
      if (!prompt) return res.status(400).json({ error: "Describe the image you want DUM to create." });
      const key = process.env.OPENAI_API_KEY || process.env.OPEN_API_KEY;
      if (!key) return res.status(503).json({ error: "DUM image generation is not configured on this deployment." });
      const rate = await checkAiRateLimit(req);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(AI_RATE_WINDOW_SECONDS));
        return res.status(429).json({ error: "Image generation is temporarily rate limited. Please wait and try again." });
      }
      const response = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
        body: JSON.stringify({ model: process.env.OPENAI_IMAGE_MODEL || "gpt-image-2.5-flare", prompt: prompt, size: "1024x1024", quality: "medium", n: 1, output_format: "png" }),
        signal: AbortSignal.timeout(50000)
      });
      let payload = {};
      try { payload = await response.json(); } catch (_) {}
      if (!response.ok) {
        const detail = payload && payload.error && payload.error.message;
        console.error("DUM image generation failed:", response.status, detail || "provider error");
        return res.status(502).json({ error: "DUM could not create that image right now. Check image-generation access and try again." });
      }
      const encoded = payload && payload.data && payload.data[0] && payload.data[0].b64_json;
      if (typeof encoded !== "string" || !encoded.length) return res.status(502).json({ error: "Image provider returned no image data." });
      return res.status(200).json({ success: true, mimeType: "image/png", image: encoded, revisedPrompt: payload.data[0].revised_prompt || null });
    }

    // 5. DUM — task routing with one automatic fallback provider.
    if (req.method === "POST" && action === "ask-ai") {
      const { question, name, subscription, marketContext, history, task, memory } = req.body || {};
      if (typeof question !== "string" || !question.trim() || question.length > 2000) {
        return res.status(400).json({ error: "A valid question is required" });
      }
      let image = null;
      if (req.body && req.body.image) {
        const candidate = req.body.image;
        if (!candidate || !["image/jpeg", "image/png", "image/webp"].includes(candidate.mimeType) ||
            typeof candidate.data !== "string" || candidate.data.length > 3800000 ||
            !/^[A-Za-z0-9+/]+={0,2}$/.test(candidate.data)) {
          return res.status(400).json({ error: "Image must be a valid JPEG, PNG or WEBP under the upload limit." });
        }
        image = { mimeType: candidate.mimeType, data: candidate.data };
      }

      // DUM identity and simple greetings are deterministic to prevent contradictory self-identification.
      const identityQuestion = question.trim().toLowerCase().replace(/[?!.,]/g, "").replace(/\\s+/g, " ");
      if (/^(are you dum|are you the dum|are you dagbo|are you the dagbo ai)$/.test(identityQuestion)) {
        return res.status(200).json({ success: true, answer: "Yes, I'm DUM — the AI assistant for DAGBO SIGNAL." });
      }
      if (/^(what is your name|what's your name|whats your name|who are you|tell me your name)$/.test(identityQuestion)) {
        return res.status(200).json({ success: true, answer: "My name is DUM. I'm the AI assistant for DAGBO SIGNAL." });
      }
      if (/^(how are you|how are you dum|how are you doing|how far dum)$/.test(identityQuestion)) {
        return res.status(200).json({ success: true, answer: "I dey fine, thank you. I'm here to help you with DAGBO SIGNAL." });
      }

      // Current time and market-session facts are deterministic; never delegate them to an LLM.
      if (isCurrentTimeQuestion(question)) {
        const now = new Date();
        return res.status(200).json({
          success: true,
          answer: formatCurrentTime(now),
          currentTime: { utc: now.toISOString(), timeZone: "Africa/Lagos" }
        });
      }
      if (isForexWeekendQuestion(question)) {
        const now = new Date();
        return res.status(200).json({
          success: true,
          answer: formatForexSundayGuidance(now),
          marketStatus: getForexMarketStatus(now)
        });
      }
      if (isMarketHoursQuestion(question)) {
        const q = question.toLowerCase();
        if (/\b(crypto|bitcoin|btc|ethereum|eth)\b/.test(q)) {
          const now = new Date();
          return res.status(200).json({
            success: true,
            answer: "Crypto markets trade 24/7, including weekends. Current UTC: " + now.toISOString() + ".",
            marketStatus: { market: "CRYPTO", status: "OPEN", isOpen: true, utcTime: now.toISOString() }
          });
        }
        if (/\b(gold|xauusd|silver|xagusd|us30|us100|nas100|us500|index|indices)\b/.test(q)) {
          const now = new Date();
          return res.status(200).json({
            success: true,
            answer: "I can’t safely confirm that instrument’s session from generic forex hours. Its broker or exchange schedule is required. Current UTC: " + now.toISOString() + ".",
            marketStatus: { market: "INSTRUMENT_SPECIFIC", status: "UNVERIFIED", isOpen: null, utcTime: now.toISOString() }
          });
        }
        const marketStatus = getForexMarketStatus(new Date());
        return res.status(200).json({
          success: true,
          answer: formatForexStatus(marketStatus),
          marketStatus: marketStatus
        });
      }

      const rate = await checkAiRateLimit(req);
      if (!rate.allowed) {
        res.setHeader("Retry-After", String(AI_RATE_WINDOW_SECONDS));
        return res.status(429).json({ error: "DUM is receiving too many requests. Please wait a few minutes and try again." });
      }

      const safeMarketContext = typeof marketContext === "string" ? marketContext.slice(0, 2500) : "";
      const safeName = typeof name === "string" ? name.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 32) : "Oga";
      const safeMemory = typeof memory === "string" ? memory.replace(/[<>]/g, "").slice(0, 1800) : "";
      const safeHistory = Array.isArray(history) ? history.slice(-20).filter(function(item) {
        return item && (item.role === "user" || item.role === "assistant") &&
          typeof item.content === "string" && item.content.trim().length > 0;
      }).map(function(item) {
        return { role: item.role, content: item.content.slice(0, 1200) };
      }) : [];
      const validTasks = ["assistant", "boss1", "signals", "journal", "news", "fast"];
      const selectedTask = validTasks.includes(String(task || "").toLowerCase()) ? String(task).toLowerCase() : "assistant";

      // For explicit live-price questions, only pass a verified Twelve Data quote.
      const pairSymbols = {
        XAUUSD:"XAU/USD", GOLD:"XAU/USD", EURUSD:"EUR/USD", GBPUSD:"GBP/USD",
        USDJPY:"USD/JPY", GBPJPY:"GBP/JPY", AUDUSD:"AUD/USD", USDCHF:"USD/CHF",
        USDCAD:"USD/CAD", NZDUSD:"NZD/USD", EURJPY:"EUR/JPY", EURGBP:"EUR/GBP",
        BTCUSD:"BTC/USD", ETHUSD:"ETH/USD", US30:"DIA", US100:"QQQ", NAS100:"QQQ", US500:"SPY"
      };
      const asksPrice = /\b(price|quote|trading at|how much is|current value)\b/i.test(question);
      const asksAnalysis = !!image || /\b(analy[sz]e|analysis|chart|signal|setup|buy|sell|long|short|trend|direction|entry|technical|market structure|support|resistance|bias)\b/i.test(question);
      const normalizedQuestion = question.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const tokenQuestion = " " + question.toUpperCase().replace(/[^A-Z0-9]+/g, " ") + " ";
      let quotePair = Object.keys(pairSymbols).find(function(pair) {
        return tokenQuestion.indexOf(" " + pair + " ") >= 0 ||
          normalizedQuestion.indexOf(pair.replace(/[^A-Z0-9]/g, "")) >= 0;
      });
      if (!quotePair && (asksPrice || asksAnalysis) && /\b(this pair|current pair|selected pair|my chart|the chart)\b/i.test(question) && safeMarketContext) {
        try {
          const snapshot = JSON.parse(safeMarketContext);
          const walk = function(value) {
            if (!value || typeof value !== "object") return null;
            for (const key of Object.keys(value)) {
              const normalized = key.toUpperCase().replace("/", "").replace("_", "");
              if (pairSymbols[normalized]) return normalized;
              const found = walk(value[key]);
              if (found) return found;
            }
            return null;
          };
          quotePair = walk(snapshot);
        } catch (_) {}
      }
      let liveQuoteContext = "";
      let liveCandleContext = "";
      if (asksAnalysis && quotePair) {
        const tf = /\b(5m|5 min|5-minute|5 minute)\b/i.test(question) ? "5" :
          /\b(30m|30 min|30-minute|30 minute)\b/i.test(question) ? "30" :
          /\b(1h|1 hour|hourly)\b/i.test(question) ? "60" :
          /\b(4h|4 hour|4-hour)\b/i.test(question) ? "240" : "15";
        const timeframeMs = { "5":300000, "15":900000, "30":1800000, "60":3600000, "240":14400000 };
        const minCandles = tf === "5" ? 30 : 60;
        try {
          const host = String(process.env.VERCEL_URL || "dagboboss.vercel.app").replace(/^https?:\/\//, "");
          const candleUrl = "https://" + host + "/api/market-data?pair=" +
            encodeURIComponent(quotePair) + "&tf=" + encodeURIComponent(tf);
          const candleResponse = await fetch(candleUrl, {
            headers: { "Cache-Control": "no-cache" },
            signal: AbortSignal.timeout(3200)
          });
          const candleData = await candleResponse.json();
          if (candleResponse.ok && !candleData.stale &&
              Array.isArray(candleData.values) && candleData.values.length >= minCandles) {
            const ordered = candleData.values.slice().sort(function(a,b) {
              function stamp(x) {
                const raw = String(x.datetime || "");
                return Date.parse(raw.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? "" : "Z"));
              }
              return stamp(a) - stamp(b);
            });
            const bars = ordered.filter(function(bar) {
              const raw = String(bar.datetime || "");
              const stamp = Date.parse(raw.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? "" : "Z"));
              return Number.isFinite(stamp) && stamp + timeframeMs[tf] <= Date.now() &&
                [bar.open,bar.high,bar.low,bar.close].every(function(v){return Number.isFinite(Number(v));});
            }).map(function(bar) {
              return {
                datetime: bar.datetime,
                open: Number(bar.open), high: Number(bar.high),
                low: Number(bar.low), close: Number(bar.close),
                volume: Number(bar.volume || 0)
              };
            }).slice(-100);
            if (bars.length >= minCandles) {
              const profile = tf === "5" ? "scalp" : tf === "240" ? "swing" : "intraday";
              const edge = confluence.analyze(bars, quotePair, profile, {
                enabledGroups: ["Trend","Momentum","Volatility","Volume","Chart pattern","Market structure"]
              });
              const proxyText = String(candleData.proxyNotice || "");
              const timeframeLabel = ({ "5":"5m", "15":"15m", "30":"30m", "60":"1h", "240":"4h" })[tf] || tf;
              const recentBars = bars.slice(-12);
              if (edge) {
                const hasTrade = edge.direction === "BUY" || edge.direction === "SELL";
                liveCandleContext =
                  "DAGBO EDGE ENGINE RESULT (calculated from the newest fully closed candles; follow this result exactly). " +
                  "Market: " + quotePair + (candleData.sourceSymbol ? " · data instrument " + candleData.sourceSymbol : "") +
                  ". Timeframe: " + timeframeLabel + ". Provider: " + String(candleData.provider || "market-data service") +
                  ". Result: " + edge.signal + ". Direction: " + edge.direction +
                  ". Confluence quality score: " + edge.confidence + "% (" + edge.quality + "); this is not a win probability." +
                  ". Threshold: " + edge.threshold + ". BUY group score: " + edge.buyScore +
                  ". SELL group score: " + edge.sellScore + ". ATR active: " + edge.atrOk +
                  ". Evidence: " + (edge.evidence || []).join("; ") +
                  (hasTrade ? ". Entry: " + edge.entry + ". Stop loss: " + edge.stopLoss +
                    ". Take profit 1: " + edge.takeProfit + ". Take profit 2: " + edge.tp2 : ". No entry, stop loss or take profit: the engine says NO TRADE.") +
                  ". Latest closed candle: " + edge.candleTime +
                  ". Recent fully closed OHLC candles: " + JSON.stringify(recentBars) +
                  (proxyText ? ". DATA SOURCE NOTICE: " + proxyText : "") +
                  ". Do not reverse the engine direction, do not create levels for NO TRADE, and explain the evidence briefly.";
              } else {
                liveCandleContext = "DAGBO EDGE ENGINE could not calculate a valid setup for " + quotePair +
                  " on " + tf + "m. Return WAIT and do not invent entry, SL or TP.";
              }
            } else {
              liveCandleContext = "Only " + bars.length + " fully closed candles are available for " + quotePair +
                ". At least " + minCandles + " are required by the DAGBO confluence engine. Return WAIT and do not invent entry, SL or TP.";
            }
          } else {
            liveCandleContext = "Fresh candles are unavailable for " + quotePair +
              ". Provider response: " + String(candleData.error || "No current candles returned") +
              ". Return WAIT and do not invent entry, SL or TP.";
          }
        } catch (candleError) {
          liveCandleContext = "Live candle request failed for " + quotePair +
            ". Return WAIT and do not invent entry, SL or TP.";
          console.warn("DUM candle context unavailable:", candleError.message);
        }
      } else if (asksAnalysis && !quotePair) {
        liveCandleContext = "No instrument was identified. Ask the user which pair or market and timeframe to analyse.";
      }
      if (asksPrice && !asksAnalysis) {
        const quoteKey = process.env.TWELVE_DATA_API_KEY;
        if (quotePair && quoteKey) {
          try {
            if (!await claimTwelveDataSlot()) throw new Error("Shared Twelve Data minute quota is busy; retry shortly.");
            const quoteUrl = "https://api.twelvedata.com/quote?symbol=" +
              encodeURIComponent(pairSymbols[quotePair]) + "&apikey=" + encodeURIComponent(quoteKey);
            const quoteResponse = await fetch(quoteUrl, { signal: AbortSignal.timeout(1800) });
            const quote = await quoteResponse.json();
            const price = Number(quote.close || quote.price);
            if (quoteResponse.ok && Number.isFinite(price) && price > 0) {
              liveQuoteContext = "Verified Twelve Data quote for " + quotePair + (["US30","US100","NAS100","US500"].includes(quotePair) ? " using ETF proxy " + pairSymbols[quotePair] : "") +
                ": latest price " + price + ", timestamp " + (quote.datetime || quote.timestamp || "not supplied") + ".";
            } else {
              liveQuoteContext = "Live quote unavailable for " + quotePair + ". Do not guess the price.";
            }
          } catch (_) {
            liveQuoteContext = "Live quote service unavailable. Do not guess the price.";
          }
        } else {
          liveQuoteContext = quotePair
            ? "Live quote API key is not configured. Do not guess the price."
            : "No pair could be identified from the question or saved chart context. Ask which pair the user means.";
        }
      }

      const taskInstructions = {
        signals: "You are DAGBO's Signals analyst. Interpret only supplied, timestamped market data and technical evidence; explain confluence, invalidation and uncertainty. Never invent an entry, stop or target.",
        journal: "You are DAGBO's trading journal coach. Analyse only supplied journal records, calculate only from supplied figures, identify execution patterns and risk discipline. Never invent trades or results.",
        news: "You are DAGBO's news analyst. Separate verified facts, actual values, forecasts and unknowns; explain affected assets and possible scenarios without presenting forecasts as facts.",
        boss1: "You are DAGBO's BOSS1 trading coach. Teach clearly, check reasoning and emphasise risk management.",
        fast: "You are DAGBO's fast assistant. Be concise and use only supplied facts."
      };
      const isSimpleQuestion = question.trim().split(/\s+/).length <= 12 &&
        !/\b(analy[sz]e|analysis|chart|signal|setup|buy|sell|long|short|trend|direction|entry|technical|market structure|support|resistance|bias|compare|difference|explain|teach|steps|how to|how do i|why|calculate|review|journal|news|strategy|plan|what.*(need|want|like).*(added|add|improve)|what should .* add|make .* app look better|features should)\b/i.test(question);
      const answerTokenLimit = isSimpleQuestion ? 100 : 500;
      const imageInstructions = image
        ? " The user attached a chart image. Inspect only what is visible: identify instrument and timeframe only if legible; describe visible trend, candle structure, zones and indicators with uncertainty. Separate visual observations from live verified market data. A screenshot is not a live quote. Never invent exact prices or claim an order has been placed. Only provide Entry/SL/TP if verified fresh candle data and the supplied DAGBO EDGE ENGINE result support it; otherwise say NO TRADE and explain what is missing."
        : "";
      const questionGuidance = buildDumQuestionGuidance(question);
      const systemPrompt = buildDumSystemPrompt(safeName, selectedTask, safeMemory) + "\nINTENT: " + questionGuidance.intent + "\nQUESTION GUIDANCE: " + questionGuidance.guidance + "\n" + (taskInstructions[selectedTask] || "Help the user with clear, accurate answers and analysis.");
      const liveClock = formatCurrentTime(new Date());
      const liveForex = formatForexStatus(getForexMarketStatus(new Date()));
      const userContent = question.trim() +
        "\n\nVERIFIED LIVE CLOCK (server): " + liveClock +
        "\nVERIFIED STANDARD FOREX SESSION (server): " + liveForex +
        (liveQuoteContext ? "\n\nLIVE QUOTE CONTEXT: " + liveQuoteContext : "") +
        (liveCandleContext ? "\n\nLIVE CHART CONTEXT: " + liveCandleContext : "") +
        (safeMarketContext && (selectedTask === "journal" || ((asksAnalysis || asksPrice) && !!quotePair)) ? "\n\nLatest saved DAGBO signal context (device snapshot; may be stale): " + safeMarketContext : "");
      const messages = [{ role: "system", content: systemPrompt }]
        .concat(safeHistory)
        .concat([{ role: "user", content: userContent }]);

      const configured = getConfiguredAIProviders();
      const primary = chooseAIProvider(selectedTask);
      const providerOrder = image
        ? ["gemini", "openai", "claude"].filter(function(provider) { return !!configured[provider]; })
        : getAIProviderOrder(primary, configured);
      if (!providerOrder.length) {
        return res.status(503).json({
          error: "AI service is not configured. Please contact support."
        });
      }

      let result = null;
      let lastError = null;
      const attempts = [];
      const aiDeadline = Date.now() + 8200;
      for (const providerName of providerOrder) {
        const remainingMs = aiDeadline - Date.now();
        if (remainingMs < 900) break;
        const startedAt = Date.now();
        try {
          result = await callAIProvider(providerName, messages, answerTokenLimit, Math.min(5000, remainingMs - 250), image);
          attempts.push({ provider: providerName, ok: true, latencyMs: Date.now() - startedAt });
          break;
        } catch (error) {
          lastError = error;
          attempts.push({ provider: providerName, ok: false, latencyMs: Date.now() - startedAt });
          console.warn("DUM provider unavailable:", providerName, error.message);
        }
      }
      if (!result) {
        return res.status(502).json({
          error: "AI connections are not responding. Check provider credits and project access, then try again.",
          errorCode: "AI_PROVIDER_UNAVAILABLE",
        });
      }

      if (isSimpleQuestion) {
        const firstSentence = result.answer.match(/^[\s\S]*?[.!?](?:\s|$)/);
        let concise = firstSentence ? firstSentence[0].trim() : result.answer.trim();
        const words = concise.split(/\s+/);
        if (words.length > 32) concise = words.slice(0, 32).join(" ").replace(/[,:;\-]+$/, "") + "…";
        result.answer = concise;
      }

      // Notify only the device that asked the question. Notification failure never blocks the answer.
      if (validSubscription(subscription)) {
        try {
          configureVapid();
          await webpush.sendNotification(subscription, JSON.stringify({
            title: "🤖 DUM Answer",
            body: result.answer.replace(/\s+/g, " ").slice(0, 190) + (result.answer.length > 190 ? "…" : ""),
            url: "/ai.html",
            tag: "dagbo-ai-" + Date.now()
          }), { TTL: 60, urgency: "normal" });
        } catch (error) {
          if ([404, 410].includes(error.statusCode)) {
            try {
              const redis = getRedis();
              const id = getId(subscription.endpoint);
              await redis.del("dagbo:push:sub:" + id);
              await redis.srem(SUBSCRIPTIONS, id);
            } catch (cleanupError) {
              console.error("DUM subscription cleanup error:", cleanupError.message);
            }
          } else {
            console.error("DUM push delivery error:", error.message);
          }
        }
      }

      return res.status(200).json({
        success: true,
        answer: result.answer,
        task: selectedTask
      });
    }

    if (req.method === "POST" && action === "scan-summary") {
      const { subscription, summary, timeframe, scannedAt } = req.body || {};
      if (!validSubscription(subscription)) return res.status(400).json({ error: "A valid device push subscription is required" });
      const safeSummary = typeof summary === "string" ? summary.replace(/[<>]/g, "").slice(0, 220) : "";
      const safeTimeframe = typeof timeframe === "string" ? timeframe.slice(0, 12) : "current";
      if (!safeSummary) return res.status(400).json({ error: "Scan summary is required" });
      configureVapid();
      await webpush.sendNotification(subscription, JSON.stringify({
        title: "DAGBO SIGNAL — Scan complete",
        body: safeSummary + " · " + safeTimeframe + (scannedAt ? " · " + String(scannedAt).slice(0, 30) : ""),
        url: "/signals.html",
        tag: "dagbo-scan-summary"
      }), { TTL: 120, urgency: "normal", topic: "dagbo-scan" });
      return res.status(200).json({ success: true, message: "Scan summary notification sent to this device" });
    }

    return res.status(404).json({ error: "Unknown push action" });
  } catch (error) {
    console.error("DAGBO PUSH ERROR:", error.message);
    return res.status(500).json({ error: error.message || "Push service failed" });
  }
};

module.exports.config = { maxDuration: 60 };
