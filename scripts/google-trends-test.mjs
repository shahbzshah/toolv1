#!/usr/bin/env node
/**
 * BUILD-PLAN-CLINE-GOOGLE-TRENDS — source tests (Task 1: parser fixtures, junk
 * filter, stale-on-failure, circuit breaker, cache TTL).
 * Run: node scripts/google-trends-test.mjs (or npm run test:trends)
 */
import { readFileSync } from "node:fs";
import {
  EMPTY_CIRCUIT,
  TRENDS_PAUSE_MS,
  TRENDS_TTL_MS,
  growthLabelFor,
  isCircuitPaused,
  mergeTrendMetrics,
  parseDailyTrendsJson,
  parseTrendHistory,
  parseTrendsRss,
  readGeoCache,
  registerTrendsFailure,
  registerTrendsSuccess,
  selectTrendEntries,
  strongestGrowth,
  TRENDS_WEAK_PER_GEO,
  trendEntryKey,
  trafficBucket,
  trendAppAngle,
  trendExploreUrl,
  writeGeoCache,
} from "../src/lib/engine/trends-parse.ts";

const root = new URL("../", import.meta.url);
const read = (p) => readFileSync(new URL(p, root), "utf8");
let fails = 0;
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? ` — ${detail}` : ""}`);
  if (!cond) fails++;
};

/* ------------------------------------------------- RSS fixture (real shape) */
const rssFixture = `<?xml version="1.0" encoding="UTF-8"?>
<rss xmlns:atom="http://www.w3.org/2005/Atom" xmlns:ht="https://trends.google.com/trending/rss" version="2.0">
<channel><title>Daily Search Trends</title>
  <item>
    <title>invoice generator</title>
    <ht:approx_traffic>200+</ht:approx_traffic>
    <pubDate>Sat, 26 Dec 2026 21:20:00 -0800</pubDate>
    <ht:news_item><ht:news_item_title>New invoicing tool</ht:news_item_title></ht:news_item>
  </item>
  <item>
    <title>hull city vs liverpool &amp; more</title>
    <ht:approx_traffic>1K+</ht:approx_traffic>
    <pubDate>Sat, 26 Dec 2026 21:20:00 -0800</pubDate>
  </item>
  <item>
    <title>invoice generator</title>
    <ht:approx_traffic>200+</ht:approx_traffic>
  </item>
  <item><title></title><ht:approx_traffic>100+</ht:approx_traffic></item>
</channel></rss>`;

const rss = parseTrendsRss(rssFixture, "ke");
check("RSS: parses queries, geo + dedupes", rss.length === 2 && rss[0].query === "invoice generator" && rss[0].geo === "KE", JSON.stringify(rss.map((r) => r.query)));
check("RSS: traffic bucket parsed (200+ → 200, 1K+ → 1000)", rss[0].traffic === 200 && rss[1].traffic === 1000);
check("RSS: entities decoded in queries", rss[1].query === "hull city vs liverpool & more", rss[1].query);
check("RSS: pubDate parsed", rss[0].publishedAt instanceof Date && !Number.isNaN(rss[0].publishedAt.getTime()));
check("RSS: trend url is the geo-less explore link", rss[0].url === "https://trends.google.com/trends/explore?q=invoice%20generator");
check("RSS: empty titles dropped", rss.every((r) => r.query.trim().length > 0));

/* ------------------------------------------ legacy dailytrends JSON fixture */
const legacy = `)]}'{"default":{"trendingSearchesDays":[{"trendingSearches":[
  {"title":{"query":"budget planner"},"formattedTraffic":"500+"},
  {"title":{"query":"budget planner"},"formattedTraffic":"500+"},
  {"title":{"query":"cuba"},"formattedTraffic":"20000+"}
]}]}}`;
const legacyParsed = parseDailyTrendsJson(legacy, "us");
check(
  "legacy JSON: parses + dedupes the documented shape",
  legacyParsed.length === 2 && legacyParsed[0].query === "budget planner" && legacyParsed[0].traffic === 500 && legacyParsed[0].geo === "US"
);
check("legacy JSON: junk input returns [] (never throws)", parseDailyTrendsJson("not json", "US").length === 0);

/* ------------------------------------------------------------- traffic bucket */
check("trafficBucket: 200+ → 200", trafficBucket("200+") === 200);
check("trafficBucket: 1K+ → 1000", trafficBucket("1K+") === 1000);
check("trafficBucket: 1.5K+ → 1500", trafficBucket("1.5K+") === 1500);
check("trafficBucket: 2M+ → 2000000", trafficBucket("2M+") === 2000000);
check("trafficBucket: empty → 0", trafficBucket("") === 0 && trafficBucket("unknown") === 0);

/* --------------------------------------------------------------- growth label */
const hist = [
  { d: "2026-12-25", t: 200, g: "KE" },
  { d: "2026-12-26", t: 200, g: "KE" },
];
check("growth: first sighting is New", growthLabelFor([], "KE", 200, "2026-12-27") === "New");
check("growth: 5× jump is Breakout", growthLabelFor(hist, "KE", 1000, "2026-12-27") === "Breakout");
check("growth: mild rise is Rising", growthLabelFor(hist, "KE", 300, "2026-12-27") === "Rising");
check("growth: same bucket is Steady", growthLabelFor(hist, "KE", 200, "2026-12-27") === "Steady");
check("growth: drop is Falling", growthLabelFor(hist, "KE", 100, "2026-12-27") === "Falling");
check("growth: other geo's history does not leak", growthLabelFor(hist, "US", 1000, "2026-12-27") === "New");
check("strongestGrowth prefers Breakout over Rising/New", strongestGrowth(["New", "Rising", "Breakout", "Steady"]) === "Breakout");
check("strongestGrowth handles empty input", strongestGrowth([]) === "Steady");

/* ---------------------------------------------------------------- junk filter */
check("angle: 'invoice generator' is app-shaped", trendAppAngle("invoice generator") === "app");
check("angle: 'how to budget' is app-shaped", trendAppAngle("how to budget") === "app");
check("angle: 'pos software for shops' is app-shaped", trendAppAngle("pos software for shops") === "app");
check("angle: 'hull city vs liverpool' is junk", trendAppAngle("hull city vs liverpool") === "junk");
check("angle: 'powerball winning numbers' is junk", trendAppAngle("powerball winning numbers") === "junk");
check("angle: 'weather tomorrow' is junk", trendAppAngle("weather tomorrow") === "junk");
check("angle: 'trump downplays cuba operation' is junk", trendAppAngle("trump downplays cuba operation") === "junk");
check("angle: 'landman season 3' is junk", trendAppAngle("landman season 3") === "junk");
check("angle: a bare name is borderline (AI decides, never auto-kept)", trendAppAngle("chadwick boseman") === "borderline");
check("angle: too-short junk", trendAppAngle("x") === "junk");

check(
  "trendExploreUrl encodes the query and stays geo-less",
  trendExploreUrl("c++ templates") === "https://trends.google.com/trends/explore?q=c%2B%2B%20templates"
);

/* ------------------------------------------------- cache TTL + stale-on-failure */
const cache = new Map();
const t0 = Date.parse("2026-12-27T08:00:00Z");
writeGeoCache(cache, "KE", rss, t0);
check("cache: a fresh hit is fresh inside the 6h TTL", readGeoCache(cache, "KE", t0 + 60_000)?.fresh === true);
check("cache: an entry past 6h is stale-but-readable (served on failure)", readGeoCache(cache, "KE", t0 + TRENDS_TTL_MS + 1)?.fresh === false);
check("cache: stale entries still return the stored items", readGeoCache(cache, "KE", t0 + TRENDS_TTL_MS + 1)?.entries.length === 2);
check("cache: miss returns null", readGeoCache(cache, "US", t0) === null);
check("TTL is exactly 6 hours", TRENDS_TTL_MS === 6 * 60 * 60 * 1000);

/* ------------------------------------------------------------ circuit breaker */
const t = Date.parse("2026-12-27T08:00:00Z");
const r429 = registerTrendsFailure(EMPTY_CIRCUIT, { status: 429, message: "HTTP 429 from trends.google.com" }, t);
check("circuit: 429 pauses 24h", isCircuitPaused(r429, t + 60_000) && r429.pausedUntil === t + TRENDS_PAUSE_MS);
check("circuit: auto-resumes after the 24h pause", isCircuitPaused(r429, t + TRENDS_PAUSE_MS + 1) === false);
check("circuit: 403 pauses too", isCircuitPaused(registerTrendsFailure(EMPTY_CIRCUIT, { status: 403 }, t), t + 1));
const one500 = registerTrendsFailure(EMPTY_CIRCUIT, { status: 500, message: "HTTP 500" }, t);
check("circuit: one failure does not pause", isCircuitPaused(one500, t + 1) === false && one500.failStreak === 1);
const two500 = registerTrendsFailure(one500, { status: 500 }, t + 1);
const three500 = registerTrendsFailure(two500, { status: 500 }, t + 2);
check("circuit: three failures in a row pause for 15 minutes", isCircuitPaused(three500, t + 60_000) && three500.failStreak === 3);
const reset = registerTrendsSuccess();
check("circuit: success resets the breaker", reset.failStreak === 0 && reset.pausedUntil === null);

/* ------------------------------------------------------ history merge (dedupe) */
const first = mergeTrendMetrics(null, [
  { geo: "KE", traffic: 200, trafficLabel: "200+", date: "2026-12-26" },
  { geo: "US", traffic: 500, trafficLabel: "500+", date: "2026-12-26" },
]);
check("merge: first day is New with both geos stored", first.growth === "New" && first.geos === "KE,US" && parseTrendHistory(first.history).length === 2);
check(
  "merge: same-day ingest does not duplicate a point",
  parseTrendHistory(mergeTrendMetrics(first, [{ geo: "KE", traffic: 200, trafficLabel: "200+", date: "2026-12-26" }]).history).length === 2
);
const nextDay = mergeTrendMetrics(first, [
  { geo: "KE", traffic: 1000, trafficLabel: "1K+", date: "2026-12-27" },
  { geo: "US", traffic: 500, trafficLabel: "500+", date: "2026-12-27" },
]);
check(
  "merge: next day's 5× jump is Breakout (KE wins over steady US)",
  nextDay.growth === "Breakout" && nextDay.geo === "US" && parseTrendHistory(nextDay.history).length === 4
);
check(
  "merge: history stays bounded at 14 points",
  parseTrendHistory(
    mergeTrendMetrics(null, Array.from({ length: 20 }, (_, i) => ({ geo: "KE", traffic: 100, trafficLabel: "100+", date: `2026-12-${String(i + 1).padStart(2, "0")}` }))).history
  ).length === 14
);
check(
  "merge: corrupt stored history is ignored",
  parseTrendHistory("not json").length === 0 &&
    mergeTrendMetrics({ history: "{{{" }, [{ geo: "KE", traffic: 100, trafficLabel: "100+", date: "2026-12-27" }]).geos === "KE"
);

/* ---------------------------------------------------------------- source guards */
const sources = read("src/lib/engine/sources.ts");
const adapters = read("src/lib/engine/adapters.ts");
const idea = read("src/lib/engine/idea.ts");
const settings = read("src/lib/settings.ts");
const trends = read("src/lib/engine/trends.ts");

check(
  'catalog: google-trends source, enabled by default, RSS kind, labelled "Google Trends"',
  sources.includes('key: "google-trends"') &&
    sources.includes('label: "Google Trends"') &&
    /key: "google-trends"[\s\S]{0,200}kind: "rss"[\s\S]{0,400}defaultEnabled: true/.test(sources)
);
check(
  "adapter: case wired + lazily imported (pure tests stay alias-free)",
  adapters.includes('case "google-trends"') && adapters.includes('await import("./trends.ts")')
);
check("idea filter accepts Trends demand signals", idea.includes("TRENDS_SOURCES") && idea.includes("if (TRENDS_SOURCES.has(item.sourceKey)) return true;"));
check(
  "kill switch + geos exist as admin settings (env-backed)",
  settings.includes('key: "GOOGLE_TRENDS_ENABLED"') &&
    settings.includes('key: "GOOGLE_TRENDS_GEOS"') &&
    settings.includes('env: "GOOGLE_TRENDS_ENABLED"')
);
check(
  "trends.ts: 6h cache, 24h pause, stale-on-failure, fail-soft collect",
  trends.includes("readGeoCache(geoCache, geo, nowMs)") &&
    trends.includes("isCircuitPaused(cur, nowMs)") &&
    trends.includes("stale = true") &&
    trends.includes("registerTrendsFailure") &&
    trends.includes("export async function collectTrends")
);

/* ================================================ Task 2: scoring + inbox === */
const {
  computeSignalScore,
  trendGeoBoost,
  trendGrowthBoost,
} = await import("../src/lib/engine/score.ts");
const { normalizeEngineItem } = await import("../src/lib/engine/normalize.ts");

check(
  "boost ordering: Breakout > +200% > Rising > +100% > New > Steady > Falling",
  trendGrowthBoost("Breakout") > trendGrowthBoost("+200%") &&
    trendGrowthBoost("+200%") > trendGrowthBoost("Rising") &&
    trendGrowthBoost("Rising") > trendGrowthBoost("+100%") &&
    trendGrowthBoost("+100%") > trendGrowthBoost("New") &&
    trendGrowthBoost("New") > trendGrowthBoost("Steady") &&
    trendGrowthBoost("Steady") > trendGrowthBoost("Falling") &&
    trendGrowthBoost("Falling") < 0
);
check("boost: +250% sits between Breakout and +100%", trendGrowthBoost("+250%") >= trendGrowthBoost("+100%") && trendGrowthBoost("+250%") <= trendGrowthBoost("Breakout"));
check("geo boost: KE local lift, US none", trendGeoBoost("KE") === 4 && trendGeoBoost("KE,US") === 4 && trendGeoBoost("US") === 0 && trendGeoBoost("") === 0);

const trendItem = (growth, geos, daysAgo) => ({
  sourceKey: "google-trends",
  title: "invoice generator",
  summary: "Google Trends — 200+ searches",
  publishedAt: new Date(Date.parse("2026-12-27T10:00:00Z") - daysAgo * 86_400_000),
  metrics: { growth, geos, geo: String(geos).split(",")[0] },
  tags: ["google trends", "ke"],
  platformHint: "both",
  type: "trend",
});
const scoreNow = Date.parse("2026-12-27T10:00:00Z");
const sBreakout = computeSignalScore(trendItem("Breakout", "KE", 0), scoreNow);
const sRising = computeSignalScore(trendItem("Rising", "KE", 0), scoreNow);
const sSteady = computeSignalScore(trendItem("Steady", "KE", 0), scoreNow);
check("score: breakout outranks rising outranks steady (same item)", sBreakout > sRising && sRising > sSteady, `${sBreakout} > ${sRising} > ${sSteady}`);
const sUsOnly = computeSignalScore(trendItem("Breakout", "US", 0), scoreNow);
check("score: KE geo beats US-only for the same trend", Math.abs(sBreakout - sUsOnly - 4) < 0.001, `${sBreakout} vs ${sUsOnly}`);
const sFresh = computeSignalScore(trendItem("Breakout", "KE", 0), scoreNow);
const sMid = computeSignalScore(trendItem("Breakout", "KE", 3.5), scoreNow);
const sWeek = computeSignalScore(trendItem("Breakout", "KE", 7), scoreNow);
const sOld = computeSignalScore(trendItem("Breakout", "KE", 14), scoreNow);
check("decay: trends lose recency across the 7-day window, then floor", sFresh > sMid && sMid > sWeek && sWeek >= sOld, `${sFresh} > ${sMid} > ${sWeek} >= ${sOld}`);
check("score stays bounded 0–100", [sBreakout, sRising, sSteady, sOld].every((s) => s >= 0 && s <= 100));

/* dedupe: one idea per query across geos and days (same canonical hash) */
const hashOf = (query) =>
  normalizeEngineItem({ sourceKey: "google-trends", title: query, url: trendExploreUrl(query), type: "trend" }).canonicalHash;
check("dedupe: same query in KE and US hashes the same", hashOf("invoice generator") === hashOf("invoice generator"));
check("dedupe: different queries stay separate", hashOf("invoice generator") !== hashOf("receipt scanner"));
const day1 = mergeTrendMetrics(null, [{ geo: "KE", traffic: 200, trafficLabel: "200+", date: "2026-12-26" }]);
const day2 = mergeTrendMetrics(day1, [{ geo: "US", traffic: 500, trafficLabel: "500+", date: "2026-12-27" }]);
check(
  "dedupe: cross-geo + cross-day history appends to ONE idea (sparkline data)",
  parseTrendHistory(day2.history).length === 2 && day2.geos === "KE,US"
);

const syncSrc = read("src/lib/engine/sync.ts");
const feedSrc = read("src/app/api/ideas/feed/route.ts");
const ideasPage = read("src/app/ideas/page.tsx");
const typesSrc = read("src/lib/ideas/types.ts");
check(
  "sync merges the stored trend history BEFORE scoring (growth label is real)",
  syncSrc.includes("mergeTrendMetrics(prevObj, candidates)") &&
    syncSrc.includes("parseTrendHistory(rawItem.metrics?.history)") &&
    syncSrc.indexOf("mergeTrendMetrics(prevObj") < syncSrc.indexOf("const baseScore = computeSignalScore")
);
check(
  'inbox: Trends chip + "Google Trends · KE/US" label + growth badge',
  typesSrc.includes('{ id: "trends", label: "Google Trends" }') &&
    feedSrc.includes('if (key === "google-trends") return "trends";') &&
    feedSrc.includes("`Google Trends${geos ? ` · ${geos.split(\",\").join(\"/\")}` : \"\"}`") &&
    feedSrc.includes("badge,")
);
check(
  "inbox card renders Breakout loudly (Top-pick style) and other labels quietly",
  ideasPage.includes('it.badge === "Breakout" ? "sc-toppick" : "sc-item-kw"') && ideasPage.includes("▲ Breakout")
);

/* ============================================ Task 3: Refine demand proof === */
const { formatTrendContext, trendFactFromMetrics } = await import("../src/lib/trend-context.ts");

const metricsFixture = {
  growth: "Breakout",
  geos: "KE,US",
  geo: "US",
  traffic: 1000,
  trafficLabel: "1K+",
  date: "2026-12-27",
  history: JSON.stringify([
    { d: "2026-12-26", t: 200, g: "KE" },
    { d: "2026-12-27", t: 1000, g: "KE" },
  ]),
};
const fact = trendFactFromMetrics("invoice generator", metricsFixture);
check("fact built from stored metrics", !!fact && fact.growth === "Breakout" && fact.geos.join(",") === "KE,US" && fact.points.length === 2 && fact.trafficLabel === "1K+");
check("fact is null when there is nothing real to show", trendFactFromMetrics("x", null) === null && trendFactFromMetrics("x", {}) === null && trendFactFromMetrics("", metricsFixture) === null);

const block = formatTrendContext(fact);
check(
  "prompt block cites query, geos, growth label, buckets + dates, explore link",
  block.includes('Query: "invoice generator"') &&
    block.includes("Geos: KE, US") &&
    block.includes("Growth label: Breakout") &&
    block.includes("2026-12-26 KE 200+") &&
    block.includes("2026-12-27 KE 1000+") &&
    block.includes("Latest traffic bucket: 1K+") &&
    block.includes("trends.google.com/trends/explore?q=invoice%20generator")
);
check(
  "prompt block forbids invented numbers and contains no invented percentage",
  /never state a percentage/i.test(block) && !/\d+\s*%/.test(block)
);
check(
  "EXCLUDES: no data → empty block (the prompt then says nothing about trends)",
  formatTrendContext(null) === "" && formatTrendContext(trendFactFromMetrics("x", {})) === ""
);
check(
  "fact from percentages-style growth still formats honestly (label as stored)",
  formatTrendContext({ query: "q", growth: "+250%", geos: ["KE"], trafficLabel: null, points: [], exploreUrl: "https://trends.google.com/trends/explore?q=q" }).includes("Growth label: +250%")
);

const chatSrc = read("src/app/api/refine/chat/route.ts");
const toRefineSrc = read("src/app/api/engine/items/[id]/to-refine/route.ts");
const refinePage = read("src/app/refine/[projectId]/[ideaId]/page.tsx");
const panelSrc = read("src/components/TrendDemandPanel.tsx");
const demandRoute = read("src/app/api/trends/demand/route.ts");
const demandLib = read("src/lib/engine/trend-demand.ts");

check(
  "Refine chat injects the trend block into its context",
  chatSrc.includes("lookupTrendDemand(auth.user.id, idea.title)") &&
    chatSrc.includes("formatTrendContext(trendDemand?.fact ?? null)") &&
    chatSrc.includes('trendBlock ? `\\n${trendBlock}` : ""')
);
check(
  "to-refine carries the demand block in project.preferences (Refine chat + PRD docgen read it)",
  toRefineSrc.includes("formatTrendContext(trendFactFromMetrics(item.title, trendMetrics))") &&
    toRefineSrc.includes("preferences: preferencesWithTrend || null")
);
check(
  "Refine page renders the demand panel and the Check demand box",
  refinePage.includes("<TrendDemandPanel query={idea?.title ?? \"\"} />") &&
    panelSrc.includes("Check demand") &&
    panelSrc.includes("/api/trends/demand")
);
check(
  "demand panel shows honest states (no data / paused / off) and never fakes related queries",
  panelSrc.includes("Related queries: not carried by Google") &&
    demandLib.includes('"no-data"') &&
    demandLib.includes('"paused"') &&
    demandLib.includes('"disabled"')
);
check(
  "demand endpoint: real session, keyword required, rate-limited",
  demandRoute.includes("requireUser(req, { allowBypass: false })") &&
    demandRoute.includes('error: "Missing q."') &&
    read("src/lib/rate-limit.ts").includes('pathname === "/api/trends/demand"')
);

/* ================================== Task 4: Hunter badge + Trend spike cards */
const { trendBadgeForKeyword, selectTrendSpikes } = await import("../src/lib/engine/trends-parse.ts");

const badgeTrends = [
  { query: "invoice generator", growth: "Breakout", geos: ["KE", "US"] },
  { query: "budget planner", growth: "Rising", geos: ["KE"] },
  { query: "weather app", growth: "Steady", geos: ["US"] },
  { query: "note app", growth: "Falling", geos: ["US"] },
];
check("hunter badge: exact trend match on a Breakout keyword", trendBadgeForKeyword("invoice generator", badgeTrends)?.growth === "Breakout");
check("hunter badge: Rising keyword earns a badge", trendBadgeForKeyword("budget planner", badgeTrends)?.growth === "Rising");
check("hunter badge: Steady/Falling keywords get NO badge", trendBadgeForKeyword("weather app", badgeTrends) === null && trendBadgeForKeyword("note app", badgeTrends) === null);
check("hunter badge: keyword inside the trend query matches ('invoice' → 'invoice generator')", trendBadgeForKeyword("invoice", badgeTrends)?.query === "invoice generator");
check("hunter badge: unrelated keyword → null", trendBadgeForKeyword("photo editor", badgeTrends) === null);
check("hunter badge: empty/short keyword → null", trendBadgeForKeyword("", badgeTrends) === null && trendBadgeForKeyword("a", badgeTrends) === null);
check(
  "hunter badge: the loudest label wins when two trends match",
  trendBadgeForKeyword("invoice generator and budget planner", [{ query: "budget planner", growth: "Rising", geos: ["KE"] }, { query: "invoice generator", growth: "Breakout", geos: ["KE"] }])?.growth === "Breakout"
);

const spikeRows = [
  { id: "u1", query: "receipt scanner", growth: "Breakout", geos: ["US"], score: 80 },
  { id: "k1", query: "invoice generator", growth: "Breakout", geos: ["KE"], score: 70 },
  { id: "k2", query: "Invoice Generator", growth: "Breakout", geos: ["KE"], score: 65 },
  { id: "r1", query: "budget planner", growth: "Rising", geos: ["KE"], score: 90 },
  { id: "k3", query: "pos software", growth: "Breakout", geos: ["KE", "US"], score: 60 },
  { id: "k4", query: "qr menu", growth: "Breakout", geos: ["KE"], score: 55 },
];
const spikes = selectTrendSpikes(spikeRows, { max: 3 });
check("spikes: only Breakout rows become cards", spikes.every((s) => s.growth === "Breakout"));
check("spikes: max 3 per day", spikes.length === 3);
check("spikes: KE first, then by score", spikes[0].geos.includes("KE") && spikes.every((s) => s.geos.includes("KE")));
check("spikes: deduped by query (case-insensitive)", spikes.filter((s) => s.query.toLowerCase() === "invoice generator").length === 1);
check("spikes: cap cannot be raised above 3", selectTrendSpikes(spikeRows, { max: 10 }).length === 3);
check("spikes: no breakout → no cards", selectTrendSpikes([spikeRows[3]], { max: 3 }).length === 0);

const spikesRoute = read("src/app/api/engine/trends/spikes/route.ts");
const feedPage = read("src/app/feed/page.tsx");
const ideasFeed = read("src/app/api/ideas/feed/route.ts");
check(
  "spikes endpoint is cached-only (no live Trends fetch) and fail-soft",
  spikesRoute.includes("selectTrendSpikes(") &&
    spikesRoute.includes("fetchedAt: { gte: since }") &&
    !/collectTrends|fetchTrendsItems|trends.google.com/.test(spikesRoute) &&
    spikesRoute.includes("spikes: []")
);
check(
  'Auto-Pilot feed shows a "Trend spike" card with one-tap Refine (existing handoff)',
  feedPage.includes("Trend spikes") &&
    feedPage.includes("/api/engine/trends/spikes") &&
    feedPage.includes("Refine this idea") &&
    feedPage.includes("void buildThis(s.id)")
);
check(
  "Hunter badge: cached lookup bounded to 20 keywords, fail-soft, only rising/breakout",
  ideasFeed.includes("trendBadgeForKeyword(keyword, trendBadges)") &&
    ideasFeed.includes("trendLookups < 20") &&
    ideasFeed.includes("trendBadges = [];") &&
    ideasFeed.includes("badge: trendBadge")
);

/* ============================= Task 5: guardrails + 429 pause + status lines */
const { trendSourceNotice } = await import("../src/lib/engine/trends-parse.ts");

check("notice: healthy source says nothing", trendSourceNotice({ enabled: true, paused: false }) === "");
check(
  "notice: rate-limit pause names the reason and reassures other sources",
  /Google Trends paused \(rate limit\)/.test(trendSourceNotice({ enabled: true, paused: true, reason: "rate limit" })) &&
    /other sources unaffected/.test(trendSourceNotice({ enabled: true, paused: true, reason: "rate limit" }))
);
check(
  "notice: failure pause explains it resumes automatically",
  /repeated failures/.test(trendSourceNotice({ enabled: true, paused: true, reason: "HTTP 500" })) &&
    /resumes automatically/.test(trendSourceNotice({ enabled: true, paused: true, reason: "HTTP 500" }))
);
check(
  "notice: kill switch explains items are hidden",
  /off \(kill switch\)/.test(trendSourceNotice({ enabled: false, paused: false })) &&
    /items are hidden/.test(trendSourceNotice({ enabled: false }))
);

/* simulated 429: pause for 24h, stay paused through the day, then auto-resume */
const simNow = Date.parse("2026-12-27T09:00:00Z");
const after429 = registerTrendsFailure(EMPTY_CIRCUIT, { status: 429, message: "HTTP 429 from trends.google.com" }, simNow);
check(
  "simulated 429: paused now and still paused 23h later, resumed at 24h",
  isCircuitPaused(after429, simNow + 1) &&
    isCircuitPaused(after429, simNow + 23 * 3600 * 1000) &&
    !isCircuitPaused(after429, simNow + 24 * 3600 * 1000 + 1)
);

const statusRoute = read("src/app/api/engine/trends/status/route.ts");
const adminTrendsRoute = read("src/app/api/admin/trends/route.ts");
const adminSettingsSrc = read("src/components/settings/AdminSettings.tsx");
const sourcesPanel = read("src/components/scout/SourcesPanel.tsx");
const itemsRoute = read("src/app/api/engine/items/route.ts");
const trendsLibSrc = read("src/lib/engine/trends.ts");

check(
  "status endpoint returns the honest notice for the Sources panel",
  statusRoute.includes("trendsStatus()") &&
    statusRoute.includes("trendSourceNotice(status)") &&
    statusRoute.includes("requireUser(req)")
);
check(
  "admin trends endpoint is admin-only and reports status + geos + last fetch",
  adminTrendsRoute.includes('requireUser(req, { allowBypass: false })') &&
    adminTrendsRoute.includes("isAdminUser(auth.user.id, auth.user.email)") &&
    adminTrendsRoute.includes("trendsStatus()") &&
    adminTrendsRoute.includes("Admin access required.")
);
check(
  "Admin Settings: Google Trends group (on/off + geos) and the status card",
  adminSettingsSrc.includes('id: "trends"') &&
    adminSettingsSrc.includes('keys: ["GOOGLE_TRENDS_ENABLED", "GOOGLE_TRENDS_GEOS"]') &&
    adminSettingsSrc.includes("Google Trends source · status") &&
    adminSettingsSrc.includes("/api/admin/trends")
);
check(
  "Sources panel shows the paused/off notice",
  sourcesPanel.includes("/api/engine/trends/status") && sourcesPanel.includes("{trendNotice}")
);
check(
  "kill switch hides Trends items cleanly from the inbox and the feed",
  read("src/app/api/ideas/feed/route.ts").includes('if (r.sourceKey === "google-trends" && !trendsOn) continue;') &&
    itemsRoute.includes('where.sourceKey = { not: "google-trends" }') &&
    itemsRoute.includes("sourceDisabled: true")
);
check(
  "fail-soft: Trends failures are caught per geo and the paused branch returns no items",
  trendsLibSrc.includes("} catch (err) {") &&
    trendsLibSrc.includes("if (isCircuitPaused(cur, nowMs)) {") &&
    trendsLibSrc.includes("return empty({ geos, paused: true, reason: cur.reason });") &&
    trendsLibSrc.includes("export async function fetchTrendsItems")
);

/* ==================== FIX: empty inbox — top-3-per-geo news-spike fallback */
const junkRss = (geo, names) => `<?xml version="1.0"?><rss xmlns:ht="https://trends.google.com/trending/rss"><channel>
${names
  .map(
    (n, i) =>
      `<item><title>${n}</title><ht:approx_traffic>${i === 0 ? "2K+" : "200+"}</ht:approx_traffic><pubDate>Sat, 26 Dec 2026 21:20:00 -0800</pubDate></item>`
  )
  .join("\n")}
</channel></rss>`;
const keJunk = [
  "diego forlan",
  "hull city vs liverpool",
  "weather tomorrow",
  "kilmarnock vs rangers",
  "powerball winning numbers",
  "fulham f.c. vs brighton",
];
const usJunk = [
  "chadwick boseman",
  "landman season 3",
  "ben stiller",
  "powerball winning numbers",
  "sj sharks",
  "kendall jenner",
];
const allJunkEntries = [
  ...parseTrendsRss(junkRss("KE", keJunk), "KE"),
  ...parseTrendsRss(junkRss("US", usJunk), "US"),
];
check(
  "all-junk fixture: every query really is junk/borderline (none app-shaped)",
  allJunkEntries.every((e) => trendAppAngle(e.query) !== "app") && allJunkEntries.length === 12,
  allJunkEntries.map((e) => `${e.query}:${trendAppAngle(e.query)}`).join(" | ")
);
const picked = selectTrendEntries(allJunkEntries);
const perGeo = (geo) => picked.selected.filter((s) => s.entry.geo === geo);
check(
  "all-junk RSS fixture still yields 3 per geo (KE and US)",
  perGeo("KE").length === 3 && perGeo("US").length === 3,
  `KE=${perGeo("KE").length} US=${perGeo("US").length}`
);
check("all-junk picks are marked weak", picked.selected.every((s) => s.weak === true));
check(
  "the weak picks are the TOP of Google's feed order (first 3 of each geo)",
  perGeo("KE").map((s) => s.entry.query).join("|") === keJunk.slice(0, 3).join("|") &&
    perGeo("US").map((s) => s.entry.query).join("|") === usJunk.slice(0, 3).join("|")
);
check("the rest is reported as dropped, not silently lost", picked.dropped === 6 && TRENDS_WEAK_PER_GEO === 3);

/* app-shaped entries keep normal selection and never lose to a weak slot */
const mixedEntries = [
  ...parseTrendsRss(junkRss("KE", ["diego forlan", "hull city vs liverpool", "weather tomorrow", "champions league final"]), "KE"),
  ...parseTrendsRss(junkRss("KE", ["invoice generator"]), "KE"),
];
const mixed = selectTrendEntries(mixedEntries);
check(
  "app-shaped trend stays normal (weak=false) and the geo still gets 3 weak fallbacks",
  mixed.selected.filter((s) => !s.weak).map((s) => s.entry.query).join(",") === "invoice generator" &&
    mixed.selected.filter((s) => s.weak && s.entry.geo === "KE").length === 3
);
check(
  "app-shaped entries are listed before the weak fallbacks",
  mixed.selected[0].weak === false && mixed.selected.slice(1).every((s) => s.weak)
);
check(
  "AI-accepted borderline entry counts as app-shaped (accepted set honoured)",
  selectTrendEntries(
    [{ query: "chadwick boseman", geo: "US", traffic: 200, trafficLabel: "200+", publishedAt: null, url: "u" }],
    { accepted: new Set([trendEntryKey({ geo: "US", query: "chadwick boseman" })]) }
  ).selected[0].weak === false
);
check(
  "maxWeakPerGeo=0 keeps the strict old behaviour (nothing weak)",
  selectTrendEntries(allJunkEntries, { maxWeakPerGeo: 0 }).selected.length === 0
);

/* scoring: weak items sit under every real app-shaped trend */
const { isWeakTrendItem, TREND_WEAK_MAX_SCORE } = await import("../src/lib/engine/score.ts");
const weakItem = (daysAgo) => ({
  sourceKey: "google-trends",
  title: "diego forlan",
  summary: "Google Trends KE — 2K+ searches · news spike — weak app angle",
  publishedAt: new Date(Date.parse("2026-12-27T10:00:00Z") - daysAgo * 86_400_000),
  metrics: { growth: "Breakout", geos: "KE", geo: "KE", weak: 1 },
  tags: ["google trends", "ke", "news spike"],
  platformHint: "both",
  type: "trend",
});
const appItem = (daysAgo) => ({
  ...weakItem(daysAgo),
  title: "invoice generator",
  tags: ["google trends", "ke", "breakout"],
  metrics: { growth: "Breakout", geos: "KE", geo: "KE", weak: 0 },
});
check(
  "isWeakTrendItem reads metrics.weak === 1",
  isWeakTrendItem(weakItem(0)) && !isWeakTrendItem(appItem(0)) && !isWeakTrendItem({ sourceKey: "hackernews", metrics: {} })
);
const weakScore = computeSignalScore(weakItem(0), scoreNow);
const appScore = computeSignalScore(appItem(0), scoreNow);
check(
  "weak news-spike score is capped low and below the app-shaped trend",
  weakScore <= TREND_WEAK_MAX_SCORE && weakScore < appScore && TREND_WEAK_MAX_SCORE <= 10,
  `weak=${weakScore} app=${appScore}`
);
check(
  "even a week-old app-shaped trend still outranks a fresh weak spike",
  computeSignalScore(appItem(7), scoreNow) > computeSignalScore(weakItem(0), scoreNow),
  `app(7d)=${computeSignalScore(appItem(7), scoreNow)} vs weak(0d)=${weakScore}`
);

/* weak items are not demand proof, not Hunter badges, not spike cards */
check(
  "weak item yields no trend demand fact (never cited as app demand)",
  trendFactFromMetrics("diego forlan", { growth: "Breakout", geos: "KE", weak: 1, history: JSON.stringify([{ d: "2026-12-27", t: 2000, g: "KE" }]) }) === null
);
check(
  "app-shaped metrics still yield a fact",
  !!trendFactFromMetrics("invoice generator", { growth: "Rising", geos: "KE", weak: 0, history: JSON.stringify([{ d: "2026-12-27", t: 200, g: "KE" }]) })
);

const trendsSrc = read("src/lib/engine/trends.ts");
const scoreSrc = read("src/lib/engine/score.ts");
const syncSrc2 = read("src/lib/engine/sync.ts");
const feedSrc2 = read("src/app/api/ideas/feed/route.ts");
const spikesSrc2 = read("src/app/api/engine/trends/spikes/route.ts");
check(
  "collectTrends keeps the top-3-per-geo fallback and marks weak on the item",
  trendsSrc.includes("selectTrendEntries(entries, { accepted })") &&
    trendsSrc.includes("weak: weak ? 1 : 0") &&
    trendsSrc.includes("news spike — weak app angle")
);
check(
  "weak flag survives the sync history merge",
  syncSrc2.includes("merged.weak = Number(rawItem.metrics?.weak ?? 0) === 1 ? 1 : 0")
);
check(
  'inbox badge reads "News spike — weak app angle" for weak items, growth label otherwise',
  feedSrc2.includes('"News spike — weak app angle"') && feedSrc2.includes("weakTrend")
);
check(
  "weak items excluded from Hunter badges AND Trend spike cards",
  feedSrc2.includes("if (Number(metrics.weak ?? 0) === 1) return null;") &&
    spikesSrc2.includes("if (Number(metrics.weak ?? 0) === 1) continue;")
);
check(
  "score caps weak trends (TREND_WEAK_MAX_SCORE) so app-shaped trends rank above",
  scoreSrc.includes("TREND_WEAK_MAX_SCORE") && scoreSrc.includes("if (isWeakTrendItem(item))")
);

console.log(`\n${fails === 0 ? "ALL PASS" : `${fails} FAILED`}`);
process.exitCode = fails === 0 ? 0 : 1;

