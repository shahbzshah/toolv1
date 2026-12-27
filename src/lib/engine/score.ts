import type { EngineItemInput } from "./sources.ts";

const SOURCE_WEIGHT: Record<string, number> = {
  producthunt: 22,
  github: 20,
  hackernews: 18,
  appstore: 16,
  techcrunch: 14,
  theverge: 12,
  wired: 12,
  gartner: 15,
  forrester: 15,
  googleplay: 10,
  angellist: 10,
  indiehackers: 10,
  // Google Trends is a demand signal (rising searches), not a product post.
  "google-trends": 16,
};

const SIGNAL_TERMS: Array<[RegExp, number]> = [
  [/\bshow hn\b/i, 6],
  [/\b(i|we) (built|made|launched|created)\b/i, 6],
  [/\blaunch(ed|ing)?\b/i, 4],
  [/\bstartup\b/i, 4],
  [/\b(raise|raised|funding|series [a-c]|seed round)\b/i, 4],
  [/\bopen[- ]source\b/i, 4],
  [/\bsaas\b/i, 4],
  [/\b(app|app store|play store|ios|android)\b/i, 3],
  [/\b(web app|website|browser extension)\b/i, 3],
  [/\b(ai|llm|agent|copilot|automation)\b/i, 3],
  [/\b(tool|platform|api|dashboard|marketplace)\b/i, 2],
  [/\b(productivity|finance|health|education|creator|social|gaming)\b/i, 2],
  [/\b(new|trend|report|forecast|survey)\b/i, 1],
];

/**
 * Google Trends demand boost (BUILD-PLAN-CLINE-GOOGLE-TRENDS Task 2):
 * Breakout > "+200%" > Rising > New > Steady > Falling. Accepts both our
 * bucket-derived labels and percentage strings, in case a richer feed lands.
 */
export function trendGrowthBoost(label: unknown): number {
  const raw = String(label ?? "").trim();
  if (!raw) return 0;
  const pct = raw.match(/^\+?\s*(\d+(?:\.\d+)?)\s*%$/);
  if (pct) {
    const n = Number(pct[1]);
    if (n >= 200) return 14;
    if (n >= 100) return 10;
    if (n >= 50) return 6;
    return 3;
  }
  switch (raw.toLowerCase()) {
    case "breakout":
      return 18;
    case "rising":
      return 12;
    case "new":
      return 8;
    case "steady":
      return 4;
    case "falling":
      return -2;
    default:
      return 0;
  }
}

/** Home-market lift: a local (KE) trend is more actionable for this builder. */
export function trendGeoBoost(geo: unknown): number {
  const raw = String(geo ?? "").toUpperCase();
  if (!raw) return 0;
  return raw.split(",").includes("KE") ? 4 : 0;
}

/**
 * "News spike — weak app angle" cap: the junk-shaped fallback items Google's
 * feed forces into the inbox top out here, so any real app-shaped trend
 * (≥ ~12 even after a week of decay) always ranks above them.
 */
export const TREND_WEAK_MAX_SCORE = 10;

/** True for a Trends item kept only as the weak fallback (metrics.weak = 1). */
export function isWeakTrendItem(item: { sourceKey?: string; metrics?: Record<string, unknown> | null }): boolean {
  if (item?.sourceKey !== "google-trends") return false;
  return Number((item.metrics as Record<string, unknown> | null | undefined)?.weak ?? 0) === 1;
}

/**
 * Rank a normalized item 0–100 using recency, engagement, idea-signal terms
 * and source weight. Pure function (tests pass a fixed `now`).
 */
export function computeSignalScore(
  item: Pick<
    EngineItemInput,
    "title" | "summary" | "sourceKey" | "publishedAt" | "metrics" | "tags" | "platformHint" | "type"
  >,
  now: number = Date.now()
): number {
  const isTrend = item.sourceKey === "google-trends";
  // Recency: 35 max, linear over 14 days. Trends decay faster (7 days) so a
  // week-old spike sinks instead of sitting at the top of the inbox.
  let recency = 12;
  if (item.publishedAt instanceof Date && !Number.isNaN(item.publishedAt.getTime())) {
    const ageDays = Math.max(0, (now - item.publishedAt.getTime()) / 86_400_000);
    recency = Math.max(0, 35 * (1 - ageDays / (isTrend ? 7 : 14)));
  }
  const trendBoost = isTrend
    ? trendGrowthBoost(item.metrics?.growth) + trendGeoBoost(item.metrics?.geos ?? item.metrics?.geo)
    : 0;

  // Engagement: logarithmic, 25 max.
  const m = item.metrics ?? {};
  const num = (key: string) => {
    const v = m[key];
    return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
  };
  const engagement = num("points") + num("stars") + num("votes") + num("comments") * 0.5 + num("forks") * 0.5;
  const engagementScore = Math.min(25, Math.log10(1 + engagement) * 8);

  // Idea-signal keywords: 20 max.
  const haystack = `${item.title ?? ""} ${item.summary ?? ""} ${(item.tags ?? []).join(" ")}`;
  let keywordScore = 0;
  for (const [re, weight] of SIGNAL_TERMS) {
    if (re.test(haystack)) keywordScore += weight;
  }
  keywordScore = Math.min(20, keywordScore);

  const sourceScore = SOURCE_WEIGHT[item.sourceKey] ?? 10;
  const platformBonus = item.platformHint && item.platformHint !== "unknown" ? 3 : 0;
  const typeBonus = item.type === "product" || item.type === "repo" ? 3 : item.type === "store" ? 2 : 0;

  const raw =
    recency + engagementScore + keywordScore + sourceScore * 0.4 + platformBonus + typeBonus + trendBoost;
  // Weak "news spike" Trends items are kept only so the inbox is never empty —
  // they rank under every real app-shaped trend and never outscore one.
  if (isWeakTrendItem(item)) {
    return Math.round(Math.max(0, Math.min(TREND_WEAK_MAX_SCORE, raw - 30)) * 10) / 10;
  }
  return Math.round(Math.max(0, Math.min(100, raw)) * 10) / 10;
}
