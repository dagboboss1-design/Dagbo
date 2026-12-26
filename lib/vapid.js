"use strict";

const crypto = require("crypto");
const webpush = require("web-push");
const { getRedis } = require("./redis");

const REDIS_VAPID_KEY = "dagbo:push:vapid_keys";
let cachedKeys = null;
let inflightLoad = null;

function normalizeSubject(raw) {
  const s = String(raw || "").trim();
  if (/^(mailto:|https:\/\/)/i.test(s)) return s;
  if (s && s.includes("@")) return "mailto:" + s;
  return "mailto:alerts@dagbosignal.app";
}

function decodeBase64Url(str) {
  const clean = String(str || "").trim();
  if (!clean || !/^[A-Za-z0-9_-]+={0,2}$/.test(clean)) return null;
  try {
    return Buffer.from(clean, "base64url");
  } catch (_) {
    return null;
  }
}

function isValidPublicKey(b64) {
  const buf = decodeBase64Url(b64);
  return !!(buf && buf.length === 65 && buf[0] === 0x04);
}

function derivePublicFromPrivate(privB64) {
  const privBuf = decodeBase64Url(privB64);
  if (!privBuf || privBuf.length !== 32) return null;
  try {
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(privBuf);
    const pubBuf = ecdh.getPublicKey();
    if (!pubBuf || pubBuf.length !== 65 || pubBuf[0] !== 0x04) return null;
    return {
      publicKey: pubBuf.toString("base64url"),
      privateKey: privBuf.toString("base64url")
    };
  } catch (_) {
    return null;
  }
}

function validatePair(subject, publicKey, privateKey) {
  if (!isValidPublicKey(publicKey)) return false;
  const derived = derivePublicFromPrivate(privateKey);
  if (!derived) return false;
  try {
    webpush.setVapidDetails(subject, publicKey, privateKey);
    return true;
  } catch (_) {
    return false;
  }
}

function resolveFromEnvSync() {
  if (cachedKeys) return cachedKeys;

  const subject = normalizeSubject(process.env.VAPID_SUBJECT);
  const envPub = String(process.env.VAPID_PUBLIC_KEY || "").trim();
  const envPriv = String(process.env.VAPID_PRIVATE_KEY || "").trim();

  // 1. Exact configured pair
  if (validatePair(subject, envPub, envPriv)) {
    const derived = derivePublicFromPrivate(envPriv);
    if (derived && derived.publicKey === envPub) {
      cachedKeys = { subject, publicKey: envPub, privateKey: envPriv, source: "env" };
      return cachedKeys;
    }
  }

  // 2. Swapped public/private in env
  if (validatePair(subject, envPriv, envPub)) {
    cachedKeys = { subject, publicKey: envPriv, privateKey: envPub, source: "env-swapped" };
    return cachedKeys;
  }

  // 3. Valid private key in env with malformed/truncated public key -> derive matching 65-byte public key
  const fromPriv = derivePublicFromPrivate(envPriv);
  if (fromPriv && validatePair(subject, fromPriv.publicKey, fromPriv.privateKey)) {
    cachedKeys = { subject, publicKey: fromPriv.publicKey, privateKey: fromPriv.privateKey, source: "derived-from-private" };
    return cachedKeys;
  }

  // 4. Private key mistakenly placed into VAPID_PUBLIC_KEY -> derive deterministic matching keypair
  const fromPubAsPriv = derivePublicFromPrivate(envPub);
  if (fromPubAsPriv && validatePair(subject, fromPubAsPriv.publicKey, fromPubAsPriv.privateKey)) {
    cachedKeys = { subject, publicKey: fromPubAsPriv.publicKey, privateKey: fromPubAsPriv.privateKey, source: "derived-from-env-key" };
    return cachedKeys;
  }

  return null;
}

async function resolveVapidKeys() {
  const sync = resolveFromEnvSync();
  if (sync) return sync;

  if (inflightLoad) return inflightLoad;
  inflightLoad = (async () => {
    const subject = normalizeSubject(process.env.VAPID_SUBJECT);
    try {
      if (process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
        const redis = getRedis();
        const stored = await redis.get(REDIS_VAPID_KEY);
        if (stored) {
          const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
          if (parsed && validatePair(subject, parsed.publicKey, parsed.privateKey)) {
            cachedKeys = { subject, publicKey: parsed.publicKey, privateKey: parsed.privateKey, source: "redis" };
            return cachedKeys;
          }
        }
        const generated = webpush.generateVAPIDKeys();
        if (validatePair(subject, generated.publicKey, generated.privateKey)) {
          await redis.set(REDIS_VAPID_KEY, JSON.stringify({ publicKey: generated.publicKey, privateKey: generated.privateKey }));
          cachedKeys = { subject, publicKey: generated.publicKey, privateKey: generated.privateKey, source: "generated-redis" };
          return cachedKeys;
        }
      }
    } catch (_) {}

    const generated = webpush.generateVAPIDKeys();
    validatePair(subject, generated.publicKey, generated.privateKey);
    cachedKeys = { subject, publicKey: generated.publicKey, privateKey: generated.privateKey, source: "generated-memory" };
    return cachedKeys;
  })().finally(() => {
    inflightLoad = null;
  });

  return inflightLoad;
}

async function configureVapid() {
  const keys = await resolveVapidKeys();
  webpush.setVapidDetails(keys.subject, keys.publicKey, keys.privateKey);
  return keys;
}

function getVapidHealth() {
  const sync = resolveFromEnvSync();
  const keys = sync || cachedKeys;
  return {
    ready: !!(keys && validatePair(keys.subject, keys.publicKey, keys.privateKey)),
    source: keys ? keys.source : "pending",
    publicKeyBytes: keys ? decodeBase64Url(keys.publicKey).length : 0
  };
}

module.exports = {
  resolveVapidKeys,
  configureVapid,
  getVapidHealth,
  isValidPublicKey
};
