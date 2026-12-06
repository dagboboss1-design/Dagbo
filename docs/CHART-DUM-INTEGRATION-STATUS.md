# Chart + DUM integration — implementation checkpoint

Updated: 2026-12-06

## Scope
Work is being carried out on the isolated branch `work/chart-dum-integration` in `dagboboss1-design/Dagbo`. The production `main` branch is unchanged. No Vercel deployment has been started.

## Confirmed repository state
- `chart.html` currently embeds TradingView's hosted Advanced Chart widget in a cross-origin iframe.
- The chart page restores the selected symbol and timeframe from local storage and includes a Lagos clock.
- `api/chart.js` serves cached Twelve Data candles for its supported FX, metals and crypto symbols. It explicitly reports index data as unavailable rather than substituting proxy prices.
- `lib/dum-brain.js` provides DUM intent classification and system-prompt guidance, but it does not itself control the TradingView chart.
- `package.json` currently declares only Upstash Redis and web-push dependencies.

## Important integration constraint
The hosted TradingView embed runs inside a cross-origin iframe. The parent page cannot use TradingView's private/native chart drawing API or reliably inspect/control its chart state. DUM cannot safely draw on that hosted widget merely by sending JavaScript messages to the page.

Native programmatic drawings require an authorized TradingView Charting Library/Advanced Charts integration and its documented API, or a chart renderer owned by this application. Do not claim native drawing support until one of those is actually connected and tested.

## Work status
- [x] Create isolated working branch.
- [x] Inspect the current chart page, chart-data endpoint, DUM brain module, package manifest and DUM tests.
- [x] Identify the existing DUM chat-to-server request path: `/api/push?action=ask-ai`; the hosted chart is not exposed in its request context.
- [x] Add a DUM chat command handler for supported instruments and timeframes. Commands such as `DUM, use SMC to look for a sell setup on GBPJPY 30M` save the selected pair/timeframe and open the existing Chart page.
- [x] Exercise the command handler against GBPJPY 30M, XAUUSD 1H, NAS100 5M and a normal greeting; chart routing passed and the greeting was left untouched.
- [ ] Connect actual candle/chart data to DUM analysis and verify the model uses the selected chart context.
- [ ] Connect native drawing commands to an authorized chart API. The current hosted iframe cannot be controlled for native drawings.
- [ ] Add repository-level automated tests for command parsing, chart context and failure handling.
- [ ] Run the full project test/build suite and review the branch diff.
- [ ] Only after the full integration is verified, merge and deploy. No Vercel deployment has been started.

## Safety rules
- Never fabricate live candles, prices, chart state or trade levels.
- Never place broker orders from a chart-analysis command.
- Preserve the existing chart page and its visual layout unless a change is explicitly tested and reviewed.
- Keep all changes on this branch until approved.
