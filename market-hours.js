"use strict";

const NEW_YORK = "America/New_York";
const LAGOS = "Africa/Lagos";

function getParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(date);
  const values = {};
  for (const part of parts) if (part.type !== "literal") values[part.type] = part.value;
  return { weekday: values.weekday, hour: Number(values.hour), minute: Number(values.minute) };
}

function formatLagos(date, options) {
  return new Intl.DateTimeFormat("en-NG", Object.assign({
    timeZone: LAGOS, dateStyle: "medium", timeStyle: "short", hourCycle: "h23"
  }, options || {})).format(date);
}

function findNextForexOpen(date) {
  const cursor = new Date(date.getTime());
  for (let i = 0; i < 8 * 24 * 60; i++) {
    cursor.setTime(cursor.getTime() + 60000);
    const ny = getParts(cursor, NEW_YORK);
    if (ny.weekday === "Sun" && ny.hour === 17 && ny.minute === 0) return new Date(cursor);
  }
  return null;
}

function getForexMarketStatus(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) throw new TypeError("A valid current date is required");
  const ny = getParts(date, NEW_YORK);
  const minuteOfDay = ny.hour * 60 + ny.minute;
  let isOpen = false;
  if (ny.weekday === "Sun") isOpen = minuteOfDay >= 17 * 60;
  else if (ny.weekday === "Fri") isOpen = minuteOfDay < 17 * 60;
  else if (ny.weekday !== "Sat") isOpen = true;

  const nextOpen = isOpen ? null : findNextForexOpen(date);
  const minutesToOpen = nextOpen ? Math.max(0, Math.ceil((nextOpen.getTime() - date.getTime()) / 60000)) : null;
  const status = isOpen ? "OPEN" : minutesToOpen !== null && minutesToOpen <= 120 ? "OPENING_SOON" : "CLOSED";
  return {
    market: "FOREX", isOpen, status, timezone: LAGOS,
    lagosTime: formatLagos(date), utcTime: date.toISOString(),
    nextOpenLagos: nextOpen ? formatLagos(nextOpen) : null,
    nextOpenUtc: nextOpen ? nextOpen.toISOString() : null,
    minutesToOpen,
    rule: "The standard OTC forex week opens Sunday 17:00 New York time and closes Friday 17:00 New York time. Lagos and UTC equivalents are calculated for the current date to account for daylight saving changes.",
    explanation: isOpen
      ? "The standard weekly forex session is currently open. Individual broker symbols, spreads and maintenance breaks may differ."
      : "The standard weekly forex session is currently closed. Check your broker's symbol status before placing an order."
  };
}

function isForexWeekendQuestion(question) {
  return /\b(sunday|weekend|saturday)\b/i.test(String(question || "")) &&
    /\b(forex|fx|currency|pair|pairs|trade|trading|market|open|closed)\b/i.test(String(question || ""));
}

function isMarketHoursQuestion(question) {
  const text = String(question || "");
  const instrument = "(market|forex|fx|gold|xauusd|silver|xagusd|us30|us100|nas100|us500|crypto|bitcoin|btc|ethereum|eth|eurusd|gbpusd|usdjpy|gbpjpy|audusd|usdchf|nzdusd|usdcad|eurjpy|eurgbp)";
  return isForexWeekendQuestion(text) ||
    new RegExp("\\b(is|are|was|will|can|does|do)\\b.{0,45}\\b" + instrument + "\\b.{0,40}\\b(open|closed|trade|trading)\\b|\\b" + instrument + "\\b.{0,35}\\b(open|closed)\\b|\\bwhat time\\b.{0,25}\\b" + instrument + "\\b", "i").test(text);
}

function isCurrentTimeQuestion(question) {
  return /\bwhat(?:\s+is|'s)?\s+(?:the\s+)?time\b|\bcurrent\s+time\b|\btime\s+now\b/i.test(String(question || ""));
}

function formatCurrentTime(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) throw new TypeError("A valid current date is required");
  const weekday = new Intl.DateTimeFormat("en-NG", { timeZone: LAGOS, weekday: "long" }).format(date);
  return "Current time: " + weekday + ", " + formatLagos(date) + " Lagos (WAT, UTC+1). UTC: " +
    new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", dateStyle: "medium", timeStyle: "short", hourCycle: "h23" }).format(date) + " UTC (" + date.toISOString() + ").";
}

function formatForexSundayGuidance(now = new Date()) {
  const status = getForexMarketStatus(now);
  const clock = formatCurrentTime(now);
  if (status.isOpen) return "Forex is OPEN now. " + clock +
    " The standard weekly session has reopened. Your broker may still apply symbol-specific breaks or wider spreads.";
  const next = status.nextOpenLagos
    ? " Next standard open: " + status.nextOpenLagos + " Lagos (" + status.nextOpenUtc + " UTC)."
    : "";
  return "Forex is CLOSED now. " + clock + next +
    " This is the standard weekly session; confirm the individual pair is tradable in your broker before entering.";
}

function formatForexStatus(status) {
  const state = status.status === "OPENING_SOON" ? "CLOSED — OPENING SOON" : status.status;
  return "Forex market: " + state + ". Lagos time: " + status.lagosTime +
    ". UTC: " + status.utcTime + (status.nextOpenLagos ? ". Next open: " + status.nextOpenLagos + " Lagos (" + status.nextOpenUtc + " UTC)." : "") +
    " " + status.explanation;
}

module.exports = {
  getForexMarketStatus, isForexWeekendQuestion, isMarketHoursQuestion,
  isCurrentTimeQuestion, formatCurrentTime, formatForexStatus, formatForexSundayGuidance
};
