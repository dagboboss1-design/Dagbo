(function (root) {
  "use strict";

  if (root.DagboResilience) return;

  var memStore = Object.create(null);
  var sessionMemStore = Object.create(null);
  var lastBannerAt = 0;
  var bannerDismissedUntil = 0;
  var toastTimer = null;
  var offlineTimer = null;

  var PRUNE_CACHE_KEYS = [
    "dagbo_news_cache",
    "dagbo_signal_tf_snapshots",
    "dagbo_autoscan_latest",
    "dagbo_alert_history",
    "dagbo_data_failure_seen"
  ];

  function extractMessage(err) {
    if (err == null) return "";
    if (typeof err === "string") return err;
    if (typeof err === "object") {
      if (typeof err.userMessage === "string" && err.userMessage) return err.userMessage;
      if (typeof err.message === "string" && err.message) return err.message;
      if (typeof err.reason === "string" && err.reason) return err.reason;
      if (err.error && typeof err.error === "string") return err.error;
    }
    try { return String(err); } catch (_) { return ""; }
  }

  function friendlyError(err, fallback) {
    var defaultMsg = fallback || "Something went wrong. Please try again in a moment.";
    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      return "You are currently offline. Reconnect to sync live prices and signals.";
    }
    var raw = extractMessage(err).trim();
    if (!raw) return defaultMsg;

    var code = err && err.code ? String(err.code) : "";
    var low = raw.toLowerCase();

    if (code === "auth/popup-blocked" || low.indexOf("auth/popup-blocked") >= 0 || low.indexOf("popup blocked") >= 0) {
      return "Sign-in window was blocked by your browser. Allow popups for this site and tap Sign In again.";
    }
    if (code === "auth/popup-closed-by-user" || low.indexOf("auth/popup-closed-by-user") >= 0) {
      return "Google sign-in was closed before finishing. Tap Sign In whenever you are ready.";
    }
    if (code === "auth/cancelled-popup-request" || low.indexOf("auth/cancelled-popup-request") >= 0) {
      return "A previous sign-in window is already closing. Please tap Sign In again.";
    }
    if (code === "auth/network-request-failed" || low.indexOf("auth/network-request-failed") >= 0) {
      return "Network connection dropped during sign-in. Reconnect and try again.";
    }
    if (code === "auth/unauthorized-domain" || low.indexOf("auth/unauthorized-domain") >= 0) {
      return "Cloud sign-in is not authorized on this preview address. Local settings remain saved on this device.";
    }
    if (code === "permission-denied" || low.indexOf("missing or insufficient permissions") >= 0 || low.indexOf("permission-denied") >= 0) {
      return "Cloud permissions need a fresh sign-in. Sign out and sign back in to resume cloud sync.";
    }
    if (code === "unavailable" || code === "deadline-exceeded" || low.indexOf("client is offline") >= 0) {
      return "Cloud sync is temporarily unreachable. Your changes are saved on this device and will sync automatically.";
    }
    if ((err && err.name === "AbortError") || /timed?\s*out|aborted/i.test(raw)) {
      return "The request timed out. Check your connection and try again.";
    }
    if (/failed to fetch|networkerror|network request failed|load failed|err_internet_disconnected/i.test(low)) {
      return "Unable to reach the server right now. Check your connection and try again.";
    }
    if (/quotaexceeded|exceeded the quota|ns_error_dom_quota/i.test(low)) {
      return "Browser storage is nearly full. Clear old cached data to free space.";
    }
    if (/unexpected token|is not valid json|unexpected end of json|<!doctype|<html/i.test(low)) {
      return "Received an unexpected response from the server. Please try again in a moment.";
    }
    if (/^(http\s*\d{3}|status\s*\d{3})/i.test(raw) || raw.charAt(0) === "{" || raw.indexOf("\n    at ") >= 0) {
      return defaultMsg;
    }
    if (raw.length > 220) {
      return defaultMsg;
    }
    return raw;
  }

  function pruneCaches() {
    if (typeof localStorage === "undefined") return;
    for (var i = 0; i < PRUNE_CACHE_KEYS.length; i++) {
      try { localStorage.removeItem(PRUNE_CACHE_KEYS[i]); } catch (_) {}
    }
    // Trim old heavy conversation image attachments if storage is tight
    try {
      var rawConv = localStorage.getItem("dum_conversations_v2");
      if (rawConv && rawConv.length > 900000) {
        var parsed = JSON.parse(rawConv);
        if (parsed && Array.isArray(parsed.list)) {
          var slimmed = parsed.list.slice(0, 20).map(function (c, idx) {
            if (!c || !Array.isArray(c.messages)) return c;
            var msgs = c.messages.map(function (m, mi, arr) {
              var keepImg = idx === 0 && mi >= arr.length - 3;
              return keepImg || !m || !m.imageUrl ? m : Object.assign({}, m, { imageUrl: null });
            });
            return Object.assign({}, c, { messages: msgs });
          });
          localStorage.setItem("dum_conversations_v2", JSON.stringify({ activeId: parsed.activeId || null, list: slimmed }));
        }
      }
    } catch (_) {}
  }

  function storageGet(key) {
    try {
      if (typeof localStorage !== "undefined") {
        var v = localStorage.getItem(key);
        if (v !== null) return v;
      }
    } catch (_) {}
    return Object.prototype.hasOwnProperty.call(memStore, key) ? memStore[key] : null;
  }

  function storageSet(key, value) {
    var str = String(value);
    memStore[key] = str;
    try {
      if (typeof localStorage !== "undefined") {
        localStorage.setItem(key, str);
        return true;
      }
    } catch (err) {
      pruneCaches();
      try {
        localStorage.setItem(key, str);
        return true;
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  function storageRemove(key) {
    delete memStore[key];
    try {
      if (typeof localStorage !== "undefined") localStorage.removeItem(key);
    } catch (_) {}
  }

  function getJson(key, fallback) {
    var raw = storageGet(key);
    if (!raw) return fallback;
    try {
      var parsed = JSON.parse(raw);
      return parsed === null || parsed === undefined ? fallback : parsed;
    } catch (_) {
      return fallback;
    }
  }

  function setJson(key, value) {
    try {
      return storageSet(key, JSON.stringify(value));
    } catch (_) {
      return false;
    }
  }

  function sessionGet(key) {
    try {
      if (typeof sessionStorage !== "undefined") {
        var v = sessionStorage.getItem(key);
        if (v !== null) return v;
      }
    } catch (_) {}
    return Object.prototype.hasOwnProperty.call(sessionMemStore, key) ? sessionMemStore[key] : null;
  }

  function sessionSet(key, value) {
    var str = String(value);
    sessionMemStore[key] = str;
    try {
      if (typeof sessionStorage !== "undefined") {
        sessionStorage.setItem(key, str);
        return true;
      }
    } catch (_) {}
    return false;
  }

  function sessionRemove(key) {
    delete sessionMemStore[key];
    try {
      if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(key);
    } catch (_) {}
  }

  function safeChannel(name) {
    try {
      if (typeof root.BroadcastChannel === "function") {
        return new root.BroadcastChannel(name);
      }
    } catch (_) {}
    return null;
  }

  async function safeFetch(url, options) {
    var opts = Object.assign({}, options || {});
    var timeoutMs = Number(opts.timeoutMs) > 0 ? Number(opts.timeoutMs) : 15000;
    delete opts.timeoutMs;
    if (!opts.cache) opts.cache = "no-store";

    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var callerSignal = opts.signal;
    var timedOut = false;
    var timer = null;

    function onCallerAbort() {
      if (controller && !controller.signal.aborted) {
        try { controller.abort(); } catch (_) {}
      }
    }

    if (controller) {
      if (callerSignal) {
        if (callerSignal.aborted) {
          var abortedErr = new Error("Request cancelled.");
          abortedErr.name = "AbortError";
          throw abortedErr;
        }
        if (typeof callerSignal.addEventListener === "function") {
          callerSignal.addEventListener("abort", onCallerAbort, { once: true });
        }
      }
      opts.signal = controller.signal;
      timer = setTimeout(function () {
        timedOut = true;
        try { controller.abort(); } catch (_) {}
      }, timeoutMs);
    }

    try {
      return await fetch(url, opts);
    } catch (err) {
      if (timedOut) {
        var tErr = new Error("The request timed out. Please try again.");
        tErr.name = "AbortError";
        tErr.userMessage = "The request timed out. Please check your connection and try again.";
        throw tErr;
      }
      var wrapped = err instanceof Error ? err : new Error(extractMessage(err) || "Network request failed");
      wrapped.userMessage = friendlyError(wrapped);
      throw wrapped;
    } finally {
      if (timer) clearTimeout(timer);
      if (callerSignal && typeof callerSignal.removeEventListener === "function") {
        callerSignal.removeEventListener("abort", onCallerAbort);
      }
    }
  }

  async function safeJson(response, fallbackMsg) {
    var text = "";
    try {
      text = await response.text();
    } catch (_) {
      var readErr = new Error(fallbackMsg || "Could not read server response.");
      readErr.userMessage = friendlyError(readErr, fallbackMsg);
      throw readErr;
    }

    var trimmed = (text || "").trim();
    if (!trimmed) {
      if (!response.ok) {
        var emptyErr = new Error(fallbackMsg || ("Server unavailable (" + response.status + ")"));
        emptyErr.status = response.status;
        emptyErr.userMessage = fallbackMsg || "Server is temporarily busy. Please try again.";
        throw emptyErr;
      }
      return {};
    }

    if (trimmed.charAt(0) === "<" || /^<!doctype/i.test(trimmed)) {
      var htmlErr = new Error("Server returned an HTML error page (" + response.status + ")");
      htmlErr.status = response.status;
      htmlErr.userMessage = fallbackMsg || "Service is temporarily unavailable. Please try again in a moment.";
      throw htmlErr;
    }

    var data;
    try {
      data = JSON.parse(trimmed);
    } catch (_) {
      var parseErr = new Error("Invalid JSON response");
      parseErr.status = response.status;
      parseErr.userMessage = fallbackMsg || "Received an unexpected response from the server.";
      throw parseErr;
    }

    if (!response.ok) {
      var rawMsg = (data && (data.error || data.message)) || fallbackMsg || ("Request failed (" + response.status + ")");
      var httpErr = new Error(rawMsg);
      httpErr.status = response.status;
      httpErr.data = data;
      httpErr.userMessage = friendlyError(rawMsg, fallbackMsg || "Request could not be completed.");
      throw httpErr;
    }
    return data;
  }

  async function fetchJson(url, options) {
    var opts = Object.assign({}, options || {});
    var fallbackMsg = opts.fallbackError || "";
    delete opts.fallbackError;
    var res = await safeFetch(url, opts);
    return safeJson(res, fallbackMsg);
  }

  function ensureStylesInjected() {
    if (typeof document === "undefined" || !document.head) return;
    if (document.getElementById("dagboResilienceFallbackStyle")) return;
    // Minimal failsafe style only if dagbo.css is absent or fails to load
    var links = document.querySelectorAll('link[rel="stylesheet"]');
    var hasDagboCss = false;
    for (var i = 0; i < links.length; i++) {
      if ((links[i].getAttribute("href") || "").indexOf("dagbo.css") >= 0) {
        hasDagboCss = true;
        break;
      }
    }
    if (hasDagboCss) return;
    var st = document.createElement("style");
    st.id = "dagboResilienceFallbackStyle";
    st.textContent =
      "#dgToast{position:fixed;left:50%;bottom:84px;transform:translateX(-50%);z-index:10080;max-width:420px;width:calc(100% - 24px);padding:12px 16px;border-radius:12px;background:#111;color:#fff;border:1px solid #333;font:600 13px/1.45 Inter,system-ui,sans-serif;box-shadow:0 12px 32px rgba(0,0,0,.6)}" +
      "#dgResilienceBanner{position:fixed;top:10px;left:50%;transform:translateX(-50%);z-index:10075;max-width:460px;width:calc(100% - 24px);padding:12px 14px;border-radius:12px;background:#121212;color:#fff;border:1px solid rgba(245,158,11,.55);font:500 13px/1.45 Inter,system-ui,sans-serif;display:flex;align-items:center;justify-content:space-between;gap:10px;box-shadow:0 12px 32px rgba(0,0,0,.7)}" +
      "#dgOfflinePill{position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:10070;padding:6px 12px;border-radius:999px;background:#111;color:#fff;border:1px solid rgba(245,158,11,.5);font:700 11px/1.2 Inter,system-ui,sans-serif}" +
      "#dgConfirmBackdrop{position:fixed;inset:0;z-index:10090;background:rgba(0,0,0,.72);display:grid;place-items:center;padding:16px}" +
      "#dgConfirmModal{width:100%;max-width:380px;background:#0d0d0d;color:#fff;border:1px solid #2a2a2a;border-radius:16px;padding:18px;font-family:Inter,system-ui,sans-serif}";
    document.head.appendChild(st);
  }

  function toast(message, tone, durationMs) {
    if (typeof document === "undefined" || !document.body) return;
    ensureStylesInjected();
    var el = document.getElementById("dgToast");
    if (!el) {
      el = document.createElement("div");
      el.id = "dgToast";
      el.setAttribute("role", "status");
      el.setAttribute("aria-live", "polite");
      document.body.appendChild(el);
    }
    var t = tone === "ok" || tone === "err" || tone === "warn" ? tone : "info";
    el.className = "dg-toast dg-toast--" + t;
    el.textContent = String(message || "");
    el.style.display = "block";
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.style.display = "none";
    }, Number(durationMs) > 0 ? Number(durationMs) : 3600);
  }

  function confirmModal(message, options) {
    var opts = options || {};
    if (typeof document === "undefined" || !document.body) {
      return Promise.resolve(false);
    }
    ensureStylesInjected();
    return new Promise(function (resolve) {
      var prev = document.getElementById("dgConfirmBackdrop");
      if (prev && prev.parentNode) prev.parentNode.removeChild(prev);

      var backdrop = document.createElement("div");
      backdrop.id = "dgConfirmBackdrop";
      backdrop.className = "dg-confirm-backdrop";

      var modal = document.createElement("div");
      modal.id = "dgConfirmModal";
      modal.className = "dg-confirm-modal";
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.setAttribute("aria-labelledby", "dgConfirmTitle");

      var titleEl = document.createElement("h3");
      titleEl.id = "dgConfirmTitle";
      titleEl.className = "dg-confirm-title";
      titleEl.textContent = opts.title || "Confirm Action";

      var bodyEl = document.createElement("p");
      bodyEl.className = "dg-confirm-body";
      bodyEl.textContent = String(message || "Are you sure?");

      var actions = document.createElement("div");
      actions.className = "dg-confirm-actions";

      var cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "dg-btn dg-confirm-cancel";
      cancelBtn.textContent = opts.cancelText || "Cancel";

      var okBtn = document.createElement("button");
      okBtn.type = "button";
      okBtn.className = "dg-btn " + (opts.danger ? "dg-btn--danger" : "dg-btn--primary") + " dg-confirm-ok";
      okBtn.textContent = opts.confirmText || "Continue";

      actions.appendChild(cancelBtn);
      actions.appendChild(okBtn);
      modal.appendChild(titleEl);
      modal.appendChild(bodyEl);
      modal.appendChild(actions);
      backdrop.appendChild(modal);
      document.body.appendChild(backdrop);

      var settled = false;
      function done(result) {
        if (settled) return;
        settled = true;
        document.removeEventListener("keydown", onKey);
        if (backdrop.parentNode) backdrop.parentNode.removeChild(backdrop);
        resolve(Boolean(result));
      }
      function onKey(ev) {
        if (ev.key === "Escape") done(false);
      }
      cancelBtn.addEventListener("click", function () { done(false); });
      okBtn.addEventListener("click", function () { done(true); });
      backdrop.addEventListener("click", function (ev) {
        if (ev.target === backdrop) done(false);
      });
      document.addEventListener("keydown", onKey);
      setTimeout(function () { try { cancelBtn.focus(); } catch (_) {} }, 10);
    });
  }

  async function copyText(text) {
    var value = String(text || "");
    if (!value) return false;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
        await navigator.clipboard.writeText(value);
        return true;
      }
    } catch (_) {}
    try {
      if (typeof document === "undefined" || !document.body) return false;
      var ta = document.createElement("textarea");
      ta.value = value;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      var copied = document.execCommand("copy");
      document.body.removeChild(ta);
      return Boolean(copied);
    } catch (_) {
      return false;
    }
  }

  function showRecoveryBanner(message, canReload) {
    if (typeof document === "undefined" || !document.body) return;
    var now = Date.now();
    if (now < bannerDismissedUntil || now - lastBannerAt < 6000) return;
    lastBannerAt = now;
    ensureStylesInjected();

    var box = document.getElementById("dgResilienceBanner");
    if (!box) {
      box = document.createElement("div");
      box.id = "dgResilienceBanner";
      box.className = "dg-resilience-banner";
      box.setAttribute("role", "alert");

      var msg = document.createElement("span");
      msg.className = "dg-resilience-banner__msg";

      var btns = document.createElement("div");
      btns.className = "dg-resilience-banner__actions";

      var reloadBtn = document.createElement("button");
      reloadBtn.type = "button";
      reloadBtn.className = "dg-resilience-banner__reload";
      reloadBtn.textContent = "Reload";
      reloadBtn.addEventListener("click", function () {
        try { root.location.reload(); } catch (_) {}
      });

      var closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "dg-resilience-banner__close";
      closeBtn.setAttribute("aria-label", "Dismiss notice");
      closeBtn.textContent = "×";
      closeBtn.addEventListener("click", function () {
        bannerDismissedUntil = Date.now() + 45000;
        box.style.display = "none";
      });

      btns.appendChild(reloadBtn);
      btns.appendChild(closeBtn);
      box.appendChild(msg);
      box.appendChild(btns);
      document.body.appendChild(box);
    }
    var msgEl = box.querySelector(".dg-resilience-banner__msg");
    var reloadEl = box.querySelector(".dg-resilience-banner__reload");
    if (msgEl) msgEl.textContent = message || "A temporary issue occurred. Your saved data is intact.";
    if (reloadEl) reloadEl.style.display = canReload === false ? "none" : "inline-flex";
    box.style.display = "flex";
  }

  function updateOfflineIndicator(isOnline) {
    if (typeof document === "undefined" || !document.body) return;
    ensureStylesInjected();
    var pill = document.getElementById("dgOfflinePill");
    clearTimeout(offlineTimer);
    if (!isOnline) {
      if (!pill) {
        pill = document.createElement("div");
        pill.id = "dgOfflinePill";
        pill.className = "dg-offline-pill";
        pill.setAttribute("role", "status");
        document.body.appendChild(pill);
      }
      pill.classList.remove("is-online");
      pill.textContent = "Offline · Showing saved device data";
      pill.style.display = "inline-flex";
    } else if (pill && pill.style.display !== "none") {
      pill.classList.add("is-online");
      pill.textContent = "Back online · Syncing";
      offlineTimer = setTimeout(function () {
        pill.style.display = "none";
      }, 2400);
    }
  }

  function shouldIgnoreGlobalError(msg, src) {
    var s = String(msg || "").toLowerCase();
    var source = String(src || "").toLowerCase();
    if (!s && !source) return true;
    if (s.indexOf("resizeobserver loop") >= 0) return true;
    if (s === "script error." && (!source || source.indexOf(root.location ? root.location.origin : "") < 0)) return true;
    if (source.indexOf("tradingview.com") >= 0 || source.indexOf("investing.com") >= 0 ||
        source.indexOf("googletagmanager") >= 0 || source.indexOf("gstatic.com") >= 0 ||
        source.indexOf("sentry-cdn.com") >= 0 || source.indexOf("fonts.googleapis.com") >= 0) {
      return true;
    }
    if (s.indexOf("aborterror") >= 0 || s.indexOf("the user aborted a request") >= 0) return true;
    return false;
  }

  function reportError(err, context) {
    var msg = friendlyError(err);
    try {
      if (root.Sentry && typeof root.Sentry.captureException === "function" && err) {
        root.Sentry.captureException(err, context ? { tags: { context: String(context) } } : undefined);
      }
    } catch (_) {}
    if (typeof console !== "undefined" && console.warn) {
      console.warn("DAGBO recovered" + (context ? " [" + context + "]" : "") + ":", extractMessage(err));
    }
    return msg;
  }

  function onAppResume(callback, options) {
    if (typeof callback !== "function" || typeof root.addEventListener !== "function") {
      return function () {};
    }
    var opts = options || {};
    var minGap = Number(opts.minIntervalMs) > 0 ? Number(opts.minIntervalMs) : 1500;
    var lastFired = 0;

    function fire(reason) {
      if (typeof document !== "undefined" && document.hidden && reason !== "online") return;
      var now = Date.now();
      if (now - lastFired < minGap) return;
      lastFired = now;
      try {
        callback(reason);
      } catch (err) {
        reportError(err, "resume:" + reason);
      }
    }

    function onVisibility() {
      if (typeof document !== "undefined" && !document.hidden) fire("visibility");
    }
    function onPageShow(ev) {
      if (ev && ev.persisted) fire("bfcache");
      else fire("pageshow");
    }
    function onOnline() {
      fire("online");
    }

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibility);
    }
    root.addEventListener("pageshow", onPageShow);
    root.addEventListener("online", onOnline);

    return function () {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibility);
      }
      root.removeEventListener("pageshow", onPageShow);
      root.removeEventListener("online", onOnline);
    };
  }

  function initGlobalGuards() {
    if (typeof root.addEventListener !== "function") return;
    root.addEventListener("error", function (ev) {
      var msg = (ev && ev.message) || extractMessage(ev && ev.error);
      var src = (ev && ev.filename) || "";
      if (shouldIgnoreGlobalError(msg, src)) return;
      var friendly = reportError((ev && ev.error) || msg, "window.error");
      showRecoveryBanner(friendly, true);
    });

    root.addEventListener("unhandledrejection", function (ev) {
      var reason = ev && ev.reason;
      var msg = extractMessage(reason);
      if (shouldIgnoreGlobalError(msg, "")) {
        if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
        return;
      }
      if (ev && typeof ev.preventDefault === "function") ev.preventDefault();
      var friendly = reportError(reason, "unhandledrejection");
      // Network/offline rejections show non-blocking toast instead of full warning banner
      if (/offline|unable to reach|timed out|cloud sync/i.test(friendly.toLowerCase())) {
        toast(friendly, "warn", 3400);
      } else {
        showRecoveryBanner(friendly, false);
      }
    });

    root.addEventListener("offline", function () { updateOfflineIndicator(false); });
    root.addEventListener("online", function () { updateOfflineIndicator(true); });

    if (typeof navigator !== "undefined" && navigator.onLine === false) {
      if (typeof document !== "undefined" && document.body) {
        updateOfflineIndicator(false);
      } else if (typeof document !== "undefined") {
        document.addEventListener("DOMContentLoaded", function () { updateOfflineIndicator(false); }, { once: true });
      }
    }
  }

  initGlobalGuards();

  root.DagboResilience = {
    friendlyError: friendlyError,
    reportError: reportError,
    safeFetch: safeFetch,
    safeJson: safeJson,
    fetchJson: fetchJson,
    safeChannel: safeChannel,
    onAppResume: onAppResume,
    toast: toast,
    confirm: confirmModal,
    copyText: copyText,
    showRecoveryBanner: showRecoveryBanner,
    safeStorage: {
      getItem: storageGet,
      setItem: storageSet,
      removeItem: storageRemove,
      getJson: getJson,
      setJson: setJson,
      pruneCaches: pruneCaches,
      getSession: sessionGet,
      setSession: sessionSet,
      removeSession: sessionRemove
    }
  };
})(typeof window !== "undefined" ? window : globalThis);
