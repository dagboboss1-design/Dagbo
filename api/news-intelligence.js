const { Redis } = require("@upstash/redis");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET") return res.status(405).json({ error: "GET required" });

  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    return res.status(503).json({ success: false, error: "News intelligence storage is not configured" });
  }

  try {
    const redis = new Redis({ url, token });
    const raw = await redis.get("dagbo:news:intelligence:latest");
    const report = raw ? (typeof raw === "string" ? JSON.parse(raw) : raw) : null;
    if (!report || !Array.isArray(report.snapshots)) {
      return res.status(200).json({ success: true, available: false, report: null });
    }
    const snapshots = report.snapshots.filter(item =>
      item && item.expiresAt && Date.now() < new Date(item.expiresAt).getTime()
    );
    return res.status(200).json({
      success: true,
      available: snapshots.length > 0,
      report: snapshots.length ? { ...report, snapshots } : null
    });
  } catch (error) {
    console.error("DAGBO news intelligence read error:", error.message);
    return res.status(502).json({ success: false, error: "Could not load the latest news intelligence" });
  }
};
