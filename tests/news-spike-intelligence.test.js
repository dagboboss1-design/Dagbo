"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { FACTORS, analyzeNewsSpike } = require("../lib/news-spike-intelligence");

function fullInput(overrides = {}) {
  const factors = {};
  for (const factor of FACTORS) {
    factors[factor.id] = {
      score: 80,
      direction: "BUY",
      evidence: factor.label + " confirms",
      source: "test-feed"
    };
  }
  return {
    pair: "XAUUSD",
    now: Date.parse("2026-11-30T09:00:00Z"),
    event: { name: "US CPI", currency: "USD", impact: "HIGH", releaseTime: "2026-11-30T09:15:00Z" },
    factors,
    ...overrides
  };
}

test("scores seven factors without presenting a probability", () => {
  const result = analyzeNewsSpike(fullInput());
  assert.equal(result.ready, true);
  assert.equal(result.spikeSetupScore, 80);
  assert.equal(result.spikeLevel, "HIGH");
  assert.equal(result.direction, "BUY");
  assert.equal("probability" in result, false);
});

test("keeps spike likelihood score separate from directional agreement", () => {
  const input = fullInput();
  input.factors.fundamentals.direction = "SELL";
  const result = analyzeNewsSpike(input);
  assert.equal(result.spikeSetupScore, 80);
  assert.equal(result.direction, "BUY");
  assert.ok(result.directionAgreement < 100);
});

test("refuses to generate a ready result when data coverage is insufficient", () => {
  const input = fullInput();
  delete input.factors.crossMarket;
  delete input.factors.fundamentals;
  const result = analyzeNewsSpike(input);
  assert.equal(result.ready, false);
  assert.equal(result.status, "INSUFFICIENT_DATA");
  assert.ok(result.warnings.some(x => x.includes("Insufficient validated inputs")));
});

test("does not force a direction when factor votes are tied", () => {
  const input = fullInput();
  input.factors.economicSurprise.direction = "SELL";
  input.factors.volatilityCompression.direction = "SELL";
  input.factors.liquidity.direction = "BUY";
  input.factors.volumeOrderFlow.direction = "BUY";
  const result = analyzeNewsSpike(input);
  assert.equal(result.direction, "WAIT");
});

test("rejects invalid factor scores and requires a valid event timestamp", () => {
  const input = fullInput();
  input.factors.economicSurprise.score = 150;
  input.event.releaseTime = "not-a-date";
  const result = analyzeNewsSpike(input);
  assert.equal(result.ready, false);
  assert.equal(result.spikeSetupScore, 80);
  assert.equal(result.event.releaseTime, null);
});

test("reports the event lifecycle from the supplied clock", () => {
  assert.equal(analyzeNewsSpike(fullInput()).status, "PRE_NEWS");
  const post = fullInput({ now: Date.parse("2026-11-30T09:20:00Z") });
  assert.equal(analyzeNewsSpike(post).status, "POST_RELEASE_MONITORING");
});
