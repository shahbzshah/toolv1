import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { checkAiAccess } from "@/lib/ai-quota";
import { getDocPackStatus, runDocPack } from "@/lib/doc-pack";
import { AIConfigError } from "@/lib/ai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * GET /api/docs/pack?ideaId= — persisted Finish-pack status (per-document
 * status + failure reason from DocGeneration). Used on Docs page load so a
 * reload resumes the pack and failures stay visible.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const ideaId = new URL(req.url).searchParams.get("ideaId") ?? "";
  if (!ideaId) {
    return NextResponse.json({ error: "ideaId query param is required." }, { status: 400 });
  }
  const owned = await prisma.idea.findFirst({
    where: { id: ideaId, project: { userId: auth.user.id } },
    select: { id: true },
  });
  if (!owned) return NextResponse.json({ error: "Idea not found." }, { status: 404 });
  try {
    const status = await getDocPackStatus(ideaId);
    return NextResponse.json({ status });
  } catch (err) {
    console.error("[docs/pack] status failed:", err);
    return NextResponse.json({ error: "Could not read document status." }, { status: 500 });
  }
}

/**
 * POST /api/docs/pack { ideaId } — run one Finish-pack slice: generate every
 * applicable doc that is missing / a stub / previously failed, within a time
 * budget, then auto-retry failures once. The client loops until `done`.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const aiGate = await checkAiAccess(auth.user.id);
  if (!aiGate.ok) {
    return NextResponse.json({ error: aiGate.error }, { status: aiGate.status });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const ideaId = String(body?.ideaId ?? "");
    if (!ideaId) {
      return NextResponse.json({ error: "ideaId is required." }, { status: 400 });
    }
    const owned = await prisma.idea.findFirst({
      where: { id: ideaId, project: { userId: auth.user.id } },
      select: { id: true },
    });
    if (!owned) return NextResponse.json({ error: "Idea not found." }, { status: 404 });

    const skipFailedKinds = Array.isArray(body?.skipFailedKinds)
      ? (body.skipFailedKinds as unknown[])
          .map((k) => String(k ?? "").trim())
          .filter(Boolean)
          .slice(0, 40)
      : [];
    const result = await runDocPack(ideaId, {
      userId: auth.user.id,
      budgetMs: 270_000,
      skipFailedKinds,
    });
    return NextResponse.json(result);
  } catch (err) {
    if (err instanceof AIConfigError) {
      return NextResponse.json({ error: err.message }, { status: 500 });
    }
    const message = err instanceof Error ? err.message : "Finish pack failed.";
    const status =
      message.includes("not found") || message.includes("Approve") ? 400 : 500;
    console.error("[docs/pack] run failed:", err);
    return NextResponse.json({ error: message }, { status });
  }
}
