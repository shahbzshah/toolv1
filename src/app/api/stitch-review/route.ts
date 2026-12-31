import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { chatDetailed, parseJsonLoose, aiErrorMessage, AIConfigError } from "@/lib/ai";
import { requireUser } from "@/lib/auth";
import { checkAiAccess } from "@/lib/ai-quota";
import { estimateTokens, logAiUsage } from "@/lib/usage";
import { resolveUploadContents } from "@/lib/upload-content";

export const runtime = "nodejs";
export const maxDuration = 60;

export type StitchReview = {
  alignmentScore: number; // 1-10 — how well the design covers the idea
  matches: string[]; // features well represented in the design
  gaps: string[]; // features from the idea missing in the design
  recommendations: string[]; // concrete prompts/changes for Stitch
};

/**
 * POST /api/stitch-review
 * Compares the approved idea + Stitch prompt against the uploaded design
 * export and reports alignment, gaps, and recommended fixes.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const aiGate = await checkAiAccess(auth.user.id);
  if (!aiGate.ok) {
    return NextResponse.json({ error: aiGate.error }, { status: aiGate.status });
  }

  try {
    const body = await req.json();
    const projectId = String(body?.projectId ?? "");
    if (!projectId) {
      return NextResponse.json({ error: "projectId is required." }, { status: 400 });
    }

    const project = await prisma.project.findFirst({
      where: { id: projectId, userId: auth.user.id },
      include: {
        ideas: { where: { status: "approved" } },
        stitchPrompt: true,
        uploads: true,
      },
    });
    if (!project) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    const idea = project.ideas[0];
    if (!idea) {
      return NextResponse.json(
        { error: "No approved idea in this project yet." },
        { status: 400 }
      );
    }

    // Review only the CURRENT version's screens: uploads are grouped by
    // batchId (one import = one version). The newest batch is the current
    // version; older batches are previous designs, not evidence about this
    // one. HTML only — screenshots and DESIGN.md carry no screen text.
    // Hydrate shared-blob refs (duplicated projects) before reading content.
    const resolvedUploads = await resolveUploadContents(project.uploads);
    const htmlUploads = resolvedUploads
      .filter((u) => u.type === "html" && u.content)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    if (htmlUploads.length === 0) {
      return NextResponse.json(
        { error: "Upload a Stitch design export first — the review needs actual screens to compare against your idea." },
        { status: 400 }
      );
    }
    const currentBatch = htmlUploads[0].batchId ?? "legacy";
    const currentScreens = htmlUploads
      .filter((u) => (u.batchId ?? "legacy") === currentBatch)
      .slice(0, 6);

    // The AI needs what the UI SAYS, not the markup — raw HTML (scripts,
    // styles, Tailwind classes) bloats the prompt and slows the model.
    // Same visible-text extraction as the coverage analysis: 4000 chars
    // per screen, because the old 900-char cut hid content deep in long
    // screens (notification/export/crash-reporting UI sits past offset
    // 1700 on the Settings screen) and the review kept calling it missing.
    function extractVisibleText(html: string): string {
      return html
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 4000);
    }

    const uploadSummaries = currentScreens
      .map((u) => {
        const text = extractVisibleText(u.content ?? "");
        return `[screen] ${u.filename}\n${text || "(no readable text in this file)"}`;
      })
      .join("\n\n");

    if (!uploadSummaries.trim()) {
      return NextResponse.json(
        { error: "Upload a Stitch design export first — the review needs actual screens to compare against your idea." },
        { status: 400 }
      );
    }

    const designContext = `Uploaded design exports:\n${uploadSummaries}`;

    const system =
      "You are a meticulous product designer reviewing whether a UI design matches the product it was designed for. You respond ONLY with valid JSON — no markdown fences, no commentary.";

    const user = `Review how well the design covers the approved app idea.

Idea: ${idea.title}
Pitch: ${idea.pitch}
Features:
${(() => {
  try {
    const arr = JSON.parse(idea.features);
    return Array.isArray(arr) ? arr.map((f: string) => `- ${f}`).join("\n") : "";
  } catch {
    return "";
  }
})()}
${project.stitchPrompt ? `\nStitch prompt used (screens: ${project.stitchPrompt.screens}):\n${project.stitchPrompt.promptText.slice(0, 2000)}` : "\n(No Stitch prompt generated.)"}

${designContext}

Respond with a JSON object:
{"alignmentScore": number (1-10, how well the design/prompt covers the idea's features), "matches": string[] (features well represented, at most 5, one short line each), "gaps": string[] (features from the idea missing or underrepresented in the design, at most 5, one short line each), "recommendations": string[] (concrete, copy-paste-ready additions or tweaks to fix each gap, at most 5, one short line each)}

Keep the output stable between runs: list gaps in the SAME order as the FEATURES list above, give EXACTLY one recommendation per gap in that same order, and phrase each recommendation as one short imperative sentence naming the screen and the control to add. Do not invent gaps outside the feature list, and do not reword the same gap differently — the same design must give the same review. A feature listed in matches MUST NOT also appear in gaps: put a feature in gaps only when no screen shows a working control for it.`;

    // Hard time budget under Vercel's 60s gateway limit. Every AI call gets
    // its remaining budget as an AbortSignal timeout, so a stalled provider
    // request is actually cancelled (it used to keep running in the background
    // and compete with the retry — the route once took 111s).
    const BUDGET_MS = 52_000;
    const startedAt = Date.now();
    const remaining = (reserveMs: number) =>
      Math.max(0, BUDGET_MS - (Date.now() - startedAt) - reserveMs);

    const messages = [
      { role: "system" as const, content: system },
      { role: "user" as const, content: user },
    ];
    const callModel = async (timeoutMs: number): Promise<StitchReview> => {
      // chatDetailed does one fetch; no hidden second call, so the timeout is
      // a true cap. Temperature 0.1 keeps the review stable across runs.
      const r = await chatDetailed(messages, {
        temperature: 0.1,
        maxTokens: 1200,
        userId: auth.user.id,
        timeoutMs,
      });
      if (!r.content.trim()) {
        throw new Error("megahai API returned an empty response.");
      }
      return parseJsonLoose<StitchReview>(r.content);
    };

    let review: StitchReview;
    // First attempt gets at most half the budget (25s), leaving room for one
    // retry when the provider stalls or drops the connection.
    const firstBudget = Math.max(5_000, Math.min(25_000, Math.floor(remaining(2_500) * 0.5)));
    try {
      review = await callModel(firstBudget);
    } catch (firstErr) {
      // A config error (missing key, bad settings) cannot be fixed by a retry.
      if (firstErr instanceof AIConfigError) throw firstErr;
      const left = remaining(2_500);
      if (left < 4_000) throw firstErr;
      console.warn("[stitch-review] first attempt failed, retrying:", firstErr);
      review = await callModel(left);
    }

    if (!review || typeof review !== "object" || typeof review.alignmentScore !== "number") {
      throw new Error("AI returned an invalid review.");
    }

    // The prompt forbids a feature from being both a match and a gap, but the
    // model still does it sometimes (e.g. "Password protection …" listed as
    // implemented on Settings AND as a gap). Enforce the rule here: drop any
    // gap whose wording mostly repeats a match, and drop the recommendation
    // paired with that gap (recommendations are one-per-gap, same order).
    const keepStrings = (v: unknown): string[] =>
      Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x.trim().length > 0) : [];
    const matches = keepStrings(review.matches).slice(0, 5);
    const rawGaps = keepStrings(review.gaps).slice(0, 5);
    const rawRecs = keepStrings(review.recommendations).slice(0, 5);
    const STOP = new Set([
      "the", "and", "for", "with", "via", "from", "into", "that", "this",
      "screen", "screens", "app", "capability", "capabilities", "functionality",
    ]);
    const words = (s: string) =>
      new Set(
        s.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter((w) => w.length > 2 && !STOP.has(w))
      );
    const gapRepeatsMatch = (gap: string, match: string): boolean => {
      const g = words(gap);
      if (g.size === 0) return false;
      const m = words(match);
      let hit = 0;
      for (const w of g) if (m.has(w)) hit++;
      return hit / g.size >= 0.6;
    };
    const gaps: string[] = [];
    const recommendations: string[] = [];
    rawGaps.forEach((gap, i) => {
      if (matches.some((m) => gapRepeatsMatch(gap, m))) return;
      gaps.push(gap);
      if (rawRecs[i]) recommendations.push(rawRecs[i]);
    });
    if (gaps.length !== rawGaps.length) {
      console.log(`[stitch-review] dropped ${rawGaps.length - gaps.length} gap(s) that repeated a match`);
    }
    review = { ...review, matches, gaps, recommendations };

    // Persist the review per design version (Synthesis Scorecard survives a
    // reload and the last score stays visible until a new review runs).
    try {
      let map: Record<string, unknown> = {};
      if (project.designReviewAi) {
        const parsed: unknown = JSON.parse(project.designReviewAi);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          map = parsed as Record<string, unknown>;
        }
      }
      map[currentBatch] = {
        review,
        alignmentScore: review.alignmentScore,
        versionKey: currentBatch,
        at: new Date().toISOString(),
      };
      await prisma.project.update({
        where: { id: projectId },
        data: { designReviewAi: JSON.stringify(map) },
      });
    } catch (persistErr) {
      // Persisting is best-effort — the review still returns to the page.
      console.warn("[stitch-review] could not persist review:", persistErr);
    }

    // Track AI token consumption (estimated — the API returns no usage).
    await logAiUsage({
      userId: auth.user.id,
      projectId,
      kind: "design",
      tokensIn: estimateTokens(system.length + user.length),
      tokensOut: estimateTokens(JSON.stringify(review).length),
    });

    return NextResponse.json({ review });
  } catch (err) {
    if (err instanceof AIConfigError) {
      return NextResponse.json({ error: err.message }, { status: 500 });
    }
    console.error("Stitch review failed:", err);
    return NextResponse.json({ error: aiErrorMessage(err) }, { status: 502 });
  }
}