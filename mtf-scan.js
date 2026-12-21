"use strict";

const confluence = require("../public/dagbo-confluence.js");
const { getLiveCandles, getLiveQuote, normalizePair } = require("./live-market-feed");

function num(v) {
  const x = Number(v);
  return Number.isFinite(x) ? x : null;
}

function pairDecimals(pair) {
  if (/JPY$/.test(pair)) return 3;
  if (/^(XAUUSD|GOLD)$/.test(pair)) return 2;
  if (/^(XAGUSD|SILVER)$/.test(pair)) return 3;
  if (/^(BTC|ETH|US30|US100|NAS100|US500)/.test(pair)) return 2;
  return 5;
}

function roundPrice(pair, value) {
  const d = pairDecimals(pair);
  return Number(Number(value).toFixed(d));
}

function calcEmaSeries(values, period) {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out = [values[0]];
  for (let i = 1; i < values.length; i++) {
    out.push(values[i] * k + out[i - 1] * (1 - k));
  }
  return out;
}

function calcVwapSeries(candles) {
  let cumPV = 0;
  let cumV = 0;
  return candles.map(function (c) {
    const tp = (c.high + c.low + c.close) / 3;
    const v = c.volume > 0 ? c.volume : 1;
    cumPV += tp * v;
    cumV += v;
    return cumV > 0 ? cumPV / cumV : tp;
  });
}

function calcRsiSeries(closes, period) {
  const p = period || 14;
  if (!closes.length) return [];
  const out = [50];
  let avgGain = 0, avgLoss = 0;
  for (let i = 1; i < closes.length; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    if (i <= p) {
      avgGain += g / p;
      avgLoss += l / p;
      const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
      out.push(avgLoss === 0 ? (avgGain > 0 ? 100 : 50) : 100 - 100 / (1 + rs));
    } else {
      avgGain = (avgGain * (p - 1) + g) / p;
      avgLoss = (avgLoss * (p - 1) + l) / p;
      const rs = avgLoss === 0 ? 100 : avgGain / avgLoss;
      out.push(avgLoss === 0 ? (avgGain > 0 ? 100 : 50) : 100 - 100 / (1 + rs));
    }
  }
  return out;
}

function calcBollingerSeries(closes, period, mult) {
  const p = period || 20;
  const k = mult || 2;
  const upper = [], mid = [], lower = [];
  for (let i = 0; i < closes.length; i++) {
    const start = Math.max(0, i - p + 1);
    const win = closes.slice(start, i + 1);
    const m = win.reduce(function (s, x) { return s + x; }, 0) / win.length;
    const variance = win.reduce(function (s, x) { return s + (x - m) * (x - m); }, 0) / win.length;
    const sd = Math.sqrt(variance);
    mid.push(m);
    upper.push(m + k * sd);
    lower.push(m - k * sd);
  }
  return { upper, mid, lower };
}

function calcMacdSeries(closes) {
  const ema12 = calcEmaSeries(closes, 12);
  const ema26 = calcEmaSeries(closes, 26);
  const macdLine = closes.map(function (_, i) { return (ema12[i] || 0) - (ema26[i] || 0); });
  const signalLine = calcEmaSeries(macdLine, 9);
  const hist = macdLine.map(function (v, i) { return v - (signalLine[i] || 0); });
  return { macd: macdLine, signal: signalLine, hist };
}

function detectCandlePattern(recent) {
  if (!Array.isArray(recent) || recent.length < 3) {
    return { name: "No confirmed candle pattern", direction: "WAIT", confirmed: false };
  }
  const c2 = recent[recent.length - 3];
  const c1 = recent[recent.length - 2];
  const c0 = recent[recent.length - 1];
  const b0 = Math.abs(c0.close - c0.open);
  const b1 = Math.abs(c1.close - c1.open);
  const b2 = Math.abs(c2.close - c2.open);
  const upperWick0 = c0.high - Math.max(c0.open, c0.close);
  const lowerWick0 = Math.min(c0.open, c0.close) - c0.low;

  if (c0.close > c0.open && c1.close < c1.open && c0.open <= c1.close && c0.close >= c1.open && b0 > b1 * 0.9) {
    return { name: "Bullish Engulfing", direction: "BUY", confirmed: true };
  }
  if (c0.close < c0.open && c1.close > c1.open && c0.open >= c1.close && c0.close <= c1.open && b0 > b1 * 0.9) {
    return { name: "Bearish Engulfing", direction: "SELL", confirmed: true };
  }
  if (lowerWick0 >= Math.max(b0 * 2, (c0.high - c0.low) * 0.55) && upperWick0 <= b0 * 0.85 && c0.close >= c0.open) {
    return { name: "Bullish Pin Bar / Hammer", direction: "BUY", confirmed: true };
  }
  if (upperWick0 >= Math.max(b0 * 2, (c0.high - c0.low) * 0.55) && lowerWick0 <= b0 * 0.85 && c0.close <= c0.open) {
    return { name: "Bearish Shooting Star", direction: "SELL", confirmed: true };
  }
  if (c2.close < c2.open && b2 > b1 * 1.3 && c0.close > c0.open && c0.close > (c2.open + c2.close) / 2) {
    return { name: "Morning Star Reversal", direction: "BUY", confirmed: true };
  }
  if (c2.close > c2.open && b2 > b1 * 1.3 && c0.close < c0.open && c0.close < (c2.open + c2.close) / 2) {
    return { name: "Evening Star Reversal", direction: "SELL", confirmed: true };
  }
  if (c1.high < c2.high && c1.low > c2.low) {
    if (c0.close > c2.high) return { name: "Bullish Inside Bar Breakout", direction: "BUY", confirmed: true };
    if (c0.close < c2.low) return { name: "Bearish Inside Bar Breakdown", direction: "SELL", confirmed: true };
  }
  return { name: "No confirmed candle pattern", direction: "WAIT", confirmed: false };
}

const STYLE_ALIASES = [
  [/\b(all[\s_-]*(?:analysis[\s_-]*)?styles?|all[\s_-]*strateg(?:y|ies)|every[\s_-]*style|full[\s_-]*styles?)\b/i, "ALL"],
  [/\b(auto|best[\s_-]*fit|smart[\s_-]*auto)\b/i, "AUTO"],
  [/\b(chart[\s_-]*patterns?|patterns?|head\s*(?:and|&)\s*shoulders|double\s*(?:top|bottom)|triangle|wedge|bull\s*flag|bear\s*flag|engulfing|pin\s*bar|hammer|shooting\s*star)\b/i, "Chart Pattern"],
  [/\b(smc|smart\s*money|ict|order\s*block|fvg|fair\s*value|supply\s*(?:and|&)\s*demand)\b/i, "SMC"],
  [/\bvwap\b/i, "VWAP"],
  [/\b(mean[\s_-]*reversion|reversion|fade|overbought|oversold|bollinger)\b/i, "Mean Reversion"],
  [/\b(trend[\s_-]*following|trend)\b/i, "Trend"],
  [/\b(liquidity|sweep|stop\s*hunt|bsl|ssl)\b/i, "Liquidity"],
  [/\b(break[\s_-]*out)\b/i, "Breakout"],
  [/\b(momentum|impulse|macd|rsi)\b/i, "Momentum"],
  [/\b(range[\s_-]*trading|range|consolidation|sideways)\b/i, "Range Trading"],
  [/\b(contrarian|counter[\s_-]*trend|reversal)\b/i, "Contrarian"],
  [/\b(scalp|scalping)\b/i, "Scalping"],
  [/\b(day[\s_-]*trading|intraday)\b/i, "Day Trading"],
  [/\b(swing[\s_-]*trading|swing)\b/i, "Swing"],
  [/\bh4\b/i, "H4"],
  [/\b(position[\s_-]*trading|position|macro)\b/i, "Position"],
  [/\b(price[\s_-]*action|candlestick|candles|support\s*(?:and|&)\s*resistance|s\/r)\b/i, "Price Action"]
];

function normalizeAnalysisStyle(rawStyle) {
  const s = String(rawStyle || "").trim();
  if (!s) return null;
  for (let i = 0; i < STYLE_ALIASES.length; i++) {
    if (STYLE_ALIASES[i][0].test(s)) return STYLE_ALIASES[i][1];
  }
  return s;
}

function confluenceProfileForStyle(style) {
  if (style === "Scalping" || style === "Momentum") return "scalp";
  if (style === "Swing" || style === "H4" || style === "Position" || style === "Trend") return "swing";
  return "intraday";
}

function groupsForStyle(style) {
  switch (style) {
    case "Trend":
      return ["Trend", "Momentum"];
    case "VWAP":
      return ["Momentum", "Volatility", "Volume"];
    case "Liquidity":
    case "SMC":
      return ["Market structure", "Chart pattern"];
    case "Chart Pattern":
    case "Price Action":
      return ["Chart pattern", "Market structure", "Trend"];
    case "Breakout":
      return ["Market structure", "Volatility", "Trend", "Chart pattern"];
    case "Momentum":
      return ["Momentum", "Volume", "Trend"];
    case "Mean Reversion":
    case "Range Trading":
    case "Contrarian":
      return ["Volatility", "Momentum", "Chart pattern"];
    default:
      return ["Trend", "Momentum", "Volatility", "Volume", "Chart pattern", "Market structure"];
  }
}

function detectStructure(candles, pair, requestedStyle) {
  if (!Array.isArray(candles) || !candles.length) {
    throw new Error("No valid candles available for " + (pair || "symbol"));
  }
  const n = candles.length;
  const recent = candles.slice(-Math.min(70, n));
  const len = recent.length;
  const closes = recent.map(function (c) { return c.close; });
  const ema20 = calcEmaSeries(closes, 20);
  const ema50 = calcEmaSeries(closes, 50);
  const vwap = calcVwapSeries(recent);
  const rsiSeries = calcRsiSeries(closes, 14);
  const bb = calcBollingerSeries(closes, 20, 2);
  const macdData = calcMacdSeries(closes);

  let atr = 0;
  for (let i = Math.max(1, len - 14); i < len; i++) {
    atr += Math.max(
      recent[i].high - recent[i].low,
      Math.abs(recent[i].high - recent[i - 1].close),
      Math.abs(recent[i].low - recent[i - 1].close)
    );
  }
  atr = atr / Math.max(1, Math.min(14, len - 1));

  // Swing highs & lows
  const swings = [];
  const radius = len >= 30 ? 3 : 2;
  for (let i = radius; i < len - radius; i++) {
    let isH = true, isL = true;
    for (let j = i - radius; j <= i + radius; j++) {
      if (j === i) continue;
      if (recent[j].high >= recent[i].high) isH = false;
      if (recent[j].low <= recent[i].low) isL = false;
    }
    if (isH) swings.push({ idx: i, type: "H", price: recent[i].high, time: recent[i].datetime });
    if (isL) swings.push({ idx: i, type: "L", price: recent[i].low, time: recent[i].datetime });
  }

  const last = recent[len - 1];
  const prev = recent[Math.max(0, len - 2)];
  const prevEma20 = ema20[len - 1] || last.close;
  const prevEma50 = ema50[len - 1] || last.close;
  const lastVwap = vwap[len - 1] || last.close;
  const lastRsi = rsiSeries[len - 1] || 50;
  const bbUpperNow = bb.upper[len - 1] || last.close;
  const bbMidNow = bb.mid[len - 1] || last.close;
  const bbLowerNow = bb.lower[len - 1] || last.close;
  const macdNow = macdData.macd[len - 1] || 0;
  const macdPrev = macdData.macd[Math.max(0, len - 2)] || 0;
  const macdHistNow = macdData.hist[len - 1] || 0;
  const macdState = macdHistNow > 0 && macdNow >= macdPrev ? "Bullish +" : macdHistNow < 0 && macdNow <= macdPrev ? "Bearish -" : "Neutral";

  const chartPatternObj = len >= 20 ? confluence.patternScan(recent, closes) : { direction: "WAIT", name: "No confirmed chart pattern", confirmed: false };
  const candlePatternObj = detectCandlePattern(recent);

  const swingHighs = swings.filter(function (s) { return s.type === "H"; });
  const swingLows = swings.filter(function (s) { return s.type === "L"; });
  const keyHigh = swingHighs.length ? swingHighs[swingHighs.length - 1] : { idx: Math.max(0, len - 5), price: Math.max.apply(null, recent.slice(-15).map(function (c) { return c.high; })) };
  const keyLow = swingLows.length ? swingLows[swingLows.length - 1] : { idx: Math.max(0, len - 5), price: Math.min.apply(null, recent.slice(-15).map(function (c) { return c.low; })) };

  // Detect BOS / CHoCH
  let bos = null;
  let choch = null;
  const bullishTrend = prevEma20 >= prevEma50 && last.close >= prevEma20;
  const bearishTrend = prevEma20 < prevEma50 && last.close < prevEma20;

  if (swingHighs.length >= 2) {
    const prevH = swingHighs[swingHighs.length - 2];
    const breakBar = recent.findIndex(function (c, idx) { return idx > prevH.idx && c.close > prevH.price; });
    if (breakBar > -1) {
      if (bearishTrend) choch = { label: "Bullish CHoCH", price: roundPrice(pair, prevH.price), idx: breakBar, fromIdx: prevH.idx, dir: "BUY" };
      else bos = { label: "Bullish BOS", price: roundPrice(pair, prevH.price), idx: breakBar, fromIdx: prevH.idx, dir: "BUY" };
    }
  }
  if (swingLows.length >= 2) {
    const prevL = swingLows[swingLows.length - 2];
    const breakBar = recent.findIndex(function (c, idx) { return idx > prevL.idx && c.close < prevL.price; });
    if (breakBar > -1) {
      if (bullishTrend) choch = { label: "Bearish CHoCH", price: roundPrice(pair, prevL.price), idx: breakBar, fromIdx: prevL.idx, dir: "SELL" };
      else if (!bos) bos = { label: "Bearish BOS", price: roundPrice(pair, prevL.price), idx: breakBar, fromIdx: prevL.idx, dir: "SELL" };
    }
  }
  if (!bos && !choch) {
    if (last.close > keyHigh.price * 0.999) bos = { label: "Bullish BOS", price: roundPrice(pair, keyHigh.price), idx: len - 2, fromIdx: keyHigh.idx, dir: "BUY" };
    else if (last.close < keyLow.price * 1.001) bos = { label: "Bearish BOS", price: roundPrice(pair, keyLow.price), idx: len - 2, fromIdx: keyLow.idx, dir: "SELL" };
  }

  // Order Block (last opposite candle before strongest displacement)
  let orderBlock = null;
  const lookStart = Math.max(2, len - 28);
  let bestImpulse = 0;
  for (let i = lookStart; i < len - 1; i++) {
    const bar = recent[i];
    const next = recent[i + 1];
    const bodyMove = Math.abs(next.close - next.open);
    if (next.close > next.open && bar.close < bar.open && bodyMove > bestImpulse) {
      bestImpulse = bodyMove;
      orderBlock = { type: "Bullish OB", high: roundPrice(pair, bar.high), low: roundPrice(pair, bar.low), startIdx: i };
    } else if (next.close < next.open && bar.close > bar.open && bodyMove > bestImpulse) {
      bestImpulse = bodyMove;
      orderBlock = { type: "Bearish OB", high: roundPrice(pair, bar.high), low: roundPrice(pair, bar.low), startIdx: i };
    }
  }

  // Fair Value Gap (FVG)
  let fvg = null;
  for (let i = len - 1; i >= Math.max(2, len - 22); i--) {
    const c1 = recent[i - 2], c3 = recent[i];
    if (c3.low > c1.high) {
      fvg = { type: "Bullish FVG", high: roundPrice(pair, c3.low), low: roundPrice(pair, c1.high), startIdx: i - 2 };
      break;
    }
    if (c3.high < c1.low) {
      fvg = { type: "Bearish FVG", high: roundPrice(pair, c1.low), low: roundPrice(pair, c3.high), startIdx: i - 2 };
      break;
    }
  }

  // Liquidity zones & Support/Resistance bounds
  const lookbackBars = recent.slice(-Math.min(25, len));
  const prior20 = recent.slice(-Math.min(21, len), -1);
  const priorHi = prior20.length ? Math.max.apply(null, prior20.map(function (c) { return c.high; })) : last.high;
  const priorLo = prior20.length ? Math.min.apply(null, prior20.map(function (c) { return c.low; })) : last.low;
  const rangeHigh = roundPrice(pair, Math.max.apply(null, lookbackBars.map(function (c) { return c.high; })));
  const rangeLow = roundPrice(pair, Math.min.apply(null, lookbackBars.map(function (c) { return c.low; })));
  const liquidity = {
    buyside: rangeHigh,
    sellside: rangeLow
  };
  const resistanceLevel = roundPrice(pair, priorHi);
  const supportLevel = roundPrice(pair, priorLo);

  const sweptHigh = prev.high >= rangeHigh * 0.9995 && last.close < prev.high;
  const sweptLow = prev.low <= rangeLow * 1.0005 && last.close > prev.low;
  const isBreakoutBar = last.close > priorHi || last.close < priorLo;
  const isBandExtreme = last.close <= bbLowerNow || last.close >= bbUpperNow || lastRsi <= 34 || lastRsi >= 66;
  const emaGap = Math.abs(prevEma20 - prevEma50);

  // Genuine Best-Fit Strategy Selection (never blindly force SMC!)
  let style = normalizeAnalysisStyle(requestedStyle);
  if (!style || style === "ALL" || style === "AUTO") {
    if (chartPatternObj.confirmed) {
      style = "Chart Pattern";
    } else if (isBreakoutBar && Math.abs(last.close - last.open) > atr * 0.35) {
      style = "Breakout";
    } else if (candlePatternObj.confirmed && (last.low <= supportLevel + atr * 0.5 || last.high >= resistanceLevel - atr * 0.5)) {
      style = "Price Action";
    } else if (isBandExtreme && emaGap <= atr * 0.65) {
      style = "Mean Reversion";
    } else if (emaGap > atr * 0.55 && ((prevEma20 > prevEma50 && macdHistNow > 0) || (prevEma20 < prevEma50 && macdHistNow < 0))) {
      style = "Trend";
    } else if (Math.abs(last.close - lastVwap) <= atr * 0.4) {
      style = "VWAP";
    } else if (sweptHigh || sweptLow) {
      style = "Liquidity";
    } else if (orderBlock && fvg && (bos || choch)) {
      style = "SMC";
    } else if (lastRsi >= 58 || lastRsi <= 42) {
      style = "Momentum";
    } else {
      style = "Price Action";
    }
  }

  // Base directional scoring
  let direction = "WAIT";
  let scoreBuy = 0, scoreSell = 0;
  if (last.close > prevEma20) scoreBuy += 1; else scoreSell += 1;
  if (prevEma20 > prevEma50) scoreBuy += 1; else scoreSell += 1;
  if (last.close > lastVwap) scoreBuy += 1; else scoreSell += 1;
  if (bos && bos.dir === "BUY") scoreBuy += 2;
  if (bos && bos.dir === "SELL") scoreSell += 2;
  if (choch && choch.dir === "BUY") scoreBuy += 1;
  if (choch && choch.dir === "SELL") scoreSell += 1;
  if (chartPatternObj.confirmed && chartPatternObj.direction === "BUY") scoreBuy += 2;
  if (chartPatternObj.confirmed && chartPatternObj.direction === "SELL") scoreSell += 2;
  if (candlePatternObj.confirmed && candlePatternObj.direction === "BUY") scoreBuy += 1;
  if (candlePatternObj.confirmed && candlePatternObj.direction === "SELL") scoreSell += 1;

  const engine = recent.length >= 30
    ? confluence.analyze(recent, pair, confluenceProfileForStyle(style), { enabledGroups: groupsForStyle(style) })
    : null;

  const evidence = [];
  let styleConfidence = null;

  if (style === "VWAP") {
    const dist = last.close - lastVwap;
    const prevDist = prev.close - (vwap[Math.max(0, len - 2)] || lastVwap);
    if (dist > 0 && (prevDist <= 0 || last.close > prevEma20)) {
      direction = "BUY";
      evidence.push("Price holding/reclaiming above VWAP (" + roundPrice(pair, lastVwap) + ")");
    } else if (dist < 0 && (prevDist >= 0 || last.close < prevEma20)) {
      direction = "SELL";
      evidence.push("Price rejecting below VWAP (" + roundPrice(pair, lastVwap) + ")");
    } else {
      direction = "WAIT";
      evidence.push("Price balanced near VWAP (" + roundPrice(pair, lastVwap) + ") awaiting reclaim/rejection");
    }
    styleConfidence = Math.min(89, 60 + Math.round(Math.min(25, (Math.abs(dist) / Math.max(atr, 1e-6)) * 12)));
  } else if (style === "Trend" || style === "Swing" || style === "H4" || style === "Position") {
    const trendSpread = prevEma20 - prevEma50;
    if (trendSpread > atr * 0.12 && last.close >= prevEma20 * 0.998) {
      direction = "BUY";
      evidence.push("EMA 20 (" + roundPrice(pair, prevEma20) + ") above EMA 50 (" + roundPrice(pair, prevEma50) + ") · MACD " + macdState);
    } else if (trendSpread < -atr * 0.12 && last.close <= prevEma20 * 1.002) {
      direction = "SELL";
      evidence.push("EMA 20 (" + roundPrice(pair, prevEma20) + ") below EMA 50 (" + roundPrice(pair, prevEma50) + ") · MACD " + macdState);
    } else {
      direction = "WAIT";
      evidence.push("EMA 20 and EMA 50 are flat/mixed — awaiting clear directional separation");
    }
    styleConfidence = Math.min(90, 58 + Math.round(Math.min(28, (Math.abs(trendSpread) / Math.max(atr, 1e-6)) * 16)));
  } else if (style === "Liquidity") {
    if (sweptLow || (choch && choch.dir === "BUY") || (last.close - rangeLow < rangeHigh - last.close && last.close > last.open)) {
      direction = "BUY";
      evidence.push("Sell-side liquidity (SSL " + rangeLow + ") reaction / sweep toward BSL " + rangeHigh);
    } else if (sweptHigh || (choch && choch.dir === "SELL") || (rangeHigh - last.close < last.close - rangeLow && last.close < last.open)) {
      direction = "SELL";
      evidence.push("Buy-side liquidity (BSL " + rangeHigh + ") reaction / sweep toward SSL " + rangeLow);
    } else {
      direction = "WAIT";
      evidence.push("Price sitting mid-range between SSL " + rangeLow + " and BSL " + rangeHigh);
    }
  } else if (style === "Breakout") {
    if (last.close > priorHi || (last.close > priorHi - atr * 0.25 && last.close > last.open && last.close > prevEma20)) {
      direction = "BUY";
      evidence.push("Bullish expansion breaking above resistance " + resistanceLevel);
    } else if (last.close < priorLo || (last.close < priorLo + atr * 0.25 && last.close < last.open && last.close < prevEma20)) {
      direction = "SELL";
      evidence.push("Bearish expansion breaking below support " + supportLevel);
    } else {
      direction = "WAIT";
      evidence.push("Consolidating inside " + supportLevel + " – " + resistanceLevel + " awaiting confirmed breakout close");
    }
  } else if (style === "Mean Reversion" || style === "Range Trading" || style === "Contrarian") {
    const mid = (rangeHigh + rangeLow) / 2;
    if (lastRsi <= 38 || last.close <= bbLowerNow || (last.close < lastVwap - atr * 0.7 && last.close <= rangeLow + (rangeHigh - rangeLow) * 0.28)) {
      direction = "BUY";
      evidence.push("Stretched near lower Bollinger (" + roundPrice(pair, bbLowerNow) + ") / RSI " + Math.round(lastRsi) + " — reversion toward " + roundPrice(pair, mid));
    } else if (lastRsi >= 62 || last.close >= bbUpperNow || (last.close > lastVwap + atr * 0.7 && last.close >= rangeHigh - (rangeHigh - rangeLow) * 0.28)) {
      direction = "SELL";
      evidence.push("Stretched near upper Bollinger (" + roundPrice(pair, bbUpperNow) + ") / RSI " + Math.round(lastRsi) + " — reversion toward " + roundPrice(pair, mid));
    } else {
      direction = "WAIT";
      evidence.push("Inside Bollinger equilibrium (" + roundPrice(pair, bbLowerNow) + " – " + roundPrice(pair, bbUpperNow) + ", RSI " + Math.round(lastRsi) + ") — wait for band extreme");
    }
  } else if (style === "Momentum" || style === "Scalping") {
    if (lastRsi >= 54 && last.close > prevEma20 && last.close >= prev.close) {
      direction = "BUY";
      evidence.push("Bullish momentum active (RSI " + Math.round(lastRsi) + ", MACD " + macdState + ", close above EMA 20)");
    } else if (lastRsi <= 46 && last.close < prevEma20 && last.close <= prev.close) {
      direction = "SELL";
      evidence.push("Bearish momentum active (RSI " + Math.round(lastRsi) + ", MACD " + macdState + ", close below EMA 20)");
    } else {
      direction = "WAIT";
      evidence.push("Momentum neutral (RSI " + Math.round(lastRsi) + ") — wait for impulse candle");
    }
  } else if (style === "Chart Pattern" || style === "Price Action") {
    if (chartPatternObj.confirmed) {
      direction = chartPatternObj.direction;
      evidence.push("Chart Pattern: " + chartPatternObj.name);
    }
    if (candlePatternObj.confirmed) {
      if (direction === "WAIT") direction = candlePatternObj.direction;
      evidence.push("Candle Pattern: " + candlePatternObj.name);
    }
    if (direction === "WAIT") {
      if (last.close > prevEma20 && last.close > resistanceLevel - atr * 0.45 && last.close > last.open) {
        direction = "BUY";
        evidence.push("Bullish Price Action pressing resistance " + resistanceLevel + " above EMA 20");
      } else if (last.close < prevEma20 && last.close < supportLevel + atr * 0.45 && last.close < last.open) {
        direction = "SELL";
        evidence.push("Bearish Price Action pressing support " + supportLevel + " below EMA 20");
      } else if (scoreBuy >= scoreSell + 2) {
        direction = "BUY";
      } else if (scoreSell >= scoreBuy + 2) {
        direction = "SELL";
      }
    }
    evidence.push("S/R Range: Support " + supportLevel + " · Resistance " + resistanceLevel);
    if (chartPatternObj.confirmed) styleConfidence = 78;
    else if (candlePatternObj.confirmed) styleConfidence = 72;
  } else {
    // SMC / Day Trading
    if (scoreBuy >= scoreSell + 2) direction = "BUY";
    else if (scoreSell >= scoreBuy + 2) direction = "SELL";
    if (engine && (engine.direction === "BUY" || engine.direction === "SELL")) {
      direction = engine.direction;
    }
    if (bos) evidence.push(bos.label + " @ " + bos.price);
    if (choch) evidence.push(choch.label + " @ " + choch.price);
    if (orderBlock) evidence.push(orderBlock.type + " " + orderBlock.low + "–" + orderBlock.high);
    if (fvg) evidence.push(fvg.type + " " + fvg.low + "–" + fvg.high);
  }

  if (chartPatternObj.confirmed && !evidence.some(function (e) { return e.indexOf(chartPatternObj.name) >= 0; })) {
    evidence.push("Pattern: " + chartPatternObj.name);
  }
  if (candlePatternObj.confirmed && !evidence.some(function (e) { return e.indexOf(candlePatternObj.name) >= 0; })) {
    evidence.push("Candle: " + candlePatternObj.name);
  }

  if (engine && Array.isArray(engine.evidence) && engine.evidence.length) {
    engine.evidence.slice(0, 3).forEach(function (item) {
      if (evidence.indexOf(item) < 0) evidence.push(item);
    });
  }

  const isBuy = direction === "BUY";
  const isSell = direction === "SELL";
  const slMult = style === "Scalping" ? 1.1 : style === "Swing" || style === "Position" ? 2.0 : 1.4;
  const riskDist = Math.max(atr * slMult, last.close * 0.001);
  const entry = roundPrice(pair, last.close);
  const sl = isBuy ? roundPrice(pair, entry - riskDist) : isSell ? roundPrice(pair, entry + riskDist) : null;
  const tp1 = isBuy ? roundPrice(pair, entry + riskDist * 1.5) : isSell ? roundPrice(pair, entry - riskDist * 1.5) : null;
  const tp2 = isBuy ? roundPrice(pair, entry + riskDist * 2.5) : isSell ? roundPrice(pair, entry - riskDist * 2.5) : null;
  const tp3 = isBuy ? roundPrice(pair, entry + riskDist * 3.8) : isSell ? roundPrice(pair, entry - riskDist * 3.8) : null;
  const invalidation = isBuy ? roundPrice(pair, Math.min(keyLow.price, sl || entry)) : isSell ? roundPrice(pair, Math.max(keyHigh.price, sl || entry)) : null;

  const rawEngineConf = engine && Number(engine.confidence) > 0 ? Number(engine.confidence) : 0;
  const fallbackConf = direction === "WAIT"
    ? Math.max(42, Math.min(58, 46 + Math.abs(scoreBuy - scoreSell) * 3))
    : Math.min(88, 62 + Math.abs(scoreBuy - scoreSell) * 6);

  return {
    candles: recent,
    ema20: ema20.map(function (v) { return roundPrice(pair, v); }),
    ema50: ema50.map(function (v) { return roundPrice(pair, v); }),
    vwap: vwap.map(function (v) { return roundPrice(pair, v); }),
    bbUpper: bb.upper.map(function (v) { return roundPrice(pair, v); }),
    bbMid: bb.mid.map(function (v) { return roundPrice(pair, v); }),
    bbLower: bb.lower.map(function (v) { return roundPrice(pair, v); }),
    rsi: Math.round(lastRsi * 10) / 10,
    macdState,
    atr: roundPrice(pair, atr),
    rangeHigh,
    rangeLow,
    supportLevel,
    resistanceLevel,
    chartPattern: chartPatternObj.name,
    chartPatternConfirmed: chartPatternObj.confirmed,
    candlePattern: candlePatternObj.name,
    candlePatternConfirmed: candlePatternObj.confirmed,
    direction,
    style,
    confidence: styleConfidence || rawEngineConf || fallbackConf,
    bos,
    choch,
    orderBlock,
    fvg,
    liquidity,
    entry,
    sl,
    tp1,
    tp2,
    tp3,
    invalidation,
    evidence,
    lastClose: entry,
    lastTime: last.datetime
  };
}

const MTF_CHAIN = [
  { key: "1month", label: "Monthly (1M)", short: "1M" },
  { key: "1week", label: "Weekly (1W)", short: "1W" },
  { key: "1day", label: "Daily (1D)", short: "1D" },
  { key: "240", label: "4 Hour (4H)", short: "4H" },
  { key: "60", label: "1 Hour (1H)", short: "1H" },
  { key: "15", label: "15 Minute (15M)", short: "15M" }
];

const FRAME_MS_MAP = {
  "1": 60000,
  "5": 300000,
  "15": 900000,
  "30": 1800000,
  "60": 3600000,
  "240": 14400000,
  "1day": 86400000,
  "D": 86400000,
  "1week": 604800000,
  "W": 604800000,
  "1month": 2592000000,
  "M": 2592000000
};

const TF_META_MAP = {
  "1": { short: "1m", label: "1 Minute (1m)" },
  "5": { short: "5m", label: "5 Minute (5m)" },
  "15": { short: "15m", label: "15 Minute (15m)" },
  "30": { short: "30m", label: "30 Minute (30m)" },
  "60": { short: "1h", label: "1 Hour (1h)" },
  "240": { short: "4h", label: "4 Hour (4h)" },
  "1day": { short: "1D", label: "Daily (1D)" },
  "1week": { short: "1W", label: "Weekly (1W)" },
  "1month": { short: "1M", label: "Monthly (1M)" }
};

function normalizeScanTf(rawTf) {
  const s = String(rawTf || "15").trim().toLowerCase();
  if (s === "1" || s === "1m" || s === "1min") return "1";
  if (s === "5" || s === "5m" || s === "5min") return "5";
  if (s === "15" || s === "15m" || s === "15min") return "15";
  if (s === "30" || s === "30m" || s === "30min") return "30";
  if (s === "60" || s === "1h" || s === "60m" || s === "1hour") return "60";
  if (s === "240" || s === "4h" || s === "240m" || s === "4hour") return "240";
  if (s === "d" || s === "1d" || s === "daily" || s === "1day") return "1day";
  if (s === "w" || s === "1w" || s === "weekly" || s === "1week") return "1week";
  if (s === "mo" || s === "1mo" || s === "monthly" || s === "1month") return "1month";
  return "15";
}

function parseFeedCandles(values, tfKey) {
  const frameMs = FRAME_MS_MAP[tfKey] || 900000;
  const now = Date.now();
  const validRows = (Array.isArray(values) ? values : []).map(function (c) {
    const raw = String(c.datetime || "");
    const stamp = Date.parse(raw.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? "" : "Z"));
    return {
      datetime: c.datetime,
      stamp,
      open: num(c.open),
      high: num(c.high),
      low: num(c.low),
      close: num(c.close),
      volume: num(c.volume || 0)
    };
  }).filter(function (c) {
    return Number.isFinite(c.stamp) &&
      [c.open, c.high, c.low, c.close].every(function (v) { return v !== null; });
  }).sort(function (a, b) { return a.stamp - b.stamp; });

  const closedRows = validRows.filter(function (c) { return c.stamp + frameMs <= now; });
  return closedRows.length >= 10 ? closedRows : validRows;
}

async function scanTopDown(rawPair, requestedStyle) {
  const pair = normalizePair(rawPair || "XAUUSD");
  const normalizedStyle = normalizeAnalysisStyle(requestedStyle);
  const liveQuote = await getLiveQuote(pair, { autoScan: false }).catch(function () { return null; });

  const frameResults = await Promise.all(MTF_CHAIN.map(async function (frame) {
    try {
      const feed = await getLiveCandles(pair, frame.key, 80, { autoScan: false });
      const parsed = parseFeedCandles(feed.values, frame.key);
      if (!parsed.length) {
        throw new Error("No valid candles returned for " + frame.label);
      }

      const analysis = detectStructure(parsed, pair, normalizedStyle);
      return {
        timeframeKey: frame.key,
        timeframeLabel: frame.label,
        timeframeShort: frame.short,
        provider: feed.provider,
        liveData: true,
        analysis
      };
    } catch (error) {
      return {
        timeframeKey: frame.key,
        timeframeLabel: frame.label,
        timeframeShort: frame.short,
        provider: null,
        liveData: false,
        error: error.message,
        analysis: null
      };
    }
  }));

  const validFrames = frameResults.filter(function (f) { return f.liveData && f.analysis; });
  const buys = validFrames.filter(function (f) { return f.analysis.direction === "BUY"; }).length;
  const sells = validFrames.filter(function (f) { return f.analysis.direction === "SELL"; }).length;

  // Pick cleanest entry timeframe (prefer 15M, then 1H, then 4H)
  const entryFrame = validFrames.slice().reverse().find(function (f) {
    return (f.timeframeShort === "15M" || f.timeframeShort === "1H") && f.analysis.direction !== "WAIT";
  }) || validFrames[validFrames.length - 1] || null;

  const overallDirection = buys > sells && buys >= 2 ? "BUY" : sells > buys && sells >= 2 ? "SELL" : (entryFrame ? entryFrame.analysis.direction : "WAIT");
  const chosenStyle = (normalizedStyle && normalizedStyle !== "ALL" && normalizedStyle !== "AUTO" ? normalizedStyle : null) || (entryFrame && entryFrame.analysis.style) || "Price Action";

  return {
    pair,
    scannedAt: new Date().toISOString(),
    liveQuote,
    overallDirection,
    chosenStyle,
    entryTimeframe: entryFrame ? entryFrame.timeframeShort : "15M",
    alignment: { buyFrames: buys, sellFrames: sells, totalFrames: validFrames.length },
    frames: frameResults
  };
}

async function scanSingleStyle(rawPair, rawTf, requestedStyle) {
  const pair = normalizePair(rawPair || "XAUUSD");
  const tfKey = normalizeScanTf(rawTf || "15");
  const meta = TF_META_MAP[tfKey] || { short: tfKey, label: tfKey };
  const style = normalizeAnalysisStyle(requestedStyle) || "AUTO";
  const [liveQuote, feed] = await Promise.all([
    getLiveQuote(pair, { autoScan: false }).catch(function () { return null; }),
    getLiveCandles(pair, tfKey, 100, { autoScan: false })
  ]);
  const parsed = parseFeedCandles(feed.values, tfKey);
  if (!parsed.length) {
    throw new Error("No valid candles returned for " + pair + " " + meta.short);
  }
  const analysis = detectStructure(parsed, pair, style);
  return {
    pair,
    timeframeKey: tfKey,
    timeframeShort: meta.short,
    timeframeLabel: meta.label,
    provider: feed.provider,
    liveData: true,
    liveQuote,
    scannedAt: new Date().toISOString(),
    analysis
  };
}

const ALL_ANALYSIS_STYLES = [
  "Chart Pattern",
  "Price Action",
  "Breakout",
  "Trend",
  "VWAP",
  "Momentum",
  "Mean Reversion",
  "Liquidity",
  "SMC"
];

async function scanAllStyles(rawPair, rawTf) {
  const pair = normalizePair(rawPair || "XAUUSD");
  const tfKey = normalizeScanTf(rawTf || "15");
  const meta = TF_META_MAP[tfKey] || { short: tfKey, label: tfKey };
  const [liveQuote, feed] = await Promise.all([
    getLiveQuote(pair, { autoScan: false }).catch(function () { return null; }),
    getLiveCandles(pair, tfKey, 100, { autoScan: false })
  ]);
  const parsed = parseFeedCandles(feed.values, tfKey);
  if (!parsed.length) {
    throw new Error("No valid candles returned for " + pair + " " + meta.short);
  }

  const analyses = ALL_ANALYSIS_STYLES.map(function (style) {
    return detectStructure(parsed, pair, style);
  });
  const buys = analyses.filter(function (a) { return a.direction === "BUY"; }).length;
  const sells = analyses.filter(function (a) { return a.direction === "SELL"; }).length;
  const waits = analyses.filter(function (a) { return a.direction === "WAIT"; }).length;
  const overallDirection = buys > sells && buys >= 2 ? "BUY" : sells > buys && sells >= 2 ? "SELL" : "WAIT";

  return {
    pair,
    timeframeKey: tfKey,
    timeframeShort: meta.short,
    timeframeLabel: meta.label,
    provider: feed.provider,
    liveData: true,
    liveQuote,
    scannedAt: new Date().toISOString(),
    overallDirection,
    summary: { buyStyles: buys, sellStyles: sells, waitStyles: waits, totalStyles: analyses.length },
    analyses
  };
}

module.exports = {
  scanTopDown,
  scanSingleStyle,
  scanAllStyles,
  detectStructure,
  normalizeAnalysisStyle,
  ALL_ANALYSIS_STYLES,
  MTF_CHAIN
};
