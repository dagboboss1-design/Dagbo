"use strict";

const NEW_YORK = "America/New_York";

function getNewYorkParts(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: NEW_YORK,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date);
  const values = {};
  for (const part of parts) if (part.type !== "literal") values[part.type] = part.value;
  return {
    weekday: values.weekday,
    hour: Number(values.hour),
    minute: Number(values.minute)
  };
}

function getForexMarketStatus(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) throw new TypeError("A valid current date is required");
  const ny = getNewYorkParts(date);
  const minuteOfDay = ny.hour * 60 + ny.minute;
  const closeMinute = 17 * 60;
  let isOpen = false;

  if (ny.weekday === "Sun") isOpen = minuteOfDay >= closeMinute;
  else if (ny.weekday === "Fri") isOpen = minuteOfDay < closeMinute;
  else if (ny.weekday !== "Sat") isOpen = true;

  return {
    market: "FOREX",
    isOpen,
    status: isOpen ? "OPEN" : "CLOSED",
    timezone: NEW_YORK,
    newYorkWeekday: ny.weekday,
    newYorkTime: new Intl.DateTimeFormat("en-US", {
      timeZone: NEW_YORK,
      dateStyle: "medium",
      timeStyle: "short",
      hourCycle: "h23"
    }).format(date),
    utcTime: date.toISOString(),
    rule: "Sunday 17:00 New York time through Friday 17:00 New York time; closed for the weekend outside that window.",
    explanation: isOpen
      ? "The current New York time is inside the standard Sunday 17:00 to Friday 17:00 forex trading week."
      : "The current New York time is outside the standard forex trading week."
  };
}

function isForexWeekendQuestion(question) {
  return /\b(sunday|weekend|saturday)\b/i.test(String(question || "")) &&
    /\b(forex|fx|currency|pair|pairs|trade|trading|market|open|closed)\b/i.test(String(question || ""));
}

function isMarketHoursQuestion(question) {
  return isForexWeekendQuestion(question) ||
    /\b(is|are|was|will|can|does|do)\b.{0,45}\b(market|forex|fx)\b.{0,35}\b(open|closed|trade|trading)\b|\b(market|forex|fx)\b.{0,35}\b(open|closed)\b|\bwhat time\b.{0,25}\b(market|forex|fx)\b/i.test(String(question || ""));
}

function isCurrentTimeQuestion(question) {
  return /\bwhat(?:\s+is|'s)?\s+(?:the\s+)?time\b|\bcurrent\s+time\b|\btime\s+now\b/i.test(String(question || ""));
}

function formatCurrentTime(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(date.getTime())) throw new TypeError("A valid current date is required");
  const nigeriaTime = new Intl.DateTimeFormat("en-NG", {
    timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short", hourCycle: "h23"
  }).format(date);
  return "Current time in Nigeria: " + nigeriaTime + " (Africa/Lagos). Current UTC: " + date.toISOString() + ".";
}

 
function formatForexSundayGuidance(now = new Date()) {
  const date = now instanceof Date ? now : new Date(now);
  const status = getForexMarketStatus(date);
  const lagosTime = new Intl.DateTimeFormat("en-NG", {
    timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short", hourCycle: "h23"
  }).format(date);
  const nextOpen = new Date(date.getTime());
  let found = false;
  for (let i = 0; i < 8 * 24 * 4; i++) {
    nextOpen.setTime(nextOpen.getTime() + 15 * 60 * 1000);
    const ny = getNewYorkParts(nextOpen);
    if (ny.weekday === "Sun" && ny.hour === 17 && ny.minute === 0) { found = true; break; }
  }
  const nextOpenLagos = found ? new Intl.DateTimeFormat("en-NG", {
    timeZone: "Africa/Lagos", dateStyle: "medium", timeStyle: "short", hourCycle: "h23"
  }).format(nextOpen) : "the next Sunday";
  const pairList = "Major pairs such as EUR/USD, GBP/USD, USD/JPY, AUD/USD, USD/CHF and USD/CAD may become available after the weekly open, depending on your broker.";
  if (status.isOpen) {
    return "Forex is currently OPEN. There is no separate Sunday-only forex market: the OTC forex week has reopened. " + pairList +
      " Check your broker's symbol status and spreads before trading. Current Nigeria time: " + lagosTime + ".";
  }
  return "Forex is currently CLOSED. On Sunday, the standard weekly session opens at 5:00 PM New York time (the equivalent Nigeria time changes with US daylight saving). " +
    "The screenshot time is not a tradable session until that opening. Next scheduled open in Nigeria: " + nextOpenLagos + ". " +
    "After it opens, " + pairList + " Broker opening times and spreads can differ; do not place a trade until your broker shows the pair as tradable. Current Nigeria time: " + lagosTime + ".";
}

function formatForexStatus(status) {
  return "Forex market: " + status.status + ". New York time: " + status.newYorkTime +
    " (" + status.timezone + "). Current UTC: " + status.utcTime +
    ". " + status.explanation + " Standard hours: Sunday 5:00 PM to Friday 5:00 PM New York time.";
}

module.exports = { getForexMarketStatus, isForexWeekendQuestion, isMarketHoursQuestion, isCurrentTimeQuestion, formatCurrentTime, formatForexStatus, formatForexSundayGuidance };
