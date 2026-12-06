(function () {
  "use strict";
  if (window.__DAGBO_SENTRY_BOOTSTRAPPED__) return;
  window.__DAGBO_SENTRY_BOOTSTRAPPED__ = true;

  var DSN = "https://26cd75b80bc02242934d749dc21f3cc4@o4512550570688512.ingest.us.sentry.io/4512551139082240";
  var SDK_URL = "https://browser.sentry-cdn.com/latest/bundle.min.js";
  var started = false;

  function initialize() {
    if (started || !window.Sentry || typeof window.Sentry.init !== "function") return;
    started = true;
    window.Sentry.init({
      dsn: DSN,
      environment: location.hostname === "dagboboss.vercel.app" ? "production" : "preview",
      sendDefaultPii: false,
      initialScope: {
        tags: {
          app: "dagboboss",
          page: location.pathname || "/"
        }
      }
    });
    window.__DAGBO_SENTRY_READY__ = true;

    if (new URLSearchParams(location.search).get("sentry_test") === "1") {
      try {
        throw new Error("DAGBOBOSS Sentry verification test");
      } catch (error) {
        window.Sentry.captureException(error, {
          tags: { verification: "manual-test" }
        });
      }
    }
  }

  if (window.Sentry && typeof window.Sentry.getClient === "function" && window.Sentry.getClient()) {
    window.__DAGBO_SENTRY_READY__ = true;
    return;
  }

  if (window.Sentry && typeof window.Sentry.init === "function") {
    initialize();
    return;
  }

  var sdk = document.createElement("script");
  sdk.src = SDK_URL;
  sdk.crossOrigin = "anonymous";
  sdk.async = true;
  sdk.onload = initialize;
  sdk.onerror = function () {
    window.__DAGBO_SENTRY_LOAD_ERROR__ = true;
    console.error("DAGBOBOSS error monitoring SDK could not be loaded.");
  };
  document.head.appendChild(sdk);
})();