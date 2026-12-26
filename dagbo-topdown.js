/* Balanced Top-Down Analysis Engine: 1D Bias -> 4H POI -> 15M Entry
 * Uses real closed OHLC candles only. Never fabricates zones or biases.
 */
(function (root) {
  'use strict';

  var CACHE_KEY = 'dagbo_topdown_cache_v1';
  var CACHE_TTL_MS = 5 * 60 * 1000;
  var TF_MS = { '15': 900000, '240': 14400000, '1day': 86400000 };

  function decimalsFor(pair) {
    var p = String(pair || '').toUpperCase();
    if (p.indexOf('JPY') >= 0) return 3;
    if (p.indexOf('XAU') >= 0 || p.indexOf('US30') >= 0 || p.indexOf('US100') >= 0 || p.indexOf('US500') >= 0 || p.indexOf('BTC') >= 0 || p.indexOf('ETH') >= 0) return 2;
    if (p.indexOf('XAG') >= 0) return 3;
    return 5;
  }

  function stampOf(c) {
    var raw = String((c && (c.datetime || c.time)) || '');
    if (!raw) return NaN;
    if (/^\d{10}$/.test(raw)) return Number(raw) * 1000;
    if (/^\d{13}$/.test(raw)) return Number(raw);
    return Date.parse(raw.replace(' ', 'T') + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? '' : 'Z'));
  }

  function normalizeClosedBars(values, tf) {
    if (!Array.isArray(values)) return [];
    var dur = TF_MS[String(tf)] || 900000;
    var now = Date.now();
    return values
      .map(function (c) {
        return {
          t: stampOf(c),
          o: Number(c.open),
          h: Number(c.high),
          l: Number(c.low),
          c: Number(c.close)
        };
      })
      .filter(function (b) {
        return Number.isFinite(b.t) && b.t + dur <= now &&
          Number.isFinite(b.o) && Number.isFinite(b.h) && Number.isFinite(b.l) && Number.isFinite(b.c) && b.c > 0;
      })
      .sort(function (a, b) { return a.t - b.t; });
  }

  function calcEMA(values, period) {
    if (!Array.isArray(values) || !values.length) return NaN;
    var k = 2 / (period + 1);
    var ema = values[0];
    for (var i = 1; i < values.length; i++) {
      ema = values[i] * k + ema * (1 - k);
    }
    return ema;
  }

  function calcRSI(values, period) {
    var p = period || 14;
    if (!Array.isArray(values) || values.length < p + 1) return 50;
    var gains = 0, losses = 0;
    for (var i = values.length - p; i < values.length; i++) {
      var d = values[i] - values[i - 1];
      if (d >= 0) gains += d;
      else losses -= d;
    }
    if (losses === 0) return 100;
    var rs = (gains / p) / (losses / p);
    return 100 - (100 / (1 + rs));
  }

  function calcATR(bars, period) {
    var p = period || 14;
    if (!Array.isArray(bars) || bars.length < p + 1) return 0;
    var sum = 0;
    for (var i = bars.length - p; i < bars.length; i++) {
      var cur = bars[i], prev = bars[i - 1];
      sum += Math.max(cur.h - cur.l, Math.abs(cur.h - prev.c), Math.abs(cur.l - prev.c));
    }
    return sum / p;
  }

  function findSwings(bars, lookback) {
    var highs = [], lows = [];
    var lb = lookback || 2;
    for (var i = lb; i < bars.length - lb; i++) {
      var isHigh = true, isLow = true;
      for (var j = 1; j <= lb; j++) {
        if (bars[i].h <= bars[i - j].h || bars[i].h < bars[i + j].h) isHigh = false;
        if (bars[i].l >= bars[i - j].l || bars[i].l > bars[i + j].l) isLow = false;
      }
      if (isHigh) highs.push({ idx: i, price: bars[i].h });
      if (isLow) lows.push({ idx: i, price: bars[i].l });
    }
    return { highs: highs, lows: lows };
  }

  function analyzeDailyBias(dailyBars, pair) {
    if (!Array.isArray(dailyBars) || dailyBars.length < 25) {
      return {
        tf: '1D',
        role: 'Bias',
        status: 'UNAVAILABLE',
        direction: 'WAIT',
        label: '1D Unavailable',
        detail: 'Need more closed daily candles for 1D bias.'
      };
    }
    var dp = decimalsFor(pair);
    var closes = dailyBars.map(function (b) { return b.c; });
    var last = closes[closes.length - 1];
    var ema20 = calcEMA(closes, 20);
    var ema50 = calcEMA(closes, Math.min(50, closes.length));
    var swings = findSwings(dailyBars.slice(-45), 2);
    var sh = swings.highs, sl = swings.lows;
    var struct = 'RANGING';
    if (sh.length >= 2 && sl.length >= 2) {
      var hh = sh[sh.length - 1].price > sh[sh.length - 2].price;
      var hl = sl[sl.length - 1].price > sl[sl.length - 2].price;
      var lh = sh[sh.length - 1].price < sh[sh.length - 2].price;
      var ll = sl[sl.length - 1].price < sl[sl.length - 2].price;
      if (hh && hl) struct = 'HH/HL';
      else if (lh && ll) struct = 'LH/LL';
      else if (hh && !ll) struct = 'BULLISH SHIFT';
      else if (ll && !hh) struct = 'BEARISH SHIFT';
    }
    var rngBars = dailyBars.slice(-20);
    var hi = Math.max.apply(null, rngBars.map(function (b) { return b.h; }));
    var lo = Math.min.apply(null, rngBars.map(function (b) { return b.l; }));
    var pct = hi > lo ? Math.round(((last - lo) / (hi - lo)) * 100) : 50;
    var zone = pct <= 40 ? 'Discount' : pct >= 60 ? 'Premium' : 'Equilibrium';

    var bullPts = (ema20 > ema50 ? 1 : 0) + (last > ema20 ? 1 : 0) + (struct === 'HH/HL' || struct === 'BULLISH SHIFT' ? 1 : 0);
    var bearPts = (ema20 < ema50 ? 1 : 0) + (last < ema20 ? 1 : 0) + (struct === 'LH/LL' || struct === 'BEARISH SHIFT' ? 1 : 0);
    var direction = bullPts >= 2 && bullPts > bearPts ? 'BUY'
      : bearPts >= 2 && bearPts > bullPts ? 'SELL'
      : 'WAIT';
    var label = direction === 'BUY' ? 'BULLISH' : direction === 'SELL' ? 'BEARISH' : 'NEUTRAL';
    var emaTxt = ema20 > ema50 ? 'EMA20 > EMA50' : ema20 < ema50 ? 'EMA20 < EMA50' : 'EMAs flat';

    return {
      tf: '1D',
      role: 'Bias',
      status: direction === 'WAIT' ? 'NEUTRAL' : 'ACTIVE',
      direction: direction,
      label: label,
      rangePct: pct,
      zone: zone,
      high: Number(hi.toFixed(dp)),
      low: Number(lo.toFixed(dp)),
      structure: struct,
      detail: emaTxt + ' · ' + struct + ' · ' + zone + ' (' + pct + '%)'
    };
  }

  function detect4hPois(h4Bars, pair) {
    var dp = decimalsFor(pair);
    var atr = calcATR(h4Bars, 14) || (h4Bars[h4Bars.length - 1].c * 0.004);
    var zones = [];
    var recent = h4Bars.slice(-50);

    // 1. Fair Value Gaps (FVG)
    for (var i = 2; i < recent.length; i++) {
      var a = recent[i - 2], c = recent[i];
      if (a.h < c.l && (c.l - a.h) >= atr * 0.25) {
        zones.push({ kind: 'FVG', side: 'DEMAND', low: a.h, high: c.l, idx: i });
      } else if (a.l > c.h && (a.l - c.h) >= atr * 0.25) {
        zones.push({ kind: 'FVG', side: 'SUPPLY', low: c.h, high: a.l, idx: i });
      }
    }

    // 2. Order Blocks (last opposite candle before strong impulse)
    for (var j = 1; j < recent.length - 1; j++) {
      var ob = recent[j], imp = recent[j + 1];
      var impBody = Math.abs(imp.c - imp.o);
      if (impBody < atr * 0.85) continue;
      if (ob.c < ob.o && imp.c > imp.o && imp.c > ob.h) {
        zones.push({ kind: 'OB', side: 'DEMAND', low: ob.l, high: ob.h, idx: j });
      } else if (ob.c > ob.o && imp.c < imp.o && imp.c < ob.l) {
        zones.push({ kind: 'OB', side: 'SUPPLY', low: ob.l, high: ob.h, idx: j });
      }
    }

    // 3. Swing High/Low Liquidity/S&R fallback
    var swings = findSwings(recent, 2);
    if (swings.lows.length) {
      var lastLow = swings.lows[swings.lows.length - 1];
      zones.push({ kind: 'Swing Demand', side: 'DEMAND', low: lastLow.price - atr * 0.2, high: lastLow.price + atr * 0.2, idx: lastLow.idx });
    }
    if (swings.highs.length) {
      var lastHigh = swings.highs[swings.highs.length - 1];
      zones.push({ kind: 'Swing Supply', side: 'SUPPLY', low: lastHigh.price - atr * 0.2, high: lastHigh.price + atr * 0.2, idx: lastHigh.idx });
    }

    var lastPx = recent[recent.length - 1].c;
    // Keep only zones that are not wildly invalidated far behind price
    return zones.map(function (z) {
      var mid = (z.low + z.high) / 2;
      var inZone = lastPx >= z.low - atr * 0.2 && lastPx <= z.high + atr * 0.2;
      var dist = inZone ? 0 : Math.min(Math.abs(lastPx - z.low), Math.abs(lastPx - z.high));
      return {
        kind: z.kind,
        side: z.side,
        low: Number(z.low.toFixed(dp)),
        high: Number(z.high.toFixed(dp)),
        mid: Number(mid.toFixed(dp)),
        inZone: inZone,
        nearZone: dist <= atr * 0.9,
        distAtr: Number((dist / atr).toFixed(2)),
        idx: z.idx
      };
    });
  }

  function analyze4hPoi(h4Bars, dailyBias, pair, livePrice) {
    if (!Array.isArray(h4Bars) || h4Bars.length < 20) {
      return {
        tf: '4H',
        role: 'POI',
        status: 'UNAVAILABLE',
        direction: 'WAIT',
        label: '4H Unavailable',
        zoneText: '—',
        detail: 'Need more closed 4H candles to map POI zone.'
      };
    }
    var dp = decimalsFor(pair);
    var zones = detect4hPois(h4Bars, pair);
    var desiredSide = dailyBias && dailyBias.direction === 'BUY' ? 'DEMAND'
      : dailyBias && dailyBias.direction === 'SELL' ? 'SUPPLY'
      : null;

    var pool = desiredSide ? zones.filter(function (z) { return z.side === desiredSide; }) : zones;
    if (!pool.length) pool = zones;

    // Prefer active/in-zone POIs, then nearest by ATR, then most recent
    pool.sort(function (a, b) {
      if (a.inZone !== b.inZone) return a.inZone ? -1 : 1;
      if (a.distAtr !== b.distAtr) return a.distAtr - b.distAtr;
      return b.idx - a.idx;
    });

    var best = pool[0];
    var px = Number.isFinite(Number(livePrice)) && Number(livePrice) > 0 ? Number(livePrice) : h4Bars[h4Bars.length - 1].c;
    if (!best) {
      return {
        tf: '4H',
        role: 'POI',
        status: 'NEUTRAL',
        direction: 'WAIT',
        label: 'NO CLEAR POI',
        zoneText: 'Mid-range',
        detail: 'No fresh 4H OB/FVG zone detected near ' + px.toFixed(dp) + '.'
      };
    }

    var zoneText = best.low.toFixed(dp) + ' – ' + best.high.toFixed(dp);
    var dir = best.side === 'DEMAND' ? 'BUY' : 'SELL';
    var proximity = best.inZone ? 'AT POI' : best.nearZone ? 'NEAR POI' : 'WAITING';
    var status = best.inZone ? 'ACTIVE' : best.nearZone ? 'WATCHING' : 'NEUTRAL';
    var sideLabel = best.side === 'DEMAND' ? 'Demand' : 'Supply';
    var label = proximity + ' · ' + best.kind;

    return {
      tf: '4H',
      role: 'POI',
      status: status,
      direction: dir,
      side: best.side,
      kind: best.kind,
      inZone: best.inZone,
      nearZone: best.nearZone,
      low: best.low,
      high: best.high,
      zoneText: zoneText,
      label: label,
      detail: sideLabel + ' ' + best.kind + ' (' + zoneText + ') · ' + (best.inZone ? 'Price reacting inside zone' : best.nearZone ? 'Price approaching zone (' + best.distAtr + ' ATR)' : 'Price ' + best.distAtr + ' ATR away')
    };
  }

  function analyze15mEntry(m15Bars, dailyBias, h4Poi, pair) {
    if (!Array.isArray(m15Bars) || m15Bars.length < 25) {
      return {
        tf: '15M',
        role: 'Entry',
        status: 'UNAVAILABLE',
        direction: 'WAIT',
        label: '15M Unavailable',
        detail: 'Need more closed 15M candles for entry confirmation.'
      };
    }
    var closes = m15Bars.map(function (b) { return b.c; });
    var last = m15Bars[m15Bars.length - 1];
    var prev = m15Bars[m15Bars.length - 2];
    var ema9 = calcEMA(closes, 9);
    var ema21 = calcEMA(closes, 21);
    var rsi = calcRSI(closes, 14);
    var recentHigh = Math.max.apply(null, m15Bars.slice(-11, -1).map(function (b) { return b.h; }));
    var recentLow = Math.min.apply(null, m15Bars.slice(-11, -1).map(function (b) { return b.l; }));

    var bullBos = last.c > recentHigh;
    var bearBos = last.c < recentLow;
    var bullEngulf = last.c > last.o && prev.c < prev.o && last.c >= prev.o;
    var bearEngulf = last.c < last.o && prev.c > prev.o && last.c <= prev.o;

    var bullScore = (ema9 > ema21 ? 1 : 0) + (last.c > ema9 ? 1 : 0) + (rsi >= 50 && rsi <= 72 ? 1 : 0) + (bullBos ? 1.5 : 0) + (bullEngulf ? 1 : 0);
    var bearScore = (ema9 < ema21 ? 1 : 0) + (last.c < ema9 ? 1 : 0) + (rsi <= 50 && rsi >= 28 ? 1 : 0) + (bearBos ? 1.5 : 0) + (bearEngulf ? 1 : 0);

    var direction = bullScore >= 2.5 && bullScore > bearScore ? 'BUY'
      : bearScore >= 2.5 && bearScore > bullScore ? 'SELL'
      : 'WAIT';

    var triggerTxt = bullBos ? 'Bullish BOS' : bearBos ? 'Bearish BOS'
      : bullEngulf ? 'Bullish engulfing' : bearEngulf ? 'Bearish engulfing'
      : ema9 > ema21 ? 'EMA9 > EMA21 drift' : ema9 < ema21 ? 'EMA9 < EMA21 drift' : 'Consolidating';

    var poiMatch = h4Poi && (h4Poi.inZone || h4Poi.nearZone) && h4Poi.direction === direction;
    var biasMatch = dailyBias && dailyBias.direction === direction;
    var label = direction === 'BUY' ? (biasMatch && poiMatch ? 'BUY ENTRY' : 'BUY TRIGGER')
      : direction === 'SELL' ? (biasMatch && poiMatch ? 'SELL ENTRY' : 'SELL TRIGGER')
      : 'WAIT ENTRY';

    return {
      tf: '15M',
      role: 'Entry',
      status: direction === 'WAIT' ? 'NEUTRAL' : 'ACTIVE',
      direction: direction,
      label: label,
      rsi: Number(rsi.toFixed(1)),
      trigger: triggerTxt,
      detail: triggerTxt + ' · RSI ' + rsi.toFixed(1) + ' · Price ' + last.c.toFixed(decimalsFor(pair))
    };
  }

  function buildBalancedVerdict(daily, h4, m15) {
    var available = [daily, h4, m15].filter(function (x) { return x && x.status !== 'UNAVAILABLE'; });
    if (available.length < 2) {
      return {
        score: 0,
        of: 3,
        direction: 'WAIT',
        status: 'UNAVAILABLE',
        label: 'Data Incomplete',
        summary: 'Need at least two live timeframes (1D / 4H / 15M) for a balanced read.'
      };
    }

    var buyScore = 0, sellScore = 0;
    if (daily && daily.direction === 'BUY') buyScore += 1;
    if (daily && daily.direction === 'SELL') sellScore += 1;

    // 4H POI counts strongly when price is AT/NEAR the zone; partial weight when mapped further away
    if (h4 && h4.status !== 'UNAVAILABLE') {
      var w4 = h4.inZone ? 1 : h4.nearZone ? 0.75 : 0.35;
      if (h4.direction === 'BUY') buyScore += w4;
      if (h4.direction === 'SELL') sellScore += w4;
    }

    if (m15 && m15.direction === 'BUY') buyScore += 1;
    if (m15 && m15.direction === 'SELL') sellScore += 1;

    var dominant = buyScore > sellScore ? 'BUY' : sellScore > buyScore ? 'SELL' : 'WAIT';
    var alignedCount = 0;
    if (dominant !== 'WAIT') {
      if (daily && daily.direction === dominant) alignedCount++;
      if (h4 && h4.direction === dominant && (h4.inZone || h4.nearZone)) alignedCount++;
      if (m15 && m15.direction === dominant) alignedCount++;
    }

    var oppositeBias = daily && dominant !== 'WAIT' && (daily.direction === 'BUY' || daily.direction === 'SELL') && daily.direction !== dominant;
    if (alignedCount === 3 && !oppositeBias) {
      return {
        score: 3,
        of: 3,
        direction: dominant,
        status: 'ALIGNED',
        label: '3/3 ALIGNED · ' + dominant,
        summary: '1D Bias, 4H POI, and 15M Entry are all balanced and pointing ' + dominant + '.'
      };
    }
    if (alignedCount >= 2 && !oppositeBias) {
      var missing = [];
      if (!daily || daily.direction !== dominant) missing.push('1D Bias');
      if (!h4 || !(h4.direction === dominant && (h4.inZone || h4.nearZone))) missing.push('4H POI reaction');
      if (!m15 || m15.direction !== dominant) missing.push('15M Entry');
      return {
        score: 2,
        of: 3,
        direction: dominant,
        status: 'BALANCED',
        label: '2/3 BALANCED · ' + dominant,
        summary: 'Good balance toward ' + dominant + '. Watch ' + (missing.join(' & ') || 'confirmation') + ' for full 3/3 alignment.'
      };
    }
    return {
      score: alignedCount,
      of: 3,
      direction: 'WAIT',
      status: 'MIXED',
      label: alignedCount + '/3 MIXED · WAIT',
      summary: oppositeBias
        ? 'Lower-timeframe move fights the 1D bias — stay balanced and wait for alignment.'
        : 'Timeframes are mixed right now. Wait for 1D Bias, 4H POI, and 15M Entry to balance.'
    };
  }

  function analyzeFromCandles(input) {
    var pair = String((input && input.pair) || '').toUpperCase();
    var dBars = Array.isArray(input && input.dailyBars) ? input.dailyBars : normalizeClosedBars(input && input.dailyValues, '1day');
    var hBars = Array.isArray(input && input.h4Bars) ? input.h4Bars : normalizeClosedBars(input && input.h4Values, '240');
    var mBars = Array.isArray(input && input.m15Bars) ? input.m15Bars : normalizeClosedBars(input && input.m15Values, '15');

    var daily = analyzeDailyBias(dBars, pair);
    var h4 = analyze4hPoi(hBars, daily, pair, input && input.livePrice);
    var m15 = analyze15mEntry(mBars, daily, h4, pair);
    var verdict = buildBalancedVerdict(daily, h4, m15);

    return {
      pair: pair,
      updatedAt: new Date().toISOString(),
      daily: daily,
      h4: h4,
      m15: m15,
      verdict: verdict
    };
  }

  function readCache() {
    try {
      var raw = root.localStorage && root.localStorage.getItem(CACHE_KEY);
      var parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
      return {};
    }
  }

  function writeCache(map) {
    try {
      if (root.localStorage) root.localStorage.setItem(CACHE_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  function getCached(pair, maxAgeMs) {
    var p = String(pair || '').toUpperCase();
    var cache = readCache();
    var entry = cache[p];
    if (!entry || !entry.updatedAt) return null;
    var age = Date.now() - Date.parse(entry.updatedAt);
    if (!Number.isFinite(age) || age > (maxAgeMs || CACHE_TTL_MS)) return null;
    return entry;
  }

  function saveCached(pair, snapshot) {
    var p = String(pair || '').toUpperCase();
    if (!p || !snapshot) return;
    var cache = readCache();
    cache[p] = snapshot;
    var keys = Object.keys(cache);
    if (keys.length > 30) {
      keys.sort(function (a, b) {
        return Date.parse((cache[a] && cache[a].updatedAt) || 0) - Date.parse((cache[b] && cache[b].updatedAt) || 0);
      });
      keys.slice(0, keys.length - 30).forEach(function (k) { delete cache[k]; });
    }
    writeCache(cache);
  }

  async function fetchTfBars(pair, tf, fetchFn) {
    var fn = fetchFn || root.fetch;
    if (typeof fn !== 'function') return [];
    var res = await fn('/api/market-data?pair=' + encodeURIComponent(pair) + '&tf=' + encodeURIComponent(tf) + '&auto=1', {
      cache: 'no-store',
      headers: { Accept: 'application/json' }
    });
    if (!res || !res.ok) return [];
    var payload = await res.json();
    if (!payload || payload.error || payload.stale || !Array.isArray(payload.values)) return [];
    return normalizeClosedBars(payload.values, tf);
  }

  async function fetchTopDown(pair, opts) {
    var o = opts || {};
    var p = String(pair || '').toUpperCase();
    if (!p) return null;
    if (!o.force) {
      var cached = getCached(p, o.maxAgeMs || CACHE_TTL_MS);
      if (cached) return cached;
    }
    var fn = o.fetchFn || root.fetch;
    var dailyValues = o.dailyValues || null;
    var h4Values = o.h4Values || null;
    var m15Values = o.m15Values || null;

    var tasks = await Promise.all([
      dailyValues ? Promise.resolve(normalizeClosedBars(dailyValues, '1day')) : fetchTfBars(p, '1day', fn).catch(function () { return []; }),
      h4Values ? Promise.resolve(normalizeClosedBars(h4Values, '240')) : fetchTfBars(p, '240', fn).catch(function () { return []; }),
      m15Values ? Promise.resolve(normalizeClosedBars(m15Values, '15')) : fetchTfBars(p, '15', fn).catch(function () { return []; })
    ]);

    var snapshot = analyzeFromCandles({
      pair: p,
      dailyBars: tasks[0],
      h4Bars: tasks[1],
      m15Bars: tasks[2],
      livePrice: o.livePrice
    });
    if (tasks[0].length || tasks[1].length || tasks[2].length) {
      saveCached(p, snapshot);
    }
    return snapshot;
  }

  function compactSnapshot(td) {
    if (!td || !td.verdict) return null;
    return {
      updatedAt: td.updatedAt || new Date().toISOString(),
      daily: td.daily ? { tf: '1D', direction: td.daily.direction, label: td.daily.label, zone: td.daily.zone || '', detail: td.daily.detail || '' } : null,
      h4: td.h4 ? { tf: '4H', direction: td.h4.direction, label: td.h4.label, zoneText: td.h4.zoneText || '', inZone: Boolean(td.h4.inZone), nearZone: Boolean(td.h4.nearZone), detail: td.h4.detail || '' } : null,
      m15: td.m15 ? { tf: '15M', direction: td.m15.direction, label: td.m15.label, trigger: td.m15.trigger || '', detail: td.m15.detail || '' } : null,
      verdict: { score: td.verdict.score, of: td.verdict.of || 3, direction: td.verdict.direction, status: td.verdict.status, label: td.verdict.label, summary: td.verdict.summary || '' }
    };
  }

  root.DagboTopDown = {
    analyzeFromCandles: analyzeFromCandles,
    fetchTopDown: fetchTopDown,
    getCached: getCached,
    saveCached: saveCached,
    compactSnapshot: compactSnapshot
  };
})(typeof window !== 'undefined' ? window : globalThis);
