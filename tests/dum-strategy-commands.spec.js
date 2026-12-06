const { test, expect } = require("@playwright/test");
const engine = require("../public/dagbo-confluence.js");

function candles(count, options) {
  const opts = options || {};
  return Array.from({ length: count }, (_, i) => {
    const close = 100 + i * 0.1;
    return {
      datetime: new Date(Date.UTC(2026, 0, 1) + i * 900000).toISOString(),
      open: close - 0.04, high: close + 0.08, low: close - 0.08,
      close, volume: opts.noVolume ? 0 : 100 + (i % 7) * 5
    };
  });
}

test("DUM Trend command runs the dedicated Trend detector and returns a fail-closed result", () => {
  const result = engine.analyzeStrategy(candles(100), "XAUUSD", "trend");
  expect(result.strategy).toBe("TREND");
  expect(["SETUP_FOUND", "NO_TRADE"]).toContain(result.status);
  expect(result.direction === "WAIT" ? result.entry : Number.isFinite(result.entry)).toBeTruthy();
  if (result.direction === "WAIT") {
    expect(result.signal).toBe("NO TRADE");
    expect(result.entry).toBeNull();
    expect(result.stopLoss).toBeNull();
  }
});

test("DUM SMC command detects a confirmed bullish BOS plus FVG from closed candles", () => {
  const bars = candles(100);
  const prior = bars[bars.length - 2];
  const twoBack = bars[bars.length - 3];
  bars[bars.length - 1] = {
    datetime: new Date(Date.parse(prior.datetime) + 900000).toISOString(),
    open: prior.high + 0.01,
    low: twoBack.high + 0.02,
    high: prior.high + 0.35,
    close: prior.high + 0.25,
    volume: 150
  };
  const result = engine.analyzeStrategy(bars, "XAUUSD", "smc");
  expect(result.strategy).toBe("SMC");
  expect(result.direction).toBe("BUY");
  expect(result.status).toBe("SETUP_FOUND");
  expect(result.metrics.bos).toBe("BUY");
  expect(result.metrics.fvg).toBe("BUY");
  expect(result.entry).toBe(bars[bars.length - 1].close);
});

test("DUM VWAP command refuses to fabricate VWAP when provider volume is absent", () => {
  const result = engine.analyzeStrategy(candles(100, { noVolume: true }), "EURUSD", "vwap");
  expect(result.strategy).toBe("VWAP");
  expect(result.status).toBe("UNAVAILABLE_DATA");
  expect(result.direction).toBe("WAIT");
  expect(result.entry).toBeUndefined();
  expect(result.reasons.join(" ")).toMatch(/volume/i);
});

test("DUM VWAP strategy confirms a real bullish volume-weighted reclaim", () => {
  const bars = Array.from({ length: 100 }, (_, i) => ({
    datetime: new Date(Date.UTC(2026, 0, 1) + i * 900000).toISOString(),
    open: 100, high: 100.1, low: 99.9, close: 100, volume: 100
  }));
  bars[99] = {
    datetime: new Date(Date.parse(bars[98].datetime) + 900000).toISOString(),
    open: 100.1, high: 101, low: 100, close: 100.9, volume: 10000
  };
  const result = engine.analyzeStrategy(bars, "XAUUSD", "vwap");
  expect(result.strategy).toBe("VWAP");
  expect(result.status).toBe("SETUP_FOUND");
  expect(result.direction).toBe("BUY");
  expect(result.metrics.vwap).toBeLessThan(result.entry);
  expect(Number.isFinite(result.stopLoss)).toBe(true);
});

test("DUM strategy runner fails closed on insufficient candles and unsupported strategies", () => {
  const short = engine.analyzeStrategy(candles(20), "GBPJPY", "trend");
  expect(short.status).toBe("INSUFFICIENT_DATA");
  expect(short.signal).toBe("NO TRADE");
  const unknown = engine.analyzeStrategy(candles(100), "GBPJPY", "random");
  expect(unknown.status).toBe("UNSUPPORTED");
  expect(unknown.signal).toBe("NO TRADE");
});
