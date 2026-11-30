"use strict";

// DAGBO NEWS SPIKE: seven-factor, evidence-gated research scoring.
// These are setup/evidence scores, never calibrated probabilities.
const FACTORS = Object.freeze([
  { id: "economicSurprise", label: "Economic surprise", weight: 20 },
  { id: "volatilityCompression", label: "Volatility compression", weight: 15 },
  { id: "liquidity", label: "Liquidity conditions", weight: 15 },
  { id: "volumeOrderFlow", label: "Volume / order flow", weight: 15 },
  { id: "crossMarket", label: "Cross-market confirmation", weight: 15 },
  { id: "sessionVolatility", label: "Session volatility", weight: 10 },
  { id: "fundamentals", label: "Fundamental context", weight: 10 }
]);
const DIRECTIONS = new Set(["BUY", "SELL", "WAIT"]);

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}
function normalizeFactor(input, definition) {
  if (!input || typeof input !== "object") return null;
  const score = finite(input.score);
  if (score === null || score < 0 || score > 100) return null;
  const direction = DIRECTIONS.has(String(input.direction || "WAIT").toUpperCase())
    ? String(input.direction || "WAIT").toUpperCase() : "WAIT";
  return {
    id: definition.id,
    label: definition.label,
    score,
    direction,
    available: input.available !== false,
    evidence: String(input.evidence || "").trim().slice(0, 240),
    source: String(input.source || "").trim().slice(0, 80),
    observedAt: input.observedAt ? String(input.observedAt) : null
  };
}

function analyzeNewsSpike(input = {}) {
  const event = input.event && typeof input.event === "object" ? input.event : null;
  const pair = String(input.pair || "").toUpperCase();
  const factors = FACTORS.map(def => normalizeFactor(input.factors && input.factors[def.id], def))
    .filter(Boolean).filter(f => f.available);
  const totalWeight = factors.reduce((sum, factor) => {
    const def = FACTORS.find(item => item.id === factor.id);
    return sum + (def ? def.weight : 0);
  }, 0);
  const coverage = Math.round(totalWeight / 100 * 100);
  const weightedScore = totalWeight
    ? Math.round(factors.reduce((sum, factor) => {
        const def = FACTORS.find(item => item.id === factor.id);
        return sum + factor.score * def.weight;
      }, 0) / totalWeight)
    : null;

  const directional = factors.filter(f => f.direction !== "WAIT");
  const buyWeight = directional.filter(f => f.direction === "BUY")
    .reduce((sum, f) => sum + FACTORS.find(x => x.id === f.id).weight, 0);
  const sellWeight = directional.filter(f => f.direction === "SELL")
    .reduce((sum, f) => sum + FACTORS.find(x => x.id === f.id).weight, 0);
  const directionTotal = buyWeight + sellWeight;
  const direction = !directionTotal || buyWeight === sellWeight ? "WAIT"
    : buyWeight > sellWeight ? "BUY" : "SELL";
  const directionAgreement = directionTotal
    ? Math.round(Math.max(buyWeight, sellWeight) / directionTotal * 100) : 0;

  const missingFactors = FACTORS.filter(def => !factors.some(f => f.id === def.id)).map(f => f.id);
  const dataReady = Boolean(pair && event && event.name && event.releaseTime &&
    factors.length >= 5 && coverage >= 70);
  const eventTime = event && Date.parse(event.releaseTime);
  const eventValid = Number.isFinite(eventTime);
  const now = finite(input.now) ?? Date.now();
  const minutesToRelease = eventValid ? (eventTime - now) / 60000 : null;

  let status = "INSUFFICIENT_DATA";
  if (dataReady && eventValid) {
    if (minutesToRelease > 60) status = "PREPARATION";
    else if (minutesToRelease > 0) status = "PRE_NEWS";
    else if (minutesToRelease >= -30) status = "POST_RELEASE_MONITORING";
    else status = "POST_EVENT_REVIEW";
  }
  const spikeLevel = weightedScore === null ? "UNAVAILABLE"
    : weightedScore >= 75 ? "HIGH" : weightedScore >= 60 ? "ELEVATED"
    : weightedScore >= 40 ? "WATCH" : "LOW";

  return {
    ready: dataReady && eventValid,
    pair,
    event: event ? {
      name: String(event.name || "").slice(0, 120),
      currency: String(event.currency || "").toUpperCase(),
      impact: String(event.impact || "UNKNOWN").toUpperCase(),
      releaseTime: eventValid ? new Date(eventTime).toISOString() : null
    } : null,
    status,
    spikeSetupScore: weightedScore,
    spikeLevel,
    // Deliberately no probability field: this score is not statistically calibrated.
    direction,
    directionAgreement,
    coverage,
    availableFactors: factors.length,
    missingFactors,
    factors,
    evidence: factors.filter(f => f.evidence).map(f => ({
      factor: f.label, detail: f.evidence, source: f.source || null
    })),
    warnings: [
      ...(coverage < 100 ? ["Some analysis factors are unavailable; score is based only on available evidence."] : []),
      ...(direction === "WAIT" ? ["Directional evidence is mixed or insufficient."] : []),
      ...(!dataReady ? ["Insufficient validated inputs; do not treat this as a prediction."] : []),
      ...(!eventValid ? ["A valid event release time is required."] : [])
    ],
    disclaimer: "Research setup score, not a calibrated probability or guaranteed price forecast. Confirm actual release data, spread, liquidity and price reaction independently."
  };
}

module.exports = { FACTORS, analyzeNewsSpike };
