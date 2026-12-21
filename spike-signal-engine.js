/* ============================================================
   DAGBO SIGNAL — SPIKE SIGNAL ENGINE
   File: spike-signal-engine.js
   Version: 2.2.0

   Production-safe candle spike analysis core.
   No fabricated prices, volume, news, fundamentals or sentiment.
   Missing evidence stays unavailable; it is never treated as true.
============================================================ */
(function (root, factory) {
  "use strict";
  const engine = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = engine;
  if (root) root.DagboSpikeEngine = engine;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const VERSION = "2.2.0";
  const TIMEFRAMES = Object.freeze({
    "1m": { ms: 60000, expiryMinutes: 5 },
    "3m": { ms: 180000, expiryMinutes: 10 },
    "5m": { ms: 300000, expiryMinutes: 15 },
    "15m": { ms: 900000, expiryMinutes: 45 },
    "30m": { ms: 1800000, expiryMinutes: 90 },
    "1h": { ms: 3600000, expiryMinutes: 180 },
    "4h": { ms: 14400000, expiryMinutes: 720 },
    "1d": { ms: 86400000, expiryMinutes: 1440 }
  });

  const CONFIG = Object.freeze({
    minimumCandles: 60,
    baselineCandles: 30,
    breakoutLookback: 20,
    minimumScore: 65,
    strongScore: 82,
    rangeExpansion: 1.8,
    atrExpansion: 1.4,
    volumeExpansion: 2,
    minimumVolumeCoverage: 0.8,
    minimumBodyRatio: 0.5,
    minimumClosePosition: 0.7,
    stopATRMultiplier: 1.5,
    targets: Object.freeze([1, 2, 3]),
    minimumADX: 0,
    minimumRewardRisk: 1,
    adxPeriod: 14,
    atrPeriod: 14,
    maxCandleAge: 3,
    maxFutureSkewMs: 60000,
    maximumGapATR: 3,
    maximumSpreadATR: 0.2,
    minimumTimeframes: 2,
    minimumTimeframeAgreement: 0.6,
    requireTimeframeConfirmation: false,
    requireNewsRelevance: true,
    newsMaxAgeMs: 60 * 60000,
    newsFutureToleranceMs: 5 * 60000,
    contextMaxAgeMs: 6 * 60 * 60000
  });

  const SCORING_FACTORS = Object.freeze([
    { id: "CANDLE_RANGE_EXPANSION", points: 15, expansion: true, test: c => c.rangeExpanded },
    { id: "ATR_VOLATILITY_EXPANSION", points: 10, expansion: true, test: c => c.atrExpanded },
    { id: "VOLUME_EXPANSION", points: 15, expansion: true, test: c => c.volumeExpanded },
    { id: "STRUCTURE_BREAKOUT", points: 15, test: c => c.breakout },
    { id: "LIQUIDITY_SWEEP", points: 8, test: c => c.sweep },
    { id: "TECHNICAL_TREND_ALIGNMENT", points: 10, test: c => c.technicalAligned },
    { id: "MOMENTUM_CONFIRMATION", points: 10, test: c => c.momentumAligned },
    { id: "MULTI_TIMEFRAME_ALIGNMENT", points: 10, test: c => c.timeframesAligned },
    { id: "STRONG_CANDLE_CONFIRMATION", points: 7, test: c => c.candleStrong && c.candleCloseStrong },
    { id: "NEWS_DIRECTION_CONFIRMATION", points: 10, test: c => c.newsAligned },
    { id: "FUNDAMENTAL_CONFIRMATION", points: 5, test: c => c.fundamentalAligned },
    { id: "SENTIMENT_CONFIRMATION", points: 5, test: c => c.sentimentAligned }
  ]);
  const MAX_RAW_SCORE = SCORING_FACTORS.reduce((s, f) => s + f.points, 0);

  const SIGNAL_TF = Object.keys(TIMEFRAMES);
  let store = createMemoryStore();

  function createMemoryStore() {
    const map = new Map();
    return {
      get: id => map.has(id) ? map.get(id) : null,
      set: (id, value) => map.set(id, value),
      delete: id => map.delete(id),
      values: () => Array.from(map.values()),
      clear: () => map.clear()
    };
  }
  function num(v) {
    if (v === null || v === undefined || (typeof v === "string" && !v.trim())) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  function average(a) {
    const v = a.filter(Number.isFinite);
    return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
  }
  function median(a) {
    const v = a.filter(Number.isFinite).slice().sort((x, y) => x - y);
    if (!v.length) return null;
    const m = Math.floor(v.length / 2);
    return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
  }
  function timestamp(v) {
    if (v === null || v === undefined || v === "") return null;
    if (typeof v === "number") return v < 1e12 ? v * 1000 : v;
    if (typeof v === "string" && /^\d{10,13}$/.test(v.trim())) {
      const n = Number(v);
      return n < 1e12 ? n * 1000 : n;
    }
    const parsed = Date.parse(v);
    return Number.isFinite(parsed) ? parsed : null;
  }
  function normalizeCandles(input) {
    if (!Array.isArray(input)) return [];
    const cleaned = input.map(c => {
      if (!c || typeof c !== "object") return null;
      const time = timestamp(c.time ?? c.timestamp ?? c.datetime ?? c.date);
      const open = num(c.open), high = num(c.high), low = num(c.low), close = num(c.close);
      const rawVolume = c.volume ?? c.tick_volume ?? c.tickVolume;
      const volume = num(rawVolume);
      if ([open, high, low, close].some(v => v === null)) return null;
      if (open <= 0 || high <= 0 || low <= 0 || close <= 0) return null;
      if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) return null;
      return {
        time, open, high, low, close,
        volume: volume !== null && volume >= 0 ? volume : null,
        complete: c.complete !== false && c.closed !== false && c.is_closed !== false
      };
    }).filter(Boolean);

    // Sort oldest-to-newest. For duplicate timestamps prefer the last received row.
    cleaned.sort((a, b) => (a.time ?? -Infinity) - (b.time ?? -Infinity));
    const deduped = [];
    for (const candle of cleaned) {
      const last = deduped[deduped.length - 1];
      if (candle.time !== null && last && last.time === candle.time) deduped[deduped.length - 1] = candle;
      else deduped.push(candle);
    }
    return deduped;
  }
  function closedCandles(candles) {
    // A forming final candle must not invalidate an otherwise usable feed.
    let end = candles.length;
    while (end > 0 && !candles[end - 1].complete) end--;
    return candles.slice(0, end);
  }
  function validateCandleSet(candles) {
    if (candles.length < CONFIG.minimumCandles) return { valid: false, reason: "INSUFFICIENT_CANDLES" };
    if (candles.some((c, i) => i && c.time !== null && candles[i - 1].time !== null && c.time <= candles[i - 1].time)) {
      return { valid: false, reason: "NON_CHRONOLOGICAL_CANDLES" };
    }
    return { valid: true };
  }

  function trueRange(c, prev) {
    return prev ? Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close)) : c.high - c.low;
  }
  function atr(candles, period = CONFIG.atrPeriod) {
    if (!Number.isInteger(period) || period < 2 || candles.length <= period) return null;
    const ranges = candles.map((c, i) => trueRange(c, candles[i - 1]));
    let value = average(ranges.slice(1, period + 1));
    if (value === null) return null;
    for (let i = period + 1; i < ranges.length; i++) value = (value * (period - 1) + ranges[i]) / period;
    return value;
  }
  function emaSeries(values, period) {
    if (!Number.isInteger(period) || period < 2 || values.length < period) return [];
    const k = 2 / (period + 1), out = new Array(period - 1).fill(null);
    let value = average(values.slice(0, period));
    out.push(value);
    for (let i = period; i < values.length; i++) {
      value = values[i] * k + value * (1 - k);
      out.push(value);
    }
    return out;
  }
  function ema(values, period) {
    const s = emaSeries(values, period);
    return s.length ? s[s.length - 1] : null;
  }
  function rsi(values, period = 14) {
    if (values.length <= period) return null;
    let gain = 0, loss = 0;
    for (let i = 1; i <= period; i++) {
      const d = values[i] - values[i - 1];
      if (d > 0) gain += d; else loss -= d;
    }
    let ag = gain / period, al = loss / period;
    for (let i = period + 1; i < values.length; i++) {
      const d = values[i] - values[i - 1];
      ag = (ag * (period - 1) + Math.max(d, 0)) / period;
      al = (al * (period - 1) + Math.max(-d, 0)) / period;
    }
    if (al === 0) return ag === 0 ? 50 : 100;
    if (ag === 0) return 0;
    return 100 - 100 / (1 + ag / al);
  }
  function macd(values) {
    if (values.length < 35) return null;
    const f = emaSeries(values, 12), s = emaSeries(values, 26), line = [];
    for (let i = 0; i < values.length; i++) if (f[i] !== null && s[i] !== null) line.push(f[i] - s[i]);
    if (line.length < 9) return null;
    const sig = emaSeries(line, 9), current = line[line.length - 1], signal = sig[sig.length - 1];
    return { line: current, signal, histogram: signal === null ? null : current - signal };
  }
  function adx(candles, period = CONFIG.adxPeriod) {
    if (candles.length < period * 2 + 1) return null;
    const tr = [], plus = [], minus = [];
    for (let i = 1; i < candles.length; i++) {
      const c = candles[i], p = candles[i - 1], up = c.high - p.high, down = p.low - c.low;
      tr.push(trueRange(c, p));
      plus.push(up > down && up > 0 ? up : 0);
      minus.push(down > up && down > 0 ? down : 0);
    }
    let st = tr.slice(0, period).reduce((a, b) => a + b, 0);
    let sp = plus.slice(0, period).reduce((a, b) => a + b, 0);
    let sm = minus.slice(0, period).reduce((a, b) => a + b, 0);
    const dx = [];
    function add() {
      if (st <= 0) return dx.push(0);
      const pdi = 100 * sp / st, mdi = 100 * sm / st, total = pdi + mdi;
      dx.push(total ? 100 * Math.abs(pdi - mdi) / total : 0);
    }
    add();
    for (let i = period; i < tr.length; i++) {
      st = st - st / period + tr[i];
      sp = sp - sp / period + plus[i];
      sm = sm - sm / period + minus[i];
      add();
    }
    if (dx.length < period) return null;
    let value = average(dx.slice(0, period));
    for (let i = period; i < dx.length; i++) value = (value * (period - 1) + dx[i]) / period;
    return value;
  }
  function candleMetrics(c) {
    const range = c.high - c.low, body = Math.abs(c.close - c.open);
    return {
      range, body, bodyRatio: range > 0 ? body / range : 0,
      upperWick: c.high - Math.max(c.open, c.close),
      lowerWick: Math.min(c.open, c.close) - c.low,
      closePosition: range > 0 ? (c.close - c.low) / range : 0.5,
      direction: c.close > c.open ? "BUY" : c.close < c.open ? "SELL" : "NONE"
    };
  }
  function structure(candles) {
    const prior = candles.slice(-(CONFIG.breakoutLookback + 1), -1);
    const latest = candles[candles.length - 1];
    const high = Math.max(...prior.map(c => c.high)), low = Math.min(...prior.map(c => c.low));
    return {
      high, low,
      bullishBreakout: latest.close > high,
      bearishBreakout: latest.close < low,
      bullishSweep: latest.low < low && latest.close > low,
      bearishSweep: latest.high > high && latest.close < high
    };
  }
  function volumeAnalysis(candles) {
    const baseline = candles.slice(-(CONFIG.baselineCandles + 1), -1).map(c => c.volume);
    const valid = baseline.filter(v => v !== null && v >= 0);
    const current = candles[candles.length - 1].volume;
    const coverage = valid.length / Math.max(1, baseline.length);
    const typical = median(valid);
    if (current === null || typical === null || typical <= 0 || coverage < CONFIG.minimumVolumeCoverage) {
      return { available: false, current, baseline: typical, ratio: null, coverage, confirmed: false, extreme: false, reason: "VOLUME_UNAVAILABLE_OR_INCOMPLETE" };
    }
    const ratio = current / typical;
    return { available: true, current, baseline: typical, ratio, coverage, confirmed: ratio >= CONFIG.volumeExpansion, extreme: ratio >= 3, reason: ratio >= CONFIG.volumeExpansion ? "VOLUME_EXPANSION" : "NORMAL_VOLUME" };
  }
  function volatilityAnalysis(candles) {
    const latest = candles[candles.length - 1];
    const base = candles.slice(-(CONFIG.baselineCandles + 1), -1);
    const normalRange = median(base.map(c => c.high - c.low));
    const currentRange = latest.high - latest.low;
    const currentATR = atr(candles);
    const atrHistory = [];
    const start = Math.max(CONFIG.atrPeriod, candles.length - 35);
    for (let i = start; i < candles.length - 1; i++) {
      const v = atr(candles.slice(0, i + 1));
      if (v !== null) atrHistory.push(v);
    }
    const normalATR = median(atrHistory);
    return {
      currentRange, normalRange,
      rangeRatio: normalRange > 0 ? currentRange / normalRange : null,
      currentATR, normalATR,
      atrRatio: normalATR > 0 && currentATR !== null ? currentATR / normalATR : null
    };
  }
  function technicalAnalysis(candles) {
    const closes = candles.map(c => c.close), last = closes[closes.length - 1];
    const e9 = ema(closes, 9), e20 = ema(closes, 20), e50 = ema(closes, 50);
    const rv = rsi(closes, 14), mv = macd(closes), av = adx(candles);
    const old = closes[closes.length - 6];
    const roc = old > 0 ? (last - old) / old * 100 : null;
    let direction = "NEUTRAL";
    if (e9 !== null && e20 !== null) {
      if (e9 > e20 && last > e9) direction = "BUY";
      else if (e9 < e20 && last < e9) direction = "SELL";
    }
    return { ema9: e9, ema20: e20, ema50: e50, rsi: rv, macd: mv, adx: av, roc, direction };
  }
  function analyzeTimeframes(input = {}) {
    const results = {};
    for (const tf of SIGNAL_TF) {
      const raw = input[tf];
      if (!raw) { results[tf] = { available: false, direction: "UNKNOWN", reason: "TIMEFRAME_DATA_MISSING" }; continue; }
      const candles = closedCandles(normalizeCandles(raw));
      if (candles.length < CONFIG.minimumCandles) {
        results[tf] = { available: false, direction: "UNKNOWN", reason: "INSUFFICIENT_CANDLES" };
        continue;
      }
      const a = technicalAnalysis(candles);
      results[tf] = { available: true, direction: a.direction, rsi: a.rsi, adx: a.adx };
    }
    return results;
  }
  function timeframeConfirmation(results, direction) {
    let aligned = 0, available = 0;
    for (const result of Object.values(results)) {
      if (!result.available || result.direction === "NEUTRAL" || result.direction === "UNKNOWN") continue;
      available++;
      if (result.direction === direction) aligned++;
    }
    const ratio = available ? aligned / available : 0;
    return { available, aligned, ratio, confirmed: available >= CONFIG.minimumTimeframes && ratio >= CONFIG.minimumTimeframeAgreement };
  }

  function itemTime(item) { return timestamp(item.time ?? item.timestamp ?? item.publishedAt ?? item.published_at); }
  function matchesSymbol(item, symbol) {
    const explicit = item.symbols ?? item.instruments ?? item.assets ?? item.symbol;
    if (explicit === undefined || explicit === null || explicit === "") return !CONFIG.requireNewsRelevance;
    const values = Array.isArray(explicit) ? explicit : String(explicit).split(/[,\s;|]+/);
    const wanted = String(symbol).toUpperCase().replace(/[^A-Z0-9]/g, "");
    return values.some(v => String(v).toUpperCase().replace(/[^A-Z0-9]/g, "") === wanted);
  }
  function analyzeNews(news, now = Date.now(), symbol = "") {
    if (!Array.isArray(news) || !news.length) return { available: false, confirmed: false, direction: "UNKNOWN", impact: "UNKNOWN", score: 0, events: [], reason: "NO_VERIFIED_NEWS" };
    const relevant = news.filter(item => {
      if (!item || item.verified !== true) return false;
      const t = itemTime(item);
      if (t === null || now - t < -CONFIG.newsFutureToleranceMs || now - t > CONFIG.newsMaxAgeMs) return false;
      return !symbol || matchesSymbol(item, symbol);
    });
    if (!relevant.length) return { available: true, confirmed: false, direction: "UNKNOWN", impact: "UNKNOWN", score: 0, events: [], reason: "NO_RECENT_VERIFIED_RELEVANT_EVENT" };
    let buy = 0, sell = 0, maxImpact = 0;
    for (const item of relevant) {
      const impact = clamp(num(item.impactScore ?? item.impact_score) ?? 0, 0, 100);
      maxImpact = Math.max(maxImpact, impact);
      const d = String(item.direction || "UNKNOWN").toUpperCase();
      if (d === "BUY" || d === "BULLISH") buy += impact;
      if (d === "SELL" || d === "BEARISH") sell += impact;
    }
    const direction = buy > sell ? "BUY" : sell > buy ? "SELL" : "UNKNOWN";
    const difference = Math.abs(buy - sell);
    const confirmed = maxImpact >= 60 && difference >= 20 && direction !== "UNKNOWN";
    return {
      available: true, confirmed, direction,
      impact: maxImpact >= 80 ? "HIGH" : maxImpact >= 60 ? "MEDIUM" : "LOW",
      score: Math.min(100, difference / 2),
      events: relevant.map(i => ({ title: i.title || "Verified event", impactScore: num(i.impactScore ?? i.impact_score), direction: i.direction, time: itemTime(i), source: i.source || null })),
      reason: "VERIFIED_RELEVANT_NEWS_ANALYSIS"
    };
  }
  function analyzeFundamentals(data, now = Date.now()) {
    if (!data || data.verified !== true) return { available: false, direction: "UNKNOWN", score: 0, reason: "UNVERIFIED_FUNDAMENTALS" };
    const t = timestamp(data.time ?? data.timestamp ?? data.updatedAt);
    if (t === null || now - t > CONFIG.contextMaxAgeMs || t - now > CONFIG.newsFutureToleranceMs) return { available: false, direction: "UNKNOWN", score: 0, reason: "FUNDAMENTALS_STALE_OR_UNTIMESTAMPED" };
    const d = String(data.direction || "UNKNOWN").toUpperCase();
    return { available: true, direction: d === "BUY" || d === "SELL" ? d : "UNKNOWN", score: clamp(num(data.score) ?? 0, 0, 100), reason: data.reason || null, source: data.source || null };
  }
  function analyzeSentiment(data, now = Date.now()) {
    if (!data || data.verified !== true) return { available: false, direction: "UNKNOWN", score: 0, reason: "UNVERIFIED_SENTIMENT" };
    const t = timestamp(data.time ?? data.timestamp ?? data.updatedAt);
    if (t === null || now - t > CONFIG.contextMaxAgeMs || t - now > CONFIG.newsFutureToleranceMs) return { available: false, direction: "UNKNOWN", score: 0, reason: "SENTIMENT_STALE_OR_UNTIMESTAMPED" };
    const bull = num(data.bullish), bear = num(data.bearish);
    if (bull === null || bear === null || bull < 0 || bear < 0) return { available: false, direction: "UNKNOWN", score: 0, reason: "INVALID_SENTIMENT_VALUES" };
    return { available: true, direction: bull > bear ? "BUY" : bear > bull ? "SELL" : "UNKNOWN", score: clamp(Math.abs(bull - bear), 0, 100), source: data.source || null };
  }

  function validateMarket(data, candles, volatility, now) {
    const warnings = [];
    if (data.marketStatus !== "OPEN") warnings.push(data.marketStatus === "CLOSED" ? "MARKET_CLOSED" : "MARKET_STATUS_NOT_CONFIRMED");
    if (data.dataStatus !== "LIVE") warnings.push(data.dataStatus === "STALE" ? "STALE_MARKET_DATA" : data.dataStatus === "ERROR" ? "MARKET_DATA_ERROR" : "MARKET_DATA_NOT_CONFIRMED_LIVE");
    const latest = candles[candles.length - 1];
    if (latest.time === null) warnings.push("CANDLE_TIMESTAMP_MISSING");
    else {
      const age = now - latest.time;
      const tf = String(data.timeframe || "15m").toLowerCase();
      const duration = num(data.candleDurationMs) || (TIMEFRAMES[tf] && TIMEFRAMES[tf].ms) || 900000;
      if (age > CONFIG.maxCandleAge * duration) warnings.push("STALE_CANDLE_DATA");
      if (age < -CONFIG.maxFutureSkewMs) warnings.push("FUTURE_CANDLE_TIMESTAMP");
    }
    const spread = num(data.spread), currentATR = volatility.currentATR;
    if (spread === null) warnings.push("SPREAD_UNAVAILABLE");
    else if (spread < 0) warnings.push("INVALID_SPREAD");
    else if (currentATR > 0 && spread / currentATR > CONFIG.maximumSpreadATR) warnings.push("EXCESSIVE_SPREAD");
    const previous = candles[candles.length - 2];
    if (previous && currentATR > 0 && Math.abs(latest.open - previous.close) / currentATR > CONFIG.maximumGapATR) warnings.push("ABNORMAL_PRICE_GAP");
    const blockers = ["MARKET_CLOSED", "MARKET_STATUS_NOT_CONFIRMED", "STALE_MARKET_DATA", "MARKET_DATA_ERROR", "MARKET_DATA_NOT_CONFIRMED_LIVE", "STALE_CANDLE_DATA", "FUTURE_CANDLE_TIMESTAMP", "EXCESSIVE_SPREAD", "INVALID_SPREAD", "ABNORMAL_PRICE_GAP", "CANDLE_TIMESTAMP_MISSING"];
    return { valid: !warnings.some(w => blockers.includes(w)), warnings };
  }
  function scoreSpike(input) {
    const { direction, candle, volume, volatility, structure: levels, technical, timeframes, news, fundamentals, sentiment } = input;
    const bullish = direction === "BUY";
    const ctx = {
      rangeExpanded: volatility.rangeRatio !== null && volatility.rangeRatio >= CONFIG.rangeExpansion,
      atrExpanded: volatility.atrRatio !== null && volatility.atrRatio >= CONFIG.atrExpansion,
      volumeExpanded: volume.confirmed,
      breakout: bullish ? levels.bullishBreakout : levels.bearishBreakout,
      sweep: bullish ? levels.bullishSweep : levels.bearishSweep,
      technicalAligned: technical.direction === direction,
      momentumAligned: bullish
        ? technical.rsi !== null && technical.rsi >= 55 && technical.macd && technical.macd.histogram > 0
        : technical.rsi !== null && technical.rsi <= 45 && technical.macd && technical.macd.histogram < 0,
      timeframesAligned: timeframes.confirmed,
      candleStrong: candle.bodyRatio >= CONFIG.minimumBodyRatio,
      candleCloseStrong: bullish ? candle.closePosition >= CONFIG.minimumClosePosition : candle.closePosition <= 1 - CONFIG.minimumClosePosition,
      newsAligned: news.confirmed && news.direction === direction,
      fundamentalAligned: fundamentals.available && fundamentals.direction === direction && fundamentals.score >= 60,
      sentimentAligned: sentiment.available && sentiment.direction === direction && sentiment.score >= 60
    };
    let raw = 0, availableMaxRaw = 0, expansionCount = 0;
    const reasons = [];
    const optionalUnavailable = {
      VOLUME_EXPANSION: !volume.available,
      MULTI_TIMEFRAME_ALIGNMENT: !(timeframes && timeframes.available >= CONFIG.minimumTimeframes),
      NEWS_DIRECTION_CONFIRMATION: !(news && news.available),
      FUNDAMENTAL_CONFIRMATION: !(fundamentals && fundamentals.available),
      SENTIMENT_CONFIRMATION: !(sentiment && sentiment.available)
    };
    for (const f of SCORING_FACTORS) {
      if (!optionalUnavailable[f.id]) availableMaxRaw += f.points;
      if (f.test(ctx)) {
        raw += f.points; reasons.push(f.id); if (f.expansion) expansionCount++;
      }
    }
    const denominator = Math.max(availableMaxRaw, 1);
    return {
      score: clamp(Math.round(raw / denominator * 100), 0, 100),
      rawScore: raw, maxAvailableScore: denominator, reasons, expansionCount,
      evidence: {
        rangeExpanded: ctx.rangeExpanded, atrExpanded: ctx.atrExpanded, volumeExpanded: ctx.volumeExpanded,
        breakout: ctx.breakout, sweep: ctx.sweep, technicalAligned: ctx.technicalAligned,
        momentumAligned: !!ctx.momentumAligned, timeframesAligned: ctx.timeframesAligned,
        newsConfirmed: news.confirmed, fundamentalsAvailable: fundamentals.available, sentimentAvailable: sentiment.available
      }
    };
  }
  function createTradeLevels(direction, entry, volatility, instrument = {}) {
    const a = volatility.currentATR;
    if (!Number.isFinite(entry) || !Number.isFinite(a) || a <= 0) return null;
    const minStop = num(instrument.minStopDistance) ?? 0;
    if (minStop < 0) return null;
    const distance = Math.max(a * CONFIG.stopATRMultiplier, minStop);
    const sign = direction === "BUY" ? 1 : -1;
    const decimals = Number.isInteger(instrument.decimals) ? clamp(instrument.decimals, 0, 10) : 5;
    const round = v => Number(v.toFixed(decimals));
    const targets = CONFIG.targets.map(r => ({ rewardRisk: r, price: round(entry + sign * distance * r) }));
    return {
      entry: round(entry), stopLoss: round(entry - sign * distance),
      targets, tp1: targets[0].price, tp2: targets[1].price, tp3: targets[2].price,
      stopDistance: round(distance),
      riskReward: { tp1: "1:1", tp2: "1:2", tp3: "1:3" }
    };
  }
  function makeId(symbol, direction, timeframe, candleTime) {
    return [symbol, direction, timeframe, candleTime ?? "unknown"].join("_");
  }
  function expiryFor(tf, now) { return now + TIMEFRAMES[tf].expiryMinutes * 60000; }
  function noTrade(reason, extra = {}) {
    return Object.assign({ engine: "DAGBO_SPIKE", version: VERSION, status: "NO_TRADE", direction: "NONE", score: 0, confidence: "NONE", reasons: [reason], trade: null, timestamp: Date.now() }, extra);
  }
  function cleanup(now) {
    for (const s of store.values()) if (s.expiresAt <= now && s.lifecycle === "ACTIVE") {
      s.lifecycle = "EXPIRED"; store.delete(s.signalId);
    }
  }
  function createSignal(d) {
    const id = makeId(d.symbol, d.direction, d.timeframe, d.candleTime);
    const old = store.get(id);
    if (old && old.expiresAt > d.now && old.lifecycle === "ACTIVE") {
      return { engine: "DAGBO_SPIKE", version: VERSION, status: "DUPLICATE", direction: d.direction, signalId: id, reason: "SIGNAL_ALREADY_EXISTS", existingSignal: old };
    }
    const strong = d.score >= CONFIG.strongScore, expiresAt = expiryFor(d.timeframe, d.now);
    const signal = {
      engine: "DAGBO_SPIKE", version: VERSION, signalId: id, symbol: d.symbol, timeframe: d.timeframe,
      status: strong ? "CONFIRMED_SPIKE" : "POTENTIAL_SPIKE", signalType: d.type, direction: d.direction,
      score: d.score, confidence: strong ? "HIGH" : "MEDIUM", reasons: d.reasons, evidence: d.evidence,
      metrics: d.metrics, trade: d.trade, candleTime: d.candleTime, timestamp: d.now, expiresAt,
      expiryMinutes: TIMEFRAMES[d.timeframe].expiryMinutes, lifecycle: "ACTIVE"
    };
    store.set(id, signal);
    return signal;
  }

  function analyze(input = {}, options = {}) {
    const now = num(options.now) ?? Date.now();
    cleanup(now);
    const reject = (reason, extra = {}) => noTrade(reason, Object.assign({ timestamp: now }, extra));
    const symbol = String(input.symbol || "").trim().toUpperCase();
    const timeframe = String(input.timeframe || "15m").trim().toLowerCase();
    if (!symbol) return reject("MISSING_SYMBOL");
    if (!TIMEFRAMES[timeframe]) return reject("UNSUPPORTED_TIMEFRAME");
    const normalized = normalizeCandles(input.candles);
    const candles = closedCandles(normalized);
    const quality = validateCandleSet(candles);
    if (!quality.valid) return reject(quality.reason, { candleCount: candles.length, receivedCandleCount: normalized.length });
    const latest = candles[candles.length - 1];
    const candle = candleMetrics(latest);
    if (candle.direction === "NONE") return reject("NO_DIRECTIONAL_CANDLE");
    const volatility = volatilityAnalysis(candles);
    const volume = volumeAnalysis(candles);
    const technical = technicalAnalysis(candles);
    const levels = structure(candles);
    const timeframeData = analyzeTimeframes(input.candlesByTimeframe || {});
    const timeframes = timeframeConfirmation(timeframeData, candle.direction);
    const news = analyzeNews(input.news, now, symbol);
    const fundamentals = analyzeFundamentals(input.fundamentals, now);
    const sentiment = analyzeSentiment(input.sentiment, now);
    const market = validateMarket(Object.assign({}, input, { timeframe }), candles, volatility, now);
    if (!market.valid) return reject("MARKET_VALIDATION_FAILED", { warnings: market.warnings, candleTime: latest.time });
    if (CONFIG.minimumADX > 0 && (technical.adx === null || technical.adx < CONFIG.minimumADX)) {
      return reject(technical.adx === null ? "ADX_UNAVAILABLE" : "TREND_STRENGTH_TOO_LOW", { adx: technical.adx });
    }
    if (CONFIG.requireTimeframeConfirmation && !timeframes.confirmed) {
      return reject("MULTI_TIMEFRAME_NOT_CONFIRMED", { timeframeConfirmation: timeframes, timeframeData });
    }
    const scoring = scoreSpike({ direction: candle.direction, candle, volume, volatility, structure: levels, technical, timeframes, news, fundamentals, sentiment });
    if (scoring.expansionCount < 2) return reject("INSUFFICIENT_SPIKE_EXPANSION", { score: scoring.score, reasons: scoring.reasons, expansionCount: scoring.expansionCount, metrics: { volatility, volume } });
    const structureConfirmed = candle.direction === "BUY"
      ? levels.bullishBreakout || levels.bullishSweep
      : levels.bearishBreakout || levels.bearishSweep;
    if (!structureConfirmed) return reject("NO_STRUCTURE_CONFIRMATION", { score: scoring.score, reasons: scoring.reasons, structure: levels });
    if (scoring.score < CONFIG.minimumScore) return reject("SPIKE_SCORE_BELOW_THRESHOLD", { score: scoring.score, reasons: scoring.reasons });
    const trade = createTradeLevels(candle.direction, latest.close, volatility, input.instrument || {});
    if (!trade) return reject("TRADE_LEVELS_UNAVAILABLE");
    if (CONFIG.targets[0] < CONFIG.minimumRewardRisk) return reject("REWARD_RISK_BELOW_MINIMUM");
    const newsDriven = news.confirmed && news.direction === candle.direction;
    return createSignal({
      symbol, timeframe, direction: candle.direction, score: scoring.score, reasons: scoring.reasons,
      candleTime: latest.time, trade, now, evidence: scoring.evidence,
      type: newsDriven ? "NEWS_SPIKE" : "TECHNICAL_SPIKE",
      metrics: { volatility, volume, technical, structure: levels, timeframes: timeframeData, timeframeConfirmation: timeframes, news, fundamentals, sentiment, rawScore: scoring.rawScore, maxRawScore: MAX_RAW_SCORE }
    });
  }
  function analyzeNewsEvent(input = {}, options = {}) {
    const now = num(options.now) ?? Date.now();
    const symbol = String(input.symbol || "").toUpperCase();
    const news = analyzeNews(input.news, now, symbol);
    if (!news.available || !news.confirmed) return { engine: "DAGBO_SPIKE", version: VERSION, status: "NEWS_WATCH", direction: "NONE", reason: news.reason, news, marketReactionConfirmed: false };
    return { engine: "DAGBO_SPIKE", version: VERSION, status: "NEWS_EVENT_CONFIRMED", direction: news.direction, impact: news.impact, score: news.score, events: news.events, marketReactionConfirmed: false, reason: "NEWS_EVENT_CONFIRMED_BUT_MARKET_REACTION_NOT_YET_VERIFIED" };
  }

  return {
    version: VERSION, analyze, analyzeNewsEvent, analyzeTimeframes, analyzeNews, analyzeFundamentals, analyzeSentiment,
    indicators: { atr, ema, rsi, macd, adx }, normalizeCandles,
    setStore(customStore) {
      const methods = ["get", "set", "delete", "values", "clear"];
      if (!customStore || methods.some(m => typeof customStore[m] !== "function")) throw new Error("Signal store must implement get, set, delete, values and clear");
      store = customStore;
    },
    getActiveSignals(now = Date.now()) { cleanup(now); return store.values().filter(s => s.lifecycle === "ACTIVE"); },
    invalidate(id) {
      const s = store.get(id);
      if (!s) return false;
      s.lifecycle = "INVALIDATED"; store.delete(id); return true;
    },
    clearCache() { store.clear(); },
    config: Object.assign({}, CONFIG, { timeframes: SIGNAL_TF.slice(), supportedTimeframes: SIGNAL_TF.slice() }),
    scoringFactors: SCORING_FACTORS.map(f => ({ id: f.id, points: f.points, expansion: !!f.expansion })),
    timeframes: Object.assign({}, TIMEFRAMES)
  };
});

/* Integration contract:
   analyze({
     symbol, timeframe, candles,
     candlesByTimeframe: { "5m": [], "15m": [], "30m": [], "1h": [], "4h": [] },
     marketStatus: "OPEN", dataStatus: "LIVE", spread: actualSpread,
     news: [{ verified:true, symbols:["XAUUSD"], time: ISO_OR_MS,
              impactScore:80, direction:"BUY", title:"...", source:"..." }],
     fundamentals: { verified:true, time:ISO_OR_MS, direction:"BUY", score:70, source:"..." },
     sentiment: { verified:true, time:ISO_OR_MS, bullish:75, bearish:25, source:"..." },
     instrument: { decimals:2, minStopDistance:0 }
   }, { now: Date.now() });

   Notes:
   - Supply actual feed status and spread. The engine deliberately refuses
     to publish a trade when they are missing or unconfirmed.
   - News must be verified, recent and explicitly mapped to the instrument.
   - Fundamentals and sentiment must be verified and timestamped.
   - 3m and 1d are now accepted as signal timeframes.
   - Incomplete final candles are ignored; analysis uses the latest closed candle.
*/