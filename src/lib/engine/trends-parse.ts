/**
 * Google Trends — pure helpers (BUILD-PLAN-CLINE-GOOGLE-TRENDS Task 1).
 *
 * No network, no DB. The spike (2026-12-27) found: the public RSS
 * (`trends.google.com/trending/rss?geo=KE|US`) answers 200 with 10 items and
 * `ht:approx_traffic`; the old `dailytrends` JSON is 404; the unofficial
 * `explore`/widgetdata JSON answers 429. So RSS is the live route and growth
 * labels are derived from OUR OWN stored traffic history — never invented.
 */
import { decodeEntities, stripHtml } from "./normalize.ts";

export type TrendGrowthLabel = "Breakout" | "Rising" | "Steady" | "Falling" | "New";

export type TrendsEntry = {
  query: string;
  geo: string;
  /** Numeric floor of Google's bucket ("200+" → 200, "1K+" → 1000). 0 = unknown. */
  traffic: number;
  trafficLabel: string;
  publishedAt: Date | null;
  url: string;
};

/** One stored data point: date (YYYY-MM-DD), traffic bucket, geo. */
export type TrendsPoint = { d: string; t: number; g: string };

export const TRENDS_TTL_MS = 6 * 60 * 60 * 1000;
export const TRENDS_PAUSE_MS = 24 * 60 * 60 * 1000;
export const TRENDS_FAIL_PAUSE_MS = 15 * 60 * 1000;
export const TRENDS_MAX_HISTORY = 14;

export function dayKey(value: Date = new Date()): string {
  return value.toISOString().slice(0, 10);
}

/** Google Trends explore link for a query (geo-less so the canonical URL is stable). */
export function trendExploreUrl(query: string): string {
  return `https://trends.google.com/trends/explore?q=${encodeURIComponent(String(query ?? "").trim())}`;
}

/** "200+" → 200, "1K+" → 1000, "1.5K+" → 1500, junk → 0. */
export function trafficBucket(label: string): number {
  const m = String(label ?? "")
    .replace(/,/g, "")
    .match(/(\d+(?:\.\d+)?)\s*([kmb])?/i);
  if (!m) return 0;
  const n = Number(m[1]);
  if (!Number.isFinite(n) || n <= 0) return 0;
  const unit = (m[2] ?? "").toLowerCase();
  const mult = unit === "k" ? 1_000 : unit === "m" ? 1_000_000 : unit === "b" ? 1_000_000_000 : 1;
  return Math.round(n * mult);
}

function tagText(block: string, name: string): string {
  const re = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i");
  const m = block.match(re);
  return m ? decodeEntities(m[1]).trim() : "";
}

/**
 * Parse the daily trending-searches RSS. Only the fields Google actually
 * sends: the query, the approximate-traffic bucket and the pub date.
 */
export function parseTrendsRss(xml: string, geo: string): TrendsEntry[] {
  const g = String(geo ?? "").trim().toUpperCase();
  const blocks = String(xml ?? "").match(/<item(?:\s[^>]*)?>[\s\S]*?<\/item>/gi) ?? [];
  const seen = new Set<string>();
  const out: TrendsEntry[] = [];
  for (const block of blocks) {
    const query = stripHtml(tagText(block, "title")).replace(/\s+/g, " ").trim();
    if (!query) continue;
    const key = query.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const trafficLabel = stripHtml(tagText(block, "ht:approx_traffic")).trim();
    const pubRaw = tagText(block, "pubDate");
    const publishedAt = pubRaw ? new Date(pubRaw) : null;
    out.push({
      query,
      geo: g,
      traffic: trafficBucket(trafficLabel),
      trafficLabel: trafficLabel || "unknown",
      publishedAt: publishedAt && !Number.isNaN(publishedAt.getTime()) ? publishedAt : null,
      url: trendExploreUrl(query),
    });
  }
  return out;
}

/**
 * Parse the legacy `dailytrends` JSON shape (`)]}'` prefix + default.
 * The endpoint answers 404 since 2026-12 — kept for the documented shape and
 * in case it comes back; the adapter never depends on it.
 */
export function parseDailyTrendsJson(raw: string, geo: string): TrendsEntry[] {
  const g = String(geo ?? "").trim().toUpperCase();
  let json: unknown;
  try {
    json = JSON.parse(String(raw ?? "").replace(/^\)\]\}'\s*/, ""));
  } catch {
    return [];
  }
  const days = (json as { default?: { trendingSearchesDays?: unknown } })?.default?.trendingSearchesDays;
  if (!Array.isArray(days)) return [];
  const out: TrendsEntry[] = [];
  const seen = new Set<string>();
  for (const day of days) {
    const rows = (day as { trendingSearches?: unknown })?.trendingSearches;
    if (!Array.isArray(rows)) continue;
    for (const row of rows) {
      const r = row as { title?: { query?: string }; formattedTraffic?: string };
      const query = String(r?.title?.query ?? "").trim();
      if (!query || seen.has(query.toLowerCase())) continue;
      seen.add(query.toLowerCase());
      const trafficLabel = String(r?.formattedTraffic ?? "").trim();
      out.push({
        query,
        geo: g,
        traffic: trafficBucket(trafficLabel),
        trafficLabel: trafficLabel || "unknown",
        publishedAt: null,
        url: trendExploreUrl(query),
      });
    }
  }
  return out;
}

/* ------------------------------------------------------------ growth label -- */

/**
 * Growth label for a query in one geo, from OUR stored history only:
 * no earlier point → "New"; ≥2.5× the previous bucket → "Breakout"; higher →
 * "Rising"; lower → "Falling"; flat → "Steady". A coarse traffic bucket can
 * only prove a jump — never a fabricated percentage.
 */
export function growthLabelFor(
  history: TrendsPoint[],
  geo: string,
  traffic: number,
  today: string
): TrendGrowthLabel {
  const prior = (history ?? [])
    .filter((p) => p && p.g === geo && p.t > 0 && p.d < today)
    .sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : 0))
    .pop();
  if (!prior) return "New";
  if (traffic <= 0) return "Steady";
  const ratio = traffic / prior.t;
  if (ratio >= 2.5) return "Breakout";
  if (ratio > 1.15) return "Rising";
  if (ratio < 0.87) return "Falling";
  return "Steady";
}

const GROWTH_RANK: Record<TrendGrowthLabel, number> = {
  Breakout: 5,
  Rising: 4,
  New: 3,
  Steady: 2,
  Falling: 1,
};

/** The loudest label across geos for one query. */
export function strongestGrowth(labels: Array<TrendGrowthLabel | string>): TrendGrowthLabel {
  let best: TrendGrowthLabel = "Steady";
  let bestRank = -1;
  for (const raw of labels ?? []) {
    const label = String(raw) as TrendGrowthLabel;
    const rank = GROWTH_RANK[label] ?? 0;
    if (rank > bestRank) {
      best = label;
      bestRank = rank;
    }
  }
  return bestRank < 0 ? "Steady" : best;
}

/* -------------------------------------------------------------- junk filter -- */

export type TrendAngle = "app" | "borderline" | "junk";

const SPORTS_RE =
  /\b(vs\.?|fixtures?|highlights?|live score|scorecard|line ?up|squad|premier league|la ?liga|serie a|champions league|world cup|nba|nfl|mlb|nhl|ufc|boxing|f1|grand prix|match|kick ?off|full time)\b/i;
const ENTERTAINMENT_RE =
  /\b(season \d+|episode \d+|trailer|teaser|box office|actor|actress|singer|rapper|album|net worth|wedding|divorce|pregnan\w*|baby name|died|dies|death|funeral|obituary|born|girlfriend|boyfriend)\b/i;
const NEWS_RE =
  /\b(election|president|prime minister|minister|senator|congress|parliament|war|missile|army|military|police|arrest\w*|court|verdict|lawsuit|protest|strike|tariff|sanctions|invasion|coup|ambassador|regime|ceasefire|offensive|downplay\w*|troops|airstrike|militant\w*|trump|biden|putin|zelensky|netanyahu|khamenei|modi|ruto|museveni|kagame)\b/i;
const INFO_RE =
  /\b(weather|temperature|forecast|sunrise|sunset|clock|news|meaning|translate|definition|synonym|zodiac|horoscope|lottery|powerball|mega millions|jackpot|winning numbers)\b/i;
const APP_RE =
  /\b(app|apps|software|tool|tools|generator|maker|builder|tracker|planner|calculator|converter|editor|template|templates|dashboard|api|sdk|plugin|extension|widget|saas|platform|automation|chatbot|assistant|copilot|erp|crm|pos|invoice|invoicing|budget|budgeting|expense|expenses|payroll|resume|portfolio|scheduler|booking|checklist|manager|management|monitor|downloader|compress|form|forms|survey|quiz|store|shop|marketplace|how to|tutorial|pricing|cheap|script)\b/i;

/**
 * Does this fifteen-minutes-of-fame query have an app/tool/problem angle?
 * Clear junk (sports fixtures, celebrity news, lottery results, one-day news
 * spikes) is dropped; clear app-shaped queries pass; everything else is
 * "borderline" and only kept when the AI classifies it (cached).
 */
export function trendAppAngle(query: string): TrendAngle {
  const q = String(query ?? "").trim();
  if (q.length < 3) return "junk";
  const app = APP_RE.test(q);
  const junkish = SPORTS_RE.test(q) || ENTERTAINMENT_RE.test(q) || NEWS_RE.test(q) || INFO_RE.test(q);
  if (app && !junkish) return "app";
  if (app && junkish) return "borderline";
  if (junkish) return "junk";
  return "borderline";
}

/* ------------------------------------------- T4: Hunter badge + spike cards */

export type TrendBadge = { query: string; growth: TrendGrowthLabel; geos: string[] };

function normKeyword(value: string): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Hunter badge (Task 4): a Play Store keyword whose trend is rising or in
 * breakout. Cached lookup against stored trend items only (no network), and
 * only the two loud labels earn a badge.
 */
export function trendBadgeForKeyword(
  keyword: string,
  trends: TrendBadge[]
): TrendBadge | null {
  const k = normKeyword(keyword);
  if (k.length < 3) return null;
  let best: TrendBadge | null = null;
  for (const t of trends ?? []) {
    const q = normKeyword(t.query);
    if (q.length < 3) continue;
    const matched =
      q === k || (q.length >= 4 && k.includes(q)) || (k.length >= 4 && q.includes(k));
    if (!matched) continue;
    if (!best || (GROWTH_RANK[t.growth] ?? 0) > (GROWTH_RANK[best.growth] ?? 0)) best = t;
  }
  if (!best) return null;
  return best.growth === "Breakout" || best.growth === "Rising" ? best : null;
}

/* --------------------------------------- "news spike" fallback (empty inbox) */

/** How many non-app (junk-shaped) entries each geo keeps as a weak fallback. */
export const TRENDS_WEAK_PER_GEO = 3;

/** Stable key for one entry inside the selection pass. */
export function trendEntryKey(entry: { geo: string; query: string }): string {
  return `${String(entry.geo ?? "").toUpperCase()}|${String(entry.query ?? "").trim().toLowerCase()}`;
}

export type SelectedTrendEntry = { entry: TrendsEntry; weak: boolean };

/**
 * Which entries become ideas. App-shaped entries (or AI-accepted borderline
 * ones) ALWAYS pass and stay normal. On top of that, every geo keeps its top
 * N (Google's own feed order) of the remaining entries as a weak
 * "news spike — weak app angle" fallback — so a day where the whole feed is
 * celebrity/sports still lands 3 items per geo instead of an empty inbox.
 * Weak entries are scored low (see score.ts) and never earn a Hunter badge,
 * spike card or demand-proof citation.
 */
export function selectTrendEntries(
  entries: TrendsEntry[],
  opts: {
    accepted?: Set<string>;
    accept?: (entry: TrendsEntry) => boolean;
    maxWeakPerGeo?: number;
  } = {}
): { selected: SelectedTrendEntry[]; dropped: number } {
  const list = (entries ?? []).filter(Boolean);
  const maxWeak = Math.max(0, Math.min(10, opts.maxWeakPerGeo ?? TRENDS_WEAK_PER_GEO));
  const accepted =
    opts.accepted ??
    new Set(
      list
        .filter((e) => (opts.accept ? opts.accept(e) : trendAppAngle(e.query) === "app"))
        .map((e) => trendEntryKey(e))
    );

  const selected: SelectedTrendEntry[] = [];
  const used = new Set<string>();
  for (const entry of list) {
    const key = trendEntryKey(entry);
    if (!accepted.has(key) || used.has(key)) continue;
    used.add(key);
    selected.push({ entry, weak: false });
  }
  const weakPerGeo = new Map<string, number>();
  for (const entry of list) {
    const key = trendEntryKey(entry);
    if (used.has(key)) continue;
    const geo = String(entry.geo ?? "").toUpperCase();
    const count = weakPerGeo.get(geo) ?? 0;
    if (count >= maxWeak) continue;
    weakPerGeo.set(geo, count + 1);
    used.add(key);
    selected.push({ entry, weak: true });
  }
  return { selected, dropped: list.length - selected.length };
}

/**
 * One-line UI notice for the Trends source (Task 5): "" when healthy, the
 * paused message when the breaker tripped, the off message when the kill
 * switch is down. Other sources are always called out as unaffected.
 */
export function trendSourceNotice(status: {
  enabled?: boolean;
  paused?: boolean;
  reason?: string | null;
}): string {
  if (status.enabled === false) {
    return "Google Trends is off (kill switch) — its items are hidden; other sources unaffected.";
  }
  if (status.paused) {
    return String(status.reason ?? "").toLowerCase().includes("rate limit")
      ? "Google Trends paused (rate limit) — other sources unaffected. It resumes automatically."
      : "Google Trends paused after repeated failures — other sources unaffected. It resumes automatically.";
  }
  return "";
}

export type TrendSpikeCandidate = {
  id: string;
  query: string;
  growth: string;
  geos: string[];
  score: number;
  url?: string | null;
  summary?: string | null;
  fetchedAt?: string | null;
};

/**
 * Auto-Pilot "Trend spike" cards (Task 4): breakout queries with an app angle,
 * deduped by query, KE first, capped at `max` per day (3).
 */
export function selectTrendSpikes(
  rows: TrendSpikeCandidate[],
  opts: { max?: number } = {}
): TrendSpikeCandidate[] {
  const max = Math.max(1, Math.min(3, opts.max ?? 3));
  const seen = new Set<string>();
  const picked: TrendSpikeCandidate[] = [];
  const sorted = [...(rows ?? [])].sort((a, b) => {
    const aKe = (a.geos ?? []).map((g) => g.toUpperCase()).includes("KE") ? 1 : 0;
    const bKe = (b.geos ?? []).map((g) => g.toUpperCase()).includes("KE") ? 1 : 0;
    if (aKe !== bKe) return bKe - aKe; // KE first
    return (b.score ?? 0) - (a.score ?? 0);
  });
  for (const row of sorted) {
    if (String(row.growth ?? "") !== "Breakout") continue;
    const key = normKeyword(row.query);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    picked.push(row);
    if (picked.length >= max) break;
  }
  return picked;
}


/* -------------------------------------------------------- cache + circuit -- */

export type TrendsGeoCache = { at: number; entries: TrendsEntry[] };

export function readGeoCache(
  cache: Map<string, TrendsGeoCache>,
  geo: string,
  now: number,
  ttlMs: number = TRENDS_TTL_MS
): { entries: TrendsEntry[]; fresh: boolean; at: number } | null {
  const hit = cache.get(geo);
  if (!hit) return null;
  return { entries: hit.entries, fresh: now - hit.at < ttlMs, at: hit.at };
}

export function writeGeoCache(
  cache: Map<string, TrendsGeoCache>,
  geo: string,
  entries: TrendsEntry[],
  now: number
): void {
  cache.set(geo, { at: now, entries });
}

export type TrendsCircuit = {
  pausedUntil: number | null;
  reason: string | null;
  failStreak: number;
  lastStatus: number | null;
};

export const EMPTY_CIRCUIT: TrendsCircuit = {
  pausedUntil: null,
  reason: null,
  failStreak: 0,
  lastStatus: null,
};

export function isCircuitPaused(circuit: TrendsCircuit | null | undefined, now: number): boolean {
  return !!circuit?.pausedUntil && circuit.pausedUntil > now;
}

/**
 * Circuit breaker: 429/403 pauses the source for 24h (auto-resume when the
 * pause expires); three failures in a row pause it for 15 minutes so a broken
 * endpoint is never hammered.
 */
export function registerTrendsFailure(
  circuit: TrendsCircuit | null | undefined,
  info: { status?: number | null; message?: string },
  now: number
): TrendsCircuit {
  const base = circuit ?? EMPTY_CIRCUIT;
  const status = Number.isFinite(Number(info.status)) ? Number(info.status) : null;
  const failStreak = (base.failStreak ?? 0) + 1;
  if (status === 429 || status === 403) {
    return {
      pausedUntil: now + TRENDS_PAUSE_MS,
      reason: "rate limit",
      failStreak,
      lastStatus: status,
    };
  }
  if (failStreak >= 3) {
    return {
      pausedUntil: now + TRENDS_FAIL_PAUSE_MS,
      reason: String(info.message ?? "repeated failures").slice(0, 160),
      failStreak,
      lastStatus: status,
    };
  }
  return {
    pausedUntil: base.pausedUntil ?? null,
    reason: base.reason ?? null,
    failStreak,
    lastStatus: status,
  };
}

export function registerTrendsSuccess(): TrendsCircuit {
  return { ...EMPTY_CIRCUIT };
}

/* ------------------------------------------------------- growth history -- */

export type TrendCandidate = { geo: string; traffic: number; trafficLabel: string; date: string };

/** Parse `metrics.history` (a JSON string) defensively. */
export function parseTrendHistory(value: unknown): TrendsPoint[] {
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (p): p is TrendsPoint =>
        !!p &&
        typeof p === "object" &&
        typeof (p as TrendsPoint).d === "string" &&
        typeof (p as TrendsPoint).g === "string" &&
        typeof (p as TrendsPoint).t === "number"
    );
  } catch {
    return [];
  }
}

/**
 * Merge today's traffic buckets into the stored history and derive the growth
 * label from it. Deduped per (date, geo), capped at TRENDS_MAX_HISTORY points
 * so a long-lived idea keeps a bounded sparkline.
 */
export function mergeTrendMetrics(
  prevMetrics: Record<string, unknown> | null | undefined,
  candidates: TrendCandidate[]
): Record<string, number | string | null> {
  const history = parseTrendHistory(prevMetrics?.history);
  const labelByGeo = new Map<string, TrendGrowthLabel>();

  for (const c of candidates ?? []) {
    if (!c?.geo || !c?.date) continue;
    const before = history.filter((p) => !(p.d === c.date && p.g === c.geo));
    labelByGeo.set(
      c.geo,
      growthLabelFor(before, c.geo, Number(c.traffic) || 0, c.date)
    );
    const already = history.find((p) => p.d === c.date && p.g === c.geo);
    if (already) {
      already.t = Number(c.traffic) || already.t;
    } else {
      history.push({ d: c.date, t: Number(c.traffic) || 0, g: c.geo });
    }
  }

  history.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.g.localeCompare(b.g)));
  const trimmed = history.slice(-TRENDS_MAX_HISTORY);

  const latest = [...(candidates ?? [])]
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.geo.localeCompare(b.geo)))
    .pop();
  const geos = [...new Set(trimmed.map((p) => p.g))].slice(0, 6);

  return {
    growth: strongestGrowth([...labelByGeo.values()]),
    geo: latest?.geo ?? geos[geos.length - 1] ?? "",
    geos: geos.join(","),
    traffic: latest?.traffic ?? 0,
    trafficLabel: latest?.trafficLabel ?? "unknown",
    date: latest?.date ?? "",
    history: JSON.stringify(trimmed),
  };
}

