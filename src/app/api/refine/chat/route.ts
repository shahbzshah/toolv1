import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { aiErrorMessage, chat, getModel } from "@/lib/ai";
import { checkAiAccess } from "@/lib/ai-quota";
import { completeAiUsage, estimateTokens, logAiUsage } from "@/lib/usage";
import { saveDocWithSnapshot } from "@/lib/docgen";
import {
  cleanFeatureList,
  MIN_BRIEF_FEATURES,
} from "@/lib/scout/review-brief";
import { lookupTrendDemand } from "@/lib/engine/trend-demand";
import { formatTrendContext } from "@/lib/trend-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Per-field change entry the client shows in the decisions log. */
type AppliedDecision = { key: string; summary: string };

/** Words that signal the user explicitly asked to change the feature scope. */
const ADD_INTENT =
  /\b(add|adds|adding|include|including|also (?:want|need|like)|another feature|extra feature|new feature|more features|bring back|re-add|readd|expand (?:the )?(?:scope|features|mvp))\b/i;

function clipText(raw: unknown, max: number): string {
  const t = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(" ");
  return (sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[\s,;:.!?–—-]+$/u, "") + "…";
}

function normaliseFeature(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

/** True when every previous feature still appears in the new list (someone appended). */
function appendsToExisting(oldList: string[], nextList: string[]): boolean {
  const next = nextList.map(normaliseFeature).filter(Boolean);
  if (oldList.length === 0) return false;
  return oldList.every((f) => {
    const n = normaliseFeature(f);
    return n.length > 0 && next.some((x) => x.includes(n) || n.includes(x));
  });
}

const SYSTEM_PROMPT = `You are a product strategist helping refine a mobile app idea before it goes to visual design. The user has an AI market analysis of a real Play Store opportunity and wants to discuss it with you: add features, cut scope, sharpen the audience, decide the MVP.

You have the full analysis and the current idea definition below. Talk like a sharp product partner: concrete, opinionated, brief. Ask one good question at a time when something is genuinely undecided. Don't lecture.

If the market analysis contains a "TEAM REVIEW" block, that panel revision and the founder answers in it are the agreed plan: keep the idea consistent with them, and never revive scope or an audience those answers ruled out.

IMPORTANT — WRITING BACK TO THE IDEA:
When the conversation reaches a concrete decision (a feature added/cut, audience sharpened, pitch rewritten, monetization chosen), append a fenced JSON block at the very end of your reply so the idea gets updated:

\`\`\`update
{
  "features": ["full updated feature list"],
  "pitch": "updated pitch, or omit if unchanged",
  "targetAudience": "updated audience, or omit if unchanged",
  "monetization": "updated monetization, or omit if unchanged"
}
\`\`\`

Rules for the update block:
- Only include it when something actually changed. Never include it just to echo.
- CRITICAL: "features" must be the COMPLETE list — copy EVERY feature from the "Current features" line in your context above, then apply the change (add/remove/reword). If you list only the new or changed items, every feature you omit gets PERMANENTLY DELETED from the user's idea. When in doubt, copy the full list verbatim and make your edit to that copy.
- SCOPE LOCK: the "Current features" list is the agreed MVP scope. Do NOT add, split or rename features unless the user explicitly asks to add or remove a feature. If the user answers a question with a rule, constraint or decision (e.g. "no SMS scraping", "auto-match only on amount + reference"), fold it into the wording of the relevant existing feature or into the brief — never as a new feature entry. When you update features without an explicit add/remove request, the list must contain the same number of items as the current list.
- Omit keys that didn't change.
- The user sees your words, not the JSON — keep the visible reply natural and mention what you updated in one line.
- DIRECT ORDERS: when the user explicitly says "add this to the idea", "put X in the idea", "update the idea with...", or similar — that IS the decision. Emit the update block immediately in that same reply. Do not ask follow-up questions first, do not discuss it further. Just do it and confirm in one line.
- QUESTIONS ARE NOT CHANGES: if the user asks you a question ("what do you think of X?", "should we do Y?", "explain Z"), answer the question in words ONLY. Do NOT emit an update block. Only update when the user agrees to a change, asks for one directly, or you are recording a decision you both already made.

If the user just wants to discuss or asks a question, reply normally with no update block.

SAVING THE REFINED BRIEF:
You also maintain the Refined Brief — the saved file that records every product decision from this conversation. Write it as a fenced block:

\`\`\`brief
# Refined Brief: {app title}
...full markdown brief: the problem, target user, final feature list (must-have vs later), what was cut and why, positioning vs the analyzed competitor, monetization, open questions...
\`\`\`

Rules for the brief block:
- Write it when the user says "save" (or similar), OR when the product definition has solidified after a few decisions — don't wait to be asked twice.
- UPDATE it whenever a later decision changes something already in the brief. Always write the COMPLETE new brief, not a diff.
- The brief block may appear in the same reply as an update block (update first, then brief).
- Keep the visible reply natural — one line saying the brief was saved/updated.`;

/**
 * GET /api/refine/chat?projectId=&ideaId= — load saved conversation history.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const url = new URL(req.url);
  const projectId = url.searchParams.get("projectId");
  const ideaId = url.searchParams.get("ideaId");
  if (!projectId || !ideaId) {
    return NextResponse.json({ error: "Missing projectId or ideaId." }, { status: 400 });
  }

  // C6: the project must belong to the caller — scopes every query below.
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  const messages = await prisma.refineMessage.findMany({
    where: { projectId, ideaId },
    orderBy: { createdAt: "asc" },
    select: { role: true, content: true, createdAt: true },
  });
  return NextResponse.json({ messages });
}

/**
 * POST /api/refine/chat — send one chat message about the analyzed opportunity.
 * Body: { projectId, ideaId, message: string }
 * History is loaded from the DB, the reply is saved, and the AI can update
 * the idea via fenced ```update JSON blocks.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  // Cost cap + email verification (fixplan finding 5): gate BEFORE the AI call.
  const aiGate = await checkAiAccess(auth.user.id);
  if (!aiGate.ok) {
    return NextResponse.json({ error: aiGate.error }, { status: aiGate.status });
  }

  const { projectId, ideaId, message } = await req.json().catch(() => ({}));
  if (!projectId || !ideaId || !message || typeof message !== "string") {
    return NextResponse.json(
      { error: "Missing projectId, ideaId or message." },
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

  // Same language everywhere: the chat sees the saved refined brief and
  // the locked stack, so its answers never contradict the Docs or the
  // Living Idea panel.
  const briefDoc = await prisma.document
    .findUnique({ where: { ideaId_kind: { ideaId: idea.id, kind: "REFINED_BRIEF" } } })
    .catch(() => null);
  // Google Trends demand proof (real numbers only; empty string when there is
  // no data, so the model says nothing instead of inventing a percentage).
  const trendDemand = await lookupTrendDemand(auth.user.id, idea.title).catch(() => null);
  const trendBlock = formatTrendContext(trendDemand?.fact ?? null);
  const context = [
    `App idea: ${idea.title}`,
    `Current pitch: ${idea.pitch}`,
    `Current features: ${features.length ? features.join("; ") : "(none yet)"}`,
    `Target audience: ${idea.targetAudience}`,
    `Monetization: ${idea.monetization ?? "(undecided)"}`,
    idea.project.stackLock
      ? `\nLocked tech stack (do not contradict): ${idea.project.stackLock}`
      : "",
    briefDoc?.content?.trim()
      ? `\nSaved refined brief (canonical — keep consistent with this):\n${briefDoc.content.slice(0, 3000)}`
      : "",
    idea.project.preferences
      ? `\nMarket analysis:\n${idea.project.preferences}`
      : "",
    trendBlock ? `\n${trendBlock}` : "",
  ].join("\n");

  const history = await prisma.refineMessage.findMany({
    where: { projectId, ideaId },
    orderBy: { createdAt: "asc" },
    take: 40,
    select: { role: true, content: true },
  });

  // M7: persist the user's message BEFORE the AI call so a 500 mid-flight
  // doesn't lose it. A persistence failure must never break the chat itself.
  try {
    await prisma.refineMessage.create({
      data: {
        projectId,
        ideaId,
        userId: auth.user.id,
        role: "user",
        content: message.slice(0, 4000),
      },
    });
  } catch (err) {
    console.error("[refine/chat] failed to persist user message:", err);
  }

  // F5: log the attempt BEFORE the AI call — a killed call still counts
  // against the daily quota. tokensOut is filled in after success.
  const attemptId = await logAiUsage({
    userId: auth.user.id,
    projectId,
    kind: "refine",
    tokensIn: estimateTokens(
      SYSTEM_PROMPT.length +
        context.length +
        message.length +
        history.reduce((sum, m) => sum + (m.content?.length ?? 0), 0)
    ),
  });

  // Same failure as /api/refine/draft: an uncaught AI throw used to 500
  // with an EMPTY body, so the client could only show "Something went
  // wrong." Return a real JSON error naming the outage instead.
  let reply: string;
  try {
    reply = await chat(
      [
        { role: "system", content: SYSTEM_PROMPT },
        {
          role: "user",
          content: `Here is everything about the idea so far:\n${context}`,
        },
        ...history
          .filter((m) => typeof m.content === "string")
          .map((m) => ({
            role: m.role === "assistant" ? "assistant" : "user",
            content: m.content.slice(0, 4000),
          })),
        { role: "user", content: message.slice(0, 4000) },
      ] as any,
      { temperature: 0.6, maxTokens: 2048, userId: auth.user.id }
    );
  } catch (err) {
    console.error("[refine/chat] AI call failed:", err);
    return NextResponse.json({ error: aiErrorMessage(err) }, { status: 502 });
  }

  // Fill in the output-token estimate on the attempt row (F5).
  await completeAiUsage(attemptId, estimateTokens(reply.length));

  // Extract the ```update block, apply it, and strip just the block from the
  // reply. A ```brief block (anywhere in the reply) saves/updates the Refined
  // Brief file.
  let cleaned = reply;
  let updatedIdea: any = null;
  let briefSaved = false;
  let briefWarning = "";
  let savedBriefContent: string | null = null;
  // Server-side timestamp of the saved brief (DB value) — the client shows
  // this instead of its own clock so the "saved" time never drifts on reload.
  let briefUpdatedAt: string | null = null;
  // M21: the fields the update block actually applied — returned to the
  // client so the decisions log doesn't depend on parsing persisted messages.
  let appliedUpdates: string[] = [];
  // Per-field detail for the decisions log (what actually changed).
  let decisionDetails: AppliedDecision[] = [];
  // Set when the scope-lock guard rejected an unrequested feature expansion.
  let scopeGuardNote = "";
  // True only when a history snapshot was written — lets the client keep the
  // version badge in sync without re-fetching the list.
  let versionCreated = false;

  // Case-insensitive + tolerant of CRLF/extra info words: a "```Brief" block
  // used to slip through and show raw fence markers in the chat.
  const briefMatch =
    reply.match(/```[ \t]*brief\b[^\r\n]*[\r\n]+([\s\S]*?)[\r\n]*```/i) ||
    reply.match(/~~~[ \t]*brief\b[^\r\n]*[\r\n]+([\s\S]*?)[\r\n]*~~~/i);
  if (briefMatch && briefMatch[1].trim().length > 50) {
    const briefContent = briefMatch[1].trim().slice(0, 20000);
    const usableFeatures = cleanFeatureList(features, 12);
    if (usableFeatures.length >= MIN_BRIEF_FEATURES) {
      // Snapshot the previous brief so updates stay revertible (atomic with
      // the write — see saveDocWithSnapshot).
      const saved = await saveDocWithSnapshot(idea.id, "REFINED_BRIEF", briefContent);
      briefSaved = true;
      savedBriefContent = briefContent;
      briefUpdatedAt = saved.doc.updatedAt.toISOString();
    } else {
      // Save brief is blocked until the idea has >=4 concrete MVP features.
      briefWarning = `Brief not saved — add at least ${MIN_BRIEF_FEATURES} concrete MVP features first (currently ${usableFeatures.length}). Use “Draft idea from analysis” or describe the MVP features, then save the brief.`;
    }
    cleaned = cleaned.replace(briefMatch[0], "").trim();
  }

  // D4: find the ```update block anywhere in the reply (not only trailing —
  // the model sometimes adds prose after it). Take the last one, which is
  // where the system prompt tells the model to put it.
  const updateMatches = [...cleaned.matchAll(/```[ \t]*update\b\s*([\s\S]*?)\s*```/gi)];
  const match =
    updateMatches.length > 0 ? updateMatches[updateMatches.length - 1] : null;
  if (match && match.index != null) {
    const blockIndex = match.index;
    const blockText = match[0];
    const blockJson = match[1];
    // D3: slice with `cleaned`'s own indices (the match came from `cleaned`,
    // not `reply`), and remove only the block so trailing prose survives.
    cleaned = (
      cleaned.slice(0, blockIndex) + cleaned.slice(blockIndex + blockText.length)
    ).trim();
    try {
      const upd = JSON.parse(blockJson);
      const data: any = {};
      const applied: string[] = [];
      const decisions: AppliedDecision[] = [];
      if (Array.isArray(upd.features)) {
        const nextFeatures = upd.features
          .map((x: unknown) => String(x ?? "").trim())
          .filter((x: string) => x.length > 0);
        // Safety net: if the new list is less than half the size of the
        // current one, the model almost certainly sent a partial list by
        // mistake — applying it would wipe the user's idea. Keep the old
        // list and log the rejection instead of deleting their work.
        if (nextFeatures.length < features.length / 2 && features.length >= 3) {
          console.warn(
            `[refine] rejected destructive features update for idea ${idea.id}: ` +
              `got ${nextFeatures.length} features, current has ${features.length}`
          );
        } else if (
          nextFeatures.length > features.length &&
          features.length > 0 &&
          !ADD_INTENT.test(message) &&
          appendsToExisting(features, nextFeatures)
        ) {
          // SCOPE LOCK: the user did not ask for new features — an expanded
          // list here is decision detail split out of existing features
          // (e.g. "auto-match only on amount + reference" turned into a new
          // row instead of being folded into the existing feature).
          console.warn(
            `[refine] rejected scope-expanding features update for idea ${idea.id}: ` +
              `${features.length} -> ${nextFeatures.length} without an explicit add request`
          );
          scopeGuardNote =
            `Kept the MVP feature list at ${features.length} features — the extra items read as details of existing features. Ask to add a feature explicitly if you want a new one.`;
        } else if (JSON.stringify(nextFeatures) !== JSON.stringify(features)) {
          data.features = JSON.stringify(nextFeatures);
          applied.push("features");
          const added = nextFeatures.filter((f: string) => !features.includes(f));
          const removed = features.filter((f) => !nextFeatures.includes(f));
          const bits = [`MVP features ${features.length} → ${nextFeatures.length}`];
          if (added.length) {
            bits.push(
              `added: ${added
                .slice(0, 3)
                .map((f: string) => clipText(f, 60))
                .join("; ")}${added.length > 3 ? ` +${added.length - 3} more` : ""}`
            );
          }
          if (removed.length) {
            bits.push(
              `removed: ${removed
                .slice(0, 3)
                .map((f) => clipText(f, 60))
                .join("; ")}${removed.length > 3 ? ` +${removed.length - 3} more` : ""}`
            );
          }
          decisions.push({ key: "features", summary: bits.join(" · ") });
        }
      }
      if (
        typeof upd.pitch === "string" &&
        upd.pitch.trim() &&
        upd.pitch.trim() !== String(idea.pitch ?? "").trim()
      ) {
        data.pitch = upd.pitch.trim();
        applied.push("pitch");
        decisions.push({ key: "pitch", summary: `Pitch → “${clipText(upd.pitch, 90)}”` });
      }
      if (
        typeof upd.targetAudience === "string" &&
        upd.targetAudience.trim() &&
        upd.targetAudience.trim() !== String(idea.targetAudience ?? "").trim()
      ) {
        data.targetAudience = upd.targetAudience.trim();
        applied.push("targetAudience");
        decisions.push({
          key: "targetAudience",
          summary: `Target audience → ${clipText(upd.targetAudience, 110)}`,
        });
      }
      if (
        typeof upd.monetization === "string" &&
        upd.monetization.trim() &&
        upd.monetization.trim() !== String(idea.monetization ?? "").trim()
      ) {
        data.monetization = upd.monetization.trim();
        applied.push("monetization");
        decisions.push({
          key: "monetization",
          summary: `Monetization → ${clipText(upd.monetization, 110)}`,
        });
      }
      if (Object.keys(data).length > 0) {
        // Snapshot the CURRENT idea fields before the AI update applies, so
        // every AI change is undoable from the History panel. Only snapshot
        // when at least one field will actually change — the model sometimes
        // echoes unchanged values. A snapshot failure must never break chat.
        const currentValues: Record<string, string | null> = {
          features: idea.features,
          pitch: idea.pitch,
          targetAudience: idea.targetAudience,
          monetization: idea.monetization,
        };
        const willChange = Object.keys(data).some(
          (k) => String(data[k] ?? "") !== String(currentValues[k] ?? "")
        );
        if (willChange) {
          try {
            await prisma.ideaVersion.create({
              data: {
                ideaId: idea.id,
                title: idea.title,
                pitch: idea.pitch,
                features: idea.features,
                targetAudience: idea.targetAudience,
                monetization: idea.monetization,
                note: `before AI update: ${applied.join(", ")}`,
              },
            });
            versionCreated = true;
          } catch (err) {
            console.error("[refine/chat] failed to snapshot idea version:", err);
          }
        }
        updatedIdea = await prisma.idea.update({
          where: { id: idea.id },
          data,
        });
        appliedUpdates = applied;
        decisionDetails = decisions;
      }
    } catch {
      // Malformed update block — leave the idea untouched.
    }
  }

  // Safety net: a malformed or unterminated ```brief / ```update fence must
  // never leak into the visible reply (the client also strips at render time
  // for older saved messages).
  cleaned = cleaned
    .replace(/```[ \t]*(?:brief|update)\b[\s\S]*?(?:```|$)/gi, "")
    .replace(/~~~[ \t]*(?:brief|update)\b[\s\S]*?(?:~~~|$)/gi, "")
    .trim();
  if (scopeGuardNote) {
    cleaned = cleaned ? `${cleaned}\n\n${scopeGuardNote}` : scopeGuardNote;
  }
  if (briefWarning) {
    cleaned = cleaned ? `${cleaned}\n\n⚠️ ${briefWarning}` : `⚠️ ${briefWarning}`;
  }

  // Persist the assistant side of the exchange (the user side was saved
  // before the AI call, so a mid-flight 500 doesn't lose it).
  await prisma.refineMessage.create({
    data: {
      projectId,
      ideaId,
      userId: auth.user.id,
      role: "assistant",
      content: cleaned.slice(0, 8000),
    },
  });

  let refreshedFeatures: string[] = features;
  if (updatedIdea) {
    try {
      refreshedFeatures = JSON.parse(updatedIdea.features ?? "[]");
    } catch {
      // ignore
    }
  }

  return NextResponse.json({
    reply: cleaned,
    briefSaved,
    briefWarning,
    brief: savedBriefContent,
    briefUpdatedAt,
    appliedUpdates,
    decisions: decisionDetails,
    versionCreated,
    model: await getModel(auth.user.id),
    idea: updatedIdea
      ? {
          id: updatedIdea.id,
          title: updatedIdea.title,
          pitch: updatedIdea.pitch,
          features: refreshedFeatures,
          targetAudience: updatedIdea.targetAudience,
          monetization: updatedIdea.monetization,
          updatedAt: updatedIdea.updatedAt,
        }
      : null,
  });
}
