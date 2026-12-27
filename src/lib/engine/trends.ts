/**
 * Google Trends source (BUILD-PLAN-CLINE-GOOGLE-TRENDS Task 1).
 *
 * Public RSS only (`trends.google.com/trending/rss?geo=…` — the only route the
 * spike found alive). Polite by construction: one fetch per geo per 6h cached
 * in memory, a circuit breaker that pauses the source for 24h on 429/403, a
 * stale-on-failure fallback, and a kill switch (admin setting or env). Every
 * failure is soft — Trends must never break a crawl, Refine or Hunter.
 */
import { getSetting, setSetting } from "@/lib/settings";
import { chat } from "@/lib/ai";
import { safeFetchText } from "./fetch.ts";
import {
  EMPTY_CIRCUIT,
  dayKey,
  isCircuitPaused,
  mergeTrendMetrics,
  parseTrendHistory,
  parseTrendsRss,
  readGeoCache,
  registerTrendsFailure,
  registerTrendsSuccess,
  strongestGrowth,
  selectTrendEntries,
  trendAppAngle,
  trendEntryKey,
  trendExploreUrl,
  type SelectedTrendEntry,
  writeGeoCache,
  type TrendCandidate,
  type TrendsCircuit,
  type TrendsEntry,
  type TrendsGeoCache,
} from "./trends-parse.ts";
import type { EngineItemInput } from "./sources.ts";

export const TRENDS_SOURCE_KEY = "google-trends";
const TRENDS_HOSTS = ["trends.google.com"];
export const DEFAULT_TRENDS_GEOS = ["KE", "US"];
const CLASSIFY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_BORDERLINE_CLASSIFIED = 5;

const geoCache = new Map<string, TrendsGeoCache>();
let circuit: TrendsCircuit = { ...EMPTY_CIRCUIT };
let circuitLoadedAt = 0;
const classifyCache = new Map<string, { yes: boolean; at: number }>();

/** Kill switch: admin setting (GOOGLE_TRENDS_ENABLED) then env. Default ON. */
export async function isTrendsEnabled(): Promise<boolean> {
  let raw: string | null = null;
  try {
    raw = await getSetting("GOOGLE_TRENDS_ENABLED");
  } catch {
    raw = null;
  }
  const value = String(raw ?? process.env.GOOGLE_TRENDS_ENABLED ?? "").trim().toLowerCase();
  if (!value) return true;
  return !(value === "off" || value === "false" || value === "0" || value === "no");
}

/** Geos to fetch: admin setting (GOOGLE_TRENDS_GEOS) → default KE, US. */
export async function getTrendsGeos(): Promise<string[]> {
  let raw: string | null = null;
  try {
    raw = await getSetting("GOOGLE_TRENDS_GEOS");
  } catch {
    raw = null;
  }
  const source = String(raw ?? "").trim();
  if (!source) return [...DEFAULT_TRENDS_GEOS];
  const geos = source
    .split(/[,\s]+/)
    .map((g) => g.trim().toUpperCase())
    .filter((g) => /^[A-Z]{2}$/.test(g));
  return geos.length > 0 ? [...new Set(geos)].slice(0, 6) : [...DEFAULT_TRENDS_GEOS];
}

async function loadCircuit(nowMs: number): Promise<TrendsCircuit> {
  if (nowMs - circuitLoadedAt < 60_000) return circuit;
  try {
    const raw = await getSetting("GOOGLE_TRENDS_CIRCUIT");
    if (raw) {
      const parsed = JSON.parse(raw) as TrendsCircuit;
      if (parsed && typeof parsed === "object") circuit = { ...EMPTY_CIRCUIT, ...parsed };
    }
  } catch {
    /* advisory state only */
  }
  circuitLoadedAt = nowMs;
  return circuit;
}

async function saveCircuit(next: TrendsCircuit): Promise<void> {
  circuit = next;
  circuitLoadedAt = Date.now();
  try {
    await setSetting("GOOGLE_TRENDS_CIRCUIT", JSON.stringify(next));
  } catch {
    /* the in-memory breaker still protects this instance */
  }
}

function statusFromError(message: string): number | null {
  const m = String(message ?? "").match(/\b(4\d\d|5\d\d)\b/);
  return m ? Number(m[1]) : null;
}

async function fetchGeo(geo: string): Promise<TrendsEntry[]> {
  const url = `https://trends.google.com/trending/rss?geo=${encodeURIComponent(geo)}`;
  const { text } = await safeFetchText(url, {
    allowedHosts: TRENDS_HOSTS,
    timeoutMs: 8_000,
    maxBytes: 400_000,
  });
  return parseTrendsRss(text, geo);
}

/** Borderline queries only: cached YES/NO from the model. Never throws. */
async function classifyBorderline(query: string, userId?: string | null): Promise<boolean> {
  const key = query.toLowerCase();
  const hit = classifyCache.get(key);
  if (hit && Date.now() - hit.at < CLASSIFY_TTL_MS) return hit.yes;
  if (!userId) return false;
  try {
    const reply = await chat(
      [
        {
          role: "system",
          content:
            "You filter search-trend queries for app opportunities. Answer strictly YES or NO: could a person want an app, tool or software for this query (a problem to solve, a task to help with, a product to use)? Celebrity, sports fixture, news, weather or lottery queries are NO.",
        },
        { role: "user", content: String(query).slice(0, 120) },
      ],
      { temperature: 0, maxTokens: 4, userId, timeoutMs: 12_000 }
    );
    const yes = /\byes\b/i.test(reply);
    classifyCache.set(key, { yes, at: Date.now() });
    return yes;
  } catch {
    return false;
  }
}

export type TrendsCollectResult = {
  items: EngineItemInput[];
  geos: string[];
  /** At least one geo was served from an expired cache because the fetch failed. */
  stale: boolean;
  /** The source is paused by the circuit breaker (or switched off). */
  paused: boolean;
  reason: string | null;
  dropped: number;
};

/**
 * Fetch + filter + normalize. Never throws: a Trends outage returns [] (or
 * stale cached entries) and never breaks the rest of the crawl.
 */
export async function collectTrends(
  opts: { now?: Date; userId?: string | null; classify?: boolean } = {}
): Promise<TrendsCollectResult> {
  const now = opts.now ?? new Date();
  const nowMs = now.getTime();
  const today = dayKey(now);
  const empty = (patch: Partial<TrendsCollectResult>): TrendsCollectResult => ({
    items: [],
    geos: [],
    stale: false,
    paused: false,
    reason: null,
    dropped: 0,
    ...patch,
  });

  if (!(await isTrendsEnabled())) return empty({ reason: "disabled" });

  const geos = await getTrendsGeos();
  const cur = await loadCircuit(nowMs);
  if (isCircuitPaused(cur, nowMs)) {
    return empty({ geos, paused: true, reason: cur.reason });
  }

  const entries: TrendsEntry[] = [];
  let stale = false;
  let anyFail = false;
  let failStatus: number | null = null;
  let failMessage = "";

  for (const geo of geos) {
    const hit = readGeoCache(geoCache, geo, nowMs);
    if (hit?.fresh) {
      entries.push(...hit.entries);
      continue;
    }
    try {
      const fresh = await fetchGeo(geo);
      writeGeoCache(geoCache, geo, fresh, nowMs);
      entries.push(...fresh);
    } catch (err) {
      anyFail = true;
      failMessage = err instanceof Error ? err.message : "Trends fetch failed.";
      failStatus = statusFromError(failMessage);
      if (hit) {
        // Serve stale rather than nothing — flagged below.
        entries.push(...hit.entries);
        stale = true;
      }
    }
  }

  if (anyFail) {
    await saveCircuit(registerTrendsFailure(cur, { status: failStatus, message: failMessage }, nowMs));
    if (failStatus === 429 || failStatus === 403) {
      // A rate limit pauses the source; stale entries are still served once.
      console.warn(`[trends] paused 24h after HTTP ${failStatus}`);
    }
  } else if (entries.length > 0) {
    await saveCircuit(registerTrendsSuccess());
  }

  // Junk filter: app-shaped queries pass as normal ideas; borderline asks the
  // model (cached); everything else is junk — EXCEPT each geo's top 3, which
  // are kept as a weak "news spike" fallback so a day of all-celebrity RSS
  // still lands 3 items per geo instead of an empty inbox.
  const accepted = new Set<string>();
  let classified = 0;
  for (const entry of entries) {
    const angle = trendAppAngle(entry.query);
    if (angle === "app") {
      accepted.add(trendEntryKey(entry));
      continue;
    }
    if (angle === "junk") continue;
    if (opts.classify !== false && classified < MAX_BORDERLINE_CLASSIFIED) {
      classified += 1;
      if (await classifyBorderline(entry.query, opts.userId ?? null)) {
        accepted.add(trendEntryKey(entry));
      }
    }
  }
  const { selected, dropped } = selectTrendEntries(entries, { accepted });

  // One item per query (any geo): the canonical explore URL makes the sync
  // upsert key stable across geos and days.
  const groups = new Map<string, SelectedTrendEntry[]>();
  for (const pick of selected) {
    const list = groups.get(pick.entry.url) ?? [];
    list.push(pick);
    groups.set(pick.entry.url, list);
  }

  const items: EngineItemInput[] = [];
  for (const [url, picks] of groups) {
    const list = picks.map((p) => p.entry);
    // Weak only when EVERY geo that surfaced it is a news spike — one real
    // app-shaped sighting makes the idea a normal one.
    const weak = picks.every((p) => p.weak);
    const candidates: TrendCandidate[] = list.map((e) => ({
      geo: e.geo,
      traffic: e.traffic,
      trafficLabel: e.trafficLabel,
      date: dayKey(e.publishedAt ?? now),
    }));
    const metrics: Record<string, number | string | null> = {
      ...mergeTrendMetrics(null, candidates),
      weak: weak ? 1 : 0,
    };
    const geoLabels = [...new Set(list.map((e) => e.geo))];
    const growth = String(metrics.growth ?? "New");
    const latest = [...list].sort(
      (a, b) => (a.publishedAt?.getTime() ?? 0) - (b.publishedAt?.getTime() ?? 0)
    )[list.length - 1];
    items.push({
      sourceKey: "google-trends",
      externalId: `trend:${latest.query.toLowerCase()}`,
      type: "trend",
      title: latest.query,
      url,
      summary: weak
        ? `Google Trends ${geoLabels.join("/")} — ${latest.trafficLabel} searches · news spike — weak app angle${
            latest.publishedAt ? ` (${dayKey(latest.publishedAt)})` : ""
          }`
        : `Google Trends ${geoLabels.join("/")} — ${latest.trafficLabel} searches · ${growth}${
            latest.publishedAt ? ` (${dayKey(latest.publishedAt)})` : ""
          }`,
      tags: [
        "google trends",
        ...geoLabels.map((g) => g.toLowerCase()),
        weak ? "news spike" : growth.toLowerCase(),
      ],
      publishedAt: latest.publishedAt ?? now,
      metrics,
    });
  }

  return { items, geos, stale, paused: false, reason: anyFail ? failMessage : null, dropped };
}

/** Adapter entry point for the Idea Engine sync. */
export async function fetchTrendsItems(
  opts: { now?: Date; userId?: string | null } = {}
): Promise<EngineItemInput[]> {
  const result = await collectTrends(opts);
  return result.items;
}

/** Admin status payload (Settings → Google Trends, Task 5). */
export async function trendsStatus(): Promise<{
  enabled: boolean;
  geos: string[];
  paused: boolean;
  pausedUntil: string | null;
  reason: string | null;
  lastStatus: number | null;
  failStreak: number;
  cached: Array<{ geo: string; at: string; items: number; fresh: boolean }>;
}> {
  const nowMs = Date.now();
  const cur = await loadCircuit(nowMs);
  const enabled = await isTrendsEnabled();
  const geos = await getTrendsGeos();
  const cached = geos.map((geo) => {
    const hit = readGeoCache(geoCache, geo, nowMs);
    return {
      geo,
      at: hit ? new Date(hit.at).toISOString() : "",
      items: hit?.entries.length ?? 0,
      fresh: !!hit?.fresh,
    };
  });
  return {
    enabled,
    geos,
    paused: isCircuitPaused(cur, nowMs),
    pausedUntil: cur.pausedUntil ? new Date(cur.pausedUntil).toISOString() : null,
    reason: cur.reason,
    lastStatus: cur.lastStatus,
    failStreak: cur.failStreak ?? 0,
    cached,
  };
}

export { parseTrendHistory, strongestGrowth, trendExploreUrl };

