"use strict";

function chooseAIProvider(task) {
  const section = String(task || "assistant").toLowerCase();
  if (section === "signals") return "claude";
  if (section === "journal") return "openai";
  if (section === "news") return "gemini";
  return "openai";
}

function getAIProviderOrder(primary, configured) {
  const order = [primary, "groq", "openai", "gemini", "claude"];
  return order.filter(function(name, index, all) {
    return !!(configured && configured[name]) && all.indexOf(name) === index;
  });
}

module.exports = { chooseAIProvider, getAIProviderOrder };
