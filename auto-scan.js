"use strict";

const autoScanner = require("../lib/auto-scanner");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    return res.status(200).json(Object.assign({ success: true }, autoScanner.getStatus()));
  }

  if (req.method === "POST") {
    const body = req.body || {};
    if (
      body.enabled !== undefined ||
      body.intervalSec !== undefined ||
      body.timeframe !== undefined ||
      Array.isArray(body.pairs)
    ) {
      autoScanner.configure({
        enabled: typeof body.enabled === "boolean" ? body.enabled : undefined,
        intervalSec: body.intervalSec,
        timeframe: body.timeframe,
        pairs: body.pairs
      });
    }

    let scanResult = null;
    const action = String((req.query && req.query.action) || body.action || "").toLowerCase();
    if (action === "scan-next" || action === "scan-now") {
      scanResult = await autoScanner.scanNextNow(body.pair);
    }

    return res.status(200).json(Object.assign({ success: true, scanResult }, autoScanner.getStatus()));
  }

  return res.status(405).json({ error: "Method not allowed" });
};
