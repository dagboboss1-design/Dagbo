"use strict";

const assert = require("node:assert/strict");
const { classifyDumIntent, buildDumQuestionGuidance, buildDumSystemPrompt } = require("../lib/dum-brain");

const templates = [
  ["identity", ["What is your name?", "Are you DUM?", "Who are you?"]],
  ["app_recommendation", ["What would you like added to the app?", "What should we add to DAGBO SIGNAL?", "What can make this app better?"]],
  ["greeting", ["How are you DUM?", "Good morning", "How far?"]],
  ["market_hours", ["Is forex open on Sunday?", "What are market hours?", "Is the market closed?"]],
  ["price", ["What is the current price of EURUSD?", "Give me a quote", "What is BTC trading at?"]],
  ["chart", ["Explain this chart", "Where is support and resistance?", "Read these candlesticks"]],
  ["trade_setup", ["Give me a BUY signal", "Where is entry and stop loss?", "Should I sell gold?"]],
  ["news", ["What is the NFP forecast?", "Explain today's CPI news", "When is FOMC?"]],
  ["journal", ["Review my journal", "What is my win rate?", "Show my trade performance"]],
  ["education", ["Explain RSI", "What is the difference between BOS and CHOCH?", "Teach me risk management"]],
  ["app_support", ["Why is login failing?", "Fix my notification settings", "The app has an error"]]
];

let count = 0;
for (const [expected, examples] of templates) {
  for (let i = 0; i < 100; i++) {
    const question = examples[i % examples.length] + " " + (i + 1);
    assert.equal(classifyDumIntent(question), expected, question);
    count++;
  }
}
const prompt = buildDumSystemPrompt("Oga", "assistant", "Prefers Lagos time and concise Pidgin-friendly explanations.");
for (const required of ["Your name is DUM", "Never fabricate", "NO TRADE", "uploaded image", "production deployment", "Africa/Lagos", "persistent preferences/context", "Lagos time footer", "Prefers Lagos time"]) {
  assert.ok(prompt.includes(required), "Missing brain rule: " + required);
}
assert.equal(count, 1100);
assert.equal(buildDumQuestionGuidance("What would you like added to DAGBO SIGNAL?").intent, "app_recommendation");
assert.equal(buildDumQuestionGuidance("How was a candlestick created?").intent, "chart");
assert.ok(buildDumQuestionGuidance("What would you like added to DAGBO SIGNAL?").guidance.includes("recommendation"));
assert.equal(classifyDumIntent("How are you DUM?"), "greeting");
assert.equal(classifyDumIntent("Is gold open right now?"), "market_hours");
console.log("DUM brain evaluation passed: " + count + " generated questions across 11 intent groups; product, candle education and prompt safety checks passed.");
