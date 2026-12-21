"use strict";

const { fetchFcsCalendarEvents } = require("./fcs-calendar");

// Verified official Federal Reserve FOMC rate decision dates (14:00 ET -> 19:00 UTC in EST, 18:00 UTC in EDT)
// and verified BLS US CPI / US Non-Farm Payrolls (NFP) release dates (08:30 ET -> 13:30 UTC in EST, 12:30 UTC in EDT).
const KNOWN_SCHEDULE_UTC = {
  FOMC: [
    "2026-01-28T19:00:00Z", "2026-03-18T18:00:00Z", "2026-04-29T18:00:00Z",
    "2026-06-17T18:00:00Z", "2026-07-29T18:00:00Z", "2026-09-16T18:00:00Z",
    "2026-10-28T18:00:00Z", "2026-12-09T19:00:00Z",
    "2027-01-27T19:00:00Z", "2027-03-17T18:00:00Z", "2027-04-28T18:00:00Z",
    "2027-06-09T18:00:00Z", "2027-07-28T18:00:00Z", "2027-09-15T18:00:00Z",
    "2027-11-17T19:00:00Z"
  ],
  CPI: [
    "2026-01-13T13:30:00Z", "2026-02-11T13:30:00Z", "2026-03-11T12:30:00Z",
    "2026-04-10T12:30:00Z", "2026-05-12T12:30:00Z", "2026-06-10T12:30:00Z",
    "2026-07-14T12:30:00Z", "2026-08-12T12:30:00Z", "2026-09-11T12:30:00Z",
    "2026-10-14T12:30:00Z", "2026-11-12T13:30:00Z", "2026-12-10T13:30:00Z",
    "2027-01-13T13:30:00Z", "2027-02-11T13:30:00Z", "2027-03-10T12:30:00Z",
    "2027-04-13T12:30:00Z", "2027-05-12T12:30:00Z", "2027-06-10T12:30:00Z",
    "2027-07-14T12:30:00Z", "2027-08-11T12:30:00Z", "2027-09-14T12:30:00Z",
    "2027-10-14T12:30:00Z", "2027-11-10T13:30:00Z", "2027-12-10T13:30:00Z"
  ],
  NFP: [
    "2026-01-09T13:30:00Z", "2026-02-06T13:30:00Z", "2026-03-06T13:30:00Z",
    "2026-04-03T12:30:00Z", "2026-05-08T12:30:00Z", "2026-06-05T12:30:00Z",
    "2026-07-02T12:30:00Z", "2026-08-07T12:30:00Z", "2026-09-04T12:30:00Z",
    "2026-10-02T12:30:00Z", "2026-11-06T13:30:00Z", "2026-12-04T13:30:00Z",
    "2027-01-08T13:30:00Z", "2027-02-05T13:30:00Z", "2027-03-05T13:30:00Z",
    "2027-04-02T12:30:00Z", "2027-05-07T12:30:00Z", "2027-06-04T12:30:00Z",
    "2027-07-02T12:30:00Z", "2027-08-06T12:30:00Z", "2027-09-03T12:30:00Z",
    "2027-10-08T12:30:00Z", "2027-11-05T12:30:00Z", "2027-12-03T13:30:00Z"
  ]
};

function getOfficialFallbackEvents(nowInput) {
  const now = nowInput instanceof Date ? nowInput : new Date();
  const nowMs = now.getTime();
  const labels = {
    FOMC: "FOMC Rate Decision & Statement",
    CPI: "US Consumer Price Index (CPI) m/m",
    NFP: "US Non-Farm Payrolls (NFP)"
  };
  const out = [];
  Object.keys(KNOWN_SCHEDULE_UTC).forEach(function (type) {
    const nextIso = KNOWN_SCHEDULE_UTC[type].find(function (iso) {
      return Date.parse(iso) >= nowMs - 3 * 3600000;
    });
    if (!nextIso) return;
    out.push({
      name: labels[type],
      currency: "USD",
      impact: "High",
      date: new Date(nextIso),
      actual: "",
      forecast: "",
      previous: "",
      source: "Official 2026/2027 Fed & BLS Schedule"
    });
  });
  return out.sort(function (a, b) { return a.date.getTime() - b.date.getTime(); });
}

const FALLBACK_HIGH_EVENTS = getOfficialFallbackEvents(new Date());

function formatLagosTime(date) {
  return new Intl.DateTimeFormat("en-NG", {
    timeZone: "Africa/Lagos",
    weekday: "short",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(date) + " WAT";
}

function lagosDateKey(date) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(date);
}

function formatCountdown(ms) {
  if (ms <= 0) return "Released / Live";
  const totalSec = Math.floor(ms / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (days > 0) return days + "d " + hours + "h " + mins + "m";
  if (hours > 0) return hours + "h " + mins + "m " + secs + "s";
  return mins + "m " + secs + "s";
}

function isSpeechOrMinutes(title) {
  return /\b(speaks|speech|testifies|testimony|remarks|minutes|press\s*conference|symposium|panel|interview)\b/i.test(String(title || ""));
}

function formatEventRow(ev, nowMs) {
  return {
    name: ev.name,
    currency: ev.currency,
    impact: ev.impact,
    iso: ev.date.toISOString(),
    lagosTime: formatLagosTime(ev.date),
    countdown: formatCountdown(ev.date.getTime() - nowMs),
    actual: ev.actual || "",
    forecast: ev.forecast || "",
    previous: ev.previous || "",
    source: ev.source || "Calendar"
  };
}

async function getMacroCountdowns(nowInput) {
  const now = nowInput instanceof Date ? nowInput : new Date();
  const nowMs = now.getTime();
  let liveEvents = [];
  let calendarSource = "Official Schedule + Live Economic Calendar";

  try {
    const rows = await fetchFcsCalendarEvents({ now });
    liveEvents = (Array.isArray(rows) ? rows : []).map(function (ev) {
      return {
        name: String(ev.name || ev.title || "Economic Event"),
        currency: String(ev.currency || "USD"),
        impact: String(ev.impact || "Low"),
        date: ev.date instanceof Date ? ev.date : new Date(ev.date),
        actual: ev.actual || "",
        forecast: ev.forecast || "",
        previous: ev.previous || "",
        source: ev.source || "Calendar"
      };
    }).filter(function (ev) { return Number.isFinite(ev.date.getTime()); })
      .sort(function (a, b) { return a.date.getTime() - b.date.getTime(); });
    if (liveEvents.length) calendarSource = liveEvents[0].source;
  } catch (_) {}

  if (!liveEvents.length) {
    liveEvents = getOfficialFallbackEvents(now);
    calendarSource = "Official 2026/2027 Fed & BLS Schedule";
  }

  function nextFor(type, pattern) {
    const liveMatch = liveEvents.find(function (ev) {
      if (ev.currency !== "USD") return false;
      if (isSpeechOrMinutes(ev.name)) return false;
      if (type === "NFP" && /\bADP\b/i.test(ev.name)) return false;
      if (type === "CPI" && /\b(Core|Median|Trimmed|PPI)\b/i.test(ev.name)) return false;
      return pattern.test(ev.name) && ev.date.getTime() > nowMs - 60 * 60 * 1000;
    });
    if (liveMatch) {
      const diff = liveMatch.date.getTime() - nowMs;
      return {
        event: type,
        title: liveMatch.name,
        iso: liveMatch.date.toISOString(),
        lagosTime: formatLagosTime(liveMatch.date),
        countdown: formatCountdown(diff),
        msRemaining: diff,
        actual: liveMatch.actual,
        forecast: liveMatch.forecast,
        previous: liveMatch.previous,
        source: liveMatch.source
      };
    }
    const list = KNOWN_SCHEDULE_UTC[type] || [];
    const nextIso = list.find(function (iso) { return Date.parse(iso) > nowMs; });
    if (!nextIso) return null;
    const d = new Date(nextIso);
    const diff = d.getTime() - nowMs;
    return {
      event: type,
      title: type === "FOMC" ? "FOMC Rate Decision & Statement" : type === "CPI" ? "US Consumer Price Index (CPI)" : "US Non-Farm Payrolls (NFP)",
      iso: d.toISOString(),
      lagosTime: formatLagosTime(d),
      countdown: formatCountdown(diff),
      msRemaining: diff,
      actual: "",
      forecast: "",
      previous: "",
      source: "Official 2026/2027 Fed & BLS Schedule"
    };
  }

  const upcomingWindow = liveEvents.filter(function (ev) {
    return ev.date.getTime() >= nowMs - 60 * 60 * 1000;
  });

  const upcomingHigh = upcomingWindow.filter(function (ev) {
    return /^high$/i.test(ev.impact);
  }).slice(0, 16).map(function (ev) { return formatEventRow(ev, nowMs); });

  const upcomingMedium = upcomingWindow.filter(function (ev) {
    return /^medium$/i.test(ev.impact);
  }).slice(0, 14).map(function (ev) { return formatEventRow(ev, nowMs); });

  const upcomingOther = upcomingWindow.filter(function (ev) {
    return !/^(high|medium)$/i.test(ev.impact);
  }).slice(0, 12).map(function (ev) { return formatEventRow(ev, nowMs); });

  const todayKey = lagosDateKey(now);
  const tomorrowKey = lagosDateKey(new Date(nowMs + 24 * 60 * 60 * 1000));

  const todayEvents = liveEvents.filter(function (ev) {
    return lagosDateKey(ev.date) === todayKey;
  }).slice(0, 20).map(function (ev) { return formatEventRow(ev, nowMs); });

  const tomorrowEvents = liveEvents.filter(function (ev) {
    return lagosDateKey(ev.date) === tomorrowKey;
  }).slice(0, 20).map(function (ev) { return formatEventRow(ev, nowMs); });

  const releasedRecent = liveEvents.filter(function (ev) {
    return /^(high|medium)$/i.test(ev.impact) && ev.actual && ev.date.getTime() <= nowMs;
  }).slice(-8).reverse().map(function (ev) { return formatEventRow(ev, nowMs); });

  return {
    nowUtc: now.toISOString(),
    nowLagos: formatLagosTime(now),
    calendarSource,
    countdowns: {
      CPI: nextFor("CPI", /^(?:US\s+)?CPI\b|Consumer Price Index/i),
      FOMC: nextFor("FOMC", /\b(?:FOMC\s+(?:Statement|Rate\s+Decision|Interest\s+Rate|Economic\s+Projections)|Federal Funds Rate|Fed Interest Rate)\b/i),
      NFP: nextFor("NFP", /Non-?Farm\s+(?:Employment|Payrolls)|\bNFP\b/i)
    },
    todayEvents,
    tomorrowEvents,
    upcomingHigh,
    upcomingMedium,
    upcomingOther,
    releasedRecent
  };
}

module.exports = {
  getMacroCountdowns,
  getOfficialFallbackEvents,
  formatCountdown,
  formatLagosTime,
  FALLBACK_HIGH_EVENTS
};
