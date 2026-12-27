/**
 * Google Trends demand lookup for Refine (BUILD-PLAN-CLINE-GOOGLE-TRENDS Task 3).
 *
 * Answers "is anyone searching for this?" from what this app actually has:
 * stored trend items (a user's own EngineItems) and, if nothing is stored, one
 * polite collect (the 6h geo cache makes that at most one fetch per geo per
 * 6h). Honest states only: ok / no-data / paused / disabled — never a made-up
 * percentage.
 */
import { prisma } from "@/lib/db";
import { trendFactFromMetrics, type TrendFact } from "@/lib/trend-context";
import { trendExploreUrl } from "./trends-parse.ts";
import { collectTrends, isTrendsEnabled, trendsStatus } from "./trends";

export type TrendDemandStatus = "ok" | "no-data" | "paused" | "disabled";

export type TrendDemand = {
  query: string;
  found: boolean;
  status: TrendDemandStatus;
  fact: TrendFact | null;
  note: string;
  /** The public Trends RSS carries no related-query list — always empty, never faked. */
  related: string[];
  exploreUrl: string;
};

const LOOKUP_TTL_MS = 10 * 60 * 1000;
const lookupCache = new Map<string, { at: number; demand: TrendDemand }>();

function normaliseQuery(raw: string): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
}

function parseMetrics(raw: string | null | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function lookupTrendDemand(
  userId: string,
  rawQuery: string
): Promise<TrendDemand> {
  const query = normaliseQuery(rawQuery);
  const base: TrendDemand = {
    query,
    found: false,
    status: "no-data",
    fact: null,
    note: "",
    related: [],
    exploreUrl: query ? trendExploreUrl(query) : "",
  };
  if (query.length < 3) {
    return { ...base, note: "Type at least 3 characters to check demand." };
  }

  const cacheKey = `${userId}:${query.toLowerCase()}`;
  const hit = lookupCache.get(cacheKey);
  if (hit && Date.now() - hit.at < LOOKUP_TTL_MS) return hit.demand;

  const store = (demand: TrendDemand): TrendDemand => {
    lookupCache.set(cacheKey, { at: Date.now(), demand });
    return demand;
  };

  if (!(await isTrendsEnabled())) {
    return store({
      ...base,
      status: "disabled",
      note: "Google Trends is switched off in Settings — no trend data is being collected.",
    });
  }

  // 1. Stored items for this user (the crawl writes them).
  try {
    const row = await prisma.engineItem.findFirst({
      where: {
        userId,
        sourceKey: "google-trends",
        title: { equals: query, mode: "insensitive" },
      },
      orderBy: { fetchedAt: "desc" },
      select: { title: true, metrics: true, fetchedAt: true },
    });
    if (row) {
      const rowMetrics = parseMetrics(row.metrics);
      const fact = trendFactFromMetrics(row.title, rowMetrics);
      if (fact) {
        return store({
          ...base,
          found: true,
          status: "ok",
          fact,
          note: `From Google Trends daily trending searches (${fact.geos.join(", ") || "global"}) — growth is derived from this app's stored daily traffic buckets.`,
        });
      }
      // Stored, but only as a "news spike — weak app angle" fallback: that is
      // not demand proof for an app, so say so instead of dressing it up.
      if (Number((rowMetrics as Record<string, unknown> | null)?.weak ?? 0) === 1) {
        return store({
          ...base,
          status: "no-data",
          note: `“${query}” only appeared as a news spike (weak app angle) — that is not app demand, so there is nothing to prove.`,
        });
      }
    }
  } catch (err) {
    console.warn(
      "[trends] demand lookup failed to read stored items:",
      err instanceof Error ? err.message.slice(0, 160) : err
    );
  }

  // 2. Not stored yet: one polite collect (6h geo cache inside).
  const circuit = await trendsStatus().catch(() => null);
  if (circuit?.paused) {
    return store({
      ...base,
      status: "paused",
      note: "Google Trends is paused after a rate limit — try again later; other sources are unaffected.",
    });
  }
  try {
    const collected = await collectTrends({ userId });
    const match = collected.items.find(
      (item) => String(item.title ?? "").trim().toLowerCase() === query.toLowerCase()
    );
    if (match) {
      const fact = trendFactFromMetrics(String(match.title), (match.metrics ?? null) as Record<string, unknown> | null);
      if (fact) {
        return store({
          ...base,
          found: true,
          status: "ok",
          fact,
          note: `From Google Trends daily trending searches (${fact.geos.join(", ") || "global"}) — growth is derived from this app's stored daily traffic buckets.`,
        });
      }
    }
  } catch {
    /* collectTrends is fail-soft; fall through to the honest no-data answer */
  }

  return store({
    ...base,
    status: "no-data",
    note: `No Google Trends data for “${query}” in the daily trending feed${
      circuit?.geos?.length ? ` (${circuit.geos.join(", ")})` : ""
    }. Niche keywords often never appear there — there is nothing to prove yet.`,
  });
}
