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

function isMarketHoursQuestion(question) {
  return /\b(is|are|was|will)\b.{0,35}\b(market|forex|fx)\b.{0,25}\b(open|closed)\b|\b(market|forex|fx)\b.{0,25}\b(open|closed)\b|\bwhat time\b.{0,25}\b(market|forex|fx)\b/i.test(String(question || ""));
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

function formatForexStatus(status) {
  return "Forex market: " + status.status + ". New York time: " + status.newYorkTime +
    " (" + status.timezone + "). Current UTC: " + status.utcTime +
    ". " + status.explanation + " Standard hours: Sunday 5:00 PM to Friday 5:00 PM New York time.";
}

module.exports = { getForexMarketStatus, isMarketHoursQuestion, isCurrentTimeQuestion, formatCurrentTime, formatForexStatus };
