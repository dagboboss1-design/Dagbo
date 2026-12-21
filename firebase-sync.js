(function (root) {
  "use strict";

  var FIREBASE_CDN_VERSION = "11.4.0";
  var OperationType = {
    CREATE: "create",
    UPDATE: "update",
    DELETE: "delete",
    LIST: "list",
    GET: "get",
    WRITE: "write"
  };

  var sdkPromise = null;
  var sdk = null;
  var auth = null;
  var db = null;
  var googleProvider = null;
  var authReady = false;
  var currentUser = null;
  var syncing = false;
  var lastSyncAt = null;
  var lastSyncMs = 0;
  var lastError = null;
  var lastErrorDisplay = null;
  var knownRemoteIds = {
    settings: false,
    journal: new Set(),
    drawings: new Set(),
    alerts: new Set(),
    outcomes: new Set(),
    conversations: new Set()
  };
  var syncTimers = Object.create(null);
  var pendingFlushers = Object.create(null);

  function friendlyFirebaseError(error, fallback) {
    if (root.DagboResilience && typeof root.DagboResilience.friendlyError === "function") {
      return root.DagboResilience.friendlyError(error, fallback || "Cloud sync is temporarily unavailable.");
    }
    var msg = error && error.message ? String(error.message) : String(error || "");
    if (!msg) return fallback || "Cloud sync is temporarily unavailable.";
    return msg;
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
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (e) {}
  }

  function emitState() {
    var detail = getState();
    try {
      window.dispatchEvent(new CustomEvent("dagbo:cloud-sync", { detail: detail }));
    } catch (e) {}
  }

  function getState() {
    return {
      ready: authReady,
      signedIn: !!currentUser,
      syncing: syncing,
      lastSyncAt: lastSyncAt,
      lastError: lastError,
      lastErrorDisplay: lastErrorDisplay || (lastError ? friendlyFirebaseError(lastError) : null),
      user: currentUser ? {
        uid: currentUser.uid,
        email: currentUser.email || null,
        displayName: currentUser.displayName || null,
        photoURL: currentUser.photoURL || null,
        emailVerified: !!currentUser.emailVerified
      } : null
    };
  }

  function sanitizeId(raw) {
    var clean = String(raw || "").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 96);
    return clean || ("id_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7));
  }

  function handleFirestoreError(error, operationType, path) {
    var u = auth ? auth.currentUser : null;
    var errInfo = {
      error: error instanceof Error ? error.message : String(error),
      operationType: operationType,
      path: path || null,
      authInfo: {
        userId: u ? u.uid : null,
        email: u ? u.email : null,
        emailVerified: u ? u.emailVerified : null,
        isAnonymous: u ? u.isAnonymous : null,
        tenantId: u ? u.tenantId : null,
        providerInfo: (u && Array.isArray(u.providerData)) ? u.providerData.map(function (p) {
          return { providerId: p.providerId, email: p.email };
        }) : []
      }
    };
    console.error("Firestore Error: ", JSON.stringify(errInfo));
    lastError = errInfo.error;
    lastErrorDisplay = friendlyFirebaseError(error, "Cloud sync encountered an issue. Your data remains saved on this device.");
    emitState();
    throw new Error(JSON.stringify(errInfo));
  }

  async function testConnection() {
    if (!sdk || !db) return;
    try {
      await sdk.firestore.getDocFromServer(sdk.firestore.doc(db, "test", "connection"));
    } catch (error) {
      var msg = error && error.message ? error.message : String(error);
      if (msg.indexOf("the client is offline") >= 0) {
        console.warn("Firebase connection offline check:", msg);
      }
    }
  }

  async function init() {
    if (sdkPromise) return sdkPromise;
    sdkPromise = (async function () {
      try {
        var cfg = root.DagboResilience && typeof root.DagboResilience.fetchJson === "function"
          ? await root.DagboResilience.fetchJson("/firebase-applet-config.json", { timeoutMs: 10000, fallbackError: "Cloud sync configuration unavailable." })
          : await fetch("/firebase-applet-config.json", { cache: "no-store" }).then(function (r) {
              if (!r.ok) throw new Error("Firebase config unavailable");
              return r.json();
            });
        var base = "https://www.gstatic.com/firebasejs/" + FIREBASE_CDN_VERSION + "/";
        var mods = await Promise.all([
          import(base + "firebase-app.js"),
          import(base + "firebase-auth.js"),
          import(base + "firebase-firestore.js")
        ]);
        sdk = { app: mods[0], auth: mods[1], firestore: mods[2] };

        var fbApp = sdk.app.getApps().length ? sdk.app.getApp() : sdk.app.initializeApp(cfg);
        auth = sdk.auth.getAuth(fbApp);
        db = sdk.firestore.getFirestore(fbApp, cfg.firestoreDatabaseId);
        googleProvider = new sdk.auth.GoogleAuthProvider();

        try {
          testConnection();
        } catch (_) {}

        sdk.auth.onAuthStateChanged(auth, function (user) {
          currentUser = user || null;
          authReady = true;
          lastError = null;
          lastErrorDisplay = null;
          if (!currentUser) {
            knownRemoteIds = {
              settings: false,
              journal: new Set(),
              drawings: new Set(),
              alerts: new Set(),
              outcomes: new Set(),
              conversations: new Set()
            };
          }
          emitState();
          if (currentUser && currentUser.emailVerified) {
            syncAll().catch(function (err) {
              var msg = friendlyFirebaseError(err);
              if (msg.indexOf("offline") >= 0 || msg.indexOf("unavailable") >= 0) {
                console.info("DAGBO cloud sync operating in offline mode:", msg);
              } else {
                console.warn("DAGBO initial cloud sync warning:", msg);
              }
            });
          }
        });
        return getState();
      } catch (err) {
        authReady = true;
        lastError = err && err.message ? err.message : "Firebase unavailable";
        lastErrorDisplay = friendlyFirebaseError(err, "Cloud sync is unavailable right now. Local storage remains active.");
        sdkPromise = null;
        emitState();
        return getState();
      }
    })();
    return sdkPromise;
  }

  async function ensureUserProfile() {
    if (!currentUser || !currentUser.uid || !currentUser.emailVerified) return null;
    var uid = currentUser.uid;
    var path = "users/" + uid;
    var ref = sdk.firestore.doc(db, "users", uid);
    try {
      var snap = await sdk.firestore.getDoc(ref);
      var base = {
        displayName: String(currentUser.displayName || "").slice(0, 120),
        email: String(currentUser.email || "").slice(0, 254),
        photoURL: String(currentUser.photoURL || "").slice(0, 1000),
        updatedAt: sdk.firestore.serverTimestamp()
      };
      if (!snap.exists()) {
        await sdk.firestore.setDoc(ref, Object.assign({ uid: uid, createdAt: sdk.firestore.serverTimestamp() }, base));
      } else {
        await sdk.firestore.updateDoc(ref, base);
      }
      return uid;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  function normalizeWaPhoneCloud(raw) {
    if (raw == null) return "";
    var cleaned = String(raw).trim().replace(/^whatsapp:/i, "").replace(/[\s\-().]/g, "");
    if (!cleaned) return "";
    if (cleaned.indexOf("00") === 0) cleaned = "+" + cleaned.slice(2);
    if (/^[1-9]\d{6,14}$/.test(cleaned)) cleaned = "+" + cleaned;
    return /^\+[1-9][0-9]{6,14}$/.test(cleaned) ? cleaned.slice(0, 20) : "";
  }

  function sanitizeSettingsForCloud(raw, uid) {
    var s = raw && typeof raw === "object" ? raw : {};
    var pairs = Array.isArray(s.pairs) ? s.pairs.slice(0, 40).map(function (p) { return String(p).slice(0, 16); }) : ["XAUUSD", "EURUSD", "GBPUSD", "US30", "BTCUSD"];
    var waPhone = normalizeWaPhoneCloud(s.whatsappPhone);
    return {
      userId: uid,
      name: String(s.name || "Oga Emma").slice(0, 80),
      accountSize: Math.max(0, Math.min(1000000000, Number(s.accountSize) || 100)),
      risk: Math.max(0.1, Math.min(100, Number(s.risk) || 1)),
      maxDailyLossPct: Math.max(0.5, Math.min(100, Number(s.maxDailyLossPct) || 3)),
      maxOpenTrades: Math.max(1, Math.min(100, Math.round(Number(s.maxOpenTrades) || 5))),
      currencyDisplay: s.currencyDisplay === "NGN" ? "NGN" : "USD",
      defaultPair: String(s.defaultPair || "XAUUSD").slice(0, 16),
      pairs: pairs,
      theme: s.theme === "light" ? "light" : "dark",
      language: String(s.language || "en").slice(0, 16),
      sound: s.sound === true,
      autoRead: s.autoRead === true,
      dumTheme: String(s.dumTheme || "midnight").slice(0, 24),
      dumVoice: String(s.dumVoice || "standard").slice(0, 24),
      dumVoiceSpeed: Math.max(0.5, Math.min(2, Number(s.dumVoiceSpeed) || 1)),
      dumVoicePitch: Math.max(0.5, Math.min(2, Number(s.dumVoicePitch) || 1)),
      dumFontSize: Math.max(10, Math.min(28, Number(s.dumFontSize) || 16)),
      dumMemory: String(s.dumMemory || "").slice(0, 2000),
      whatsappPhone: waPhone,
      whatsappEnabled: typeof s.whatsappEnabled === "boolean" ? s.whatsappEnabled : false,
      whatsappSignalAlerts: s.whatsappSignalAlerts !== false,
      whatsappPriceAlerts: s.whatsappPriceAlerts !== false,
      whatsappNewsAlerts: s.whatsappNewsAlerts !== false
    };
  }

  async function syncSettings() {
    if (!currentUser || !currentUser.emailVerified) return;
    var uid = currentUser.uid;
    var path = "users/" + uid + "/settings/preferences";
    var ref = sdk.firestore.doc(db, "users", uid, "settings", "preferences");
    var local = readJson("dagbo_settings", {}) || {};
    var snap;
    try {
      snap = await sdk.firestore.getDoc(ref);
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, path);
    }
    var payload = sanitizeSettingsForCloud(local, uid);
    if (!snap.exists()) {
      try {
        await sdk.firestore.setDoc(ref, Object.assign({}, payload, {
          createdAt: sdk.firestore.serverTimestamp(),
          updatedAt: sdk.firestore.serverTimestamp()
        }));
        knownRemoteIds.settings = true;
      } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
      }
    } else {
      knownRemoteIds.settings = true;
      var remote = snap.data() || {};
      var merged = Object.assign({}, local, {
        name: remote.name != null ? remote.name : local.name,
        accountSize: remote.accountSize != null ? remote.accountSize : local.accountSize,
        risk: remote.risk != null ? remote.risk : local.risk,
        maxDailyLossPct: remote.maxDailyLossPct != null ? remote.maxDailyLossPct : local.maxDailyLossPct,
        maxOpenTrades: remote.maxOpenTrades != null ? remote.maxOpenTrades : local.maxOpenTrades,
        currencyDisplay: remote.currencyDisplay || local.currencyDisplay,
        defaultPair: remote.defaultPair || local.defaultPair,
        pairs: Array.isArray(remote.pairs) && remote.pairs.length ? remote.pairs : local.pairs,
        theme: remote.theme || local.theme,
        language: remote.language || local.language,
        sound: typeof remote.sound === "boolean" ? remote.sound : local.sound,
        autoRead: typeof remote.autoRead === "boolean" ? remote.autoRead : local.autoRead,
        dumTheme: remote.dumTheme || local.dumTheme,
        dumVoice: remote.dumVoice || local.dumVoice,
        dumVoiceSpeed: remote.dumVoiceSpeed != null ? remote.dumVoiceSpeed : local.dumVoiceSpeed,
        dumVoicePitch: remote.dumVoicePitch != null ? remote.dumVoicePitch : local.dumVoicePitch,
        dumFontSize: remote.dumFontSize != null ? remote.dumFontSize : local.dumFontSize,
        dumMemory: remote.dumMemory != null ? remote.dumMemory : local.dumMemory,
        whatsappPhone: remote.whatsappPhone !== undefined ? remote.whatsappPhone : local.whatsappPhone,
        whatsappEnabled: typeof remote.whatsappEnabled === "boolean" ? remote.whatsappEnabled : local.whatsappEnabled,
        whatsappSignalAlerts: typeof remote.whatsappSignalAlerts === "boolean" ? remote.whatsappSignalAlerts : local.whatsappSignalAlerts,
        whatsappPriceAlerts: typeof remote.whatsappPriceAlerts === "boolean" ? remote.whatsappPriceAlerts : local.whatsappPriceAlerts,
        whatsappNewsAlerts: typeof remote.whatsappNewsAlerts === "boolean" ? remote.whatsappNewsAlerts : local.whatsappNewsAlerts
      });
      writeJson("dagbo_settings", merged);
      try {
        document.documentElement.setAttribute("data-theme", merged.theme === "light" ? "light" : "dark");
        window.dispatchEvent(new Event("dagbo:settings-changed"));
      } catch (e) {}
    }
  }

  async function pushSettings() {
    if (!currentUser || !currentUser.emailVerified || !sdk) return;
    await ensureUserProfile();
    var uid = currentUser.uid;
    var path = "users/" + uid + "/settings/preferences";
    var ref = sdk.firestore.doc(db, "users", uid, "settings", "preferences");
    var payload = sanitizeSettingsForCloud(readJson("dagbo_settings", {}) || {}, uid);
    try {
      if (!knownRemoteIds.settings) {
        var snap = await sdk.firestore.getDoc(ref);
        knownRemoteIds.settings = snap.exists();
      }
      if (!knownRemoteIds.settings) {
        await sdk.firestore.setDoc(ref, Object.assign({}, payload, {
          createdAt: sdk.firestore.serverTimestamp(),
          updatedAt: sdk.firestore.serverTimestamp()
        }));
        knownRemoteIds.settings = true;
      } else {
        var upd = Object.assign({}, payload, { updatedAt: sdk.firestore.serverTimestamp() });
        delete upd.userId;
        await sdk.firestore.updateDoc(ref, upd);
      }
      lastSyncAt = new Date().toISOString();
      emitState();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  function buildJournalDoc(trade, uid, id) {
    return {
      id: id,
      userId: uid,
      pair: String(trade.pair || "XAUUSD").slice(0, 32),
      direction: trade.direction === "SELL" ? "SELL" : "BUY",
      result: ["OPEN", "WIN", "LOSS", "BREAKEVEN"].indexOf(String(trade.result || "OPEN")) >= 0 ? String(trade.result) : "OPEN",
      entry: Number.isFinite(Number(trade.entry)) ? Number(trade.entry) : 0,
      stopLoss: Number.isFinite(Number(trade.stopLoss)) ? Number(trade.stopLoss) : 0,
      takeProfit: Number.isFinite(Number(trade.takeProfit)) ? Number(trade.takeProfit) : 0,
      lotSize: Math.max(0.001, Number(trade.lotSize) || 0.01),
      riskAmount: Math.max(0, Number(trade.riskAmount) || 0),
      pnl: Number.isFinite(Number(trade.pnl)) ? Number(trade.pnl) : 0,
      rMultiple: Number.isFinite(Number(trade.rMultiple)) ? Number(trade.rMultiple) : 0,
      exit: Number.isFinite(Number(trade.exit)) ? Number(trade.exit) : null,
      closeReason: trade.closeReason ? String(trade.closeReason).slice(0, 40) : null,
      strategy: String(trade.strategy || "").slice(0, 120),
      timeframe: String(trade.timeframe || "").slice(0, 24),
      notes: String(trade.notes || "").slice(0, 2000),
      dateOpened: String(trade.dateOpened || new Date().toISOString()).slice(0, 64),
      dateClosed: trade.dateClosed ? String(trade.dateClosed).slice(0, 64) : null
    };
  }

  async function syncCollection(colName, localKey, maxDocs, mapperToCloud, mapperToLocal) {
    if (!currentUser || !currentUser.emailVerified || !sdk) return;
    var uid = currentUser.uid;
    var path = "users/" + uid + "/" + colName;
    var colRef = sdk.firestore.collection(db, "users", uid, colName);
    var q = sdk.firestore.query(colRef, sdk.firestore.where("userId", "==", uid), sdk.firestore.limit(maxDocs));
    var snap;
    try {
      snap = await sdk.firestore.getDocs(q);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }

    var remoteMap = new Map();
    var knownSet = knownRemoteIds[colName === "signalOutcomes" ? "outcomes" : colName];
    snap.forEach(function (docSnap) {
      var data = docSnap.data();
      remoteMap.set(docSnap.id, data);
      if (knownSet) knownSet.add(docSnap.id);
    });

    var localList = readJson(localKey, []);
    if (!Array.isArray(localList)) localList = [];

    var mergedMap = new Map();
    remoteMap.forEach(function (remoteData, docId) {
      mergedMap.set(docId, mapperToLocal(remoteData, docId));
    });

    for (var i = 0; i < localList.length; i++) {
      var item = localList[i];
      if (!item) continue;
      var id = sanitizeId(item.id);
      item.id = id;
      if (!remoteMap.has(id)) {
        var cloudPayload = mapperToCloud(item, uid, id);
        if (cloudPayload) {
          try {
            await sdk.firestore.setDoc(sdk.firestore.doc(db, "users", uid, colName, id), Object.assign({}, cloudPayload, {
              createdAt: sdk.firestore.serverTimestamp(),
              updatedAt: sdk.firestore.serverTimestamp()
            }));
            if (knownSet) knownSet.add(id);
          } catch (error) {
            handleFirestoreError(error, OperationType.CREATE, path + "/" + id);
          }
        }
        mergedMap.set(id, item);
      } else {
        var merged = mapperToLocal(remoteMap.get(id), id, item);
        mergedMap.set(id, merged);
      }
    }

    var nextList = Array.from(mergedMap.values());
    writeJson(localKey, nextList);
    return nextList;
  }

  async function upsertDoc(colName, idRaw, payload, mutableKeys) {
    if (!currentUser || !currentUser.emailVerified || !sdk) return;
    await ensureUserProfile();
    var uid = currentUser.uid;
    var id = sanitizeId(idRaw);
    var path = "users/" + uid + "/" + colName + "/" + id;
    var ref = sdk.firestore.doc(db, "users", uid, colName, id);
    var knownKey = colName === "signalOutcomes" ? "outcomes" : colName;
    var knownSet = knownRemoteIds[knownKey];
    try {
      var exists = knownSet && knownSet.has(id);
      if (!exists) {
        var snap = await sdk.firestore.getDoc(ref);
        exists = snap.exists();
        if (exists && knownSet) knownSet.add(id);
      }
      if (!exists) {
        await sdk.firestore.setDoc(ref, Object.assign({}, payload, {
          id: id,
          userId: uid,
          createdAt: sdk.firestore.serverTimestamp(),
          updatedAt: sdk.firestore.serverTimestamp()
        }));
        if (knownSet) knownSet.add(id);
      } else {
        var upd = { updatedAt: sdk.firestore.serverTimestamp() };
        mutableKeys.forEach(function (k) {
          if (Object.prototype.hasOwnProperty.call(payload, k)) upd[k] = payload[k];
        });
        await sdk.firestore.updateDoc(ref, upd);
      }
      lastSyncAt = new Date().toISOString();
      emitState();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, path);
    }
  }

  async function removeDoc(colName, idRaw) {
    if (!currentUser || !currentUser.emailVerified || !sdk) return;
    var uid = currentUser.uid;
    var id = sanitizeId(idRaw);
    var path = "users/" + uid + "/" + colName + "/" + id;
    try {
      await sdk.firestore.deleteDoc(sdk.firestore.doc(db, "users", uid, colName, id));
      var knownKey = colName === "signalOutcomes" ? "outcomes" : colName;
      if (knownRemoteIds[knownKey]) knownRemoteIds[knownKey].delete(id);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, path);
    }
  }

  async function syncConversations() {
    if (!currentUser || !currentUser.emailVerified || !sdk) return;
    var uid = currentUser.uid;
    var path = "users/" + uid + "/conversations";
    var colRef = sdk.firestore.collection(db, "users", uid, "conversations");
    var q = sdk.firestore.query(colRef, sdk.firestore.where("userId", "==", uid), sdk.firestore.limit(25));
    var snap;
    try {
      snap = await sdk.firestore.getDocs(q);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, path);
    }

    var stored = readJson("dagbo_dum_conversations_v2", { activeId: null, list: [] }) || { activeId: null, list: [] };
    var localList = Array.isArray(stored.list) ? stored.list : [];
    var localById = new Map();
    localList.forEach(function (c) { if (c && c.id) localById.set(c.id, c); });

    var remoteById = new Map();
    snap.forEach(function (d) {
      knownRemoteIds.conversations.add(d.id);
      remoteById.set(d.id, d.data());
    });

    var merged = [];
    remoteById.forEach(function (r, id) {
      var loc = localById.get(id);
      if (loc && Number(loc.updatedAt || 0) > Number(r.clientUpdatedAt || 0)) {
        merged.push(loc);
      } else {
        var locImgs = new Map();
        if (loc && Array.isArray(loc.messages)) {
          loc.messages.forEach(function (m) { if (m && m.id && m.imageUrl) locImgs.set(m.id, m.imageUrl); });
        }
        var msgs = Array.isArray(r.messages) ? r.messages.map(function (m) {
          return Object.assign({}, m, { imageUrl: locImgs.get(m.id) || null });
        }) : [];
        merged.push({
          id: id,
          title: r.title || "Conversation",
          pairs: Array.isArray(r.pairs) ? r.pairs : [],
          timeframes: Array.isArray(r.timeframes) ? r.timeframes : [],
          updatedAt: Number(r.clientUpdatedAt) || Date.now(),
          messages: msgs
        });
      }
    });

    localList.forEach(function (loc) {
      if (loc && loc.id && !remoteById.has(loc.id)) {
        merged.push(loc);
      }
    });

    merged.sort(function (a, b) { return Number(b.updatedAt || 0) - Number(a.updatedAt || 0); });
    writeJson("dagbo_dum_conversations_v2", {
      activeId: stored.activeId || (merged[0] && merged[0].id) || null,
      list: merged.slice(0, 40)
    });
  }

  async function pushConversations() {
    if (!currentUser || !currentUser.emailVerified || !sdk) return;
    await ensureUserProfile();
    var uid = currentUser.uid;
    var stored = readJson("dagbo_dum_conversations_v2", { list: [] }) || { list: [] };
    var list = Array.isArray(stored.list) ? stored.list.slice(0, 12) : [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c || !c.id) continue;
      var id = sanitizeId(c.id);
      var msgs = (Array.isArray(c.messages) ? c.messages.slice(-80) : []).map(function (m) {
        return {
          id: String(m.id || "").slice(0, 80),
          role: m.role === "me" ? "me" : "ai",
          text: String(m.text || "").slice(0, 4000),
          imageAlt: m.imageAlt ? String(m.imageAlt).slice(0, 120) : "",
          ts: Number(m.ts) || Date.now()
        };
      });
      await upsertDoc("conversations", id, {
        title: String(c.title || "Conversation").slice(0, 120),
        pairs: Array.isArray(c.pairs) ? c.pairs.slice(0, 10).map(function (x) { return String(x).slice(0, 16); }) : [],
        timeframes: Array.isArray(c.timeframes) ? c.timeframes.slice(0, 10).map(function (x) { return String(x).slice(0, 16); }) : [],
        messages: msgs,
        clientUpdatedAt: Number(c.updatedAt) || Date.now()
      }, ["title", "pairs", "timeframes", "messages", "clientUpdatedAt"]);
    }
  }

  async function syncAll() {
    await init();
    if (!currentUser || !currentUser.emailVerified || syncing) return getState();
    syncing = true;
    lastError = null;
    emitState();
    try {
      await ensureUserProfile();
      await syncSettings();
      await syncCollection(
        "journal",
        "dagbo_journal",
        120,
        buildJournalDoc,
        function (r, id) {
          return {
            id: id,
            pair: r.pair,
            direction: r.direction,
            result: r.result,
            entry: r.entry,
            stopLoss: r.stopLoss,
            takeProfit: r.takeProfit,
            lotSize: r.lotSize,
            riskAmount: r.riskAmount,
            pnl: r.pnl,
            rMultiple: r.rMultiple,
            exit: r.exit,
            closeReason: r.closeReason,
            strategy: r.strategy,
            timeframe: r.timeframe,
            notes: r.notes,
            dateOpened: r.dateOpened,
            dateClosed: r.dateClosed
          };
        }
      );
      await syncCollection(
        "drawings",
        "dagbo_chart_drawings",
        60,
        function (d, uid, id) {
          return {
            id: id,
            userId: uid,
            pair: String(d.pair || "XAUUSD").slice(0, 32),
            timeframe: String(d.timeframe || "15m").slice(0, 16),
            type: String(d.type || "hline").slice(0, 32),
            price: Number.isFinite(Number(d.price)) ? Number(d.price) : null,
            high: Number.isFinite(Number(d.high)) ? Number(d.high) : null,
            low: Number.isFinite(Number(d.low)) ? Number(d.low) : null,
            label: String(d.label || "").slice(0, 120),
            color: String(d.color || "").slice(0, 32),
            source: String(d.source || "").slice(0, 40)
          };
        },
        function (r, id) {
          return {
            id: id,
            pair: r.pair,
            timeframe: r.timeframe,
            type: r.type,
            price: r.price,
            high: r.high,
            low: r.low,
            label: r.label,
            color: r.color,
            source: r.source
          };
        }
      );
      await syncCollection(
        "alerts",
        "dagbo_price_alerts",
        60,
        function (a, uid, id) {
          return {
            id: id,
            userId: uid,
            pair: String(a.pair || "XAUUSD").slice(0, 32),
            condition: a.condition === "BELOW" ? "BELOW" : "ABOVE",
            targetPrice: Math.max(0.000001, Number(a.targetPrice) || 1),
            note: String(a.note || "").slice(0, 240),
            status: ["ACTIVE", "TRIGGERED", "PAUSED"].indexOf(a.status) >= 0 ? a.status : "ACTIVE",
            triggeredPrice: Number.isFinite(Number(a.triggeredPrice)) ? Number(a.triggeredPrice) : null,
            triggeredAt: a.triggeredAt ? String(a.triggeredAt).slice(0, 64) : null
          };
        },
        function (r, id) {
          return {
            id: id,
            pair: r.pair,
            condition: r.condition,
            targetPrice: r.targetPrice,
            note: r.note,
            status: r.status,
            triggeredPrice: r.triggeredPrice,
            triggeredAt: r.triggeredAt,
            createdAt: r.triggeredAt || new Date().toISOString()
          };
        }
      );
      await syncCollection(
        "signalOutcomes",
        "dagbo_signal_outcomes",
        100,
        function (o, uid, id) {
          return {
            id: id,
            userId: uid,
            pair: String(o.pair || "XAUUSD").slice(0, 32),
            timeframe: String(o.timeframe || "15m").slice(0, 24),
            profile: String(o.profile || "Day Trading").slice(0, 64),
            direction: o.direction === "SELL" ? "SELL" : "BUY",
            entry: Math.max(0.000001, Number(o.entry) || 1),
            sl: Math.max(0.000001, Number(o.sl) || 1),
            tp1: Math.max(0.000001, Number(o.tp1) || 1),
            tp2: Number.isFinite(Number(o.tp2)) && Number(o.tp2) > 0 ? Number(o.tp2) : null,
            confidence: Math.max(0, Math.min(100, Number(o.confidence) || 0)),
            status: ["ACTIVE", "TP1_HIT", "TP2_HIT", "SL_HIT", "EXPIRED"].indexOf(o.status) >= 0 ? o.status : "ACTIVE",
            hitPrice: Number.isFinite(Number(o.hitPrice)) ? Number(o.hitPrice) : null,
            hitAt: o.hitAt ? String(o.hitAt).slice(0, 64) : null
          };
        },
        function (r, id) {
          return {
            id: id,
            pair: r.pair,
            timeframe: r.timeframe,
            profile: r.profile,
            direction: r.direction,
            entry: r.entry,
            sl: r.sl,
            tp1: r.tp1,
            tp2: r.tp2,
            confidence: r.confidence,
            status: r.status,
            hitPrice: r.hitPrice,
            hitAt: r.hitAt
          };
        }
      );
      await syncConversations();
      lastSyncAt = new Date().toISOString();
      lastSyncMs = Date.now();
      lastError = null;
      lastErrorDisplay = null;
    } finally {
      syncing = false;
      emitState();
    }
    return getState();
  }

  async function signInWithGoogle() {
    await init();
    if (!sdk || !auth || !googleProvider) {
      throw new Error("Cloud sign-in is not ready. Check your internet connection and try again.");
    }
    try {
      var result = await sdk.auth.signInWithPopup(auth, googleProvider);
      currentUser = result && result.user ? result.user : auth.currentUser;
      lastError = null;
      lastErrorDisplay = null;
      emitState();
      if (currentUser && currentUser.emailVerified) {
        await syncAll();
      }
      return getState();
    } catch (err) {
      var msg = friendlyFirebaseError(err, "Google sign-in could not be completed. Please try again.");
      lastError = err && err.message ? err.message : msg;
      lastErrorDisplay = msg;
      emitState();
      var friendlyErr = new Error(msg);
      friendlyErr.code = err && err.code ? err.code : undefined;
      friendlyErr.userMessage = msg;
      throw friendlyErr;
    }
  }

  async function signOut() {
    await init();
    if (!sdk || !auth) return;
    await sdk.auth.signOut(auth);
    currentUser = null;
    lastError = null;
    lastErrorDisplay = null;
    emitState();
  }

  function flushPendingSyncs() {
    if (!currentUser || !currentUser.emailVerified) return;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return;
    Object.keys(pendingFlushers).forEach(function (name) {
      var fn = pendingFlushers[name];
      if (!fn) return;
      clearTimeout(syncTimers[name]);
      delete pendingFlushers[name];
      Promise.resolve(fn()).catch(function () {
        pendingFlushers[name] = fn;
      });
    });
  }

  function queue(name, fn, delayMs) {
    if (!currentUser || !currentUser.emailVerified) return;
    pendingFlushers[name] = fn;
    clearTimeout(syncTimers[name]);
    syncTimers[name] = setTimeout(function () {
      delete pendingFlushers[name];
      fn().catch(function (err) {
        pendingFlushers[name] = fn;
        console.warn("DAGBO cloud sync (" + name + ") skipped:", friendlyFirebaseError(err));
      });
    }, delayMs || 1200);
  }

  function syncJournalEntry(trade) {
    if (!currentUser || !currentUser.emailVerified || !trade || !trade.id) return;
    var uid = currentUser.uid;
    var id = sanitizeId(trade.id);
    upsertDoc("journal", id, buildJournalDoc(trade, uid, id), [
      "pair", "direction", "result", "entry", "stopLoss", "takeProfit",
      "lotSize", "riskAmount", "pnl", "rMultiple", "strategy", "timeframe",
      "notes", "dateClosed", "exit", "closeReason"
    ]).catch(function () {});
  }

  function syncPriceAlert(alertObj) {
    if (!currentUser || !currentUser.emailVerified || !alertObj || !alertObj.id) return;
    var id = sanitizeId(alertObj.id);
    upsertDoc("alerts", id, {
      pair: String(alertObj.pair || "XAUUSD").slice(0, 32),
      condition: alertObj.condition === "BELOW" ? "BELOW" : "ABOVE",
      targetPrice: Math.max(0.000001, Number(alertObj.targetPrice) || 1),
      note: String(alertObj.note || "").slice(0, 240),
      status: ["ACTIVE", "TRIGGERED", "PAUSED"].indexOf(alertObj.status) >= 0 ? alertObj.status : "ACTIVE",
      triggeredPrice: Number.isFinite(Number(alertObj.triggeredPrice)) ? Number(alertObj.triggeredPrice) : null,
      triggeredAt: alertObj.triggeredAt ? String(alertObj.triggeredAt).slice(0, 64) : null
    }, ["condition", "targetPrice", "note", "status", "triggeredPrice", "triggeredAt"]).catch(function () {});
  }

  function syncSignalOutcome(outcomeObj) {
    if (!currentUser || !currentUser.emailVerified || !outcomeObj || !outcomeObj.id) return;
    var id = sanitizeId(outcomeObj.id);
    upsertDoc("signalOutcomes", id, {
      pair: String(outcomeObj.pair || "XAUUSD").slice(0, 32),
      timeframe: String(outcomeObj.timeframe || "15m").slice(0, 24),
      profile: String(outcomeObj.profile || "Day Trading").slice(0, 64),
      direction: outcomeObj.direction === "SELL" ? "SELL" : "BUY",
      entry: Math.max(0.000001, Number(outcomeObj.entry) || 1),
      sl: Math.max(0.000001, Number(outcomeObj.sl) || 1),
      tp1: Math.max(0.000001, Number(outcomeObj.tp1) || 1),
      tp2: Number.isFinite(Number(outcomeObj.tp2)) && Number(outcomeObj.tp2) > 0 ? Number(outcomeObj.tp2) : null,
      confidence: Math.max(0, Math.min(100, Number(outcomeObj.confidence) || 0)),
      status: ["ACTIVE", "TP1_HIT", "TP2_HIT", "SL_HIT", "EXPIRED"].indexOf(outcomeObj.status) >= 0 ? outcomeObj.status : "ACTIVE",
      hitPrice: Number.isFinite(Number(outcomeObj.hitPrice)) ? Number(outcomeObj.hitPrice) : null,
      hitAt: outcomeObj.hitAt ? String(outcomeObj.hitAt).slice(0, 64) : null
    }, ["status", "hitPrice", "hitAt"]).catch(function () {});
  }

  if (typeof window !== "undefined") {
    window.addEventListener("dagbo:settings-changed", function () {
      queue("settings", pushSettings, 1400);
    });
    window.addEventListener("dagbo:conversations-changed", function () {
      queue("conversations", pushConversations, 2200);
    });
    window.addEventListener("dagbo:app-control", function (ev) {
      var evName = ev && ev.detail && ev.detail.event;
      if (evName === "addDrawing" || evName === "removeDrawing" || evName === "clearDrawings" || evName === "applySetupToChart") {
        queue("drawings", function () {
          var list = readJson("dagbo_chart_drawings", []);
          if (!Array.isArray(list) || !currentUser) return Promise.resolve();
          return Promise.all(list.slice(-30).map(function (d) {
            return upsertDoc("drawings", sanitizeId(d.id), {
              pair: String(d.pair || "XAUUSD").slice(0, 32),
              timeframe: String(d.timeframe || "15m").slice(0, 16),
              type: String(d.type || "hline").slice(0, 32),
              price: Number.isFinite(Number(d.price)) ? Number(d.price) : null,
              high: Number.isFinite(Number(d.high)) ? Number(d.high) : null,
              low: Number.isFinite(Number(d.low)) ? Number(d.low) : null,
              label: String(d.label || "").slice(0, 120),
              color: String(d.color || "").slice(0, 32),
              source: String(d.source || "").slice(0, 40)
            }, ["pair", "timeframe", "type", "price", "high", "low", "label", "color", "source"]);
          }));
        }, 1600);
      }
    });

    // Flush queued changes before mobile OS suspends tab, and resync when returning
    window.addEventListener("pagehide", function () {
      flushPendingSyncs();
    });
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        flushPendingSyncs();
      } else if (currentUser && currentUser.emailVerified) {
        flushPendingSyncs();
        if (Date.now() - lastSyncMs > 90000) {
          syncAll().catch(function () {});
        }
      }
    });
    window.addEventListener("online", function () {
      flushPendingSyncs();
      if (currentUser && currentUser.emailVerified && Date.now() - lastSyncMs > 25000) {
        syncAll().catch(function () {});
      }
    });
    window.addEventListener("pageshow", function (ev) {
      if (ev && ev.persisted && currentUser && currentUser.emailVerified) {
        flushPendingSyncs();
        if (Date.now() - lastSyncMs > 45000) {
          syncAll().catch(function () {});
        }
      }
    });

    var scheduleInit = function () {
      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(function () { init(); }, { timeout: 2500 });
      } else {
        setTimeout(function () { init(); }, 1000);
      }
    };
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", scheduleInit, { once: true });
    } else {
      scheduleInit();
    }
  }

  root.DagboCloud = {
    init: init,
    getState: getState,
    signInWithGoogle: signInWithGoogle,
    signOut: signOut,
    syncAll: syncAll,
    pushSettings: pushSettings,
    pushConversations: pushConversations,
    syncJournalEntry: syncJournalEntry,
    syncPriceAlert: syncPriceAlert,
    syncSignalOutcome: syncSignalOutcome,
    deleteAlert: function (id) { return removeDoc("alerts", id); },
    deleteOutcome: function (id) { return removeDoc("signalOutcomes", id); },
    OperationType: OperationType,
    handleFirestoreError: handleFirestoreError
  };
})(window);
