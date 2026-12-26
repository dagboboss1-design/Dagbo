const { fetchFcsCalendarEvents } = require("../lib/fcs-calendar");
const { getOfficialFallbackEvents, formatLagosTime } = require("../lib/macro-countdowns");

module.exports = async function handler(req, res) {
  res.setHeader("Cache-Control", "s-maxage=300, stale-while-revalidate=600");
  if (req.method !== "GET") return res.status(405).json({ error: "GET required" });
  try {
    const nowDate = new Date();
    const now = nowDate.getTime();
    let events = [];
    let providerDiagnostics = null;
    try {
      events = await fetchFcsCalendarEvents({ now: nowDate });
      providerDiagnostics = events.providerDiagnostics || (events[0] && events[0].providerDiagnostics) || null;
    } catch (feedErr) {
      providerDiagnostics = { error: String(feedErr.message || feedErr), fallback: "Official 2026/2027 Schedule" };
    }

    let visible = (Array.isArray(events) ? events : []).filter(event =>
      event.date &&
      event.date.getTime() >= now - 12 * 60 * 60 * 1000 &&
      event.date.getTime() <= now + 30 * 24 * 60 * 60 * 1000
    ).map(event => ({
      id: event.id,
      eventCode: event.eventCode || "",
      name: event.name,
      currency: event.currency,
      country: event.country || event.currency,
      impact: event.impact,
      date: event.date.toISOString(),
      lagosTime: formatLagosTime(event.date),
      forecast: event.forecast || "",
      previous: event.previous || "",
      actual: event.actual || "",
      source: event.source || "Calendar",
      unit: event.unit || "",
      period: event.period || "",
      sourceUrl: event.sourceUrl || ""
    }));

    let usingOfficialBackup = false;
    if (!visible.length) {
      usingOfficialBackup = true;
      visible = getOfficialFallbackEvents(nowDate)
        .map((ev, idx) => ({
          id: "sched-" + idx + "-" + ev.date.toISOString(),
          eventCode: "",
          name: ev.name,
          currency: ev.currency,
          country: ev.currency,
          impact: ev.impact || "High",
          date: ev.date.toISOString(),
          lagosTime: formatLagosTime(ev.date),
          forecast: ev.forecast || "",
          previous: ev.previous || "",
          actual: ev.actual || "",
          source: ev.source || "Official 2026/2027 Fed & BLS Schedule",
          unit: "",
          period: "",
          sourceUrl: ""
        }));
    }

    const topSource = visible.length ? visible[0].source : "Official 2026/2027 Fed & BLS Schedule";
    const isLiveFeed = !usingOfficialBackup && !/cached|stale|schedule/i.test(String(topSource || ""));

    return res.status(200).json({
      success: true,
      timezone: "Africa/Lagos",
      nowLagos: formatLagosTime(nowDate),
      isLiveFeed,
      source: topSource,
      providerDiagnostics,
      fetchedAt: nowDate.toISOString(),
      events: visible
    });
  } catch (error) {
    console.error("DAGBO FCS calendar error:", error.message);
    return res.status(502).json({
      success: false,
      error: "Economic calendar is unavailable right now.",
      detail: String(error.message || error)
    });
  }
};
