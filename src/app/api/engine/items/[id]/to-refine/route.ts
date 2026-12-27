import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { trackEvent } from "@/lib/analytics";
import { ensurePrdDoc } from "@/lib/scout/project";
import {
  cleanFeatureList,
  parseIdeaReview,
  reviewToSpec,
} from "@/lib/scout/review-brief";
import { cleanIdeaTitle } from "@/lib/ideas/title";
import { inferAppPlatform } from "@/lib/platforms";
import { draftIdeaFromSource } from "@/lib/refine-draft";
import { sentenceSafeCut } from "@/lib/doc-health";
import type { EngineAnalysis } from "@/lib/engine/sources";
import { trendFactFromMetrics, formatTrendContext } from "@/lib/trend-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Crawler intake may draft features with the AI at creation (same budget as
// the Play Store draft route).
export const maxDuration = 120;

function parseAnalysis(raw: string | null): Partial<EngineAnalysis> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<EngineAnalysis>;
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** POST /api/engine/items/[id]/to-refine — create a project + approved idea from a signal. */
export async function POST(
  req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const { id } = await params;
  const item = await prisma.engineItem.findFirst({
    where: { id, userId: auth.user.id },
    select: {
      id: true,
      sourceKey: true,
      title: true,
      summary: true,
      url: true,
      tags: true,
      platformHint: true,
      ideaBrief: true,
      analysis: true,
      metrics: true,
      status: true,
    },
  });
  if (!item) return NextResponse.json({ error: "Item not found." }, { status: 404 });
  if (item.status === "dismissed") {
    return NextResponse.json({ error: "Restore this item first." }, { status: 400 });
  }

  // The latest Team review revision is the canonical, founder-answered plan.
  // Without it Refine opened with the pre-review brief (old pitch, tag
  // features, no audience/monetization) — see review-brief.ts.
  const reviewRow = await prisma.engineReview.findFirst({
    where: { itemId: item.id },
    orderBy: { createdAt: "desc" },
    select: { content: true },
  });
  const reviewSpec = reviewToSpec(parseIdeaReview(reviewRow?.content));

  const analysis = parseAnalysis(item.analysis);
  const brief = parseAnalysis(item.ideaBrief);
  const source = analysis?.idea ? analysis : { ...(brief ?? {}), ...(analysis ?? {}) };
  let tags: string[] = [];
  try {
    tags = JSON.parse(item.tags ?? "[]");
  } catch {
    tags = [];
  }
  const title = (
    cleanIdeaTitle(source.idea || source.summary) ||
    cleanIdeaTitle(item.title) ||
    String(item.title || "Engine idea")
  )
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  const pitchParts = [
    item.summary,
    source.problem ? `Problem: ${source.problem}` : null,
    source.wedge ? `Wedge: ${source.wedge}` : null,
    `Source: ${item.sourceKey} — ${item.url}`,
  ].filter(Boolean);
  const legacyPitch = sentenceSafeCut(pitchParts.join("\n\n") || item.title, 4000);
  // With a panel review the pitch comes ONLY from the review revision — the
  // old brief text is what the founder answered away from.
  let pitch = reviewSpec ? reviewSpec.pitch : legacyPitch;
  // Prefer concrete capability clauses from the AI idea text ("...by adding X,
  // Y, and Z") over keyword tags, which read poorly as MVP features.
  const ideaText = typeof source.idea === "string" ? source.idea : "";
  const capabilityMatch = ideaText.match(
    /\b(?:by\s+)?(?:adding|adds|including|includes|providing|provides|offering|offers)\s+([^.;]+)/i
  );
  const capabilityParts = capabilityMatch
    ? capabilityMatch[1]
        .split(/,|\band\b/i)
        .map((s) => s.trim().replace(/^(?:and|a|an|the)\s+/i, "").trim())
        .filter((s) => s.length >= 3)
        .slice(0, 6)
    : [];
  const featureSource =
    capabilityParts.length >= 2
      ? capabilityParts
      : [source.wedge, ...(Array.isArray(source.tags) ? source.tags : []), ...tags];
  // Tag-like strings ("google play", "ai app", "mobile", "hackernews") are
  // never MVP features — same guard as reviewToSpec.
  const fallbackFeatures = cleanFeatureList(
    featureSource.filter((f): f is string => typeof f === "string"),
    10
  );
  // Review first: add/keep plan entries are the MVP checklist (cuts dropped).
  let features = reviewSpec ? reviewSpec.features : fallbackFeatures;
  // Audience + monetization come from the founder's review answers when the
  // panel produced them; otherwise from the draft/brief data — never from a
  // generic "General users" default.
  let targetAudience = (reviewSpec?.targetAudience || source.targetUser || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 500);
  let monetization = reviewSpec?.monetization?.slice(0, 500) || null;
  // Crawler intake without a review and fewer than 4 real features is junk
  // (e.g. a wedge + "hackernews") — draft 6–10 concrete features from the item
  // content at creation, same quality as the Play Store draft. If drafting
  // fails, land Refine with an EMPTY feature list so the Draft button shows;
  // junk features are never stored.
  if (!reviewSpec && features.length < 4) {
    const draft = await draftIdeaFromSource({
      title,
      sourceText: [
        item.title,
        item.summary,
        source.problem ? `Problem: ${source.problem}` : "",
        source.wedge ? `Wedge: ${source.wedge}` : "",
        source.idea,
        item.url,
      ]
        .filter(Boolean)
        .join("\n\n"),
      userId: auth.user.id,
    });
    if (draft) {
      features = draft.features;
      if (draft.targetAudience) targetAudience = draft.targetAudience.slice(0, 500);
      if (draft.monetization) monetization = draft.monetization.slice(0, 500);
      if (draft.pitch) pitch = sentenceSafeCut(draft.pitch, 4000);
    } else {
      features = [];
    }
  }
  if (!targetAudience) targetAudience = "To be sharpened in Refine";
  // With a review, the review brief leads project.preferences (Refine chat,
  // draft-from-analysis and docgen all read it) and the old brief's pitch
  // fields are left out so nothing contradicts the answered plan.
  const preferences = (
    reviewSpec
      ? [
          reviewSpec.brief,
          `Source: ${item.sourceKey} — ${item.url}`,
          item.summary ? `Original signal summary: ${item.summary}` : "",
        ]
      : [
          `Source: ${item.sourceKey} — ${item.url}`,
          item.summary ? `Signal summary: ${item.summary}` : "",
          source.problem ? `Problem: ${source.problem}` : "",
          source.wedge ? `Wedge: ${source.wedge}` : "",
        ]
  )
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 16000);
  // Trends item → real demand proof travels with the project: Refine chat and
  // every generated doc read project.preferences, so the PRD cites the geo and
  // the dates instead of inventing a percentage.
  let trendMetrics: Record<string, unknown> | null = null;
  if (item.sourceKey === "google-trends" && item.metrics) {
    try {
      trendMetrics = JSON.parse(item.metrics) as Record<string, unknown>;
    } catch {
      trendMetrics = null;
    }
  }
  const trendBlock =
    item.sourceKey === "google-trends" ? formatTrendContext(trendFactFromMetrics(item.title, trendMetrics)) : "";
  const preferencesWithTrend = [trendBlock, preferences].filter(Boolean).join("\n\n").slice(0, 16000);
  const platform =
    source.platform === "mobile" || item.platformHint === "mobile"
      ? "mobile"
      : source.platform === "web" || item.platformHint === "web"
        ? "web"
        : source.platform === "both" || item.platformHint === "both"
          ? "mobile"
          : inferAppPlatform(
              [title, item.title, item.summary, pitch].filter(Boolean).join("\n")
            );

  const project = await prisma.project.create({
    data: {
      userId: auth.user.id,
      name: title.slice(0, 200),
      category: (source.category || "from-engine").slice(0, 120),
      platform,
      status: "refine",
      preferences: preferencesWithTrend || null,
    },
    select: { id: true },
  });
  const idea = await prisma.idea.create({
    data: {
      projectId: project.id,
      title,
      pitch,
      features: JSON.stringify(features),
      targetAudience,
      monetization,
      status: "approved",
    },
    select: { id: true },
  });

  // Same funnel as every other idea: the PRD lives in Docs as PRD.md from
  // the start, so the idea walks 1 Ideas → 2 Refine → 3 Design → 4 Docs →
  // 5 Export with its document already in place.
  await ensurePrdDoc(idea.id, {
    idea: `${title}\n\n${pitch}`,
    name: title,
    context: [
      reviewSpec?.brief,
      `From ${item.sourceKey} — ${item.url}${source.summary ? `\n\n${source.summary}` : ""}`,
    ]
      .filter(Boolean)
      .join("\n\n"),
    sourceUrl: item.url || undefined,
    ownerName: auth.user.name?.trim() || undefined,
    features,
    targetAudience,
    monetization: monetization ?? undefined,
    platform,
  });

  await trackEvent({
    userId: auth.user.id,
    name: "engine_item_sent_to_refine",
    sourceKey: item.sourceKey,
    itemId: item.id,
    projectId: project.id,
    ideaId: idea.id,
  });

  return NextResponse.json({
    ok: true,
    projectId: project.id,
    ideaId: idea.id,
    refineUrl: `/refine/${project.id}/${idea.id}`,
    docsUrl: `/docs/${idea.id}`,
    exportUrl: `/export/${idea.id}`,
  });
}
