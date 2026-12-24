import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { chatJson } from "@/lib/ai";
import { checkAiAccess } from "@/lib/ai-quota";
import { logAiUsage, estimateTokens } from "@/lib/usage";
import { resolveUploadContents } from "@/lib/upload-content";
import {
  buildScreenEvidence,
  matchFeatureDeterministically,
  renderScreenEvidence,
} from "@/lib/coverage-match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/design/analyze-coverage — AI analyzes uploaded Stitch screens
 * against the idea's feature list to determine which features are actually
 * covered by the UI. Uses the user's BYOK key or the shared MegahAI key (via lib/ai).
 *
 * Body: { projectId: string }
 * Returns: { results: [{ feature, covered, matchedFile, reason }] }
 */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const { projectId, versionKey } = await req.json().catch(() => ({}));
  if (!projectId || typeof projectId !== "string") {
    return NextResponse.json({ error: "Project ID is required." }, { status: 400 });
  }

  // Verify ownership.
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    include: {
      ideas: {
        orderBy: { updatedAt: "desc" },
        take: 5,
        select: { features: true, title: true, status: true },
      },
      uploads: {
        orderBy: { createdAt: "desc" },
        take: 20,
        select: { filename: true, type: true, content: true, contentRef: true, batchId: true },
        where: { type: "html" },
      },
    },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }

  // Canonical feature list: the approved (locked) idea wins, newest updated —
  // the same source Docs/PRD/export use. Fall back to the newest row only when
  // nothing is approved yet.
  const idea =
    project.ideas.find((i) => i.status === "approved") ?? project.ideas[0];
  if (!idea) {
    return NextResponse.json({ error: "No idea found for this project." }, { status: 400 });
  }

  let features: string[] = [];
  try {
    const parsed = JSON.parse(idea.features);
    features = Array.isArray(parsed) ? parsed : [];
  } catch {
    return NextResponse.json({ error: "Could not parse idea features." }, { status: 400 });
  }
  if (features.length === 0) {
    return NextResponse.json({ error: "No features to analyze." }, { status: 400 });
  }

  // Hydrate shared-blob refs (duplicated projects) before reading content.
  const resolvedUploads = await resolveUploadContents(project.uploads);
  const allUploads = resolvedUploads.filter((u) => u.content);
  if (allUploads.length === 0) {
    return NextResponse.json(
      { error: "No uploaded screens with content to analyze." },
      { status: 400 }
    );
  }

  // Judge ONLY the selected version's screens (the client sends its
  // batchId as versionKey; "legacy" means uploads with no batchId).
  // The old code read the latest 20 uploads across ALL versions, so the
  // verdict cited old files and missed fixes that were already uploaded.
  // No versionKey sent → newest batch, same as the design review.
  const newestBatch = allUploads[0].batchId ?? "legacy";
  const wantedBatch =
    typeof versionKey === "string" && versionKey.length > 0
      ? versionKey
      : newestBatch;
  let uploads = allUploads.filter(
    (u) => (u.batchId ?? "legacy") === wantedBatch
  );
  if (uploads.length === 0) {
    uploads = allUploads.filter(
      (u) => (u.batchId ?? "legacy") === newestBatch
    );
  }

  // Check email verification + AI quota.
  const aiGate = await checkAiAccess(auth.user.id);
  if (!aiGate.ok) {
    return NextResponse.json({ error: aiGate.error }, { status: aiGate.status });
  }

  // Full evidence index per screen: filename, <title>, headings, aria-label /
  // alt / placeholder values and the FULL visible text (12k cap per screen —
  // the old 900/4000-char cuts hid real content deep in long screens).
  const screens = uploads.map((u) => buildScreenEvidence(u.filename, u.content || ""));
  const screensSummary = screens.map(renderScreenEvidence).join("\n\n");

  // Deterministic synonym pass first (expiry/perishable, local speech/on-device,
  // offline/local DB, multi-currency, PIN/biometric…): the obvious hits need
  // no model, and every miss carries the exact terms that were searched.
  const deterministic = features.map((feature) =>
    matchFeatureDeterministically(feature, screens)
  );
  const aiIndexes = features
    .map((_, i) => i)
    .filter((i) => !deterministic[i].covered);

  const buildPrompt = (chunk: string[], searched: string[]) => `You are analyzing a UI design against its feature requirements.

APP: ${idea.title}

FEATURES (each must be checked):
${chunk.map((f, i) => `${i + 1}. ${f}`).join("\n")}

UPLOADED SCREENS (full evidence: filename, title, headings, aria-label/alt/placeholder labels, and text):
${screensSummary}

The deterministic synonym matcher already searched for: ${searched.join(", ") || "(no extra terms)"} — and found nothing for the features above.

For EACH feature above, determine whether the uploaded UI screens actually implement it. A feature is "covered" if any screen shows UI for it — buttons, forms, lists, charts, settings, headings, or labels that would let a user accomplish that feature. Filenames, titles, headings and aria-labels count as evidence.

Be generous with semantic matching: if a screen's text mentions the concept (e.g. "daily goal", "hydration", "ml"), it covers "customizable daily water intake goals". A feature may be "not covered" ONLY when no screen has any related UI, text, heading, label or filename — when not covered, your reason MUST cite the strongest related thing you found on the screens (or state "nothing related found").

Respond with ONLY a JSON array, one object per feature, in the same order:
[{"covered": true/false, "matchedFile": "filename or null", "reason": "one sentence explaining why, naming the screen and the visible text/heading you relied on"}]

No other text.`;

  try {
    type AiVerdict = { covered: boolean; matchedFile: string | null; reason: string };
    const aiByIndex = new Map<number, AiVerdict>();
    const aiWork = (async () => {
      if (aiIndexes.length === 0) return;
      // The model is slow: split the remaining features in chunks of 6 and
      // run them in parallel (wall time ≈ one chunk).
      const CHUNK = 6;
      const chunks: number[][] = [];
      for (let i = 0; i < aiIndexes.length; i += CHUNK) {
        chunks.push(aiIndexes.slice(i, i + CHUNK));
      }
      const parts = await Promise.all(
        chunks.map((indexes) => {
          const chunk = indexes.map((i) => features[i]);
          const searched = [...new Set(indexes.flatMap((i) => deterministic[i].searched))].slice(0, 24);
          return chatJson<AiVerdict[]>(
            [{ role: "user", content: buildPrompt(chunk, searched) }],
            { temperature: 0.1, maxTokens: 2000, userId: auth.user.id }
          ).then((verdicts) => ({ indexes, verdicts }));
        })
      );
      for (const { indexes, verdicts } of parts) {
        if (!Array.isArray(verdicts) || verdicts.length !== indexes.length) {
          throw new Error("AI returned an unexpected shape.");
        }
        indexes.forEach((featureIndex, j) => aiByIndex.set(featureIndex, verdicts[j]));
      }
    })();
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("AI analysis timed out after 45 seconds. Try again — it may work on retry.")), 45_000)
    );
    await Promise.race([aiWork, timeoutPromise]);

    const results = features.map((feature, i) => {
      const det = deterministic[i];
      if (det.covered) {
        return {
          feature,
          covered: true,
          matchedFile: det.matchedFile,
          reason: `Matched ${det.matchedTerms.map((t) => `"${t}"`).join(", ")} in ${
            det.matchedFile ?? "the screens"
          }.`,
          evidence: `terms searched: ${det.searched.slice(0, 16).join(", ")}`,
          source: "local" as const,
        };
      }
      const ai = aiByIndex.get(i);
      const searchedNote = `Searched: ${det.searched.slice(0, 16).join(", ") || "feature keywords"}`;
      return {
        feature,
        covered: !!ai?.covered,
        matchedFile: ai?.matchedFile || null,
        reason: `${ai?.reason || (ai ? "Not found on the screens." : "Not analyzed.")} (${searchedNote})`,
        evidence: `terms searched: ${det.searched.slice(0, 16).join(", ")}`,
        source: "ai" as const,
      };
    });

    await logAiUsage({
      userId: auth.user.id,
      projectId,
      kind: "design-coverage-analysis",
      tokensIn: estimateTokens(
        screensSummary.length + features.join(" ").length
      ),
      tokensOut: estimateTokens(JSON.stringify(results.map((r) => r.reason)).length),
    });

    return NextResponse.json({ results });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Analysis failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
