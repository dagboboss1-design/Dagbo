"use strict";

const TRADE_TIMEFRAMES = Object.freeze({
  "1m": { tf: "1", ms: 60 * 1000 },
  "5m": { tf: "5", ms: 5 * 60 * 1000 },
  "15m": { tf: "15", ms: 15 * 60 * 1000 },
  "30m": { tf: "30", ms: 30 * 60 * 1000 },
  "1h": { tf: "60", ms: 60 * 60 * 1000 },
  "4h": { tf: "240", ms: 4 * 60 * 60 * 1000 },
  "1D": { tf: "1day", ms: 24 * 60 * 60 * 1000 },
  "1W": { tf: "1week", ms: 7 * 24 * 60 * 60 * 1000 }
});

const ALIASES = Object.freeze({
  "1": "1m", "1m": "1m",
  "5": "5m", "5m": "5m",
  "15": "15m", "15m": "15m",
  "30": "30m", "30m": "30m",
  "60": "1h", "1h": "1h",
  "240": "4h", "4h": "4h",
  "1d": "1D", "1day": "1D", "daily": "1D",
  "1w": "1W", "1week": "1W", "weekly": "1W"
});

function normalizeTradeTimeframe(value) {
  if (value === null || value === undefined || String(value).trim() === "") return "15m";
  const key = String(value).trim().toLowerCase();
  return ALIASES[key] || null;
}

module.exports = { TRADE_TIMEFRAMES, normalizeTradeTimeframe };
