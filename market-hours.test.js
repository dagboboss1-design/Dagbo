"use strict";
const assert = require("node:assert/strict");
const { getForexMarketStatus, isForexWeekendQuestion, isMarketHoursQuestion, isCurrentTimeQuestion, formatCurrentTime, formatForexStatus, formatForexSundayGuidance } = require("../lib/market-hours");

function status(iso) { return getForexMarketStatus(new Date(iso)); }

// Sunday before the New York 17:00 open is closed.
assert.equal(status("2026-12-06T21:59:00.000Z").isOpen, false); // 16:59 EST
assert.equal(status("2026-12-06T22:00:00.000Z").isOpen, true);  // 17:00 EST
// Friday closes at 17:00 New York time.
assert.equal(status("2026-12-11T21:59:00.000Z").isOpen, true);  // 16:59 EST
assert.equal(status("2026-12-11T22:00:00.000Z").isOpen, false); // 17:00 EST
assert.equal(status("2026-12-12T12:00:00.000Z").isOpen, false); // Saturday
assert.equal(status("2026-12-06T20:00:00.000Z").status, "OPENING_SOON");
// DST is handled by the IANA New York timezone, not a hard-coded UTC offset.
assert.equal(status("2026-07-05T20:59:00.000Z").isOpen, false); // 16:59 EDT
assert.equal(status("2026-07-05T21:00:00.000Z").isOpen, true);  // 17:00 EDT

assert.equal(isMarketHoursQuestion("Is the market open?"), true);
assert.equal(isMarketHoursQuestion("Is forex open now?"), true);
assert.equal(isMarketHoursQuestion("Is EURUSD open now?"), true);
assert.equal(isMarketHoursQuestion("Is gold open now?"), true);
assert.equal(isMarketHoursQuestion("Is BTC open now?"), true);
assert.equal(isForexWeekendQuestion("Which forex market can I trade on Sunday?"), true);
assert.equal(isMarketHoursQuestion("Which forex market can I trade on Sunday?"), true);
assert.equal(isForexWeekendQuestion("Can I trade EURUSD on Saturday?"), true);
assert.match(formatForexSundayGuidance(new Date("2026-12-06T11:39:00.000Z")), /CLOSED/);
assert.match(formatForexSundayGuidance(new Date("2026-12-06T11:39:00.000Z")), /23:00/);
assert.match(formatForexSundayGuidance(new Date("2026-12-06T22:00:00.000Z")), /OPEN/);
assert.equal(isMarketHoursQuestion("What is an order block?"), false);
assert.equal(isCurrentTimeQuestion("So now what is the time?"), true);
assert.equal(isCurrentTimeQuestion("What time is it now?"), true);
assert.equal(isCurrentTimeQuestion("What is the current time?"), true);
assert.equal(isCurrentTimeQuestion("What is an order block?"), false);
assert.match(formatCurrentTime(new Date("2026-12-06T11:28:00.000Z")), /Lagos/);
assert.match(formatForexStatus(status("2026-12-06T22:00:00.000Z")), /OPEN/);
assert.match(formatForexStatus(status("2026-12-06T22:00:00.000Z")), /Lagos time/);
assert.doesNotMatch(formatForexStatus(status("2026-12-06T22:00:00.000Z")), /New York|EST/);
console.log("Market-hours tests passed (9 assertions).");
