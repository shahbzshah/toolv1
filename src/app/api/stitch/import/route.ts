import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import {
  generationKeyFor,
  importScreensFromStitch,
  resolveStitchKey,
  StitchNotConnectedError,
} from "@/lib/stitch";
import {
  isStitchLinkUnavailable,
  stitchImportLinkUnavailableMessage,
} from "@/lib/stitch-link";
import { estimateTokens, logAiUsage, completeAiUsage } from "@/lib/usage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

/**
 * POST /api/stitch/import { projectId, ideaId, stitchUrl }
 * Import the screens of an EXISTING Stitch project (e.g. one generated
 * manually in the Stitch tab) without regenerating: parse the project
 * ID from the pasted link, list its screens via the SDK, download their
 * HTML, and import only the screens not already in the project.
 * Records the import on the prompt row so auto-generation for the same
 * prompt dedupes against it afterwards.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const { projectId, ideaId, stitchUrl } = (await req.json().catch(() => ({}))) as {
    projectId?: string;
    ideaId?: string;
    stitchUrl?: string;
  };
  if (!projectId || !ideaId || !stitchUrl?.trim()) {
    return NextResponse.json({ error: "Missing projectId, ideaId or Stitch link." }, { status: 400 });
  }
  const idMatch =
    stitchUrl.match(/(?:projects?|screens)\/(\d{6,})/) ||
    stitchUrl.match(/[?&](?:projectId|project)=\s*(\d{6,})/) ||
    stitchUrl.trim().match(/^(\d{6,})$/);
  if (!idMatch) {
    return NextResponse.json(
      { error: "That doesn't look like a Stitch project link. Paste the project URL from Stitch." },
      { status: 400 }
    );
  }
  const stitchProjectId = idMatch[1];

  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: { id: true, platform: true },
  });
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });

  const idea = await prisma.idea.findFirst({
    where: { id: ideaId, projectId },
    select: { id: true, status: true },
  });
  if (!idea) return NextResponse.json({ error: "Idea not found." }, { status: 404 });

  const prompt = await prisma.stitchPrompt.findFirst({
    where: { projectId, project: { userId: auth.user.id } },
    orderBy: { createdAt: "desc" },
  });

  const attemptId = await logAiUsage({
    userId: auth.user.id,
    projectId,
    kind: "design",
    tokensIn: estimateTokens(stitchUrl.length),
  });

  try {
    const {
      batchId,
      created,
      kept,
      skipped,
      totalChars,
      canvasDedupe,
    } = await importScreensFromStitch(
      auth.user.id,
      projectId,
      stitchProjectId
    );

    if (prompt) {
      const deviceType = project.platform === "web" || project.platform === "desktop" ? "DESKTOP" : "MOBILE";
      await prisma.stitchPrompt
        .update({
          where: { id: prompt.id },
          data: {
            stitchProjectId,
            generationKey: generationKeyFor(prompt.id, deviceType),
            generatedBatchId: batchId,
            generatedAt: new Date(),
            generatingAt: null,
          },
        })
        .catch(() => {});
    }

    await completeAiUsage(attemptId, estimateTokens(totalChars));
    return NextResponse.json({
      ok: true,
      stitchProjectId,
      batchId,
      imported: created.length,
      kept,
      skipped,
      canvasDedupe,
      uploads: created,
    });
  } catch (err) {
    if (err instanceof StitchNotConnectedError) {
      return NextResponse.json(
        { error: "Stitch is not connected yet. Add your Stitch API key to import by link.", needsKey: true },
        { status: 409 }
      );
    }
    console.error("[stitch/import] failed:", err);
    const raw = err instanceof Error ? err.message : "";
    const code = (err as { code?: string })?.code;
    if ((code === "NOT_FOUND" || isStitchLinkUnavailable(err)) && !raw.includes("STITCH_HTML_UNAVAILABLE")) {
      const resolved = await resolveStitchKey(auth.user.id).catch(() => null);
      return NextResponse.json(
        {
          error: stitchImportLinkUnavailableMessage(resolved?.source ?? null, stitchProjectId),
          needsLink: true,
          keySource: resolved?.source ?? null,
        },
        { status: 409 }
      );
    }
    const unavailableDetail = raw.replace(/^STITCH_HTML_UNAVAILABLE:\s*/, "").slice(0, 900);
    const friendly = raw.includes("STITCH_DOWNLOAD_BLOCKED")
      ? "Stitch blocks API-key downloads of screen HTML right now. Download the ZIP in Stitch and drop it in the Artifact Archive below — it imports exactly the same way."
      : raw.includes("STITCH_HTML_UNAVAILABLE")
        ? `Stitch listed the screens, but one or more screen files could not be downloaded right now. Try the import again, or drop the ZIP in the Archive below. (${unavailableDetail})`
        : raw.includes("has no screens yet")
          ? raw
          : code === "AUTH_FAILED"
            ? "Stitch rejected the API key. Reconnect it in Settings."
            : `Import failed. Check the link and try again, or drop the ZIP in the Archive below.${raw ? ` (${code ? `${code}: ` : ""}${raw.slice(0, 180)})` : ""}`;
    return NextResponse.json({ error: friendly }, { status: 502 });
  }
}
