"use strict";

const express = require("express");
const fs = require("fs");
const path = require("path");

try {
  const envPath = path.join(__dirname, ".env");
  if (fs.existsSync(envPath)) {
    for (const rawLine of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq < 1) continue;
      const key = line.slice(0, eq).trim();
      let val = line.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (key && !process.env[key]) process.env[key] = val;
    }
  }
} catch (_) {}

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const ROOT_DIR = __dirname;
const API_DIR = path.join(ROOT_DIR, "api");

app.set("trust proxy", true);
app.use(function (req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});
app.use(express.json({ limit: "6mb" }));
app.use(express.urlencoded({ extended: true, limit: "6mb" }));

// Mount Vercel-style /api/<endpoint> handlers
const apiHandlers = new Map();
if (fs.existsSync(API_DIR)) {
  for (const file of fs.readdirSync(API_DIR)) {
    if (!file.endsWith(".js")) continue;
    const name = file.slice(0, -3);
    apiHandlers.set(name, require(path.join(API_DIR, file)));
  }
}

app.all("/api/:endpoint", async function (req, res) {
  const endpoint = String(req.params.endpoint || "").replace(/\.js$/i, "").replace(/[^a-zA-Z0-9_-]/g, "");
  const handler = apiHandlers.get(endpoint);
  if (!handler) {
    return res.status(404).json({ error: "API endpoint not found" });
  }
  try {
    await handler(req, res);
  } catch (error) {
    console.error("DAGBO API handler error (" + endpoint + "):", error);
    if (!res.headersSent) {
      res.status(500).json({ error: "Internal server error" });
    }
  }
});

// Prevent direct static access to server-side directories and config files
const BLOCKED_PREFIXES = [
  "/api",
  "/lib",
  "/scripts",
  "/tests",
  "/.git",
  "/.github",
  "/github",
  "/node_modules",
  "/.env"
];
const BLOCKED_EXACT = new Set([
  "/server.js",
  "/package.json",
  "/package-lock.json",
  "/vercel.json",
  "/playwright.config.js",
  "/metadata.json",
  "/README.md"
]);

app.use(function (req, res, next) {
  const cleanPath = req.path.toLowerCase();
  if (
    BLOCKED_EXACT.has(cleanPath) ||
    BLOCKED_PREFIXES.some(function (prefix) {
      return cleanPath === prefix || cleanPath.startsWith(prefix + "/");
    })
  ) {
    return res.status(404).send("Not found");
  }
  next();
});

app.use(express.static(ROOT_DIR, {
  extensions: ["html"],
  index: "index.html",
  maxAge: "1h",
  setHeaders: function (res, filePath) {
    if (filePath.endsWith(".html") || filePath.endsWith("service-worker.js") || filePath.endsWith("firebase-applet-config.json")) {
      res.setHeader("Cache-Control", "no-cache");
    }
  }
}));

app.use(function (err, req, res, next) {
  if (!err) return next();
  if (err.type === "entity.parse.failed" || (err instanceof SyntaxError && err.status === 400 && "body" in err)) {
    return res.status(400).json({ error: "Invalid JSON request body." });
  }
  if (err.type === "entity.too.large" || err.status === 413) {
    return res.status(413).json({ error: "Request payload is too large." });
  }
  console.error("DAGBO Express middleware error:", err && err.message ? err.message : err);
  if (res.headersSent) return next(err);
  if (req && req.path && req.path.startsWith("/api/")) {
    return res.status(500).json({ error: "Internal server error" });
  }
  return res.status(500).send("Temporary server error. Please refresh.");
});

app.use(function (req, res) {
  if (req.path.startsWith("/api/")) {
    return res.status(404).json({ error: "API endpoint not found" });
  }
  res.status(404).sendFile(path.join(ROOT_DIR, "index.html"));
});

const { startAutoScanner } = require("./lib/auto-scanner");

process.on("unhandledRejection", function (reason) {
  console.error("DAGBO unhandled promise rejection:", reason && reason.stack ? reason.stack : reason);
});

process.on("uncaughtException", function (err) {
  console.error("DAGBO uncaught exception:", err && err.stack ? err.stack : err);
});

const server = app.listen(PORT, HOST, function () {
  console.log("DAGBO SIGNAL listening on http://" + HOST + ":" + PORT);
  startAutoScanner();
});

server.on("error", function (err) {
  console.error("DAGBO HTTP server error:", err && err.message ? err.message : err);
});
