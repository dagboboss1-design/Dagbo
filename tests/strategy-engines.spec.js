const { test, expect } = require("@playwright/test");
const spike = require("../spike-signal-engine.js");

test("all core DAGBO trading departments are registered", async ({ page }) => {
  await page.goto("/");
  await page.addScriptTag({ url: "/strategy-profiles.js" });
  const ids = await page.evaluate(() => window.DagboStrategyProfiles.getProfiles().map(profile => profile.id));
  for (const id of ["scalping", "day", "swing", "position", "trend-following", "breakout", "hedging", "event"]) {
    expect(ids, "Missing trading profile: " + id).toContain(id);
  }
});

test("hedging remains a basket profile and is not routed as a directional pair strategy", async ({ page }) => {
  await page.goto("/");
  await page.addScriptTag({ url: "/strategy-profiles.js" });
  const hedge = await page.evaluate(() => window.DagboStrategyProfiles.getProfile("hedging"));
  expect(hedge.basketMode).toBe(true);
  expect(hedge.timeframes).toContain("1h");
  expect(hedge.objective).toMatch(/correlated instruments|currency exposure/i);
});

test("the independent spike engine accepts the required short timeframes", () => {
  for (const timeframe of ["1m", "3m", "5m"]) {
    expect(spike.timeframes[timeframe]).toBeTruthy();
  }
});

test("spike engine fails closed when market candles are missing", () => {
  const result = spike.analyze({ symbol: "EURUSD", timeframe: "1m", candles: [] });
  expect(result.status).toBe("NO_TRADE");
  expect(result.trade).toBeNull();
});

test("news event watch does not invent a direction without verified news", () => {
  const result = spike.analyzeNewsEvent({ symbol: "EURUSD", news: [] });
  expect(result.status).toBe("NEWS_WATCH");
  expect(result.direction).toBe("NONE");
  expect(result.marketReactionConfirmed).toBe(false);
});

const hedgeCorrelation = require("../lib/hedge-correlation.js");

test("hedge correlation matches identical return intervals, not just matching end timestamps", () => {
  const start = Date.UTC(2026, 0, 1);
  const full = [];
  for (let i = 0; i < 40; i++) {
    const price = 100 * Math.exp(i * 0.001 + Math.sin(i) * 0.002);
    full.push({ datetime: new Date(start + i * 3600000).toISOString(), close: String(price) });
  }
  const withGap = full.filter((_, index) => index !== 12);
  const a = hedgeCorrelation.returns(full);
  const b = hedgeCorrelation.returns(withGap);
  expect(hedgeCorrelation.correlation(a, b)).toBeCloseTo(1, 10);
});

test("hedge correlation refuses insufficient exact timestamp overlap", () => {
  const start = Date.UTC(2026, 0, 1);
  const a = [], b = [];
  for (let i = 0; i < 20; i++) {
    a.push({ fromTime: start + i * 3600000, toTime: start + (i + 1) * 3600000, value: i / 100 });
    b.push({ fromTime: start + (i + 1) * 3600000, toTime: start + (i + 2) * 3600000, value: i / 100 });
  }
  expect(hedgeCorrelation.correlation(a, b)).toBeNull();
});

const { runIndependentNewsSpikeScan, marketIsOpen } = require("../lib/news-spike-scanner.js");

function fakeRedis() {
  const values = new Map();
  const lists = new Map();
  return {
    values, lists,
    async get(key) { return values.has(key) ? values.get(key) : null; },
    async set(key, value, options) {
      if (options && options.nx && values.has(key)) return null;
      values.set(key, value);
      return "OK";
    },
    async lpush(key, value) {
      const list = lists.get(key) || [];
      list.unshift(value); lists.set(key, list); return list.length;
    },
    async ltrim(key, start, end) {
      const list = lists.get(key) || [];
      lists.set(key, list.slice(start, end + 1)); return "OK";
    },
    async expire() { return 1; }
  };
}

test("independent News Spike scanner rotates through two 5M markets and alerts only on validated spikes", async () => {
  const redis = fakeRedis();
  const scanned = [];
  const alerts = [];
  const now = new Date("2026-12-07T17:00:00.000Z");
  const engine = {
    analyze(input) {
      if (input.symbol === "GBPUSD") return { status: "NO_TRADE", direction: "NONE", reasons: ["INSUFFICIENT_SPIKE_EXPANSION"], trade: null };
      return {
        status: "CONFIRMED_SPIKE", direction: "BUY", score: 86,
        signalId: "EURUSD_BUY_5m_2026-12-07T16:55:00Z", signalType: "TECHNICAL_SPIKE",
        trade: { entry: 1.08, stopLoss: 1.07, tp1: 1.09, tp2: 1.10, tp3: 1.11 }
      };
    }
  };
  const result = await runIndependentNewsSpikeScan({
    redis, engine, now, batchSize: 2, pairs: ["GBPUSD", "EURUSD"],
    fetchCandles: async (pair, interval, size) => { scanned.push({ pair, interval, size }); return [{ close: "1.0" }]; },
    broadcast: async (...args) => alerts.push(args)
  });
  expect(scanned).toEqual([{ pair: "GBPUSD", interval: "5min", size: 100 }, { pair: "EURUSD", interval: "5min", size: 100 }]);
  expect(result.status).toBe("HEALTHY");
  expect(result.scanned).toBe(2);
  expect(result.pairs[0].status).toBe("NO_TRADE");
  expect(result.pairs[1].status).toBe("CONFIRMED_SPIKE");
  expect(alerts).toHaveLength(1);
  expect(alerts[0][0]).toContain("CONFIRMED MARKET SPIKE");
});

test("independent News Spike scanner skips forex requests while the market is closed", async () => {
  const redis = fakeRedis();
  let fetchCount = 0;
  const result = await runIndependentNewsSpikeScan({
    redis, engine: { analyze: () => ({ status: "NO_TRADE" }) },
    now: new Date("2026-12-05T12:00:00.000Z"),
    fetchCandles: async () => { fetchCount++; return []; }
  });
  expect(marketIsOpen(new Date("2026-12-05T12:00:00.000Z"))).toBe(false);
  expect(result.status).toBe("MARKET_CLOSED");
  expect(fetchCount).toBe(0);
});

test("independent News Spike scanner passes only closed candles and real market-status checks to the engine", async () => {
  const redis = fakeRedis();
  const now = new Date("2026-12-07T17:00:00.000Z");
  const candles = Array.from({ length: 100 }, (_, index) => {
    const time = new Date(now.getTime() - (100 - index) * 5 * 60000).toISOString();
    return { datetime: time, open: "100", high: "100.1", low: "99.9", close: "100", volume: "100" };
  });
  let engineInput;
  const engine = {
    analyze(input) {
      engineInput = input;
      return { status: "NO_TRADE", direction: "NONE", reasons: ["NO_DIRECTIONAL_CANDLE"], trade: null };
    }
  };
  const result = await runIndependentNewsSpikeScan({
    redis, engine, now, pairs: ["EURUSD"], batchSize: 1,
    fetchCandles: async () => candles
  });
  expect(engineInput.marketStatus).toBe("OPEN");
  expect(engineInput.dataStatus).toBe("LIVE");
  expect(engineInput.timeframe).toBe("5m");
  expect(engineInput.candles).toHaveLength(100);
  expect(result.pairs[0].status).toBe("NO_TRADE");
  expect(result.pairs[0].trade).toBeNull();
});

const hedgeAssessment = require("../dagbo-hedge-assessment.js");

test("hedging qualifies positive correlation only when leg directions oppose and exposure is controlled", () => {
  expect(hedgeAssessment.assess(0.82, "BUY", "SELL", 0.30).valid).toBe(true);
  expect(hedgeAssessment.assess(0.82, "BUY", "BUY", 0.30).valid).toBe(false);
  expect(hedgeAssessment.assess(0.82, "BUY", "SELL", 0.80).valid).toBe(false);
});

test("hedging qualifies inverse correlation only when leg directions match", () => {
  expect(hedgeAssessment.assess(-0.78, "SELL", "SELL", 0.40).valid).toBe(true);
  expect(hedgeAssessment.assess(-0.78, "BUY", "SELL", 0.40).valid).toBe(false);
});

test("hedging fails closed for missing correlation, unconfirmed legs, and invalid exposure", () => {
  expect(hedgeAssessment.assess(null, "BUY", "SELL", 0.2).status).toBe("NO VALID HEDGE");
  expect(hedgeAssessment.assess(0.9, "WAIT", "SELL", 0.2).valid).toBe(false);
  expect(hedgeAssessment.assess(0.9, "BUY", "SELL", NaN).valid).toBe(false);
  expect(hedgeAssessment.assess(0.9, "BUY", "SELL", null).valid).toBe(false);
  expect(hedgeAssessment.assess(1.2, "BUY", "SELL", 0.2).valid).toBe(false);
});


const { normalizeTradeTimeframe, TRADE_TIMEFRAMES } = require("../lib/trade-timeframes.js");
const { evaluateTradeCandleHits } = require("../lib/trade-monitor.js");

test("Journal timeframe aliases map to the intended monitoring interval", () => {
  expect(normalizeTradeTimeframe("1m")).toBe("1m");
  expect(normalizeTradeTimeframe("5m")).toBe("5m");
  expect(normalizeTradeTimeframe("15m")).toBe("15m");
  expect(normalizeTradeTimeframe("30m")).toBe("30m");
  expect(normalizeTradeTimeframe("1H")).toBe("1h");
  expect(normalizeTradeTimeframe("4H")).toBe("4h");
  expect(normalizeTradeTimeframe("Daily")).toBe("1D");
  expect(normalizeTradeTimeframe("Weekly")).toBe("1W");
  expect(normalizeTradeTimeframe("")).toBe("15m");
  expect(normalizeTradeTimeframe("2h")).toBeNull();
  expect(TRADE_TIMEFRAMES["1m"].tf).toBe("1");
});

test("Journal BUY trade closes as a WIN only when a later candle reaches TP", () => {
  const trade = { direction: "BUY", stopLoss: 95, takeProfit: 110 };
  const result = evaluateTradeCandleHits(trade, [
    { time: 1000, low: 99, high: 104 },
    { time: 2000, low: 98, high: 111 }
  ], 1500);
  expect(result.status).toBe("CLOSED");
  expect(result.result).toBe("WIN");
  expect(result.exit).toBe(110);
  expect(result.closeReason).toBe("TAKE_PROFIT");
});

test("Journal BUY and SELL trades detect stop-loss and take-profit in the correct direction", () => {
  const buyStop = evaluateTradeCandleHits({ direction: "BUY", stopLoss: 95, takeProfit: 110 }, [
    { time: 2000, low: 94, high: 103 }
  ], 1000);
  expect(buyStop.result).toBe("LOSS");
  expect(buyStop.closeReason).toBe("STOP_LOSS");

  const sellTarget = evaluateTradeCandleHits({ direction: "SELL", stopLoss: 105, takeProfit: 90 }, [
    { time: 2000, low: 89, high: 102 }
  ], 1000);
  expect(sellTarget.result).toBe("WIN");
  expect(sellTarget.closeReason).toBe("TAKE_PROFIT");

  const sellStop = evaluateTradeCandleHits({ direction: "SELL", stopLoss: 105, takeProfit: 90 }, [
    { time: 2000, low: 96, high: 106 }
  ], 1000);
  expect(sellStop.result).toBe("LOSS");
  expect(sellStop.closeReason).toBe("STOP_LOSS");
});

test("Journal never guesses when TP and SL occur in the same candle", () => {
  const result = evaluateTradeCandleHits({ direction: "BUY", stopLoss: 95, takeProfit: 110 }, [
    { time: 2000, low: 94, high: 111 }
  ], 1000);
  expect(result.status).toBe("REVIEW");
  expect(result.reason).toBe("BOTH_LEVELS_IN_SAME_CANDLE");
});

test("Journal ignores pre-entry candles and leaves untouched trades OPEN", () => {
  const result = evaluateTradeCandleHits({ direction: "BUY", stopLoss: 95, takeProfit: 110 }, [
    { time: 500, low: 90, high: 115 },
    { time: 2000, low: 98, high: 104 }
  ], 1000);
  expect(result.status).toBe("OPEN");
});

test("Journal TP/SL assessment fails closed on malformed trade data", () => {
  expect(evaluateTradeCandleHits({ direction: "WAIT", stopLoss: 95, takeProfit: 110 }, [], 1000).status).toBe("UNVERIFIABLE");
  expect(evaluateTradeCandleHits({ direction: "BUY", stopLoss: 0, takeProfit: 110 }, [], 1000).status).toBe("UNVERIFIABLE");
});


const aiRouting = require("../lib/ai-routing.js");

test("DUM uses OpenAI as the default assistant and keeps Groq as a fallback", () => {
  expect(aiRouting.chooseAIProvider("assistant")).toBe("openai");
  expect(aiRouting.chooseAIProvider("boss1")).toBe("openai");
  expect(aiRouting.chooseAIProvider("fast")).toBe("openai");
  expect(aiRouting.getAIProviderOrder("openai", {
    openai: true, groq: true, gemini: true, claude: true
  })).toEqual(["openai", "groq", "gemini", "claude"]);
});

test("DUM keeps department-specific first-choice providers and falls back only to configured providers", () => {
  expect(aiRouting.chooseAIProvider("signals")).toBe("claude");
  expect(aiRouting.chooseAIProvider("journal")).toBe("openai");
  expect(aiRouting.chooseAIProvider("news")).toBe("gemini");
  expect(aiRouting.getAIProviderOrder("gemini", {
    openai: true, groq: false, gemini: true, claude: false
  })).toEqual(["gemini", "openai"]);
});

test("DUM provider routing safely returns no providers when none are configured", () => {
  expect(aiRouting.getAIProviderOrder("openai", {
    openai: false, groq: false, gemini: false, claude: false
  })).toEqual([]);
});
