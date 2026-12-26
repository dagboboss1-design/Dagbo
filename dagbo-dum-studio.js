/* DUM Interactive Chart, Editable Drawings, Auto Strategy/Indicator Coder,
 * Zero-Lookahead Historical Backtester, Live Chart Monitor & Paper-Trade Proposals.
 * Uses real OHLC candles from /api/chart only — never fabricates prices or results.
 */
(function (root) {
  'use strict';

  var DRAWINGS_KEY = 'dagbo_dum_drawings_v1';
  var STRATEGIES_KEY = 'dagbo_dum_strategies_v1';
  var PAPER_KEY = 'dagbo_dum_paper_trades_v1';
  var PROPOSALS_KEY = 'dagbo_dum_paper_proposals_v1';
  var MONITOR_KEY = 'dagbo_dum_monitor_cfg_v1';

  var TF_LABELS = { '5': '5m', '15': '15m', '30': '30m', '60': '1h', '240': '4h', '1day': '1D', 'D': '1D' };
  var COLOR_PALETTE = ['#00FF88', '#FF4444', '#F59E0B', '#38BDF8', '#A78BFA', '#FFFFFF'];

  var DEFAULT_STRATEGIES = [
    {
      id: 'ema_9_21_rsi',
      name: 'EMA 9/21 + RSI Momentum',
      prompt: 'EMA 9 crosses EMA 21 with RSI confirmation, SL 1.5 ATR, TP 2R',
      kind: 'ema_cross',
      params: { fast: 9, slow: 21, rsiPeriod: 14, rsiBuyMax: 68, rsiSellMin: 32, slAtr: 1.5, rr: 2.0 },
      indicators: [{ type: 'ema', period: 9, color: '#00FF88' }, { type: 'ema', period: 21, color: '#38BDF8' }, { type: 'rsi', period: 14, color: '#A78BFA' }],
      createdAt: new Date().toISOString(),
      builtin: true
    },
    {
      id: 'bb_rsi_reversion',
      name: 'Bollinger + RSI Reversion',
      prompt: 'Price touches Bollinger Band (20, 2) with RSI < 35 BUY or > 65 SELL, SL 1.5 ATR, TP 2R',
      kind: 'bb_rsi',
      params: { period: 20, mult: 2.0, rsiPeriod: 14, rsiOversold: 35, rsiOverbought: 65, slAtr: 1.5, rr: 2.0 },
      indicators: [{ type: 'bb', period: 20, mult: 2.0, color: '#F59E0B' }, { type: 'rsi', period: 14, color: '#A78BFA' }],
      createdAt: new Date().toISOString(),
      builtin: true
    },
    {
      id: 'donchian_breakout',
      name: '20-Bar Breakout Strategy',
      prompt: 'Breakout above 20-bar high BUY or below 20-bar low SELL, SL 1.5 ATR, TP 2.5R',
      kind: 'breakout',
      params: { lookback: 20, slAtr: 1.5, rr: 2.5 },
      indicators: [{ type: 'donchian', period: 20, color: '#38BDF8' }, { type: 'ema', period: 50, color: '#F59E0B' }],
      createdAt: new Date().toISOString(),
      builtin: true
    },
    {
      id: 'macd_cross_trend',
      name: 'MACD Cross + EMA 50 Filter',
      prompt: 'MACD (12/26/9) cross in direction of EMA 50 trend, SL 1.5 ATR, TP 2R',
      kind: 'macd_cross',
      params: { fast: 12, slow: 26, signal: 9, trendEma: 50, slAtr: 1.5, rr: 2.0 },
      indicators: [{ type: 'ema', period: 50, color: '#F59E0B' }],
      createdAt: new Date().toISOString(),
      builtin: true
    },
    {
      id: 'verlos_smc_sweep',
      name: 'Verlos SMC Sweep + Discount/Premium',
      prompt: 'Verlos SMC liquidity sweep inside Discount/Premium dealing range with rejection candle, SL 1.2 ATR, TP 2.5R',
      kind: 'smc_sweep',
      params: { lookback: 20, slAtr: 1.2, rr: 2.5 },
      indicators: [{ type: 'donchian', period: 20, color: '#A78BFA' }, { type: 'ema', period: 21, color: '#00FF88' }],
      createdAt: new Date().toISOString(),
      builtin: true
    }
  ];

  function readJson(key, fallback) {
    try {
      var raw = root.localStorage && root.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
      return fallback;
    }
  }
  function writeJson(key, value) {
    try {
      if (root.localStorage) root.localStorage.setItem(key, JSON.stringify(value));
    } catch (_) {}
  }
  function decimalsFor(pair) {
    var p = String(pair || '').toUpperCase();
    if (p.indexOf('JPY') >= 0) return 3;
    if (p.indexOf('XAU') >= 0 || p.indexOf('US30') >= 0 || p.indexOf('US100') >= 0 || p.indexOf('US500') >= 0 || p.indexOf('BTC') >= 0 || p.indexOf('ETH') >= 0) return 2;
    if (p.indexOf('XAG') >= 0) return 3;
    return 5;
  }
  function normPair(p) {
    return String(p || 'XAUUSD').toUpperCase().replace(/[^A-Z0-9]/g, '') || 'XAUUSD';
  }
  function normTf(tf) {
    var s = String(tf || '15').toLowerCase().trim();
    if (s === '5m' || s === '5') return '5';
    if (s === '15m' || s === '15') return '15';
    if (s === '30m' || s === '30') return '30';
    if (s === '1h' || s === '60' || s === '60m') return '60';
    if (s === '4h' || s === '240' || s === '240m') return '240';
    if (s === '1d' || s === 'd' || s === 'daily' || s === '1day') return '1day';
    return '15';
  }
  function fmtWat(sec) {
    if (!Number.isFinite(sec)) return '—';
    try {
      return new Date(sec * 1000).toLocaleString('en-GB', {
        timeZone: 'Africa/Lagos',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      }) + ' WAT';
    } catch (_) {
      return new Date(sec * 1000).toISOString().slice(5, 16);
    }
  }
  function fmtShortTime(sec) {
    try {
      return new Date(sec * 1000).toLocaleString('en-GB', {
        timeZone: 'Africa/Lagos',
        day: '2-digit',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false
      });
    } catch (_) {
      return '';
    }
  }
  function uid(prefix) {
    return (prefix || 'id') + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }
  function colorNameToHex(name) {
    var n = String(name || '').toLowerCase();
    if (n.indexOf('green') >= 0 || n.indexOf('emerald') >= 0 || n.indexOf('buy') >= 0) return '#00FF88';
    if (n.indexOf('red') >= 0 || n.indexOf('crimson') >= 0 || n.indexOf('sell') >= 0) return '#FF4444';
    if (n.indexOf('amber') >= 0 || n.indexOf('yellow') >= 0 || n.indexOf('gold') >= 0 || n.indexOf('orange') >= 0) return '#F59E0B';
    if (n.indexOf('blue') >= 0 || n.indexOf('cyan') >= 0) return '#38BDF8';
    if (n.indexOf('purple') >= 0 || n.indexOf('violet') >= 0) return '#A78BFA';
    if (n.indexOf('white') >= 0) return '#FFFFFF';
    if (/^#[0-9a-f]{6}$/i.test(n)) return n;
    return '#00FF88';
  }

  // ── Indicators Math ───────────────────────────────────────────────────────
  function calcSMA(closes, period) {
    var out = new Array(closes.length).fill(null);
    var sum = 0;
    for (var i = 0; i < closes.length; i++) {
      sum += closes[i];
      if (i >= period) sum -= closes[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }
  function calcEMA(closes, period) {
    var out = new Array(closes.length).fill(null);
    if (!closes.length) return out;
    var k = 2 / (period + 1);
    var ema = closes[0];
    out[0] = ema;
    for (var i = 1; i < closes.length; i++) {
      ema = closes[i] * k + ema * (1 - k);
      out[i] = ema;
    }
    return out;
  }
  function calcRSI(closes, period) {
    var p = period || 14;
    var out = new Array(closes.length).fill(null);
    if (closes.length <= p) return out;
    var gains = 0, losses = 0;
    for (var i = 1; i <= p; i++) {
      var d = closes[i] - closes[i - 1];
      if (d >= 0) gains += d; else losses -= d;
    }
    var avgG = gains / p, avgL = losses / p;
    out[p] = avgL === 0 ? 100 : 100 - (100 / (1 + avgG / avgL));
    for (var j = p + 1; j < closes.length; j++) {
      var diff = closes[j] - closes[j - 1];
      avgG = ((avgG * (p - 1)) + Math.max(diff, 0)) / p;
      avgL = ((avgL * (p - 1)) + Math.max(-diff, 0)) / p;
      out[j] = avgL === 0 ? 100 : 100 - (100 / (1 + avgG / avgL));
    }
    return out;
  }
  function calcATR(candles, period) {
    var p = period || 14;
    var out = new Array(candles.length).fill(null);
    if (candles.length < 2) return out;
    var trs = [candles[0].high - candles[0].low];
    for (var i = 1; i < candles.length; i++) {
      var c = candles[i], prev = candles[i - 1];
      trs.push(Math.max(c.high - c.low, Math.abs(c.high - prev.close), Math.abs(c.low - prev.close)));
    }
    var sum = 0;
    for (var k = 0; k < trs.length; k++) {
      sum += trs[k];
      if (k >= p) sum -= trs[k - p];
      if (k >= p - 1) out[k] = sum / p;
    }
    return out;
  }
  function calcBB(closes, period, mult) {
    var p = period || 20, m = mult || 2.0;
    var mid = calcSMA(closes, p);
    var upper = new Array(closes.length).fill(null);
    var lower = new Array(closes.length).fill(null);
    for (var i = p - 1; i < closes.length; i++) {
      var mean = mid[i], sq = 0;
      for (var j = i - p + 1; j <= i; j++) {
        var diff = closes[j] - mean;
        sq += diff * diff;
      }
      var sd = Math.sqrt(sq / p);
      upper[i] = mean + m * sd;
      lower[i] = mean - m * sd;
    }
    return { mid: mid, upper: upper, lower: lower };
  }
  function calcMACD(closes, fast, slow, sig) {
    var f = calcEMA(closes, fast || 12);
    var s = calcEMA(closes, slow || 26);
    var macd = closes.map(function (_, i) { return f[i] != null && s[i] != null ? f[i] - s[i] : 0; });
    var signal = calcEMA(macd, sig || 9);
    var hist = macd.map(function (v, i) { return v - (signal[i] || 0); });
    return { macd: macd, signal: signal, hist: hist };
  }
  function calcDonchian(candles, period) {
    var p = period || 20;
    var upper = new Array(candles.length).fill(null);
    var lower = new Array(candles.length).fill(null);
    for (var i = p; i < candles.length; i++) {
      var hi = -Infinity, lo = Infinity;
      for (var j = i - p; j < i; j++) {
        if (candles[j].high > hi) hi = candles[j].high;
        if (candles[j].low < lo) lo = candles[j].low;
      }
      upper[i] = hi;
      lower[i] = lo;
    }
    return { upper: upper, lower: lower };
  }
  function calcVWAP(candles) {
    var out = new Array(candles.length).fill(null);
    var cumPV = 0, cumV = 0;
    for (var i = 0; i < candles.length; i++) {
      var typ = (candles[i].high + candles[i].low + candles[i].close) / 3;
      var v = candles[i].volume > 0 ? candles[i].volume : 1;
      cumPV += typ * v;
      cumV += v;
      out[i] = cumPV / cumV;
    }
    return out;
  }

  // ── Strategy Storage & Automatic Strategy / Indicator Coder ───────────────
  function getStrategies() {
    var saved = readJson(STRATEGIES_KEY, null);
    if (!Array.isArray(saved) || !saved.length) return DEFAULT_STRATEGIES.slice();
    var ids = Object.create(null);
    saved.forEach(function (s) { if (s && s.id) ids[s.id] = true; });
    var merged = saved.slice();
    DEFAULT_STRATEGIES.forEach(function (def) { if (!ids[def.id]) merged.push(def); });
    return merged;
  }
  function saveStrategy(strat) {
    var list = readJson(STRATEGIES_KEY, []);
    if (!Array.isArray(list)) list = [];
    list = list.filter(function (x) { return x && x.id !== strat.id; });
    list.unshift(strat);
    writeJson(STRATEGIES_KEY, list.slice(0, 40));
    return strat;
  }
  function deleteStrategy(id) {
    var list = readJson(STRATEGIES_KEY, []);
    if (!Array.isArray(list)) return;
    writeJson(STRATEGIES_KEY, list.filter(function (x) { return x && x.id !== id; }));
  }

  function generatePineScript(strat) {
    var p = strat.params || {};
    var lines = [
      '//@version=5',
      'strategy("' + strat.name.replace(/"/g, "'") + '", overlay=true, initial_capital=1000, default_qty_type=strategy.percent_of_equity, default_qty_value=10)',
      'slAtrMult = input.float(' + (p.slAtr || 1.5) + ', "SL ATR Multiple", step=0.1)',
      'rrTarget  = input.float(' + (p.rr || 2.0) + ', "Take Profit (R:R)", step=0.1)',
      'atrVal    = ta.atr(14)'
    ];
    if (strat.kind === 'ema_cross') {
      lines.push(
        'fastLen = input.int(' + (p.fast || 9) + ', "Fast EMA")',
        'slowLen = input.int(' + (p.slow || 21) + ', "Slow EMA")',
        'rsiLen  = input.int(' + (p.rsiPeriod || 14) + ', "RSI Period")',
        'emaFast = ta.ema(close, fastLen)',
        'emaSlow = ta.ema(close, slowLen)',
        'rsiVal  = ta.rsi(close, rsiLen)',
        'plot(emaFast, "Fast EMA", color=color.new(#00FF88, 0), linewidth=2)',
        'plot(emaSlow, "Slow EMA", color=color.new(#38BDF8, 0), linewidth=2)',
        'longCond  = ta.crossover(emaFast, emaSlow) and rsiVal < ' + (p.rsiBuyMax || 68),
        'shortCond = ta.crossunder(emaFast, emaSlow) and rsiVal > ' + (p.rsiSellMin || 32)
      );
    } else if (strat.kind === 'sma_cross') {
      lines.push(
        'smaFast = ta.sma(close, ' + (p.fast || 10) + ')',
        'smaSlow = ta.sma(close, ' + (p.slow || 30) + ')',
        'plot(smaFast, "Fast SMA", color=color.new(#00FF88, 0), linewidth=2)',
        'plot(smaSlow, "Slow SMA", color=color.new(#F59E0B, 0), linewidth=2)',
        'longCond  = ta.crossover(smaFast, smaSlow)',
        'shortCond = ta.crossunder(smaFast, smaSlow)'
      );
    } else if (strat.kind === 'bb_rsi') {
      lines.push(
        '[bbMid, bbUp, bbLo] = ta.bb(close, ' + (p.period || 20) + ', ' + (p.mult || 2.0) + ')',
        'rsiVal = ta.rsi(close, ' + (p.rsiPeriod || 14) + ')',
        'plot(bbUp, "BB Upper", color=color.new(#F59E0B, 30))',
        'plot(bbLo, "BB Lower", color=color.new(#F59E0B, 30))',
        'longCond  = low <= bbLo and close > bbLo and rsiVal <= ' + (p.rsiOversold || 35),
        'shortCond = high >= bbUp and close < bbUp and rsiVal >= ' + (p.rsiOverbought || 65)
      );
    } else if (strat.kind === 'breakout') {
      lines.push(
        'lb = input.int(' + (p.lookback || 20) + ', "Breakout Lookback")',
        'hi = ta.highest(high[1], lb)',
        'lo = ta.lowest(low[1], lb)',
        'plot(hi, "Range High", color=color.new(#38BDF8, 25))',
        'plot(lo, "Range Low", color=color.new(#38BDF8, 25))',
        'longCond  = close > hi',
        'shortCond = close < lo'
      );
    } else if (strat.kind === 'macd_cross') {
      lines.push(
        '[macdLine, sigLine, _] = ta.macd(close, ' + (p.fast || 12) + ', ' + (p.slow || 26) + ', ' + (p.signal || 9) + ')',
        'trendEma = ta.ema(close, ' + (p.trendEma || 50) + ')',
        'plot(trendEma, "Trend EMA", color=color.new(#F59E0B, 0))',
        'longCond  = ta.crossover(macdLine, sigLine) and close > trendEma',
        'shortCond = ta.crossunder(macdLine, sigLine) and close < trendEma'
      );
    } else if (strat.kind === 'vwap_reclaim') {
      lines.push(
        'vwapVal = ta.vwap(hlc3)',
        'plot(vwapVal, "VWAP", color=color.new(#38BDF8, 0), linewidth=2)',
        'longCond  = ta.crossover(close, vwapVal)',
        'shortCond = ta.crossunder(close, vwapVal)'
      );
    } else {
      lines.push(
        'lb = ' + (p.lookback || 20),
        'hi = ta.highest(high[1], lb)',
        'lo = ta.lowest(low[1], lb)',
        'eq = (hi + lo) / 2',
        'plot(eq, "Dealing Mid", color=color.new(#A78BFA, 30))',
        'longCond  = low < lo and close > lo and close <= eq',
        'shortCond = high > hi and close < hi and close >= eq'
      );
    }
    lines.push(
      'if (longCond)',
      '    strategy.entry("BUY", strategy.long)',
      '    strategy.exit("BUY Exit", "BUY", stop=close - atrVal * slAtrMult, limit=close + atrVal * slAtrMult * rrTarget)',
      'if (shortCond)',
      '    strategy.entry("SELL", strategy.short)',
      '    strategy.exit("SELL Exit", "SELL", stop=close + atrVal * slAtrMult, limit=close - atrVal * slAtrMult * rrTarget)',
      'plotshape(longCond, "BUY", shape.triangleup, location.belowbar, color.new(#00FF88, 0), size=size.small)',
      'plotshape(shortCond, "SELL", shape.triangledown, location.abovebar, color.new(#FF4444, 0), size=size.small)'
    );
    return lines.join('\n');
  }

  function generateJsRuleCode(strat) {
    return [
      '// DAGBO SIGNAL Executable Rule — ' + strat.name,
      'export const strategy = ' + JSON.stringify({
        id: strat.id,
        name: strat.name,
        kind: strat.kind,
        params: strat.params,
        indicators: strat.indicators
      }, null, 2) + ';',
      '',
      '// Backtest & Live Monitor execution rule:',
      '// Signal triggers on CLOSED bar [i], enters on bar [i+1] open.',
      '// Worst-case check evaluates SL before TP on the same candle.',
      'export function riskPlan(direction, entry, atr) {',
      '  const slDist = atr * strategy.params.slAtr;',
      '  const tpDist = slDist * strategy.params.rr;',
      '  return direction === "BUY"',
      '    ? { sl: entry - slDist, tp1: entry + tpDist, tp2: entry + slDist * (strategy.params.rr + 1) }',
      '    : { sl: entry + slDist, tp1: entry - tpDist, tp2: entry - slDist * (strategy.params.rr + 1) };',
      '}'
    ].join('\n');
  }

  function compileStrategyFromPrompt(rawPrompt) {
    var text = String(rawPrompt || '').trim();
    var lower = text.toLowerCase();
    var nums = (text.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite);

    var slMatch = text.match(/sl\s*(?:of\s*)?(\d+(?:\.\d+)?)\s*(?:x\s*)?atr/i);
    var rrMatch = text.match(/(?:tp|rr|r:r)\s*(?:of\s*)?(?:1:)?(\d+(?:\.\d+)?)\s*r?/i);
    var slAtr = slMatch ? Math.max(0.5, Math.min(5, Number(slMatch[1]))) : 1.5;
    var rr = rrMatch ? Math.max(1, Math.min(8, Number(rrMatch[1]))) : 2.0;

    var strat;
    if (/verlos|smc|sweep|liquidity|order\s*block|\bob\b|fvg/.test(lower)) {
      var lbSmc = nums.find(function (n) { return n >= 10 && n <= 80 && n !== slAtr && n !== rr; }) || 20;
      strat = {
        name: 'Verlos SMC Sweep (' + lbSmc + ')',
        kind: 'smc_sweep',
        params: { lookback: Math.round(lbSmc), slAtr: slAtr, rr: rr },
        indicators: [{ type: 'donchian', period: Math.round(lbSmc), color: '#A78BFA' }, { type: 'ema', period: 21, color: '#00FF88' }]
      };
    } else if (/bollinger|\bbb\b|mean\s*reversion|band/.test(lower)) {
      var bbLen = nums.find(function (n) { return n >= 10 && n <= 50; }) || 20;
      var osMatch = text.match(/rsi\s*(?:<|below|under)\s*(\d+)/i);
      var obMatch = text.match(/rsi\s*(?:>|above|over)\s*(\d+)/i);
      strat = {
        name: 'Bollinger (' + Math.round(bbLen) + ') + RSI Reversion',
        kind: 'bb_rsi',
        params: {
          period: Math.round(bbLen),
          mult: 2.0,
          rsiPeriod: 14,
          rsiOversold: osMatch ? Number(osMatch[1]) : 35,
          rsiOverbought: obMatch ? Number(obMatch[1]) : 65,
          slAtr: slAtr,
          rr: rr
        },
        indicators: [{ type: 'bb', period: Math.round(bbLen), mult: 2.0, color: '#F59E0B' }, { type: 'rsi', period: 14, color: '#A78BFA' }]
      };
    } else if (/macd/.test(lower)) {
      var trendEma = text.match(/ema\s*(\d+)/i);
      strat = {
        name: 'MACD Cross + EMA ' + (trendEma ? trendEma[1] : 50),
        kind: 'macd_cross',
        params: { fast: 12, slow: 26, signal: 9, trendEma: trendEma ? Number(trendEma[1]) : 50, slAtr: slAtr, rr: rr },
        indicators: [{ type: 'ema', period: trendEma ? Number(trendEma[1]) : 50, color: '#F59E0B' }]
      };
    } else if (/breakout|donchian|high.*low|range\s*break/.test(lower)) {
      var lb = nums.find(function (n) { return n >= 5 && n <= 100 && n !== slAtr && n !== rr; }) || 20;
      strat = {
        name: Math.round(lb) + '-Bar Breakout Strategy',
        kind: 'breakout',
        params: { lookback: Math.round(lb), slAtr: slAtr, rr: rr },
        indicators: [{ type: 'donchian', period: Math.round(lb), color: '#38BDF8' }, { type: 'ema', period: 50, color: '#F59E0B' }]
      };
    } else if (/vwap/.test(lower)) {
      strat = {
        name: 'VWAP Reclaim Strategy',
        kind: 'vwap_reclaim',
        params: { slAtr: slAtr, rr: rr },
        indicators: [{ type: 'vwap', color: '#38BDF8' }, { type: 'ema', period: 21, color: '#00FF88' }]
      };
    } else if (/sma/.test(lower)) {
      var sPair = (text.match(/\b(\d{1,3})\b/g) || []).map(Number).filter(function (n) { return n >= 3 && n <= 200; });
      var sf = sPair[0] || 10, ss = sPair[1] && sPair[1] > sf ? sPair[1] : 30;
      strat = {
        name: 'SMA ' + sf + '/' + ss + ' Cross',
        kind: 'sma_cross',
        params: { fast: sf, slow: ss, slAtr: slAtr, rr: rr },
        indicators: [{ type: 'sma', period: sf, color: '#00FF88' }, { type: 'sma', period: ss, color: '#F59E0B' }]
      };
    } else {
      var ePair = (text.match(/\b(\d{1,3})\b/g) || []).map(Number).filter(function (n) { return n >= 3 && n <= 200 && n !== slAtr && n !== rr; });
      var ef = ePair[0] || 9, es = ePair[1] && ePair[1] > ef ? ePair[1] : (ef < 21 ? 21 : ef + 15);
      strat = {
        name: 'EMA ' + ef + '/' + es + ' + RSI',
        kind: 'ema_cross',
        params: { fast: ef, slow: es, rsiPeriod: 14, rsiBuyMax: 68, rsiSellMin: 32, slAtr: slAtr, rr: rr },
        indicators: [{ type: 'ema', period: ef, color: '#00FF88' }, { type: 'ema', period: es, color: '#38BDF8' }, { type: 'rsi', period: 14, color: '#A78BFA' }]
      };
    }

    strat.id = uid('strat');
    strat.prompt = text || strat.name;
    strat.createdAt = new Date().toISOString();
    strat.pineCode = generatePineScript(strat);
    strat.jsCode = generateJsRuleCode(strat);
    return strat;
  }

  // ── Strategy Signal Evaluator (Zero-Lookahead on Closed Bars) ─────────────
  function computeSignals(candles, strat) {
    var n = candles.length;
    var closes = candles.map(function (c) { return c.close; });
    var atr = calcATR(candles, 14);
    var p = strat.params || {};
    var sigs = new Array(n).fill(null);

    if (strat.kind === 'ema_cross' || strat.kind === 'sma_cross') {
      var fn = strat.kind === 'sma_cross' ? calcSMA : calcEMA;
      var fast = fn(closes, p.fast || 9);
      var slow = fn(closes, p.slow || 21);
      var rsi = calcRSI(closes, p.rsiPeriod || 14);
      var warmup = Math.max(p.slow || 21, 15);
      for (var i = warmup; i < n; i++) {
        if (fast[i] == null || slow[i] == null || fast[i - 1] == null || slow[i - 1] == null) continue;
        var crossUp = fast[i - 1] <= slow[i - 1] && fast[i] > slow[i];
        var crossDn = fast[i - 1] >= slow[i - 1] && fast[i] < slow[i];
        if (crossUp && (strat.kind === 'sma_cross' || rsi[i] == null || rsi[i] < (p.rsiBuyMax || 68))) {
          sigs[i] = { dir: 'BUY', reason: (strat.kind === 'sma_cross' ? 'SMA ' : 'EMA ') + p.fast + ' crossed above ' + p.slow + (rsi[i] != null ? ' (RSI ' + rsi[i].toFixed(1) + ')' : '') };
        } else if (crossDn && (strat.kind === 'sma_cross' || rsi[i] == null || rsi[i] > (p.rsiSellMin || 32))) {
          sigs[i] = { dir: 'SELL', reason: (strat.kind === 'sma_cross' ? 'SMA ' : 'EMA ') + p.fast + ' crossed below ' + p.slow + (rsi[i] != null ? ' (RSI ' + rsi[i].toFixed(1) + ')' : '') };
        }
      }
    } else if (strat.kind === 'bb_rsi') {
      var bb = calcBB(closes, p.period || 20, p.mult || 2.0);
      var r = calcRSI(closes, p.rsiPeriod || 14);
      for (var j = (p.period || 20) + 1; j < n; j++) {
        if (bb.lower[j] == null || r[j] == null) continue;
        if (candles[j].low <= bb.lower[j] && candles[j].close > bb.lower[j] && r[j] <= (p.rsiOversold || 35)) {
          sigs[j] = { dir: 'BUY', reason: 'Lower BB bounce + RSI ' + r[j].toFixed(1) };
        } else if (candles[j].high >= bb.upper[j] && candles[j].close < bb.upper[j] && r[j] >= (p.rsiOverbought || 65)) {
          sigs[j] = { dir: 'SELL', reason: 'Upper BB rejection + RSI ' + r[j].toFixed(1) };
        }
      }
    } else if (strat.kind === 'breakout') {
      var dc = calcDonchian(candles, p.lookback || 20);
      for (var k = (p.lookback || 20) + 1; k < n; k++) {
        if (dc.upper[k] == null || dc.upper[k - 1] == null) continue;
        if (candles[k].close > dc.upper[k] && candles[k - 1].close <= dc.upper[k - 1]) {
          sigs[k] = { dir: 'BUY', reason: 'Closed above ' + (p.lookback || 20) + '-bar high' };
        } else if (candles[k].close < dc.lower[k] && candles[k - 1].close >= dc.lower[k - 1]) {
          sigs[k] = { dir: 'SELL', reason: 'Closed below ' + (p.lookback || 20) + '-bar low' };
        }
      }
    } else if (strat.kind === 'macd_cross') {
      var m = calcMACD(closes, p.fast || 12, p.slow || 26, p.signal || 9);
      var tEma = calcEMA(closes, p.trendEma || 50);
      for (var q = Math.max(30, p.trendEma || 50); q < n; q++) {
        var cUp = m.macd[q - 1] <= m.signal[q - 1] && m.macd[q] > m.signal[q];
        var cDn = m.macd[q - 1] >= m.signal[q - 1] && m.macd[q] < m.signal[q];
        if (cUp && closes[q] > tEma[q]) sigs[q] = { dir: 'BUY', reason: 'MACD bullish cross above EMA ' + (p.trendEma || 50) };
        else if (cDn && closes[q] < tEma[q]) sigs[q] = { dir: 'SELL', reason: 'MACD bearish cross below EMA ' + (p.trendEma || 50) };
      }
    } else if (strat.kind === 'vwap_reclaim') {
      var vw = calcVWAP(candles);
      for (var w = 15; w < n; w++) {
        if (candles[w - 1].close <= vw[w - 1] && candles[w].close > vw[w]) {
          sigs[w] = { dir: 'BUY', reason: 'Price reclaimed VWAP' };
        } else if (candles[w - 1].close >= vw[w - 1] && candles[w].close < vw[w]) {
          sigs[w] = { dir: 'SELL', reason: 'Price rejected below VWAP' };
        }
      }
    } else {
      // Verlos SMC Liquidity Sweep inside Discount/Premium Dealing Range
      var lb = p.lookback || 20;
      var dRange = calcDonchian(candles, lb);
      for (var s = lb + 1; s < n; s++) {
        if (dRange.upper[s] == null || dRange.lower[s] == null) continue;
        var eq = (dRange.upper[s] + dRange.lower[s]) / 2;
        var c = candles[s];
        if (c.low < dRange.lower[s] && c.close > dRange.lower[s] && c.close <= eq) {
          sigs[s] = { dir: 'BUY', reason: 'SSL Liquidity sweep + close in Discount' };
        } else if (c.high > dRange.upper[s] && c.close < dRange.upper[s] && c.close >= eq) {
          sigs[s] = { dir: 'SELL', reason: 'BSL Liquidity sweep + close in Premium' };
        }
      }
    }
    return { signals: sigs, atr: atr };
  }

  // ── Zero-Lookahead Historical Backtester (SL checked before TP) ───────────
  function runBacktest(candles, strat, opts) {
    var o = opts || {};
    var balance = Math.max(10, Number(o.accountSize) || 1000);
    var riskPct = Math.max(0.1, Math.min(10, Number(o.riskPct) || 1));
    var spreadBps = Math.max(0, Number(o.spreadBps) || 1);
    var slAtr = Number((strat.params && strat.params.slAtr) || 1.5);
    var rr = Number((strat.params && strat.params.rr) || 2.0);
    var dp = decimalsFor(o.pair || 'XAUUSD');

    var res = computeSignals(candles, strat);
    var sigs = res.signals, atr = res.atr;
    var trades = [];
    var eq = 0, peak = 0, maxDdR = 0;
    var equityCurve = [{ idx: 0, r: 0, usd: balance }];
    var open = null;

    for (var i = 1; i < candles.length; i++) {
      var bar = candles[i];
      // 1. Evaluate open trade (worst-case SL before TP on same candle)
      if (open) {
        var hitSl = open.dir === 'BUY' ? bar.low <= open.sl : bar.high >= open.sl;
        var hitTp = open.dir === 'BUY' ? bar.high >= open.tp : bar.low <= open.tp;
        if (hitSl || hitTp) {
          var isWin = !hitSl && hitTp;
          var rMult = isWin ? rr : -1;
          var costR = open.costR || 0;
          var netR = Number((rMult - costR).toFixed(2));
          var pnlUsd = Number((balance * (riskPct / 100) * netR).toFixed(2));
          open.exitIdx = i;
          open.exitTime = bar.time;
          open.exitPrice = Number((isWin ? open.tp : open.sl).toFixed(dp));
          open.result = isWin ? 'WIN' : 'LOSS';
          open.r = netR;
          open.pnlUsd = pnlUsd;
          trades.push(open);
          eq += netR;
          if (eq > peak) peak = eq;
          if (peak - eq > maxDdR) maxDdR = peak - eq;
          equityCurve.push({ idx: i, r: Number(eq.toFixed(2)), usd: Number((balance * (1 + eq * (riskPct / 100))).toFixed(2)) });
          open = null;
        }
      }
      // 2. Open on bar[i].open from closed bar[i-1] signal (zero lookahead!)
      if (!open && sigs[i - 1] && atr[i - 1] > 0) {
        var sig = sigs[i - 1];
        var entry = bar.open;
        var slDist = atr[i - 1] * slAtr;
        var tpDist = slDist * rr;
        var spreadPx = entry * (spreadBps / 10000);
        open = {
          id: uid('bt'),
          entryIdx: i,
          entryTime: bar.time,
          dir: sig.dir,
          entry: Number(entry.toFixed(dp)),
          sl: Number((sig.dir === 'BUY' ? entry - slDist : entry + slDist).toFixed(dp)),
          tp: Number((sig.dir === 'BUY' ? entry + tpDist : entry - tpDist).toFixed(dp)),
          reason: sig.reason,
          costR: slDist > 0 ? Math.min(0.25, spreadPx / slDist) : 0
        };
      }
    }

    var wins = trades.filter(function (t) { return t.result === 'WIN'; });
    var losses = trades.filter(function (t) { return t.result === 'LOSS'; });
    var grossWinR = wins.reduce(function (s, t) { return s + Math.max(0, t.r); }, 0);
    var grossLossR = Math.abs(losses.reduce(function (s, t) { return s + Math.min(0, t.r); }, 0));
    var pf = grossLossR > 0 ? Number((grossWinR / grossLossR).toFixed(2)) : (grossWinR > 0 ? 99 : 0);
    var netR = Number(eq.toFixed(2));
    var netUsd = Number((trades.reduce(function (s, t) { return s + t.pnlUsd; }, 0)).toFixed(2));

    return {
      strategyId: strat.id,
      strategyName: strat.name,
      pair: normPair(o.pair),
      timeframe: TF_LABELS[normTf(o.tf)] || '15m',
      barsTested: candles.length,
      totalTrades: trades.length,
      wins: wins.length,
      losses: losses.length,
      openAtEnd: Boolean(open),
      winRatePct: trades.length ? Math.round((wins.length / trades.length) * 100) : 0,
      profitFactor: pf,
      netR: netR,
      netUsd: netUsd,
      netPct: Number((netR * riskPct).toFixed(2)),
      maxDdR: Number(maxDdR.toFixed(2)),
      maxDdPct: Number((maxDdR * riskPct).toFixed(2)),
      expectancyR: trades.length ? Number((netR / trades.length).toFixed(2)) : 0,
      trades: trades,
      equityCurve: equityCurve,
      testedAt: new Date().toISOString()
    };
  }

  // ── Editable Drawings Persistence ─────────────────────────────────────────
  function getAllDrawingsMap() {
    var m = readJson(DRAWINGS_KEY, {});
    return m && typeof m === 'object' ? m : {};
  }
  function getDrawings(pair) {
    var m = getAllDrawingsMap();
    var arr = m[normPair(pair)];
    return Array.isArray(arr) ? arr : [];
  }
  function setDrawings(pair, list) {
    var m = getAllDrawingsMap();
    m[normPair(pair)] = Array.isArray(list) ? list : [];
    writeJson(DRAWINGS_KEY, m);
    return m[normPair(pair)];
  }
  function addDrawing(pair, d) {
    var list = getDrawings(pair);
    var entry = Object.assign({
      id: uid('drw'),
      type: 'hline',
      color: '#00FF88',
      style: 'solid',
      label: '',
      locked: false,
      createdAt: new Date().toISOString()
    }, d || {});
    list.push(entry);
    setDrawings(pair, list);
    return entry;
  }
  function updateDrawing(pair, id, patch) {
    var list = getDrawings(pair);
    var found = null;
    list = list.map(function (d) {
      if (d && d.id === id) {
        found = Object.assign({}, d, patch || {});
        return found;
      }
      return d;
    });
    setDrawings(pair, list);
    return found;
  }
  function removeDrawing(pair, id) {
    var list = getDrawings(pair).filter(function (d) { return d && d.id !== id; });
    setDrawings(pair, list);
    return list;
  }
  function autoPlotZones(pair, candles) {
    if (!Array.isArray(candles) || candles.length < 20) return [];
    var recent = candles.slice(-60);
    var atr = calcATR(recent, 14);
    var lastAtr = atr[atr.length - 1] || (recent[recent.length - 1].close * 0.003);
    var added = [];
    // Find latest clean Demand OB & Supply OB & FVG
    var foundDem = false, foundSup = false, foundFvg = false;
    for (var i = recent.length - 3; i >= 1; i--) {
      var prev = recent[i], next = recent[i + 1];
      var imp = Math.abs(next.close - next.open);
      if (!foundDem && imp >= lastAtr * 0.8 && prev.close < prev.open && next.close > prev.high) {
        added.push(addDrawing(pair, {
          type: 'box',
          color: '#00FF88',
          style: 'solid',
          label: 'Demand OB',
          t1: prev.time,
          t2: recent[recent.length - 1].time,
          p1: prev.low,
          p2: prev.high,
          auto: true
        }));
        foundDem = true;
      } else if (!foundSup && imp >= lastAtr * 0.8 && prev.close > prev.open && next.close < prev.low) {
        added.push(addDrawing(pair, {
          type: 'box',
          color: '#FF4444',
          style: 'solid',
          label: 'Supply OB',
          t1: prev.time,
          t2: recent[recent.length - 1].time,
          p1: prev.low,
          p2: prev.high,
          auto: true
        }));
        foundSup = true;
      }
      if (!foundFvg && i >= 2) {
        var a = recent[i - 2], c = recent[i];
        if (a.high < c.low && (c.low - a.high) >= lastAtr * 0.25) {
          added.push(addDrawing(pair, {
            type: 'box',
            color: '#38BDF8',
            style: 'dashed',
            label: 'Bullish FVG',
            t1: a.time,
            t2: recent[recent.length - 1].time,
            p1: a.high,
            p2: c.low,
            auto: true
          }));
          foundFvg = true;
        } else if (a.low > c.high && (a.low - c.high) >= lastAtr * 0.25) {
          added.push(addDrawing(pair, {
            type: 'box',
            color: '#F59E0B',
            style: 'dashed',
            label: 'Bearish FVG',
            t1: a.time,
            t2: recent[recent.length - 1].time,
            p1: c.high,
            p2: a.low,
            auto: true
          }));
          foundFvg = true;
        }
      }
      if (foundDem && foundSup && foundFvg) break;
    }
    return added;
  }

  // ── Paper Trades & Proposals ──────────────────────────────────────────────
  function getProposals() {
    var list = readJson(PROPOSALS_KEY, []);
    return Array.isArray(list) ? list : [];
  }
  function saveProposals(list) {
    writeJson(PROPOSALS_KEY, list.slice(0, 50));
    return list;
  }
  function getPaperTrades() {
    var list = readJson(PAPER_KEY, []);
    return Array.isArray(list) ? list : [];
  }
  function savePaperTrades(list) {
    writeJson(PAPER_KEY, list.slice(0, 200));
    return list;
  }
  function getMonitorCfg() {
    return Object.assign({ enabled: false, pair: 'BTCUSD', tf: '15', strategyId: 'ema_9_21_rsi', riskPct: 1, accountSize: 1000 }, readJson(MONITOR_KEY, {}) || {});
  }
  function saveMonitorCfg(patch) {
    var next = Object.assign(getMonitorCfg(), patch || {});
    writeJson(MONITOR_KEY, next);
    return next;
  }

  function createProposalFromTrigger(pair, tf, strat, candle, atrVal, reason, cfg) {
    var dp = decimalsFor(pair);
    var slAtr = Number((strat.params && strat.params.slAtr) || 1.5);
    var rr = Number((strat.params && strat.params.rr) || 2.0);
    var entry = Number(candle.close.toFixed(dp));
    var slDist = Math.max(entry * 0.0005, (atrVal || entry * 0.003) * slAtr);
    var isBuy = reason.dir === 'BUY';
    var sl = Number((isBuy ? entry - slDist : entry + slDist).toFixed(dp));
    var tp1 = Number((isBuy ? entry + slDist * rr : entry - slDist * rr).toFixed(dp));
    var tp2 = Number((isBuy ? entry + slDist * (rr + 1) : entry - slDist * (rr + 1)).toFixed(dp));
    var bal = Number((cfg && cfg.accountSize) || 1000);
    var riskPct = Number((cfg && cfg.riskPct) || 1);
    var riskUsd = Number((bal * (riskPct / 100)).toFixed(2));
    var prop = {
      id: uid('prop'),
      pair: normPair(pair),
      tf: TF_LABELS[normTf(tf)] || '15m',
      direction: reason.dir,
      strategyId: strat.id,
      strategyName: strat.name,
      entry: entry,
      sl: sl,
      tp1: tp1,
      tp2: tp2,
      rr: '1:' + rr.toFixed(1),
      riskUsd: riskUsd,
      riskPct: riskPct,
      reason: reason.reason,
      candleTime: candle.time,
      status: 'PENDING',
      createdAt: new Date().toISOString()
    };
    var list = getProposals();
    // Dedupe same candle & strategy
    if (list.some(function (x) { return x && x.pair === prop.pair && x.strategyId === prop.strategyId && x.candleTime === prop.candleTime; })) {
      return null;
    }
    list.unshift(prop);
    saveProposals(list);
    return prop;
  }

  function approveProposal(id) {
    var props = getProposals();
    var p = props.find(function (x) { return x && x.id === id; });
    if (!p || p.status !== 'PENDING') return null;
    p.status = 'APPROVED';
    p.decidedAt = new Date().toISOString();
    saveProposals(props);

    var paper = getPaperTrades();
    var trade = {
      id: uid('pt'),
      proposalId: p.id,
      pair: p.pair,
      tf: p.tf,
      direction: p.direction,
      strategyName: p.strategyName,
      entry: p.entry,
      sl: p.sl,
      tp1: p.tp1,
      tp2: p.tp2,
      rr: p.rr,
      riskUsd: p.riskUsd,
      reason: p.reason,
      status: 'OPEN',
      pnlR: 0,
      pnlUsd: 0,
      openedAt: new Date().toISOString(),
      closedAt: null
    };
    paper.unshift(trade);
    savePaperTrades(paper);
    return trade;
  }

  function dismissProposal(id) {
    var props = getProposals();
    var p = props.find(function (x) { return x && x.id === id; });
    if (!p) return null;
    p.status = 'DISMISSED';
    p.decidedAt = new Date().toISOString();
    saveProposals(props);
    return p;
  }

  function closePaperTrade(id, result, closePrice) {
    var list = getPaperTrades();
    var t = list.find(function (x) { return x && x.id === id; });
    if (!t || t.status !== 'OPEN') return null;
    var px = Number.isFinite(Number(closePrice)) ? Number(closePrice) : t.entry;
    var slDist = Math.abs(t.entry - t.sl);
    var r = result === 'WIN' ? Number((Math.abs(t.tp1 - t.entry) / (slDist || 1)).toFixed(2))
      : result === 'LOSS' ? -1
      : result === 'BE' ? 0
      : (slDist > 0 ? Number((((t.direction === 'BUY' ? (px - t.entry) : (t.entry - px)) / slDist)).toFixed(2)) : 0);
    t.status = result || (r > 0 ? 'WIN' : r < 0 ? 'LOSS' : 'BE');
    t.closePrice = px;
    t.pnlR = r;
    t.pnlUsd = Number((t.riskUsd * r).toFixed(2));
    t.closedAt = new Date().toISOString();
    savePaperTrades(list);
    return t;
  }

  function getPaperStats() {
    var list = getPaperTrades();
    var closed = list.filter(function (x) { return x && x.status !== 'OPEN'; });
    var wins = closed.filter(function (x) { return x.status === 'WIN' || x.pnlR > 0; }).length;
    var losses = closed.filter(function (x) { return x.status === 'LOSS' || x.pnlR < 0; }).length;
    var netUsd = Number(closed.reduce(function (s, x) { return s + (Number(x.pnlUsd) || 0); }, 0).toFixed(2));
    var netR = Number(closed.reduce(function (s, x) { return s + (Number(x.pnlR) || 0); }, 0).toFixed(2));
    return {
      total: list.length,
      open: list.filter(function (x) { return x && x.status === 'OPEN'; }).length,
      wins: wins,
      losses: losses,
      winRatePct: (wins + losses) ? Math.round((wins / (wins + losses)) * 100) : null,
      netUsd: netUsd,
      netR: netR
    };
  }

  // ── Canvas Candlestick + Interactive Editable Drawing Chart Renderer ──────
  function createChartWidget(canvas, opts) {
    var state = {
      pair: normPair((opts && opts.pair) || 'XAUUSD'),
      tf: normTf((opts && opts.tf) || '15'),
      candles: [],
      source: '',
      historicalOnly: false,
      visibleCount: 90,
      panOffset: 0, // bars from right edge
      tool: 'select', // select | hline | trend | box | fib | text
      selectedId: null,
      draft: null, // active two-point creation
      drag: null, // { mode: 'pan'|'move'|'p1'|'p2', startX, startY, orig }
      crosshair: null, // { x, y, idx, price }
      indicators: [],
      backtest: null,
      onChange: (opts && opts.onChange) || function () {},
      onSelectDrawing: (opts && opts.onSelectDrawing) || function () {},
      onCrosshair: (opts && opts.onCrosshair) || function () {},
      onPriceClick: (opts && opts.onPriceClick) || function () {}
    };

    var PAD = { top: 18, right: 68, bottom: 26, left: 10 };

    function getPlot() {
      var rect = canvas.getBoundingClientRect();
      var w = Math.max(200, rect.width || canvas.width || 360);
      var h = Math.max(180, rect.height || canvas.height || 260);
      var hasRsi = state.indicators.some(function (ind) { return ind.type === 'rsi'; });
      var rsiH = hasRsi ? Math.round(h * 0.22) : 0;
      var mainH = h - PAD.top - PAD.bottom - rsiH - (hasRsi ? 10 : 0);
      return { w: w, h: h, pw: w - PAD.left - PAD.right, ph: mainH, rsiTop: PAD.top + mainH + 10, rsiH: rsiH, hasRsi: hasRsi };
    }

    function getWindow(candles) {
      var n = candles.length;
      if (!n) return { start: 0, end: 0, slice: [] };
      var count = Math.max(20, Math.min(n, state.visibleCount));
      var maxOffset = Math.max(0, n - count);
      state.panOffset = Math.max(0, Math.min(maxOffset, Math.round(state.panOffset)));
      var end = n - state.panOffset;
      var start = Math.max(0, end - count);
      return { start: start, end: end, slice: candles.slice(start, end) };
    }

    function getScale(plot, win) {
      var minP = Infinity, maxP = -Infinity;
      win.slice.forEach(function (c) {
        if (c.low < minP) minP = c.low;
        if (c.high > maxP) maxP = c.high;
      });
      var drws = getDrawings(state.pair);
      drws.forEach(function (d) {
        if (d.type === 'hline' && Number.isFinite(d.price) && d.price > minP * 0.9 && d.price < maxP * 1.1) {
          minP = Math.min(minP, d.price); maxP = Math.max(maxP, d.price);
        }
      });
      if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= minP) {
        minP = 0; maxP = 1;
      }
      var pad = (maxP - minP) * 0.08;
      minP -= pad; maxP += pad;
      var range = maxP - minP;
      return {
        minP: minP,
        maxP: maxP,
        range: range,
        xForIdx: function (i) {
          var step = plot.pw / Math.max(1, win.slice.length);
          return PAD.left + (i - win.start + 0.5) * step;
        },
        idxForX: function (x) {
          var step = plot.pw / Math.max(1, win.slice.length);
          return Math.max(0, Math.min(state.candles.length - 1, Math.round(win.start + (x - PAD.left) / step - 0.5)));
        },
        yForP: function (p) { return PAD.top + ((maxP - p) / range) * plot.ph; },
        pForY: function (y) { return maxP - ((y - PAD.top) / plot.ph) * range; },
        step: plot.pw / Math.max(1, win.slice.length)
      };
    }

    function timeToIdx(t) {
      var arr = state.candles;
      if (!arr.length) return 0;
      for (var i = 0; i < arr.length; i++) {
        if (arr[i].time >= t) return i;
      }
      return arr.length - 1;
    }

    function drawHandle(ctx, x, y, color) {
      ctx.save();
      ctx.fillStyle = '#000000';
      ctx.strokeStyle = color || '#00FF88';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    function render() {
      var dpr = root.devicePixelRatio || 1;
      var plot = getPlot();
      if (canvas.width !== Math.round(plot.w * dpr) || canvas.height !== Math.round(plot.h * dpr)) {
        canvas.width = Math.round(plot.w * dpr);
        canvas.height = Math.round(plot.h * dpr);
      }
      var ctx = canvas.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      var isLight = document.documentElement.getAttribute('data-theme') === 'light';
      var bg = isLight ? '#F6F7F8' : '#000000';
      var gridCol = isLight ? 'rgba(0,0,0,0.08)' : 'rgba(255,255,255,0.07)';
      var textCol = isLight ? '#333333' : '#9CA3AF';
      var dp = decimalsFor(state.pair);

      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, plot.w, plot.h);

      if (!state.candles.length) {
        ctx.fillStyle = textCol;
        ctx.font = '600 13px system-ui,sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Loading real OHLC candles for ' + state.pair + '…', plot.w / 2, plot.h / 2);
        return;
      }

      var win = getWindow(state.candles);
      var sc = getScale(plot, win);

      // Grid & price labels
      ctx.strokeStyle = gridCol;
      ctx.lineWidth = 1;
      ctx.fillStyle = textCol;
      ctx.font = '10px ui-monospace,monospace';
      ctx.textAlign = 'left';
      for (var g = 0; g <= 5; g++) {
        var gy = PAD.top + (plot.ph / 5) * g;
        var gp = sc.maxP - (sc.range / 5) * g;
        ctx.beginPath();
        ctx.moveTo(PAD.left, gy);
        ctx.lineTo(plot.w - PAD.right, gy);
        ctx.stroke();
        ctx.fillText(gp.toFixed(dp), plot.w - PAD.right + 6, gy + 3);
      }

      // Time axis
      ctx.textAlign = 'center';
      var timeSteps = 4;
      for (var ts = 0; ts < timeSteps; ts++) {
        var li = Math.floor((win.slice.length - 1) * (ts / (timeSteps - 1)));
        var bar = win.slice[li];
        if (!bar) continue;
        var tx = sc.xForIdx(win.start + li);
        ctx.fillText(fmtShortTime(bar.time), tx, plot.h - 8);
      }

      // Clip main plot for candles & overlays
      ctx.save();
      ctx.beginPath();
      ctx.rect(PAD.left, PAD.top, plot.pw, plot.ph);
      ctx.clip();

      // Overlay indicators (EMA, SMA, BB, Donchian, VWAP)
      var closes = state.candles.map(function (c) { return c.close; });
      function drawLineSeries(series, color, dash) {
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.5;
        if (dash) ctx.setLineDash([4, 4]);
        ctx.beginPath();
        var started = false;
        for (var idx = win.start; idx < win.end; idx++) {
          var v = series[idx];
          if (v == null || !Number.isFinite(v)) continue;
          var x = sc.xForIdx(idx), y = sc.yForP(v);
          if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
        }
        ctx.stroke();
        ctx.restore();
      }
      state.indicators.forEach(function (ind) {
        if (ind.type === 'ema') drawLineSeries(calcEMA(closes, ind.period || 20), ind.color || '#00FF88', false);
        else if (ind.type === 'sma') drawLineSeries(calcSMA(closes, ind.period || 20), ind.color || '#F59E0B', false);
        else if (ind.type === 'vwap') drawLineSeries(calcVWAP(state.candles), ind.color || '#38BDF8', true);
        else if (ind.type === 'bb') {
          var bb = calcBB(closes, ind.period || 20, ind.mult || 2);
          drawLineSeries(bb.upper, ind.color || '#F59E0B', true);
          drawLineSeries(bb.mid, ind.color || '#F59E0B', false);
          drawLineSeries(bb.lower, ind.color || '#F59E0B', true);
        } else if (ind.type === 'donchian') {
          var dc = calcDonchian(state.candles, ind.period || 20);
          drawLineSeries(dc.upper, ind.color || '#38BDF8', true);
          drawLineSeries(dc.lower, ind.color || '#38BDF8', true);
        }
      });

      // Candlesticks
      var cw = Math.max(2, Math.min(14, sc.step * 0.68));
      for (var i = win.start; i < win.end; i++) {
        var c = state.candles[i];
        var x = sc.xForIdx(i);
        var up = c.close >= c.open;
        var col = up ? '#00FF88' : '#FF4444';
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, sc.yForP(c.high));
        ctx.lineTo(x, sc.yForP(c.low));
        ctx.stroke();
        var topY = sc.yForP(Math.max(c.open, c.close));
        var botY = sc.yForP(Math.min(c.open, c.close));
        ctx.fillRect(x - cw / 2, topY, cw, Math.max(1.5, botY - topY));
      }

      // Backtest trade markers
      if (state.backtest && Array.isArray(state.backtest.trades)) {
        state.backtest.trades.forEach(function (t) {
          if (t.entryIdx >= win.start && t.entryIdx < win.end) {
            var ex = sc.xForIdx(t.entryIdx);
            var ey = sc.yForP(t.dir === 'BUY' ? state.candles[t.entryIdx].low : state.candles[t.entryIdx].high);
            ctx.fillStyle = t.dir === 'BUY' ? '#00FF88' : '#FF4444';
            ctx.beginPath();
            if (t.dir === 'BUY') {
              ctx.moveTo(ex, ey + 5); ctx.lineTo(ex - 5, ey + 14); ctx.lineTo(ex + 5, ey + 14);
            } else {
              ctx.moveTo(ex, ey - 5); ctx.lineTo(ex - 5, ey - 14); ctx.lineTo(ex + 5, ey - 14);
            }
            ctx.closePath();
            ctx.fill();
          }
          if (t.exitIdx >= win.start && t.exitIdx < win.end) {
            var xx = sc.xForIdx(t.exitIdx);
            var xy = sc.yForP(t.exitPrice);
            ctx.strokeStyle = t.result === 'WIN' ? '#00FF88' : '#FF4444';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(xx, xy, 4, 0, Math.PI * 2);
            ctx.stroke();
          }
        });
      }

      // Editable Drawings
      var allDrawings = getDrawings(state.pair);
      allDrawings.concat(state.draft ? [state.draft] : []).forEach(function (d) {
        var isSel = d.id === state.selectedId;
        var col = d.color || '#00FF88';
        ctx.save();
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.lineWidth = isSel ? 2.4 : 1.6;
        if (d.style === 'dashed') ctx.setLineDash([6, 4]);

        if (d.type === 'hline') {
          var hy = sc.yForP(d.price);
          ctx.beginPath();
          ctx.moveTo(PAD.left, hy);
          ctx.lineTo(plot.w - PAD.right, hy);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.font = '700 10px system-ui,sans-serif';
          ctx.textAlign = 'left';
          ctx.fillText((d.label ? d.label + ' ' : '') + Number(d.price).toFixed(dp), PAD.left + 6, hy - 4);
          if (isSel) drawHandle(ctx, plot.w - PAD.right - 22, hy, col);
        } else if (d.type === 'trend') {
          var x1 = sc.xForIdx(timeToIdx(d.t1)), y1 = sc.yForP(d.p1);
          var x2 = sc.xForIdx(timeToIdx(d.t2)), y2 = sc.yForP(d.p2);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
          if (d.label) {
            ctx.setLineDash([]);
            ctx.font = '700 10px system-ui,sans-serif';
            ctx.fillText(d.label, (x1 + x2) / 2, (y1 + y2) / 2 - 5);
          }
          if (isSel) { drawHandle(ctx, x1, y1, col); drawHandle(ctx, x2, y2, col); }
        } else if (d.type === 'box') {
          var bx1 = sc.xForIdx(timeToIdx(d.t1)), bx2 = sc.xForIdx(timeToIdx(d.t2));
          var by1 = sc.yForP(d.p1), by2 = sc.yForP(d.p2);
          var rx = Math.min(bx1, bx2), ry = Math.min(by1, by2);
          var rw = Math.max(12, Math.abs(bx2 - bx1)), rh = Math.max(6, Math.abs(by2 - by1));
          ctx.globalAlpha = 0.16;
          ctx.fillRect(rx, ry, rw, rh);
          ctx.globalAlpha = 1;
          ctx.strokeRect(rx, ry, rw, rh);
          if (d.label) {
            ctx.setLineDash([]);
            ctx.font = '700 10px system-ui,sans-serif';
            ctx.textAlign = 'left';
            ctx.fillText(d.label, rx + 5, ry + 12);
          }
          if (isSel) { drawHandle(ctx, bx1, by1, col); drawHandle(ctx, bx2, by2, col); }
        } else if (d.type === 'fib') {
          var fx1 = Math.min(sc.xForIdx(timeToIdx(d.t1)), sc.xForIdx(timeToIdx(d.t2)));
          var fx2 = Math.max(fx1 + 40, sc.xForIdx(timeToIdx(d.t2)));
          var loP = Math.min(d.p1, d.p2), hiP = Math.max(d.p1, d.p2);
          var fibLvls = [0, 0.382, 0.5, 0.618, 0.786, 1];
          fibLvls.forEach(function (lv) {
            var fp = hiP - (hiP - loP) * lv;
            var fy = sc.yForP(fp);
            ctx.globalAlpha = (lv === 0.618 || lv === 0.786) ? 1 : 0.7;
            ctx.beginPath();
            ctx.moveTo(fx1, fy);
            ctx.lineTo(fx2, fy);
            ctx.stroke();
            ctx.font = '700 9px ui-monospace,monospace';
            ctx.textAlign = 'left';
            ctx.fillText((lv * 100).toFixed(1) + '% ' + fp.toFixed(dp) + (lv === 0.618 ? ' OTE' : ''), fx1 + 4, fy - 2);
          });
          ctx.globalAlpha = 1;
          if (isSel) { drawHandle(ctx, fx1, sc.yForP(d.p1), col); drawHandle(ctx, fx2, sc.yForP(d.p2), col); }
        } else if (d.type === 'text') {
          var tx = sc.xForIdx(timeToIdx(d.t1)), ty = sc.yForP(d.p1);
          ctx.setLineDash([]);
          ctx.font = '700 11px system-ui,sans-serif';
          ctx.textAlign = 'left';
          var txt = d.label || 'Note';
          var tw = ctx.measureText(txt).width + 10;
          ctx.fillStyle = isLight ? '#FFFFFF' : '#141414';
          ctx.fillRect(tx, ty - 14, tw, 18);
          ctx.strokeRect(tx, ty - 14, tw, 18);
          ctx.fillStyle = col;
          ctx.fillText(txt, tx + 5, ty - 1);
          if (isSel) drawHandle(ctx, tx, ty, col);
        }
        ctx.restore();
      });

      // Live last price dashed line
      var lastBar = state.candles[state.candles.length - 1];
      if (lastBar) {
        var ly = sc.yForP(lastBar.close);
        ctx.save();
        ctx.strokeStyle = lastBar.close >= lastBar.open ? '#00FF88' : '#FF4444';
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(PAD.left, ly);
        ctx.lineTo(plot.w - PAD.right, ly);
        ctx.stroke();
        ctx.restore();
      }

      // Crosshair
      if (state.crosshair) {
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.28)';
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(state.crosshair.x, PAD.top);
        ctx.lineTo(state.crosshair.x, PAD.top + plot.ph);
        ctx.moveTo(PAD.left, state.crosshair.y);
        ctx.lineTo(plot.w - PAD.right, state.crosshair.y);
        ctx.stroke();
        ctx.restore();
      }
      ctx.restore();

      // Right-edge live price badge
      if (lastBar) {
        var badgeY = Math.max(PAD.top + 8, Math.min(PAD.top + plot.ph - 8, sc.yForP(lastBar.close)));
        ctx.fillStyle = lastBar.close >= lastBar.open ? '#00FF88' : '#FF4444';
        ctx.fillRect(plot.w - PAD.right + 1, badgeY - 9, PAD.right - 2, 18);
        ctx.fillStyle = '#000000';
        ctx.font = '800 10px ui-monospace,monospace';
        ctx.textAlign = 'center';
        ctx.fillText(lastBar.close.toFixed(dp), plot.w - PAD.right / 2, badgeY + 3);
      }

      // RSI Sub-pane
      if (plot.hasRsi) {
        var rsiInd = state.indicators.find(function (x) { return x.type === 'rsi'; });
        var rsiArr = calcRSI(closes, (rsiInd && rsiInd.period) || 14);
        ctx.fillStyle = isLight ? '#ECEEF2' : '#0B0B0B';
        ctx.fillRect(PAD.left, plot.rsiTop, plot.pw, plot.rsiH);
        ctx.strokeStyle = gridCol;
        ctx.strokeRect(PAD.left, plot.rsiTop, plot.pw, plot.rsiH);
        [30, 70].forEach(function (lvl) {
          var ry = plot.rsiTop + ((100 - lvl) / 100) * plot.rsiH;
          ctx.beginPath();
          ctx.moveTo(PAD.left, ry);
          ctx.lineTo(plot.w - PAD.right, ry);
          ctx.stroke();
          ctx.fillStyle = textCol;
          ctx.font = '9px ui-monospace,monospace';
          ctx.textAlign = 'left';
          ctx.fillText(String(lvl), plot.w - PAD.right + 6, ry + 3);
        });
        ctx.save();
        ctx.strokeStyle = (rsiInd && rsiInd.color) || '#A78BFA';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        var rStart = false;
        for (var ri = win.start; ri < win.end; ri++) {
          if (rsiArr[ri] == null) continue;
          var rxp = sc.xForIdx(ri);
          var ryp = plot.rsiTop + ((100 - rsiArr[ri]) / 100) * plot.rsiH;
          if (!rStart) { ctx.moveTo(rxp, ryp); rStart = true; } else ctx.lineTo(rxp, ryp);
        }
        ctx.stroke();
        ctx.restore();
      }
    }

    function hitTest(x, y) {
      if (!state.candles.length) return null;
      var plot = getPlot();
      var win = getWindow(state.candles);
      var sc = getScale(plot, win);
      var list = getDrawings(state.pair);
      for (var i = list.length - 1; i >= 0; i--) {
        var d = list[i];
        if (d.type === 'hline') {
          var hy = sc.yForP(d.price);
          if (Math.abs(y - hy) <= 9) return { d: d, mode: 'move' };
        } else if (d.type === 'trend' || d.type === 'box' || d.type === 'fib') {
          var x1 = sc.xForIdx(timeToIdx(d.t1)), y1 = sc.yForP(d.p1);
          var x2 = sc.xForIdx(timeToIdx(d.t2)), y2 = sc.yForP(d.p2);
          if (Math.hypot(x - x1, y - y1) <= 12) return { d: d, mode: 'p1' };
          if (Math.hypot(x - x2, y - y2) <= 12) return { d: d, mode: 'p2' };
          if (d.type === 'box' && x >= Math.min(x1, x2) && x <= Math.max(x1, x2) && y >= Math.min(y1, y2) && y <= Math.max(y1, y2)) {
            return { d: d, mode: 'move' };
          }
          if (d.type === 'trend') {
            var dx = x2 - x1, dy = y2 - y1, len2 = dx * dx + dy * dy;
            if (len2 > 0) {
              var proj = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / len2));
              if (Math.hypot(x - (x1 + proj * dx), y - (y1 + proj * dy)) <= 10) return { d: d, mode: 'move' };
            }
          }
        } else if (d.type === 'text') {
          var tx = sc.xForIdx(timeToIdx(d.t1)), ty = sc.yForP(d.p1);
          if (x >= tx - 4 && x <= tx + 110 && y >= ty - 18 && y <= ty + 8) return { d: d, mode: 'move' };
        }
      }
      return null;
    }

    function ptFromEvent(ev) {
      var rect = canvas.getBoundingClientRect();
      var src = ev.touches && ev.touches[0] ? ev.touches[0] : (ev.changedTouches && ev.changedTouches[0] ? ev.changedTouches[0] : ev);
      return { x: src.clientX - rect.left, y: src.clientY - rect.top };
    }

    function onDown(ev) {
      if (!state.candles.length) return;
      var pt = ptFromEvent(ev);
      var plot = getPlot();
      var win = getWindow(state.candles);
      var sc = getScale(plot, win);
      var idx = sc.idxForX(pt.x);
      var price = Number(sc.pForY(pt.y).toFixed(decimalsFor(state.pair)));
      var t = state.candles[idx] ? state.candles[idx].time : Math.floor(Date.now() / 1000);

      if (state.tool === 'hline') {
        var addedH = addDrawing(state.pair, { type: 'hline', price: price, label: 'Level', color: '#00FF88' });
        state.selectedId = addedH.id;
        state.tool = 'select';
        state.onSelectDrawing(addedH);
        state.onChange();
        render();
        return;
      }
      if (state.tool === 'text') {
        var addedT = addDrawing(state.pair, { type: 'text', t1: t, p1: price, label: 'Zone Note', color: '#F59E0B' });
        state.selectedId = addedT.id;
        state.tool = 'select';
        state.onSelectDrawing(addedT);
        state.onChange();
        render();
        return;
      }
      if (state.tool === 'trend' || state.tool === 'box' || state.tool === 'fib') {
        if (!state.draft) {
          state.draft = {
            id: 'draft',
            type: state.tool,
            t1: t, p1: price, t2: t, p2: price,
            color: state.tool === 'box' ? '#38BDF8' : state.tool === 'fib' ? '#A78BFA' : '#00FF88',
            style: state.tool === 'fib' ? 'dashed' : 'solid',
            label: state.tool === 'box' ? 'POI Zone' : state.tool === 'fib' ? 'Fib / OTE' : ''
          };
          render();
        } else {
          state.draft.t2 = t;
          state.draft.p2 = price;
          var saved = addDrawing(state.pair, {
            type: state.draft.type, t1: state.draft.t1, p1: state.draft.p1, t2: state.draft.t2, p2: state.draft.p2,
            color: state.draft.color, style: state.draft.style, label: state.draft.label
          });
          state.draft = null;
          state.selectedId = saved.id;
          state.tool = 'select';
          state.onSelectDrawing(saved);
          state.onChange();
          render();
        }
        return;
      }

      var hit = hitTest(pt.x, pt.y);
      if (hit) {
        state.selectedId = hit.d.id;
        state.onSelectDrawing(hit.d);
        if (!hit.d.locked) {
          state.drag = { mode: hit.mode, id: hit.d.id, startX: pt.x, startY: pt.y, startPrice: price, startIdx: idx, orig: Object.assign({}, hit.d) };
        }
        render();
        return;
      }

      state.selectedId = null;
      state.onSelectDrawing(null);
      state.onPriceClick(price, state.candles[idx]);
      state.drag = { mode: 'pan', startX: pt.x, startOffset: state.panOffset, step: sc.step };
      render();
    }

    function onMove(ev) {
      if (!state.candles.length) return;
      var pt = ptFromEvent(ev);
      var plot = getPlot();
      var win = getWindow(state.candles);
      var sc = getScale(plot, win);
      var idx = sc.idxForX(pt.x);
      var price = Number(sc.pForY(pt.y).toFixed(decimalsFor(state.pair)));
      var t = state.candles[idx] ? state.candles[idx].time : Math.floor(Date.now() / 1000);

      state.crosshair = { x: pt.x, y: pt.y, idx: idx, price: price };
      state.onCrosshair({ price: price, candle: state.candles[idx] });

      if (state.draft) {
        state.draft.t2 = t;
        state.draft.p2 = price;
        render();
        return;
      }
      if (state.drag) {
        if (state.drag.mode === 'pan') {
          var deltaBars = (pt.x - state.drag.startX) / Math.max(2, state.drag.step);
          state.panOffset = state.drag.startOffset + deltaBars;
        } else {
          var orig = state.drag.orig;
          var dp = decimalsFor(state.pair);
          var diffP = price - state.drag.startPrice;
          if (state.drag.mode === 'p1') {
            updateDrawing(state.pair, state.drag.id, { t1: t, p1: Number(price.toFixed(dp)) });
          } else if (state.drag.mode === 'p2') {
            updateDrawing(state.pair, state.drag.id, { t2: t, p2: Number(price.toFixed(dp)) });
          } else if (orig.type === 'hline') {
            updateDrawing(state.pair, state.drag.id, { price: Number((orig.price + diffP).toFixed(dp)) });
          } else if (orig.type === 'text') {
            updateDrawing(state.pair, state.drag.id, { t1: t, p1: Number(price.toFixed(dp)) });
          } else {
            var dIdx = idx - state.drag.startIdx;
            var i1 = Math.max(0, Math.min(state.candles.length - 1, timeToIdx(orig.t1) + dIdx));
            var i2 = Math.max(0, Math.min(state.candles.length - 1, timeToIdx(orig.t2) + dIdx));
            updateDrawing(state.pair, state.drag.id, {
              t1: state.candles[i1].time,
              t2: state.candles[i2].time,
              p1: Number((orig.p1 + diffP).toFixed(dp)),
              p2: Number((orig.p2 + diffP).toFixed(dp))
            });
          }
          var updated = getDrawings(state.pair).find(function (x) { return x.id === state.drag.id; });
          if (updated) state.onSelectDrawing(updated);
        }
      }
      render();
    }

    function onUp() {
      if (state.drag && state.drag.mode !== 'pan') state.onChange();
      state.drag = null;
    }

    function onWheel(ev) {
      ev.preventDefault();
      var delta = ev.deltaY > 0 ? 12 : -12;
      state.visibleCount = Math.max(25, Math.min(state.candles.length || 300, state.visibleCount + delta));
      render();
    }

    canvas.addEventListener('mousedown', onDown);
    root.addEventListener('mousemove', onMove);
    root.addEventListener('mouseup', onUp);
    canvas.addEventListener('mouseleave', function () { state.crosshair = null; render(); });
    canvas.addEventListener('wheel', onWheel, { passive: false });
    canvas.addEventListener('touchstart', function (ev) { if (ev.touches.length === 1) onDown(ev); }, { passive: true });
    canvas.addEventListener('touchmove', function (ev) { if (state.drag || state.draft) { ev.preventDefault(); onMove(ev); } }, { passive: false });
    canvas.addEventListener('touchend', onUp, { passive: true });

    var onResize = function () { render(); };
    root.addEventListener('resize', onResize);

    return {
      render: render,
      setData: function (pair, tf, candles, meta) {
        state.pair = normPair(pair);
        state.tf = normTf(tf);
        state.candles = Array.isArray(candles) ? candles : [];
        state.source = (meta && meta.source) || '';
        state.historicalOnly = Boolean(meta && meta.historicalOnly);
        render();
      },
      setTool: function (tool) { state.tool = tool || 'select'; state.draft = null; render(); },
      setIndicators: function (list) { state.indicators = Array.isArray(list) ? list : []; render(); },
      setBacktest: function (bt) { state.backtest = bt || null; render(); },
      selectDrawing: function (id) {
        state.selectedId = id || null;
        var found = id ? getDrawings(state.pair).find(function (x) { return x.id === id; }) : null;
        state.onSelectDrawing(found || null);
        render();
      },
      zoom: function (delta) {
        state.visibleCount = Math.max(25, Math.min(state.candles.length || 300, state.visibleCount + delta));
        render();
      },
      resetView: function () { state.visibleCount = 90; state.panOffset = 0; render(); },
      jumpToIdx: function (idx) {
        var n = state.candles.length;
        if (!n) return;
        state.panOffset = Math.max(0, n - idx - Math.round(state.visibleCount / 2));
        render();
      },
      getState: function () { return state; },
      destroy: function () {
        root.removeEventListener('mousemove', onMove);
        root.removeEventListener('mouseup', onUp);
        root.removeEventListener('resize', onResize);
      }
    };
  }

  function renderEquityCanvas(canvas, equityCurve) {
    if (!canvas || !Array.isArray(equityCurve) || equityCurve.length < 2) return;
    var dpr = root.devicePixelRatio || 1;
    var w = Math.max(200, canvas.clientWidth || 320);
    var h = Math.max(80, canvas.clientHeight || 110);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0B0B0B';
    ctx.fillRect(0, 0, w, h);

    var vals = equityCurve.map(function (p) { return p.r; });
    var minV = Math.min(0, Math.min.apply(null, vals));
    var maxV = Math.max(1, Math.max.apply(null, vals));
    var span = Math.max(0.5, maxV - minV);
    var pad = 12;
    var xFor = function (i) { return pad + ((w - pad * 2) * i) / (equityCurve.length - 1); };
    var yFor = function (v) { return h - pad - ((v - minV) / span) * (h - pad * 2); };

    // Zero baseline
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(pad, yFor(0));
    ctx.lineTo(w - pad, yFor(0));
    ctx.stroke();
    ctx.setLineDash([]);

    var lastR = vals[vals.length - 1];
    ctx.strokeStyle = lastR >= 0 ? '#00FF88' : '#FF4444';
    ctx.lineWidth = 2;
    ctx.beginPath();
    equityCurve.forEach(function (pt, idx) {
      if (idx === 0) ctx.moveTo(xFor(idx), yFor(pt.r));
      else ctx.lineTo(xFor(idx), yFor(pt.r));
    });
    ctx.stroke();
  }

  async function fetchCandles(pair, tf, count) {
    var url = '/api/chart?pair=' + encodeURIComponent(normPair(pair)) +
      '&interval=' + encodeURIComponent(normTf(tf)) +
      '&count=' + encodeURIComponent(count || 280) + '&allowHistorical=1';
    var res = await fetch(url, { cache: 'no-store' });
    var data = await res.json();
    if (!res.ok || !data || !Array.isArray(data.candles)) {
      throw new Error((data && data.error) || 'Could not load candles');
    }
    return data;
  }

  function formatProposalShareUrl(prop) {
    var lines = [
      '◈ DUM PAPER-TRADE PROPOSAL · ' + prop.pair + ' (' + prop.tf + ')',
      'Direction: ' + prop.direction,
      'Strategy: ' + prop.strategyName,
      'Entry: ' + prop.entry,
      'SL: ' + prop.sl,
      'TP1: ' + prop.tp1,
      'TP2: ' + prop.tp2,
      'R:R: ' + prop.rr + ' · Paper Risk: $' + prop.riskUsd,
      'Trigger: ' + prop.reason
    ];
    return 'https://wa.me/?text=' + encodeURIComponent(lines.join('\n'));
  }

  root.DagboDumStudio = {
    COLOR_PALETTE: COLOR_PALETTE,
    TF_LABELS: TF_LABELS,
    decimalsFor: decimalsFor,
    normPair: normPair,
    normTf: normTf,
    fmtWat: fmtWat,
    colorNameToHex: colorNameToHex,
    getStrategies: getStrategies,
    saveStrategy: saveStrategy,
    deleteStrategy: deleteStrategy,
    compileStrategyFromPrompt: compileStrategyFromPrompt,
    generatePineScript: generatePineScript,
    generateJsRuleCode: generateJsRuleCode,
    computeSignals: computeSignals,
    runBacktest: runBacktest,
    getDrawings: getDrawings,
    setDrawings: setDrawings,
    addDrawing: addDrawing,
    updateDrawing: updateDrawing,
    removeDrawing: removeDrawing,
    autoPlotZones: autoPlotZones,
    getProposals: getProposals,
    getPaperTrades: getPaperTrades,
    getMonitorCfg: getMonitorCfg,
    saveMonitorCfg: saveMonitorCfg,
    createProposalFromTrigger: createProposalFromTrigger,
    approveProposal: approveProposal,
    dismissProposal: dismissProposal,
    closePaperTrade: closePaperTrade,
    getPaperStats: getPaperStats,
    createChartWidget: createChartWidget,
    renderEquityCanvas: renderEquityCanvas,
    fetchCandles: fetchCandles,
    formatProposalShareUrl: formatProposalShareUrl
  };
})(typeof window !== 'undefined' ? window : globalThis);
