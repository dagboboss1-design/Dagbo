"use strict";

const ROTATION_KEY = "dagbo:news:spike:market-rotation:v1";
const LATEST_KEY = "dagbo:news:spike:market-latest";
const HISTORY_KEY = "dagbo:news:spike:market-history";
const PAIRS = Object.freeze(["GBPUSD", "GBPJPY", "EURUSD", "USDJPY", "AUDUSD", "USDCHF", "XAUUSD"]);

function marketIsOpen(now) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "short", hour: "2-digit",
    minute: "2-digit", hourCycle: "h23"
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map(part => [part.type, part.value]));
  const day = ({ Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 })[values.weekday];
  const minute = Number(values.hour) * 60 + Number(values.minute);
  if (day === 6 || day === 0 && minute < 17 * 60 || day === 5 && minute >= 17 * 60) return false;
  return true;
}

function decimalsFor(pair) {
  if (pair === "XAUUSD") return 2;
  if (pair.endsWith("JPY")) return 3;
  return 5;
}

async function runIndependentNewsSpikeScan(options) {
  const now = options && options.now instanceof Date ? options.now : new Date();
  const redis = options && options.redis;
  const fetchCandles = options && options.fetchCandles;
  const engine = options && options.engine;
  const broadcast = options && options.broadcast;
  const pairs = Array.isArray(options && options.pairs) && options.pairs.length
    ? options.pairs.slice() : PAIRS.slice();
  const batchSize = Math.max(1, Math.min(3, Number(options && options.batchSize) || 2));

  if (!redis || typeof redis.get !== "function" || typeof redis.set !== "function" ||
      typeof redis.lpush !== "function" || typeof redis.ltrim !== "function" ||
      typeof fetchCandles !== "function" || !engine || typeof engine.analyze !== "function") {
    return { status: "DEGRADED", scanned: 0, errors: ["SCANNER_DEPENDENCIES_UNAVAILABLE"] };
  }
  if (!marketIsOpen(now)) {
    const closed = { status: "MARKET_CLOSED", scanned: 0, checkedAt: now.toISOString(), pairs: [] };
    await redis.set(LATEST_KEY, JSON.stringify(closed), { ex: 60 * 60 * 24 });
    return closed;
  }

  let cursor = Number(await redis.get(ROTATION_KEY));
  if (!Number.isInteger(cursor) || cursor < 0) cursor = 0;
  const selected = [];
  for (let i = 0; i < Math.min(batchSize, pairs.length); i++) selected.push(pairs[(cursor + i) % pairs.length]);
  await redis.set(ROTATION_KEY, String((cursor + selected.length) % pairs.length), { ex: 60 * 60 * 24 * 30 });

  const results = [];
  const errors = [];
  const notificationErrors = [];
  for (const pair of selected) {
    try {
      const received = await fetchCandles(pair, "5min", 100);
      const candles = (Array.isArray(received) ? received : []).filter(candle => {
        const raw = String(candle.datetime || candle.time || "");
        const parsed = Date.parse(raw.replace(" ", "T") + (raw.includes("Z") || /[+-]\d\d:\d\d$/.test(raw) ? "" : "Z"));
        return Number.isFinite(parsed) && parsed + 5 * 60 * 1000 <= now.getTime();
      });
      const analysis = engine.analyze({
        symbol: pair,
        timeframe: "5m",
        candleDurationMs: 5 * 60 * 1000,
        marketStatus: "OPEN",
        dataStatus: "LIVE",
        candles,
        instrument: { decimals: decimalsFor(pair) }
      }, { now: now.getTime() });

      const record = {
        pair,
        status: analysis.status || "NO_TRADE",
        direction: analysis.direction || "NONE",
        score: Number.isFinite(analysis.score) ? analysis.score : null,
        scoreType: "EVIDENCE_SCORE_NOT_CALIBRATED_PROBABILITY",
        reason: analysis.reason || (Array.isArray(analysis.reasons) ? analysis.reasons.join(", ") : null),
        reasons: Array.isArray(analysis.reasons) ? analysis.reasons : [],
        evidence: analysis.evidence || null,
        trade: analysis.trade || null,
        signalId: analysis.signalId || null,
        signalType: analysis.signalType || null,
        candleTime: analysis.candleTime || null,
        expiresAt: analysis.expiresAt ? new Date(analysis.expiresAt).toISOString() : null,
        provider: "Twelve Data",
        timeframe: "5m",
        checkedAt: now.toISOString()
      };
      results.push(record);

      if (record.signalId && ["CONFIRMED_SPIKE", "POTENTIAL_SPIKE"].includes(record.status)) {
        const dedupe = "dagbo:news:spike:market-alert:" + record.signalId;
        const claimed = await redis.set(dedupe, "PENDING", { nx: true, ex: 5 * 60 });
        if (claimed === "OK") {
          await redis.lpush("dagbo:news:spike:market-signals", JSON.stringify(record));
          await redis.ltrim("dagbo:news:spike:market-signals", 0, 99);
          if (typeof broadcast === "function") {
            try {
              await broadcast(
                record.status === "CONFIRMED_SPIKE" ? "⚡ CONFIRMED MARKET SPIKE" : "📈 POTENTIAL MARKET SPIKE",
                pair + " · " + record.direction + " · " + record.score + "/100 evidence score · 5M. " +
                  "Entry " + record.trade.entry + ", SL " + record.trade.stopLoss +
                  ", TP1 " + record.trade.tp1 + ", TP2 " + record.trade.tp2 +
                  ", TP3 " + record.trade.tp3 + ". This is a technical spike, not a calibrated probability.",
                "market-spike-" + record.signalId, "/news.html"
              );
              await redis.set(dedupe, "SENT", { ex: 60 * 60 * 24 });
            } catch (notificationError) {
              notificationErrors.push({ pair, error: String(notificationError.message || notificationError) });
              await redis.set(dedupe, "FAILED", { ex: 5 * 60 });
            }
          } else {
            notificationErrors.push({ pair, error: "PUSH_BROADCAST_UNAVAILABLE" });
            await redis.set(dedupe, "FAILED", { ex: 5 * 60 });
          }
        }
      }
    } catch (error) {
      const failure = { pair, error: String(error && error.message || error) };
      errors.push(failure);
      results.push({
        pair, status: "DATA_UNAVAILABLE", direction: "NONE",
        reason: failure.error, checkedAt: now.toISOString()
      });
    }
  }

  const summary = {
    status: results.length && errors.length === 0 ? "HEALTHY" : "DEGRADED",
    scanned: results.filter(item => item.status !== "DATA_UNAVAILABLE").length,
    unavailable: errors.length,
    checkedAt: now.toISOString(),
    pairs: results,
    errors,
    notificationErrors
  };
  await redis.set(LATEST_KEY, JSON.stringify(summary), { ex: 60 * 60 * 24 });
  await redis.lpush(HISTORY_KEY, JSON.stringify(summary));
  await redis.ltrim(HISTORY_KEY, 0, 199);
  await redis.expire(HISTORY_KEY, 60 * 60 * 24 * 30);
  return summary;
}

module.exports = {
  runIndependentNewsSpikeScan,
  marketIsOpen,
  decimalsFor,
  PAIRS: PAIRS.slice(),
  LATEST_KEY,
  HISTORY_KEY,
  ROTATION_KEY
};
