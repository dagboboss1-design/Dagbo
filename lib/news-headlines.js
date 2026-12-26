"use strict";

const { analyzeHeadline } = require("./news-spike-intelligence");
const { formatLagosTime } = require("./macro-countdowns");

const FEEDS = [
  {
    id: "forexlive",
    name: "ForexLive",
    url: "https://www.forexlive.com/feed/",
    defaultTopic: "Forex & Central Banks"
  },
  {
    id: "marketpulse",
    name: "MarketWatch",
    url: "https://feeds.marketwatch.com/marketwatch/marketpulse/",
    defaultTopic: "Macro & Markets"
  },
  {
    id: "cnbc_finance",
    name: "CNBC Markets",
    url: "https://www.cnbc.com/id/10000664/device/rss/rss.html",
    defaultTopic: "Stocks & Economy"
  },
  {
    id: "investing",
    name: "Investing.com",
    url: "https://www.investing.com/rss/news.rss",
    defaultTopic: "Global Markets"
  },
  {
    id: "cointelegraph",
    name: "Cointelegraph",
    url: "https://cointelegraph.com/rss",
    defaultTopic: "Crypto"
  }
];

const CACHE_TTL_MS = 4 * 60 * 1000;
let memoryHeadlinesCache = null;
let inflightFetchPromise = null;

function cleanText(value) {
  return String(value || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;|&#x27;/gi, "'")
    .replace(/&#x2018;|&#x2019;|&lsquo;|&rsquo;/gi, "'")
    .replace(/&#x201C;|&#x201D;|&ldquo;|&rdquo;/gi, '"')
    .replace(/&#x2013;|&#x2014;|&ndash;|&mdash;/gi, "–")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function parseRssItems(xml, feedMeta) {
  const items = [];
  const raw = String(xml || "");
  const matches = raw.match(/<(?:item|entry)\b[\s\S]*?<\/(?:item|entry)>/gi) || [];
  for (const block of matches.slice(0, 18)) {
    const field = (name) => {
      const m = block.match(new RegExp("<" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)<\\/" + name + ">", "i"));
      return m ? cleanText(m[1]) : "";
    };
    const title = field("title");
    let link = field("link");
    if (!link) {
      const attrLink = block.match(/<link[^>]+href=["']([^"']+)["']/i);
      if (attrLink) link = attrLink[1];
    }
    const publishedRaw = field("pubDate") || field("published") || field("updated");
    const description = field("description") || field("summary");
    if (!title || !link) continue;
    const ms = Date.parse(publishedRaw);
    const publishedAt = Number.isFinite(ms) ? new Date(ms).toISOString() : null;
    items.push({
      title: title.slice(0, 220),
      summary: description.slice(0, 260),
      url: link,
      source: feedMeta.name,
      feedId: feedMeta.id,
      defaultTopic: feedMeta.defaultTopic,
      publishedAt,
      publishedMs: Number.isFinite(ms) ? ms : 0
    });
  }
  return items;
}

function isMarketRelevant(item) {
  if (item.feedId === "forexlive" || item.feedId === "marketpulse") return true;
  const text = (item.title + " " + item.summary).toLowerCase();
  if (/quiz|horoscope|recipe|wedding|celebrity|dating|lottery|my wife|beach house|grandkids|sports betting|suicide/i.test(text)) {
    return false;
  }
  if (item.feedId === "cointelegraph") {
    return /(bitcoin|btc|ethereum|eth|crypto|solana|xrp|stablecoin|etf|fed|sec|binance|coinbase|defi|market|price|rally|drop|whale|treasury|dollar)/i.test(text);
  }
  return /(fed|fomc|ecb|boe|boj|rba|boc|snb|central bank|rate|inflation|cpi|ppi|pce|gdp|pmi|payroll|nfp|jobs|unemployment|retail sales|treasury|bond|yield|dollar|euro|pound|sterling|yen|gold|silver|oil|crude|opec|brent|wti|bitcoin|btc|ethereum|eth|crypto|nasdaq|s&p|dow|wall street|stocks|equities|market|tariff|trade|sanction|geopolit|war|ceasefire|rally|selloff|currency|forex|fx|recession|economy|bank)/i.test(text);
}

function classifyTopic(item, analysis) {
  const text = (item.title + " " + item.summary).toLowerCase();
  if (item.feedId === "cointelegraph" || /\b(bitcoin|btc|ethereum|eth|crypto|blockchain|stablecoin|sec crypto|altcoin)\b/i.test(text)) {
    return "Crypto";
  }
  if (/\b(gold|xau|silver|xag|bullion|oil|crude|brent|wti|opec|commodit)\b/i.test(text)) {
    return "Gold & Commodities";
  }
  if (/\b(fed|fomc|ecb|boe|boj|rba|boc|snb|central bank|interest rate|rate hike|rate cut|dollar|euro|pound|yen|forex|fx|currency)\b/i.test(text)) {
    return "Forex & Central Banks";
  }
  if (/\b(cpi|ppi|pce|inflation|gdp|pmi|payroll|nfp|jobs|jobless|unemployment|retail sales|treasury|yield|economy|recession)\b/i.test(text)) {
    return "Macro & Economy";
  }
  if (/\b(nasdaq|s&p|dow|stocks|equities|wall street|shares|etf|earnings|bull market)\b/i.test(text)) {
    return "Stocks & Indices";
  }
  if (analysis && analysis.eventCategory === "GEOPOLITICS") {
    return "Global & Geopolitics";
  }
  return item.defaultTopic || "Market News";
}

function formatAge(ms, nowMs) {
  if (!ms) return "Recent";
  const diffMin = Math.max(0, Math.round((nowMs - ms) / 60000));
  if (diffMin < 2) return "Just now";
  if (diffMin < 60) return diffMin + "m ago";
  const hrs = Math.floor(diffMin / 60);
  if (hrs < 24) return hrs + "h ago";
  const days = Math.floor(hrs / 24);
  return days + "d ago";
}

async function fetchSingleFeed(feedMeta) {
  const res = await fetch(feedMeta.url, {
    headers: {
      "User-Agent": "Mozilla/5.0 DAGBO-SIGNAL-News/1.0",
      "Accept": "application/rss+xml, application/xml, text/xml, application/atom+xml"
    },
    signal: AbortSignal.timeout(4500)
  });
  if (!res.ok) throw new Error(feedMeta.name + " HTTP " + res.status);
  const xml = await res.text();
  return parseRssItems(xml, feedMeta);
}

async function refreshAllHeadlines() {
  const nowMs = Date.now();
  const settled = await Promise.allSettled(FEEDS.map(fetchSingleFeed));
  const rawItems = [];
  const activeSources = [];
  const failedSources = [];

  settled.forEach((entry, idx) => {
    const meta = FEEDS[idx];
    if (entry.status === "fulfilled" && Array.isArray(entry.value) && entry.value.length) {
      activeSources.push(meta.name);
      rawItems.push(...entry.value);
    } else {
      failedSources.push(meta.name);
    }
  });

  const seen = new Set();
  const normalized = [];
  for (const item of rawItems) {
    if (!isMarketRelevant(item)) continue;
    const normTitle = item.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!normTitle || seen.has(normTitle)) continue;
    seen.add(normTitle);

    const analysis = analyzeHeadline({ title: item.title, description: item.summary });
    const topic = classifyTopic(item, analysis);
    normalized.push({
      title: item.title,
      summary: item.summary,
      url: item.url,
      source: item.source,
      topic,
      currency: analysis.currency || "GLOBAL",
      mappedAssets: Array.isArray(analysis.mappedAssets) ? analysis.mappedAssets.slice(0, 6) : [],
      impactBand: analysis.impactBand || "GENERAL",
      headlineImpactScore: analysis.headlineImpactScore || 55,
      publishedAt: item.publishedAt,
      publishedMs: item.publishedMs,
      lagosTime: item.publishedMs ? formatLagosTime(new Date(item.publishedMs)) : "Recent",
      timeAgo: formatAge(item.publishedMs, nowMs)
    });
  }

  normalized.sort((a, b) => (b.publishedMs || 0) - (a.publishedMs || 0));

  const payload = {
    headlines: normalized,
    activeSources,
    failedSources,
    fetchedAt: new Date(nowMs).toISOString()
  };
  if (normalized.length) {
    memoryHeadlinesCache = {
      expiresAt: nowMs + CACHE_TTL_MS,
      payload
    };
  }
  return payload;
}

async function getLiveMarketHeadlines(options = {}) {
  const nowMs = Date.now();
  let data = null;
  if (memoryHeadlinesCache && memoryHeadlinesCache.expiresAt > nowMs) {
    data = memoryHeadlinesCache.payload;
  } else {
    if (!inflightFetchPromise) {
      inflightFetchPromise = refreshAllHeadlines().finally(() => {
        inflightFetchPromise = null;
      });
    }
    try {
      data = await inflightFetchPromise;
    } catch (_) {
      data = memoryHeadlinesCache ? memoryHeadlinesCache.payload : { headlines: [], activeSources: [], failedSources: [], fetchedAt: new Date(nowMs).toISOString() };
    }
  }

  let items = Array.isArray(data.headlines) ? data.headlines.slice() : [];
  const topicFilter = String(options.topic || "").trim().toLowerCase();
  const queryFilter = String(options.q || "").trim().toLowerCase();
  const limit = Math.max(1, Math.min(40, Number(options.limit) || 20));

  if (topicFilter && topicFilter !== "all") {
    items = items.filter((h) => h.topic.toLowerCase().includes(topicFilter));
  }
  if (queryFilter) {
    items = items.filter((h) =>
      (h.title + " " + h.summary + " " + h.topic + " " + h.currency + " " + h.mappedAssets.join(" "))
        .toLowerCase()
        .includes(queryFilter)
    );
  }

  // Refresh dynamic relative timeAgo
  items = items.slice(0, limit).map((h) => Object.assign({}, h, {
    timeAgo: formatAge(h.publishedMs, nowMs)
  }));

  return {
    headlines: items,
    totalAvailable: Array.isArray(data.headlines) ? data.headlines.length : 0,
    activeSources: data.activeSources || [],
    failedSources: data.failedSources || [],
    fetchedAt: data.fetchedAt || new Date(nowMs).toISOString()
  };
}

module.exports = { getLiveMarketHeadlines };
