(function (root) {
  "use strict";

  var CHART_STATE_KEY = "dagbo_chart_state";
  var DRAWINGS_KEY = "dagbo_chart_drawings";
  var INDICATORS_KEY = "dagbo_chart_indicators";
  var NAV_CONFIRM_KEY = "dagbo_nav_intent";
  var channel = (function () {
    try {
      if (root.DagboResilience && typeof root.DagboResilience.safeChannel === "function") {
        return root.DagboResilience.safeChannel("dagbo_app_control");
      }
      return typeof BroadcastChannel === "function" ? new BroadcastChannel("dagbo_app_control") : null;
    } catch (_) {
      return null;
    }
  })();

  var TV_SYMBOLS = {
    XAUUSD: "OANDA:XAUUSD", GOLD: "OANDA:XAUUSD", XAGUSD: "OANDA:XAGUSD", SILVER: "OANDA:XAGUSD",
    EURUSD: "OANDA:EURUSD", GBPUSD: "OANDA:GBPUSD", USDJPY: "OANDA:USDJPY",
    GBPJPY: "OANDA:GBPJPY", AUDUSD: "OANDA:AUDUSD", USDCHF: "OANDA:USDCHF",
    USDCAD: "OANDA:USDCAD", NZDUSD: "OANDA:NZDUSD", EURJPY: "OANDA:EURJPY", EURGBP: "OANDA:EURGBP",
    BTCUSD: "BINANCE:BTCUSDT", BTC: "BINANCE:BTCUSDT", ETHUSD: "BINANCE:ETHUSDT", ETH: "BINANCE:ETHUSDT",
    US30: "TVC:DJI", US100: "NASDAQ:NDX", NAS100: "NASDAQ:NDX", US500: "SP:SPX"
  };

  function normalizePair(raw) {
    var s = String(raw || "XAUUSD").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (s === "GOLD") return "XAUUSD";
    if (s === "SILVER") return "XAGUSD";
    if (s === "BTC") return "BTCUSD";
    if (s === "ETH") return "ETHUSD";
    if (s === "NAS100") return "US100";
    return TV_SYMBOLS[s] ? s : "XAUUSD";
  }

  function normalizeTf(raw) {
    var s = String(raw || "15").trim().toLowerCase();
    if (s === "1m" || s === "1" || s === "1min") return "1";
    if (s === "5m" || s === "5" || s === "5min") return "5";
    if (s === "15m" || s === "15" || s === "15min") return "15";
    if (s === "30m" || s === "30" || s === "30min") return "30";
    if (s === "1h" || s === "60" || s === "60m" || s === "1hour") return "60";
    if (s === "4h" || s === "240" || s === "240m" || s === "4hour") return "240";
    if (s === "1d" || s === "d" || s === "daily" || s === "1day") return "D";
    if (s === "1w" || s === "w" || s === "weekly" || s === "1week") return "W";
    if (s === "1mo" || s === "mo" || s === "monthly" || s === "1month") return "1month";
    return "15";
  }

  function tfLabel(tf) {
    var map = { "1": "1m", "5": "5m", "15": "15m", "30": "30m", "60": "1h", "240": "4h", "D": "1D", "W": "1W", "M": "1M", "1day": "1D", "1week": "1W", "1month": "1M" };
    return map[String(tf)] || String(tf);
  }

  function readJson(key, fallback) {
    if (root.DagboResilience && root.DagboResilience.safeStorage) {
      return root.DagboResilience.safeStorage.getJson(key, fallback);
    }
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) {
      return fallback;
    }
  }

  function writeJson(key, value) {
    if (root.DagboResilience && root.DagboResilience.safeStorage) {
      return root.DagboResilience.safeStorage.setJson(key, value);
    }
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) {}
  }

  async function ctrlFetch(url, options) {
    var opts = Object.assign({ timeoutMs: 12000, cache: "no-store" }, options || {});
    if (root.DagboResilience && typeof root.DagboResilience.safeFetch === "function") {
      return root.DagboResilience.safeFetch(url, opts);
    }
    var ms = opts.timeoutMs;
    delete opts.timeoutMs;
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { try { controller.abort(); } catch (_) {} }, ms) : null;
    if (controller) opts.signal = controller.signal;
    try {
      return await fetch(url, opts);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function ctrlSafeJson(res, fallback) {
    try {
      if (root.DagboResilience && typeof root.DagboResilience.safeJson === "function") {
        return await root.DagboResilience.safeJson(res, fallback);
      }
      var txt = await res.text();
      if (!txt || txt.trim().charAt(0) === "<") return {};
      return JSON.parse(txt);
    } catch (_) {
      return {};
    }
  }

  function emit(event, detail) {
    var payload = { event: event, detail: detail || {}, at: Date.now() };
    if (channel) {
      try { channel.postMessage(payload); } catch (e) {}
    }
    try {
      window.dispatchEvent(new CustomEvent("dagbo:app-control", { detail: payload }));
    } catch (e) {}
  }

  function getChartState() {
    var base = readJson(CHART_STATE_KEY, { pair: "XAUUSD", interval: "30", chartType: "candles" }) || {};
    var pair = normalizePair(base.pair || "XAUUSD");
    var interval = normalizeTf(base.interval || base.timeframe || "30");
    var drawings = readJson(DRAWINGS_KEY, []);
    var indicators = readJson(INDICATORS_KEY, []);
    return {
      pair: pair,
      symbol: TV_SYMBOLS[pair] || "OANDA:XAUUSD",
      timeframe: tfLabel(interval),
      interval: interval,
      chartType: base.chartType || "candles",
      drawings: Array.isArray(drawings) ? drawings : [],
      indicators: Array.isArray(indicators) ? indicators : [],
      updatedAt: base.updatedAt || null
    };
  }

  function changeSymbol(symbol) {
    var pair = normalizePair(symbol);
    var state = readJson(CHART_STATE_KEY, {}) || {};
    state.pair = pair;
    state.symbol = TV_SYMBOLS[pair] || "OANDA:XAUUSD";
    state.updatedAt = new Date().toISOString();
    writeJson(CHART_STATE_KEY, state);
    try { localStorage.setItem("dagbo_chart_pinned_pair", pair); } catch (e) {}
    emit("changeSymbol", { pair: pair, symbol: state.symbol });
    return getChartState();
  }

  function changeTimeframe(timeframe) {
    var interval = normalizeTf(timeframe);
    var state = readJson(CHART_STATE_KEY, {}) || {};
    state.interval = interval;
    state.timeframe = tfLabel(interval);
    state.updatedAt = new Date().toISOString();
    writeJson(CHART_STATE_KEY, state);
    emit("changeTimeframe", { interval: interval, timeframe: state.timeframe });
    return getChartState();
  }

  function setChartType(chartType) {
    var clean = ["candles", "line", "bars"].indexOf(String(chartType).toLowerCase()) >= 0 ? String(chartType).toLowerCase() : "candles";
    var state = readJson(CHART_STATE_KEY, {}) || {};
    state.chartType = clean;
    state.updatedAt = new Date().toISOString();
    writeJson(CHART_STATE_KEY, state);
    emit("setChartType", { chartType: clean });
    return getChartState();
  }

  function addDrawing(type, price, data) {
    var drawings = readJson(DRAWINGS_KEY, []);
    if (!Array.isArray(drawings)) drawings = [];
    var state = getChartState();
    var id = "drw_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7);
    var entry = Object.assign({
      id: id,
      type: String(type || "hline"),
      pair: state.pair,
      timeframe: state.timeframe,
      price: price != null && Number.isFinite(Number(price)) ? Number(price) : null,
      createdAt: new Date().toISOString()
    }, data || {});
    drawings.push(entry);
    drawings = drawings.slice(-60);
    writeJson(DRAWINGS_KEY, drawings);
    emit("addDrawing", entry);
    return entry;
  }

  function removeDrawing(id) {
    var drawings = readJson(DRAWINGS_KEY, []);
    if (!Array.isArray(drawings)) return [];
    var filtered = drawings.filter(function (d) { return d && d.id !== id; });
    writeJson(DRAWINGS_KEY, filtered);
    emit("removeDrawing", { id: id });
    return filtered;
  }

  function clearDrawings(pairOnly) {
    var drawings = readJson(DRAWINGS_KEY, []);
    var state = getChartState();
    var next = pairOnly && Array.isArray(drawings)
      ? drawings.filter(function (d) { return d && d.pair !== state.pair; })
      : [];
    writeJson(DRAWINGS_KEY, next);
    emit("clearDrawings", { pair: pairOnly ? state.pair : "ALL" });
    return next;
  }

  function addIndicator(name) {
    var clean = String(name || "").trim();
    if (!clean) return getChartState().indicators;
    var list = readJson(INDICATORS_KEY, []);
    if (!Array.isArray(list)) list = [];
    if (list.indexOf(clean) === -1) list.push(clean);
    writeJson(INDICATORS_KEY, list);
    emit("addIndicator", { name: clean, indicators: list });
    return list;
  }

  function removeIndicator(name) {
    var list = readJson(INDICATORS_KEY, []);
    if (!Array.isArray(list)) list = [];
    var next = list.filter(function (x) { return String(x).toLowerCase() !== String(name).toLowerCase(); });
    writeJson(INDICATORS_KEY, next);
    emit("removeIndicator", { name: name, indicators: next });
    return next;
  }

  function applySetupToChart(setup) {
    if (!setup || typeof setup !== "object") return null;
    if (setup.pair) changeSymbol(setup.pair);
    if (setup.timeframe) changeTimeframe(setup.timeframe);
    var pair = normalizePair(setup.pair || getChartState().pair);
    var tf = tfLabel(normalizeTf(setup.timeframe || getChartState().timeframe));
    // Clear older DUM auto-setup drawings on this pair so chart stays clean
    var existing = readJson(DRAWINGS_KEY, []);
    var kept = Array.isArray(existing) ? existing.filter(function (d) { return !(d && d.source === "DUM_SETUP" && d.pair === pair); }) : [];
    var added = [];
    function pushSetupItem(type, label, price, extra) {
      if (price == null || !Number.isFinite(Number(price))) return;
      var item = Object.assign({
        id: "dum_" + type + "_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
        type: type,
        label: label,
        pair: pair,
        timeframe: tf,
        price: Number(price),
        source: "DUM_SETUP",
        createdAt: new Date().toISOString()
      }, extra || {});
      kept.push(item);
      added.push(item);
    }

    if (setup.bos) pushSetupItem("bos", setup.bos.label || "BOS", setup.bos.price, { color: "#00FF88" });
    if (setup.choch) pushSetupItem("choch", setup.choch.label || "CHoCH", setup.choch.price, { color: "#F59E0B" });
    if (setup.orderBlock && /^(SMC|ICT|Day Trading)$/i.test(String(setup.style || ""))) {
      pushSetupItem("ob", setup.orderBlock.type || "Order Block", setup.orderBlock.high, { high: setup.orderBlock.high, low: setup.orderBlock.low, color: "#8B5CF6" });
    }
    if (setup.fvg && /^(SMC|ICT|Day Trading)$/i.test(String(setup.style || ""))) {
      pushSetupItem("fvg", setup.fvg.type || "FVG", setup.fvg.high, { high: setup.fvg.high, low: setup.fvg.low, color: "#3B82F6" });
    }
    if (Number.isFinite(Number(setup.resistanceLevel))) {
      pushSetupItem("resistance", "RESISTANCE", setup.resistanceLevel, { color: "#F59E0B" });
    }
    if (Number.isFinite(Number(setup.supportLevel))) {
      pushSetupItem("support", "SUPPORT", setup.supportLevel, { color: "#F59E0B" });
    }
    if (setup.liquidity && /^(SMC|ICT|Liquidity|Contrarian)$/i.test(String(setup.style || ""))) {
      pushSetupItem("liquidity", "BSL Liquidity", setup.liquidity.buyside, { color: "#F59E0B" });
      pushSetupItem("liquidity", "SSL Liquidity", setup.liquidity.sellside, { color: "#F59E0B" });
    }
    if (setup.entry) pushSetupItem("entry", "ENTRY (" + (setup.direction || "SETUP") + ")", setup.entry, { color: "#FFFFFF" });
    if (setup.sl) pushSetupItem("sl", "STOP LOSS", setup.sl, { color: "#FF4444" });
    if (setup.tp1) pushSetupItem("tp", "TP1", setup.tp1, { color: "#2196F3" });
    if (setup.tp2) pushSetupItem("tp", "TP2", setup.tp2, { color: "#2196F3" });
    if (setup.tp3) pushSetupItem("tp", "TP3", setup.tp3, { color: "#2196F3" });
    if (setup.invalidation) pushSetupItem("invalidation", "INVALIDATION", setup.invalidation, { color: "#F59E0B" });

    writeJson(DRAWINGS_KEY, kept.slice(-60));
    if (setup.style === "VWAP") addIndicator("VWAP");
    else if (setup.style === "Mean Reversion" || setup.style === "Range Trading") addIndicator("Bollinger Bands");
    else if (setup.style === "Trend" || setup.style === "Momentum" || setup.style === "Swing") addIndicator("EMA");

    emit("applySetupToChart", { pair: pair, timeframe: tf, count: added.length });
    return { pair: pair, timeframe: tf, drawingsAdded: added };
  }

  // ── Shared Sound Alert Synthesizer (respects dagbo_settings.sound) ────────
  var _audioCtx = null;
  var _lastSoundAt = 0;

  function ensureAudioContext() {
    if (typeof window === "undefined") return null;
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      if (!_audioCtx) _audioCtx = new Ctx();
      if (_audioCtx.state === "suspended") {
        _audioCtx.resume().catch(function () {});
      }
      return _audioCtx;
    } catch (e) {
      return null;
    }
  }

  function unlockAudio() {
    var ctx = ensureAudioContext();
    if (!ctx) return;
    try {
      if (ctx.state === "suspended") ctx.resume().catch(function () {});
    } catch (e) {}
  }

  if (typeof window !== "undefined" && typeof document !== "undefined") {
    ["pointerdown", "touchstart", "keydown"].forEach(function (evName) {
      document.addEventListener(evName, unlockAudio, { passive: true, once: true });
    });
  }

  function isSoundEnabled() {
    var s = readJson("dagbo_settings", {}) || {};
    return s.sound === true;
  }

  function playToneSequence(ctx, notes) {
    var now = ctx.currentTime + 0.01;
    notes.forEach(function (n) {
      var osc = ctx.createOscillator();
      var gain = ctx.createGain();
      osc.type = n.wave || "sine";
      osc.frequency.setValueAtTime(n.freq, now + n.start);
      gain.gain.setValueAtTime(0.0001, now + n.start);
      gain.gain.exponentialRampToValueAtTime(n.vol || 0.12, now + n.start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + n.start + n.dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + n.start);
      osc.stop(now + n.start + n.dur + 0.02);
    });
  }

  function playSignalSound(type, opts) {
    var force = !!(opts && opts.force);
    if (!force && !isSoundEnabled()) return false;
    var minGap = (opts && Number(opts.cooldownMs)) || 450;
    var nowMs = Date.now();
    if (!force && nowMs - _lastSoundAt < minGap) return false;
    var ctx = ensureAudioContext();
    if (!ctx) return false;
    _lastSoundAt = nowMs;

    var kind = String(type || "signal").toLowerCase();
    var seq;
    if (kind === "strong") {
      seq = [
        { freq: 880, start: 0, dur: 0.11, vol: 0.14, wave: "triangle" },
        { freq: 1108.73, start: 0.11, dur: 0.11, vol: 0.14, wave: "triangle" },
        { freq: 1318.51, start: 0.22, dur: 0.22, vol: 0.15, wave: "triangle" }
      ];
    } else if (kind === "sell") {
      seq = [
        { freq: 698.46, start: 0, dur: 0.11, vol: 0.13, wave: "triangle" },
        { freq: 523.25, start: 0.12, dur: 0.18, vol: 0.13, wave: "triangle" }
      ];
    } else if (kind === "reply") {
      seq = [
        { freq: 659.25, start: 0, dur: 0.08, vol: 0.08, wave: "sine" },
        { freq: 880, start: 0.08, dur: 0.12, vol: 0.09, wave: "sine" }
      ];
    } else if (kind === "test") {
      seq = [
        { freq: 880, start: 0, dur: 0.12, vol: 0.14, wave: "triangle" },
        { freq: 1174.66, start: 0.13, dur: 0.2, vol: 0.14, wave: "triangle" }
      ];
    } else {
      seq = [
        { freq: 783.99, start: 0, dur: 0.1, vol: 0.12, wave: "triangle" },
        { freq: 1046.5, start: 0.11, dur: 0.18, vol: 0.13, wave: "triangle" }
      ];
    }

    if (ctx.state === "suspended") {
      ctx.resume().then(function () { playToneSequence(ctx, seq); }).catch(function () {});
    } else {
      playToneSequence(ctx, seq);
    }
    return true;
  }

  var DUM_VOICE_PRESETS = {
    standard: { label: "Standard", baseRate: 1.0, basePitch: 1.0, slot: 0 },
    male:     { label: "Male", baseRate: 0.96, basePitch: 0.78, slot: 1 },
    female:   { label: "Female", baseRate: 1.03, basePitch: 1.22, slot: 2 },
    robot:    { label: "Robot", baseRate: 1.08, basePitch: 0.62, slot: 3 },
    pidgin:   { label: "Naija Pidgin", baseRate: 0.97, basePitch: 1.06, slot: 4 },
    calm:     { label: "Calm", baseRate: 0.86, basePitch: 0.92, slot: 5 }
  };

  function getDumVoiceSettings() {
    var s = readJson("dagbo_settings", {}) || {};
    return s && typeof s === "object" ? s : {};
  }

  function resolveDumSpeechParams(prefs) {
    var s = prefs && typeof prefs === "object" ? prefs : getDumVoiceSettings();
    var mode = DUM_VOICE_PRESETS[s.dumVoice] ? s.dumVoice : "standard";
    var preset = DUM_VOICE_PRESETS[mode];
    var languageMap = { en: "en-NG", pidgin: "en-NG", yo: "yo-NG", ig: "ig-NG", ha: "ha-NG" };
    var lang = languageMap[s.language || "en"] || "en-NG";
    var rawSpeed = Number(s.dumVoiceSpeed);
    var rawPitch = Number(s.dumVoicePitch);
    var speedMul = Number.isFinite(rawSpeed) && rawSpeed >= 0.5 && rawSpeed <= 1.8 ? rawSpeed : 1.0;
    var pitchMul = Number.isFinite(rawPitch) && rawPitch >= 0.5 && rawPitch <= 1.8 ? rawPitch : 1.0;
    var rate = Math.max(0.65, Math.min(1.5, Number((preset.baseRate * speedMul).toFixed(2))));
    var pitch = Math.max(0.55, Math.min(1.65, Number((preset.basePitch * pitchMul).toFixed(2))));
    return {
      mode: mode,
      label: preset.label,
      lang: lang,
      rate: rate,
      pitch: pitch
    };
  }

  function pickDumSpeechVoice(mode, lang, voicesList) {
    var voices = Array.isArray(voicesList)
      ? voicesList
      : ((typeof window !== "undefined" && "speechSynthesis" in window && typeof window.speechSynthesis.getVoices === "function")
          ? (window.speechSynthesis.getVoices() || [])
          : []);
    if (!voices.length) return null;
    var mKey = DUM_VOICE_PRESETS[mode] ? mode : "standard";
    var prefix = String(lang || "en-NG").split("-")[0].toLowerCase();
    var matching = voices.filter(function (v) { return String(v.lang || "").toLowerCase().indexOf(prefix) === 0; });
    var enVoices = voices.filter(function (v) { return /^en(-|_|$)/i.test(String(v.lang || "")); });
    var candidates = matching.length ? matching : (enVoices.length ? enVoices : voices);
    var priorityPatterns = {
      standard: [/natural|premium|enhanced/i, /en[-_]ng|nigeria/i, /google|microsoft|en[-_]gb|en[-_]us/i],
      female: [/\b(female|woman)\b|samantha|victoria|karen|moira|tessa|fiona|kate|serena|susan|zira|aria|jenny|libby|sonia|natasha|google uk english female/i, /\b(sfg|tpf|iol|fis)\b/i],
      male: [/\b(male|man)\b|daniel|david|george|james|mark|alex|oliver|arthur|ryan|guy|thomas|google uk english male/i, /\b(rjs|gbd|tpd|tfn)\b/i],
      robot: [/fred|albert|junior|whisper|robot|compact|espeak/i, /microsoft/i],
      pidgin: [/nigeria|nigerian|en[-_]ng|lagos/i, /africa|en[-_]gh|en[-_]ke|en[-_]za/i, /en[-_]gb/i],
      calm: [/natural|premium|enhanced|serena|samantha|daniel/i, /google|microsoft/i]
    };
    var list = priorityPatterns[mKey] || priorityPatterns.standard;
    for (var pi = 0; pi < list.length; pi++) {
      var rx = list[pi];
      var found = candidates.find(function (v) {
        return rx.test(String(v.name || "") + " " + String(v.lang || ""));
      });
      if (found) return found;
    }
    if (candidates.length > 1) {
      var slot = DUM_VOICE_PRESETS[mKey].slot || 0;
      return candidates[slot % candidates.length] || candidates[0];
    }
    return candidates[0] || null;
  }

  function formatDumSpeechText(text) {
    var clean = String(text || "");
    clean = clean.replace(/```[\s\S]*?```/g, " Code snippet omitted. ");
    clean = clean.replace(/`([^`]+)`/g, "$1");
    clean = clean.replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1");
    clean = clean.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    clean = clean.replace(/https?:\/\/\S+/g, "");
    clean = clean.replace(/<[^>]*>/g, " ");
    clean = clean.replace(/^#{1,6}\s+/gm, "");
    clean = clean.replace(/^>\s?/gm, "");
    clean = clean.replace(/^\s*[-*•]+\s+/gm, "");
    clean = clean.replace(/\|/g, ", ");
    clean = clean.replace(/[*_~]+/g, "");
    clean = clean.replace(/[↗↙→←•◈⚡︎⚡▤✳▧◫🔔⚙👑↺]/g, " ");
    clean = clean.replace(/\s+/g, " ").trim();
    return clean;
  }

  var _dumKeepAliveTimer = null;
  function clearDumSpeechKeepAlive() {
    if (_dumKeepAliveTimer) {
      clearInterval(_dumKeepAliveTimer);
      _dumKeepAliveTimer = null;
    }
  }

  function withDumSpeechVoices(callback) {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) {
      callback([]);
      return;
    }
    var voices = (typeof window.speechSynthesis.getVoices === "function" && window.speechSynthesis.getVoices()) || [];
    if (voices.length) {
      callback(voices);
      return;
    }
    var done = false;
    function finish() {
      if (done) return;
      done = true;
      var loaded = (typeof window.speechSynthesis.getVoices === "function" && window.speechSynthesis.getVoices()) || [];
      callback(loaded);
    }
    if ("addEventListener" in window.speechSynthesis) {
      var onLoaded = function () {
        try { window.speechSynthesis.removeEventListener("voiceschanged", onLoaded); } catch (_) {}
        finish();
      };
      try { window.speechSynthesis.addEventListener("voiceschanged", onLoaded); } catch (_) {}
    }
    setTimeout(finish, 260);
  }

  function stopDumSpeechPlayback() {
    clearDumSpeechKeepAlive();
    try {
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    } catch (_) {}
  }

  function speakDumText(text, opts) {
    var options = opts && typeof opts === "object" ? opts : {};
    if (typeof window === "undefined" || !("speechSynthesis" in window) || !("SpeechSynthesisUtterance" in window)) {
      if (typeof options.onUnavailable === "function") options.onUnavailable();
      return false;
    }
    var clean = formatDumSpeechText(text);
    if (!clean) {
      if (typeof options.onEnd === "function") options.onEnd();
      return false;
    }
    var prefs = options.prefs || getDumVoiceSettings();
    var p = resolveDumSpeechParams(prefs);

    function startUtterance(voices) {
      clearDumSpeechKeepAlive();
      try { window.speechSynthesis.cancel(); } catch (_) {}
      var u = new SpeechSynthesisUtterance(clean);
      var chosen = pickDumSpeechVoice(p.mode, p.lang, voices);
      if (chosen) {
        u.voice = chosen;
        u.lang = chosen.lang || p.lang;
      } else {
        var prefix = String(p.lang || "en-NG").split("-")[0].toLowerCase();
        u.lang = (prefix === "yo" || prefix === "ig" || prefix === "ha") ? "en-NG" : p.lang;
      }
      u.rate = p.rate;
      u.pitch = p.pitch;
      if (typeof options.onCreate === "function") options.onCreate(u, p, chosen);
      u.onstart = function () {
        clearDumSpeechKeepAlive();
        _dumKeepAliveTimer = setInterval(function () {
          try {
            if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
              window.speechSynthesis.resume();
            } else if (!window.speechSynthesis.speaking) {
              clearDumSpeechKeepAlive();
            }
          } catch (_) { clearDumSpeechKeepAlive(); }
        }, 10000);
        if (typeof options.onStart === "function") options.onStart(u, p, chosen);
      };
      u.onpause = function () {
        if (typeof options.onPause === "function") options.onPause(u);
      };
      u.onresume = function () {
        if (typeof options.onResume === "function") options.onResume(u);
      };
      u.onend = function () {
        clearDumSpeechKeepAlive();
        if (typeof options.onEnd === "function") options.onEnd(u);
      };
      u.onerror = function (ev) {
        clearDumSpeechKeepAlive();
        if (typeof options.onError === "function") options.onError(ev, u);
      };
      try {
        window.speechSynthesis.speak(u);
      } catch (err) {
        clearDumSpeechKeepAlive();
        if (typeof options.onError === "function") options.onError(err, u);
      }
    }

    withDumSpeechVoices(startUtterance);
    return true;
  }

  function navigateTo(url) {
    try { localStorage.setItem(NAV_CONFIRM_KEY, JSON.stringify({ url: url, at: Date.now() })); } catch (e) {}
    window.location.href = url;
  }

  function openSignals() { navigateTo("signals.html"); }
  function openJournal() { navigateTo("journal.html"); }
  function openNews() { navigateTo("news.html"); }
  function openSettings() { navigateTo("settings.html"); }
  function openChart() { navigateTo("chart.html"); }

  // Generate ultra-crisp 1600x960 TradingView-style PNG image (100% Green/Red candles on Pure Black #000000)
  function renderChartSetupImage(opts) {
    var pair = normalizePair(opts && opts.pair ? opts.pair : "XAUUSD");
    var tf = opts && opts.timeframe ? String(opts.timeframe) : "15M";
    var chartOnly = !!(opts && opts.chartOnly);
    var strategy = (opts && opts.style) || "Price Action";
    var direction = chartOnly ? "CHART" : ((opts && opts.direction) || "WAIT");
    var liveData = !!(opts && opts.liveData);
    var sourceLabel = (opts && opts.sourceLabel) ? String(opts.sourceLabel) : "Live Candles";
    var rawCandles = Array.isArray(opts && opts.candles) ? opts.candles.slice(-48) : [];

    var decimals = /JPY$/.test(pair) ? 3 : /^(XAUUSD|BTCUSD|ETHUSD|US30|US100|US500)$/.test(pair) ? 2 : 5;
    function fmt(v) { return Number.isFinite(Number(v)) ? Number(v).toFixed(decimals) : "--"; }

    if (rawCandles.length < 12) {
      var uCanvas = document.createElement("canvas");
      uCanvas.width = 1280;
      uCanvas.height = 720;
      var uCtx = uCanvas.getContext("2d");
      uCtx.fillStyle = "#000000";
      uCtx.fillRect(0, 0, uCanvas.width, uCanvas.height);
      uCtx.strokeStyle = "#222222";
      uCtx.lineWidth = 2;
      uCtx.strokeRect(24, 24, uCanvas.width - 48, uCanvas.height - 48);
      uCtx.fillStyle = "#FFFFFF";
      uCtx.font = "bold 40px system-ui, -apple-system, sans-serif";
      uCtx.textAlign = "center";
      uCtx.fillText(pair + " " + tf + " · Chart Feed Unavailable", uCanvas.width / 2, uCanvas.height / 2 - 22);
      uCtx.fillStyle = "#9CA3AF";
      uCtx.font = "24px system-ui, -apple-system, sans-serif";
      uCtx.fillText("No real market candles returned right now. No fake candles generated.", uCanvas.width / 2, uCanvas.height / 2 + 28);
      uCtx.fillStyle = "#00FF88";
      uCtx.font = "bold 20px system-ui, -apple-system, sans-serif";
      uCtx.fillText("Tap Open Chart to view live TradingView.", uCanvas.width / 2, uCanvas.height / 2 + 78);
      return uCanvas.toDataURL("image/png");
    }

    var candles = rawCandles.map(function (c) {
      return {
        open: Number(c.open),
        high: Number(c.high),
        low: Number(c.low),
        close: Number(c.close),
        volume: Number(c.volume || 1),
        datetime: String(c.datetime || "")
      };
    });

    var analysis = (opts && opts.analysis) || {};
    var lastClose = candles[candles.length - 1].close;
    var rangeHi = Math.max.apply(null, candles.map(function (c) { return c.high; }));
    var rangeLo = Math.min.apply(null, candles.map(function (c) { return c.low; }));
    var span = Math.max(rangeHi - rangeLo, lastClose * 0.001);

    var entry = analysis.entry != null ? Number(analysis.entry) : lastClose;
    var sl = analysis.sl != null ? Number(analysis.sl) : (direction === "SELL" ? entry + span * 0.35 : entry - span * 0.35);
    var tp1 = analysis.tp1 != null ? Number(analysis.tp1) : (direction === "SELL" ? entry - span * 0.42 : entry + span * 0.42);
    var tp2 = analysis.tp2 != null ? Number(analysis.tp2) : (direction === "SELL" ? entry - span * 0.72 : entry + span * 0.72);
    var tp3 = analysis.tp3 != null ? Number(analysis.tp3) : (direction === "SELL" ? entry - span * 1.05 : entry + span * 1.05);
    var invalidation = analysis.invalidation != null ? Number(analysis.invalidation) : sl;

    var showSmcZones = !chartOnly && /^(SMC|ICT|Day Trading)$/i.test(strategy);
    var showLiquidity = !chartOnly && /^(SMC|ICT|Liquidity|Contrarian)$/i.test(strategy);
    var showRangeBounds = !chartOnly && /^(Breakout|Range Trading|Mean Reversion|VWAP|Price Action|Chart Pattern|Trend|Momentum|Scalping|Swing|Position|H4)$/i.test(strategy);
    var showEmas = !chartOnly && !/^(Liquidity)$/i.test(strategy);
    var showVwap = !chartOnly && /^(VWAP|Mean Reversion|Day Trading|Scalping)$/i.test(strategy);
    var showBollinger = !chartOnly && /^(Mean Reversion|Range Trading|Contrarian)$/i.test(strategy);
    var showStructure = !chartOnly && /^(SMC|ICT|Liquidity|Breakout|Price Action|Chart Pattern|Trend|Swing|H4|Day Trading)$/i.test(strategy);

    var allPrices = [rangeHi, rangeLo];
    if (!chartOnly) {
      allPrices.push(entry);
      if (direction === "BUY" || direction === "SELL") {
        [sl, tp1, tp2, tp3, invalidation].forEach(function (v) { if (Number.isFinite(v)) allPrices.push(v); });
      }
      if (showBollinger && Array.isArray(analysis.bbUpper) && analysis.bbUpper.length) {
        var bHi = analysis.bbUpper[analysis.bbUpper.length - 1];
        var bLo = analysis.bbLower && analysis.bbLower[analysis.bbLower.length - 1];
        if (Number.isFinite(bHi)) allPrices.push(bHi);
        if (Number.isFinite(bLo)) allPrices.push(bLo);
      }
    }
    var maxP = Math.max.apply(null, allPrices);
    var minP = Math.min.apply(null, allPrices);
    var pad = Math.max((maxP - minP) * 0.16, span * 0.1);
    maxP += pad;
    minP -= pad;

    var W = 1600, H = 960;
    var canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    var ctx = canvas ? canvas.getContext("2d") : null;
    if (!ctx) return null;

    // 1. Pure black high-contrast background
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, W, H);

    var padL = 36, padR = 148, padT = 104, padB = 64;
    var plotW = W - padL - padR;
    var plotH = H - padT - padB;
    var mainH = plotH * 0.84;
    var volTop = padT + mainH + 10;
    var volH = plotH - mainH - 14;
    var projSlots = chartOnly ? 0 : 12;
    var totalSlots = candles.length + projSlots;
    var candleAreaW = plotW * (candles.length / totalSlots);

    function yOf(p) {
      return padT + (1 - (p - minP) / Math.max(1e-9, maxP - minP)) * mainH;
    }
    function xOf(i) {
      return padL + (i + 0.5) * (plotW / totalSlots);
    }

    function drawZone(highP, lowP, fillRgba, borderCol, label) {
      if (!Number.isFinite(highP) || !Number.isFinite(lowP)) return;
      var y1 = yOf(Math.max(highP, lowP));
      var y2 = yOf(Math.min(highP, lowP));
      var h = Math.max(18, y2 - y1);
      var startX = padL + plotW * 0.28;
      ctx.fillStyle = fillRgba;
      ctx.fillRect(startX, y1, plotW * 0.72, h);
      ctx.strokeStyle = borderCol;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(startX, y1, plotW * 0.72, h);
      ctx.fillStyle = borderCol;
      ctx.font = "700 16px Inter, system-ui, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText(label + " (" + fmt(lowP) + "–" + fmt(highP) + ")", startX + 12, y1 + 20);
    }

    var placedLabelBoxes = [];
    function drawHoriz(price, color, label, dashed) {
      if (!Number.isFinite(price)) return;
      var y = yOf(price);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      if (dashed) ctx.setLineDash([9, 6]);
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(W - padR, y);
      ctx.stroke();
      ctx.restore();

      var text = label + " " + fmt(price);
      ctx.font = "700 15px Inter, system-ui, sans-serif";
      var tw = ctx.measureText(text).width + 20;
      var th = 24;
      var bx = padL + 12;
      var by = Math.max(padT + 4, Math.min(padT + mainH - th - 4, y - th - 2));

      // Stagger horizontally if colliding with a previously placed label
      for (var tries = 0; tries < 5; tries++) {
        var collides = placedLabelBoxes.some(function (b) {
          return Math.abs(b.y - by) < th + 4 && !(bx + tw + 10 < b.x || bx > b.x + b.w + 10);
        });
        if (!collides) break;
        bx += Math.max(tw + 14, 175);
        if (bx + tw > W - padR - 12) {
          bx = padL + 12 + (tries * 48);
          by = Math.min(padT + mainH - th - 4, by + th + 4);
        }
      }
      placedLabelBoxes.push({ x: bx, y: by, w: tw, h: th });

      ctx.fillStyle = "rgba(10,10,10,0.92)";
      ctx.fillRect(bx, by, tw, th);
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.4;
      ctx.strokeRect(bx, by, tw, th);
      ctx.fillStyle = color;
      ctx.textAlign = "left";
      ctx.fillText(text, bx + 10, by + 17);
    }

    function drawCurve(arr, color, dashed, lineWidth) {
      if (!Array.isArray(arr) || arr.length < 4) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth || 2.4;
      if (dashed) ctx.setLineDash([7, 5]);
      ctx.beginPath();
      var count = Math.min(candles.length, arr.length);
      var startIdx = candles.length - count;
      var started = false;
      for (var i = 0; i < count; i++) {
        var val = arr[arr.length - count + i];
        if (!Number.isFinite(Number(val))) continue;
        var cx = xOf(startIdx + i);
        var cy = yOf(Number(val));
        if (!started) { ctx.moveTo(cx, cy); started = true; } else ctx.lineTo(cx, cy);
      }
      ctx.stroke();
      ctx.restore();
    }

    function drawStructTag(info, color, xFracStart, xFracEnd) {
      if (!info || !Number.isFinite(Number(info.price))) return;
      var y = yOf(Number(info.price));
      var x1 = padL + plotW * xFracStart;
      var x2 = padL + plotW * xFracEnd;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2.4;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(x1, y);
      ctx.lineTo(x2, y);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = color;
      ctx.font = "800 15px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText(info.label, (x1 + x2) / 2, y - 8);
    }

    // 2. Grid lines & right price axis
    ctx.strokeStyle = "#161616";
    ctx.lineWidth = 1.2;
    ctx.font = "600 16px ui-monospace, SFMono-Regular, Menlo, monospace";
    for (var g = 0; g <= 6; g++) {
      var gy = padT + (mainH / 6) * g;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(W - padR, gy);
      ctx.stroke();
      var pVal = maxP - ((maxP - minP) / 6) * g;
      ctx.fillStyle = "#9A9A9A";
      ctx.textAlign = "left";
      ctx.fillText(fmt(pVal), W - padR + 12, gy + 5);
    }
    ctx.strokeStyle = "#262626";
    ctx.beginPath();
    ctx.moveTo(W - padR, padT);
    ctx.lineTo(W - padR, H - padB);
    ctx.moveTo(padL, H - padB);
    ctx.lineTo(W - padR, H - padB);
    ctx.stroke();

    if (!chartOnly) {
      if (showSmcZones) {
        if (analysis.orderBlock) {
          drawZone(analysis.orderBlock.high, analysis.orderBlock.low, "rgba(139,92,246,0.18)", "#A78BFA", analysis.orderBlock.type || "Order Block");
        } else {
          var obLow = direction === "SELL" ? rangeHi - span * 0.24 : rangeLo + span * 0.08;
          drawZone(obLow + span * 0.14, obLow, "rgba(139,92,246,0.18)", "#A78BFA", (direction === "SELL" ? "Bearish" : "Bullish") + " Order Block");
        }

        if (analysis.fvg) {
          drawZone(analysis.fvg.high, analysis.fvg.low, "rgba(59,130,246,0.18)", "#60A5FA", analysis.fvg.type || "FVG");
        } else {
          var fvgLow = direction === "SELL" ? entry + span * 0.10 : entry - span * 0.18;
          drawZone(fvgLow + span * 0.10, fvgLow, "rgba(59,130,246,0.18)", "#60A5FA", "Fair Value Gap (FVG)");
        }
      }

      if (showBollinger) {
        if (analysis.bbUpper) drawCurve(analysis.bbUpper, "#06B6D4", true, 2.0);
        if (analysis.bbMid) drawCurve(analysis.bbMid, "#38BDF8", false, 1.8);
        if (analysis.bbLower) drawCurve(analysis.bbLower, "#06B6D4", true, 2.0);
      }

      var bsl = analysis.resistanceLevel != null ? Number(analysis.resistanceLevel) :
        (analysis.liquidity && Number.isFinite(analysis.liquidity.buyside) ? analysis.liquidity.buyside : (Number.isFinite(analysis.rangeHigh) ? analysis.rangeHigh : rangeHi));
      var ssl = analysis.supportLevel != null ? Number(analysis.supportLevel) :
        (analysis.liquidity && Number.isFinite(analysis.liquidity.sellside) ? analysis.liquidity.sellside : (Number.isFinite(analysis.rangeLow) ? analysis.rangeLow : rangeLo));

      if (showLiquidity) {
        drawHoriz(bsl, "#F59E0B", "BSL LIQUIDITY", true);
        drawHoriz(ssl, "#F59E0B", "SSL LIQUIDITY", true);
      } else if (showRangeBounds) {
        drawHoriz(bsl, "#F59E0B", /^(Breakout|Price Action|Chart Pattern)$/i.test(strategy) ? "RESISTANCE" : "RANGE HIGH", true);
        drawHoriz(ssl, "#F59E0B", /^(Breakout|Price Action|Chart Pattern)$/i.test(strategy) ? "SUPPORT" : "RANGE LOW", true);
      }

      // 5. EMA / VWAP indicator lines
      if (showEmas && analysis.ema20) drawCurve(analysis.ema20, "#00FF88", false, 2.4);
      if (showEmas && analysis.ema50) drawCurve(analysis.ema50, "#3B82F6", false, 2.4);
      if (showVwap && analysis.vwap) drawCurve(analysis.vwap, "#F59E0B", false, 2.5);
    }

    // 6. Candlesticks (STRICTLY Green #00FF88 up, Red #FF4444 down)
    var cw = Math.max(7, Math.min(22, (candleAreaW / candles.length) * 0.64));
    var maxVol = Math.max.apply(null, candles.map(function (c) { return c.volume || 1; })) || 1;
    for (var i = 0; i < candles.length; i++) {
      var c = candles[i];
      var up = c.close >= c.open;
      var col = up ? "#00FF88" : "#FF4444";
      var cx = xOf(i);
      var yH = yOf(c.high), yL = yOf(c.low), yO = yOf(c.open), yC = yOf(c.close);

      ctx.strokeStyle = col;
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(cx, yH);
      ctx.lineTo(cx, yL);
      ctx.stroke();

      var bodyTop = Math.min(yO, yC);
      var bodyH = Math.max(3, Math.abs(yC - yO));
      ctx.fillStyle = col;
      ctx.fillRect(cx - cw / 2, bodyTop, cw, bodyH);

      var vh = Math.max(4, ((c.volume || 1) / maxVol) * volH);
      ctx.fillStyle = up ? "rgba(0,255,136,0.48)" : "rgba(255,68,68,0.48)";
      ctx.fillRect(cx - cw / 2, volTop + volH - vh, cw, vh);
    }

    if (!chartOnly) {
      // 7. BOS / CHoCH or Swing High / Low structure breaks
      if (showStructure) {
        var bosInfo = analysis.bos || { label: direction === "SELL" ? "Bearish BOS" : "Bullish BOS", price: direction === "SELL" ? rangeLo + span * 0.28 : rangeHi - span * 0.28 };
        var chochInfo = analysis.choch || { label: direction === "SELL" ? "Bearish CHoCH" : "Bullish CHoCH", price: (rangeHi + rangeLo) / 2 };
        drawStructTag(chochInfo, "#F59E0B", 0.12, 0.44);
        drawStructTag(bosInfo, direction === "SELL" ? "#FF4444" : "#00FF88", 0.40, 0.76);
      }

      // Highlight pattern candle if candlePattern was confirmed
      if (analysis.candlePattern && !/^No confirmed/i.test(analysis.candlePattern)) {
        var pBar = candles[candles.length - 1];
        var px = xOf(candles.length - 1);
        var pyBar = pBar.close >= pBar.open ? yOf(pBar.low) + 18 : yOf(pBar.high) - 18;
        ctx.save();
        ctx.strokeStyle = "#F59E0B";
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.arc(px, yOf((pBar.high + pBar.low) / 2), Math.max(18, cw * 1.15), 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = "#F59E0B";
        ctx.font = "800 14px Inter, system-ui, sans-serif";
        ctx.textAlign = "right";
        ctx.fillText(analysis.candlePattern, px - 22, Math.max(padT + 20, Math.min(padT + mainH - 12, pyBar)));
        ctx.restore();
      }

      // 8. Entry, SL, TP1, TP2, TP3, Invalidation
      if (direction === "BUY" || direction === "SELL") {
        drawHoriz(entry, "#FFFFFF", "ENTRY", false);
        drawHoriz(sl, "#FF4444", "STOP LOSS (SL)", true);
        drawHoriz(tp1, "#2196F3", "TP1", true);
        drawHoriz(tp2, "#2196F3", "TP2", true);
        drawHoriz(tp3, "#2196F3", "TP3", true);
        drawHoriz(invalidation, "#F59E0B", "INVALIDATION", true);
      }

      // 8b. Projected Price Path ("The Way It Goes")
      var drawPathArrow = function (pts, color, dashed, labelText, labelOffsetY) {
        if (!pts || pts.length < 2) return;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 3.2;
        ctx.lineJoin = "round";
        ctx.lineCap = "round";
        if (dashed) ctx.setLineDash([10, 7]);
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (var k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
        ctx.stroke();
        ctx.setLineDash([]);

        // Waypoint dots
        for (var d = 1; d < pts.length - 1; d++) {
          ctx.beginPath();
          ctx.arc(pts[d].x, pts[d].y, 4.5, 0, Math.PI * 2);
          ctx.fill();
        }
        // Arrowhead
        var a1 = pts[pts.length - 2], a2 = pts[pts.length - 1];
        var ang = Math.atan2(a2.y - a1.y, a2.x - a1.x);
        var headLen = 14;
        ctx.beginPath();
        ctx.moveTo(a2.x, a2.y);
        ctx.lineTo(a2.x - headLen * Math.cos(ang - 0.45), a2.y - headLen * Math.sin(ang - 0.45));
        ctx.lineTo(a2.x - headLen * Math.cos(ang + 0.45), a2.y - headLen * Math.sin(ang + 0.45));
        ctx.closePath();
        ctx.fill();

        if (labelText) {
          ctx.font = "800 13px Inter, system-ui, sans-serif";
          ctx.textAlign = "right";
          var lx = Math.min(W - padR - 8, a2.x - 4);
          var ly = Math.max(padT + 18, Math.min(padT + mainH - 10, a2.y + (labelOffsetY || -12)));
          ctx.fillStyle = "rgba(0,0,0,0.82)";
          var lw = ctx.measureText(labelText).width + 12;
          ctx.fillRect(lx - lw + 6, ly - 13, lw, 19);
          ctx.fillStyle = color;
          ctx.fillText(labelText, lx, ly);
        }
        ctx.restore();
      };

      var lastIdx = candles.length - 1;
      var xNow = xOf(lastIdx);
      var xEnd = padL + plotW - 18;
      var projSpan = Math.max(40, xEnd - xNow);
      var yNow = yOf(lastClose);

      // Vertical divider separating live candles from projected scenario zone
      ctx.save();
      ctx.strokeStyle = "rgba(255,255,255,0.16)";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([4, 6]);
      ctx.beginPath();
      ctx.moveTo(xNow + cw * 0.65, padT);
      ctx.lineTo(xNow + cw * 0.65, padT + mainH);
      ctx.stroke();
      ctx.fillStyle = "#777777";
      ctx.font = "700 12px Inter, system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("PROJECTED PATH", xNow + projSpan * 0.54, padT + 20);
      ctx.restore();

      if (direction === "BUY") {
        var pullbackBuy = entry < lastClose ? entry : lastClose - span * 0.08;
        drawPathArrow([
          { x: xNow, y: yNow },
          { x: xNow + projSpan * 0.20, y: yOf(Math.max(minP, Math.min(maxP, pullbackBuy))) },
          { x: xNow + projSpan * 0.48, y: yOf(tp1) },
          { x: xNow + projSpan * 0.72, y: yOf(tp1 + (tp2 - tp1) * 0.35) },
          { x: xNow + projSpan * 0.96, y: yOf(tp2) }
        ], "#00FF88", true, "BULL PATH → TP2", -12);
      } else if (direction === "SELL") {
        var pullbackSell = entry > lastClose ? entry : lastClose + span * 0.08;
        drawPathArrow([
          { x: xNow, y: yNow },
          { x: xNow + projSpan * 0.20, y: yOf(Math.max(minP, Math.min(maxP, pullbackSell))) },
          { x: xNow + projSpan * 0.48, y: yOf(tp1) },
          { x: xNow + projSpan * 0.72, y: yOf(tp1 + (tp2 - tp1) * 0.35) },
          { x: xNow + projSpan * 0.96, y: yOf(tp2) }
        ], "#FF4444", true, "BEAR PATH → TP2", 20);
      } else {
        var upTgt = Number.isFinite(bsl) ? bsl : lastClose + span * 0.28;
        var dnTgt = Number.isFinite(ssl) ? ssl : lastClose - span * 0.28;
        drawPathArrow([
          { x: xNow, y: yNow },
          { x: xNow + projSpan * 0.45, y: yOf(Math.max(minP, Math.min(maxP, upTgt))) },
          { x: xNow + projSpan * 0.95, y: yOf(Math.max(minP, Math.min(maxP, upTgt + span * 0.22))) }
        ], "#00FF88", true, "IF BREAK ↑", -12);
        drawPathArrow([
          { x: xNow, y: yNow },
          { x: xNow + projSpan * 0.45, y: yOf(Math.max(minP, Math.min(maxP, dnTgt))) },
          { x: xNow + projSpan * 0.95, y: yOf(Math.max(minP, Math.min(maxP, dnTgt - span * 0.22))) }
        ], "#FF4444", true, "IF BREAK ↓", 20);
      }
    }

    // Current price highlight box on right axis
    var lastBar = candles[candles.length - 1];
    var isUpBar = lastBar.close >= lastBar.open;
    var py = yOf(lastBar.close);
    ctx.fillStyle = isUpBar ? "#00FF88" : "#FF4444";
    ctx.fillRect(W - padR + 6, py - 15, padR - 14, 30);
    ctx.fillStyle = isUpBar ? "#000000" : "#FFFFFF";
    ctx.font = "800 16px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "left";
    ctx.fillText(fmt(lastBar.close), W - padR + 14, py + 6);

    // 9. Header bar & Indicator/Pattern sub-bar
    ctx.fillStyle = "#0D0D0D";
    ctx.fillRect(0, 0, W, 62);
    ctx.strokeStyle = "#242424";
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(0, 62); ctx.lineTo(W, 62); ctx.stroke();

    ctx.fillStyle = "#FFFFFF";
    ctx.font = "800 22px Inter, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(
      chartOnly
        ? ("◈ DAGBO SIGNAL  ·  " + pair + "  ·  " + tf + "  ·  CANDLESTICK CHART")
        : ("◈ DAGBO SIGNAL  ·  " + pair + "  ·  " + tf + "  ·  " + strategy.toUpperCase() + " STRATEGY"),
      32, 39
    );

    var dirColor = chartOnly ? (isUpBar ? "#00FF88" : "#FF4444") : (direction === "BUY" ? "#00FF88" : direction === "SELL" ? "#FF4444" : "#F59E0B");
    ctx.fillStyle = dirColor;
    ctx.font = "800 20px Inter, system-ui, sans-serif";
    ctx.textAlign = "right";
    ctx.fillText(
      chartOnly
        ? (liveData ? "LIVE: " + fmt(lastBar.close) : "ILLUSTRATIVE MODEL")
        : ((direction === "WAIT" ? "NO TRADE / WAIT" : direction + " SETUP") + "  ·  " + (liveData ? "LIVE MARKET FEED" : "ILLUSTRATIVE MODEL")),
      W - 32, 39
    );

    // Crisp Sub-header bar with Pattern / RSI / Strategy metrics
    ctx.fillStyle = "#060606";
    ctx.fillRect(0, 62, W, 34);
    ctx.strokeStyle = "#181818";
    ctx.beginPath(); ctx.moveTo(0, 96); ctx.lineTo(W, 96); ctx.stroke();

    var subTokens = [];
    if (!chartOnly) {
      if (analysis.chartPattern && !/^No confirmed/i.test(analysis.chartPattern)) {
        subTokens.push("Pattern: " + analysis.chartPattern);
      }
      if (analysis.candlePattern && !/^No confirmed/i.test(analysis.candlePattern)) {
        subTokens.push("Candle: " + analysis.candlePattern);
      }
      if (analysis.rsi != null) subTokens.push("RSI(14): " + Number(analysis.rsi).toFixed(1));
      if (analysis.macdState) subTokens.push("MACD: " + analysis.macdState);
      if (analysis.confidence) subTokens.push("Conf: " + analysis.confidence + "%");
      if (!subTokens.length) subTokens.push("Strategy: " + strategy);
    } else {
      subTokens.push("High: " + fmt(rangeHi), "Low: " + fmt(rangeLo), "Last: " + fmt(lastBar.close));
    }
    ctx.fillStyle = "#B8C2CC";
    ctx.font = "600 14px Inter, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(subTokens.join("   |   "), 32, 84);

    var footerParts = ["OHLC", "Volume"];
    if (!chartOnly) {
      footerParts = [];
      if (showEmas) footerParts.push("EMA 20 / 50");
      if (showVwap) footerParts.push("VWAP");
      if (showBollinger) footerParts.push("Bollinger Bands");
      if (showStructure) footerParts.push("BOS / CHoCH");
      if (showSmcZones) footerParts.push("OB · FVG");
      if (showLiquidity) footerParts.push("Liquidity");
      if (showRangeBounds) footerParts.push("Support / Resistance");
      if (analysis.chartPattern && !/^No confirmed/i.test(analysis.chartPattern)) footerParts.push("Chart Pattern");
      footerParts.push("Volume");
    } else {
      footerParts.push("High " + fmt(rangeHi), "Low " + fmt(rangeLo));
    }

    ctx.fillStyle = "#888888";
    ctx.font = "600 15px Inter, system-ui, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(
      chartOnly
        ? ("Candlesticks · Volume · High " + fmt(rangeHi) + " · Low " + fmt(rangeLo))
        : ("Indicators: " + footerParts.join(" · ")),
      36, H - 22
    );
    ctx.textAlign = "right";
    ctx.fillText(
      liveData
        ? ("Source: " + sourceLabel + (chartOnly ? "" : " · Dashed path = scenario only"))
        : "Illustrative diagram — verify live chart",
      W - 32, H - 22
    );

    var outUrl = "";
    try {
      outUrl = canvas.toDataURL("image/png");
    } catch (_) {
      outUrl = "";
    } finally {
      try { canvas.width = 0; canvas.height = 0; } catch (_) {}
    }
    return outUrl;
  }

  // ── 1. Session Killzone & Liquidity Overlap Meter ─────────────────────────
  function getKillzoneStatus(nowInput) {
    var now = nowInput ? new Date(nowInput) : new Date();
    var utcDay = now.getUTCDay();
    var utcMins = now.getUTCHours() * 60 + now.getUTCMinutes();
    var watDate = new Date(now.getTime() + 60 * 60 * 1000);
    var pad2 = function (n) { return String(n).padStart(2, "0"); };
    var utcTime = pad2(now.getUTCHours()) + ":" + pad2(now.getUTCMinutes());
    var watTime = pad2(watDate.getUTCHours()) + ":" + pad2(watDate.getUTCMinutes());

    var isWeekend = (utcDay === 6) || (utcDay === 5 && utcMins >= 22 * 60) || (utcDay === 0 && utcMins < 22 * 60);
    if (isWeekend) {
      return {
        label: "Weekend Close (Crypto 24/7)",
        shortLabel: "WEEKEND",
        liquidityLevel: "LOW",
        tone: "wait",
        sessionsActive: ["Crypto"],
        utcTime: utcTime,
        watTime: watTime,
        nextTransitionLabel: "Forex opens Sun 22:00 UTC (23:00 WAT)",
        countdownText: "--",
        tip: "Forex & Gold are closed for the weekend. Crypto pairs remain active 24/7."
      };
    }

    var sessions = [];
    if (utcMins >= 0 && utcMins < 9 * 60) sessions.push("Tokyo");
    if (utcMins >= 8 * 60 && utcMins < 17 * 60) sessions.push("London");
    if (utcMins >= 13 * 60 && utcMins < 22 * 60) sessions.push("New York");
    if (utcMins >= 21 * 60 || utcMins < 6 * 60) sessions.push("Sydney");

    var label = "Off-Peak / Asian Prep";
    var shortLabel = "OFF-PEAK";
    var liquidityLevel = "MODERATE";
    var tone = "wait";
    var tip = "Normal liquidity. Watch key session highs and lows.";
    var nextTargetMins = 24 * 60;
    var nextName = "Tokyo Open";

    if (utcMins >= 12 * 60 && utcMins < 16 * 60) {
      label = utcMins < 15 * 60 ? "London–NY Overlap · NY Killzone" : "London–NY Overlap";
      shortLabel = "PEAK OVERLAP";
      liquidityLevel = "PEAK";
      tone = "buy";
      tip = "Highest institutional volume of the day for XAUUSD, EURUSD, GBPUSD & US indices.";
      nextTargetMins = 16 * 60;
      nextName = "London Close";
    } else if (utcMins >= 7 * 60 && utcMins < 10 * 60) {
      label = "London Open Killzone";
      shortLabel = "LDN KILLZONE";
      liquidityLevel = "HIGH";
      tone = "buy";
      tip = "London morning liquidity sweep & breakout window (08:00–11:00 WAT).";
      nextTargetMins = 10 * 60;
      nextName = "Mid-London";
    } else if (utcMins >= 10 * 60 && utcMins < 12 * 60) {
      label = "London Session";
      shortLabel = "LONDON";
      liquidityLevel = "MODERATE";
      tone = "buy";
      tip = "London trend continuation or pre-NY consolidation.";
      nextTargetMins = 12 * 60;
      nextName = "NY Overlap";
    } else if (utcMins >= 16 * 60 && utcMins < 21 * 60) {
      label = "New York Afternoon";
      shortLabel = "NY SESSION";
      liquidityLevel = "MODERATE";
      tone = "wait";
      tip = "London closed; watch for NY continuation or range consolidation.";
      nextTargetMins = 21 * 60;
      nextName = "Off-Peak Rollover";
    } else if (utcMins >= 0 && utcMins < 7 * 60) {
      label = utcMins < 3 * 60 ? "Tokyo Open Killzone" : "Asian Range";
      shortLabel = utcMins < 3 * 60 ? "TOKYO OPEN" : "ASIAN RANGE";
      liquidityLevel = utcMins < 3 * 60 ? "MODERATE" : "LOW";
      tone = "wait";
      tip = "Asian range builds liquidity above/below for London Open.";
      nextTargetMins = 7 * 60;
      nextName = "London Killzone";
    } else {
      label = "Daily Rollover · Low Liquidity";
      shortLabel = "ROLLOVER";
      liquidityLevel = "LOW";
      tone = "sell";
      tip = "Wider spreads around rollover (22:00–01:00 WAT). Wait for Tokyo or London.";
      nextTargetMins = 24 * 60;
      nextName = "Tokyo Open";
    }

    var remMins = Math.max(1, nextTargetMins - utcMins);
    var rh = Math.floor(remMins / 60);
    var rm = remMins % 60;
    return {
      label: label,
      shortLabel: shortLabel,
      liquidityLevel: liquidityLevel,
      tone: tone,
      sessionsActive: sessions,
      utcTime: utcTime,
      watTime: watTime,
      nextTransitionLabel: nextName + " in " + rh + "h " + rm + "m",
      countdownText: rh + "h " + rm + "m",
      tip: tip
    };
  }

  // ── 2. Lot Size & Risk Calculator ─────────────────────────────────────────
  function calculateLotSizeAndRisk(opts) {
    var pair = normalizePair((opts && opts.pair) || "XAUUSD");
    var accountSize = Math.max(1, Number((opts && opts.accountSize) || 100));
    var riskPct = Math.max(0.1, Math.min(100, Number((opts && opts.riskPct) || 1)));
    var entry = Number(opts && opts.entry);
    var sl = Number(opts && opts.sl);
    var tp = Number(opts && opts.tp);
    var riskBudgetUsd = accountSize * (riskPct / 100);

    if (!Number.isFinite(entry) || !Number.isFinite(sl) || entry <= 0 || sl <= 0 || entry === sl) {
      return { valid: false, pair: pair, riskBudgetUsd: riskBudgetUsd, error: "Enter valid Entry and Stop Loss prices." };
    }

    var slDist = Math.abs(entry - sl);
    var tpDist = Number.isFinite(tp) && tp > 0 ? Math.abs(tp - entry) : 0;
    var rrRatio = tpDist > 0 ? tpDist / slDist : 0;

    var usdPerLotPerPoint = 100000;
    var pipSize = 0.0001;
    var unitLabel = "pips";
    var exact = true;
    var contractNote = "Standard 100,000-unit FX lot";

    if (pair === "XAUUSD") {
      usdPerLotPerPoint = 100;
      pipSize = 0.1;
      unitLabel = "pips ($0.10)";
      contractNote = "100 oz per 1.00 lot";
    } else if (pair === "XAGUSD") {
      usdPerLotPerPoint = 5000;
      pipSize = 0.01;
      unitLabel = "ticks";
      contractNote = "5,000 oz per 1.00 lot";
    } else if (pair === "BTCUSD" || pair === "ETHUSD") {
      usdPerLotPerPoint = 1;
      pipSize = 1;
      unitLabel = "USD";
      contractNote = "1 coin per 1.00 lot";
    } else if (pair === "US30" || pair === "US100" || pair === "US500") {
      usdPerLotPerPoint = 1;
      pipSize = 1;
      unitLabel = "pts";
      contractNote = "1 index contract per 1.00 lot (check broker multiplier)";
      exact = false;
    } else if (/^[A-Z]{6}$/.test(pair)) {
      var base = pair.slice(0, 3);
      var quote = pair.slice(3, 6);
      pipSize = quote === "JPY" ? 0.01 : 0.0001;
      if (quote === "USD") {
        usdPerLotPerPoint = 100000;
      } else if (base === "USD") {
        usdPerLotPerPoint = 100000 / entry;
      } else if (quote === "JPY") {
        usdPerLotPerPoint = 100000 / 150;
        exact = false;
        contractNote = "Estimated JPY cross conversion — verify pip value with broker";
      } else {
        usdPerLotPerPoint = 100000;
        exact = false;
        contractNote = "Estimated cross-pair pip value — verify with broker";
      }
    }

    var riskPer1Lot = slDist * usdPerLotPerPoint;
    var rawLot = riskPer1Lot > 0 ? riskBudgetUsd / riskPer1Lot : 0.01;
    var recommendedLot = Math.max(0.01, Math.floor(rawLot * 100) / 100);
    var actualRiskUsd = recommendedLot * riskPer1Lot;
    var potentialProfitUsd = tpDist > 0 ? recommendedLot * tpDist * usdPerLotPerPoint : 0;

    return {
      valid: true,
      pair: pair,
      riskBudgetUsd: riskBudgetUsd,
      riskDistance: slDist,
      slPips: slDist / pipSize,
      rewardDistance: tpDist,
      rrRatio: rrRatio,
      rawLot: rawLot,
      recommendedLot: recommendedLot,
      exceedsBudgetAtMinLot: rawLot < 0.01,
      actualRiskUsd: actualRiskUsd,
      potentialProfitUsd: potentialProfitUsd,
      unitLabel: unitLabel,
      contractNote: contractNote,
      exact: exact
    };
  }

  // ── 3. Custom Price Alerts & Signal Outcome Tracking ──────────────────────
  var ALERTS_KEY = "dagbo_price_alerts";
  var OUTCOMES_KEY = "dagbo_signal_outcomes";
  var ALERT_HISTORY_KEY = "dagbo_alert_history";
  var DEVICE_ID_KEY = "dagbo_device_id";
  var SEEN_BACKEND_EVENTS_KEY = "dagbo_backend_seen_event_ids";
  var DATA_FAILURE_SEEN_KEY = "dagbo_data_fail_seen";
  var _liveCheckInFlight = false;
  var _lastLiveCheckAt = 0;

  function getDeviceId() {
    if (root.DagboPWA && typeof root.DagboPWA.getDeviceId === "function") {
      return root.DagboPWA.getDeviceId();
    }
    try {
      var id = localStorage.getItem(DEVICE_ID_KEY);
      if (id && /^[a-zA-Z0-9_-]{8,64}$/.test(id)) return id;
      id = "dev_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 10);
      localStorage.setItem(DEVICE_ID_KEY, id);
      return id;
    } catch (_) {
      return "dev_fallback_" + Math.random().toString(36).slice(2, 10);
    }
  }

  function tfExpiryMs(tf) {
    var s = String(tf || "15m").toLowerCase();
    if (s === "1" || s === "1m") return 15 * 60 * 1000;
    if (s === "5" || s === "5m") return 30 * 60 * 1000;
    if (s === "15" || s === "15m") return 60 * 60 * 1000;
    if (s === "30" || s === "30m") return 2 * 60 * 60 * 1000;
    if (s === "60" || s === "1h") return 4 * 60 * 60 * 1000;
    if (s === "240" || s === "4h") return 16 * 60 * 60 * 1000;
    return 24 * 60 * 60 * 1000;
  }

  function isValidLevelGeometry(direction, entry, sl, tp1, tp2) {
    var dir = String(direction || "").toUpperCase();
    if (dir !== "BUY" && dir !== "SELL") return false;
    var e = Number(entry), s = Number(sl), t1 = Number(tp1);
    if (!Number.isFinite(e) || !Number.isFinite(s) || !Number.isFinite(t1) || e <= 0 || s <= 0 || t1 <= 0) return false;
    if (dir === "BUY") {
      if (!(s < e && t1 > e)) return false;
      if (tp2 != null && Number.isFinite(Number(tp2)) && Number(tp2) <= t1) return false;
      return true;
    }
    if (!(s > e && t1 < e)) return false;
    if (tp2 != null && Number.isFinite(Number(tp2)) && Number(tp2) >= t1) return false;
    return true;
  }

  async function resolvePushSubscriptionSafe() {
    try {
      if (typeof navigator === "undefined" || !("serviceWorker" in navigator) || !navigator.serviceWorker) return null;
      var reg = await navigator.serviceWorker.getRegistration();
      if (!reg || !reg.pushManager) return null;
      var sub = await reg.pushManager.getSubscription();
      return sub ? (typeof sub.toJSON === "function" ? sub.toJSON() : sub) : null;
    } catch (_) {
      return null;
    }
  }

  async function syncAlertsToBackend(subOverride) {
    if (typeof fetch !== "function") return null;
    try {
      var subscription = subOverride || (await resolvePushSubscriptionSafe());
      var alerts = getPriceAlerts();
      var outcomes = getSignalOutcomes();
      var deviceId = getDeviceId();
      var res = await ctrlFetch("/api/push?action=sync-alerts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subscription: subscription || null,
          deviceId: deviceId,
          alerts: alerts,
          outcomes: outcomes
        })
      });
      if (!res.ok) return null;
      var data = await ctrlSafeJson(res);
      writeJson("dagbo_alerts_last_sync", {
        at: new Date().toISOString(),
        pushActive: !!subscription,
        deviceId: deviceId,
        alertCount: data.alertCount || 0,
        outcomeCount: data.outcomeCount || 0
      });
      emit("alertsSynced", data);
      return data;
    } catch (_) {
      return null;
    }
  }

  async function fetchBackendAlertEvents() {
    if (typeof fetch !== "function") return [];
    try {
      var deviceId = getDeviceId();
      var res = await ctrlFetch("/api/push?action=alert-events&deviceId=" + encodeURIComponent(deviceId), { cache: "no-store" });
      if (!res.ok) return [];
      var data = await ctrlSafeJson(res);
      var events = Array.isArray(data && data.events) ? data.events : [];
      if (!events.length) return [];

      var seen = readJson(SEEN_BACKEND_EVENTS_KEY, []);
      if (!Array.isArray(seen)) seen = [];
      var alerts = getPriceAlerts();
      var outcomes = getSignalOutcomes();
      var alertsChanged = false;
      var outcomesChanged = false;
      var addedEvents = 0;

      events.slice().reverse().forEach(function (ev) {
        if (!ev || !ev.id || seen.indexOf(ev.id) >= 0) return;
        seen.unshift(ev.id);
        addedEvents++;

        if (ev.type === "PRICE_ALERT" && ev.alertId) {
          var targetAlert = alerts.find(function (a) { return a && a.id === ev.alertId; });
          if (targetAlert && targetAlert.status === "ACTIVE") {
            targetAlert.status = "TRIGGERED";
            targetAlert.triggeredPrice = ev.price != null ? ev.price : targetAlert.targetPrice;
            targetAlert.triggeredAt = ev.time || new Date().toISOString();
            alertsChanged = true;
          }
        }
        if (ev.outcomeId && ["TP1_HIT", "TP2_HIT", "SL_HIT", "EXPIRED", "INVALIDATED"].indexOf(ev.type) >= 0) {
          var targetOut = outcomes.find(function (o) { return o && o.id === ev.outcomeId; });
          if (targetOut && (targetOut.status === "ACTIVE" || targetOut.status === "TP1_HIT")) {
            var isTp1Already = targetOut.status === "TP1_HIT";
            var isSlMsg = ev.type === "SL_HIT" || /invalidation\/sl|stop loss|\bsl\b/i.test(String((ev.title || "") + " " + (ev.message || "")));
            if (isTp1Already && (ev.type === "SL_HIT" || ev.type === "INVALIDATED")) {
              targetOut.stoppedAfterTp1 = true;
              targetOut.reachedTp1 = true;
              targetOut.reason = "TP1 already hit before price returned to SL" + (ev.price != null ? (" @ " + ev.price) : "") + ".";
              outcomesChanged = true;
            } else if (!isTp1Already || ev.type === "TP2_HIT") {
              targetOut.status = (ev.type === "INVALIDATED" && isSlMsg) ? "SL_HIT" : ev.type;
              if (targetOut.status === "SL_HIT") targetOut.slCrossed = true;
              if (targetOut.status === "TP1_HIT" || targetOut.status === "TP2_HIT") targetOut.reachedTp1 = true;
              targetOut.hitPrice = ev.price != null ? ev.price : targetOut.hitPrice;
              targetOut.hitAt = ev.time || new Date().toISOString();
              targetOut.reason = ev.message || "";
              outcomesChanged = true;
            }
          }
        }

        appendAlertHistory({
          pair: ev.pair || "MARKET",
          previous: ev.type || "BACKGROUND",
          current: ev.title || ev.message || ev.type,
          timeframe: ev.message || "Background Push Monitor",
          at: ev.time || new Date().toISOString()
        });
      });

      if (addedEvents > 0) {
        writeJson(SEEN_BACKEND_EVENTS_KEY, seen.slice(0, 120));
      }
      if (alertsChanged) {
        writeJson(ALERTS_KEY, alerts);
        emit("priceAlertsChanged", { action: "backgroundSync" });
      }
      if (outcomesChanged) {
        writeJson(OUTCOMES_KEY, outcomes);
        emit("signalOutcomesChanged", { action: "backgroundSync" });
      }
      return events;
    } catch (_) {
      return [];
    }
  }

  function getPriceAlerts() {
    var list = readJson(ALERTS_KEY, []);
    return Array.isArray(list) ? list : [];
  }

  function savePriceAlert(input) {
    var list = getPriceAlerts();
    var item = {
      id: "al_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
      pair: normalizePair(input && input.pair),
      condition: input && String(input.condition).toUpperCase() === "BELOW" ? "BELOW" : "ABOVE",
      targetPrice: Number(input && input.targetPrice),
      note: String((input && input.note) || "").slice(0, 240),
      status: "ACTIVE",
      triggeredPrice: null,
      triggeredAt: null,
      createdAt: new Date().toISOString()
    };
    if (!Number.isFinite(item.targetPrice) || item.targetPrice <= 0) return null;
    list.unshift(item);
    list = list.slice(0, 60);
    writeJson(ALERTS_KEY, list);
    emit("priceAlertsChanged", { action: "create", item: item });
    if (root.DagboCloud && typeof root.DagboCloud.syncPriceAlert === "function") {
      root.DagboCloud.syncPriceAlert(item);
    }
    syncAlertsToBackend().catch(function () {});
    return item;
  }

  function deletePriceAlert(id) {
    var list = getPriceAlerts().filter(function (a) { return a && a.id !== id; });
    writeJson(ALERTS_KEY, list);
    emit("priceAlertsChanged", { action: "delete", id: id });
    if (root.DagboCloud && typeof root.DagboCloud.deleteAlert === "function") {
      root.DagboCloud.deleteAlert(id).catch(function () {});
    }
    syncAlertsToBackend().catch(function () {});
    return list;
  }

  function togglePriceAlert(id) {
    var list = getPriceAlerts();
    var target = list.find(function (a) { return a && a.id === id; });
    if (!target || target.status === "TRIGGERED") return list;
    target.status = target.status === "PAUSED" ? "ACTIVE" : "PAUSED";
    writeJson(ALERTS_KEY, list);
    emit("priceAlertsChanged", { action: "toggle", item: target });
    if (root.DagboCloud && typeof root.DagboCloud.syncPriceAlert === "function") {
      root.DagboCloud.syncPriceAlert(target);
    }
    syncAlertsToBackend().catch(function () {});
    return list;
  }

  function appendAlertHistory(entry) {
    var hist = readJson(ALERT_HISTORY_KEY, []);
    if (!Array.isArray(hist)) hist = [];
    hist.push(Object.assign({ at: new Date().toISOString() }, entry || {}));
    writeJson(ALERT_HISTORY_KEY, hist.slice(-120));
  }

  function getSignalOutcomes() {
    var list = readJson(OUTCOMES_KEY, []);
    return Array.isArray(list) ? list : [];
  }

  function normalizeOutcomeFilter(filter) {
    var f = String(filter || "ALL").toUpperCase();
    if (f === "TAKEN" || f === "NOT_TAKEN" || f === "ACTIVE" || f === "WINS" || f === "LOSSES") return f;
    return "ALL";
  }

  function isOutcomeWin(o) {
    return Boolean(o && (o.status === "TP1_HIT" || o.status === "TP2_HIT" || o.reachedTp1));
  }

  function isOutcomeLoss(o) {
    return Boolean(o && !isOutcomeWin(o) && (o.status === "SL_HIT" || o.status === "INVALIDATED"));
  }

  function matchOutcomeToJournal(o, journal) {
    if (!o || !Array.isArray(journal)) return null;
    var pair = normalizePair(o.pair);
    var dir = String(o.direction || "").toUpperCase();
    var entry = Number(o.entry);
    var createdMs = o.createdAt ? Date.parse(o.createdAt) : 0;
    var tol = Math.max(0.0001, entry * 0.001);
    return journal.find(function (t) {
      if (!t || t.autoSaved) return false;
      if (normalizePair(t.pair) !== pair) return false;
      if (String(t.direction || "").toUpperCase() !== dir) return false;
      if (o.journalTradeId && t.id === o.journalTradeId) return true;
      if (o.candleTime && t.candleTime && String(o.candleTime) === String(t.candleTime)) return true;
      var openedMs = t.dateOpened ? Date.parse(t.dateOpened) : 0;
      if (Number.isFinite(openedMs) && Number.isFinite(createdMs) && Math.abs(openedMs - createdMs) <= 12 * 3600 * 1000 && Math.abs(Number(t.entry) - entry) <= tol) {
        return true;
      }
      return false;
    }) || null;
  }

  function syncTakenStatusFromJournal() {
    var list = getSignalOutcomes();
    if (!list.length) return list;
    var journal = readJson("dagbo_journal", []);
    if (!Array.isArray(journal) || !journal.length) return list;
    var changed = false;
    list.forEach(function (o) {
      if (!o || o.taken) return;
      var matched = matchOutcomeToJournal(o, journal);
      if (matched) {
        o.taken = true;
        o.takenAt = matched.dateOpened || new Date().toISOString();
        o.journalTradeId = matched.id || null;
        changed = true;
      }
    });
    if (changed) {
      writeJson(OUTCOMES_KEY, list);
      emit("signalOutcomesChanged", { action: "syncTaken" });
    }
    return list;
  }

  function setSignalOutcomeTaken(id, taken, journalTradeId) {
    var list = getSignalOutcomes();
    var target = list.find(function (o) { return o && o.id === id; });
    if (!target) return null;
    target.taken = Boolean(taken);
    target.takenAt = target.taken ? (target.takenAt || new Date().toISOString()) : null;
    if (journalTradeId !== undefined) target.journalTradeId = journalTradeId || null;
    else if (!target.taken) target.journalTradeId = null;
    writeJson(OUTCOMES_KEY, list);
    emit("signalOutcomesChanged", { action: "taken", item: target });
    if (root.DagboCloud && typeof root.DagboCloud.syncSignalOutcome === "function") {
      root.DagboCloud.syncSignalOutcome(target);
    }
    syncAlertsToBackend().catch(function () {});
    return target;
  }

  function trackSignalOutcome(sig, opts) {
    if (!sig) return null;
    var oOpts = opts || {};
    var dir = String(sig.direction || sig.final || "").toUpperCase();
    var normDir = dir.indexOf("BUY") >= 0 ? "BUY" : dir.indexOf("SELL") >= 0 ? "SELL" : null;
    if (!normDir) return null;
    var pair = normalizePair(sig.pair);
    var entry = Number(sig.entry);
    var sl = Number(sig.sl);
    var tp1 = Number(sig.tp1 != null ? sig.tp1 : sig.tp);
    var tp2 = Number.isFinite(Number(sig.tp2)) && Number(sig.tp2) > 0 ? Number(sig.tp2) : null;
    if (!isValidLevelGeometry(normDir, entry, sl, tp1, tp2)) {
      return null;
    }

    var list = getSignalOutcomes();
    var tf = String(sig.timeframe || sig.timeframeLabel || "15m").slice(0, 24);
    var candleTime = sig.candleTime ? String(sig.candleTime).slice(0, 64) : null;
    var nowMs = Date.now();
    var tol = Math.max(0.0001, entry * 0.0005);
    var dup = list.find(function (o) {
      if (!o || o.pair !== pair || o.timeframe !== tf || o.direction !== normDir) return false;
      if (candleTime && o.candleTime && String(o.candleTime) === candleTime) return true;
      var ageMs = o.createdAt ? (nowMs - Date.parse(o.createdAt)) : Infinity;
      var closeEntry = Math.abs(Number(o.entry) - entry) <= tol;
      return closeEntry && (o.status === "ACTIVE" || (Number.isFinite(ageMs) && ageMs <= 12 * 3600 * 1000));
    });
    if (dup) {
      if (oOpts.taken === true && !dup.taken) {
        dup.taken = true;
        dup.takenAt = new Date(nowMs).toISOString();
        if (oOpts.journalTradeId) dup.journalTradeId = oOpts.journalTradeId;
        writeJson(OUTCOMES_KEY, list);
        emit("signalOutcomesChanged", { action: "taken", item: dup });
      }
      return dup;
    }

    var createdIso = sig.detectedAt && Number.isFinite(Date.parse(sig.detectedAt))
      ? new Date(sig.detectedAt).toISOString()
      : new Date(nowMs).toISOString();
    var expiresIso = sig.expiresAt && Number.isFinite(Date.parse(sig.expiresAt))
      ? sig.expiresAt
      : new Date(Date.parse(createdIso) + tfExpiryMs(tf)).toISOString();

    var journal = readJson("dagbo_journal", []);
    var manualMatch = oOpts.taken === true ? { id: oOpts.journalTradeId || null, dateOpened: new Date(nowMs).toISOString() } : matchOutcomeToJournal({
      pair: pair, direction: normDir, entry: entry, candleTime: candleTime, createdAt: createdIso
    }, journal);

    var item = {
      id: "sig_" + nowMs + "_" + Math.random().toString(36).slice(2, 6),
      pair: pair,
      timeframe: tf,
      profile: String(sig.profile || sig.styleName || sig.strategy || "Scanner").slice(0, 64),
      direction: normDir,
      entry: entry,
      sl: sl,
      tp1: tp1,
      tp2: tp2,
      confidence: Math.max(0, Math.min(100, Number(sig.confidence) || 0)),
      status: "ACTIVE",
      taken: Boolean(manualMatch),
      takenAt: manualMatch ? (manualMatch.dateOpened || new Date(nowMs).toISOString()) : null,
      journalTradeId: manualMatch ? (manualMatch.id || null) : null,
      source: String(oOpts.source || sig.source || "Scanner").slice(0, 40),
      candleTime: candleTime,
      topDown: (sig.topDown && sig.topDown.verdict) ? sig.topDown : null,
      reachedTp1: false,
      stoppedAfterTp1: false,
      slCrossed: false,
      hitPrice: null,
      hitAt: null,
      createdAt: createdIso,
      expiresAt: expiresIso
    };
    list.unshift(item);
    list = list.slice(0, 300);
    writeJson(OUTCOMES_KEY, list);
    emit("signalOutcomesChanged", { action: "create", item: item });
    if (root.DagboCloud && typeof root.DagboCloud.syncSignalOutcome === "function") {
      root.DagboCloud.syncSignalOutcome(item);
    }
    if (!oOpts.skipAutoSave) {
      autoSaveTradeIfEnabled(sig, sig.profile || sig.strategy || "Auto Scanner");
    }
    syncAlertsToBackend().catch(function () {});
    return item;
  }

  function computeOutcomeSubsetStats(items) {
    var wins = items.filter(isOutcomeWin).length;
    var tp2Wins = items.filter(function (x) { return x && x.status === "TP2_HIT"; }).length;
    var tp1Wins = wins - tp2Wins;
    var losses = items.filter(isOutcomeLoss).length;
    var slHits = items.filter(function (x) { return x && !isOutcomeWin(x) && x.status === "SL_HIT"; }).length;
    var invalidated = items.filter(function (x) { return x && !isOutcomeWin(x) && x.status === "INVALIDATED"; }).length;
    var expired = items.filter(function (x) { return x && x.status === "EXPIRED"; }).length;
    var active = items.filter(function (x) { return x && x.status === "ACTIVE"; }).length;
    var resolved = wins + losses;
    return {
      total: items.length,
      active: active,
      wins: wins,
      tp1Wins: tp1Wins,
      tp2Wins: tp2Wins,
      losses: losses,
      slHits: slHits,
      invalidated: invalidated,
      expired: expired,
      resolved: resolved,
      winRatePct: resolved > 0 ? Math.round((wins / resolved) * 100) : null
    };
  }

  function getSignalDayKey(isoOrMs) {
    var d = isoOrMs ? new Date(isoOrMs) : new Date();
    if (!Number.isFinite(d.getTime())) d = new Date();
    try {
      var parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Africa/Lagos",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).formatToParts(d);
      var y = "", m = "", day = "";
      parts.forEach(function (p) {
        if (p.type === "year") y = p.value;
        if (p.type === "month") m = p.value;
        if (p.type === "day") day = p.value;
      });
      if (y && m && day) return y + "-" + m + "-" + day;
    } catch (_) {}
    return d.toISOString().slice(0, 10);
  }

  function formatSignalDayMeta(dayKey, todayKey) {
    var tKey = todayKey || getSignalDayKey(Date.now());
    var dMs = Date.parse(dayKey + "T12:00:00Z");
    var tMs = Date.parse(tKey + "T12:00:00Z");
    var daysAgo = (Number.isFinite(dMs) && Number.isFinite(tMs))
      ? Math.max(0, Math.round((tMs - dMs) / 86400000))
      : 0;
    var shortDate = dayKey;
    try {
      if (Number.isFinite(dMs)) {
        shortDate = new Date(dMs).toLocaleDateString("en-GB", { day: "numeric", month: "short", weekday: "short", timeZone: "UTC" });
      }
    } catch (_) {}
    var label = daysAgo === 0 ? "Today" : daysAgo === 1 ? "Yesterday" : (daysAgo + "d ago");
    return {
      dayKey: dayKey,
      daysAgo: daysAgo,
      shortDate: shortDate,
      label: label,
      fullLabel: daysAgo <= 1 ? (label + " · " + shortDate) : (shortDate + " (" + daysAgo + "d ago)")
    };
  }

  function getSignalOutcomeDailyStats(filter) {
    var all = getSignalOutcomes();
    var mode = normalizeOutcomeFilter(filter);
    var filtered = all.filter(function (o) {
      if (!o) return false;
      if (mode === "TAKEN") return o.taken === true;
      if (mode === "NOT_TAKEN") return !o.taken;
      if (mode === "ACTIVE") return o.status === "ACTIVE";
      if (mode === "WINS") return isOutcomeWin(o);
      if (mode === "LOSSES") return isOutcomeLoss(o);
      return true;
    });
    var todayKey = getSignalDayKey(Date.now());
    var buckets = Object.create(null);
    filtered.forEach(function (o) {
      var key = getSignalDayKey(o.createdAt || o.hitAt || Date.now());
      if (!buckets[key]) buckets[key] = [];
      buckets[key].push(o);
    });
    return Object.keys(buckets)
      .sort(function (a, b) { return a < b ? 1 : a > b ? -1 : 0; })
      .map(function (dayKey) {
        var items = buckets[dayKey];
        var sub = computeOutcomeSubsetStats(items);
        var meta = formatSignalDayMeta(dayKey, todayKey);
        return Object.assign({}, meta, sub, {
          taken: items.filter(function (x) { return x && x.taken === true; }).length,
          notTaken: items.filter(function (x) { return x && !x.taken; }).length
        });
      });
  }

  function getSignalOutcomeStats(filter) {
    var all = getSignalOutcomes();
    var takenList = all.filter(function (x) { return x && x.taken === true; });
    var notTakenList = all.filter(function (x) { return x && !x.taken; });
    var allStats = computeOutcomeSubsetStats(all);
    var takenStats = computeOutcomeSubsetStats(takenList);
    var notTakenStats = computeOutcomeSubsetStats(notTakenList);
    var mode = normalizeOutcomeFilter(filter);
    var primary = mode === "TAKEN" ? takenStats : mode === "NOT_TAKEN" ? notTakenStats : allStats;
    return Object.assign({}, primary, {
      allTotal: all.length,
      taken: takenList.length,
      notTaken: notTakenList.length,
      allStats: allStats,
      takenStats: takenStats,
      notTakenStats: notTakenStats,
      daily: getSignalOutcomeDailyStats(mode)
    });
  }

  function showGlobalAlertBanner(title, detail, isLoss) {
    if (typeof document === "undefined" || !document.body) return;
    var id = "dagboGlobalAlertToast";
    var box = document.getElementById(id);
    if (!box) {
      box = document.createElement("div");
      box.id = id;
      box.style.cssText = "position:fixed;top:14px;left:50%;transform:translateX(-50%);z-index:10060;max-width:440px;width:calc(100% - 24px);background:#0D0D0D;color:#FFFFFF;border:1px solid #00FF88;border-radius:12px;padding:12px 14px;box-shadow:0 12px 32px rgba(0,0,0,.7);font-family:Inter,system-ui,sans-serif;display:flex;flex-direction:column;gap:3px";
      document.body.appendChild(box);
    }
    box.style.borderColor = isLoss ? "#FF4444" : "#00FF88";
    box.innerHTML = "";
    var tEl = document.createElement("strong");
    tEl.style.fontSize = "13px";
    tEl.textContent = title;
    var dEl = document.createElement("span");
    dEl.style.cssText = "font-size:12px;color:#AAAAAA";
    dEl.textContent = detail;
    box.appendChild(tEl);
    box.appendChild(dEl);
    box.style.display = "flex";
    clearTimeout(box._hideTimer);
    box._hideTimer = setTimeout(function () { box.style.display = "none"; }, 6500);
  }

  async function checkLiveAlertsAndOutcomes(force) {
    var now = Date.now();
    if (_liveCheckInFlight || (!force && now - _lastLiveCheckAt < 28000)) return { checked: 0 };
    var alerts = getPriceAlerts();
    var outcomes = getSignalOutcomes();
    var activeAlerts = alerts.filter(function (a) { return a && a.status === "ACTIVE"; });
    var activeOutcomes = outcomes.filter(function (o) { return o && (o.status === "ACTIVE" || o.status === "TP1_HIT"); });

    await fetchBackendAlertEvents().catch(function () {});

    if (!activeAlerts.length && !activeOutcomes.length) return { checked: 0, failedPairs: [] };

    _liveCheckInFlight = true;
    _lastLiveCheckAt = now;
    var triggeredCount = 0;
    var failedPairs = [];
    try {
      var pairsSet = Object.create(null);
      activeAlerts.forEach(function (a) { pairsSet[a.pair] = true; });
      activeOutcomes.forEach(function (o) { pairsSet[o.pair] = true; });
      var pairs = Object.keys(pairsSet).slice(0, 12);

      var quoteMap = Object.create(null);
      await Promise.all(pairs.map(async function (pair) {
        try {
          var res = await ctrlFetch("/api/market-data?pair=" + encodeURIComponent(pair) + "&quote=1", { timeoutMs: 10000 });
          var data = await ctrlSafeJson(res);
          if (!res.ok || !data || data.stale || !Number.isFinite(Number(data.price)) || Number(data.price) <= 0) {
            failedPairs.push(pair);
            return;
          }
          quoteMap[pair] = Number(data.price);
        } catch (e) {
          failedPairs.push(pair);
        }
      }));

      if (failedPairs.length) {
        var failSig = failedPairs.slice().sort().join(",");
        var lastFail = readJson(DATA_FAILURE_SEEN_KEY, {});
        if (!lastFail || lastFail.sig !== failSig || (now - Number(lastFail.at || 0)) > 15 * 60 * 1000) {
          writeJson(DATA_FAILURE_SEEN_KEY, { sig: failSig, at: now });
          appendAlertHistory({
            pair: failedPairs.join(", "),
            previous: "FEED MONITOR",
            current: "DATA UNAVAILABLE",
            timeframe: "Live quote feed returned missing or stale data"
          });
          showGlobalAlertBanner(
            "⚠️ Market Data Warning",
            "Live quotes unavailable for " + failedPairs.join(", ") + ". No targets will be guessed.",
            true
          );
          showBrowserNotification(
            "⚠️ Market Data Warning",
            "Live quotes unavailable for " + failedPairs.join(", ") + ".",
            "dagbo-data-warn",
            "./alerts.html"
          );
        }
      }

      var alertsChanged = false;
      activeAlerts.forEach(function (a) {
        var price = quoteMap[a.pair];
        if (!Number.isFinite(price)) return;
        var hit = a.condition === "BELOW" ? price <= Number(a.targetPrice) : price >= Number(a.targetPrice);
        if (hit) {
          a.status = "TRIGGERED";
          a.triggeredPrice = price;
          a.triggeredAt = new Date().toISOString();
          alertsChanged = true;
          triggeredCount++;
          appendAlertHistory({
            pair: a.pair,
            previous: "ALERT " + a.condition + " " + a.targetPrice,
            current: "HIT @ " + price,
            timeframe: a.note || "Custom Price Alert"
          });
          playSignalSound("strong", { cooldownMs: 800 });
          showGlobalAlertBanner("Price Alert: " + a.pair + " @ " + price, "Crossed " + a.condition + " " + a.targetPrice + (a.note ? " · " + a.note : ""), false);
          showBrowserNotification(
            "🔔 Price Alert: " + a.pair + " @ " + price,
            a.pair + " crossed " + a.condition.toLowerCase() + " " + a.targetPrice + (a.note ? " (" + a.note + ")" : ""),
            "dagbo-price-" + a.id,
            "./alerts.html"
          );
          if (root.DagboCloud && typeof root.DagboCloud.syncPriceAlert === "function") {
            root.DagboCloud.syncPriceAlert(a);
          }
        }
      });
      if (alertsChanged) {
        writeJson(ALERTS_KEY, alerts);
        emit("priceAlertsChanged", { action: "triggered", count: triggeredCount });
      }

      var cachedAuto = getCachedAutoScanState();
      var autoByPair = (cachedAuto && cachedAuto.latestByPair) || {};
      var outcomesChanged = false;
      activeOutcomes.forEach(function (o) {
        var price = quoteMap[o.pair];
        var expMs = o.expiresAt ? Date.parse(o.expiresAt) : Infinity;
        var nextStatus = null;

        if (Number.isFinite(price)) {
          if (o.direction === "BUY") {
            if (o.tp2 && price >= Number(o.tp2)) nextStatus = "TP2_HIT";
            else if (price >= Number(o.tp1) && o.status === "ACTIVE") nextStatus = "TP1_HIT";
            else if (price <= Number(o.sl)) {
              if (o.status === "ACTIVE") {
                nextStatus = "SL_HIT";
                o.slCrossed = true;
              } else if (o.status === "TP1_HIT" && !o.stoppedAfterTp1) {
                o.stoppedAfterTp1 = true;
                o.reachedTp1 = true;
                o.reason = "TP1 already hit before price returned to SL @ " + price + ".";
                outcomesChanged = true;
              }
            }
          } else {
            if (o.tp2 && price <= Number(o.tp2)) nextStatus = "TP2_HIT";
            else if (price <= Number(o.tp1) && o.status === "ACTIVE") nextStatus = "TP1_HIT";
            else if (price >= Number(o.sl)) {
              if (o.status === "ACTIVE") {
                nextStatus = "SL_HIT";
                o.slCrossed = true;
              } else if (o.status === "TP1_HIT" && !o.stoppedAfterTp1) {
                o.stoppedAfterTp1 = true;
                o.reachedTp1 = true;
                o.reason = "TP1 already hit before price returned to SL @ " + price + ".";
                outcomesChanged = true;
              }
            }
          }
        }

        if (!nextStatus && o.status === "ACTIVE" && autoByPair[o.pair]) {
          var liveScanDir = String(autoByPair[o.pair].direction || "").toUpperCase();
          if ((liveScanDir === "BUY" || liveScanDir === "SELL") && liveScanDir !== o.direction) {
            nextStatus = "INVALIDATED";
          }
        }

        if (!nextStatus && o.status === "ACTIVE" && Number.isFinite(expMs) && now >= expMs) {
          nextStatus = "EXPIRED";
        }

        if (nextStatus && nextStatus !== o.status) {
          o.status = nextStatus;
          if (nextStatus === "TP1_HIT" || nextStatus === "TP2_HIT") o.reachedTp1 = true;
          o.hitPrice = Number.isFinite(price) ? price : null;
          o.hitAt = new Date().toISOString();
          outcomesChanged = true;
          triggeredCount++;
          var statusLabel = nextStatus.replace("_", " ");
          appendAlertHistory({
            pair: o.pair,
            previous: o.direction + " @ " + o.entry,
            current: statusLabel + (Number.isFinite(price) ? (" @ " + price) : ""),
            timeframe: o.timeframe
          });
          var isNegative = nextStatus === "SL_HIT" || nextStatus === "INVALIDATED";
          playSignalSound(isNegative ? "sell" : "signal", { cooldownMs: 800 });
          var bannerTitle = (nextStatus === "EXPIRED" ? "⌛ " : nextStatus === "INVALIDATED" ? "❌ " : "") + o.pair + " " + statusLabel;
          var bannerDetail = nextStatus === "EXPIRED"
            ? (o.direction + " (" + o.timeframe + ") setup expired")
            : (o.direction + " (" + o.timeframe + ") reached " + (Number.isFinite(price) ? price : "structure invalidation"));
          showGlobalAlertBanner(bannerTitle, bannerDetail, isNegative);
          showBrowserNotification(bannerTitle, bannerDetail, "dagbo-out-" + o.id + "-" + nextStatus, "./alerts.html");
          if (root.DagboCloud && typeof root.DagboCloud.syncSignalOutcome === "function") {
            root.DagboCloud.syncSignalOutcome(o);
          }
        }
      });
      if (outcomesChanged) {
        writeJson(OUTCOMES_KEY, outcomes);
        emit("signalOutcomesChanged", { action: "updated" });
      }
      if (alertsChanged || outcomesChanged) {
        syncAlertsToBackend().catch(function () {});
      }
      return { checked: pairs.length, triggered: triggeredCount, failedPairs: failedPairs };
    } finally {
      _liveCheckInFlight = false;
    }
  }

  if (typeof window !== "undefined") {
    setInterval(function () {
      if (!document.hidden) checkLiveAlertsAndOutcomes(false).catch(function () {});
    }, 35000);
  }

  // ── 4. One-Tap Log to Journal & WhatsApp / Telegram Signal Share ──────────
  function getShareAppUrl() {
    var host = typeof window !== "undefined" && window.location ? String(window.location.hostname || "") : "";
    return /^ais-pre-/i.test(host) ? "https://is.gd/dagbo_signal" : "https://ais-pre-3z35piol7safmlfpdkma45-1035267885215.europe-west2.run.app";
  }

  function formatSignalShareText(sig) {
    var pair = normalizePair(sig && sig.pair);
    var dirRaw = String((sig && (sig.direction || sig.final || sig.signal)) || "SETUP").toUpperCase();
    var dir = dirRaw.indexOf("BUY") >= 0 ? "BUY" : dirRaw.indexOf("SELL") >= 0 ? "SELL" : dirRaw;
    var tf = (sig && sig.timeframe) || "15m";
    var entry = sig && sig.entry != null ? sig.entry : "--";
    var sl = sig && sig.sl != null ? sig.sl : "--";
    var tp1 = sig && (sig.tp1 != null ? sig.tp1 : sig.tp) != null ? (sig.tp1 != null ? sig.tp1 : sig.tp) : "--";
    var tp2 = sig && sig.tp2 != null ? sig.tp2 : null;
    var rr = "--";
    if (Number.isFinite(Number(entry)) && Number.isFinite(Number(sl)) && Number.isFinite(Number(tp1)) && Number(entry) !== Number(sl)) {
      rr = "1:" + (Math.abs(Number(tp1) - Number(entry)) / Math.abs(Number(entry) - Number(sl))).toFixed(2);
    }
    var shareUrl = getShareAppUrl();
    var tdLines = [];
    if (sig && sig.topDown && sig.topDown.verdict) {
      var td = sig.topDown;
      var parts = [];
      if (td.daily && td.daily.label) parts.push("1D: " + td.daily.label);
      if (td.h4 && td.h4.label) parts.push("4H POI: " + td.h4.label + (td.h4.zoneText && td.h4.zoneText !== "—" ? " (" + td.h4.zoneText + ")" : ""));
      if (td.m15 && td.m15.label) parts.push("15M: " + td.m15.label);
      tdLines.push("Top-Down: " + (td.verdict.label || "MIXED") + (parts.length ? " | " + parts.join(" · ") : ""));
    }
    var lines = [
      "◈ DAGBO SIGNAL · " + pair + " (" + tf + ")",
      "Direction: " + dir + (sig && sig.confidence ? " · Confidence: " + sig.confidence + "%" : ""),
      (sig && sig.style) ? ("Strategy: " + sig.style) : null,
      "Entry: " + entry,
      "Stop Loss: " + sl,
      "Take Profit 1: " + tp1,
      tp2 != null ? ("Take Profit 2: " + tp2) : null,
      "Risk : Reward: " + rr
    ].concat(tdLines).concat([
      "App: " + shareUrl
    ]).filter(Boolean);
    return lines.join("\n");
  }

  function normalizeWhatsAppPhone(raw) {
    if (raw == null) return "";
    var cleaned = String(raw).trim().replace(/^whatsapp:/i, "").replace(/[\s\-().]/g, "");
    if (!cleaned) return "";
    if (cleaned.indexOf("00") === 0) cleaned = "+" + cleaned.slice(2);
    if (/^[1-9]\d{6,14}$/.test(cleaned)) cleaned = "+" + cleaned;
    return /^\+[1-9]\d{6,14}$/.test(cleaned) ? cleaned : "";
  }

  function getConnectedWhatsAppConfig() {
    var s = readJson("dagbo_settings", {}) || {};
    var phone = normalizeWhatsAppPhone(s.whatsappPhone || "");
    var digits = phone ? phone.slice(1) : "";
    return {
      phone: phone,
      digits: digits,
      enabled: Boolean(phone && s.whatsappEnabled !== false),
      signals: s.whatsappSignalAlerts !== false,
      alerts: s.whatsappPriceAlerts !== false,
      news: s.whatsappNewsAlerts !== false,
      pairs: Array.isArray(s.pairs) ? s.pairs : []
    };
  }

  async function syncWhatsAppConnection(opts) {
    var o = opts || {};
    var settings = readJson("dagbo_settings", {}) || {};
    var phoneInput = o.phone !== undefined ? o.phone : settings.whatsappPhone;
    var normPhone = normalizeWhatsAppPhone(phoneInput);
    if (!normPhone) {
      throw new Error("Enter a valid WhatsApp phone number with country code (e.g. +2348012345678).");
    }

    var enabled = typeof o.enabled === "boolean" ? o.enabled : (settings.whatsappEnabled !== false);
    var signals = typeof o.signals === "boolean" ? o.signals : (settings.whatsappSignalAlerts !== false);
    var alerts = typeof o.alerts === "boolean" ? o.alerts : (settings.whatsappPriceAlerts !== false);
    var news = typeof o.news === "boolean" ? o.news : (settings.whatsappNewsAlerts !== false);

    // Save strictly non-secret preferences locally; personal gateway keys are NEVER saved in localStorage
    settings.whatsappPhone = normPhone;
    settings.whatsappEnabled = enabled;
    settings.whatsappSignalAlerts = signals;
    settings.whatsappPriceAlerts = alerts;
    settings.whatsappNewsAlerts = news;
    writeJson("dagbo_settings", settings);
    try { window.dispatchEvent(new Event("dagbo:settings-changed")); } catch (_) {}

    if (typeof fetch !== "function") {
      return { success: true, subscriber: { connected: enabled, phoneMasked: normPhone, automatedReady: false } };
    }

    var res = await ctrlFetch("/api/whatsapp?action=connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: getDeviceId(),
        phone: normPhone,
        enabled: enabled,
        categories: { signals: signals, alerts: alerts, news: news },
        pairs: Array.isArray(settings.pairs) ? settings.pairs : [],
        callmebotApiKey: typeof o.callmebotApiKey === "string" && o.callmebotApiKey.trim() ? o.callmebotApiKey.trim() : undefined,
        clearCallmebotKey: o.clearCallmebotKey === true
      })
    });
    var data = await ctrlSafeJson(res);
    if (!res.ok || !data.success) {
      throw new Error((data && data.error) || "Could not connect WhatsApp.");
    }
    emit("whatsappChanged", data);
    return data;
  }

  async function sendTestWhatsApp() {
    if (typeof fetch !== "function") throw new Error("Fetch unavailable");
    var cfg = getConnectedWhatsAppConfig();
    var res = await ctrlFetch("/api/whatsapp?action=test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        deviceId: getDeviceId(),
        phone: cfg.phone || undefined
      })
    });
    var data = await ctrlSafeJson(res);
    if (!res.ok || !data.success) {
      var err = new Error((data && data.error) || "WhatsApp test failed.");
      err.needsProviderSetup = Boolean(data && data.needsProviderSetup);
      err.fallbackWaMeUrl = (data && data.fallbackWaMeUrl) || "";
      throw err;
    }
    return data;
  }

  async function disconnectWhatsApp() {
    var settings = readJson("dagbo_settings", {}) || {};
    settings.whatsappPhone = "";
    settings.whatsappEnabled = false;
    writeJson("dagbo_settings", settings);
    try { window.dispatchEvent(new Event("dagbo:settings-changed")); } catch (_) {}
    if (typeof fetch === "function") {
      await ctrlFetch("/api/whatsapp?action=disconnect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId: getDeviceId() })
      }).catch(function () {});
    }
    emit("whatsappChanged", { disconnected: true });
    return { disconnected: true };
  }

  async function sendSignalToMyWhatsApp(sig) {
    var cfg = getConnectedWhatsAppConfig();
    var links = getSignalShareLinks(sig);
    if (!cfg.enabled || !cfg.phone || typeof fetch !== "function") {
      return { ok: true, mode: "wa.me", url: links.whatsappUrl };
    }
    try {
      var res = await ctrlFetch("/api/whatsapp?action=send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deviceId: getDeviceId(),
          signal: sig,
          category: "signals"
        })
      });
      var data = await ctrlSafeJson(res);
      if (res.ok && data && data.success) {
        return { ok: true, mode: "automated", provider: data.provider || "whatsapp" };
      }
      return { ok: true, mode: "wa.me", url: links.whatsappDirectUrl || links.whatsappUrl, note: data && data.error };
    } catch (_) {
      return { ok: true, mode: "wa.me", url: links.whatsappDirectUrl || links.whatsappUrl };
    }
  }

  function getSignalShareLinks(sig) {
    var text = formatSignalShareText(sig);
    var shareUrl = getShareAppUrl();
    var cfg = getConnectedWhatsAppConfig();
    var publicUrl = "https://wa.me/?text=" + encodeURIComponent(text);
    var directUrl = cfg.digits ? ("https://wa.me/" + cfg.digits + "?text=" + encodeURIComponent(text)) : publicUrl;
    return {
      text: text,
      whatsappUrl: (cfg.enabled && cfg.digits) ? directUrl : publicUrl,
      whatsappDirectUrl: directUrl,
      whatsappPublicShareUrl: publicUrl,
      telegramUrl: "https://t.me/share/url?url=" + encodeURIComponent(shareUrl) + "&text=" + encodeURIComponent(text)
    };
  }

  function isAutoSaveTradesEnabled() {
    var s = readJson("dagbo_settings", {}) || {};
    return s.autoSaveTrades !== false;
  }

  function autoSaveTradeIfEnabled(sig, sourceLabel) {
    if (!isAutoSaveTradesEnabled()) return { ok: false, skipped: true, reason: "disabled" };
    if (!sig) return { ok: false, skipped: true, reason: "empty" };
    return oneTapLogToJournal(sig, { auto: true, sourceLabel: sourceLabel || sig.profile || sig.strategy || "DAGBO Signal" });
  }

  function oneTapLogToJournal(sig, opts) {
    var o = opts || {};
    var dirRaw = String((sig && (sig.direction || sig.final || sig.signal)) || "").toUpperCase();
    var dir = dirRaw.indexOf("BUY") >= 0 ? "BUY" : dirRaw.indexOf("SELL") >= 0 ? "SELL" : null;
    if (!dir) return { ok: false, error: "Only BUY or SELL setups can be logged to Journal." };
    var pair = normalizePair(sig.pair);
    var entry = Number(sig.entry);
    var sl = Number(sig.sl);
    var tp = Number(sig.tp1 != null ? sig.tp1 : sig.tp);
    if (!Number.isFinite(entry) || !Number.isFinite(sl) || !Number.isFinite(tp) || entry <= 0 || sl <= 0 || tp <= 0 ||
        (dir === "BUY" && !(sl < entry && tp > entry)) || (dir === "SELL" && !(sl > entry && tp < entry))) {
      return { ok: false, error: "Invalid Entry, Stop Loss, or Take Profit levels." };
    }

    var tf = String((sig && sig.timeframe) || "15m").slice(0, 24);
    var candleTime = sig && sig.candleTime ? String(sig.candleTime).slice(0, 64) : "";
    var nowMs = Date.now();
    var journal = readJson("dagbo_journal", []);
    if (!Array.isArray(journal)) journal = [];
    var duplicate = journal.find(function (t) {
      if (!t || String(t.pair).toUpperCase() !== pair) return false;
      if (t.result === "OPEN") return true;
      if (o.auto) {
        if (candleTime && t.candleTime && String(t.candleTime) === candleTime && String(t.direction).toUpperCase() === dir) return true;
        var openedMs = t.dateOpened ? Date.parse(t.dateOpened) : 0;
        var tol = Math.max(0.0001, entry * 0.0005);
        if (String(t.direction).toUpperCase() === dir &&
            String(t.timeframe || "15m") === tf &&
            Number.isFinite(openedMs) && (nowMs - openedMs) < 12 * 60 * 60 * 1000 &&
            Math.abs(Number(t.entry) - entry) <= tol) {
          return true;
        }
      }
      return false;
    });
    if (duplicate) {
      if (!o.auto) {
        trackSignalOutcome({
          pair: pair, timeframe: tf, profile: duplicate.strategy || sig.strategy || sig.profile || "Journal",
          direction: dir, entry: entry, sl: sl, tp1: tp, tp2: sig.tp2, confidence: sig.confidence, candleTime: candleTime || null
        }, { taken: true, journalTradeId: duplicate.id || null, skipAutoSave: true, source: "Journal" });
      }
      return { ok: true, duplicate: true, trade: duplicate };
    }

    var settings = readJson("dagbo_settings", {}) || {};
    var calc = calculateLotSizeAndRisk({
      pair: pair,
      accountSize: Number(settings.accountSize) || 100,
      riskPct: Number(settings.risk) || 1,
      entry: entry,
      sl: sl,
      tp: tp
    });
    var rrMultiple = Math.abs(tp - entry) / Math.abs(entry - sl);
    var strategyName = String((sig && (sig.strategy || sig.style || sig.profile)) || o.sourceLabel || "DAGBO Setup").slice(0, 120);
    var trade = {
      id: String(nowMs) + "-" + Math.random().toString(36).slice(2, 7),
      pair: pair,
      riskReward: "1:" + rrMultiple.toFixed(2),
      rrMultiple: rrMultiple,
      direction: dir,
      entry: entry,
      stopLoss: sl,
      takeProfit: tp,
      lotSize: calc.valid ? calc.recommendedLot : (Number(settings.lotSize) || 0.01),
      riskAmount: calc.valid ? Number(calc.actualRiskUsd.toFixed(2)) : ((Number(settings.accountSize) || 100) * (Number(settings.risk) || 1) / 100),
      strategy: strategyName,
      timeframe: tf,
      result: "OPEN",
      status: "OPEN",
      pnl: 0,
      rMultiple: 0,
      dateOpened: new Date(nowMs).toISOString(),
      dateClosed: null,
      monitoringPending: true,
      autoSaved: !!o.auto
    };
    if (o.auto) {
      trade.notes = String((o.sourceLabel || strategyName) + " · Auto-saved setup").slice(0, 2000);
    }
    if (candleTime) {
      trade.candleTime = candleTime;
    }
    journal.push(trade);
    writeJson("dagbo_journal", journal);
    emit("journalChanged", { action: "create", trade: trade, auto: !!o.auto });
    try {
      window.dispatchEvent(new CustomEvent("dagbo:journal-changed", { detail: { action: "create", trade: trade, auto: !!o.auto } }));
    } catch (e) {}
    if (root.DagboCloud && typeof root.DagboCloud.syncJournalEntry === "function") {
      root.DagboCloud.syncJournalEntry(trade);
    }
    if (!o.auto) {
      trackSignalOutcome({
        pair: pair, timeframe: tf, profile: strategyName,
        direction: dir, entry: entry, sl: sl, tp1: tp, tp2: sig.tp2, confidence: sig.confidence, candleTime: candleTime || null
      }, { taken: true, journalTradeId: trade.id, skipAutoSave: true, source: "Journal" });
    }
    return { ok: true, duplicate: false, trade: trade, calc: calc };
  }

  // ── 5. Zero-Credit Auto-Scan Poller & Instant Signal Notifications ────────
  var AUTO_SCAN_SEEN_KEY = "dagbo_autoscan_seen_ids";
  var AUTO_SCAN_CACHE_KEY = "dagbo_autoscan_latest";
  var _lastAutoPollAt = 0;
  var _lastSyncedAutoCfg = "";
  var _autoScanTimer = null;

  function getAutoScanSettings() {
    var s = readJson("dagbo_settings", {}) || {};
    var intervalSec = Number(s.autoScanIntervalSec);
    if (!Number.isFinite(intervalSec) || intervalSec < 20) intervalSec = 45;
    if (intervalSec > 300) intervalSec = 300;
    return {
      enabled: s.autoScanEnabled !== false,
      notify: s.autoScanNotify !== false,
      intervalSec: Math.round(intervalSec),
      timeframe: String(s.autoScanTimeframe || "15"),
      pairs: Array.isArray(s.pairs) ? s.pairs : []
    };
  }

  function saveAutoScanSettings(patch) {
    var s = readJson("dagbo_settings", {}) || {};
    var next = Object.assign({}, s, patch || {});
    writeJson("dagbo_settings", next);
    try { window.dispatchEvent(new Event("dagbo:settings-changed")); } catch (e) {}
    syncAutoScannerConfig(true);
    return getAutoScanSettings();
  }

  function showBrowserNotification(title, body, tag, url) {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    if (Notification.permission !== "granted") return;
    if (!getAutoScanSettings().notify) return;
    var options = {
      body: body,
      tag: tag || ("dagbo-signal-" + Date.now()),
      icon: "./icons/dagbo-orbit.svg",
      badge: "./icons/dagbo-orbit.svg",
      renotify: false,
      data: { url: url || "./signals.html" }
    };
    if ("serviceWorker" in navigator && navigator.serviceWorker && navigator.serviceWorker.ready) {
      navigator.serviceWorker.ready.then(function (reg) {
        if (reg && typeof reg.showNotification === "function") {
          return reg.showNotification(title, options);
        }
        new Notification(title, options);
      }).catch(function () {
        try { new Notification(title, options); } catch (_) {}
      });
    } else {
      try { new Notification(title, options); } catch (_) {}
    }
  }

  function notifySignalDetected(item, opts) {
    if (!item || !item.pair) return { notified: false };
    var dir = String(item.direction || item.signal || "").toUpperCase();
    var normDir = dir.indexOf("BUY") >= 0 ? "BUY" : (dir.indexOf("SELL") >= 0 ? "SELL" : null);
    if (!normDir) return { notified: false };

    var tf = item.timeframeLabel || item.timeframe || "15m";
    var dedupeKey = [item.pair, tf, normDir, item.candleTime || item.eventId || ""].join("|");
    var seen = readJson(AUTO_SCAN_SEEN_KEY, []);
    if (!Array.isArray(seen)) seen = [];
    if (!(opts && opts.force) && seen.indexOf(dedupeKey) >= 0) {
      return { notified: false, duplicate: true };
    }

    seen.unshift(dedupeKey);
    writeJson(AUTO_SCAN_SEEN_KEY, seen.slice(0, 100));

    if (item.entry && item.sl && (item.tp1 || item.tp)) {
      trackSignalOutcome({
        pair: item.pair,
        timeframe: tf,
        profile: item.profile || "Auto Scanner",
        direction: normDir,
        entry: item.entry,
        sl: item.sl,
        tp1: item.tp1 != null ? item.tp1 : item.tp,
        tp2: item.tp2,
        confidence: item.confidence,
        candleTime: item.candleTime || null
      });
    }

    appendAlertHistory({
      pair: item.pair,
      previous: tf + " AUTO SCAN",
      current: (item.signal || normDir) + (item.entry != null ? (" @ " + item.entry) : ""),
      timeframe: item.sl != null && (item.tp1 != null || item.tp != null)
        ? ("SL " + item.sl + " · TP " + (item.tp1 != null ? item.tp1 : item.tp))
        : (item.provider || "Live Public Feed")
    });

    var isStrong = /STRONG|HIGH CONFIDENCE/i.test(String(item.signal || ""));
    playSignalSound(isStrong ? "strong" : "signal", { cooldownMs: 1200 });

    var title = "⚡ " + (item.signal || normDir) + " · " + item.pair + " (" + tf + ")";
    var detail = (item.entry != null ? ("Entry " + item.entry + " · SL " + item.sl + " · TP1 " + (item.tp1 != null ? item.tp1 : item.tp)) : "Setup confirmed") +
      (item.confidence ? (" · " + item.confidence + "% conf") : "");
    showGlobalAlertBanner(title, detail, normDir === "SELL");
    showBrowserNotification(
      title,
      detail,
      "dagbo-auto-" + item.pair + "-" + normDir + "-" + (item.candleTime || item.eventId || "live"),
      "./signals.html"
    );
    return { notified: true };
  }

  function syncAutoScannerConfig(force) {
    if (typeof fetch !== "function") return Promise.resolve(null);
    var cfg = getAutoScanSettings();
    var sig = JSON.stringify(cfg);
    if (!force && sig === _lastSyncedAutoCfg) return Promise.resolve(null);
    _lastSyncedAutoCfg = sig;
    return ctrlFetch("/api/auto-scan", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        enabled: cfg.enabled,
        intervalSec: cfg.intervalSec,
        timeframe: cfg.timeframe,
        pairs: cfg.pairs
      })
    }).then(function (r) { return r.ok ? ctrlSafeJson(r) : null; }).catch(function () { return null; });
  }

  function getCachedAutoScanState() {
    return readJson(AUTO_SCAN_CACHE_KEY, null);
  }

  async function pollAutoScanner(force) {
    if (typeof fetch !== "function") return null;
    var now = Date.now();
    var cfg = getAutoScanSettings();
    if (!cfg.enabled && !force) return null;
    if (!force && now - _lastAutoPollAt < 18000) return getCachedAutoScanState();
    _lastAutoPollAt = now;

    try {
      var res = await ctrlFetch("/api/auto-scan", { timeoutMs: 12000 });
      if (!res.ok) return null;
      var data = await ctrlSafeJson(res);
      if (!data || !data.success) return null;
      writeJson(AUTO_SCAN_CACHE_KEY, data);

      var freshCutoff = Date.now() - 35 * 60 * 1000;
      var hist = Array.isArray(data.history) ? data.history : [];
      var shownCount = 0;
      hist.forEach(function (item) {
        if (!item || !item.pair) return;
        var dir = String(item.direction || item.signal || "").toUpperCase();
        var normDir = dir.indexOf("BUY") >= 0 ? "BUY" : (dir.indexOf("SELL") >= 0 ? "SELL" : null);
        if (normDir && item.entry && item.sl && (item.tp1 || item.tp)) {
          trackSignalOutcome({
            pair: item.pair,
            timeframe: item.timeframeLabel || item.timeframe || "15m",
            profile: item.profile || "Auto Scanner",
            direction: normDir,
            entry: item.entry,
            sl: item.sl,
            tp1: item.tp1 != null ? item.tp1 : item.tp,
            tp2: item.tp2,
            confidence: item.confidence,
            candleTime: item.candleTime || null,
            detectedAt: item.detectedAt || item.scannedAt || null
          }, { skipAutoSave: true, source: "Auto Scanner" });
        }
        if (shownCount >= 2) return;
        var stamp = Date.parse(item && (item.detectedAt || item.scannedAt) || "");
        if (!Number.isFinite(stamp) || stamp < freshCutoff) return;
        var out = notifySignalDetected(item);
        if (out && out.notified) shownCount++;
      });

      try {
        window.dispatchEvent(new CustomEvent("dagbo:auto-scan", { detail: data }));
      } catch (e) {}
      return data;
    } catch (e) {
      return null;
    }
  }

  async function triggerAutoScanNext(pair) {
    if (typeof fetch !== "function") return null;
    try {
      var res = await ctrlFetch("/api/auto-scan?action=scan-next", {
        method: "POST",
        timeoutMs: 25000,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pair: pair || undefined })
      });
      if (!res.ok) return null;
      var data = await ctrlSafeJson(res);
      if (data && data.success) {
        writeJson(AUTO_SCAN_CACHE_KEY, data);
        if (data.scanResult && (data.scanResult.direction === "BUY" || data.scanResult.direction === "SELL")) {
          notifySignalDetected(data.scanResult);
        }
        try {
          window.dispatchEvent(new CustomEvent("dagbo:auto-scan", { detail: data }));
        } catch (e) {}
      }
      return data;
    } catch (e) {
      return null;
    }
  }

  function restartAutoPollLoop() {
    if (_autoScanTimer) clearInterval(_autoScanTimer);
    var cfg = getAutoScanSettings();
    var waitMs = Math.max(20000, cfg.intervalSec * 1000);
    _autoScanTimer = setInterval(function () {
      if (typeof document !== "undefined" && !document.hidden) {
        pollAutoScanner(false).catch(function () {});
      }
    }, waitMs);
  }

  if (typeof window !== "undefined") {
    var _waSyncTimer = null;
    function syncWhatsAppPairsIfConnected() {
      var cfg = getConnectedWhatsAppConfig();
      if (!cfg.phone || typeof fetch !== "function") return;
      clearTimeout(_waSyncTimer);
      _waSyncTimer = setTimeout(function () {
        ctrlFetch("/api/whatsapp?action=connect", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            deviceId: getDeviceId(),
            phone: cfg.phone,
            enabled: cfg.enabled,
            categories: { signals: cfg.signals, alerts: cfg.alerts, news: cfg.news },
            pairs: cfg.pairs
          })
        }).catch(function () {});
      }, 1500);
    }

    setTimeout(function () {
      syncAutoScannerConfig(false);
      syncAlertsToBackend().catch(function () {});
      fetchBackendAlertEvents().catch(function () {});
      syncWhatsAppPairsIfConnected();
      if (typeof document !== "undefined" && !document.hidden) {
        pollAutoScanner(false).catch(function () {});
      }
    }, 3500);
    restartAutoPollLoop();
    window.addEventListener("dagbo:settings-changed", function () {
      syncAutoScannerConfig(false);
      restartAutoPollLoop();
      syncWhatsAppPairsIfConnected();
    });

    function onWakeOrReconnect() {
      if (typeof document !== "undefined" && document.hidden) return;
      if (Date.now() - _lastAutoPollAt >= 22000) {
        pollAutoScanner(false).catch(function () {});
        fetchBackendAlertEvents().catch(function () {});
      }
      if (Date.now() - _lastLiveCheckAt >= 30000) {
        checkLiveAlertsAndOutcomes(false).catch(function () {});
      }
    }

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", function () {
        if (!document.hidden) onWakeOrReconnect();
      });
    }
    window.addEventListener("pageshow", function (ev) {
      if (ev && ev.persisted) onWakeOrReconnect();
    });
    window.addEventListener("online", function () {
      onWakeOrReconnect();
    });
  }

  root.DagboAppControl = {
    TV_SYMBOLS: TV_SYMBOLS,
    normalizePair: normalizePair,
    normalizeTf: normalizeTf,
    tfLabel: tfLabel,
    getDeviceId: getDeviceId,
    tfExpiryMs: tfExpiryMs,
    getChartState: getChartState,
    changeSymbol: changeSymbol,
    changeTimeframe: changeTimeframe,
    setChartType: setChartType,
    addDrawing: addDrawing,
    removeDrawing: removeDrawing,
    clearDrawings: clearDrawings,
    addIndicator: addIndicator,
    removeIndicator: removeIndicator,
    applySetupToChart: applySetupToChart,
    playSignalSound: playSignalSound,
    unlockAudio: unlockAudio,
    openSignals: openSignals,
    openJournal: openJournal,
    openNews: openNews,
    openSettings: openSettings,
    openChart: openChart,
    renderChartSetupImage: renderChartSetupImage,
    getKillzoneStatus: getKillzoneStatus,
    calculateLotSizeAndRisk: calculateLotSizeAndRisk,
    getPriceAlerts: getPriceAlerts,
    savePriceAlert: savePriceAlert,
    deletePriceAlert: deletePriceAlert,
    togglePriceAlert: togglePriceAlert,
    syncAlertsToBackend: syncAlertsToBackend,
    fetchBackendAlertEvents: fetchBackendAlertEvents,
    trackSignalOutcome: trackSignalOutcome,
    getSignalOutcomes: getSignalOutcomes,
    getSignalOutcomeStats: getSignalOutcomeStats,
    getSignalOutcomeDailyStats: getSignalOutcomeDailyStats,
    getSignalDayKey: getSignalDayKey,
    formatSignalDayMeta: formatSignalDayMeta,
    setSignalOutcomeTaken: setSignalOutcomeTaken,
    syncTakenStatusFromJournal: syncTakenStatusFromJournal,
    checkLiveAlertsAndOutcomes: checkLiveAlertsAndOutcomes,
    formatSignalShareText: formatSignalShareText,
    getSignalShareLinks: getSignalShareLinks,
    normalizeWhatsAppPhone: normalizeWhatsAppPhone,
    getConnectedWhatsAppConfig: getConnectedWhatsAppConfig,
    syncWhatsAppConnection: syncWhatsAppConnection,
    sendTestWhatsApp: sendTestWhatsApp,
    disconnectWhatsApp: disconnectWhatsApp,
    sendSignalToMyWhatsApp: sendSignalToMyWhatsApp,
    oneTapLogToJournal: oneTapLogToJournal,
    autoSaveTradeIfEnabled: autoSaveTradeIfEnabled,
    isAutoSaveTradesEnabled: isAutoSaveTradesEnabled,
    getAutoScanSettings: getAutoScanSettings,
    saveAutoScanSettings: saveAutoScanSettings,
    notifySignalDetected: notifySignalDetected,
    pollAutoScanner: pollAutoScanner,
    triggerAutoScanNext: triggerAutoScanNext,
    getCachedAutoScanState: getCachedAutoScanState,
    DUM_VOICE_PRESETS: DUM_VOICE_PRESETS,
    resolveDumSpeechParams: resolveDumSpeechParams,
    pickDumSpeechVoice: pickDumSpeechVoice,
    formatDumSpeechText: formatDumSpeechText,
    stopDumSpeechPlayback: stopDumSpeechPlayback,
    speakDumText: speakDumText
  };

  // Expose top-level aliases so DUM / console commands can call them directly
  root.changeSymbol = changeSymbol;
  root.changeTimeframe = changeTimeframe;
  root.addDrawing = addDrawing;
  root.addIndicator = addIndicator;
  root.removeDrawing = removeDrawing;
  root.playSignalSound = playSignalSound;
  root.openSignals = openSignals;
  root.openJournal = openJournal;
  root.openNews = openNews;
  root.openSettings = openSettings;
})(window);
