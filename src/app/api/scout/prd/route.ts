import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { findEntryByUrl } from "@/lib/scout/files";
import { createPrdProject, type CreatePrdResult } from "@/lib/scout/project";
import type { PrdScores } from "@/lib/scout/prd";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Creation may draft MVP features with the AI (shared refine-draft helper).
export const maxDuration = 120;

/**
 * POST /api/scout/prd — write a PRD and create the pipeline Project (+ Idea +
 * PRD Document) for it. Either `url` (a scored digest idea) or `idea` text.
 * Returns { projectId, ideaId, title, refineUrl, docsUrl, exportUrl }.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  try {
    const body = (await req.json()) as {
      url?: string;
      idea?: string;
      title?: string;
      context?: string;
      sourceUrl?: string;
    };
    const url = String(body?.url ?? "").trim();
    let idea = String(body?.idea ?? "").trim();
    let title = String(body?.title ?? "").trim();
    let sourceUrl = String(body?.sourceUrl ?? "").trim();
    let context = String(body?.context ?? "").trim();
    let scores: PrdScores | null = null;
    let category = "from-idea-chat";

    if (url) {
      const entry = findEntryByUrl(url);
      if (!entry) {
        return NextResponse.json({ error: "That idea is not in the stored digests." }, { status: 404 });
      }
      const summary = entry.summary?.length ? `\n\nSummary:\n- ${entry.summary.join("\n- ")}` : "";
      idea = `${entry.title} — ${entry.why}${summary}\n\nSource: ${entry.sourceLabel} · ${entry.stats}`;
      title = entry.title;
      sourceUrl = entry.url;
      scores = {
        total: entry.total,
        pain: entry.scores.pain,
        money: entry.scores.money,
        build: entry.scores.build,
        buildSize: entry.buildSize,
        kenya: entry.scores.kenya,
      };
      context = context || `Scored ${entry.total}/20 by the crawler (${entry.sourceLabel}).`;
      category = "from-digest";
    }
    if (!idea) {
      return NextResponse.json({ error: "Send an idea or a digest url." }, { status: 400 });
    }

    const created: CreatePrdResult = await createPrdProject({
      userId: auth.user.id,
      idea,
      title: title || undefined,
      context: context || undefined,
      sourceUrl: sourceUrl || undefined,
      scores,
      ownerName: auth.user.name?.trim() || undefined,
      category,
    });
    return NextResponse.json(created);
  } catch (err) {
    console.error("scout prd create failed:", err);
    return NextResponse.json({ error: "Could not write the PRD right now." }, { status: 500 });
  }
}
