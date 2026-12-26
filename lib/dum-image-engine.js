"use strict";

// Extensible provider-based Image Generation & Editing Engine for DUM AI.
// Priority: Google Gemini (gemini-nano-banana-3 / gemini-3.1-flash-lite-image via Interactions API)
//           -> Optional OpenAI (gpt-image-1 / dall-e-3) fallback when configured with credits.
// Never falls back to watermarked low-quality Pollinations previews or random stock imagery.

const crypto = require("crypto");
const { GoogleGenAI } = require("@google/genai");
const { enhanceImagePrompt } = require("./dum-brain");

const providerRegistry = [];
let openaiExhaustedUntil = 0;
const geminiQuotaZeroCache = new Map(); // sha256(key) -> expiresAt ms

function hashKey(k) {
  return crypto.createHash("sha256").update(String(k || "")).digest("hex").slice(0, 16);
}

function sanitizeKey(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").trim();
  if (!cleaned || cleaned.length < 15) return "";
  if (/^(missing|undefined|null|none|changeme|placeholder|your[_-])/i.test(cleaned)) return "";
  return cleaned;
}

function sanitizeModel(raw, fallback) {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw.trim().replace(/^["']|["']$/g, "").trim();
  if (!cleaned || cleaned.length > 64 || /\s/.test(cleaned)) return fallback;
  if (!/^[a-zA-Z0-9._:/-]+$/.test(cleaned)) return fallback;
  return cleaned;
}

function validateImageBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 1024) return null;
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return "image/png";
  if (buffer.slice(0, 4).toString("ascii") === "RIFF" && buffer.slice(8, 12).toString("ascii") === "WEBP") return "image/webp";
  return null;
}

function registerProvider(providerDef) {
  if (!providerDef || !providerDef.id || typeof providerDef.run !== "function") return;
  const idx = providerRegistry.findIndex((p) => p.id === providerDef.id);
  if (idx >= 0) providerRegistry[idx] = providerDef;
  else providerRegistry.push(providerDef);
}

function getGeminiKeys() {
  const names = ["GEMINI_API_KEY", "Gemini_API_Key", "GOOGLE_GEMINI_API_KEY", "GOOGLE_API_KEY"];
  const keys = [];
  for (const name of names) {
    const val = sanitizeKey(process.env[name]);
    if (val && !keys.includes(val)) keys.push(val);
  }
  return keys;
}

function selectGeminiImageModels(opts) {
  const configured = sanitizeModel(process.env.GEMINI_IMAGE_MODEL, "");
  const wantsHighRes = Boolean(opts.highQuality || (opts.quality && /high|hd|2k|4k/i.test(opts.quality)));
  const defaults = wantsHighRes
    ? ["gemini-nano-banana-3", "gemini-3.1-flash-lite-image"]
    : ["gemini-3.1-flash-lite-image", "gemini-nano-banana-3"];
  return Array.from(new Set([configured, ...defaults].filter(Boolean)));
}

// Provider 1: Google Gemini via Interactions API (supports both generate & edit)
registerProvider({
  id: "gemini",
  supportsEdit: true,
  isConfigured: () => getGeminiKeys().length > 0,
  run: async ({ prompt, editImage, aspectRatio, quality, highQuality }) => {
    const keys = getGeminiKeys();
    const models = selectGeminiImageModels({ quality, highQuality });
    let lastError = null;

    for (const apiKey of keys) {
      const kHash = hashKey(apiKey);
      const cachedZeroUntil = geminiQuotaZeroCache.get(kHash) || 0;
      if (cachedZeroUntil > Date.now()) {
        lastError = {
          provider: "gemini",
          model: models[0] || "gemini-3.1-flash-lite-image",
          status: 429,
          message: "Gemini image generation quota is 0 on Free Tier (cached 5m check).",
          quotaZero: true,
          keyInvalid: false,
        };
        continue;
      }

      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: {
          timeout: 22000,
          retryOptions: { attempts: 1 },
          headers: { "User-Agent": "aistudio-build" },
        },
      });
      for (const model of models) {
        try {
          const input = editImage
            ? [
                { type: "image", data: editImage.data, mime_type: editImage.mimeType },
                { type: "text", text: prompt },
              ]
            : prompt;

          const responseFormat = {
            type: "image",
            aspect_ratio: aspectRatio || "1:1",
          };
          if (model === "gemini-nano-banana-3") {
            responseFormat.image_size = /4k/i.test(String(quality || "")) ? "4K" : (/2k/i.test(String(quality || "")) ? "2K" : "1K");
          }

          const interaction = await ai.interactions.create(
            {
              model,
              input,
              response_format: responseFormat,
              store: false,
            },
            { maxRetries: 0, timeout: 35000 }
          );

          const img = interaction && interaction.output_image;
          if (!img || !img.data) {
            throw new Error("Model returned no image output.");
          }
          geminiQuotaZeroCache.delete(kHash);
          const buf = Buffer.from(img.data, "base64");
          const verifiedMime = validateImageBytes(buf) || img.mime_type || "image/png";
          return {
            ok: true,
            provider: "gemini",
            model,
            mimeType: verifiedMime,
            image: "data:" + verifiedMime + ";base64," + img.data,
          };
        } catch (err) {
          const msg = String((err && err.message) || "Gemini image error");
          const status = Number(err && err.status) || 0;
          lastError = {
            provider: "gemini",
            model,
            status,
            message: msg,
            quotaZero: /limit:\s*0|free tier/i.test(msg),
            keyInvalid: /API_KEY_INVALID|API key not valid|PERMISSION_DENIED/i.test(msg),
          };
          if (lastError.keyInvalid) break; // Try next API key
          if (lastError.quotaZero) {
            geminiQuotaZeroCache.set(kHash, Date.now() + 5 * 60 * 1000);
            break; // Avoid stalling another 25s+ on a second Free Tier model with the same key
          }
        }
      }
    }
    return { ok: false, error: lastError };
  },
});

// Provider 2: OpenAI Images API (optional fallback when OPENAI_API_KEY is configured with credits)
registerProvider({
  id: "openai",
  supportsEdit: true,
  isConfigured: () => Boolean(sanitizeKey(process.env.OPENAI_API_KEY || process.env.OPEN_API_KEY)) && Date.now() > openaiExhaustedUntil,
  run: async ({ prompt, editImage, aspectRatio }) => {
    const apiKey = sanitizeKey(process.env.OPENAI_API_KEY || process.env.OPEN_API_KEY);
    if (!apiKey) return { ok: false, error: { provider: "openai", message: "OpenAI key not configured" } };
    const size = aspectRatio === "16:9" ? "1536x1024" : aspectRatio === "9:16" ? "1024x1536" : "1024x1024";
    const models = Array.from(new Set([
      sanitizeModel(process.env.OPENAI_IMAGE_MODEL, ""),
      "gpt-image-1",
      ...(editImage ? [] : ["dall-e-3"]),
    ].filter(Boolean)));

    let lastError = null;
    for (const model of models) {
      try {
        let res;
        if (editImage && model === "gpt-image-1") {
          const form = new FormData();
          const bytes = Buffer.from(editImage.data, "base64");
          const ext = editImage.mimeType === "image/png" ? "png" : editImage.mimeType === "image/webp" ? "webp" : "jpg";
          form.append("model", model);
          form.append("prompt", prompt);
          form.append("size", size);
          form.append("image", new Blob([bytes], { type: editImage.mimeType }), "source." + ext);
          res = await fetch("https://api.openai.com/v1/images/edits", {
            method: "POST",
            headers: { Authorization: "Bearer " + apiKey },
            body: form,
            signal: AbortSignal.timeout(35000),
          });
        } else if (!editImage) {
          const payload = model === "dall-e-3"
            ? { model, prompt, n: 1, size: aspectRatio === "16:9" ? "1792x1024" : aspectRatio === "9:16" ? "1024x1792" : "1024x1024", quality: "hd" }
            : { model, prompt, size, quality: "high", output_format: "jpeg" };
          res = await fetch("https://api.openai.com/v1/images/generations", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(35000),
          });
        } else {
          continue;
        }

        const json = await res.json().catch(() => ({}));
        if (!res.ok) {
          const msg = (json && json.error && json.error.message) || ("OpenAI image HTTP " + res.status);
          lastError = { provider: "openai", model, status: res.status, message: msg };
          if (res.status === 401 || res.status === 403 || /credit|billing|quota|insufficient_quota/i.test(msg)) {
            openaiExhaustedUntil = Date.now() + 60 * 60 * 1000;
            break;
          }
          continue;
        }
        const item = json && json.data && json.data[0];
        if (item && typeof item.b64_json === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(item.b64_json)) {
          const buf = Buffer.from(item.b64_json, "base64");
          const mime = validateImageBytes(buf) || (model === "dall-e-3" ? "image/png" : "image/jpeg");
          return {
            ok: true,
            provider: "openai",
            model,
            mimeType: mime,
            image: "data:" + mime + ";base64," + item.b64_json,
          };
        }
        if (item && typeof item.url === "string" && item.url.startsWith("https://")) {
          // Download immediately so the URL never expires inside chat history
          const dl = await fetch(item.url, { signal: AbortSignal.timeout(15000) });
          if (dl.ok) {
            const buf = Buffer.from(await dl.arrayBuffer());
            const mime = validateImageBytes(buf);
            if (mime) {
              return {
                ok: true,
                provider: "openai",
                model,
                mimeType: mime,
                image: "data:" + mime + ";base64," + buf.toString("base64"),
              };
            }
          }
        }
      } catch (err) {
        lastError = { provider: "openai", model, message: (err && err.message) || "OpenAI image request failed" };
      }
    }
    return { ok: false, error: lastError };
  },
});

async function generateOrEditImage(options) {
  const opts = options && typeof options === "object" ? options : {};
  const rawPrompt = typeof opts.prompt === "string" ? opts.prompt.trim().slice(0, 1200) : "";
  if (!rawPrompt) {
    return { ok: false, status: 400, code: "missing_prompt", error: "Please describe the image you want DUM to create or edit." };
  }

  let editImage = null;
  if (opts.image && typeof opts.image === "object") {
    const mime = String(opts.image.mimeType || "").toLowerCase();
    const data = typeof opts.image.data === "string" ? opts.image.data.trim() : "";
    if (!["image/jpeg", "image/png", "image/webp"].includes(mime) || !data || data.length > 5200000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) {
      return { ok: false, status: 400, code: "invalid_image", error: "Uploaded image must be a valid JPEG, PNG, or WEBP file under 4 MB." };
    }
    const checkBuf = Buffer.from(data.slice(0, 64), "base64");
    if (!checkBuf.length) {
      return { ok: false, status: 400, code: "invalid_image", error: "Uploaded image data could not be decoded." };
    }
    editImage = { mimeType: mime, data };
  }

  const enhanced = enhanceImagePrompt(rawPrompt, {
    style: opts.style,
    aspectRatio: opts.aspectRatio,
    isEdit: Boolean(editImage),
  });

  const errors = [];
  for (const provider of providerRegistry) {
    if (!provider.isConfigured()) continue;
    if (editImage && !provider.supportsEdit) continue;
    const res = await provider.run({
      prompt: enhanced.prompt,
      rawPrompt,
      editImage,
      aspectRatio: enhanced.aspectRatio,
      quality: opts.quality,
      highQuality: opts.highQuality,
    });
    if (res && res.ok) {
      return {
        ok: true,
        success: true,
        provider: res.provider,
        model: res.model,
        mimeType: res.mimeType,
        image: res.image,
        prompt: rawPrompt,
        enhancedPrompt: enhanced.prompt,
        style: enhanced.style,
        styleLabel: enhanced.styleLabel,
        aspectRatio: enhanced.aspectRatio,
        mode: editImage ? "edit" : "generate",
      };
    }
    if (res && res.error) errors.push(res.error);
  }

  const geminiQuotaZero = errors.some((e) => e.provider === "gemini" && (e.quotaZero || e.status === 429));
  const noProviders = errors.length === 0 && !providerRegistry.some((p) => p.isConfigured());
  const firstMsg = errors.map((e) => e.provider + " (" + (e.model || "image") + "): " + String(e.message || "").slice(0, 140)).join(" | ");
  if (firstMsg) console.error("DUM image engine failed:", firstMsg);

  if (geminiQuotaZero) {
    return {
      ok: false,
      status: 429,
      code: "paid_key_required",
      error: "High-quality AI image generation/editing (Gemini Nano Banana 3 / Flash Lite Image) requires a billing-enabled Gemini API key (or an active OpenAI Images key with credits). Your current Gemini key is on the Free Tier (0 image requests/day). Select a paid key in Settings → Secrets to enable HD image generation and editing.",
      details: { providersTried: errors.map((e) => ({ provider: e.provider, model: e.model, status: e.status || 0 })) },
    };
  }
  if (noProviders) {
    return {
      ok: false,
      status: 503,
      code: "no_image_provider",
      error: "No image-generation provider is configured on the server. Add a billing-enabled GEMINI_API_KEY (or OPENAI_API_KEY with credits) in Settings → Secrets.",
    };
  }
  return {
    ok: false,
    status: 502,
    code: "provider_unavailable",
    error: (editImage
      ? "Image editing could not be completed by any active AI provider right now. No fake or unrelated image was substituted."
      : "Image generation could not be completed by any active AI provider right now. No watermarked placeholder or unrelated image was substituted."),
    details: { providersTried: errors.map((e) => ({ provider: e.provider, model: e.model, status: e.status || 0 })) },
  };
}

function getImageProviderStatus() {
  return providerRegistry.map((p) => ({
    id: p.id,
    configured: p.isConfigured(),
    supportsEdit: Boolean(p.supportsEdit),
  }));
}

module.exports = {
  registerProvider,
  generateOrEditImage,
  getImageProviderStatus,
};
