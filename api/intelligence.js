"use strict";

// Keep the legacy public API URLs stable while Vercel deploys these read-only
// intelligence endpoints as one Serverless Function.
const handlers = {
  calendar: require("../lib/api-intelligence/calendar"),
  "news-intelligence": require("../lib/api-intelligence/news-intelligence"),
  "news-signal": require("../lib/api-intelligence/news-signal"),
  "news-spikes": require("../lib/api-intelligence/news-spikes"),
  "pair-intelligence": require("../lib/api-intelligence/pair-intelligence")
};

module.exports = async function handler(req, res) {
  const key = String((req.query && req.query.handler) || "");
  const target = handlers[key];
  if (!target) {
    return res.status(404).json({ success: false, error: "Unknown intelligence endpoint" });
  }
  return target(req, res);
};
