const { Redis } = require("@upstash/redis");

const PAIRS = ["XAUUSD", "GBPUSD", "GBPJPY", "EURUSD"];

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store, max-age=0");
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  if (req.method !== "GET") return res.status(405).json({ success: false, error: "Method not allowed" });
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    return res.status(503).json({ success: false, error: "News intelligence storage is not configured" });
  }
  try {
    const redis = new Redis({
      url: process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.UPSTASH_REDIS_REST_TOKEN
    });
    const pairs = {};
    await Promise.all(PAIRS.map(async pair => {
      const raw = await redis.get("dagbo:news:analysis:latest:" + pair);
      if (!raw) {
        pairs[pair] = { status: "WAITING", reason: "No verified pre-news analysis has been stored for this pair yet." };
        return;
      }
      try {
        const value = typeof raw === "string" ? JSON.parse(raw) : raw;
        const generatedAt = Date.parse(value && value.generatedAt);
        if (!value || !Number.isFinite(generatedAt) || Date.now() - generatedAt > 2 * 60 * 60 * 1000) {
          pairs[pair] = { status: "STALE", reason: "The latest analysis has expired. Waiting for a fresh event scan." };
          return;
        }
        pairs[pair] = value;
      } catch (_) {
        pairs[pair] = { status: "UNAVAILABLE", reason: "Stored analysis could not be validated." };
      }
    }));
    return res.status(200).json({ success: true, generatedAt: new Date().toISOString(), pairs });
  } catch (error) {
    console.error("DAGBO NEWS INTELLIGENCE API:", error.message);
    return res.status(503).json({ success: false, error: "News intelligence is temporarily unavailable" });
  }
};
