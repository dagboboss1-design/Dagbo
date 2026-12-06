const { test, expect } = require("@playwright/test");
const profileModule = require("../strategy-profiles.js");
const profiles = profileModule.DagboStrategyProfiles.getProfiles();
const spike = require("../spike-signal-engine.js");

test("all core DAGBO trading departments are registered", () => {
  const ids = new Set(profiles.map(profile => profile.id));
  for (const id of ["scalping", "day", "swing", "position", "trend-following", "breakout", "hedging", "event"]) {
    expect(ids.has(id), "Missing trading profile: " + id).toBe(true);
  }
});

test("hedging remains a basket profile and is not routed as a directional pair strategy", () => {
  const hedge = profileModule.DagboStrategyProfiles.getProfile("hedging");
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
