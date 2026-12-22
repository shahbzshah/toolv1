import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { trackEvent } from "@/lib/analytics";
import { ensurePrdDoc } from "@/lib/scout/project";
import type { EngineAnalysis } from "@/lib/engine/sources";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
      status: true,
    },
  });
  if (!item) return NextResponse.json({ error: "Item not found." }, { status: 404 });
  if (item.status === "dismissed") {
    return NextResponse.json({ error: "Restore this item first." }, { status: 400 });
  }

  const analysis = parseAnalysis(item.analysis);
  const brief = parseAnalysis(item.ideaBrief);
  const source = analysis?.idea ? analysis : { ...(brief ?? {}), ...(analysis ?? {}) };
  let tags: string[] = [];
  try {
    tags = JSON.parse(item.tags ?? "[]");
  } catch {
    tags = [];
  }
  const title = (source.idea || source.summary || item.title || "Engine idea")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  const pitchParts = [
    item.summary,
    source.problem ? `Problem: ${source.problem}` : null,
    source.wedge ? `Wedge: ${source.wedge}` : null,
    `Source: ${item.sourceKey} — ${item.url}`,
  ].filter(Boolean);
  const pitch = (pitchParts.join("\n\n") || item.title).slice(0, 4000);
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
  const features = featureSource
    .filter((f): f is string => typeof f === "string" && f.trim().length > 0)
    .map((f) => f.trim().slice(0, 140))
    .filter((f, i, arr) => arr.indexOf(f) === i)
    .slice(0, 8);
  const platform =
    source.platform === "mobile" || item.platformHint === "mobile"
      ? "mobile"
      : source.platform === "web" || item.platformHint === "web"
        ? "web"
        : source.platform === "both" || item.platformHint === "both"
          ? "mobile"
          : null;

  const project = await prisma.project.create({
    data: {
      userId: auth.user.id,
      name: title.slice(0, 200),
      category: (source.category || "from-engine").slice(0, 120),
      platform,
      status: "refine",
    },
    select: { id: true },
  });
  const idea = await prisma.idea.create({
    data: {
      projectId: project.id,
      title,
      pitch,
      features: JSON.stringify(features),
      targetAudience: (source.targetUser || "General users").slice(0, 500),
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
    context: `From ${item.sourceKey} — ${item.url}${source.summary ? `\n\n${source.summary}` : ""}`,
    sourceUrl: item.url || undefined,
    ownerName: auth.user.name?.trim() || undefined,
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
