"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ZIP_PATH = "/tmp/dagbo-signal-source.zip";
const TOKEN_PATH = "/tmp/dagbo-export-token.json";

function safeTokenMatch(provided, expected) {
  const a = Buffer.from(String(provided || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (!a.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return res.status(405).json({ error: "Method not allowed" });
  }
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");

  if (!fs.existsSync(TOKEN_PATH) || !fs.existsSync(ZIP_PATH)) {
    return res.status(404).json({ error: "Download link not available or expired." });
  }

  let meta;
  try {
    meta = JSON.parse(fs.readFileSync(TOKEN_PATH, "utf8"));
  } catch (_) {
    return res.status(404).json({ error: "Download link unavailable." });
  }

  if (!meta || !meta.token || (meta.expiresAt && Date.now() > Number(meta.expiresAt))) {
    return res.status(404).json({ error: "Download link has expired." });
  }

  const provided = req.query && req.query.token;
  if (!safeTokenMatch(provided, meta.token)) {
    return res.status(404).json({ error: "Invalid or missing download token." });
  }

  let stat;
  try {
    stat = fs.statSync(ZIP_PATH);
  } catch (_) {
    return res.status(404).json({ error: "Archive not found." });
  }

  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Length", String(stat.size));
  res.setHeader("Content-Disposition", 'attachment; filename="' + (path.basename(meta.filename || "dagbo-signal-app.zip")) + '"');

  const stream = fs.createReadStream(ZIP_PATH);
  stream.on("error", function () {
    if (!res.headersSent) res.status(500).json({ error: "Failed to read archive." });
    else res.end();
  });
  stream.pipe(res);
};
