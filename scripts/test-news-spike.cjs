'use strict';

const assert = require('assert');
const { analyzeNewsSpike } = require('../lib/news-spike/engine');

function candles(direction) {
  return Array.from({ length: 12 }, (_, i) => {
    const base = 100 + (direction === 'BUY' ? i * 0.5 : direction === 'SELL' ? -i * 0.5 : 0);
    const open = base;
    const close = base + (direction === 'BUY' ? 0.2 : direction === 'SELL' ? -0.2 : 0.02);
    return { open, high: Math.max(open, close) + 0.1, low: Math.min(open, close) - 0.1, close, volume: 100 + i };
  });
}

const now = Date.parse('2026-11-30T12:00:00Z');
const event = { name: 'CPI', currency: 'USD', impact: 'High', date: new Date(now + 10 * 60000).toISOString() };
const result = analyzeNewsSpike({ pair: 'XAUUSD', candles: candles('BUY'), event, now, activeSession: true });

assert.strictEqual(result.version, 1);
assert.strictEqual(result.spike.isProbability, false);
assert.ok(['HIGH', 'ELEVATED', 'LOW / INSUFFICIENT'].includes(result.spike.grade));
assert.strictEqual(result.modules.sentiment.status, 'UNAVAILABLE');
assert.strictEqual(result.modules.fundamental.status, 'UNAVAILABLE');
assert.strictEqual(result.direction.tradeSignalEligible, false, 'Technical-only votes must not become a trade signal.');

const invalid = candles('BUY');
invalid[3].high = 1;
assert.throws(() => analyzeNewsSpike({ candles: invalid, event, now }), /Invalid OHLC candle/);
assert.throws(() => analyzeNewsSpike({ candles: candles('BUY').slice(0, 5), event, now }), /At least 12 candles/);

const withContext = analyzeNewsSpike({
  pair: 'GBPUSD', candles: candles('BUY'), event, now, activeSession: true,
  fundamental: { direction: 'BUY', source: 'verified event mapping', observedAt: new Date(now).toISOString() },
  sentiment: { direction: 'BUY', source: 'verified sentiment feed', observedAt: new Date(now).toISOString() },
  crossMarket: { direction: 'BUY', source: 'validated peer prices', observedAt: new Date(now).toISOString() }
});
assert.strictEqual(withContext.direction.bias, 'BUY');
assert.strictEqual(withContext.direction.tradeSignalEligible, true);
assert.strictEqual(withContext.modules.fundamental.status, 'AVAILABLE');

console.log('News spike engine tests passed.');
