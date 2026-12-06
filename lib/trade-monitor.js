"use strict";

function evaluateTradeCandleHits(trade, candles, openedAt) {
  const direction = String(trade && trade.direction || "").toUpperCase();
  const entryTime = Number(openedAt);
  const stopLoss = Number(trade && trade.stopLoss);
  const takeProfit = Number(trade && trade.takeProfit);
  if (!["BUY", "SELL"].includes(direction) ||
      !Number.isFinite(entryTime) ||
      !Number.isFinite(stopLoss) || stopLoss <= 0 ||
      !Number.isFinite(takeProfit) || takeProfit <= 0 ||
      !Array.isArray(candles)) {
    return { status: "UNVERIFIABLE", reason: "INVALID_TRADE_OR_CANDLE_DATA" };
  }

  for (const candle of candles) {
    const time = Number(candle && candle.time);
    const high = Number(candle && candle.high);
    const low = Number(candle && candle.low);
    if (!Number.isFinite(time) || time < entryTime ||
        !Number.isFinite(high) || !Number.isFinite(low) || high < low) continue;

    const hitStop = direction === "BUY" ? low <= stopLoss : high >= stopLoss;
    const hitTarget = direction === "BUY" ? high >= takeProfit : low <= takeProfit;
    if (!hitStop && !hitTarget) continue;
    if (hitStop && hitTarget) {
      return { status: "REVIEW", reason: "BOTH_LEVELS_IN_SAME_CANDLE", candle };
    }
    return {
      status: "CLOSED",
      result: hitTarget ? "WIN" : "LOSS",
      exit: hitTarget ? takeProfit : stopLoss,
      closeReason: hitTarget ? "TAKE_PROFIT" : "STOP_LOSS",
      candle
    };
  }
  return { status: "OPEN" };
}

module.exports = { evaluateTradeCandleHits };
