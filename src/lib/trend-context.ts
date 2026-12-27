/**
 * Google Trends demand proof for Refine / PRD prompts (BUILD-PLAN-CLINE-GOOGLE-TRENDS Task 3).
 *
 * Pure: turns stored trend metrics into a factual context block. Real numbers
 * only — geo + date + the labels this app derived from stored traffic buckets.
 * When there is no data the block is empty so the prompt says nothing instead
 * of inventing a percentage.
 */
import { parseTrendHistory, trendExploreUrl, type TrendsPoint } from "./engine/trends-parse.ts";

export type TrendFact = {
  query: string;
  /** Breakout / Rising / New / Steady / Falling ("" when unknown). */
  growth: string;
  geos: string[];
  trafficLabel: string | null;
  points: TrendsPoint[];
  exploreUrl: string;
};

/** Build the fact from one EngineItem's stored metrics (null when empty). */
export function trendFactFromMetrics(
  query: string,
  metrics: Record<string, unknown> | null | undefined
): TrendFact | null {
  const q = String(query ?? "").trim();
  if (!q || !metrics) return null;
  // A "news spike — weak app angle" item is NOT demand proof for an app idea.
  if (Number((metrics as Record<string, unknown>).weak ?? 0) === 1) return null;
  const growth = typeof metrics.growth === "string" ? metrics.growth : "";
  const geosRaw = typeof metrics.geos === "string" ? metrics.geos : typeof metrics.geo === "string" ? metrics.geo : "";
  const geos = geosRaw
    .split(",")
    .map((g) => g.trim().toUpperCase())
    .filter(Boolean);
  const points = parseTrendHistory(metrics.history);
  const trafficLabel = typeof metrics.trafficLabel === "string" ? metrics.trafficLabel : null;
  if (!growth && points.length === 0) return null;
  return { query: q, growth, geos, trafficLabel, points, exploreUrl: trendExploreUrl(q) };
}

/** "" when there is no real data — the prompt then says nothing about trends. */
export function formatTrendContext(fact: TrendFact | null | undefined): string {
  if (!fact || !fact.query) return "";
  if (!fact.growth && fact.points.length === 0) return "";
  const lines: string[] = [];
  lines.push("## Google Trends demand (real data only — no estimates)");
  lines.push(`- Query: "${fact.query}"`);
  if (fact.geos.length) lines.push(`- Geos: ${fact.geos.join(", ")}`);
  if (fact.growth) {
    lines.push(`- Growth label: ${fact.growth} (derived from this app's stored daily traffic buckets)`);
  }
  if (fact.trafficLabel) lines.push(`- Latest traffic bucket: ${fact.trafficLabel} searches`);
  if (fact.points.length) {
    lines.push(
      `- Stored buckets: ${fact.points
        .map((p) => `${p.d} ${p.g} ${p.t > 0 ? `${p.t}+` : "unknown"}`)
        .join("; ")}`
    );
  }
  lines.push(`- Explore: ${fact.exploreUrl}`);
  lines.push(
    "Rules: use these facts as they are — cite the geo and the dates above, never state a percentage or growth number that is not written here, and do not invent trend data when a value is missing."
  );
  return lines.join("\n");
}
