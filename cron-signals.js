"use strict";

const crypto = require("crypto");
const webpush = require("web-push");
const { getRedis } = require("../lib/redis");
const { configureVapid } = require("../lib/vapid");
const { getLiveCandles } = require("../lib/live-market-feed");
const { fetchFcsCalendarEvents } = require("../lib/fcs-calendar");
const { getOfficialFallbackEvents, formatLagosTime } = require("../lib/macro-countdowns");

async function loadVerifiedHighEvents(now) {
  let events = [];
  let sourceType = "live-calendar";
  try {
    const live = await fetchFcsCalendarEvents({ now });
    events = (Array.isArray(live) ? live : []).filter(function (ev) {
      return ev && ev.date && Number.isFinite(ev.date.getTime()) &&
        (/^high$/i.test(String(ev.impact || "")) || Number(ev.importance) >= 2);
    }).map(function (ev) {
      return {
        name: String(ev.name || ev.title || "High-Impact Event"),
        currency: String(ev.currency || "USD").toUpperCase(),
        date: ev.date instanceof Date ? ev.date : new Date(ev.date),
        source: ev.source || "Live Calendar"
      };
    });
  } catch (_) {}

  if (!events.length) {
    sourceType = "official-schedule-fallback";
    events = getOfficialFallbackEvents(now).map(function (ev) {
      return {
        name: ev.name,
        currency: ev.currency || "USD",
        date: ev.date,
        source: ev.source || "Official 2026/2027 Fed & BLS Schedule"
      };
    });
  }

  return { events, sourceType };
}

function authorizedCron(req) {
  const secret = process.env.SIGNAL_PUSH_SECRET || process.env.DAGBO_CRON_SECRET || process.env.CRON_SECRET || process.env.SIGNAL_PUSH_SECURITY || process.env.Signal_push_security;
  const supplied = String((req.headers && req.headers.authorization) || "");
  if (!secret) return false;
  const expected = "Bearer " + secret;
  const a = Buffer.from(supplied), b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function sendPush(title, body, tag) {
  const redis = getRedis();
  await configureVapid();
  const payload = JSON.stringify({ title, body, url: "/news.html", tag });
  const ids = await redis.smembers("dagbo:push:subscriptions");
  let sent = 0;
  for (const id of ids) {
    const stored = await redis.get("dagbo:push:sub:" + id);
    if (stored) {
      const sub = typeof stored === "string" ? JSON.parse(stored) : stored;
      try {
        await webpush.sendNotification(sub, payload);
        sent++;
      } catch (err) {
        if (err && [404, 410].includes(err.statusCode)) {
          await redis.del("dagbo:push:sub:" + id);
          await redis.srem("dagbo:push:subscriptions", id);
        }
      }
    }
  }
  return sent;
}

module.exports = async function handler(req, res) {
  if (!authorizedCron(req)) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const now = new Date();
  const { events, sourceType } = await loadVerifiedHighEvents(now);

  let nextEvent = null;
  let minDiff = Infinity;
  events.forEach(function (e) {
    const diff = e.date - now;
    if (diff > -300000 && diff < minDiff) {
      minDiff = diff;
      nextEvent = e;
    }
  });

  if (!nextEvent) {
    return res.status(200).json({ success: true, sourceType, message: "No upcoming high-impact news in calendar window" });
  }

  const minsToNews = minDiff / 60000;
  const eventLagosTime = formatLagosTime(nextEvent.date);
  let actionTaken = "None";

  if (minsToNews > 29 && minsToNews <= 31) {
    await sendPush(
      "⚠️ NEWS ALERT (" + nextEvent.currency + ")",
      nextEvent.name + " drops in ~30 mins (" + eventLagosTime + "). Protect open trades.",
      "dagbo-news-alert"
    );
    actionTaken = "Sent 30m News Alert";
  } else if (minsToNews > 14 && minsToNews <= 16) {
    const eurFeed = await getLiveCandles("EURUSD", "15", 20, { autoScan: true }).catch(function () { return null; });
    const goldFeed = await getLiveCandles("XAUUSD", "15", 20, { autoScan: true }).catch(function () { return null; });
    if (eurFeed && !eurFeed.stale && Array.isArray(eurFeed.values) && eurFeed.values.length &&
        goldFeed && !goldFeed.stale && Array.isArray(goldFeed.values) && goldFeed.values.length) {
      const eLast = eurFeed.values[eurFeed.values.length - 1];
      const gLast = goldFeed.values[goldFeed.values.length - 1];
      const dxyChange = ((parseFloat(eLast.close) - parseFloat(eLast.open)) / parseFloat(eLast.open)) * 100;
      const goldChange = ((parseFloat(gLast.close) - parseFloat(gLast.open)) / parseFloat(gLast.open)) * 100;
      let score = Math.round(50 + (dxyChange * -10) + (goldChange * 5));
      if (score > 70) score = 70;
      if (score < 30) score = 30;
      const biasText = score >= 58 ? "BUY GOLD (" + score + "%)" : (score <= 42 ? "SELL GOLD (" + score + "%)" : "WAIT (" + score + "%)");
      await sendPush(
        "🎯 PRE-NEWS BIAS",
        nextEvent.name + " in ~15 mins (" + eventLagosTime + "). Context: " + biasText,
        "dagbo-bias"
      );
      actionTaken = "Sent Pre-News Bias";
    } else {
      actionTaken = "Skipped Pre-News Bias (stale/unavailable market data)";
    }
  } else if (minsToNews < -0.5 && minsToNews > -3) {
    const gold1m = await getLiveCandles("XAUUSD", "1", 20, { autoScan: true }).catch(function () { return null; });
    if (gold1m && !gold1m.stale && Array.isArray(gold1m.values) && gold1m.values.length) {
      const candle = gold1m.values[gold1m.values.length - 1];
      const open = parseFloat(candle.open);
      const close = parseFloat(candle.close);
      if (Number.isFinite(open) && open > 0 && Number.isFinite(close) && close > 0) {
        const changePct = ((close - open) / open) * 100;
        if (changePct >= 0.30) {
          await sendPush("🚀 SPIKE DETECTED", "GOLD jumped +" + changePct.toFixed(2) + "% on " + nextEvent.name + " (" + eventLagosTime + ").", "dagbo-spike");
          actionTaken = "Sent BUY Spike";
        } else if (changePct <= -0.30) {
          await sendPush("🔻 SPIKE DETECTED", "GOLD dropped " + changePct.toFixed(2) + "% on " + nextEvent.name + " (" + eventLagosTime + ").", "dagbo-spike");
          actionTaken = "Sent SELL Spike";
        }
      }
    } else {
      actionTaken = "Skipped Spike Check (stale/unavailable market data)";
    }
  }

  return res.status(200).json({
    success: true,
    nextEvent: nextEvent.name,
    currency: nextEvent.currency,
    lagosTime: eventLagosTime,
    source: nextEvent.source,
    sourceType,
    timeToNews: minsToNews.toFixed(1) + " mins",
    action: actionTaken
  });
};
