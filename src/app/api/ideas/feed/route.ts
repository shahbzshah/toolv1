import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { prisma } from "@/lib/db";
import { poolFor } from "@/lib/scout/files";
import { ENGINE_SOURCES } from "@/lib/engine/sources";
import type { FeedCounts, FeedItem, FeedSource } from "@/lib/ideas/types";
import { trendBadgeForKeyword, type TrendBadge } from "@/lib/engine/trends-parse";
import { isTrendsEnabled } from "@/lib/engine/trends";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ENGINE_LABEL: Record<string, string> = Object.fromEntries(
  ENGINE_SOURCES.map((s) => [s.key, s.label])
);

/** Which Ideas chip an engine source feeds into. */
function sourceForEngine(key: string): FeedSource {
  if (key === "googleplay" || key === "appstore") return "playstore";
  if (key === "hackernews") return "hackernews";
  if (key === "producthunt") return "producthunt";
  if (key === "github") return "github";
  if (key === "google-trends") return "trends";
  if (key === "manual") return "added";
  return "news";
}

const oneLine = (s: string | null | undefined, max = 240): string => {
  const t = String(s || "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  // Word-boundary clip with an ellipsis — a hard slice left card descriptions
  // ending mid-sentence ("…with personality. W").
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.!?–—-]+$/u, "") + "…";
};

/**
 * GET /api/ideas/feed — the one inbox: every idea the app has collected for
 * the signed-in user, normalised from all three sources:
 *   1. Play Store keyword scans (deduped one row per app + keyword, bookmarks kept),
 *   2. the daily crawl digests (Reddit, Hacker News, Product Hunt, GitHub),
 *   3. Idea Engine items (news feeds, app stores, HN, GitHub, added-by-you).
 * ?countsOnly=1 skips the item list (used by the Home radar numbers).
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const userId = auth.user.id;
  const countsOnly = new URL(req.url).searchParams.get("countsOnly") === "1";

  try {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const todayIso = new Date().toISOString().slice(0, 10);

    const items: FeedItem[] = [];
    let newToday = 0;
    // Kill switch: when Google Trends is off its items are hidden cleanly.
    const trendsOn = await isTrendsEnabled().catch(() => true);

    // Hunter trend badge (Google Trends Task 4): a cached lookup against this
    // user's own stored trend items only — no live Trends call, bounded to the
    // first 20 keywords, fail-soft (no badge on any error).
    let trendBadges: TrendBadge[] = [];
    try {
      const trendRows = await prisma.engineItem.findMany({
        where: {
          userId,
          sourceKey: "google-trends",
          fetchedAt: { gte: new Date(Date.now() - 14 * 86_400_000) },
        },
        select: { title: true, metrics: true },
        orderBy: { fetchedAt: "desc" },
        take: 120,
      });
      trendBadges = trendRows
        .map((row) => {
          let metrics: Record<string, unknown> = {};
          try {
            const parsed = row.metrics ? JSON.parse(row.metrics) : {};
            if (parsed && typeof parsed === "object") metrics = parsed as Record<string, unknown>;
          } catch {
            metrics = {};
          }
          const growth = String(metrics.growth ?? "");
          if (!growth) return null;
          // News-spike fallbacks are not app signal — no Hunter badge for them.
          if (Number(metrics.weak ?? 0) === 1) return null;
          const geos = String(metrics.geos ?? metrics.geo ?? "")
            .split(",")
            .map((g) => g.trim().toUpperCase())
            .filter(Boolean);
          return { query: row.title, growth, geos } as TrendBadge;
        })
        .filter((b): b is TrendBadge => !!b);
    } catch {
      trendBadges = [];
    }

    // 1. Play Store opportunities (this user's scans only; one row per app + keyword).
    const oppRows = await prisma.opportunity.findMany({
      where: { scanJob: { userId } },
      select: {
        id: true,
        appId: true,
        title: true,
        score: true,
        url: true,
        summary: true,
        category: true,
        isBookmarked: true,
        createdAt: true,
        scanJob: { select: { keyword: true, createdAt: true } },
      },
    });
    const best = new Map<string, (typeof oppRows)[number]>();
    for (const r of oppRows) {
      const key = `${r.appId}|${r.scanJob?.keyword ?? ""}`;
      const prev = best.get(key);
      if (
        !prev ||
        (r.isBookmarked && !prev.isBookmarked) ||
        (r.isBookmarked === prev.isBookmarked && r.createdAt > prev.createdAt)
      ) {
        best.set(key, r);
      }
    }
    let trendLookups = 0;
    for (const r of best.values()) {
      if (r.scanJob && r.scanJob.createdAt >= startOfDay) newToday += 1;
      const sc = Math.round(r.score);
      // Trend badge on the Hunter opportunity when its keyword is rising or in
      // breakout — at most 20 keyword lookups per feed call.
      let trendBadge: string | null = null;
      const keyword = r.scanJob?.keyword ?? "";
      if (keyword && trendLookups < 20 && trendBadges.length > 0) {
        trendLookups += 1;
        trendBadge = trendBadgeForKeyword(keyword, trendBadges)?.growth ?? null;
      }
      items.push({
        id: `ps:${r.id}`,
        kind: "playstore",
        source: "playstore",
        sourceLabel: "Play Store",
        title: r.title,
        why: oneLine(r.summary) || `${r.category ?? "App"} on Google Play`,
        score: sc,
        scoreLabel: `${sc}/100`,
        date: (r.scanJob?.createdAt ?? r.createdAt).toISOString(),
        dateLabel: "",
        url: r.url ?? "",
        saved: r.isBookmarked,
        refId: r.id,
        keyword: r.scanJob?.keyword ?? undefined,
        badge: trendBadge,
      });
    }

    // 2. Daily crawl digests (all stored digests, deduped by url, best first).
    const pool = poolFor("all", 500);
    for (const e of pool) {
      if (e.day && e.day.slice(0, 10) === todayIso) newToday += 1;
      const fam: FeedSource =
        e.family === "reddit" || e.family === "hackernews" || e.family === "producthunt" || e.family === "github"
          ? e.family
          : "reddit";
      items.push({
        id: `crawl:${e.url}`,
        kind: "crawl",
        source: fam,
        sourceLabel: e.sourceLabel || (fam === "reddit" ? "Reddit" : fam),
        title: e.title,
        why: oneLine(e.why || (e.summary || [])[0]),
        score: e.total,
        scoreLabel: `${e.total}/20`,
        date: null,
        dateLabel: e.day ? `digest ${e.day}` : "",
        url: e.url,
        saved: false,
        refId: e.url,
      });
    }

    // 3. Idea Engine items (news feeds, app stores, HN, GitHub, added by you).
    const engineRows = await prisma.engineItem.findMany({
      where: { userId, status: { not: "dismissed" } },
      select: {
        id: true,
        sourceKey: true,
        title: true,
        url: true,
        summary: true,
        signalScore: true,
        fetchedAt: true,
        publishedAt: true,
        platformHint: true,
        metrics: true,
      },
      orderBy: { fetchedAt: "desc" },
    });
    for (const r of engineRows) {
      // Kill switch: with Google Trends off, its items are hidden cleanly from
      // the inbox (other sources untouched).
      if (r.sourceKey === "google-trends" && !trendsOn) continue;
      if (r.fetchedAt >= startOfDay) newToday += 1;
      const src = sourceForEngine(r.sourceKey);
      let metrics: Record<string, unknown> = {};
      try {
        const parsed = r.metrics ? JSON.parse(r.metrics) : {};
        if (parsed && typeof parsed === "object") metrics = parsed as Record<string, unknown>;
      } catch {
        metrics = {};
      }
      const geos = String(metrics.geos ?? metrics.geo ?? "").trim();
      // Trends items carry their own badge: "Google Trends · KE/US" + the
      // growth label (Breakout is rendered loud in the inbox).
      const label =
        r.sourceKey === "manual"
          ? "Added by you"
          : r.sourceKey === "google-trends"
            ? `Google Trends${geos ? ` · ${geos.split(",").join("/")}` : ""}`
            : (ENGINE_LABEL[r.sourceKey] ?? r.sourceKey);
      const weakTrend = r.sourceKey === "google-trends" && Number(metrics.weak ?? 0) === 1;
      const badge =
        r.sourceKey === "google-trends"
          ? weakTrend
            ? "News spike — weak app angle"
            : typeof metrics.growth === "string"
              ? String(metrics.growth)
              : null
          : null;
      const sc = Math.round(r.signalScore);
      items.push({
        id: `eng:${r.id}`,
        kind: "engine",
        source: src,
        sourceLabel: label,
        title: r.title,
        why: oneLine(r.summary) || (r.platformHint ? `${r.platformHint} idea` : "From your sources"),
        score: sc,
        scoreLabel: `signal ${sc}`,
        date: (r.publishedAt ?? r.fetchedAt).toISOString(),
        dateLabel: "",
        url: r.url,
        saved: false,
        refId: r.id,
        platform: r.platformHint,
        badge,
      });
    }

    const counts: FeedCounts = {
      all: items.length,
      playstore: 0,
      reddit: 0,
      hackernews: 0,
      producthunt: 0,
      github: 0,
      news: 0,
      trends: 0,
      added: 0,
      saved: 0,
      newToday,
      projects: 0,
    };
    for (const it of items) {
      counts[it.source] += 1;
      if (it.saved) counts.saved += 1;
    }
    counts.projects = await prisma.project.count({ where: { userId, archivedAt: null } });

    return NextResponse.json({ counts, items: countsOnly ? [] : items });
  } catch (err) {
    console.error("ideas feed failed:", err);
    return NextResponse.json({ error: "Could not load your ideas right now." }, { status: 500 });
  }
}
