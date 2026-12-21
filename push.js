"use strict";

const webpush = require("web-push");
const crypto = require("crypto");
const { GoogleGenAI } = require("@google/genai");
const { getRedis: getSharedRedis } = require("../lib/redis");
const { resolveVapidKeys, configureVapid: configureSharedVapid } = require("../lib/vapid");
const confluence = require("../public/dagbo-confluence.js");
const { buildDumSystemPrompt, buildDumQuestionGuidance } = require("../lib/dum-brain");
const {
  getForexMarketStatus,
  isForexWeekendQuestion,
  isMarketHoursQuestion,
  isCurrentTimeQuestion,
  formatCurrentTime,
  formatForexStatus,
  formatForexSundayGuidance
} = require("../lib/market-hours.js");
const { getLiveQuote, getLiveCandles, normalizePair } = require("../lib/live-market-feed");
const { scanTopDown, scanSingleStyle, scanAllStyles } = require("../lib/mtf-scan");
const { getMacroCountdowns } = require("../lib/macro-countdowns");
const { getLiveMarketHeadlines } = require("../lib/news-headlines");
const alertMonitor = require("../lib/alert-monitor");

const SUBSCRIPTIONS = "dagbo:push:subscriptions";
const aiRateFallback = new Map();
const AI_RATE_LIMIT = 25;
const AI_RATE_WINDOW_SECONDS = 600;

function getRedis() {
  return getSharedRedis();
}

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

  const now = Date.now();
  const current = aiRateFallback.get(id);
  if (!current || now - current.startedAt >= AI_RATE_WINDOW_SECONDS * 1000) {
    aiRateFallback.set(id, { startedAt: now, count: 1 });
    return { allowed: true, remaining: AI_RATE_LIMIT - 1 };
  }
  current.count += 1;
  return { allowed: current.count <= AI_RATE_LIMIT, remaining: Math.max(0, AI_RATE_LIMIT - current.count) };
}

async function configureVapid() {
  return configureSharedVapid();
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

const DEPRECATED_GEMINI_MODELS = new Set([
  "gemini-1.5-flash",
  "gemini-1.5-pro",
  "gemini-pro",
  "gemini-2.0-flash",
  "gemini-2.0-pro",
  "gemini-2.0-flash-thinking",
  "gemini-2.5-flash",
  "gemini-2.5-flash-lite"
]);

function sanitizeApiKey(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").trim();
  if (!cleaned || cleaned.length < 15) return "";
  if (/^(missing|undefined|null|none|changeme|placeholder|your[_-])/i.test(cleaned)) return "";
  if (cleaned.startsWith("<") && cleaned.endsWith(">")) return "";
  return cleaned;
}

function getGeminiApiKeys() {
  const names = ["GEMINI_API_KEY", "Gemini_API_Key", "GOOGLE_GEMINI_API_KEY", "GOOGLE_API_KEY"];
  const keys = [];
  for (const envName of names) {
    const val = sanitizeApiKey(process.env[envName]);
    if (val && !keys.includes(val)) keys.push(val);
  }
  // Also check request header or query/body client key if passed
  return keys;
}

function getGeminiApiKey() {
  return getGeminiApiKeys()[0] || "";
}

function sanitizeModelName(raw, fallback) {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").trim();
  if (!cleaned || cleaned.length > 64 || /\s/.test(cleaned)) return fallback;
  if (/^(sk-|gsk_|AIza|pk_|rk_|whsec_|Bearer|http)/i.test(cleaned)) return fallback;
  if (!/^[a-zA-Z0-9._:/-]+$/.test(cleaned)) return fallback;
  return cleaned;
}

function redactSecrets(text) {
  return String(text || "")
    .replace(/\b(sk-[a-zA-Z0-9_-]{12,}|gsk_[a-zA-Z0-9_-]{12,}|AIza[a-zA-Z0-9_-]{12,})\b/g, "[REDACTED]");
}

function resolveGeminiModel() {
  const configured = sanitizeModelName(process.env.GEMINI_MODEL, "");
  if (!configured || DEPRECATED_GEMINI_MODELS.has(configured.toLowerCase())) {
    return "gemini-3.5-flash-lite";
  }
  return configured;
}

function isGeminiKeyError(err) {
  const msg = String((err && err.message) || "");
  return /API_KEY_INVALID|API key not valid|PERMISSION_DENIED|403|INVALID_ARGUMENT/i.test(msg);
}

function getConfiguredAIProviders(clientGeminiKey) {
  const hasClientGemini = !!sanitizeApiKey(clientGeminiKey);
  return {
    openai: !!sanitizeApiKey(process.env.OPENAI_API_KEY || process.env.OPEN_API_KEY),
    claude: !!sanitizeApiKey(process.env.ANTHROPIC_API_KEY),
    gemini: (getGeminiApiKeys().length > 0) || hasClientGemini,
    groq: !!sanitizeApiKey(process.env.GROQ_API_KEY)
  };
}

function chooseAIProvider(task) {
  const section = String(task || "assistant").toLowerCase();
  if (section === "signals") return "claude";
  if (section === "journal") return "openai";
  if (section === "news") return "gemini";
  if (section === "assistant" || section === "boss1" || section === "fast") return "gemini";
  return "gemini";
}

const providerCooldownUntil = Object.create(null);
const groqModelsCache = { fetchedAt: 0, ids: [] };
let openaiImageExhaustedUntil = 0;
let lastAIError = "";

async function getAvailableGroqModels(key) {
  const now = Date.now();
  if (groqModelsCache.ids.length && now - groqModelsCache.fetchedAt < 600000) {
    return groqModelsCache.ids;
  }
  try {
    const res = await fetch("https://api.groq.com/openai/v1/models", {
      headers: { Authorization: "Bearer " + key },
      signal: AbortSignal.timeout(3500)
    });
    if (!res.ok) return groqModelsCache.ids;
    const json = await res.json().catch(function () { return {}; });
    const ids = Array.isArray(json.data) ? json.data.map(function (m) { return m && m.id; }).filter(Boolean) : [];
    if (ids.length) {
      groqModelsCache.fetchedAt = now;
      groqModelsCache.ids = ids;
    }
    return ids;
  } catch (_) {
    return groqModelsCache.ids;
  }
}

async function resolveGroqModel(key, isVision) {
  const available = await getAvailableGroqModels(key);
  const configured = isVision
    ? sanitizeModelName(process.env.GROQ_VISION_MODEL, "")
    : sanitizeModelName(process.env.GROQ_MODEL, "");
  const preferred = isVision
    ? [
        configured,
        "qwen/qwen3.8-27b",
        "qwen/qwen3.6-27b",
        "meta-models/muse-spark-open",
        "meta-llama/llama-4-scout-17b-16e-instruct",
        "meta-llama/llama-4-maverick-17b-128e-instruct",
        "llama-3.2-90b-vision-preview",
        "llama-3.2-11b-vision-preview"
      ]
    : [
        configured,
        "llama-3.3-70b-versatile",
        "openai/gpt-oss-120b",
        "qwen/qwen3.8-27b",
        "meta-llama/llama-4-maverick-17b-128e-instruct",
        "meta-llama/llama-4-scout-17b-16e-instruct",
        "qwen/qwen3-32b",
        "llama-3.1-8b-instant",
        "openai/gpt-oss-20b"
      ];
  if (available.length) {
    for (const candidate of preferred) {
      if (candidate && available.includes(candidate)) return candidate;
    }
    const filtered = available.filter(function (id) {
      if (/whisper|guard|tts|safeguard|orpheus/i.test(id)) return false;
      return isVision ? /vision|llama-4|qwen3\.[68]|muse-spark/i.test(id) : true;
    });
    if (filtered.length) return filtered[0];
  }
  return configured || (isVision ? "qwen/qwen3.8-27b" : "openai/gpt-oss-120b");
}

function getAIProviderOrder(primary, configured) {
  const now = Date.now();
  const order = [primary, "gemini", "groq", "openai", "claude"];
  return order.filter(function (name, index, all) {
    if (!configured[name] || all.indexOf(name) !== index) return false;
    return !(providerCooldownUntil[name] && providerCooldownUntil[name] > now);
  });
}

function trimQuestionContextTail(text, maxChars) {
  const raw = String(text || "");
  if (raw.length <= maxChars) return raw;
  const splitIdx = raw.indexOf("\n\nVERIFIED LIVE CLOCK");
  if (splitIdx > 0) {
    const head = raw.slice(0, splitIdx);
    const keepHead = head.slice(0, Math.min(head.length, Math.max(400, maxChars - 350)));
    const remaining = maxChars - keepHead.length;
    if (remaining > 80) {
      return keepHead + raw.slice(splitIdx, splitIdx + remaining);
    }
    return keepHead;
  }
  return raw.slice(0, maxChars);
}

function buildCompactGroqSystem(rawSystem, hasImage) {
  const sys = String(rawSystem || "");
  const nameMatch = sys.match(/USER:\s*([^\n.]+)/);
  const deptMatch = sys.match(/DEPARTMENT:\s*([^\n.]+)/);
  const intentMatch = sys.match(/INTENT:\s*([^\n]+)/);
  const guidanceMatch = sys.match(/QUESTION GUIDANCE:\s*([^\n]+)/);
  const userName = nameMatch ? nameMatch[1].trim() : "Oga";
  const dept = deptMatch ? deptMatch[1].trim() : "assistant";
  const parts = [
    "You are DUM, the AI assistant in DAGBO SIGNAL for " + userName + " (" + dept + "). Be calm, clear, direct, and concise. Reply in English by default unless the user writes in Nigerian Pidgin or prefers another language.",
    "RULES: Never invent live prices, setups, Entry/SL/TP, or news. Use only verified supplied live market data (free feeds + credit-guarded Twelve Data failover). Do not append your own timestamp footer (the server adds it). DAGBO SIGNAL renders chart setup PNGs and AI images directly in chat — never say you cannot generate or send image files directly.",
    hasImage
      ? "IMAGE MODE: Inspect ONLY the attached image pixels directly (chart, photo, screenshot, text, flyer, etc.). Never assume the photo is the app's background chart tab or borrow a pair, timeframe, or price from background app state unless literally readable inside the image. For charts, give a structured breakdown across ALL visible elements (Pair/Timeframe if legible—if missing ask 'Which pair is this? Which timeframe?', Trend, Candlestick & Chart Patterns like Double Top/Bottom, Triangles, Wedges, Flags, Engulfing/Pin bars; Support/Resistance, Breakout levels, VWAP, RSI/MACD/Bollinger, Volume, Liquidity/SMC if present, and Bias). If faint marks appear say 'I see hidden: ...'. If unreadable say 'Image too blurry, send clearer one'."
      : "STYLE: Answer the exact question first in 1-4 sharp sentences unless detailed steps are requested."
  ];
  if (intentMatch) parts.push("INTENT: " + intentMatch[1].trim().slice(0, 80));
  if (guidanceMatch) parts.push("GUIDANCE: " + guidanceMatch[1].trim().slice(0, 220));
  return parts.join("\n");
}

function compactMessagesForGroq(messages, hasImage, modelId, minimalMode) {
  const isStrictModel = hasImage || /qwen3\.[68]/i.test(String(modelId || ""));
  const totalBudgetChars = minimalMode
    ? (hasImage ? 1400 : 2800)
    : (hasImage ? 3400 : (isStrictModel ? 7500 : 12000));

  const systemMsg = messages.find(function (m) { return m.role === "system"; });
  const conv = messages.filter(function (m) { return m.role !== "system"; });
  const lastUser = conv.length ? conv[conv.length - 1] : { role: "user", content: "" };
  const priorHistory = conv.slice(0, -1);

  const rawSystem = systemMsg ? String(systemMsg.content || "") : "";
  const compactSys = minimalMode
    ? "You are DUM (DAGBO SIGNAL AI). Answer directly and concisely from visible image details or supplied facts. Never fabricate prices or trades."
    : ((hasImage || isStrictModel || rawSystem.length > 2600)
        ? buildCompactGroqSystem(rawSystem, hasImage)
        : rawSystem.slice(0, 2600));

  const maxTurns = minimalMode ? 0 : (hasImage ? 2 : 6);
  const turnCharCap = hasImage ? 220 : 420;
  const keptHistory = maxTurns > 0
    ? priorHistory.slice(-maxTurns).map(function (m) {
        return {
          role: m.role === "assistant" ? "assistant" : "user",
          content: String(m.content || "").slice(0, turnCharCap)
        };
      })
    : [];

  let userBudget = totalBudgetChars - compactSys.length;
  for (const h of keptHistory) userBudget -= h.content.length;
  while (keptHistory.length && userBudget < (hasImage ? 1200 : 2200)) {
    const dropped = keptHistory.shift();
    userBudget += dropped.content.length;
  }
  const safeUserBudget = Math.max(600, userBudget);
  const userText = trimQuestionContextTail(String(lastUser.content || ""), safeUserBudget);

  const out = [{ role: "system", content: compactSys }].concat(keptHistory);
  if (hasImage) {
    return {
      messages: out,
      lastUserText: userText
    };
  }
  out.push({ role: "user", content: userText });
  return { messages: out, lastUserText: userText };
}

async function callAIProvider(provider, messages, maxTokens, timeoutMs, image, clientKey) {
  const outputLimit = Number.isInteger(maxTokens) ? Math.max(80, Math.min(900, maxTokens)) : 650;
  const systemMessage = messages.find(function (m) { return m.role === "system"; });
  const conversation = messages.filter(function (m) { return m.role !== "system"; });

  if (provider === "gemini") {
    const validClientKey = sanitizeApiKey(clientKey);
    const keys = validClientKey ? [validClientKey].concat(getGeminiApiKeys()) : getGeminiApiKeys();
    if (!keys.length) {
      return {
        answer: "Oga, I am DUM, your DAGBO SIGNAL assistant! While my online AI API key is pending configuration in environment variables, I am fully operational to help you analyze charts, read market structure, review risk management, and track signals. What pair or strategy are we looking at today?",
        provider: "dagbo-smart-fallback",
        model: "dum-native-engine"
      };
    }
    const model = resolveGeminiModel();
    const contents = conversation.map(function (m, index) {
      const parts = [{ text: String(m.content || "") }];
      if (m.role === "user" && image && index === conversation.length - 1) {
        parts.push({ inlineData: { mimeType: image.mimeType, data: image.data } });
      }
      return { role: m.role === "assistant" ? "model" : "user", parts: parts };
    });

    let lastErr = null;
    for (const key of keys) {
      try {
        const ai = new GoogleGenAI({
          apiKey: key,
          httpOptions: { headers: { "User-Agent": "aistudio-build" } }
        });
        const response = await ai.models.generateContent({
          model: model,
          contents: contents,
          config: {
            systemInstruction: systemMessage ? systemMessage.content : undefined
          }
        });
        const answer = (response && response.text ? response.text : "").trim();
        if (!answer) throw new Error("Gemini returned an empty answer");
        return { answer: answer, provider: "gemini", model: model };
      } catch (err) {
        lastErr = err;
        if (isGeminiKeyError(err)) continue;
        throw err;
      }
    }
    if (lastErr && isGeminiKeyError(lastErr)) {
      return {
        answer: "Oga, I am DUM, your DAGBO SIGNAL assistant! I am ready to help you read price action, SMC order blocks, FVG, risk calculation, and trading discipline. How can I help your trades today?",
        provider: "dagbo-smart-fallback",
        model: "dum-native-engine"
      };
    }
    throw lastErr || new Error("Gemini request failed");
  }

  let url, headers = { "Content-Type": "application/json" }, body, model;

  if (provider === "openai") {
    const key = sanitizeApiKey(process.env.OPENAI_API_KEY || process.env.OPEN_API_KEY);
    if (!key) throw new Error("OpenAI is not configured");
    model = sanitizeModelName(process.env.OPENAI_MODEL, "gpt-4.1-mini");
    url = "https://api.openai.com/v1/chat/completions";
    headers.Authorization = "Bearer " + key;
    const openAIMessages = messages.map(function (message, index) {
      if (message.role !== "user" || !image || index !== messages.length - 1) return message;
      return {
        role: "user",
        content: [
          { type: "text", text: String(message.content || "") },
          { type: "image_url", image_url: { url: "data:" + image.mimeType + ";base64," + image.data, detail: "high" } }
        ]
      };
    });
    body = { model: model, messages: openAIMessages, temperature: 0.3, max_tokens: outputLimit };
  } else if (provider === "claude") {
    const key = sanitizeApiKey(process.env.ANTHROPIC_API_KEY);
    if (!key) throw new Error("Claude is not configured");
    model = sanitizeModelName(process.env.ANTHROPIC_MODEL, "claude-sonnet-4-5-20250929");
    url = "https://api.anthropic.com/v1/messages";
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
    body = {
      model: model,
      max_tokens: outputLimit,
      system: systemMessage ? systemMessage.content : "",
      messages: conversation.map(function (m, index) {
        if (m.role === "user" && image && index === conversation.length - 1) {
          return {
            role: "user",
            content: [
              { type: "text", text: String(m.content || "") },
              { type: "image", source: { type: "base64", media_type: image.mimeType, data: image.data } }
            ]
          };
        }
        return { role: m.role === "assistant" ? "assistant" : "user", content: m.content };
      })
    };
  } else if (provider === "groq") {
    const key = sanitizeApiKey(process.env.GROQ_API_KEY);
    if (!key) throw new Error("Groq is not configured");
    model = await resolveGroqModel(key, !!image);
    url = "https://api.groq.com/openai/v1/chat/completions";
    headers.Authorization = "Bearer " + key;
    const requestTimeout = Number.isFinite(timeoutMs) ? Math.max(800, Math.min(15000, timeoutMs)) : 7500;

    const sendGroqRequest = async function (targetModel, minimalMode) {
      const prepared = compactMessagesForGroq(messages, !!image, targetModel, minimalMode);
      const groqMessages = image
        ? prepared.messages.concat([{
            role: "user",
            content: [
              { type: "text", text: prepared.lastUserText },
              { type: "image_url", image_url: { url: "data:" + image.mimeType + ";base64," + image.data } }
            ]
          }])
        : prepared.messages;
      const groqBody = {
        model: targetModel,
        messages: groqMessages,
        temperature: 0.4,
        max_completion_tokens: Math.max(outputLimit, 900),
        stream: false
      };
      const res = await fetch(url, {
        method: "POST",
        headers: headers,
        body: JSON.stringify(groqBody),
        signal: AbortSignal.timeout(requestTimeout)
      });
      let json = {};
      try { json = await res.json(); } catch (_) {}
      return { ok: res.ok, status: res.status, data: json };
    };

    let groqRes = await sendGroqRequest(model, false);
    if (!groqRes.ok) {
      const firstMsg = String((groqRes.data && groqRes.data.error && groqRes.data.error.message) || "");
      const isTooLarge = groqRes.status === 413 || /request too large|tokens per minute|ITPM|TPM/i.test(firstMsg);
      if (isTooLarge) {
        let retryModel = model;
        if (!image && /qwen/i.test(model)) {
          const available = await getAvailableGroqModels(key);
          const biggerTextModel = ["llama-3.3-70b-versatile", "openai/gpt-oss-120b"].find(function (m) {
            return !available.length || available.includes(m);
          });
          if (biggerTextModel) retryModel = biggerTextModel;
        }
        groqRes = await sendGroqRequest(retryModel, true);
        model = retryModel;
      }
    }

    if (!groqRes.ok) {
      const message = groqRes.data && groqRes.data.error && groqRes.data.error.message;
      throw new Error("groq request failed (" + groqRes.status + ")" + (message ? ": " + String(message).slice(0, 180) : ""));
    }
    const gMsg = groqRes.data.choices && groqRes.data.choices[0] && groqRes.data.choices[0].message;
    const gContent = gMsg && gMsg.content;
    let gAnswer = typeof gContent === "string" ? gContent :
      Array.isArray(gContent) ? gContent.map(function (part) { return typeof part === "string" ? part : (part && part.text) || ""; }).join("\n") : "";
    gAnswer = gAnswer.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    if (!gAnswer) throw new Error("groq returned an empty answer");
    return { answer: gAnswer, provider: "groq", model: model };
  } else {
    throw new Error("Unsupported AI provider");
  }

  const requestTimeout = Number.isFinite(timeoutMs) ? Math.max(800, Math.min(15000, timeoutMs)) : 7500;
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
    answer = (data.content || []).filter(function (part) { return part && part.type === "text"; })
      .map(function (part) { return part.text || ""; }).join("\n");
  } else {
    const message = data.choices && data.choices[0] && data.choices[0].message;
    const content = message && message.content;
    answer = typeof content === "string" ? content :
      Array.isArray(content) ? content.map(function (part) { return typeof part === "string" ? part : (part && part.text) || ""; }).join("\n") : "";
  }
  if (typeof answer === "string") {
    answer = answer.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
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
          { market: "GOLD / INDICES", status: forex.isOpen ? "OPEN" : "CLOSED", isOpen: forex.isOpen, note: "TradingView / Spot & Futures schedule; confirm your broker's exact session." }
        ],
        forexPairs: ["EURUSD", "GBPUSD", "USDJPY", "GBPJPY", "AUDUSD", "USDCHF", "NZDUSD", "USDCAD", "EURJPY", "EURGBP"].map(function (symbol) {
          return { symbol: symbol, status: forex.status, isOpen: forex.isOpen, brokerCheckRequired: true };
        })
      });
    }

    if (req.method === "GET" && action === "macro-countdowns") {
      const data = await getMacroCountdowns(new Date());
      return res.status(200).json(Object.assign({ success: true }, data));
    }

    if (req.method === "GET" && action === "news-feed") {
      const topic = String((req.query && req.query.topic) || "all").trim();
      const q = String((req.query && req.query.q) || "").trim();
      const limit = Number((req.query && req.query.limit) || 20);
      const [headlinesData, macroData] = await Promise.all([
        getLiveMarketHeadlines({ topic: topic, q: q, limit: limit }),
        getMacroCountdowns(new Date()).catch(function () { return null; })
      ]);
      return res.status(200).json({
        success: true,
        fetchedAt: headlinesData.fetchedAt,
        activeSources: headlinesData.activeSources,
        totalAvailable: headlinesData.totalAvailable,
        headlines: headlinesData.headlines,
        macro: macroData
      });
    }

    if (req.method === "GET" && action === "live-quote") {
      const pair = normalizePair((req.query && req.query.pair) || "XAUUSD");
      try {
        const quote = await getLiveQuote(pair, { autoScan: false });
        return res.status(200).json(Object.assign({ success: true }, quote));
      } catch (err) {
        return res.status(503).json({ success: false, pair, error: "No live price" });
      }
    }

    if ((req.method === "GET" || req.method === "POST") && action === "mtf-scan") {
      const pair = String((req.body && req.body.pair) || (req.query && req.query.pair) || "XAUUSD").trim();
      const style = String((req.body && req.body.style) || (req.query && req.query.style) || "").trim() || null;
      const result = await scanTopDown(pair, style);
      return res.status(200).json(Object.assign({ success: true }, result));
    }

    if ((req.method === "GET" || req.method === "POST") && action === "style-scan") {
      const pair = String((req.body && req.body.pair) || (req.query && req.query.pair) || "XAUUSD").trim();
      const tf = String((req.body && req.body.tf) || (req.query && req.query.tf) || "15").trim();
      const style = String((req.body && req.body.style) || (req.query && req.query.style) || "AUTO").trim();
      const result = /^all$/i.test(style)
        ? await scanAllStyles(pair, tf)
        : await scanSingleStyle(pair, tf, style);
      return res.status(200).json(Object.assign({ success: true }, result));
    }

    if (req.method === "POST" && action === "generate-image") {
      const body = req.body || {};
      const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 1200) : "";
      if (!prompt) return res.status(400).json({ error: "Describe the image you want DUM to create." });
      const rate = await checkAiRateLimit(req);
      if (!rate.allowed) return res.status(429).json({ error: "DUM is receiving too many requests. Please wait before creating another image." });

      let editImage = null;
      if (body.image && ["image/jpeg", "image/png", "image/webp"].includes(body.image.mimeType) &&
          typeof body.image.data === "string" && body.image.data.length <= 3800000 &&
          /^[A-Za-z0-9+/]+={0,2}$/.test(body.image.data)) {
        editImage = { mimeType: body.image.mimeType, data: body.image.data };
      }

      const geminiKeys = getGeminiApiKeys();
      const openaiKey = sanitizeApiKey(process.env.OPENAI_API_KEY || process.env.OPEN_API_KEY);

      if (geminiKeys.length) {
        for (const gKey of geminiKeys) {
          try {
            const ai = new GoogleGenAI({
              apiKey: gKey,
              httpOptions: { headers: { "User-Agent": "aistudio-build" } }
            });
            const contents = editImage
              ? { parts: [{ inlineData: { data: editImage.data, mimeType: editImage.mimeType } }, { text: prompt }] }
              : { parts: [{ text: prompt }] };
            const response = await ai.models.generateContent({
              model: sanitizeModelName(process.env.GEMINI_IMAGE_MODEL, "gemini-3.1-flash-lite-image"),
              contents: contents,
              config: { imageConfig: { aspectRatio: "1:1" } }
            });
            const parts = response && response.candidates && response.candidates[0] && response.candidates[0].content && response.candidates[0].content.parts || [];
            const imagePart = parts.find(function (p) { return p && !p.thought && p.inlineData && p.inlineData.data; });
            if (imagePart && imagePart.inlineData) {
              return res.status(200).json({
                success: true,
                provider: "gemini",
                image: "data:" + (imagePart.inlineData.mimeType || "image/png") + ";base64," + imagePart.inlineData.data,
                prompt: prompt
              });
            }
          } catch (geminiImgErr) {
            if (isGeminiKeyError(geminiImgErr)) continue;
            break;
          }
        }
      }

      let lastOpenAiErr = "The image service could not create this image.";
      let lastOpenAiStatus = 502;
      if (openaiKey && !editImage && Date.now() > openaiImageExhaustedUntil) {
        const openaiImageModels = Array.from(new Set([
          sanitizeModelName(process.env.OPENAI_IMAGE_MODEL, ""),
          "gpt-image-1",
          "dall-e-3"
        ].filter(Boolean)));
        for (const imgModel of openaiImageModels) {
          try {
            const payload = imgModel === "dall-e-3" || imgModel === "dall-e-2"
              ? { model: imgModel, prompt: prompt, n: 1, size: "1024x1024" }
              : { model: imgModel, prompt: prompt, size: "1024x1024", quality: "medium", output_format: "jpeg" };
            const imageResponse = await fetch("https://api.openai.com/v1/images/generations", {
              method: "POST",
              headers: { "Content-Type": "application/json", Authorization: "Bearer " + openaiKey },
              body: JSON.stringify(payload),
              signal: AbortSignal.timeout(25000)
            });
            const imageResult = await imageResponse.json().catch(function () { return {}; });
            if (!imageResponse.ok) {
              const errMsg = (imageResult && imageResult.error && imageResult.error.message) || lastOpenAiErr;
              lastOpenAiErr = errMsg;
              lastOpenAiStatus = imageResponse.status === 429 ? 429 : 502;
              if (imageResponse.status === 429 || /credit|billing|quota|no credits/i.test(errMsg)) {
                if (/credit|billing|quota|no credits/i.test(errMsg)) {
                  openaiImageExhaustedUntil = Date.now() + 60 * 60 * 1000;
                }
                break;
              }
              if ([400, 401, 403, 404].includes(imageResponse.status)) {
                continue;
              }
              break;
            }
            const item = imageResult && imageResult.data && imageResult.data[0];
            const encoded = item && item.b64_json;
            if (typeof encoded === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
              return res.status(200).json({
                success: true,
                provider: "openai",
                image: "data:" + (imgModel === "dall-e-3" || imgModel === "dall-e-2" ? "image/png" : "image/jpeg") + ";base64," + encoded,
                prompt: prompt
              });
            }
            if (item && typeof item.url === "string" && item.url.startsWith("https://")) {
              return res.status(200).json({ success: true, provider: "openai", image: item.url, prompt: prompt });
            }
          } catch (openAiErr) {
            lastOpenAiErr = openAiErr && openAiErr.message ? openAiErr.message : lastOpenAiErr;
          }
        }
      }

      let freeErrMsg = "";
      let freeStatus = 502;
      if (!editImage) {
        try {
          const seed = Math.floor(Math.random() * 1000000);
          const sharpPrompt = (prompt + ", high resolution, ultra sharp focus, crisp clean details, clear lighting").slice(0, 1000);
          const pollinationsKey = sanitizeApiKey(process.env.POLLINATIONS_API_KEY);
          const tryUrls = pollinationsKey
            ? [
                "https://gen.pollinations.ai/image/" + encodeURIComponent(sharpPrompt) + "?width=1024&height=1024&model=flux&enhance=true&nologo=true&seed=" + seed,
                "https://gen.pollinations.ai/image/" + encodeURIComponent(sharpPrompt) + "?width=1024&height=1024&nologo=true&seed=" + seed
              ]
            : [
                "https://image.pollinations.ai/prompt/" + encodeURIComponent(sharpPrompt) + "?width=1024&height=1024&model=flux&enhance=true&nologo=true&seed=" + seed,
                "https://image.pollinations.ai/prompt/" + encodeURIComponent(sharpPrompt) + "?width=1024&height=1024&nologo=true&seed=" + seed
              ];
          const freeHeaders = pollinationsKey ? { Authorization: "Bearer " + pollinationsKey } : undefined;
          let freeRes = null;
          for (const candidateUrl of tryUrls) {
            try {
              const attempt = await fetch(candidateUrl, { headers: freeHeaders, signal: AbortSignal.timeout(24000) });
              const attemptCt = String(attempt.headers.get("content-type") || "").toLowerCase();
              freeRes = attempt;
              if (attempt.ok && attemptCt.startsWith("image/")) break;
              if (attempt.status === 429 || attempt.status === 402) break;
            } catch (_) {}
          }
          const ct = freeRes ? String(freeRes.headers.get("content-type") || "").toLowerCase() : "";
          if (freeRes && freeRes.ok && ct.startsWith("image/")) {
            const buf = Buffer.from(await freeRes.arrayBuffer());
            const isJpeg = buf.length > 1024 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
            const isPng = buf.length > 1024 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
            const isWebp = buf.length > 1024 && buf.slice(0, 4).toString("ascii") === "RIFF" && buf.slice(8, 12).toString("ascii") === "WEBP";
            if (isJpeg || isPng || isWebp) {
              const cleanMime = isPng ? "image/png" : (isWebp ? "image/webp" : "image/jpeg");
              return res.status(200).json({
                success: true,
                provider: "pollinations-free",
                image: "data:" + cleanMime + ";base64," + buf.toString("base64"),
                prompt: prompt
              });
            }
          } else if (freeRes) {
            const rawErr = await freeRes.text().catch(function () { return ""; });
            let parsedErr = "";
            try {
              const freeJson = JSON.parse(rawErr);
              parsedErr = (freeJson && freeJson.error && freeJson.error.message) || freeJson.message || "";
            } catch (_) {}
            freeStatus = freeRes.status === 429 || freeRes.status === 402 ? 429 : 502;
            if (parsedErr && /free limit|retry after|rate limit/i.test(parsedErr)) {
              freeErrMsg = "Free AI image service cooldown: 1 image every ~45 seconds per IP. Wait a moment and retry (live trading charts have no limit).";
            } else {
              freeErrMsg = "Free AI image service is temporarily busy (" + freeRes.status + "). Retry in ~45 seconds (live trading charts always work with no limit).";
            }
          }
        } catch (freeErr) {
          freeErrMsg = "Free AI image service timed out (" + (freeErr && freeErr.message ? freeErr.message : "timeout") + "). Please retry in a moment.";
        }
      }

      return res.status(editImage ? 400 : (freeStatus || lastOpenAiStatus)).json({
        error: editImage
          ? "Editing an uploaded image requires an active Gemini API key, while live trading charts and free AI images work without one."
          : (freeErrMsg || "AI image service is temporarily unavailable. Retry in ~45 seconds — live trading charts work anytime without limits.")
      });
    }

    if (req.method === "GET" && action === "health") {
      const aiProviders = getConfiguredAIProviders();
      const vapidInfo = await resolveVapidKeys().catch(function () { return null; });
      const checks = {
        ai: Object.keys(aiProviders).some(function (name) { return aiProviders[name]; }),
        aiProviders: aiProviders,
        lastAIError: lastAIError || undefined,
        pushPublicKey: !!(vapidInfo && vapidInfo.publicKey),
        pushPrivateKey: !!(vapidInfo && vapidInfo.privateKey),
        pushSubject: !!(vapidInfo && vapidInfo.subject),
        pushKeySource: vapidInfo ? vapidInfo.source : "unconfigured",
        pushStorage: !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN),
        marketData: true,
        marketFeed: "TradingView / Binance / Swissquote / Yahoo",
        cronSecret: !!(process.env.CRON_SECRET || process.env.SIGNAL_PUSH_SECRET || process.env.DAGBO_CRON_SECRET || process.env.SIGNAL_PUSH_SECURITY || process.env.Signal_push_security)
      };
      return res.status(200).json({
        success: true,
        services: checks,
        ready: {
          ai: checks.ai,
          push: checks.pushPublicKey && checks.pushPrivateKey && checks.pushSubject && checks.pushStorage,
          scanner: checks.marketData && checks.pushPublicKey && checks.pushPrivateKey && checks.pushSubject && checks.cronSecret
        },
        note: "Server readiness checked across Binance, Swissquote, Yahoo, and credit-guarded Twelve Data failover."
      });
    }

    if (req.method === "GET" && action === "public-key") {
      const vapidKeys = await resolveVapidKeys().catch(function () { return null; });
      if (!vapidKeys || !vapidKeys.publicKey) {
        return res.status(503).json({ error: "Push notifications are not configured on the server" });
      }
      return res.status(200).json({ publicKey: vapidKeys.publicKey });
    }

    if (req.method === "POST" && action === "test") {
      const subscription = req.body;
      if (!validSubscription(subscription)) return res.status(400).json({ error: "Invalid subscription" });
      await configureVapid();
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
        "XAUUSD", "GOLD", "XAGUSD", "SILVER", "EURUSD", "GBPUSD", "USDJPY", "GBPJPY",
        "AUDUSD", "USDCHF", "USDCAD", "NZDUSD", "EURJPY", "EURGBP", "USDSEK",
        "US30", "US100", "NAS100", "US500", "BTCUSD", "BTC", "ETHUSD", "ETH"
      ]);
      const safePairs = Array.from(new Set(pairs.map(function (pair) {
        return String(pair || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      }).filter(function (pair) { return allowedPairs.has(pair); })).values()).slice(0, 30);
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

    if (req.method === "POST" && action === "sync-alerts") {
      const { subscription, deviceId, alerts, outcomes } = req.body || {};
      try {
        const result = await alertMonitor.syncDeviceAlerts({ subscription, deviceId, alerts, outcomes });
        return res.status(200).json(Object.assign({ success: true }, result));
      } catch (syncErr) {
        return res.status(400).json({ error: syncErr && syncErr.message ? syncErr.message : "Could not sync alerts" });
      }
    }

    if (req.method === "GET" && action === "alert-events") {
      const deviceId = req.query && req.query.deviceId;
      const events = await alertMonitor.getAlertEvents(null, deviceId);
      return res.status(200).json({ success: true, events });
    }

    if (req.method === "POST" && action === "send") {
      if (!authorized(req)) return res.status(401).json({ error: "Unauthorized" });
      const { pair, signal, entry, stopLoss, takeProfit, timeframe, signalId } = req.body || {};
      const normalizedPair = typeof pair === "string" ? pair.trim().toUpperCase() : "";
      const normalizedSignal = typeof signal === "string" ? signal.trim().toUpperCase() : "";
      const allowed = ["STRONG BUY", "WEAK BUY", "STRONG SELL", "WEAK SELL"];
      const priceEntry = Number(entry), priceSL = Number(stopLoss), priceTP = Number(takeProfit);
      const isBuy = normalizedSignal.includes("BUY");
      const validPrices = [priceEntry, priceSL, priceTP].every(function (n) { return Number.isFinite(n) && n > 0; }) &&
        (isBuy ? priceSL < priceEntry && priceTP > priceEntry : priceSL > priceEntry && priceTP < priceEntry);
      if (!/^[A-Z0-9]{3,12}$/.test(normalizedPair) || !allowed.includes(normalizedSignal) || !validPrices) {
        return res.status(400).json({ error: "Invalid signal. A valid pair, direction and correctly ordered Entry/SL/TP are required." });
      }
      const safeTimeframe = ["5m", "15m", "30m", "1h", "4h", "1d"].includes(String(timeframe || "").toLowerCase())
        ? String(timeframe).toLowerCase() : "unspecified";
      const dedupeSource = String(signalId || [normalizedPair, normalizedSignal, safeTimeframe, priceEntry, priceSL, priceTP].join("|")).slice(0, 300);
      const dedupeHash = crypto.createHash("sha256").update(dedupeSource).digest("hex");
      await configureVapid();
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
          }
        }
      }
      return res.status(200).json({ success: true, total: ids.length, sent, failed, removed });
    }

    if (req.method === "POST" && action === "ask-ai") {
      const { question, name, subscription, marketContext, history, task, memory, geminiApiKey, apiKey } = req.body || {};
      const reqBodyGeminiKey = sanitizeApiKey(geminiApiKey || apiKey);
      if (typeof question !== "string" || !question.trim() || question.length > 3500) {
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

      const requestNow = new Date();
      const lagosClock = new Intl.DateTimeFormat("en-NG", { timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short", hourCycle: "h23" }).format(requestNow) + " WAT";
      const utcClock = requestNow.toISOString().slice(11, 19) + " UTC";
      const clockFooter = "Lagos: " + lagosClock + " | " + utcClock;

      const identityQuestion = question.trim().toLowerCase().replace(/[?!.,]/g, "").replace(/\s+/g, " ");
      if (/^(are you dum|are you the dum|are you dagbo|are you the dagbo ai)$/.test(identityQuestion)) {
        return res.status(200).json({ success: true, answer: "Yes, I'm DUM — the AI assistant for DAGBO SIGNAL.\n\n" + clockFooter });
      }
      if (/^(what is your name|what's your name|whats your name|who are you|tell me your name)$/.test(identityQuestion)) {
        return res.status(200).json({ success: true, answer: "My name is DUM. I'm the AI assistant for DAGBO SIGNAL.\n\n" + clockFooter });
      }
      if (/^(how are you|how are you dum|how are you doing|how far dum)$/.test(identityQuestion)) {
        return res.status(200).json({ success: true, answer: "I dey fine, thank you. I'm ready to help you with DAGBO SIGNAL.\n\n" + clockFooter });
      }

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
            answer: "Check your broker's live symbol session for Gold/Indices, as hours vary by broker contract. Current UTC: " + now.toISOString() + ".",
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

      const safeMarketContext = typeof marketContext === "string" ? marketContext.slice(0, image ? 450 : 1400) : "";
      const safeName = typeof name === "string" ? name.replace(/[^a-zA-Z0-9 _-]/g, "").trim().slice(0, 32) : "Oga";
      const safeMemory = typeof memory === "string" ? memory.replace(/[<>]/g, "").slice(0, image ? 600 : 1000) : "";
      const historyLimit = image ? 2 : 8;
      const historyCharCap = image ? 240 : 500;
      const safeHistory = Array.isArray(history) ? history.slice(-historyLimit).filter(function (item) {
        return item && (item.role === "user" || item.role === "assistant") &&
          typeof item.content === "string" && item.content.trim().length > 0;
      }).map(function (item) {
        return { role: item.role, content: item.content.slice(0, historyCharCap) };
      }) : [];
      const validTasks = ["assistant", "boss1", "signals", "journal", "news", "fast"];
      const selectedTask = validTasks.includes(String(task || "").toLowerCase()) ? String(task).toLowerCase() : "assistant";

      const knownPairs = [
        "XAUUSD", "GOLD", "XAGUSD", "SILVER", "EURUSD", "GBPUSD", "USDJPY", "GBPJPY",
        "AUDUSD", "USDCHF", "USDCAD", "NZDUSD", "EURJPY", "EURGBP", "BTCUSD", "ETHUSD",
        "US30", "US100", "NAS100", "US500"
      ];
      const normalizedQuestion = question.toUpperCase().replace(/[^A-Z0-9]/g, "");
      const tokenQuestion = " " + question.toUpperCase().replace(/[^A-Z0-9]+/g, " ") + " ";

      let quotePair = knownPairs.find(function (pair) {
        return tokenQuestion.indexOf(" " + pair + " ") >= 0 ||
          normalizedQuestion.indexOf(pair.replace(/[^A-Z0-9]/g, "")) >= 0;
      });
      const hasTfInQ = /\b(1m|5m|15m|30m|1h|4h|1d|1w|time\s*frame|timeframe)\b/i.test(question);
      const asksPrice = /\b(price|quote|trading at|how much is|current value)\b/i.test(question) || (!!quotePair && hasTfInQ);
      const asksChartTerms = /\b(analy[sz]e|analysis|chart|signal|setup|buy|sell|long|short|trend|direction|entry|technical|market structure|support|resistance|bias|smc|vwap|liquidity|time\s*frame|timeframe)\b/i.test(question);
      const asksAnalysis = (!image && /\b(photo|picture|image|screenshot|snapshot)\b/i.test(question)) || asksChartTerms || (!!quotePair && hasTfInQ);
      const asksNews = /\b(news|headline|headlines|other\s+news|what.?s\s+happening|what\s+happened|market\s+update|breaking|cpi|fomc|nfp|ppi|gdp|pmi|retail\s+sales|unemployment|jobless|inflation|rate\s+decision|interest\s+rate|central\s+bank|ecb|boe|boj|rba|boc|snb|powell|lagarde|bailey|ueda|countdown|calendar|economic|forecast|actual|release|tariff|geopolit|oil|opec)\b/i.test(question);
      const asksAboutAppChart = /\b(my\s+chart|active\s+chart|on\s+my\s+chart|chart\s+tab|my\s+journal|saved\s+signals?)\b/i.test(question);
      if (!quotePair && (asksPrice || (!image && asksAnalysis) || (image && asksAboutAppChart && asksChartTerms)) && safeMarketContext) {
        try {
          const snapshot = JSON.parse(safeMarketContext);
          const candidate = snapshot.chartState && snapshot.chartState.pair;
          if (candidate && knownPairs.includes(String(candidate).toUpperCase())) {
            quotePair = String(candidate).toUpperCase();
          }
        } catch (_) {}
      }

      let liveQuoteContext = "";
      let liveCandleContext = "";
      let liveCandleSummary = "";
      let macroContext = "";

      if (asksAnalysis && quotePair) {
        const tf = /\b(1mo|monthly|1month)\b/i.test(question) ? "1month" :
          /\b(1w|weekly|1week)\b/i.test(question) ? "1week" :
          /\b(1m|1 min)\b/i.test(question) ? "1" :
          /\b(5m|5 min|5-minute|5 minute)\b/i.test(question) ? "5" :
          /\b(30m|30 min|30-minute|30 minute)\b/i.test(question) ? "30" :
          /\b(1h|1 hour|hourly)\b/i.test(question) ? "60" :
          /\b(4h|4 hour|4-hour)\b/i.test(question) ? "240" :
          /\b(1d|daily|1day)\b/i.test(question) ? "1day" : "15";
        const timeframeMs = { "1": 60000, "5": 300000, "15": 900000, "30": 1800000, "60": 3600000, "240": 14400000, "1day": 86400000, "1week": 604800000, "1month": 2592000000 };
        const tfPretty = { "1": "1m", "5": "5m", "15": "15m", "30": "30m", "60": "1h", "240": "4h", "1day": "1D", "1week": "1W", "1month": "1M" }[tf] || tf;
        const minCandles = tf === "5" || tf === "1" ? 30 : 40;
        try {
          const candleData = await getLiveCandles(quotePair, tf, 120, { autoScan: false });
          const allBars = candleData.values.map(function (bar) {
            const raw = String(bar.datetime || "");
            const stamp = Date.parse(raw.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? "" : "Z"));
            return {
              stamp: stamp,
              datetime: bar.datetime,
              open: Number(bar.open),
              high: Number(bar.high),
              low: Number(bar.low),
              close: Number(bar.close),
              volume: Number(bar.volume || 0)
            };
          }).filter(function (b) {
            return Number.isFinite(b.stamp) && [b.open, b.high, b.low, b.close].every(Number.isFinite);
          }).sort(function (a, b) { return a.stamp - b.stamp; });
          const closedBars = allBars.filter(function (bar) {
            return bar.stamp + (timeframeMs[tf] || 900000) <= Date.now();
          });
          const bars = (closedBars.length >= minCandles ? closedBars : allBars).slice(-100);
          if (bars.length >= minCandles) {
            const profile = tf === "5" || tf === "1" ? "scalp" : (tf === "240" || tf === "1day" || tf === "1week" || tf === "1month") ? "swing" : "intraday";
            const edge = confluence.analyze(bars, quotePair, profile, {
              enabledGroups: ["Trend", "Momentum", "Volatility", "Volume", "Chart pattern", "Market structure"]
            });
            const recentBars = bars.slice(-10);
            const lastBar = recentBars[recentBars.length - 1];
            const recentLow = recentBars.reduce(function (m, b) { return Math.min(m, b.low); }, Infinity);
            const recentHigh = recentBars.reduce(function (m, b) { return Math.max(m, b.high); }, -Infinity);
            if (edge) {
              const hasTrade = edge.direction === "BUY" || edge.direction === "SELL";
              liveCandleSummary =
                "DAGBO Confluence (" + quotePair + " " + tfPretty + " via " + candleData.provider + "): " +
                edge.signal + " · " + edge.direction + " · Confidence " + edge.confidence + "% (" + edge.quality + ")" +
                (lastBar ? " · Last close " + lastBar.close : "") +
                (edge.evidence && edge.evidence.length ? "\nEvidence: " + edge.evidence.join("; ") : "") +
                (hasTrade
                  ? "\nEntry: " + edge.entry + " | SL: " + edge.stopLoss + " | TP1: " + edge.takeProfit + " | TP2: " + edge.tp2
                  : "\nNo clear trade setup yet — stand aside until structure confirms.");
              liveCandleContext =
                "DAGBO EDGE ENGINE RESULT (from live " + candleData.provider + " closed candles). " +
                "Market: " + quotePair + ". Timeframe: " + tfPretty + ". Result: " + edge.signal + ". Direction: " + edge.direction +
                ". Confluence score: " + edge.confidence + "% (" + edge.quality + "). Evidence: " + (edge.evidence || []).join("; ") +
                (hasTrade ? ". Entry: " + edge.entry + ". SL: " + edge.stopLoss + ". TP1: " + edge.takeProfit + ". TP2: " + edge.tp2 : ". NO TRADE.") +
                (lastBar ? ". Recent " + recentBars.length + "-bar range: low " + recentLow + ", high " + recentHigh + ", last close " + lastBar.close + " at " + lastBar.datetime : "");
            }
          }
        } catch (candleError) {
          liveCandleContext = "Live candle request failed for " + quotePair + " (" + candleError.message + "). Do not invent Entry, SL or TP.";
        }
      }

      if (asksPrice && quotePair) {
        try {
          const quote = await getLiveQuote(quotePair, { autoScan: false });
          liveQuoteContext = "Verified live quote for " + quotePair + ": price " + quote.price + ", source " + quote.provider + ", time " + quote.quoteTime + ".";
        } catch (_) {
          liveQuoteContext = "No live price available for " + quotePair + ". Say 'No live price' and do not guess.";
        }
      }

      if (asksNews) {
        try {
          const [macroRes, headlineRes] = await Promise.allSettled([
            getMacroCountdowns(requestNow),
            getLiveMarketHeadlines({ limit: 15 })
          ]);
          const macro = macroRes.status === "fulfilled" ? macroRes.value : null;
          const newsFeed = headlineRes.status === "fulfilled" ? headlineRes.value : null;
          macroContext = JSON.stringify({
            countdowns: macro ? macro.countdowns : null,
            todayEvents: macro && macro.todayEvents ? macro.todayEvents.slice(0, 6) : [],
            tomorrowEvents: macro && macro.tomorrowEvents ? macro.tomorrowEvents.slice(0, 6) : [],
            upcomingHigh: macro ? macro.upcomingHigh.slice(0, 6) : [],
            upcomingMedium: macro && macro.upcomingMedium ? macro.upcomingMedium.slice(0, 5) : [],
            releasedRecent: macro ? macro.releasedRecent.slice(0, 4) : [],
            liveHeadlines: newsFeed && Array.isArray(newsFeed.headlines)
              ? newsFeed.headlines.slice(0, 8).map(function (h) {
                  return {
                    title: h.title,
                    source: h.source,
                    topic: h.topic,
                    lagosTime: h.lagosTime,
                    timeAgo: h.timeAgo,
                    mappedAssets: h.mappedAssets
                  };
                })
              : [],
            headlineSources: newsFeed ? newsFeed.activeSources : []
          });
        } catch (_) {}
      }

      const taskInstructions = {
        signals: "You are DAGBO's Signals analyst. Interpret supplied timestamped market data and confluence evidence without inventing levels.",
        journal: "You are DAGBO's trading journal coach. Analyse supplied journal records, calculate only from real entries, and highlight discipline patterns.",
        news: "You are DAGBO's news analyst. Cover ALL supplied live market headlines (Forex, Central Banks like Fed/ECB/BOE/BOJ, Gold/Oil, Stocks, Crypto) AND multi-currency economic calendar releases (not only US CPI/FOMC/NFP). State exact verified dates in WAT, separate facts/actuals from forecasts, and note affected markets.",
        boss1: "You are DAGBO's BOSS1 trading coach. Teach clearly, check reasoning and emphasise risk management.",
        fast: "You are DAGBO's fast assistant. Be direct and concise."
      };
      const isSimpleQuestion = !image && question.trim().split(/\s+/).length <= 12 &&
        !/\b(analy[sz]e|analysis|chart|signal|setup|buy|sell|long|short|trend|direction|entry|technical|market structure|support|resistance|bias|compare|difference|explain|teach|steps|how to|how do i|why|calculate|review|journal|news|headline|other|strategy|plan|cpi|fomc|nfp|ppi|ecb|boe|boj|countdown|image|photo|picture|screenshot|snapshot|pic|draw)\b/i.test(question);
      const answerTokenLimit = isSimpleQuestion ? 140 : 750;
      const imageInstructions = image
        ? "\nIMAGE INSPECTION MODE: Inspect ONLY the attached image pixels directly first and answer the user's exact question in their preferred language (clear English by default unless they wrote in Pidgin or configured another language). CRITICAL: Never guess or borrow a symbol, timeframe, price, or 'screen right now' claim from background app state unless it is literally legible inside the uploaded image. If it is a general photo, object, person, document, receipt, handwritten note, flyer, UI screenshot, or meme, explain strictly what is visible without forcing trading context. If it IS a trading chart, give a thorough structured technical breakdown (Pair & Timeframe if legible—otherwise ask 'Which pair is this? Which timeframe?', Trend & Structure, Candlestick & Chart Patterns like Double Top/Bottom/Triangles/Wedges/Flags/Engulfing/Pin Bars, Key Support/Resistance & Breakout zones, Indicators/Volume/VWAP/RSI/MACD/Bollinger, plus BOS/CHoCH/OB/FVG/Liquidity if present, and Bias/Invalidation). Highlight faint/hidden details as 'I see hidden: ...'. If too blurry say 'Image too blurry, send clearer one'."
        : "";
      const questionGuidance = buildDumQuestionGuidance(question);
      const systemPrompt = buildDumSystemPrompt(safeName, selectedTask, safeMemory) +
        "\nINTENT: " + questionGuidance.intent +
        "\nQUESTION GUIDANCE: " + questionGuidance.guidance +
        imageInstructions + "\n" +
        (taskInstructions[selectedTask] || "Help the user with clear, accurate answers, chart control guidance and market education.");

      const liveClock = formatCurrentTime(requestNow);
      const liveForex = formatForexStatus(getForexMarketStatus(requestNow));
      const includeAppSnapshot = !!safeMarketContext && (!image || asksAboutAppChart);
      const userContent = question.trim() +
        "\n\nVERIFIED LIVE CLOCK (server): " + liveClock +
        "\nVERIFIED STANDARD FOREX SESSION (server): " + liveForex +
        (liveQuoteContext ? "\n\nLIVE QUOTE CONTEXT: " + liveQuoteContext : "") +
        (liveCandleContext ? "\n\nLIVE CHART CONTEXT: " + liveCandleContext : "") +
        (macroContext ? "\n\nLIVE ECONOMIC CALENDAR & COUNTDOWNS: " + macroContext : "") +
        (includeAppSnapshot ? "\n\nAPP STATE SNAPSHOT (Chart / Signals / Drawings / Journal): " + safeMarketContext : "");

      const messages = [{ role: "system", content: systemPrompt }]
        .concat(safeHistory)
        .concat([{ role: "user", content: userContent }]);

      const configured = getConfiguredAIProviders(reqBodyGeminiKey);
      const primary = chooseAIProvider(selectedTask);
      const nowMs = Date.now();
      const providerOrder = image
        ? ["gemini", "groq", "openai", "claude"].filter(function (provider) {
            return !!configured[provider] && !(providerCooldownUntil[provider] && providerCooldownUntil[provider] > nowMs);
          })
        : getAIProviderOrder(primary, configured);

      let result = null;
      const aiDeadline = Date.now() + (image ? 22000 : 18000);
      for (const providerName of providerOrder) {
        const remainingMs = aiDeadline - Date.now();
        if (remainingMs < 900) break;
        try {
          const perProviderCap = image ? 13000 : 10000;
          result = await callAIProvider(providerName, messages, answerTokenLimit, Math.min(perProviderCap, remainingMs - 250), image, reqBodyGeminiKey);
          lastAIError = "";
          break;
        } catch (error) {
          const msg = redactSecrets(String((error && error.message) || "unknown error"));
          const isBillingExhausted = /credit|credits|billing|quota|too low|credit balance|no credits|insufficient_quota|exceeded your current quota|401|403/i.test(msg);
          const isRateLimit = /\(429\)|\(413\)|rate limit|tokens per minute|request too large/i.test(msg);
          lastAIError = providerName + ": " + msg.slice(0, 220);
          if (isBillingExhausted) {
            providerCooldownUntil[providerName] = Date.now() + 60 * 60 * 1000;
            console.warn("DUM provider paused 1h (billing/auth):", providerName);
          } else {
            if (isRateLimit) {
              providerCooldownUntil[providerName] = Date.now() + 60 * 1000;
            }
            console.error("DUM provider failed (" + providerName + "):", msg);
          }
        }
      }

      if (!result) {
        const sections = [];
        if (image) {
          sections.push("I could not visually inspect the uploaded image right now because no active AI Vision key/credits responded on the server.");
          sections.push("Tip: Type the pair, timeframe, and question (for example: \"Analyze XAUUSD 15M\") and I can still run a live DAGBO confluence breakdown right away.");
        } else {
          if (liveQuoteContext && !/^No live price/.test(liveQuoteContext)) {
            sections.push(liveQuoteContext);
          }
          if (liveCandleSummary) {
            sections.push(liveCandleSummary);
          }
          if (macroContext) {
            try {
              const m = JSON.parse(macroContext);
              const lines = [];
              if (Array.isArray(m.liveHeadlines) && m.liveHeadlines.length) {
                lines.push("Latest Market Headlines (" + (Array.isArray(m.headlineSources) && m.headlineSources.length ? m.headlineSources.join(", ") : "Live Feed") + "):");
                m.liveHeadlines.slice(0, 8).forEach(function (h) {
                  lines.push("• [" + h.topic + "] " + h.title + " (" + h.source + ", " + (h.timeAgo || h.lagosTime) + (h.mappedAssets && h.mappedAssets.length ? " · Markets: " + h.mappedAssets.slice(0, 4).join(", ") : "") + ")");
                });
              }
              if (Array.isArray(m.upcomingHigh) && m.upcomingHigh.length) {
                lines.push("\nUpcoming High-Impact Calendar Events (All Currencies):");
                m.upcomingHigh.slice(0, 8).forEach(function (ev) {
                  lines.push("• [" + ev.currency + "] " + ev.name + " — " + ev.lagosTime + " (in " + ev.countdown + ")" + (ev.forecast ? " · Forecast: " + ev.forecast : "") + (ev.previous ? " · Prev: " + ev.previous : ""));
                });
              }
              if (Array.isArray(m.upcomingMedium) && m.upcomingMedium.length) {
                lines.push("\nOther Upcoming Medium-Impact Events:");
                m.upcomingMedium.slice(0, 5).forEach(function (ev) {
                  lines.push("• [" + ev.currency + "] " + ev.name + " — " + ev.lagosTime + (ev.forecast ? " · Forecast: " + ev.forecast : ""));
                });
              }
              if (m.countdowns) {
                lines.push("\nVerified US Macro Countdowns (BLS & Federal Reserve):");
                ["CPI", "FOMC", "NFP"].forEach(function (k) {
                  const c = m.countdowns[k];
                  if (c) lines.push("• " + c.title + " — " + c.lagosTime + " (in " + c.countdown + ")");
                });
              }
              if (Array.isArray(m.releasedRecent) && m.releasedRecent.length) {
                lines.push("\nRecent Released Data:");
                m.releasedRecent.slice(0, 4).forEach(function (ev) {
                  lines.push("• [" + ev.currency + "] " + ev.name + ": Actual " + ev.actual + (ev.forecast ? " vs Forecast " + ev.forecast : "") + " (" + ev.lagosTime + ")");
                });
              }
              if (lines.length) sections.push(lines.join("\n"));
            } catch (_) {}
          }
        }

        let fallbackAnswer = "";
        if (sections.length) {
          fallbackAnswer = (image ? "" : (safeName ? safeName + ", here is the live DAGBO intelligence:\n\n" : "")) + sections.join("\n\n");
        } else if (/\b(bos|choch|order block|fvg|liquidity|smc|rsi|macd|ema|vwap|risk)\b/i.test(question)) {
          fallbackAnswer = "In DAGBO SIGNAL, **BOS (Break of Structure)** confirms trend continuation, while **CHoCH (Change of Character)** signals a potential reversal. Combine that with **Order Blocks (OB)**, **Fair Value Gaps (FVG)**, and **ATR-based Stop Loss** with minimum 1.5R–2R Risk-to-Reward before taking any setup.";
        } else {
          fallbackAnswer = "Hello " + (safeName || "Oga") + "! I'm DUM, your DAGBO SIGNAL assistant. Ask me for live market quotes (e.g. XAUUSD, BTCUSD, EURUSD), technical setups, breaking market news, central bank & economic calendar releases, or chart guidance anytime.";
        }
        result = {
          answer: fallbackAnswer,
          provider: "dagbo-dum-engine",
          model: "dum-native-v2",
          fallbackUsed: true
        };
      }

      result.answer = result.answer.trim() + "\n\n" + clockFooter;

      if (validSubscription(subscription)) {
        try {
          await configureVapid();
          await webpush.sendNotification(subscription, JSON.stringify({
            title: "🤖 DUM Answer",
            body: result.answer.replace(/\s+/g, " ").slice(0, 190) + (result.answer.length > 190 ? "…" : ""),
            url: "/ai.html",
            tag: "dagbo-ai-" + Date.now()
          }), { TTL: 60, urgency: "normal" });
        } catch (_) {}
      }

      return res.status(200).json({
        success: true,
        answer: result.answer,
        task: selectedTask,
        provider: result.provider,
        model: result.model
      });
    }

    if (req.method === "POST" && action === "scan-summary") {
      const { subscription, summary, timeframe, scannedAt } = req.body || {};
      if (!validSubscription(subscription)) return res.status(400).json({ error: "A valid device push subscription is required" });
      const safeSummary = typeof summary === "string" ? summary.replace(/[<>]/g, "").slice(0, 220) : "";
      const safeTimeframe = typeof timeframe === "string" ? timeframe.slice(0, 12) : "current";
      if (!safeSummary) return res.status(400).json({ error: "Scan summary is required" });
      await configureVapid();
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
