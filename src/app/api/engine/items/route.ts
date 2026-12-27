import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import {
  isEngineSourceKey,
  type EngineSourceKey,
} from "@/lib/engine/sources";
import { canonicalHash, normalizeEngineItem } from "@/lib/engine/normalize";
import { buildIdeaBrief } from "@/lib/engine/idea";
import { computeSignalScore } from "@/lib/engine/score";
import { demandPercent, demandBand } from "@/lib/demand";
import { isTrendsEnabled } from "@/lib/engine/trends";
import { trackEvent } from "@/lib/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/** GET /api/engine/items — owner-scoped engine feed with filters. */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const url = new URL(req.url);
  const source = url.searchParams.get("source") ?? "";
  const platform = url.searchParams.get("platform") ?? "";
  const status = url.searchParams.get("status") ?? "";
  const q = (url.searchParams.get("q") ?? "").trim();
  const minScore = Number(url.searchParams.get("minScore") ?? "");
  const page = Math.max(1, parseInt(url.searchParams.get("page") ?? "1", 10) || 1);
  const limit = Math.min(
    50,
    Math.max(1, parseInt(url.searchParams.get("limit") ?? "30", 10) || 30)
  );

  const where: {
    userId: string;
    sourceKey?: string | { not: string };
    platformHint?: string | { in: string[] };
    ideaBrief?: { not: null };
    status?: string | { not: string };
    signalScore?: { gte: number };
    OR?: Array<{ title?: { contains: string; mode: "insensitive" }; summary?: { contains: string; mode: "insensitive" } }>;
  } = {
    userId: auth.user.id,
    // App/web-app ideas only: filtered items always have a platform + brief.
    platformHint: { in: ["mobile", "web", "both"] },
    ideaBrief: { not: null },
  };

  // Kill switch: with Google Trends off, its items disappear from the feed
  // (an explicit source filter for it answers with an empty, honest page).
  const trendsOn = await isTrendsEnabled().catch(() => true);
  if (!trendsOn) {
    if (source === "google-trends") {
      return NextResponse.json({ items: [], total: 0, page, limit, hasMore: false, sourceDisabled: true });
    }
    where.sourceKey = { not: "google-trends" };
  }

  if (source === "manual") where.sourceKey = "manual";
  else if (source && isEngineSourceKey(source)) where.sourceKey = source;
  if (["mobile", "web", "both"].includes(platform)) where.platformHint = platform;
  if (["new", "saved", "analyzed", "dismissed"].includes(status)) where.status = status;
  else where.status = { not: "dismissed" };
  if (Number.isFinite(minScore) && minScore > 0) where.signalScore = { gte: minScore };
  if (q) {
    where.OR = [
      { title: { contains: q, mode: "insensitive" } },
      { summary: { contains: q, mode: "insensitive" } },
    ];
  }

  const [total, rows] = await Promise.all([
    prisma.engineItem.count({ where }),
    prisma.engineItem.findMany({
      where,
      orderBy: [{ signalScore: "desc" }, { publishedAt: "desc" }, { fetchedAt: "desc" }],
      skip: (page - 1) * limit,
      take: limit,
      select: {
        id: true,
        sourceKey: true,
        externalId: true,
        type: true,
        title: true,
        url: true,
        summary: true,
        author: true,
        publishedAt: true,
        fetchedAt: true,
        tags: true,
        metrics: true,
        platformHint: true,
        signalScore: true,
        status: true,
        ideaBrief: true,
        analysis: true,
        analyzedAt: true,
      },
    }),
  ]);

  return NextResponse.json({
    items: rows.map((r) => ({
      ...r,
      demandPercent: demandPercent(r.signalScore),
      demandBand: demandBand(demandPercent(r.signalScore)),
      tags: parseJson<string[]>(r.tags, []),
      metrics: parseJson<Record<string, unknown>>(r.metrics, {}),
      ideaBrief: parseJson<unknown>(r.ideaBrief, null),
      analysis: parseJson<unknown>(r.analysis, null),
    })),
    total,
    page,
    limit,
    hasMore: page * limit < total,
  });
}

/** POST /api/engine/items — add a manual link or idea directly to Engine. */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const body = (await req.json().catch(() => ({}))) as {
    idea?: unknown;
    url?: unknown;
  };
  const idea = typeof body.idea === "string" ? body.idea.trim() : "";
  const rawUrl = typeof body.url === "string" ? body.url.trim() : "";
  if (idea.length < 8) {
    return NextResponse.json(
      { error: "Describe the idea in at least 8 characters." },
      { status: 400 }
    );
  }
  if (idea.length > 900) {
    return NextResponse.json({ error: "Idea text is too long." }, { status: 400 });
  }
  let url = "";
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error();
      url = parsed.toString();
    } catch {
      return NextResponse.json(
        { error: "Source URL must start with http:// or https://." },
        { status: 400 }
      );
    }
  }
  const seed = url || `manual:${idea.toLowerCase()}`;
  const hash = canonicalHash(seed);
  if (!url) url = `https://manual.local/${hash.slice(0, 12)}`;
  const now = new Date();
  const sourceKey = "manual" as EngineSourceKey;
  const normalized = normalizeEngineItem({
    sourceKey,
    type: "manual",
    title: idea.slice(0, 240),
    url,
    summary: idea,
    tags: ["manual"],
    publishedAt: now,
  });
  const brief = buildIdeaBrief(normalized);
  normalized.platformHint = brief.platform;
  normalized.tags = [...new Set([...(normalized.tags ?? []), ...brief.tags])].slice(0, 10);
  const score = computeSignalScore(normalized, now.getTime());
  const row = await prisma.engineItem.upsert({
    where: { userId_canonicalHash: { userId: auth.user.id, canonicalHash: hash } },
    create: {
      userId: auth.user.id,
      sourceKey: "manual",
      canonicalHash: hash,
      externalId: null,
      type: "manual",
      title: normalized.title,
      url: normalized.url,
      summary: normalized.summary ?? idea,
      author: null,
      publishedAt: now,
      tags: JSON.stringify(normalized.tags ?? []),
      metrics: JSON.stringify({}),
      platformHint: brief.platform,
      signalScore: Math.max(75, score),
      ideaBrief: JSON.stringify(brief),
      fetchedAt: now,
    },
    update: {
      title: normalized.title,
      url: normalized.url,
      summary: normalized.summary ?? idea,
      tags: JSON.stringify(normalized.tags ?? []),
      platformHint: brief.platform,
      signalScore: Math.max(75, score),
      ideaBrief: JSON.stringify(brief),
      fetchedAt: now,
    },
  });
  await trackEvent({
    userId: auth.user.id,
    name: "engine_manual_item_added",
    sourceKey: "manual",
    itemId: row.id,
  });
  return NextResponse.json({ ok: true, item: { ...row, sourceKey: "manual" } }, { status: 201 });
}
