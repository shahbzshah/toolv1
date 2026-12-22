import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { checkAiAccess } from "@/lib/ai-quota";
import { requireUser } from "@/lib/auth";
import { aiErrorMessage, chat, parseJsonLoose } from "@/lib/ai";
import { completeAiUsage, estimateTokens, logAiUsage } from "@/lib/usage";
import { cleanFeatureList } from "@/lib/scout/review-brief";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const DRAFT_SYSTEM = `You are a product strategist. You are given a full AI market analysis of a real Play Store opportunity. Draft the FIRST complete version of the app idea from it.

Output ONLY a fenced JSON block — no other text:

\`\`\`update
{
  "features": ["8-12 concrete, specific features — what the app DOES, not vague goals"],
  "pitch": "2-3 sentence pitch: what it is, who it's for, why it wins",
  "targetAudience": "specific audience description",
  "monetization": "concrete monetization model"
}
\`\`\`

Rules:
- Features must be concrete and buildable (e.g. "offline-first task sync via local SQLite" not "great UX").
- NEVER output bare tags, platforms or categories as features ("ai", "app", "mobile", "android", "google play", "web app", "productivity").
- If the analysis contains a "TEAM REVIEW" section, that is the panel's revised plan and the founder's answers are authoritative facts: build features, pitch, audience and monetization from it, and ignore any earlier pitch/audience/scope in the analysis that contradicts it.
- Otherwise, base everything on the analysis: target the weaknesses and gaps it found, keep the strengths.
- "features" must be the COMPLETE list.`;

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
  if (features.length > 0) {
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

  const draftUserPrompt =
    `App: ${idea.title}\n\nMarket analysis:\n${idea.project.preferences.slice(0, 12000)}`;

  // F5: log the AiUsage row BEFORE the AI call — attempts count against the
  // daily quota even if the call dies mid-flight. tokensOut is filled in
  // after the call succeeds.
  const attemptId = await logAiUsage({
    userId: auth.user.id,
    projectId,
    kind: "refine",
    tokensIn: estimateTokens(DRAFT_SYSTEM.length + draftUserPrompt.length),
  });

  // The AI call is the failure point when the MegahAI key/model is dead:
  // an uncaught throw used to 500 with an EMPTY body, so the client showed
  // the raw "Unexpected end of JSON input" error. Return a real JSON error.
  let reply: string;
  try {
    reply = await chat(
      [
        { role: "system", content: DRAFT_SYSTEM },
        { role: "user", content: draftUserPrompt },
      ],
      { temperature: 0.6, maxTokens: 2048, userId: auth.user.id }
    );
  } catch (err) {
    console.error("[refine/draft] AI call failed:", err);
    return NextResponse.json({ error: aiErrorMessage(err) }, { status: 502 });
  }

  // Fill in the output-token estimate on the attempt row (F5).
  await completeAiUsage(attemptId, estimateTokens(reply.length));

  // The model is instructed to return a fenced ```update block, but it
  // sometimes returns bare JSON or a ```json fence instead — parse tolerantly.
  let upd: any = null;
  const fence = reply.match(/```(?:update|json)?\s*([\s\S]*?)\s*```/i);
  if (fence) {
    try {
      upd = JSON.parse(fence[1]);
    } catch {
      // fall through to loose parsing
    }
  }
  if (!upd) {
    try {
      upd = parseJsonLoose<any>(reply);
    } catch {
      return NextResponse.json(
        { error: "The AI didn't return a draft. Try again." },
        { status: 500 }
      );
    }
  }

  // Preservation rule (the fix for the 2026-10-25 overwrite bug): the brief
  // fields wired by send-to-builder — Hunter thesis pitch, keyword audience,
  // evidence monetisation — must survive drafting. The draft fills the
  // FEATURES list and may fill a brief field only when that field is
  // currently empty. This route is the single layer where draft results are
  // applied, so no code path can overwrite a wired value with draft text.
  const isBlank = (v: unknown) =>
    v == null || (typeof v === "string" && !v.trim());
  const data: any = {};
  if (Array.isArray(upd.features)) {
    // Drop tag/platform noise ("google play", "ai app", "mobile") the model
    // sometimes slips into the list — same guard as the review → spec bridge.
    const cleaned = cleanFeatureList(upd.features, 12);
    if (cleaned.length > 0) data.features = JSON.stringify(cleaned);
  }
  if (
    typeof upd.pitch === "string" &&
    upd.pitch.trim() &&
    isBlank(idea.pitch)
  )
    data.pitch = upd.pitch.trim();
  if (
    typeof upd.targetAudience === "string" &&
    upd.targetAudience.trim() &&
    isBlank(idea.targetAudience)
  )
    data.targetAudience = upd.targetAudience.trim();
  if (
    typeof upd.monetization === "string" &&
    upd.monetization.trim() &&
    isBlank(idea.monetization)
  )
    data.monetization = upd.monetization.trim();

  if (!data.features) {
    return NextResponse.json(
      { error: "The AI didn't return features. Try again." },
      { status: 500 }
    );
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
