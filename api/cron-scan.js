const webpush = require("web-push");
const { Redis } = require("@upstash/redis");
const crypto = require("crypto");
const confluence = require("../public/dagbo-confluence.js");
const { fetchFcsCalendarEvents } = require("../lib/fcs-calendar");

const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.UPSTASH_REDIS_REST_TOKEN
});

const SYMBOLS = {
  XAUUSD: "XAU/USD", GOLD: "XAU/USD", XAGUSD: "XAG/USD", SILVER: "XAG/USD", DXY: "DXY",
  EURUSD: "EUR/USD", GBPUSD: "GBP/USD", USDJPY: "USD/JPY",
  GBPJPY: "GBP/JPY", AUDUSD: "AUD/USD", USDCHF: "USD/CHF",
  USDCAD: "USD/CAD", NZDUSD: "NZD/USD", EURJPY: "EUR/JPY", EURGBP: "EUR/GBP",
  EURCHF: "EUR/CHF", EURAUD: "EUR/AUD", EURCAD: "EUR/CAD", EURNZD: "EUR/NZD",
  GBPCHF: "GBP/CHF", GBPAUD: "GBP/AUD", GBPCAD: "GBP/CAD", GBPNZD: "GBP/NZD",
  AUDJPY: "AUD/JPY", AUDCHF: "AUD/CHF", AUDCAD: "AUD/CAD", AUDNZD: "AUD/NZD",
  NZDJPY: "NZD/JPY", NZDCHF: "NZD/CHF", NZDCAD: "NZD/CAD",
  CADJPY: "CAD/JPY", CADCHF: "CAD/CHF", CHFJPY: "CHF/JPY",
  BTCUSD: "BTC/USD", BTC: "BTC/USD", ETHUSD: "ETH/USD", ETH: "ETH/USD"
};
const DEFAULT_PAIRS = ["XAUUSD","EURUSD","GBPUSD","BTCUSD"];
// Scan a bounded rotating batch on each scheduler run. Four concurrent pairs
// cover a five-pair default watchlist within two cycles without flooding the provider.
const MAX_PAIRS = 4;
const MAX_HTF_PAIRS = 8;

async function selectRotatingBatch(redisKey, pairs, limit) {
  const unique = Array.from(new Set(pairs));
  if (unique.length <= limit) return unique;
  let cursor = Number(await redis.get(redisKey));
  if (!Number.isInteger(cursor) || cursor < 0) cursor = 0;
  const start = cursor % unique.length;
  const batch = [];
  for (let i = 0; i < Math.min(limit, unique.length); i++) {
    batch.push(unique[(start + i) % unique.length]);
  }
  await redis.set(redisKey, String((start + batch.length) % unique.length), { ex: 60 * 60 * 24 * 30 });
  return batch;
}

function isMarketOpen(pair, now = new Date()) {
  const p=String(pair||'').toUpperCase();
  if (p.includes('BTC') || p.includes('ETH')) return true;
  const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',weekday:'short',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(now);
  const v=Object.fromEntries(parts.map(x=>[x.type,x.value]));
  const day={Sun:0,Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6}[v.weekday], minute=Number(v.hour)*60+Number(v.minute);
  if (/^(US30|US100|NAS100|US500)$/.test(p)) return day>=1&&day<=5&&minute>=570&&minute<960;
  return (day===0&&minute>=1020)||(day>=1&&day<=4)||(day===5&&minute<1020);
}

async function getConfiguredPairs() {
  const ids = await redis.smembers("dagbo:push:subscriptions");
  const selected = new Set();
  for (const id of ids) {
    const raw = await redis.get("dagbo:scan:pairs:" + id);
    if (!raw) continue;
    let list = [];
    try { list = typeof raw === "string" ? JSON.parse(raw) : raw; } catch(e) {}
    if (Array.isArray(list)) {
      for (const item of list) {
        const pair = String(item).toUpperCase();
        if (SYMBOLS[pair]) selected.add(pair);
      }
    }
  }
  return selected.size ? Array.from(selected) : DEFAULT_PAIRS;
}

function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null; }
async function claimTwelveDataSlot() {
  const key = "dagbo:market:twelve:minute";
  // Share the exact same atomic quota reservation used by /api/market-data.
  // INCR + EXPIRE in separate requests can race and leave the shared counter
  // without a TTL, permanently blocking market-data requests.
  const count = Number(await redis.eval(
    "local count = redis.call('INCR', KEYS[1]); if count == 1 then redis.call('EXPIRE', KEYS[1], 60); end; return count",
    [key],
    []
  ));
  return Number.isFinite(count) && count <= 7;
}
function ema(values, period) {
  if (values.length < period) return values[values.length - 1];
  const k = 2 / (period + 1);
  let value = values[0];
  for (let i = 1; i < values.length; i++) value = values[i] * k + value * (1 - k);
  return value;
}
function rsi(values, period) {
  if (values.length <= period) return 50;
  let gain = 0, loss = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    if (diff > 0) gain += diff; else loss -= diff;
  }
  if (!loss) return 100;
  const rs = (gain / period) / (loss / period);
  return 100 - 100 / (1 + rs);
}
function analyze(candles, pair) { return confluence.analyze(candles, pair); }

function validAuth(req) {
  // Older Cron-job.org configurations may use either the dedicated cron secret
  // or the existing Signal push security value. Accept any configured alias.
  const secrets = [
    process.env.DAGBO_CRON_SECRET, process.env.CRON_SECRET,
    process.env.SIGNAL_PUSH_SECURITY, process.env.Signal_push_security,
    process.env.SIGNAL_PUSH_SECRET
  ].filter(value => typeof value === "string" && value.length > 0);
  if (!secrets.length) return false;
  const headers = req.headers || {};
  const authorization = String(headers.authorization || "").trim();
  const candidates = [
    authorization.replace(/^Bearer\s+/i, "").trim(),
    headers["x-dagbo-cron-secret"],
    headers["x-cron-secret"]
  ].filter(value => typeof value === "string" && value.trim()).map(value => value.trim());
  return candidates.some(value => secrets.some(secret => {
    const supplied = Buffer.from(value);
    const expected = Buffer.from(secret);
    return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
  }));
}
function vapidReady() {
  return !!(process.env.VAPID_SUBJECT && process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
}
async function sendToDevice(deviceId, title, body, tag, url) {
  if (!vapidReady()) return false;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const stored = await redis.get("dagbo:push:sub:" + deviceId);
  if (!stored) return false;
  // A single expired or failing device must never abort trade monitoring for
  // every other device, so delivery errors are logged and reported as false.
  try {
    const sub = typeof stored === "string" ? JSON.parse(stored) : stored;
    await webpush.sendNotification(sub, JSON.stringify({ title, body, tag, url: url || "/signals.html" }), { TTL: 900, urgency: "high" });
    return true;
  } catch (err) {
    if ([404,410].includes(err.statusCode)) {
      await redis.del("dagbo:push:sub:" + deviceId);
      await redis.srem("dagbo:push:subscriptions", deviceId);
    } else {
      console.error("Trade push delivery failed:", err.message);
    }
    return false;
  }
}
async function broadcast(title, body, tag) {
  if (!vapidReady()) return { sent: 0, failed: 0, devices: 0, error: "VAPID keys are not configured" };
  webpush.setVapidDetails(process.env.VAPID_SUBJECT, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const ids = await redis.smembers("dagbo:push:subscriptions");
  let sent = 0, failed = 0;
  for (const id of ids) {
    const raw = await redis.get("dagbo:push:sub:" + id);
    if (!raw) { await redis.srem("dagbo:push:subscriptions", id); continue; }
    try {
      const sub = typeof raw === "string" ? JSON.parse(raw) : raw;
      await webpush.sendNotification(sub, JSON.stringify({ title, body, tag, url: "/signals.html" }), { TTL: 900, urgency: "high" });
      sent++;
    } catch (err) {
      failed++;
      if ([404,410].includes(err.statusCode)) {
        await redis.del("dagbo:push:sub:" + id);
        await redis.srem("dagbo:push:subscriptions", id);
      } else console.error("Push delivery failed:", err.message);
    }
  }
  const result = { sent, failed, devices: ids.length, at: new Date().toISOString(), tag: String(tag || "") };
  await redis.set("dagbo:push:delivery:last", JSON.stringify(result), { ex: 60 * 60 * 24 * 7 });
  return result;
}
async function fetchPreNewsCandles(pair, cutoffMs, apiKey) {
  // Reuse the same provider manager as the live Signals page. This keeps
  // scheduled pre-news analysis eligible for Twelve Data -> FCS.
  const host = String(process.env.VERCEL_URL || "dagboboss.vercel.app").replace("https://", "").replace("http://", "");
  const url = "https://" + host + "/api/market-data?pair=" + encodeURIComponent(pair) + "&tf=15";
  const response = await fetch(url, { headers: { "Cache-Control": "no-cache" } });
  const data = await response.json();
  if (!response.ok || data.stale || !Array.isArray(data.values)) {
    throw new Error(data.error || "Live failover manager returned no fresh 15-minute candles for " + pair);
  }
  // Provider timestamps mark candle starts. Only candles fully closed by the
  // release-minus-15-minute cutoff are eligible for this calculation.
  const completed = data.values.map(c => {
    const raw = String(c.datetime || "");
    const t = Date.parse(raw.replace(" ", "T") + (raw.includes("Z") || /[+-]\d\d:\d\d$/.test(raw) ? "" : "Z"));
    return { candle: c, start: t, closeTime: t + 15 * 60 * 1000 };
  }).filter(x => Number.isFinite(x.start) && x.closeTime <= cutoffMs && x.start >= cutoffMs - 30 * 60 * 1000)
    .sort((a,b) => a.start - b.start);
  if (completed.length < 2) throw new Error("Need two completed 15-minute candles ending before the pre-news cutoff");
  return completed.slice(-2).map(x => x.candle);
}

function preNewsMove(candles) {
  if (!Array.isArray(candles) || candles.length !== 2) return null;
  const firstOpen = num(candles[0].open);
  const lastClose = num(candles[1].close);
  if (firstOpen === null || lastClose === null || firstOpen === 0) return null;
  const pct = (lastClose - firstOpen) / firstOpen * 100;
  const direction = pct > 0 ? "BUY" : pct < 0 ? "SELL" : "WAIT";
  return { direction, pct };
}

async function sendNewsAlerts(apiKey) {
  const now = Date.now();
  let eventsChecked = 0, newsAlerts = 0, preNewsSignals = 0;
  try {
    const rows = await fetchFcsCalendarEvents({ now: new Date(now) });

    const upcoming = rows.map(row => ({
      name: String(row.title || "Economic event").slice(0, 120),
      currency: String(row.currency || row.country || "GLOBAL").toUpperCase(),
      impact: String(row.impact || ""),
      date: new Date(row.date)
    })).filter(event => event.impact.toLowerCase() === "high" &&
      Number.isFinite(event.date.getTime()) && event.date.getTime() > now &&
      event.date.getTime() <= now + 45 * 60 * 1000);
    eventsChecked = upcoming.length;

    for (const event of upcoming) {
      const eventId = crypto.createHash("sha256")
        .update(event.name + "|" + event.currency + "|" + event.date.toISOString()).digest("hex").slice(0, 20);
      const minutesToEvent = (event.date.getTime() - now) / 60000;
      const newsKey = "dagbo:news:alert:" + eventId;
      if (minutesToEvent <= 30 && !(await redis.get(newsKey))) {
        await broadcast("📰 HIGH-IMPACT NEWS COMING",
          event.currency + " · " + event.name + " is scheduled in about " +
          Math.max(1, Math.round(minutesToEvent)) +
          " minutes. Check spreads, volatility and your risk plan. Verify the live calendar.",
          "news-event-" + eventId);
        await redis.set(newsKey, "1", { ex: 60 * 60 * 24 * 2 });
        newsAlerts++;
      }

      // Analyse the event currency, its forex crosses, plus DXY and Gold
      // as broad USD/precious-metal context. This is not USD-only analysis.
      const cutoffMs = event.date.getTime() - 15 * 60 * 1000;
      if (now < cutoffMs || now >= event.date.getTime()) continue;
      const signalKey = "dagbo:news:pre-signal:" + eventId;
      if (await redis.get(signalKey)) continue;

      const forexPairs = Object.keys(SYMBOLS).filter(pair =>
        pair.length === 6 && /^[A-Z]{6}$/.test(pair) &&
        (event.currency === "GLOBAL" || pair.includes(event.currency)));
      const preNewsPairs = Array.from(new Set(["DXY", "XAUUSD", ...forexPairs]));
      const fetched = await Promise.all(preNewsPairs.map(async pair => {
        try {
          const candles = await fetchPreNewsCandles(pair, cutoffMs, apiKey);
          return { pair, ...preNewsMove(candles) };
        } catch (err) {
          return { pair, direction: "WAIT", error: err.message };
        }
      }));
      const byPair = Object.fromEntries(fetched.map(x => [x.pair, x]));

      // For a currency-specific event, a rising BASE/QUOTE pair supports
      // strength in the base currency; a falling pair supports quote strength.
      const currencyVotes = forexPairs.map(pair => {
        const item = byPair[pair];
        if (!item || item.error || item.direction === "WAIT") return null;
        return pair.startsWith(event.currency)
          ? (item.direction === "BUY" ? 1 : -1)
          : (item.direction === "SELL" ? 1 : -1);
      }).filter(v => v !== null);
      const strengthScore = currencyVotes.reduce((sum, v) => sum + v, 0);
      const strengthPct = currencyVotes.length
        ? Math.round(Math.abs(strengthScore) / currencyVotes.length * 100) : 0;
      const currencyBias = event.currency === "GLOBAL" ? "MIXED / REVIEW MARKETS" :
        currencyVotes.length < 2 || Math.abs(strengthScore) < 2 ? "WAIT / MIXED" :
        strengthScore > 0 ? event.currency + " STRENGTH" : event.currency + " WEAKNESS";

      const movementLines = preNewsPairs.map(pair => {
        const item = byPair[pair];
        return item && !item.error
          ? pair + " " + item.direction + " (" + item.pct.toFixed(3) + "%)"
          : pair + " unavailable";
      });
      const gold = byPair.XAUUSD, dxy = byPair.DXY;
      const goldBias = gold && !gold.error ? gold.direction : "WAIT";
      const dxyBias = dxy && !dxy.error ? dxy.direction : "WAIT";
      const body = "15m-before-news analysis: " + event.currency + " " + event.name +
        ". " + event.currency + " currency bias: " + currencyBias +
        " · " + strengthPct + "% pair agreement. XAUUSD: " + goldBias +
        ". DXY: " + dxyBias +
        ". Uses two completed 15m candles from the 30-minute window ending 15m before release. " +
        movementLines.join(" · ") +
        ". Cross-market correlations can change; WAIT means evidence is mixed or insufficient. NOT A GUARANTEED TRADE; confirm spreads, chart and risk.";
      await broadcast("⚠️ PRE-NEWS BIAS — " + event.currency + " / GOLD",
        body, "pre-news-" + eventId);
      await redis.set(signalKey, "1", { ex: 60 * 60 * 24 * 2 });
      preNewsSignals++;
    }
  } catch (error) {
    console.error("DAGBO pre-news calendar check failed:", error.message);
  }
  return { eventsChecked, newsAlerts, preNewsSignals };
}
async function fetchLiveQuote(pair) {
  if (["US30","US100","NAS100","US500"].includes(pair)) {
    throw new Error("DIRECT INDEX DATA UNAVAILABLE · ETF proxy prices are not accepted.");
  }
  const host = String(process.env.VERCEL_URL || "dagboboss.vercel.app").replace("https://", "").replace("http://", "");
  const url = "https://" + host + "/api/market-data?pair=" + encodeURIComponent(pair) + "&tf=15&quote=1";
  const response = await fetch(url, { headers: { "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(8000) });
  const data = await response.json();
  const price = num(data && data.price);
  if (!response.ok || price === null || price <= 0) {
    throw new Error(data.error || "No valid live quote for " + pair);
  }
  return { price, provider: data.provider || "Live quote", quoteTime: data.quoteTime || new Date().toISOString() };
}

const TRADE_TIMEFRAMES = {
  "5m": { tf: "5", ms: 5 * 60 * 1000 },
  "15m": { tf: "15", ms: 15 * 60 * 1000 },
  "30m": { tf: "30", ms: 30 * 60 * 1000 },
  "1h": { tf: "60", ms: 60 * 60 * 1000 },
  "4h": { tf: "240", ms: 4 * 60 * 60 * 1000 },
  "1D": { tf: "1day", ms: 24 * 60 * 60 * 1000 },
  "1W": { tf: "1week", ms: 7 * 24 * 60 * 60 * 1000 }
};

function tradeTimeframe(value) {
  const key = String(value || "15m");
  return TRADE_TIMEFRAMES[key] ? key : "15m";
}

function normalizeTradeCandles(rows, timeframe) {
  const frame = TRADE_TIMEFRAMES[tradeTimeframe(timeframe)];
  return (Array.isArray(rows) ? rows : []).map(c => {
    const raw = String(c.datetime || "");
    const time = Date.parse(raw.replace(" ", "T") + (raw.includes("Z") || /[+-][0-9]{2}:[0-9]{2}$/.test(raw) ? "" : "Z"));
    return { time, datetime: raw, high: num(c.high), low: num(c.low), close: num(c.close) };
  }).filter(c => Number.isFinite(c.time) && [c.high,c.low,c.close].every(v => v !== null) &&
    c.time + frame.ms <= Date.now()).sort((a,b) => a.time - b.time);
}

async function fetchTradeMarket(pair, timeframe) {
  if (["US30","US100","NAS100","US500"].includes(pair)) {
    throw new Error("DIRECT INDEX DATA UNAVAILABLE · No index CFD feed is connected; ETF proxy data is not accepted.");
  }
  const frame = TRADE_TIMEFRAMES[tradeTimeframe(timeframe)];
  const host = String(process.env.VERCEL_URL || "dagboboss.vercel.app").replace("https://", "").replace("http://", "");
  const url = "https://" + host + "/api/market-data?pair=" + encodeURIComponent(pair) +
    "&tf=" + encodeURIComponent(frame.tf);
  const response = await fetch(url, { headers: { "Cache-Control": "no-cache" } });
  const data = await response.json();
  if (!response.ok || data.stale || !Array.isArray(data.values) || !data.values.length) {
    throw new Error(data.error || "No fresh trade-monitor candles for " + pair);
  }
  const candles = normalizeTradeCandles(data.values, timeframe);
  if (!candles.length) throw new Error("No fully closed trade-monitor candles for " + pair);
  const last = candles[candles.length - 1];
  return {
    pair, timeframe: tradeTimeframe(timeframe), durationMs: frame.ms,
    entry: last.close, candleHigh: last.high, candleLow: last.low,
    candleTime: last.datetime || null, candles,
    provider: data.provider || "Market data"
  };
}

async function monitorTrades(marketData, apiKey, tradeCandleCache) {
  const devices = await redis.smembers("dagbo:trades:devices");
  let closed = 0, warnings = 0, checked = 0, dataErrors = [];
  const openTrades = [];
  for (const deviceId of devices) {
    const ids = await redis.smembers("dagbo:trades:device:" + deviceId);
    for (const tradeId of ids) {
      const key = "dagbo:trade:" + deviceId + ":" + tradeId;
      const raw = await redis.get(key);
      if (!raw) { await redis.srem("dagbo:trades:device:" + deviceId, tradeId); continue; }
      let trade = null;
      try { trade = typeof raw === "string" ? JSON.parse(raw) : raw; }
      catch (parseError) { console.error("Skipping unreadable trade record:", key); continue; }
      if (trade && trade.status === "OPEN") openTrades.push({ deviceId, tradeId, key, trade });
    }
  }

  // Reuse the scheduled scanner's closed 15m candles whenever possible.
  // Other trade timeframes get their own cached market-data request.
  const requested = new Map();
  for (const item of openTrades) {
    const pair = String(item.trade.pair || "").toUpperCase();
    const timeframe = tradeTimeframe(item.trade.timeframe);
    const cached15m = timeframe === "15m" && tradeCandleCache && tradeCandleCache[pair];
    if (!SYMBOLS[pair]) {
      dataErrors.push({ pair, timeframe, error: "DIRECT MARKET DATA UNAVAILABLE · Trade monitoring cannot verify this instrument without its direct feed." });
    } else if (!cached15m) {
      requested.set(pair + "|" + timeframe, { pair, timeframe });
    }
  }

  const markets = new Map();
  for (const item of openTrades) {
    const pair = String(item.trade.pair || "").toUpperCase();
    const timeframe = tradeTimeframe(item.trade.timeframe);
    const cached15m = timeframe === "15m" && tradeCandleCache && tradeCandleCache[pair];
    if (cached15m && !markets.has(pair + "|" + timeframe)) {
      const candles = normalizeTradeCandles(cached15m, timeframe);
      if (candles.length) {
        const last = candles[candles.length - 1];
        markets.set(pair + "|" + timeframe, {
          pair, timeframe, durationMs: TRADE_TIMEFRAMES[timeframe].ms,
          entry: last.close, candleHigh: last.high, candleLow: last.low,
          candleTime: last.datetime, candles, provider: "Scheduled scan candles"
        });
      }
    }
  }

  const extraMarkets = await Promise.all(Array.from(requested.values()).map(async spec => {
    try {
      if (!isMarketOpen(spec.pair)) return { ...spec, closed: true };
      return { ...spec, market: await fetchTradeMarket(spec.pair, spec.timeframe) };
    } catch (error) {
      return { ...spec, error: error.message };
    }
  }));
  for (const item of extraMarkets) {
    const key = item.pair + "|" + item.timeframe;
    if (item.market) markets.set(key, item.market);
    if (item.error) dataErrors.push({ pair: item.pair, timeframe: item.timeframe, error: item.error });
  }

  for (const item of openTrades) {
    const { deviceId, tradeId, key, trade } = item;
    const pair = String(trade.pair || "").toUpperCase();
    if (!isMarketOpen(pair)) continue;
    const timeframe = tradeTimeframe(trade.timeframe);
    const market = markets.get(pair + "|" + timeframe);
    if (!market || !market.candles || !market.candles.length) continue;
    const buy = String(trade.direction).toUpperCase() === "BUY";
    const sl = num(trade.stopLoss), tp = num(trade.takeProfit);
    if (sl === null || tp === null) continue;

    const openedAt = Date.parse(String(trade.dateOpened || ""));
    if (!Number.isFinite(openedAt)) continue;
    const firstAvailable = market.candles[0].time;
    if (openedAt < firstAvailable) {
      const flag = "history-window:" + firstAvailable;
      if (trade.lastWarning !== flag) {
        await sendToDevice(deviceId, "⚠️ TRADE HISTORY NEEDS REVIEW",
          trade.pair + " has been open longer than the available " + timeframe +
          " candle history. DAGBO cannot verify whether SL or TP was touched in the missing period; check your broker history.",
          "trade-history-" + tradeId, "/journal.html");
        trade.lastWarning = flag;
        await redis.set(key, JSON.stringify(trade), { ex: 60 * 60 * 24 * 90 });
        warnings++;
      }
      continue;
    }

    const postOpenCandles = market.candles.filter(c => c.time >= openedAt);
    if (!postOpenCandles.length) continue;
    checked++;
    let firstHit = null;
    for (const candle of postOpenCandles) {
      const hitSL = buy ? candle.low <= sl : candle.high >= sl;
      const hitTP = buy ? candle.high >= tp : candle.low <= tp;
      if (hitSL || hitTP) {
        firstHit = { candle, hitSL, hitTP };
        break;
      }
    }

    if (firstHit && firstHit.hitSL && firstHit.hitTP) {
      const flag = "both-hit:" + firstHit.candle.datetime;
      if (trade.lastWarning !== flag) {
        await sendToDevice(deviceId, "⚠️ TRADE REVIEW NEEDED",
          trade.pair + ": TP and SL both fell inside the same " + timeframe +
          " candle. The order is unknown; check your broker/chart manually. DAGBO has not guessed the result.",
          "trade-review-" + tradeId, "/journal.html");
        trade.lastWarning = flag;
        await redis.set(key, JSON.stringify(trade), { ex: 60 * 60 * 24 * 90 });
        warnings++;
      }
      continue;
    }

    if (firstHit) {
      trade.status = "CLOSED";
      trade.result = firstHit.hitTP ? "WIN" : "LOSS";
      trade.exit = firstHit.hitTP ? tp : sl;
      trade.closeReason = firstHit.hitTP ? "TAKE_PROFIT" : "STOP_LOSS";
      trade.hitCandleTime = firstHit.candle.datetime;
      trade.dateClosed = new Date().toISOString();
      await redis.set(key, JSON.stringify(trade), { ex: 60 * 60 * 24 * 90 });
      closed++;
      try {
        await sendToDevice(deviceId, firstHit.hitTP ? "🎯 TAKE PROFIT HIT" : "🛑 STOP LOSS HIT",
          trade.pair + " " + trade.direction + " first reached " +
          (firstHit.hitTP ? "Take Profit" : "Stop Loss") + " at " + trade.exit +
          " on " + firstHit.candle.datetime + ". Open Journal to see the recorded result.",
          "trade-close-" + tradeId, "/journal.html");
      } catch (pushError) {
        console.error("Trade result saved; push notification failed:", pushError.message);
      }
      continue;
    }

    const current = num(market.entry);
    const riskDistance = Math.abs(Number(trade.entry) - sl);
    const rewardDistance = Math.abs(tp - Number(trade.entry));
    if (current !== null && riskDistance > 0 && rewardDistance > 0) {
      const adverseRemaining = buy ? current - sl : sl - current;
      const targetRemaining = buy ? tp - current : current - tp;
      if (adverseRemaining > 0 && adverseRemaining / riskDistance <= 0.20 && !trade.nearSlAlerted) {
        await sendToDevice(deviceId, "⚠️ PRICE NEAR STOP LOSS",
          trade.pair + " is within about 20% of the remaining distance to your Stop Loss. Review risk and your broker position.",
          "trade-near-sl-" + tradeId, "/journal.html");
        trade.nearSlAlerted = true;
        await redis.set(key, JSON.stringify(trade), { ex: 60 * 60 * 24 * 90 });
        warnings++;
      }
      if (targetRemaining > 0 && targetRemaining / rewardDistance <= 0.20 && !trade.nearTpAlerted) {
        await sendToDevice(deviceId, "🎯 PRICE NEAR TAKE PROFIT",
          trade.pair + " is within about 20% of the remaining distance to your Take Profit. Consider your trade-management plan.",
          "trade-near-tp-" + tradeId, "/journal.html");
        trade.nearTpAlerted = true;
        await redis.set(key, JSON.stringify(trade), { ex: 60 * 60 * 24 * 90 });
        warnings++;
      }
    }

    const signalMarket = marketData[pair];
    const opposite = signalMarket && signalMarket.signal && signalMarket.signal !== "NO TRADE" &&
      ((buy && signalMarket.signal.includes("SELL")) || (!buy && signalMarket.signal.includes("BUY")));
    if (opposite) {
      const flag = "opposite:" + signalMarket.signal;
      if (trade.lastWarning !== flag) {
        await sendToDevice(deviceId, "⚠️ TRADE DIRECTION WARNING",
          signalMarket.signal + " signal appeared for " + trade.pair + " while your " + trade.direction + " trade is open. Review your risk; this does not close the trade.",
          "trade-opposite-" + tradeId, "/journal.html");
        trade.lastWarning = flag;
        await redis.set(key, JSON.stringify(trade), { ex: 60 * 60 * 24 * 90 });
        warnings++;
      }
    }
  }
  return {
    closed, warnings, checked,
    monitoredPairs: Array.from(new Set(openTrades.map(x => x.trade.pair))),
    dataErrors
  };
}


// --- SMART PAIR HEDGE + HIGHER-TIMEFRAME ENGINE ---
// Uses cached Twelve Data candles so the 5-minute cron does not repeatedly
// consume requests for monthly/weekly/daily/4H data.
const HTF_FRAMES = [
  { key: "1month", label: "Monthly", ttl: 28 * 24 * 60 * 60 },
  { key: "1week", label: "Weekly", ttl: 6 * 24 * 60 * 60 },
  { key: "1day", label: "Daily", ttl: 22 * 60 * 60 },
  { key: "4h", label: "4H", ttl: 3 * 60 * 60 + 45 * 60 }
];

function pairDecimals(pair) {
  return pair.includes("JPY") || pair === "XAGUSD" || pair === "SILVER" ? 3 : (pair === "XAUUSD" || pair === "GOLD" ? 2 : 5);
}
function htfDirection(candles) {
  if (!Array.isArray(candles) || candles.length < 55) return "WAIT";
  const closes = candles.map(c => num(c.close));
  if (closes.some(v => v === null)) return "WAIT";
  const fast = ema(closes, 20), slow = ema(closes, 50), last = closes[closes.length - 1];
  return fast > slow && last > fast ? "BUY" :
    fast < slow && last < fast ? "SELL" : "WAIT";
}
async function getHtfCandles(pair, frame, apiKey) {
  const cacheKey = "dagbo:htf:candles:" + pair + ":" + frame.key;
  const cached = await redis.get(cacheKey);
  if (cached) {
    try {
      const parsed = typeof cached === "string" ? JSON.parse(cached) : cached;
      if (Array.isArray(parsed) && parsed.length >= 55) return parsed;
    } catch (e) {}
  }
  const symbol = SYMBOLS[pair];
  if (!symbol) throw new Error("Unsupported pair " + pair);
  let data;
  const sharedTf = ({ "4h":"240", "1day":"1day", "1week":"1week" })[frame.key];
  if (sharedTf && pair !== "DXY") {
  const host = String(process.env.VERCEL_URL || "dagboboss.vercel.app").replace("https://", "").replace("http://", "");
    const url = "https://" + host + "/api/market-data?pair=" + encodeURIComponent(pair) + "&tf=" + sharedTf;
    const response = await fetch(url, { headers: { "Cache-Control": "no-cache" } });
    data = await response.json();
    if (!response.ok || data.stale || !Array.isArray(data.values)) {
      throw new Error(data.error || "Live market-data failover unavailable for " + frame.label);
    }
  } else {
    // DXY and monthly history are not currently supported by the shared
    // pair/timeframe manager; retain the existing direct Twelve Data path.
    if (!await claimTwelveDataSlot()) throw new Error("Shared Twelve Data minute quota is busy; retry on the next intelligence cycle.");
    const url = "https://api.twelvedata.com/time_series?symbol=" +
      encodeURIComponent(symbol) + "&interval=" + encodeURIComponent(frame.key) +
      "&outputsize=80&timezone=UTC&apikey=" + encodeURIComponent(apiKey);
    const response = await fetch(url, { signal: AbortSignal.timeout(7000) });
    data = await response.json();
    if (!response.ok || data.status === "error" || !Array.isArray(data.values)) {
      throw new Error(data.message || "No " + frame.label + " candles");
    }
  }
  const frameMs = ({ "4h":14400000, "1day":86400000, "1week":604800000, "1month":2592000000 })[frame.key] || 0;
  const now = Date.now();
  const candles = data.values.map(c => ({
    datetime: String(c.datetime || ""),
    open: num(c.open), high: num(c.high), low: num(c.low), close: num(c.close)
  })).filter(c => c.datetime && [c.open,c.high,c.low,c.close].every(v => v !== null))
    .map(c => {
      const stamp = Date.parse(c.datetime.replace(" ", "T") + (c.datetime.includes("Z") || /[+-]\d\d:\d\d$/.test(c.datetime) ? "" : "Z"));
      return { ...c, stamp };
    }).filter(c => Number.isFinite(c.stamp) && (!frameMs || c.stamp + frameMs <= now))
    .sort((a,b) => a.stamp - b.stamp)
    .map(({stamp,...c}) => c);
  if (candles.length < 55) throw new Error("Insufficient fully closed " + frame.label + " history");
  await redis.set(cacheKey, JSON.stringify(candles), { ex: frame.ttl });
  return candles;
}
function pearsonCorrelation(a, b) {
  const n = Math.min(a.length, b.length);
  if (n < 25) return null;
  const x = a.slice(-n), y = b.slice(-n);
  const mx = x.reduce((s,v)=>s+v,0)/n, my = y.reduce((s,v)=>s+v,0)/n;
  let cov=0,vx=0,vy=0;
  for(let i=0;i<n;i++){const dx=x[i]-mx,dy=y[i]-my;cov+=dx*dy;vx+=dx*dx;vy+=dy*dy;}
  return vx>0&&vy>0?cov/Math.sqrt(vx*vy):null;
}
function alignedReturns(a, b) {
  function mapReturns(rows) {
    const out = new Map();
    for(let i=1;i<rows.length;i++){
      const prev=num(rows[i-1].close),cur=num(rows[i].close);
      if(prev&&cur&&rows[i].datetime) out.set(rows[i].datetime,(cur-prev)/prev);
    }
    return out;
  }
  const x=mapReturns(a),y=mapReturns(b),keys=Array.from(x.keys()).filter(k=>y.has(k)).sort();
  return { a:keys.map(k=>x.get(k)), b:keys.map(k=>y.get(k)), bars:keys.length };
}
function tradePlan(pair, direction, candles) {
  if (!Array.isArray(candles) || candles.length < 15) return null;
  const last=candles[candles.length-1], entry=num(last.close);
  if(entry===null) return null;
  let atr=0,count=0;
  for(let i=Math.max(1,candles.length-14);i<candles.length;i++){
    const c=candles[i],p=candles[i-1],hi=num(c.high),lo=num(c.low),pc=num(p.close);
    if([hi,lo,pc].some(v=>v===null)) continue;
    atr+=Math.max(hi-lo,Math.abs(hi-pc),Math.abs(lo-pc));count++;
  }
  if(!count) return null;
  atr/=count;
  const risk=atr*1.5, reward=risk*2, buy=direction==="BUY", d=pairDecimals(pair);
  return {
    pair,direction,entry:Number(entry.toFixed(d)),
    stopLoss:Number((buy?entry-risk:entry+risk).toFixed(d)),
    takeProfit:Number((buy?entry+reward:entry-reward).toFixed(d)),
    timeframe:"4H", candleTime:last.datetime
  };
}
function currencyExposure(plan) {
  const base=plan.pair.slice(0,3), quote=plan.pair.slice(3,6), sign=plan.direction==="BUY"?1:-1;
  return { [base]:sign, [quote]:-sign };
}
function summarizeExposure(first, second) {
  const out={};
  [first,second].forEach(p=>Object.entries(currencyExposure(p)).forEach(([c,v])=>out[c]=(out[c]||0)+v));
  Object.keys(out).forEach(c=>{if(!out[c]) delete out[c];});
  return out;
}
async function getConfiguredForexPairs() {
  const ids = await redis.smembers("dagbo:push:subscriptions");
  const selected = new Set();
  for (const id of ids) {
    const raw = await redis.get("dagbo:scan:pairs:" + id);
    if (!raw) continue;
    try {
      const list = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (Array.isArray(list)) list.forEach(item => {
        const pair=String(item).toUpperCase();
        if (/^[A-Z]{6}$/.test(pair) && SYMBOLS[pair]) selected.add(pair);
      });
    } catch(e) {}
  }
  return selected.size ? Array.from(selected) : ["EURUSD","GBPUSD","USDCHF","AUDUSD","NZDUSD","USDJPY"];
}

async function runPairIntelligence(pairs, apiKey) {
  const forexPairs=pairs.filter(p=>/^[A-Z]{6}$/.test(p) && SYMBOLS[p]);
  const data={}, errors=[];
  // Fetch only missing/expired timeframe caches; monthly/weekly/daily data is cached.
  await Promise.all(forexPairs.map(async pair=>{
    data[pair]={};
    await Promise.all(HTF_FRAMES.map(async frame=>{
      try { data[pair][frame.key]=await getHtfCandles(pair,frame,apiKey); }
      catch(err){data[pair][frame.key]=null;errors.push({pair,timeframe:frame.label,error:err.message});}
    }));
  }));

  const dxyDirections={};
  await Promise.all(HTF_FRAMES.map(async frame=>{
    try { const candles=await getHtfCandles("DXY",frame,apiKey); dxyDirections[frame.label]=htfDirection(candles); }
    catch(e) { dxyDirections[frame.label]="UNAVAILABLE"; }
  }));
  const htfSignals=[];
  for(const pair of forexPairs){
    const directions={};
    HTF_FRAMES.forEach(frame=>{directions[frame.label]=data[pair][frame.key]?htfDirection(data[pair][frame.key]):"WAIT";});
    const valid=Object.values(directions).filter(d=>d==="BUY"||d==="SELL");
    const buys=valid.filter(d=>d==="BUY").length,sells=valid.filter(d=>d==="SELL").length;
    const direction=buys>=3&&buys>sells&&directions["4H"]==="BUY"?"BUY":
      sells>=3&&sells>buys&&directions["4H"]==="SELL"?"SELL":"WAIT";
    const fourHourMethods=data[pair]["4h"]?analyze(data[pair]["4h"],pair):null;
    const methodDirection=fourHourMethods&&fourHourMethods.signal.includes("BUY")?"BUY":
      fourHourMethods&&fourHourMethods.signal.includes("SELL")?"SELL":"WAIT";
    if(direction!=="WAIT"&&methodDirection===direction){
      const plan=tradePlan(pair,direction,data[pair]["4h"]);
      if(plan) htfSignals.push({...plan,timeframes:directions,agreement:Math.max(buys,sells)+"/4",
        methodAgreement:(direction==="BUY"?fourHourMethods.buyScore:fourHourMethods.sellScore)+"/12",
        methodEvidence:fourHourMethods.evidence.slice(0,5)});
    }
  }

  const combos=[];
  for(let i=0;i<forexPairs.length;i++) for(let j=i+1;j<forexPairs.length;j++){
    const p1=forexPairs[i],p2=forexPairs[j],a=data[p1]["4h"],b=data[p2]["4h"];
    if(!a||!b) continue;
    const aligned=alignedReturns(a,b),corr=pearsonCorrelation(aligned.a,aligned.b);
    if(corr===null||aligned.bars<25||Math.abs(corr)<0.65) continue;
    const first=htfSignals.find(x=>x.pair===p1),second=htfSignals.find(x=>x.pair===p2);
    if(!first||!second) continue;
    const expectedSame=corr>=0;
    if((expectedSame&&first.direction!==second.direction)||(!expectedSame&&first.direction===second.direction)) continue;
    const exposure=summarizeExposure(first,second);
    const usdDirection=exposure.USD>0?"BUY":exposure.USD<0?"SELL":"NEUTRAL";
    const dxyConfirms=dxyDirections["4H"]==="UNAVAILABLE"||dxyDirections["4H"]==="WAIT"||
      (dxyDirections["4H"]===usdDirection&&
       (dxyDirections.Daily==="UNAVAILABLE"||dxyDirections.Daily==="WAIT"||dxyDirections.Daily===usdDirection));
    if(exposure.USD&& !dxyConfirms) continue;
    combos.push({
      id:p1+"-"+p2,correlation:Number(corr.toFixed(2)),
      relationship:expectedSame?"POSITIVE":"NEGATIVE",
      agreement:Math.min(Number(first.agreement.split("/")[0]),Number(second.agreement.split("/")[0]))+"/4",
      legs:[first,second],currencyExposure:exposure,
      sharedUsdExposure:exposure.USD||0,dxyDirections,
      riskNote:Math.abs(exposure.USD)>=2?"Both legs add to the same USD exposure; this is a correlated two-trade basket, not a risk-reducing hedge.":"Review combined currency exposure and position sizes; correlation does not guarantee offsetting risk."
    });
  }
  combos.sort((x,y)=>Math.abs(y.correlation)-Math.abs(x.correlation));
  const snapshot={updatedAt:new Date().toISOString(),source:"Twelve Data candles",timeframes:["Monthly","Weekly","Daily","4H"],dxyDirections,htfSignals,combos:combos.slice(0,10),errors};
  await redis.set("dagbo:scan:pair-intelligence:latest",JSON.stringify(snapshot),{ex:60*60*24*3});
  await redis.set("dagbo:pair-intelligence:last",JSON.stringify(snapshot),{ex:60*60*24*3});

  // Notify only when a new direction/correlation combination is first detected.
  for(const signal of htfSignals){
    const key="dagbo:htf:alert:"+signal.pair;
    const signature=signal.direction+"|"+signal.candleTime;
    const old=await redis.get(key);
    if(old!==signature){
      await broadcast("🧭 HTF "+signal.direction+" — "+signal.pair,
        signal.pair+" "+signal.direction+" · Monthly "+signal.timeframes.Monthly+
        " · Weekly "+signal.timeframes.Weekly+" · Daily "+signal.timeframes.Daily+
        " · 4H "+signal.timeframes["4H"]+" · Entry "+signal.entry+
        " · SL "+signal.stopLoss+" · TP "+signal.takeProfit+
        " · "+signal.agreement+" HTF agreement; 4H multi-method "+signal.methodAgreement+". Sources: EMA trend, RSI, MACD, candles, ICT/SMC structure, liquidity sweep, FVG and volatility bands. Confirm before trading.",
        "htf-"+signal.pair);
      await redis.set(key,signature,{ex:60*60*24*14});
    }
  }
  for(const combo of snapshot.combos){
    const signature=combo.legs.map(x=>x.pair+":"+x.direction+":"+x.candleTime).join("|")+"|"+combo.correlation;
    const key="dagbo:hedge:alert:"+combo.id,old=await redis.get(key);
    if(old!==signature){
      const legs=combo.legs.map(x=>x.pair+" "+x.direction+" Entry "+x.entry+" SL "+x.stopLoss+" TP "+x.takeProfit).join(" / ");
      await broadcast("🔗 SMART PAIR HEDGE SETUP",
        legs+" · "+combo.relationship+" correlation "+combo.correlation+
        " · HTF agreement "+combo.agreement+" · Combined USD exposure "+combo.sharedUsdExposure+
        ". DXY HTF: "+dxyDirections.Daily+" daily / "+dxyDirections["4H"]+" 4H. "+combo.riskNote+" Not a guaranteed hedge or trade.",
        "smart-hedge-"+combo.id);
      await redis.set(key,signature,{ex:60*60*24*14});
    }
  }
  return snapshot;
}

module.exports = async function handler(req, res) {
  if (req.method === "GET" && req.query && req.query.view === "status") {
    try {
      const raw = await redis.get("dagbo:cron:scan:last");
      const lockState = await redis.get("dagbo:cron:scan:lock");
      const pushRaw = await redis.get("dagbo:push:delivery:last");
      const pushIds = await redis.smembers("dagbo:push:subscriptions");
      const configuredPairs = await getConfiguredPairs();
      let lastScan = raw, lastPushDelivery = pushRaw;
      if (typeof raw === "string") { try { lastScan = JSON.parse(raw); } catch (e) { lastScan = null; } }
      if (typeof pushRaw === "string") { try { lastPushDelivery = JSON.parse(pushRaw); } catch (e) { lastPushDelivery = null; } }
      return res.status(200).json({
        success: true,
        configuredPairCount: configuredPairs.length,
        configuredPairs,
        pushConfigured: vapidReady(),
        pushDevices: pushIds.length,
        lastPushDelivery,
        schedulerSecretConfigured: !!(process.env.DAGBO_CRON_SECRET || process.env.CRON_SECRET || process.env.SIGNAL_PUSH_SECURITY || process.env.Signal_push_security || process.env.SIGNAL_PUSH_SECRET),
        redisConfigured: !!(process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN),
        marketDataKeyConfigured: !!process.env.TWELVE_DATA_API_KEY,
        fcsAccessKeyConfigured: !!(process.env.FCS_API_KEY || process.env.FCS_ACCESS_KEY || process.env.FCS_API_ACCESS_KEY || process.env.FCSAPI_ACCESS_KEY),
        fmpKeyConfigured: !!(process.env.FMP_API_KEY || process.env.FINANCIAL_MODELING_PREP_API_KEY || process.env.FMP_ACCESS_KEY || process.env.FMP_KEY),
        scanRunning: !!lockState,
        lastScan: lastScan || null
      });
    } catch (error) {
      return res.status(503).json({ success: false, error: "Scanner status unavailable: " + error.message });
    }
  }
  if (req.method === "GET" && req.query && req.query.view === "pair-intelligence") {
    const raw = await redis.get("dagbo:pair-intelligence:last");
    if (!raw) return res.status(200).json({ success: true, snapshot: null, message: "No pair-intelligence scan has completed yet." });
    let snapshot = raw;
    if (typeof raw === "string") { try { snapshot = JSON.parse(raw); } catch (e) { snapshot = null; } }
    return res.status(200).json({ success: true, snapshot });
  }
  if (!validAuth(req)) {
    console.warn("DAGBO scheduled scan rejected: missing or invalid cron authorization header");
    return res.status(401).json({ error: "Unauthorized scheduled scan. Send Authorization: Bearer <DAGBO_CRON_SECRET> or x-dagbo-cron-secret." });
  }
  console.log("DAGBO scheduled scan started", new Date().toISOString());
  if (req.method !== "GET" && req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  // The scheduled scanner must use the same provider failover manager as the Signals page.
  // VERCEL_URL targets this deployment; production hostname is the safe fallback.
  const marketDataHost = process.env.DAGBO_MARKET_DATA_BASE_URL
    ? process.env.DAGBO_MARKET_DATA_BASE_URL.replace(/\/$/, "")
    : process.env.VERCEL_URL
      ? "https://" + process.env.VERCEL_URL
      : "https://dagboboss.vercel.app";
  if (!process.env.UPSTASH_REDIS_REST_URL || !process.env.UPSTASH_REDIS_REST_TOKEN) {
    return res.status(503).json({ error: "Upstash Redis is not configured" });
  }

  const lock = "dagbo:cron:scan:lock";
  const acquired = await redis.set(lock, String(Date.now()), { nx: true, ex: 4 * 60 });
  if (acquired !== "OK") return res.status(200).json({ skipped: true, reason: "A scan is already running" });

  const scanStartedAt = Date.now();
  try {
    // The scheduled scanner also uses the Twelve Data key for direct-only
    // context feeds (for example DXY/monthly history). The shared market-data
    // endpoint remains the primary provider/failover path for trade pairs.
    const apiKey = process.env.TWELVE_DATA_API_KEY || "";
    const results = {}, errors = [], tradeCandleCache = {};
    const configuredPairs = await getConfiguredPairs();
    const pairsToScan = await selectRotatingBatch("dagbo:scan:cursor:main", configuredPairs, MAX_PAIRS);
    const fetched = await Promise.all(pairsToScan.map(async pair => {
      if (!isMarketOpen(pair)) return { pair, closed: true };
      const url = marketDataHost + "/api/market-data?pair=" + encodeURIComponent(pair) + "&tf=15";
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        let response, data;
        try {
          response = await fetch(url, { cache: "no-store", signal: controller.signal });
          data = await response.json();
        } finally {
          clearTimeout(timer);
        }
        if (!response.ok || data.error || data.stale || !Array.isArray(data.values)) {
          throw new Error(data.error || (data.stale ? "Provider data is stale; scheduled signal suppressed." : "Market-data failover manager returned no live candles."));
        }
        const closedCandles = data.values.filter(c => {
          const raw = String(c.datetime || "");
          const stamp = Date.parse(raw.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? "" : "Z"));
          const o = Number(c.open), h = Number(c.high), l = Number(c.low), close = Number(c.close);
          return Number.isFinite(stamp) && stamp + 15 * 60 * 1000 <= Date.now() &&
            [o,h,l,close].every(Number.isFinite) && o>0 && h>0 && l>0 && close>0 &&
            h>=Math.max(o,close,l) && l<=Math.min(o,close,h);
        }).sort((a,b) => {
          const ta = Date.parse(String(a.datetime).replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(String(a.datetime)) ? "" : "Z"));
          const tb = Date.parse(String(b.datetime).replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(String(b.datetime)) ? "" : "Z"));
          return ta-tb;
        }).slice(-100);
        if (closedCandles.length < 60) throw new Error("Only " + closedCandles.length + " valid, fully closed 15m candles; 60 are required.");
        const analysis = analyze(closedCandles, pair);
        if (!analysis) throw new Error("Could not calculate indicators from provider candles.");
        return {
          pair, analysis, candles: closedCandles, provider: data.provider || "Market-data failover manager",
          marketDataType: data.marketDataType || "DIRECT",
          sourceSymbol: data.sourceSymbol || null,
          marketLabel: data.marketLabel || null,
          proxyNotice: data.proxyNotice || null
        };
      } catch (err) {
        return { pair, error: err && err.name === "AbortError" ? "Market-data failover request timed out." : (err.message || String(err)) };
      }
    }));

    // Resolve all required live quotes concurrently; the previous loop fetched them one by one.
    // This keeps the scanner bounded by the slowest quote provider response, not the sum of all quote latencies.
    const liveQuoteResults = await Promise.all(fetched
      .filter(item => !item.error && !item.closed && item.analysis && item.analysis.signal && item.analysis.signal !== "NO TRADE")
      .map(async item => {
        try { return [item.pair, await fetchLiveQuote(item.pair)]; }
        catch (error) { return [item.pair, { error: error && error.message ? error.message : String(error) }]; }
      }));
    const liveQuotes = new Map(liveQuoteResults);

    for (const item of fetched) {
      if (item.closed) {
        results[item.pair] = {
          signal: "MARKET CLOSED", marketClosed: true,
          marketDataType: ["US30","US100","NAS100","US500"].includes(item.pair) ? "ETF_PROXY" : "DIRECT",
          marketLabel: ["US30","US100","NAS100","US500"].includes(item.pair)
            ? "US cash-session ETF proxy (DIA / QQQ / SPY)" : "Instrument trading session"
        };
        continue;
      }
      if (item.error) {
        errors.push({ pair: item.pair, error: item.error });
        results[item.pair] = { signal: "DATA UNAVAILABLE", marketDataUnavailable: true, error: item.error };
        continue;
      }
      const pair = item.pair, analysis = item.analysis;
      if (Array.isArray(item.candles)) tradeCandleCache[pair] = item.candles;
      Object.assign(analysis, {
        provider: item.provider, marketDataType: item.marketDataType,
        sourceSymbol: item.sourceSymbol, marketLabel: item.marketLabel,
        proxyNotice: item.proxyNotice
      });
      // A scheduled alert is executable only when a current quote for the exact
      // same instrument is available. Shift the ATR-derived SL/TP distances from
      // the candle-close reference to the live quote without changing risk size.
      if (analysis.signal && analysis.signal !== "NO TRADE") {
        try {
          const liveResult = liveQuotes.get(pair);
          if (!liveResult || liveResult.error) throw new Error(liveResult && liveResult.error || "Parallel live quote unavailable.");
          const live = liveResult;
          const candleEntry = num(analysis.entry);
          const stop = num(analysis.stopLoss), target = num(analysis.takeProfit);
          if (candleEntry === null || stop === null || target === null) throw new Error("Signal levels are incomplete.");
          const shift = live.price - candleEntry;
          analysis.entry = live.price;
          analysis.stopLoss = stop + shift;
          analysis.takeProfit = target + shift;
          analysis.quoteProvider = live.provider;
          analysis.quoteTime = live.quoteTime;
          analysis.candleEntryReference = candleEntry;
        } catch (quoteError) {
          errors.push({ pair, error: "LIVE QUOTE UNAVAILABLE · " + (quoteError.message || String(quoteError)) });
          results[pair] = { signal: "DATA UNAVAILABLE", marketDataUnavailable: true, error: quoteError.message || String(quoteError) };
          await redis.set("dagbo:scan:signal:" + pair, JSON.stringify({ signal: "NO TRADE", scannedAt: new Date().toISOString(), reason: "LIVE_QUOTE_UNAVAILABLE" }), { ex: 60 * 60 * 24 * 7 });
          continue;
        }
      }
      results[pair] = analysis;
      const stateKey = "dagbo:scan:signal:" + pair;
      const previousRaw = await redis.get(stateKey);
      let previous = null;
      try { previous = previousRaw ? (typeof previousRaw === "string" ? JSON.parse(previousRaw) : previousRaw) : null; }
      catch (parseError) { previous = null; }
      if (analysis.signal !== "NO TRADE") {
        if (!previous || previous.signal !== analysis.signal) {
          const title = !previous || previous.signal === "NO TRADE" ? "🔔 NEW " + analysis.signal + " SIGNAL" :
            (previous.signal.includes("BUY") !== analysis.signal.includes("BUY") ? "🔄 SIGNAL DIRECTION CHANGED" : "📈 SIGNAL STRENGTH CHANGED");
          const body = pair + " · " + analysis.signal + " · Live Entry " + analysis.entry.toFixed(5) +
            " · SL " + analysis.stopLoss.toFixed(5) + " · TP " + analysis.takeProfit.toFixed(5) +
            " · Quote: " + (analysis.quoteProvider || "Live quote") + " at " + (analysis.quoteTime || "just now") +
            " · " + analysis.confidence + "% " + analysis.quality + " confluence quality (threshold " + analysis.threshold + ")." + (analysis.proxyNotice ? " DATA SOURCE: " + analysis.proxyNotice : "") + " Group score: " + analysis.buyScore + " BUY / " + analysis.sellScore + " SELL. Sources: " +
            analysis.evidence.slice(0, 3).join("; ") + ". Confirm on chart.";
          const delivery = await broadcast(title, body, "signal-" + pair);
          await redis.set("dagbo:push:delivery:" + pair, JSON.stringify({
            signal: analysis.signal, candleTime: analysis.candleTime,
            delivery, attemptedAt: new Date().toISOString()
          }), { ex: 60 * 60 * 24 * 7 });
        }
      } else if (previous && previous.signal !== "NO TRADE") {
        await broadcast("ℹ️ SIGNAL NO LONGER ACTIVE", pair + " no longer meets the multi-method confirmation rule. Review any pending setup.", "signal-ended-" + pair);
      }
      await redis.set(stateKey, JSON.stringify({ signal: analysis.signal, candleTime: analysis.candleTime, scannedAt: new Date().toISOString() }), { ex: 60 * 60 * 24 * 7 });
    }

    // Keep the time-critical 15m signal scan separate from the much heavier
    // higher-timeframe/correlation workload. Run that workload only when its
    // scheduler explicitly requests it with ?includeIntelligence=1.
    let pairIntelligence = null;
    if (req.query && String(req.query.includeIntelligence || "") === "1") {
      try {
        const configuredHtfPairs = (await getConfiguredForexPairs()).filter(pair => isMarketOpen(pair));
        const htfBatch = await selectRotatingBatch("dagbo:scan:cursor:htf", configuredHtfPairs, MAX_HTF_PAIRS);
        pairIntelligence = await runPairIntelligence(htfBatch, apiKey);
      } catch (pairError) {
        console.error("DAGBO pair-intelligence scan failed:", pairError.message);
      }
    }

    const tradeSummary = await monitorTrades(results, apiKey, tradeCandleCache);
    const newsSummary = { delegatedTo: "/api/news-monitor", note: "Economic-news and spike alerts run in the dedicated 5-minute news monitor." };
    const errorKey = "dagbo:scan:error:last";
    const previousErrorRaw = await redis.get(errorKey);
    if (errors.length) {
      const signature = errors.map(x => x.pair).sort().join(",");
      let previousError = null;
      try { previousError = previousErrorRaw ? (typeof previousErrorRaw === "string" ? JSON.parse(previousErrorRaw) : previousErrorRaw) : null; } catch(e) {}
      const shouldNotify = !previousError || previousError.signature !== signature ||
        Date.now() - Number(previousError.at || 0) >= 60 * 60 * 1000;
      if (shouldNotify) {
        await broadcast("⚠️ MARKET SCANNER DATA WARNING",
          "DAGBO could not get fresh data for: " + errors.map(x => x.pair).join(", ") +
          ". Other available markets were scanned. Check your Twelve Data key or API limits.",
          "scanner-data-warning");
      }
      await redis.set(errorKey, JSON.stringify({signature,at:Date.now()}), {ex:60*60*24});
    } else if (previousErrorRaw) {
      await broadcast("✅ MARKET SCANNER RECOVERED",
        "DAGBO has successfully received fresh market data again for all selected markets.",
        "scanner-data-recovered");
      await redis.del(errorKey);
    }
    const responseBody = {
      success: true, scannedAt: new Date().toISOString(),
      scanned: Object.keys(results), errors, signals: results,
      tradeMonitoring: tradeSummary,
      pairIntelligence: pairIntelligence ? { htfSignals: pairIntelligence.htfSignals.length, hedgeCombinations: pairIntelligence.combos.length, updatedAt: pairIntelligence.updatedAt } : null,
      newsMonitoring: newsSummary,
      note: "News alerts and spike analysis run separately for GBPUSD, GBPJPY, EURUSD and XAUUSD; pre-news bias is not a prediction or broker order."
    };
    await redis.set("dagbo:cron:scan:last", JSON.stringify({
      scannedAt: responseBody.scannedAt, scanned: responseBody.scanned, errors,
      durationMs: Date.now() - scanStartedAt
    }), { ex: 60 * 60 * 24 * 7 });
    console.log("DAGBO scheduled scan completed", JSON.stringify({
      scanned: responseBody.scanned.length, errors: errors.length,
      durationMs: Date.now() - scanStartedAt
    }));
    responseBody.durationMs = Date.now() - scanStartedAt;
    return res.status(200).json(responseBody);
  } catch (err) {
    console.error("DAGBO 15m scan failed:", err);
    return res.status(502).json({ error: "15-minute scan failed", detail: err.message });
  } finally {
    await redis.del(lock);
  }
};
