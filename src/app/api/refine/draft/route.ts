import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { checkAiAccess } from "@/lib/ai-quota";
import { requireUser } from "@/lib/auth";
import { completeAiUsage, estimateTokens, logAiUsage } from "@/lib/usage";
import { cleanFeatureList, isGenericAudience } from "@/lib/scout/review-brief";
import { draftIdeaFromSource } from "@/lib/refine-draft";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/refine/draft — draft the first version of a Hunter idea from its
 * market analysis. Body: { projectId, ideaId }.
 * Only runs when the idea has no features yet.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  // Cost cap + email verification: gate BEFORE the AI call (fixplan finding 5).
  const aiGate = await checkAiAccess(auth.user.id);
  if (!aiGate.ok) {
    return NextResponse.json({ error: aiGate.error }, { status: aiGate.status });
  }

  const { projectId, ideaId } = await req.json().catch(() => ({}));
  if (!projectId || !ideaId) {
    return NextResponse.json(
      { error: "Missing projectId or ideaId." },
      { status: 400 }
    );
  }

  // C6: the project must belong to the caller — scopes every query below.
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const idea = await prisma.idea.findFirst({
    where: { id: ideaId, projectId },
    include: { project: true },
  });
  if (!idea) {
    return NextResponse.json({ error: "Idea not found." }, { status: 404 });
  }

  let features: string[] = [];
  try {
    features = JSON.parse(idea.features ?? "[]");
  } catch {
    // ignore
  }
  if (cleanFeatureList(features, 12).length >= 4) {
    return NextResponse.json(
      { error: "This idea already has features — refine it in chat instead." },
      { status: 400 }
    );
  }
  if (!idea.project.preferences) {
    return NextResponse.json(
      { error: "No market analysis to draft from." },
      { status: 400 }
    );
  }

  // Shared draft helper (same prompt/quality as Play Store intake + crawler):
  // returns null on any failure instead of throwing into creation.
  const draftUserPrompt = `App: ${idea.title}\n\nMarket analysis:\n${idea.project.preferences.slice(0, 12000)}`;
  const attemptId = await logAiUsage({
    userId: auth.user.id,
    projectId,
    kind: "refine",
    tokensIn: estimateTokens(idea.title.length + draftUserPrompt.length),
  });
  const draft = await draftIdeaFromSource({
    title: idea.title,
    sourceText: idea.project.preferences,
    userId: auth.user.id,
    timeoutMs: 50_000,
    maxTokens: 3000,
  });
  if (!draft) {
    await completeAiUsage(attemptId, 0);
    return NextResponse.json(
      { error: "The AI didn't return a usable draft (needs 4+ concrete MVP features). Try again." },
      { status: 502 }
    );
  }
  await completeAiUsage(attemptId, estimateTokens(JSON.stringify(draft).length));

  // Preservation rule (the fix for the 2026-10-25 overwrite bug): the brief
  // fields wired by send-to-builder — Hunter thesis pitch, keyword audience,
  // evidence monetisation — must survive drafting. The draft fills the
  // FEATURES list and may fill a brief field only when that field is currently
  // empty/placeholder. Real wired values are never overwritten; generic
  // "People searching for X" / "General users" placeholders are replaced.
  const isBlank = (v: unknown) =>
    v == null || (typeof v === "string" && !v.trim());
  const data: Record<string, string> = {};
  data.features = JSON.stringify(draft.features);
  if (draft.pitch && isBlank(idea.pitch)) data.pitch = draft.pitch.trim();
  if (
    draft.targetAudience &&
    (isBlank(idea.targetAudience) || isGenericAudience(idea.targetAudience))
  ) {
    data.targetAudience = draft.targetAudience.trim();
  }
  if (draft.monetization && isBlank(idea.monetization)) {
    data.monetization = draft.monetization.trim();
  }

  const updated = await prisma.idea.update({
    where: { id: idea.id },
    data,
  });

  let newFeatures: string[] = [];
  try {
    newFeatures = JSON.parse(updated.features ?? "[]");
  } catch {
    // ignore
  }

  // Record the draft in the conversation history. The summary must say what
  // actually happened: features are always set by a draft, but pitch /
  // audience / monetization are only filled where they were blank — wired
  // values are kept, never overwritten.
  const filled: string[] = [];
  if (data.pitch) filled.push("pitch");
  if (data.targetAudience) filled.push("audience");
  if (data.monetization) filled.push("monetization");
  const summary =
    `I've drafted the first version of "${updated.title}" from the market analysis — ` +
    `${newFeatures.length} features are set. ` +
    (filled.length > 0
      ? `Filled in ${filled.join(", ")} where blank. `
      : `Pitch, audience, and monetization were kept as they were. `) +
    `Take a look at "The idea so far" and tell me what to change: add features, cut scope, or sharpen anything.`;
  await prisma.refineMessage.create({
    data: { projectId, ideaId, role: "assistant", content: summary },
  });

  return NextResponse.json({
    idea: {
      id: updated.id,
      title: updated.title,
      pitch: updated.pitch,
      features: newFeatures,
      targetAudience: updated.targetAudience,
      monetization: updated.monetization,
      updatedAt: updated.updatedAt,
    },
    summary,
  });
}
