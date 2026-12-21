"use strict";

let UpstashRedis = null;
try {
  ({ Redis: UpstashRedis } = require("@upstash/redis"));
} catch (error) {
  console.warn("DAGBO @upstash/redis unavailable, using in-memory store:", error.message);
}

// Shared in-memory Redis mock for environments without Upstash credentials.
const kvStore = new Map();
const setStore = new Map();
const listStore = new Map();

function isExpired(entry) {
  return Boolean(entry && entry.expiresAt !== null && Date.now() >= entry.expiresAt);
}

function readEntry(key) {
  const entry = kvStore.get(key);
  if (!entry) return null;
  if (isExpired(entry)) {
    kvStore.delete(key);
    return null;
  }
  return entry;
}

const memoryRedis = {
  async get(key) {
    const entry = readEntry(key);
    return entry ? entry.value : null;
  },
  async set(key, value, opts) {
    const options = opts || {};
    if (options.nx && readEntry(key) !== null) {
      return null;
    }
    const ex = Number(options.ex);
    const expiresAt = Number.isFinite(ex) && ex > 0 ? Date.now() + ex * 1000 : null;
    kvStore.set(key, { value: value, expiresAt: expiresAt });
    return "OK";
  },
  async del(key) {
    const existed = kvStore.delete(key) || setStore.delete(key) || listStore.delete(key);
    return existed ? 1 : 0;
  },
  async expire(key, seconds) {
    const ex = Number(seconds);
    const expiresAt = Number.isFinite(ex) && ex > 0 ? Date.now() + ex * 1000 : null;
    const entry = readEntry(key);
    if (entry) {
      entry.expiresAt = expiresAt;
      return 1;
    }
    if (listStore.has(key) || setStore.has(key)) {
      return 1;
    }
    return 0;
  },
  async incr(key) {
    const entry = readEntry(key);
    const current = entry ? Number(entry.value) || 0 : 0;
    const next = current + 1;
    kvStore.set(key, { value: String(next), expiresAt: entry ? entry.expiresAt : null });
    return next;
  },
  async sadd(key, member) {
    if (!setStore.has(key)) setStore.set(key, new Set());
    const set = setStore.get(key);
    const before = set.size;
    set.add(String(member));
    return set.size > before ? 1 : 0;
  },
  async srem(key, member) {
    const set = setStore.get(key);
    if (!set) return 0;
    return set.delete(String(member)) ? 1 : 0;
  },
  async sismember(key, member) {
    const set = setStore.get(key);
    return set && set.has(String(member)) ? 1 : 0;
  },
  async smembers(key) {
    const set = setStore.get(key);
    return set ? Array.from(set) : [];
  },
  async lpush(key, value) {
    if (!listStore.has(key)) listStore.set(key, []);
    const list = listStore.get(key);
    list.unshift(value);
    return list.length;
  },
  async lrange(key, start, stop) {
    const list = listStore.get(key) || [];
    const end = stop < 0 ? list.length + stop + 1 : stop + 1;
    return list.slice(start, end);
  },
  async ltrim(key, start, stop) {
    const list = listStore.get(key) || [];
    const end = stop < 0 ? list.length + stop + 1 : stop + 1;
    listStore.set(key, list.slice(start, end));
    return "OK";
  },
  async eval(script, keys, args) {
    const k = Array.isArray(keys) ? keys[0] : null;
    const a = Array.isArray(args) ? args : [];
    const src = String(script || "");
    if (src.includes("INCR") && k) {
      const count = await memoryRedis.incr(k);
      if (count === 1) {
        const ttl = src.includes("ARGV[1]") ? Number(a[0]) : 60;
        await memoryRedis.expire(k, Number.isFinite(ttl) ? ttl : 60);
      }
      return count;
    }
    if (src.includes("expire") && k) {
      const current = await memoryRedis.get(k);
      if (current === a[0]) {
        await memoryRedis.expire(k, Number(a[1]));
        return 1;
      }
      return 0;
    }
    if (src.includes("del") && k) {
      const current = await memoryRedis.get(k);
      if (current === a[0]) {
        await memoryRedis.del(k);
        return 1;
      }
      return 0;
    }
    return 0;
  }
};

let realClient = null;

function hasUpstashConfig() {
  return Boolean(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN);
}

function getRedis() {
  if (UpstashRedis && hasUpstashConfig()) {
    if (!realClient) {
      realClient = new UpstashRedis({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN
      });
    }
    return realClient;
  }
  return memoryRedis;
}

module.exports = { getRedis, hasUpstashConfig, memoryRedis };
