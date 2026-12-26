const VERSION = "dagbo-v79";
const PRECACHE = ["./", "index.html", "boss1.html", "signals.html", "chart.html", "news.html", "ai.html", "journal.html", "alerts.html", "replay.html", "market-heatmap.html", "settings.html", "dagbo.css?v=70", "dagbo-resilience.js", "dagbo-app-control.js?v=79", "dagbo-topdown.js?v=70", "dagbo-dum-studio.js?v=72", "dagbo-dum-studio-ui.js?v=72", "strategy-profiles.js", "dagbo-confluence.js", "manifest.json", "icons/dagbo-orbit.svg", "pwa.js", "navigation.js", "navigation.js?v=79"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(VERSION)
      .then((cache) => Promise.allSettled(PRECACHE.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key.startsWith("dagbo-") && key !== VERSION).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

function fetchWithTimeout(request, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    fetch(request).then((res) => {
      clearTimeout(timer);
      resolve(res);
    }, (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  let url;
  try {
    url = new URL(event.request.url);
  } catch (_) {
    return;
  }
  if (url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;

  const isNavigate = event.request.mode === "navigate" || url.pathname.endsWith(".html") || url.pathname === "/";
  const isSw = url.pathname.endsWith("service-worker.js");
  if (isSw) return;

  if (!isNavigate) {
    // Stale-while-revalidate for static assets (CSS, JS, SVG, manifest)
    event.respondWith(
      caches.match(event.request).then((cached) => {
        const network = fetch(event.request).then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches.open(VERSION).then((cache) => cache.put(event.request, copy)).catch(() => {});
          }
          return response;
        }).catch(() => cached || Response.error());
        return cached || network;
      })
    );
    return;
  }

  // Network-first with 2.5s timeout for HTML navigations
  event.respondWith(
    fetchWithTimeout(event.request, 2500).then((response) => {
      if (response && response.ok) {
        const copy = response.clone();
        caches.open(VERSION).then((cache) => cache.put(event.request, copy)).catch(() => {});
      }
      return response;
    }).catch(() => caches.match(event.request).then((cached) => {
      if (cached) return cached;
      return caches.match("./index.html").then((home) => home || Response.error());
    }))
  );
});

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (error) {
    data = { body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || "DAGBO SIGNAL", {
      body: data.body || "You have a new trading alert.",
      tag: data.tag || "dagbo-alert",
      icon: "./icons/dagbo-orbit.svg",
      badge: "./icons/dagbo-orbit.svg",
      timestamp: Date.now(),
      data: { url: data.url || "./signals.html" },
      vibrate: [90, 45, 90],
      renotify: false,
      requireInteraction: false,
      silent: false,
      actions: [{ action: "open-signals", title: "View signal" }]
    })
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data && event.notification.data.url || "./signals.html", self.location.origin).href;
  event.waitUntil(
    clients.matchAll({ type: "window", includeUncontrolled: true }).then((windows) => {
      for (const client of windows) {
        if ("focus" in client) {
          client.navigate(target);
          return client.focus();
        }
      }
      return clients.openWindow(target);
    })
  );
});
