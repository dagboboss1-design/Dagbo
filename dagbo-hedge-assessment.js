"use strict";

(function (root) {
  function assess(correlation, directionA, directionB, residualExposure, threshold) {
    const limit = Number.isFinite(Number(threshold)) ? Number(threshold) : 0.65;
    const corr = Number(correlation);
    const missingResidual = residualExposure === null || residualExposure === undefined || residualExposure === "";
    const residual = Number(residualExposure);
    const a = String(directionA || "").toUpperCase();
    const b = String(directionB || "").toUpperCase();

    if (correlation === null || correlation === undefined || correlation === "" ||
        !Number.isFinite(corr) || Math.abs(corr) < limit || Math.abs(corr) > 1) {
      return { valid: false, status: "NO VALID HEDGE", reason: "Correlation is missing, invalid, or below the required threshold." };
    }
    if (!["BUY", "SELL"].includes(a) || !["BUY", "SELL"].includes(b)) {
      return { valid: false, status: "NO VALID HEDGE", reason: "Both legs need independently confirmed BUY or SELL directions." };
    }
    if (missingResidual || !Number.isFinite(residual) || residual < 0 || residual > 1) {
      return { valid: false, status: "NO VALID HEDGE", reason: "Combined exposure estimate is missing or invalid." };
    }
    const relationshipAligned = corr >= limit ? a !== b : a === b;
    if (!relationshipAligned) {
      return { valid: false, status: "NO VALID HEDGE", reason: corr >= limit
        ? "Positive correlation requires opposing leg directions."
        : "Negative correlation requires matching leg directions." };
    }
    if (residual > 0.65) {
      return { valid: false, status: "NO VALID HEDGE", reason: "Estimated residual currency exposure is too high." };
    }
    return { valid: true, status: "POTENTIAL HEDGE — REVIEW RISK", reason: "Correlation relationship and simplified currency-exposure screen passed. This is not a broker-sized hedge recommendation." };
  }

  const assessment = { assess: assess };
  if (typeof module !== "undefined" && module.exports) module.exports = assessment;
  if (root) root.DagboHedgeAssessment = assessment;
})(typeof globalThis !== "undefined" ? globalThis : this);
