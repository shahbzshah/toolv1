#!/usr/bin/env node
/**
 * Idea Engine regression tests (pure helpers + fixture parsing, no real network).
 * Run: node scripts/engine-test.mjs (or npm run test:engine)
 */

process.removeAllListeners("warning");

const { ENGINE_SOURCES, isEngineSourceKey } = await import("../src/lib/engine/sources.ts");
const {
  parseFeed,
  parseScrapeLinks,
  safeFetchText,
} = await import("../src/lib/engine/fetch.ts");
const {
  canonicalizeUrl,
  canonicalHash,
  normalizeEngineItem,
  stripHtml,
  truncateText,
  inferPlatform,
} = await import("../src/lib/engine/normalize.ts");
const { computeSignalScore } = await import("../src/lib/engine/score.ts");
const { fetchSourceItems } = await import("../src/lib/engine/adapters.ts");
const {
  isAppWebIdeaSignal,
  buildIdeaBrief,
  inferAppWebPlatform,
} = await import("../src/lib/engine/idea.ts");

let passed = 0;
let failed = 0;
function ok(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log(`PASS ${name}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/* ------------------------------------------------------------ registry -- */

const expectedKeys = [
  "techcrunch", "theverge", "wired", "producthunt", "angellist",
  "hackernews", "indiehackers", "github", "appstore", "googleplay",
  "gartner", "forrester",
  // boss-approved RSS source (BUILD-PLAN-CLINE-GOOGLE-TRENDS)
  "google-trends",
];
ok("registry has all 12 requested sources + Google Trends", ENGINE_SOURCES.length === expectedKeys.length && expectedKeys.every((k) => ENGINE_SOURCES.some((s) => s.key === k)));
ok("Google Play / AngelList / Indie Hackers are scrapers", ["googleplay", "angellist", "indiehackers"].every((k) => ENGINE_SOURCES.find((s) => s.key === k)?.kind === "scrape"));
ok("Known-blocked scrapers start disabled", ["angellist", "indiehackers"].every((k) => ENGINE_SOURCES.find((s) => s.key === k)?.defaultEnabled === false));
ok("all source kinds are rss/api/scrape", ENGINE_SOURCES.every((s) => ["rss", "api", "scrape"].includes(s.kind)));
ok("isEngineSourceKey validates", isEngineSourceKey("github") && !isEngineSourceKey("myspace"));

/* -------------------------------------------------------------- parsing -- */

const rss = `<?xml version="1.0"?><rss><channel>
<item><title><![CDATA[New App &amp; Launch]]></title><link>https://techcrunch.com/2026/12/15/app/?utm_source=rss</link>
<description><![CDATA[<p>A <b>new</b> productivity app raises seed funding.</p>]]></description>
<pubDate>Mon, 15 Dec 2026 10:00:00 GMT</pubDate><guid>tc-1</guid><dc:creator>Jane Doe</dc:creator></item>
</channel></rss>`;
const rssItems = parseFeed(rss);
ok("RSS parses item title/link/date/author", rssItems.length === 1 && rssItems[0].title === "New App & Launch" && rssItems[0].link.includes("techcrunch.com") && rssItems[0].publishedAt instanceof Date && rssItems[0].author === "Jane Doe");
ok("RSS strips HTML from description", rssItems[0].summary === "A new productivity app raises seed funding.");
const atom = `<feed><entry><title>Atom Launch</title><link rel="alternate" href="https://www.theverge.com/2026/12/15/atom"/><summary>Atom summary</summary><updated>2026-12-15T10:00:00Z</updated><id>v-1</id></entry></feed>`;
const atomItems = parseFeed(atom);
ok("Atom parses link/date", atomItems.length === 1 && atomItems[0].link.endsWith("/atom") && atomItems[0].externalId === "v-1" && atomItems[0].publishedAt instanceof Date);

/* ------------------------------------------------------------ normalize -- */

const c1 = canonicalizeUrl("https://Example.com/path/?utm_source=x&utm_medium=y&b=2&a=1#frag");
ok("canonicalize strips tracking params/hash/case", c1 === "https://example.com/path?a=1&b=2" || c1 === "https://example.com/path?b=2&a=1", c1);
ok("tracking variants hash equal", canonicalHash("https://Example.com/path/?utm_source=x") === canonicalHash("https://example.com/path"));
ok("stripHtml removes tags/entities", stripHtml("<p>Hi &amp; <b>bye</b></p>") === "Hi & bye");
ok("truncateText respects max", truncateText("abcdefghij", 5).length <= 5);
ok("platform inference mobile", inferPlatform("New iOS app for runners") === "mobile");
ok("platform inference web", inferPlatform("A SaaS web app dashboard") === "web");
const normalized = normalizeEngineItem({
  sourceKey: "hackernews",
  title: "  <b>Show HN:</b> I built a tool  ",
  url: "https://example.com/tool?utm_source=hn",
  summary: "<p>Long summary</p>",
  tags: ["Show HN", "AI", "AI"],
  publishedAt: new Date("2026-12-14T00:00:00Z"),
  metrics: { points: 120 },
});
ok("normalize builds bounded fields + canonical hash", normalized.canonicalHash.length === 64 && normalized.tags.length === 2 && normalized.url === "https://example.com/tool" && normalized.title === "Show HN: I built a tool");

/* --------------------------------------------------------------- scoring -- */

const now = Date.parse("2026-12-15T12:00:00Z");
const strong = computeSignalSignalFixture({
  sourceKey: "producthunt",
  title: "Show HN: I built an AI productivity SaaS app",
  summary: "Launch open-source web app with funding",
  publishedAt: new Date("2026-12-15T00:00:00Z"),
  metrics: { votes: 300, comments: 80 },
  tags: ["saas", "ai"],
  platformHint: "web",
  type: "product",
});
const weak = computeSignalSignalFixture({
  sourceKey: "wired",
  title: "Opinion piece",
  summary: "A quiet essay",
  publishedAt: new Date("2026-11-01T00:00:00Z"),
  metrics: {},
  tags: [],
  platformHint: "unknown",
});
function computeSignalSignalFixture(item) {
  return computeSignalScore(item, now);
}
ok("signal score bounded 0-100", strong >= 0 && strong <= 100 && weak >= 0 && weak <= 100);
ok("strong recent idea outranks stale weak item", strong > weak, `${strong} vs ${weak}`);
ok("score deterministic", computeSignalScore({
  sourceKey: "github", title: "Show HN: AI tool", summary: "launch", publishedAt: new Date("2026-12-15T00:00:00Z"), metrics: { stars: 100 }, tags: ["ai"], platformHint: "web", type: "repo",
}, now) === computeSignalScore({
  sourceKey: "github", title: "Show HN: AI tool", summary: "launch", publishedAt: new Date("2026-12-15T00:00:00Z"), metrics: { stars: 100 }, tags: ["ai"], platformHint: "web", type: "repo",
}, now));

/* ---------------------------------------------------------- safe fetch -- */

let fetchCalls = 0;
global.fetch = async () => { fetchCalls++; return new Response("ok", { status: 200 }); };
let blocked = false;
try {
  await safeFetchText("https://evil.example/feed", { allowedHosts: ["techcrunch.com"] });
} catch { blocked = true; }
ok("safeFetch blocks non-allowlisted host before fetch", blocked && fetchCalls === 0);
blocked = false;
try {
  await safeFetchText("http://techcrunch.com/feed/", { allowedHosts: ["techcrunch.com"] });
} catch { blocked = true; }
ok("safeFetch blocks non-https", blocked && fetchCalls === 0);

// Mock an allowed response + cap
global.fetch = async () => new Response("x".repeat(5000), { status: 200, headers: { "content-type": "text/plain" } });
const cap = await safeFetchText("https://techcrunch.com/feed/", { allowedHosts: ["techcrunch.com"], maxBytes: 100 });
ok("safeFetch enforces byte cap", cap.text.length === 100);

/* ------------------------------------------------------ scrape parser -- */

const scraped = parseScrapeLinks(
  `<html><body>
    <a href="/post/how-i-grew-my-saas-to-1000-users">How I grew my SaaS to 1000 users</a>
    <a href="/post/another-founder-story">Another founder story here</a>
    <a href="/about">About this site</a>
    <a href="https://evil.example/post/x">External post link here</a>
  </body></html>`,
  "https://www.indiehackers.com/",
  /\/(post|posts|group)\//i,
  10
);
ok("scrape link parser keeps matching post links", scraped.length === 2 && scraped.every((s) => s.url.startsWith("https://www.indiehackers.com/post/")), `count=${scraped.length}`);
ok("scrape link parser skips unrelated paths", scraped.every((s) => !s.url.endsWith("/about")));

/* ------------------------------------------------------ app/web filter -- */

const politics = {
  sourceKey: "wired", type: "news",
  title: "Kash Patel Can Thank Democrats If Congress Renews the FBI’s Powers",
  summary: "A story about an election and a court fight in Washington.",
  tags: ["news"],
};
ok("generic news/politics rejected", !isAppWebIdeaSignal(politics));
const newsApp = {
  sourceKey: "theverge", type: "news",
  title: "Muse AI now has a Windows app",
  summary: "The company released a new desktop app for its productivity assistant.",
  tags: ["news"],
};
ok("app/product news accepted", isAppWebIdeaSignal(newsApp));
const storeApp = {
  sourceKey: "googleplay", type: "store",
  title: "Focus Planner — Daily tasks",
  summary: "Plan your day and build habits.",
  tags: ["google play"],
};
ok("store app always accepted as mobile", isAppWebIdeaSignal(storeApp) && inferAppWebPlatform(storeApp) === "mobile");
const brief = buildIdeaBrief(storeApp);
ok("deterministic idea brief built at ingest", brief.platform === "mobile" && brief.idea.startsWith("Mobile app") && brief.problem.includes("Plan your day") && brief.category.length > 0, brief.idea);
const webProduct = {
  sourceKey: "producthunt", type: "product",
  title: "InvoiceFlow",
  summary: "A web app and SaaS for freelancers to automate invoices.",
  tags: ["fintech"],
};
ok("web app product classified web/both", inferAppWebPlatform(webProduct) === "web" || inferAppWebPlatform(webProduct) === "both");

/* ------------------------------------------------------ adapter guards -- */

let phNeedsToken = false;
try {
  await fetchSourceItems("producthunt", { userId: "test" });
} catch (err) {
  phNeedsToken = /token is required/i.test(err instanceof Error ? err.message : "");
}
ok("Product Hunt requires a per-user token before fetching", phNeedsToken);

/* ------------------------------------------- stale-run reaper (cleanup guard) */

const { STALE_RUN_MS, STALE_RUN_NOTE, isStaleRunningRun } = await import("../src/lib/engine/reaper-policy.ts");
const { readFileSync } = await import("node:fs");
const readSrc = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const NOW = Date.parse("2026-12-27T12:00:00Z");
const minsAgo = (m) => new Date(NOW - m * 60_000);
ok("reaper threshold is 15 minutes", STALE_RUN_MS === 15 * 60 * 1000);
ok(
  "running + 16 min old is stale",
  isStaleRunningRun({ status: "running", startedAt: minsAgo(16) }, NOW) === true
);
ok(
  "running + 5 min old is NOT stale (still in flight)",
  isStaleRunningRun({ status: "running", startedAt: minsAgo(5) }, NOW) === false
);
ok(
  "exactly 15 min is not stale yet (strictly older than)",
  isStaleRunningRun({ status: "running", startedAt: minsAgo(15) }, NOW) === false
);
ok(
  "finished runs are never reaped (ok / error)",
  isStaleRunningRun({ status: "ok", startedAt: minsAgo(600) }, NOW) === false &&
    isStaleRunningRun({ status: "error", startedAt: minsAgo(600) }, NOW) === false
);
ok(
  "missing / garbage startedAt is ignored, null row is ignored",
  isStaleRunningRun({ status: "running", startedAt: null }, NOW) === false &&
    isStaleRunningRun({ status: "running", startedAt: "not a date" }, NOW) === false &&
    isStaleRunningRun(null, NOW) === false
);
ok(
  "ISO string startedAt works too (API-shaped rows)",
  isStaleRunningRun({ status: "running", startedAt: minsAgo(20).toISOString() }, NOW) === true
);
ok(
  "reaper note says running / 15 minutes / failed / superseded",
  /running/i.test(STALE_RUN_NOTE) &&
    /15 minutes/.test(STALE_RUN_NOTE) &&
    /marked failed/i.test(STALE_RUN_NOTE) &&
    /superseded by the next sync/i.test(STALE_RUN_NOTE),
  STALE_RUN_NOTE
);

const syncSrc = readSrc("src/lib/engine/sync.ts");
const reaperSrc = readSrc("src/lib/engine/reaper.ts");
const reapRoute = readSrc("src/app/api/admin/engine-runs/reap/route.ts");
ok(
  "sync runs the reaper BEFORE creating any new run row",
  syncSrc.includes('import { reapStaleEngineRuns } from "./reaper.ts"') &&
    syncSrc.includes("await reapStaleEngineRuns({ userId, now: opts.now })") &&
    syncSrc.indexOf("reapStaleEngineRuns({ userId") < syncSrc.indexOf("prisma.engineSourceRun.create")
);
ok(
  "reaper fails the row (status error + note + finishedAt) and never deletes it",
  reaperSrc.includes('status: "error", error: note, finishedAt: now') &&
    reaperSrc.includes("updateMany(") &&
    !/engineSourceRun\.delete/.test(reaperSrc)
);
ok(
  "reaper is fail-soft (a reaper error never breaks a sync)",
  reaperSrc.includes("} catch (err) {") &&
    reaperSrc.includes('"[engine] stale-run reaper failed:"') &&
    reaperSrc.includes("return { reaped: 0, ids: [], stuckRemaining: -1 }")
);
ok(
  "admin endpoint is admin-only: GET reports stuck runs, POST reaps them",
  reapRoute.includes("isAdminUser(auth.user.id, auth.user.email)") &&
    reapRoute.includes("Admin access required.") &&
    reapRoute.includes("listStuckEngineRuns()") &&
    reapRoute.includes("reapStaleEngineRuns({ note })") &&
    reapRoute.includes("stuckCount")
);

console.log(`\n${passed} passed, ${failed} failed`);
console.log(failed === 0 ? "ALL PASS" : "FAILURES");
process.exit(failed === 0 ? 0 : 1);
