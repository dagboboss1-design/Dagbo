"use strict";

function parseTime(value) {
  const raw = String(value || "");
  if (!raw) return NaN;
  return Date.parse(raw.replace(" ", "T") + (/(Z|[+-]\d\d:\d\d)$/.test(raw) ? "" : "Z"));
}

function returns(candles) {
  const rows = Array.isArray(candles) ? candles : [];
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const previous = rows[i - 1];
    const current = rows[i];
    const previousTime = parseTime(previous.datetime || previous.time);
    const currentTime = parseTime(current.datetime || current.time);
    const previousClose = Number(previous.close);
    const currentClose = Number(current.close);
    if (!Number.isFinite(previousTime) || !Number.isFinite(currentTime) ||
        currentTime <= previousTime || !Number.isFinite(previousClose) ||
        !Number.isFinite(currentClose) || previousClose <= 0 || currentClose <= 0) continue;
    out.push({
      fromTime: previousTime,
      toTime: currentTime,
      value: Math.log(currentClose / previousClose)
    });
  }
  return out;
}

function correlation(first, second) {
  const key = item => String(item.fromTime) + ":" + String(item.toTime);
  const lookup = new Map((Array.isArray(second) ? second : []).map(item => [key(item), Number(item.value)]));
  const aligned = (Array.isArray(first) ? first : [])
    .filter(item => lookup.has(key(item)))
    .map(item => [Number(item.value), lookup.get(key(item))])
    .filter(pair => pair.every(Number.isFinite));
  const count = aligned.length;
  if (count < 25) return null;

  const a = aligned.map(pair => pair[0]);
  const b = aligned.map(pair => pair[1]);
  const meanA = a.reduce((sum, value) => sum + value, 0) / count;
  const meanB = b.reduce((sum, value) => sum + value, 0) / count;
  let covariance = 0, varianceA = 0, varianceB = 0;
  for (let i = 0; i < count; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    covariance += da * db;
    varianceA += da * da;
    varianceB += db * db;
  }
  return varianceA > 0 && varianceB > 0
    ? covariance / Math.sqrt(varianceA * varianceB)
    : null;
}

const api = { parseTime, returns, correlation };
if (typeof module !== "undefined" && module.exports) module.exports = api;
if (typeof globalThis !== "undefined") globalThis.DagboHedgeCorrelation = api;
