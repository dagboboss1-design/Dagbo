"use strict";

const WEIGHTS = Object.freeze({
  impact: 25,
  surprise: 20,
  volatility: 20,
  volume: 15,
  sentiment: 10,
  crossMarket: 10
});

// Only instruments supported by DAGBO's current signal universe are returned.
const ASSETS = Object.freeze([
  "EURUSD", "GBPUSD", "USDJPY", "GBPJPY", "AUDUSD", "USDCHF",
  "XAUUSD", "XAGUSD", "US30", "US100", "US500", "BTCUSD", "ETHUSD"
]);

const CURRENCY_ASSETS = Object.freeze({
  USD: ["EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCHF", "XAUUSD", "XAGUSD", "US30", "US100", "US500", "BTCUSD", "ETHUSD"],
  GBP: ["GBPUSD", "GBPJPY"],
  EUR: ["EURUSD"],
  JPY: ["USDJPY", "GBPJPY"],
  AUD: ["AUDUSD"],
  CHF: ["USDCHF"],
  GLOBAL: ASSETS.slice()
});

function normalizeCurrency(value) {
  const text = String(value || "").trim().toUpperCase();
  if (["UNITED STATES", "UNITED STATES OF AMERICA", "US"].includes(text)) return "USD";
  if (["UNITED KINGDOM", "BRITAIN", "UK"].includes(text)) return "GBP";
  if (["EURO AREA", "EUROZONE", "EU"].includes(text)) return "EUR";
  if (["JAPAN"].includes(text)) return "JPY";
  if (["AUSTRALIA"].includes(text)) return "AUD";
  if (["SWITZERLAND"].includes(text)) return "CHF";
  return text;
}

function mapNewsToAssets(item = {}) {
  const explicit = item.symbols || item.instruments || item.assets || item.symbol;
  if (explicit) {
    const list = Array.isArray(explicit) ? explicit : String(explicit).split(/[,;|\s]+/);
    const normalized = list.map(value => String(value).toUpperCase().replace(/[^A-Z0-9]/g, ""));
    return ASSETS.filter(asset => normalized.includes(asset));
  }

  const currency = normalizeCurrency(item.currency || item.country);
  const mapped = new Set(CURRENCY_ASSETS[currency] || []);
  const text = [item.title, item.description, item.text, item.category].filter(Boolean).join(" ").toLowerCase();

  if (/(bitcoin|btc\b)/i.test(text)) mapped.add("BTCUSD");
  if (/(ethereum|ether|eth\b)/i.test(text)) mapped.add("ETHUSD");
  if (/(gold|bullion|xau)/i.test(text)) mapped.add("XAUUSD");
  if (/(silver|xag)/i.test(text)) mapped.add("XAGUSD");
  if (/(nasdaq|technology stocks|tech stocks)/i.test(text)) mapped.add("US100");
  if (/(s&p\s?500|s&p500|wall street|us equities|equity futures)/i.test(text)) {
    mapped.add("US500");
    mapped.add("US30");
    mapped.add("US100");
  }
  if (/(dow jones|dow futures)/i.test(text)) mapped.add("US30");

  return ASSETS.filter(asset => mapped.has(asset));
}

function inferNewsCurrency(item = {}) {
  if (item.currency || item.country) return normalizeCurrency(item.currency || item.country);
  const text = [item.title, item.description, item.text].filter(Boolean).join(" ").toLowerCase();
  if (/\b(fed|federal reserve|fomc|us treasury|united states|u\.s\. dollar|us dollar)\b/.test(text)) return "USD";
  if (/\b(boe|bank of england|britain|british pound|sterling|uk inflation)\b/.test(text)) return "GBP";
  if (/\b(ecb|european central bank|eurozone|euro area)\b/.test(text)) return "EUR";
  if (/\b(boj|bank of japan|japanese yen|yen intervention)\b/.test(text)) return "JPY";
  if (/\b(rba|reserve bank of australia|australian dollar|aussie)\b/.test(text)) return "AUD";
  if (/\b(snb|swiss national bank|swiss franc)\b/.test(text)) return "CHF";
  if (/\b(war|invasion|geopolitical|sanctions|ceasefire|global crisis)\b/.test(text)) return "GLOBAL";
  return "";
}

function analyzeHeadline(item = {}) {
  const text = [item.title, item.description, item.text, item.category].filter(Boolean).join(" ").toLowerCase();
  const currency = inferNewsCurrency(item);
  const mappedAssets = mapNewsToAssets({
    currency,
    title: item.title,
    description: item.description,
    text: item.text,
    category: item.category
  });
  let eventCategory = "MARKET_NEWS";
  let headlineImpactScore = 55;
  if (/\b(emergency|intervention|surprise rate|unscheduled meeting|rate shock|default|collapse|crash)\b/.test(text)) {
    eventCategory = "MARKET_SHOCK";
    headlineImpactScore = 98;
  } else if (/\b(fomc|fed|ecb|boe|boj|central bank|rate decision|interest rate|policy decision)\b/.test(text)) {
    eventCategory = "CENTRAL_BANK";
    headlineImpactScore = 92;
  } else if (/\b(cpi|inflation|pce|ppi|nonfarm|nfp|payroll|unemployment|jobs report|gdp)\b/.test(text)) {
    eventCategory = "MACRO_DATA";
    headlineImpactScore = 88;
  } else if (/\b(war|invasion|geopolitical|sanctions|ceasefire|tariff|trade war|oil shock)\b/.test(text)) {
    eventCategory = "GEOPOLITICS";
    headlineImpactScore = 84;
  } else if (/\b(gold|silver|bitcoin|ethereum|nasdaq|dow jones|s&p 500)\b/.test(text)) {
    eventCategory = "ASSET_SPECIFIC";
    headlineImpactScore = 72;
  }

  return {
    currency: currency || "UNMAPPED",
    mappedAssets,
    eventCategory,
    headlineImpactScore,
    impactBand: headlineImpactScore >= 90 ? "CRITICAL" : headlineImpactScore >= 80 ? "HIGH" :
      headlineImpactScore >= 70 ? "ELEVATED" : "GENERAL",
    direction: "UNKNOWN",
    spikeStatus: "WAITING_FOR_MARKET_CONFIRMATION",
    scoreType: "HEADLINE_IMPACT_SCORE_NOT_SPIKE_PROBABILITY"
  };
}

function readEvidence(value) {
  if (value === null || value === undefined) return { available: false, score: null, direction: "UNKNOWN", source: null };
  const object = typeof value === "number" ? { score: value } : value;
  const score = Number(object.score);
  const available = object.available !== false && Number.isFinite(score);
  if (!available) return { available: false, score: null, direction: "UNKNOWN", source: object.source || null };
  const direction = String(object.direction || "UNKNOWN").toUpperCase();
  return {
    available: true,
    score: Math.max(0, Math.min(100, score)),
    direction: ["BUY", "BULLISH", "SELL", "BEARISH"].includes(direction) ? direction : "UNKNOWN",
    source: object.source || null
  };
}

function scoreSpike(evidence = {}) {
  const factors = Object.keys(WEIGHTS).map(id => {
    const value = readEvidence(evidence[id]);
    return { id, weight: WEIGHTS[id], ...value };
  });
  const availableWeight = factors.reduce((sum, factor) => sum + (factor.available ? factor.weight : 0), 0);
  const weightedTotal = factors.reduce((sum, factor) => sum + (factor.available ? factor.score * factor.weight : 0), 0);
  const coverage = availableWeight;
  const score = availableWeight ? Math.round(weightedTotal / availableWeight) : null;
  let status = "INSUFFICIENT_EVIDENCE";
  if (coverage >= 40 && score >= 75) status = "HIGH_SPIKE_SETUP";
  else if (coverage >= 40 && score >= 60) status = "ELEVATED_SPIKE_SETUP";
  else if (coverage >= 40) status = "LOW_SPIKE_SETUP";

  let bullish = 0, bearish = 0;
  for (const factor of factors) {
    if (!factor.available || factor.direction === "UNKNOWN") continue;
    if (factor.direction === "BUY" || factor.direction === "BULLISH") bullish += factor.weight;
    if (factor.direction === "SELL" || factor.direction === "BEARISH") bearish += factor.weight;
  }
  const directionalBias = bullish === bearish ? "UNKNOWN" : bullish > bearish ? "BULLISH" : "BEARISH";

  return {
    score,
    scoreType: "EVIDENCE_SCORE_NOT_CALIBRATED_PROBABILITY",
    coveragePct: coverage,
    status,
    directionalBias,
    factors
  };
}

function economicSurprise(actual, forecast, historicalSurpriseStdDev) {
  const hasActual = actual !== null && actual !== undefined && String(actual).trim() !== "";
  const hasForecast = forecast !== null && forecast !== undefined && String(forecast).trim() !== "";
  const hasBaseline = historicalSurpriseStdDev !== null && historicalSurpriseStdDev !== undefined &&
    String(historicalSurpriseStdDev).trim() !== "";
  const a = Number(actual), f = Number(forecast), sd = Number(historicalSurpriseStdDev);
  if (!hasActual || !hasForecast) {
    return { available: false, score: null, direction: "UNKNOWN", reason: "ACTUAL_OR_FORECAST_UNAVAILABLE" };
  }
  if (!hasBaseline || !Number.isFinite(sd) || sd <= 0) {
    return { available: false, score: null, direction: "UNKNOWN", reason: "HISTORICAL_SURPRISE_BASELINE_UNAVAILABLE" };
  }
  if (!Number.isFinite(a) || !Number.isFinite(f)) {
    return { available: false, score: null, direction: "UNKNOWN", reason: "ACTUAL_OR_FORECAST_NOT_NUMERIC" };
  }
  const z = (a - f) / sd;
  return {
    available: true,
    score: Math.min(100, Math.abs(z) * 35),
    direction: z > 0 ? "BULLISH" : z < 0 ? "BEARISH" : "UNKNOWN",
    zScore: Number(z.toFixed(3))
  };
}

module.exports = {
  version: "1.0.0",
  assets: ASSETS.slice(),
  weights: { ...WEIGHTS },
  mapNewsToAssets,
  normalizeCurrency,
  inferNewsCurrency,
  analyzeHeadline,
  scoreSpike,
  economicSurprise
};
