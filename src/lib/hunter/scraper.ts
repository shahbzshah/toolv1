/**
 * Play Store scraping layer.
 *
 * Thin, polite wrapper around the `google-play-scraper` npm package
 * (same library as the Python service used). Every network call goes
 * through here so rate-limiting and retries live in one place.
 *
 * Ported from the Opportunity Hunter Python service (scraper.py).
 */

import gplay from "google-play-scraper";
import http from "node:http";
import https from "node:https";
import type { AppDetail } from "./scoring";

// Detail fetches run in bounded parallel. Concurrency 10 is the measured
// sweet spot: 20 detail pages in ~2.5-4s vs ~7s at 5, while 20 parallel
// triggers Google throttling (measured slower again).
const DETAIL_CONCURRENCY = 10;
const LANG = "en";
const COUNTRY = "us";

// Shared keep-alive agents. Without them every Play request does a fresh
// TLS handshake, which dominated scan time.
const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 64 });
const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 64 });

// Per-request ceiling + a single retry: a hung socket or one bad response
// must never stall a whole scan, and a quick transient failure still heals.
const REQUEST_OPTIONS = {
  agent: { http: httpAgent, https: httpsAgent },
  timeout: { request: 20_000 },
  retry: { limit: 1 },
};

function parseInstalls(raw: unknown): number {
  // '5,000,000+' -> 5000000. Unknown -> 0.
  if (!raw) return 0;
  const n = parseInt(String(raw).replace(/,/g, "").replace(/\+/g, "").trim(), 10);
  return Number.isNaN(n) ? 0 : n;
}

/** Keyword search. Returns raw result dicts (appId, title, score...). */
export async function searchApps(keyword: string, nHits = 30): Promise<any[]> {
  try {
    return await gplay.search({
      term: keyword,
      num: nHits,
      lang: LANG,
      country: COUNTRY,
      requestOptions: REQUEST_OPTIONS,
    } as any);
  } catch (err) {
    console.warn(`search failed for ${JSON.stringify(keyword)}:`, err);
    return [];
  }
}

/** Full detail dict for one app, or null on failure. */
export async function appDetails(appId: string): Promise<AppDetail | null> {
  try {
    const d: any = await gplay.app({
      appId,
      lang: LANG,
      country: COUNTRY,
      requestOptions: REQUEST_OPTIONS,
    } as any);
    return {
      appId: d.appId,
      title: d.title,
      score: d.score,
      reviews: d.reviews,
      updated: d.updated,
      installs: d.installs,
      installs_num: parseInstalls(d.installs),
      genre: d.genre,
      genreId: d.genreId,
      offersIAP: d.offersIAP ?? null,
      IAPRange: d.IAPRange ?? null,
      adSupported: d.adSupported ?? null,
      price: d.price ?? null,
      priceText: d.priceText ?? null,
      description: typeof d.description === "string" ? d.description : null,
      released: d.released ?? null,
      version: d.version ?? null,
      icon: typeof d.icon === "string" ? d.icon : null,
    };
  } catch (err) {
    console.warn(`detail fetch failed for ${appId}:`, err);
    return null;
  }
}

/** One written review, stripped of everything personal. userName is never
 * stored or displayed anywhere in the app (Play ToS: no harvesting of
 * account names). */
export interface PlayReview {
  id: string;
  date: string;
  score: number;
  text: string;
  version: string | null;
  thumbsUp: number;
  replyText: string | null;
}

/** Fetch reviews for one app (newest by default; "helpful" surfaces the
 * complaints users actually endorse). Capped, best-effort: returns [] on
 * any failure (including 429) — callers must degrade to cached data, never
 * retry aggressively through a block. */
export async function fetchReviews(
  appId: string,
  num = 100,
  sort: "newest" | "helpful" = "newest"
): Promise<PlayReview[]> {
  try {
    const res: any = await gplay.reviews({
      appId,
      sort:
        sort === "helpful"
          ? (gplay as any).sort?.HELPFULNESS ?? 1
          : (gplay as any).sort?.NEWEST ?? 2,
      num: Math.min(num, 200),
      lang: LANG,
      country: COUNTRY,
      requestOptions: REQUEST_OPTIONS,
    } as any);
    const data: any[] = Array.isArray(res?.data) ? res.data : [];
    return data
      .filter((r) => typeof r?.text === "string" && r.text.trim())
      .map((r) => ({
        id: String(r.id ?? ""),
        date: String(r.date ?? ""),
        score: Number(r.score ?? 0),
        text: String(r.text),
        version: r.version ? String(r.version) : null,
        thumbsUp: Number(r.thumbsUp ?? 0),
        replyText: r.replyText ? String(r.replyText) : null,
      }));
  } catch (err) {
    // 429/blocks included: log once, degrade, never hammer.
    console.warn(`reviews fetch failed for ${appId}:`, err);
    return [];
  }
}

// Category chart cache — one in-flight fetch per genre, reused for 10 minutes
// (charts move slowly). A failed fetch is dropped immediately so the next
// scan retries. Capped so a long-lived server can't accumulate maps.
const CHART_TTL_MS = 10 * 60 * 1000;
const CHART_MAX_ENTRIES = 50;
const chartCache = new Map<
  string,
  { at: number; promise: Promise<Map<string, number> | null> }
>();

async function fetchCategoryRanksUncached(
  genreId: string,
  num: number
): Promise<Map<string, number> | null> {
  try {
    const list: any = await gplay.list({
      collection: (gplay as any).collection?.TOP_FREE ?? "TOP_FREE",
      // genreId values ("PRODUCTIVITY", ...) are the lib's category enum
      // members; cast because the lib types the field as its enum.
      category: genreId as any,
      num: Math.min(num, 500),
      lang: LANG,
      country: COUNTRY,
      requestOptions: REQUEST_OPTIONS,
    } as any);
    const ranks = new Map<string, number>();
    (Array.isArray(list) ? list : []).forEach((item: any, i: number) => {
      if (item?.appId) ranks.set(String(item.appId), i + 1);
    });
    return ranks;
  } catch (err) {
    console.warn(`category chart fetch failed for ${genreId}:`, err);
    return null;
  }
}

/**
 * Best-effort category top-free chart: returns a map appId -> 1-based rank
 * for apps found in the chart, or null when the chart can't be fetched.
 * Concurrent callers share one fetch; successful results are cached for
 * 10 minutes.
 */
export async function fetchCategoryRanks(
  genreId: string | null | undefined,
  num = 200
): Promise<Map<string, number> | null> {
  if (!genreId) return null;
  const hit = chartCache.get(genreId);
  if (hit && Date.now() - hit.at < CHART_TTL_MS) return hit.promise;

  const promise = fetchCategoryRanksUncached(genreId, num).then((ranks) => {
    if (!ranks) chartCache.delete(genreId);
    return ranks;
  });
  if (chartCache.size >= CHART_MAX_ENTRIES) {
    const oldest = [...chartCache.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) chartCache.delete(oldest[0]);
  }
  chartCache.set(genreId, { at: Date.now(), promise });
  return promise;
}

/**
 * Fire-and-forget chart warm-up: called the moment a scan learns the
 * dominant genre, so the chart downloads in parallel with the remaining
 * detail fetches instead of serially after them.
 */
export function warmCategoryRanks(genreId: string | null | undefined): void {
  if (!genreId) return;
  void fetchCategoryRanks(genreId).catch(() => null);
}

function isGame(detail: AppDetail): boolean {
  // genreId like GAME_ACTION — we only deal with apps, never games.
  return String(detail.genreId ?? "").toUpperCase().startsWith("GAME_");
}

/**
 * Search a keyword and enrich the top results with full details.
 * Detail fetching is the slow part, so it is capped at maxDetails.
 * Games are skipped.
 */
export async function scanKeyword(
  keyword: string,
  nHits = 30,
  maxDetails = 20
): Promise<AppDetail[]> {
  const results = await searchApps(keyword, nHits);
  const ids = [
    ...new Set(
      results
        .slice(0, maxDetails)
        .map((r) => r.appId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    ),
  ];

  // Bounded-parallel detail fetching with keep-alive connections — measured
  // ~2.5-4s for 20 apps vs ~7s at concurrency 5 with wave sleeps.
  const enriched: AppDetail[] = [];
  let warmed = false;
  for (let i = 0; i < ids.length; i += DETAIL_CONCURRENCY) {
    const batch = ids.slice(i, i + DETAIL_CONCURRENCY);
    const details = await Promise.all(batch.map((id) => appDetails(id)));
    for (const d of details) {
      if (d && !isGame(d)) enriched.push(d);
    }
    // After the first wave we know the dominant genre — warm its category
    // chart now so it downloads alongside the remaining waves instead of
    // serially after them (rankScan asks for the modal genre too).
    if (!warmed && enriched.length > 0) {
      const genreCounts = new Map<string, number>();
      for (const d of enriched) {
        if (d.genreId) genreCounts.set(d.genreId, (genreCounts.get(d.genreId) ?? 0) + 1);
      }
      const modal = [...genreCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      if (modal) {
        warmed = true;
        warmCategoryRanks(modal);
      }
    }
  }
  return enriched;
}
