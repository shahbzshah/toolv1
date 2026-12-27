import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { isTrendsEnabled } from "@/lib/engine/trends";
import { selectTrendSpikes, type TrendSpikeCandidate } from "@/lib/engine/trends-parse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/engine/trends/spikes — Auto-Pilot "Trend spike" cards
 * (BUILD-PLAN-CLINE-GOOGLE-TRENDS Task 4): today's breakout queries with an
 * app angle, deduped, KE first, max 3 per day. Cached data only (the rows the
 * crawl already stored) — never a live Trends call. Fail-soft: [] on error.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  try {
    if (!(await isTrendsEnabled())) return NextResponse.json({ spikes: [] });
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const rows = await prisma.engineItem.findMany({
      where: {
        userId: auth.user.id,
        sourceKey: "google-trends",
        status: { not: "dismissed" },
        fetchedAt: { gte: since },
      },
      orderBy: { signalScore: "desc" },
      take: 50,
      select: {
        id: true,
        title: true,
        url: true,
        summary: true,
        metrics: true,
        signalScore: true,
        fetchedAt: true,
      },
    });

    const candidates: TrendSpikeCandidate[] = [];
    for (const row of rows) {
      let metrics: Record<string, unknown> = {};
      try {
        const parsed = row.metrics ? JSON.parse(row.metrics) : {};
        if (parsed && typeof parsed === "object") metrics = parsed as Record<string, unknown>;
      } catch {
        metrics = {};
      }
      const geos = String(metrics.geos ?? metrics.geo ?? "")
        .split(",")
        .map((g) => g.trim().toUpperCase())
        .filter(Boolean);
      // News-spike fallbacks (weak app angle) are never "Trend spike" cards.
      if (Number(metrics.weak ?? 0) === 1) continue;
      candidates.push({
        id: row.id,
        query: row.title,
        growth: String(metrics.growth ?? ""),
        geos,
        score: row.signalScore,
        url: row.url,
        summary: row.summary,
        fetchedAt: row.fetchedAt.toISOString(),
      });
    }

    const spikes = selectTrendSpikes(candidates, { max: 3 });
    return NextResponse.json({ spikes });
  } catch (err) {
    console.warn(
      "[trends/spikes] failed:",
      err instanceof Error ? err.message.slice(0, 160) : err
    );
    return NextResponse.json({ spikes: [] });
  }
}
