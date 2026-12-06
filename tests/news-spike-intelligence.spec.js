const { test } = require("@playwright/test");
const { expect } = require("@playwright/test");
const engine = require("../lib/news-spike-intelligence");

test("news intelligence maps currencies independently of trading styles", () => {
  expect(engine.mapNewsToAssets({ currency: "GBP" })).toEqual(["GBPUSD", "GBPJPY"]);
  expect(engine.mapNewsToAssets({ currency: "JPY" })).toEqual(["USDJPY", "GBPJPY"]);
  expect(engine.mapNewsToAssets({ currency: "USD" })).toContain("XAUUSD");
});

test("explicit asset tags are restricted to supported DAGBO instruments", () => {
  expect(engine.mapNewsToAssets({ symbols: ["XAU/USD", "UNKNOWN", "BTCUSD"] }))
    .toEqual(["XAUUSD", "BTCUSD"]);
});

test("headline intelligence detects metal, index and crypto exposure", () => {
  const assets = engine.mapNewsToAssets({ title: "Gold and Bitcoin rally as Nasdaq futures rise" });
  expect(assets).toContain("XAUUSD");
  expect(assets).toContain("BTCUSD");
  expect(assets).toContain("US100");
});

test("missing evidence is excluded instead of counted as zero or invented", () => {
  const result = engine.scoreSpike({ impact: 90, volatility: null, sentiment: { available: false } });
  expect(result.coveragePct).toBe(25);
  expect(result.score).toBe(90);
  expect(result.status).toBe("INSUFFICIENT_EVIDENCE");
  expect(result.scoreType).toBe("EVIDENCE_SCORE_NOT_CALIBRATED_PROBABILITY");
});

test("high setup requires both strong score and sufficient evidence coverage", () => {
  const result = engine.scoreSpike({
    impact: 100,
    surprise: 90,
    volatility: 85,
    volume: 80,
    sentiment: null,
    crossMarket: null
  });
  expect(result.status).toBe("HIGH_SPIKE_SETUP");
  expect(result.coveragePct).toBe(80);
});

test("economic surprise refuses to estimate without a historical baseline", () => {
  expect(engine.economicSurprise(3.2, 2.5, null).available).toBe(false);
  expect(engine.economicSurprise(3.2, 2.5, 0.2).direction).toBe("BULLISH");
});

test("economic surprise does not treat blank actual or forecast as numeric zero", () => {
  expect(engine.economicSurprise("", "2.5", 0.2).available).toBe(false);
  expect(engine.economicSurprise("3.2", "", 0.2).available).toBe(false);
});

test("headline classification maps central-bank news to affected assets without inventing direction", () => {
  const result = engine.analyzeHeadline({ title: "Federal Reserve signals surprise interest rate decision" });
  expect(result.currency).toBe("USD");
  expect(result.mappedAssets).toContain("XAUUSD");
  expect(result.mappedAssets).toContain("US100");
  expect(result.eventCategory).toBe("CENTRAL_BANK");
  expect(result.headlineImpactScore).toBeGreaterThanOrEqual(90);
  expect(result.direction).toBe("UNKNOWN");
  expect(result.spikeStatus).toBe("WAITING_FOR_MARKET_CONFIRMATION");
});

test("AUD and CHF news map to their own supported forex pairs", () => {
  expect(engine.analyzeHeadline({ title: "RBA policy decision", currency: "AUD" }).mappedAssets)
    .toEqual(["AUDUSD"]);
  expect(engine.analyzeHeadline({ title: "SNB policy decision", currency: "CHF" }).mappedAssets)
    .toEqual(["USDCHF"]);
});

test("headline impact score is explicitly not a spike probability", () => {
  const result = engine.analyzeHeadline({ title: "Gold and Bitcoin market update" });
  expect(result.scoreType).toBe("HEADLINE_IMPACT_SCORE_NOT_SPIKE_PROBABILITY");
  expect(result.direction).toBe("UNKNOWN");
});

test("USD event mapping excludes non-USD GBPJPY while global events include it", () => {
  expect(engine.mapNewsToAssets({ currency: "USD" })).not.toContain("GBPJPY");
  expect(engine.mapNewsToAssets({ currency: "GLOBAL" })).toContain("GBPJPY");
});
