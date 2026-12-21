(function () {
  "use strict";
  var SW_URL = "./service-worker.js";
  var DEVICE_ID_KEY = "dagbo_device_id";
  var isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var registrationPromise = null;

  function getDeviceId() {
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

  function isStandalone() {
    return window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  }

  function notifState() {
    if (isIOS && !isStandalone()) return "needs-install";
    if (!("Notification" in window)) return "unsupported";
    return Notification.permission;
  }

  function swReadyWithTimeout(ms) {
    if (!("serviceWorker" in navigator) || !navigator.serviceWorker || !navigator.serviceWorker.ready) {
      return Promise.reject(new Error("Service workers are not available in this browser context"));
    }
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (settled) return;
        settled = true;
        reject(new Error("Push service took too long to initialize. Try reloading the page."));
      }, ms || 8000);
      Promise.resolve(navigator.serviceWorker.ready).then(function (reg) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(reg);
      }).catch(function (err) {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  function registerSW() {
    if (!("serviceWorker" in navigator) || !navigator.serviceWorker ||
        typeof navigator.serviceWorker.register !== "function" || !navigator.serviceWorker.ready) {
      return Promise.reject(new Error("Service workers are not available in this browser context"));
    }
    if (!registrationPromise) {
      registrationPromise = navigator.serviceWorker.register(SW_URL).then(function () {
        return swReadyWithTimeout(8000);
      }).catch(function (err) {
        registrationPromise = null;
        throw err;
      });
    }
    return registrationPromise;
  }

  function pwaFetchJson(url, opts, fallbackMsg) {
    var reqOpts = Object.assign({ timeoutMs: 12000, cache: "no-store" }, opts || {});
    if (window.DagboResilience && typeof window.DagboResilience.fetchJson === "function") {
      return window.DagboResilience.fetchJson(url, Object.assign(reqOpts, { fallbackError: fallbackMsg }));
    }
    var controller = typeof AbortController === "function" ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { try { controller.abort(); } catch (_) {} }, reqOpts.timeoutMs) : null;
    if (controller) reqOpts.signal = controller.signal;
    delete reqOpts.timeoutMs;
    return fetch(url, reqOpts).then(function (res) {
      return res.text().then(function (txt) {
        var trimmed = (txt || "").trim();
        if (trimmed.charAt(0) === "<" || /^<!doctype/i.test(trimmed)) {
          throw new Error(fallbackMsg || "Notification service temporarily unavailable.");
        }
        var data = {};
        if (trimmed) {
          try { data = JSON.parse(trimmed); } catch (_) {
            throw new Error(fallbackMsg || "Unexpected response from notification service.");
          }
        }
        if (!res.ok) throw new Error((data && data.error) || fallbackMsg || "Request failed.");
        return data;
      });
    }).finally(function () {
      if (timer) clearTimeout(timer);
    });
  }

  function readSettingsPairs() {
    try {
      var settings = window.DagboResilience && window.DagboResilience.safeStorage
        ? window.DagboResilience.safeStorage.getJson("dagbo_settings", {})
        : JSON.parse(localStorage.getItem("dagbo_settings") || "{}");
      return Array.isArray(settings && settings.pairs) ? settings.pairs : [];
    } catch (_) {
      return [];
    }
  }

  function urlBase64ToUint8Array(value) {
    var clean = String(value || "").trim().replace(/\s+/g, "");
    var padding = "=".repeat((4 - clean.length % 4) % 4);
    var raw = window.atob((clean + padding).replace(/-/g, "+").replace(/_/g, "/"));
    var result = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) result[i] = raw.charCodeAt(i);
    return result;
  }

  function sameBytes(a, b) {
    if (!a || !b || a.byteLength !== b.byteLength) return false;
    var x = new Uint8Array(a), y = new Uint8Array(b);
    for (var i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
    return true;
  }

  function subscribePush() {
    if (!("PushManager" in window)) return Promise.reject(new Error("Push notifications are not supported by this browser"));
    return pwaFetchJson("/api/push?action=public-key", {}, "Could not load push key")
      .then(function (data) {
        if (!data || !data.publicKey) throw new Error("Push public key is missing on the server");
        var applicationServerKey = urlBase64ToUint8Array(data.publicKey);
        if (applicationServerKey.length !== 65 || applicationServerKey[0] !== 4) {
          throw new Error("Server returned an invalid push key format (" + applicationServerKey.length + " bytes).");
        }
        return registerSW().then(function (reg) {
          return reg.pushManager.getSubscription().then(function (existing) {
            if (existing && existing.options && existing.options.applicationServerKey &&
                !sameBytes(existing.options.applicationServerKey, applicationServerKey)) {
              return existing.unsubscribe().catch(function () { return false; }).then(function () {
                return null;
              });
            }
            return existing;
          }).then(function (existing) {
            if (existing) return existing;
            return reg.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: applicationServerKey
            }).catch(function (subErr) {
              return reg.pushManager.getSubscription().then(function (stale) {
                if (!stale) throw subErr;
                return stale.unsubscribe().then(function () {
                  return reg.pushManager.subscribe({
                    userVisibleOnly: true,
                    applicationServerKey: applicationServerKey
                  });
                });
              });
            });
          });
        });
      })
      .then(function (subscription) {
        return pwaFetchJson("/api/push?action=subscribe", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(subscription)
        }, "Could not save subscription").then(function () {
          var pairs = readSettingsPairs();
          return pwaFetchJson("/api/push?action=sync-pairs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ subscription: subscription, pairs: pairs })
          }, "Could not sync your enabled markets with scheduled scanning").then(function () {
            if (window.DagboAppControl && typeof window.DagboAppControl.syncAlertsToBackend === "function") {
              window.DagboAppControl.syncAlertsToBackend(subscription).catch(function () {});
            }
            return subscription;
          });
        });
      });
  }

  function enableNotifications() {
    var state = notifState();
    if (state === "needs-install") return Promise.reject(new Error("Add DAGBO SIGNAL to your Home Screen first, then enable notifications."));
    if (state === "unsupported") return Promise.reject(new Error("This browser does not support notifications."));
    if (state === "denied") return Promise.reject(new Error("Notifications are blocked. Allow them in your browser settings."));
    var permission = state === "granted" ? Promise.resolve("granted") : Promise.resolve(Notification.requestPermission());
    return permission.then(function (result) {
      if (result !== "granted") throw new Error("Notification permission was not granted.");
      return subscribePush();
    }).then(function () {
      return { status: "granted", message: "Push notifications are enabled on this device." };
    });
  }

  function disableNotifications() {
    return registerSW().then(function (reg) {
      return reg.pushManager.getSubscription();
    }).then(function (subscription) {
      if (!subscription) return { status: "disabled" };
      return pwaFetchJson("/api/push?action=unsubscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: subscription.endpoint })
      }, "Could not remove notification subscription from server").then(function () {
        return subscription.unsubscribe();
      }).then(function () {
        return { status: "disabled" };
      });
    });
  }

  function sendTest() {
    return registerSW().then(function (reg) {
      return reg.pushManager.getSubscription();
    }).then(function (subscription) {
      if (!subscription) throw new Error("Enable notifications first.");
      return pwaFetchJson("/api/push?action=test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(subscription)
      }, "Test notification failed");
    });
  }

  function getStatus() {
    var permission = notifState();
    if (permission !== "granted") {
      return Promise.resolve({ enabled: false, permission: permission, message: permission === "denied" ? "Notifications are blocked in browser settings." : "Notifications are not enabled on this device." });
    }
    return subscribePush().then(function () {
      return { enabled: true, permission: permission, message: "This device is registered for push notifications." };
    }).catch(function (error) {
      var msg = window.DagboResilience ? window.DagboResilience.friendlyError(error, "Push subscription could not be verified.") : (error.message || "Push subscription could not be verified.");
      return { enabled: false, permission: permission, message: msg };
    });
  }

  function getSubscription() {
    return registerSW().then(function (reg) {
      return reg.pushManager.getSubscription();
    }).then(function (subscription) {
      if (!subscription) return null;
      var json = typeof subscription.toJSON === "function" ? subscription.toJSON() : subscription;
      // Keep the server-side recipient registry fresh for scheduled news and signal alerts.
      return pwaFetchJson("/api/push?action=subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(json)
      }, "Could not register this device for scheduled alerts").then(function () {
        var pairs = readSettingsPairs();
        return pwaFetchJson("/api/push?action=sync-pairs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ subscription: json, pairs: pairs })
        }, "Could not sync your enabled markets with scheduled scanning").then(function () {
          if (window.DagboAppControl && typeof window.DagboAppControl.syncAlertsToBackend === "function") {
            window.DagboAppControl.syncAlertsToBackend(json).catch(function () {});
          }
          return json;
        });
      });
    });
  }

  window.DagboPWA = {
    getDeviceId: getDeviceId,
    getSubscription: getSubscription,
    getStatus: getStatus,
    enableNotifications: enableNotifications,
    disableNotifications: disableNotifications,
    sendTest: sendTest,
    notifState: notifState
  };

  registerSW().catch(function () {});
})();
