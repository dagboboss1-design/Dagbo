"use strict";

// Read-only live-data audit. It never creates, stores, or broadcasts trade signals.
const path = require("node:path");
global.window = global;
require(path.join(__dirname, "..", "strategy-profiles.js"));
const profiles = global.DagboStrategyProfiles.getProfiles();
const confluence = require(path.join(__dirname, "..", "public", "dagbo-confluence.js"));

const BASE = String(process.env.DAGBO_MARKET_DATA_BASE_URL || "https://dagboboss.vercel.app").replace(/\/$/, "");
const TF = {
  "5": { api: "5", label: "5m", ms: 5 * 60_000 },
  "15m": { api: "15", label: "15m", ms: 15 * 60_000 },
  "30m": { api: "30", label: "30m", ms: 30 * 60_000 },
  "1h": { api: "60", label: "1h", ms: 60 * 60_000 },
  "4h": { api: "240", label: "4h", ms: 4 * 60 * 60_000 },
  "1d": { api: "1day", label: "1D", ms: 24 * 60 * 60_000 },
  "1w": { api: "1week", label: "1W", ms: 7 * 24 * 60 * 60_000 }
};
const PROFILE_ENGINE = {
  scalping: "scalp",
  momentum: "scalp",
  "trend-following": "swing",
  "mean-reversion": "day",
  range: "day",
  breakout: "day"
};
const MARKETS = [
  { pair: "EURUSD", asset: "FOREX", throttle: true },
  { pair: "XAUUSD", asset: "METAL", throttle: true },
  { pair: "BTCUSD", asset: "CRYPTO", throttle: false }
];

function canonicalTimeframe(value) {
  const key = String(value || "").toLowerCase();
  if (key === "5" || key === "5m") return "5";
  if (key === "15") return "15m";
  if (key === "30") return "30m";
  if (key === "60") return "1h";
  if (key === "240") return "4h";
  if (key === "1day") return "1d";
  if (key === "1week") return "1w";
  return key;
}
function parseTime(value) {
  const raw = String(value || "");
  return Date.parse(raw.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? "" : "Z"));
}
function normalizeBars(values, duration) {
  return values.map(c => ({
    datetime: c.datetime,
    time: parseTime(c.datetime),
    open: Number(c.open), high: Number(c.high),
    low: Number(c.low), close: Number(c.close),
    volume: c.volume == null ? null : Number(c.volume)
  })).filter(c => Number.isFinite(c.time) &&
    [c.open,c.high,c.low,c.close].every(Number.isFinite) &&
    c.open > 0 && c.high > 0 && c.low > 0 && c.close > 0 &&
    c.high >= Math.max(c.open,c.close,c.low) &&
    c.low <= Math.min(c.open,c.close,c.high) &&
    c.time + duration <= Date.now())
    .sort((a,b) => a.time - b.time);
}
function engineProfile(profile) {
  return PROFILE_ENGINE[profile.id] || profile.id;
}
function delay(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }

async function fetchMarket(pair, timeframe) {
  const frame = TF[timeframe];
  const url = BASE + "/api/market-data?pair=" + encodeURIComponent(pair) + "&tf=" + encodeURIComponent(frame.api);
  const response = await fetch(url, {
    headers: { "Accept": "application/json", "Cache-Control": "no-cache" },
    signal: AbortSignal.timeout(25_000)
  });
  let data;
  try { data = await response.json(); }
  catch (_) { throw new Error(pair + " " + frame.label + ": provider endpoint returned non-JSON HTTP " + response.status); }
  if (!response.ok || data.error || data.stale || !Array.isArray(data.values)) {
    throw new Error(pair + " " + frame.label + ": " + String(data.error || data.message || ("HTTP " + response.status)));
  }
  const candles = normalizeBars(data.values, frame.ms);
  if (candles.length < 60) {
    throw new Error(pair + " " + frame.label + ": only " + candles.length + " valid, closed candles; 60 required");
  }
  return { pair, timeframe, provider: data.provider || "UNSPECIFIED", candles,
    latestCandleAt: new Date(candles[candles.length - 1].time).toISOString() };
}

async function main() {
  if (!profiles.length) throw new Error("No strategy profiles were registered.");
  const profileFrames = new Map();
  const uniqueFrames = new Set();
  for (const profile of profiles) {
    const frames = Array.from(new Set((profile.timeframes || []).map(canonicalTimeframe)));
    if (!frames.length) throw new Error("Strategy has no configured timeframe: " + profile.id);
    for (const frame of frames) {
      if (!TF[frame]) throw new Error("Unsupported timeframe " + frame + " in strategy " + profile.id);
      uniqueFrames.add(frame);
    }
    profileFrames.set(profile.id, frames);
    if (!TF[canonicalTimeframe(profile.primaryTf)]) {
      throw new Error("Unsupported primary timeframe for strategy " + profile.id + ": " + profile.primaryTf);
    }
  }

  const frameOrder = Array.from(uniqueFrames);
  const report = { base: BASE, profiles: profiles.length, timeframes: frameOrder, markets: [], strategyChecks: 0, failures: [] };

  for (const market of MARKETS) {
    const marketReport = { pair: market.pair, asset: market.asset, providerChecks: [], strategyChecks: [] };
    for (let index = 0; index < frameOrder.length; index++) {
      const frame = frameOrder[index];
      try {
        const result = await fetchMarket(market.pair, frame);
        const ageMinutes = Math.round((Date.now() - Date.parse(result.latestCandleAt)) / 60_000);
        marketReport.providerChecks.push({
          timeframe: TF[frame].label, status: "PASS", provider: result.provider,
          closedCandles: result.candles.length, latestCandleAt: result.latestCandleAt,
          latestCandleAgeMinutes: ageMinutes
        });
        for (const profile of profiles) {
          if (!profileFrames.get(profile.id).includes(frame)) continue;
          if (profile.basketMode) {
            marketReport.strategyChecks.push({ profile: profile.id, timeframe: TF[frame].label, status: "BASKET_PROFILE — directional scan intentionally skipped" });
            continue;
          }
          const resultForStyle = confluence.analyze(result.candles, market.pair, engineProfile(profile));
          if (!resultForStyle || typeof resultForStyle.signal !== "string" ||
              !Number.isFinite(Number(resultForStyle.buyScore)) ||
              !Number.isFinite(Number(resultForStyle.sellScore))) {
            throw new Error("Analysis did not return a valid structured result for " + profile.id + " on " + TF[frame].label);
          }
          marketReport.strategyChecks.push({
            profile: profile.id, timeframe: TF[frame].label,
            status: "PASS — analysis evaluated; no trade emitted by this audit"
          });
          report.strategyChecks++;
        }
      } catch (error) {
        const failure = { pair: market.pair, timeframe: TF[frame].label, error: error.message || String(error) };
        marketReport.providerChecks.push({ timeframe: TF[frame].label, status: "FAIL", error: failure.error });
        report.failures.push(failure);
      }
      // Twelve Data's shared server-side quota is seven calls/minute.
      if (market.throttle && index < frameOrder.length - 1) await delay(10_500);
    }
    report.markets.push(marketReport);
  }

  const basketProfiles = profiles.filter(p => p.basketMode).map(p => p.id);
  report.basketProfiles = basketProfiles;
  report.result = report.failures.length ? "FAILED" : "PASSED";
  console.log(JSON.stringify(report, null, 2));
  if (report.failures.length) process.exitCode = 1;
}

main().catch(error => {
  console.error("Live strategy market-data audit failed:", error.stack || error.message || error);
  process.exitCode = 1;
});
