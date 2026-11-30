'use strict';

const DIRECTIONS = new Set(['BUY', 'SELL']);

function finite(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function unavailable(reason) {
  return { status: 'UNAVAILABLE', direction: 'WAIT', reason };
}

function normalizeCandles(input) {
  if (!Array.isArray(input) || input.length < 12) {
    throw new Error('At least 12 candles are required for independent news-spike analysis.');
  }
  const rows = input.map((candle, index) => {
    const open = finite(candle && candle.open);
    const high = finite(candle && candle.high);
    const low = finite(candle && candle.low);
    const close = finite(candle && candle.close);
    const volume = finite(candle && (candle.volume ?? candle.v));
    if ([open, high, low, close].some(v => v === null || v <= 0) ||
        high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
      throw new Error('Invalid OHLC candle at index ' + index + '.');
    }
    return { open, high, low, close, volume };
  });
  return rows;
}

function analyzeVolatility(candles) {
  const ranges = candles.map(c => c.high - c.low);
  const recent = ranges.slice(-3).reduce((a, b) => a + b, 0) / 3;
  const baseline = ranges.slice(0, -3).reduce((a, b) => a + b, 0) / (ranges.length - 3);
  if (!(baseline > 0)) return unavailable('Insufficient valid range history.');
  return {
    status: 'AVAILABLE',
    direction: 'WAIT',
    compressed: recent <= baseline * 0.85,
    recentRange: recent,
    baselineRange: baseline
  };
}

function analyzeVolume(candles, volumeType) {
  const volumes = candles.map(c => c.volume);
  if (volumes.some(v => v === null || v < 0) || !volumes.slice(0, -1).some(v => v > 0)) {
    return unavailable('Provider did not supply usable volume data.');
  }
  const baseline = volumes.slice(0, -1).reduce((a, b) => a + b, 0) / (volumes.length - 1);
  const last = candles[candles.length - 1];
  const expanded = baseline > 0 && last.volume >= baseline * 1.25;
  return {
    status: 'AVAILABLE',
    direction: expanded ? (last.close > last.open ? 'BUY' : last.close < last.open ? 'SELL' : 'WAIT') : 'WAIT',
    expanded,
    relativeVolume: baseline > 0 ? last.volume / baseline : null,
    volumeType: volumeType || 'PROVIDER_VOLUME_UNSPECIFIED'
  };
}

function analyzeStructure(candles) {
  const last = candles[candles.length - 1];
  const prior = candles.slice(0, -1);
  const priorHigh = Math.max(...prior.map(c => c.high));
  const priorLow = Math.min(...prior.map(c => c.low));
  const direction = last.high > priorHigh && last.close < priorHigh ? 'SELL' :
    last.low < priorLow && last.close > priorLow ? 'BUY' : 'WAIT';
  return { status: 'AVAILABLE', direction, sweptHigh: direction === 'SELL', sweptLow: direction === 'BUY' };
}

function analyzeTrend(candles) {
  const closes = candles.map(c => c.close);
  const ema = (values, period) => {
    const alpha = 2 / (period + 1);
    return values.reduce((value, price, index) => index ? price * alpha + value * (1 - alpha) : price, values[0]);
  };
  const fast = ema(closes, 5);
  const slow = ema(closes, 9);
  const last = closes[closes.length - 1];
  const trend = fast > slow && last > fast ? 'BUY' : fast < slow && last < fast ? 'SELL' : 'WAIT';
  const first = closes[0];
  const pct = first ? (last - first) / first * 100 : 0;
  const momentum = pct > 0.01 ? 'BUY' : pct < -0.01 ? 'SELL' : 'WAIT';
  return {
    status: 'AVAILABLE',
    direction: trend,
    momentumDirection: momentum,
    emaFast: fast,
    emaSlow: slow,
    changePct: pct
  };
}

function contextualModule(value, label, now, maxAgeMs) {
  if (!value || !DIRECTIONS.has(value.direction) || !value.source || !value.observedAt) {
    return unavailable(label + ' has no sourced directional reading.');
  }
  const observed = Date.parse(value.observedAt);
  if (!Number.isFinite(observed) || observed > now + 60000 || now - observed > maxAgeMs) {
    return unavailable(label + ' reading is stale or has an invalid timestamp.');
  }
  return { status: 'AVAILABLE', direction: value.direction, source: String(value.source) };
}

function analyzeNewsSpike(input) {
  const now = Number.isFinite(input && input.now) ? input.now : Date.now();
  const candles = normalizeCandles(input && input.candles);
  const event = input && input.event;
  const eventTime = Date.parse(event && event.date);
  const eventConfirmed = !!(event && String(event.impact).toLowerCase() === 'high' &&
    event.name && Number.isFinite(eventTime) && eventTime >= now - 35 * 60000 &&
    eventTime <= now + 70 * 60000);

  const volatility = analyzeVolatility(candles);
  const volume = analyzeVolume(candles, input && input.volumeType);
  const structure = analyzeStructure(candles);
  const technical = analyzeTrend(candles);
  const fundamental = contextualModule(input && input.fundamental, 'Fundamental analysis', now, 60 * 60000);
  const sentiment = contextualModule(input && input.sentiment, 'Sentiment analysis', now, 30 * 60000);
  const crossMarket = contextualModule(input && input.crossMarket, 'Cross-market analysis', now, 15 * 60000);

  const modules = {
    fundamental, volume, sentiment, volatility, liquidity: structure,
    technical, crossMarket,
    event: eventConfirmed ? { status: 'AVAILABLE', confirmed: true } :
      unavailable('No verified high-impact event in the active analysis window.')
  };

  const directionalVotes = [
    fundamental.direction, sentiment.direction, structure.direction,
    volume.direction, technical.direction, technical.momentumDirection,
    crossMarket.direction
  ].filter(direction => DIRECTIONS.has(direction));
  const buys = directionalVotes.filter(direction => direction === 'BUY').length;
  const sells = directionalVotes.filter(direction => direction === 'SELL').length;
  const majority = Math.max(buys, sells);
  const direction = majority >= 3 && buys !== sells ? (buys > sells ? 'BUY' : 'SELL') : 'WAIT';
  const contextualVotes = [fundamental.direction, sentiment.direction, crossMarket.direction]
    .filter(value => DIRECTIONS.has(value)).length;

  const spikeChecks = [
    eventConfirmed,
    volatility.status === 'AVAILABLE' && volatility.compressed,
    structure.status === 'AVAILABLE' && structure.direction !== 'WAIT',
    volume.status === 'AVAILABLE' && volume.expanded,
    input && input.activeSession === true,
    crossMarket.status === 'AVAILABLE' && crossMarket.direction !== 'WAIT'
  ];
  const availableChecks = [
    true,
    volatility.status === 'AVAILABLE',
    structure.status === 'AVAILABLE',
    volume.status === 'AVAILABLE',
    typeof (input && input.activeSession) === 'boolean',
    crossMarket.status === 'AVAILABLE'
  ].filter(Boolean).length;
  const confirmations = spikeChecks.filter(Boolean).length;
  const ratio = availableChecks ? confirmations / availableChecks : 0;
  const spikeGrade = confirmations >= 4 && ratio >= 0.7 ? 'HIGH' :
    confirmations >= 3 && ratio >= 0.5 ? 'ELEVATED' : 'LOW / INSUFFICIENT';

  return {
    version: 1,
    generatedAt: new Date(now).toISOString(),
    pair: String(input && input.pair || ''),
    event: eventConfirmed ? { name: event.name, currency: event.currency || 'GLOBAL', date: new Date(eventTime).toISOString() } : null,
    spike: { grade: spikeGrade, confirmations, availableChecks, isProbability: false },
    direction: {
      bias: direction,
      confirmations: majority,
      availableVotes: directionalVotes.length,
      buyVotes: buys,
      sellVotes: sells,
      contextualConfirmations: contextualVotes,
      tradeSignalEligible: direction !== 'WAIT' && majority >= 3 && contextualVotes >= 1
    },
    modules
  };
}

module.exports = { analyzeNewsSpike, normalizeCandles };
