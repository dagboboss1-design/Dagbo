"use strict";

// Single Vercel function router with server-side exception reporting.
let Sentry = null;
try {
  Sentry = require("@sentry/node");
  Sentry.init({
    dsn: process.env.SENTRY_DSN || "https://26cd75b80bc02242934d749dc21f3cc4@o4512550570688512.ingest.us.sentry.io/4512551139082240",
    environment: process.env.VERCEL_ENV || process.env.NODE_ENV || "production",
    sendDefaultPii: false,
    tracesSampleRate: 0
  });
} catch (error) {
  // Monitoring must never prevent API routes from starting.
  console.error("DAGBOBOSS Sentry server SDK could not initialize:", error.message);
}

// Individual handlers remain separate modules so each route keeps its existing
// behaviour without consuming one function slot.
const handlers = {
  "calendar": require("../handlers/calendar"),
  "chart": require("../handlers/chart"),
  "cron-scan": require("../handlers/cron-scan"),
  "cron-signal": require("../handlers/cron-signal"),
  "cron-signals": require("../handlers/cron-signals"),
  "exchange-rate": require("../handlers/exchange-rate"),
  "market-data": require("../handlers/market-data"),
  "news-intelligence": require("../handlers/news-intelligence"),
  "news-monitor": require("../handlers/news-monitor"),
  "news-signal": require("../handlers/news-signal"),
  "news-spikes": require("../handlers/news-spikes"),
  "pair-intelligence": require("../handlers/pair-intelligence"),
  "push": require("../handlers/push"),
  "replay": require("../handlers/replay"),
  "trades": require("../handlers/trades"),
};

module.exports = async function handler(req, res) {
  const raw = req.query && req.query.route;
  const route = String(Array.isArray(raw) ? raw[0] : raw || "").replace(/^\\/+|\\/+$/g, "");
  const target = handlers[route];
  if (!target) {
    res.setHeader("Cache-Control", "no-store");
    return res.status(404).json({ error: "Unknown API route" });
  }
  try {
    return await target(req, res);
  } catch (error) {
    if (Sentry) {
      Sentry.withScope(scope => {
        scope.setTag("api_route", route);
        scope.setTag("runtime", "vercel-serverless");
        Sentry.captureException(error);
      });
      await Sentry.flush(1500);
    }
    throw error;
  }
};
