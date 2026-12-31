import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { importScreensFromStitch, resolveStitchKey, StitchNotConnectedError } from "@/lib/stitch";
import {
  isStitchLinkUnavailable,
  stitchKeySourceLabel,
  stitchLinkUnavailableMessage,
} from "@/lib/stitch-link";
import {
  buildStitchProgress,
  isGenerationFresh,
  parseExpectedScreens,
} from "@/lib/stitch-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

/**
 * POST /api/stitch/sync { projectId, ideaId }
 * Pull whatever screens the LINKED Stitch project currently has that
 * aren't imported here yet (refreshes existing screens on force sync) —
 * no regeneration, no link pasting. The
 * prompt row's stored stitchProjectId is the address; callers bind it
 * via auto-generation or the one-time paste-a-link import.
 *   409 { needsLink } — no Stitch project bound to this prompt yet
 *   409 { needsKey }  — no Stitch API key connected
 *   200 { imported: 0, updated: 0, noScreens: true } — Stitch lists no screens
 *     (upstream quirk for some projects; treated as nothing-new)
 */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const { projectId, ideaId, force } = (await req.json().catch(() => ({}))) as {
    projectId?: string;
    ideaId?: string;
    force?: boolean;
  };
  if (!projectId || !ideaId) {
    return NextResponse.json({ error: "Missing projectId or ideaId." }, { status: 400 });
  }

  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: { id: true },
  });
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });

  const idea = await prisma.idea.findFirst({
    where: { id: ideaId, projectId },
    select: { id: true },
  });
  if (!idea) return NextResponse.json({ error: "Idea not found." }, { status: 404 });

  const prompt = await prisma.stitchPrompt.findFirst({
    where: { projectId, project: { userId: auth.user.id } },
    orderBy: { createdAt: "desc" },
  });
  if (!prompt?.stitchProjectId) {
    return NextResponse.json(
      { error: "No Stitch project is linked yet. Paste its link once in Import generated UI to bind it.", needsLink: true },
      { status: 409 }
    );
  }
  const stitchProjectId = prompt.stitchProjectId;
  const expected = parseExpectedScreens(prompt.screens);
  // A recent generation claim means Stitch may still be producing screens:
  // partial imports keep the claim alive so the page keeps waiting instead of
  // claiming "no screens".
  const generatingFresh = isGenerationFresh(prompt.generatingAt);

  try {
    const { batchId, created, updated, kept, skipped, canvasDedupe } = await importScreensFromStitch(
      auth.user.id,
      projectId,
      stitchProjectId,
      { force: !!force }
    );
    let importedNow = batchId
      ? await prisma.upload.count({ where: { projectId, batchId, type: "html" } })
      : created.length;
    // Keep the counter equal to the imported artifacts: if this linked project
    // has no local batch of its own yet (fresh relink) but a previous stitch
    // batch still holds screens, count those instead of reporting 0 of N.
    if (importedNow === 0) {
      const newest = await prisma.upload
        .findFirst({
          where: { projectId, type: "html", batchId: { startsWith: "stitch-" } },
          orderBy: { createdAt: "desc" },
          select: { batchId: true },
        })
        .catch(() => null);
      if (newest?.batchId) {
        const n = await prisma.upload
          .count({ where: { projectId, batchId: newest.batchId, type: "html" } })
          .catch(() => 0);
        if (n > 0) importedNow = n;
      }
    }
    const progress = buildStitchProgress({
      linked: true,
      expected,
      imported: importedNow,
      generating: generatingFresh,
    });
    const deadGeneration =
      progress.expected > 0 && !progress.developing && progress.imported < progress.expected;
    // Persist the canonical batch + honest in-flight claim: counter reads this
    // row, so sync must keep generatedBatchId set even when it only discovered
    // already-imported screens, refresh the claim while developing, and clear
    // it once complete/dead (no phantom "still generating" after Stitch stops).
    if (batchId) {
      const promptPatch: {
        generatedBatchId?: string;
        generatedAt?: Date;
        generatingAt?: Date | null;
      } = {};
      if (prompt.generatedBatchId !== batchId) promptPatch.generatedBatchId = batchId;
      if (created.length > 0 || updated > 0) promptPatch.generatedAt = new Date();
      if (progress.developing) promptPatch.generatingAt = new Date();
      else if (progress.imported >= progress.expected || progress.expected > 0) {
        promptPatch.generatingAt = null;
      }
      if (Object.keys(promptPatch).length > 0) {
        await prisma.stitchPrompt
          .update({ where: { id: prompt.id }, data: promptPatch })
          .catch(() => {});
      }
    }
    return NextResponse.json({
      ok: true,
      stitchProjectId,
      batchId,
      imported: created.length,
      updated,
      kept,
      skipped,
      canvasDedupe,
      uploads: created,
      expected,
      importedTotal: importedNow,
      developing: progress.developing,
      deadGeneration,
      missing: progress.remaining,
      progress,
    });
  } catch (err) {
    if (err instanceof StitchNotConnectedError) {
      return NextResponse.json(
        { error: "Stitch is not connected yet. Add your Stitch API key in Settings.", needsKey: true },
        { status: 409 }
      );
    }
    const raw = err instanceof Error ? err.message : "";
    if (raw.includes("has no screens yet")) {
      // Stitch lists ZERO screens, but the app may already hold imported HTML
      // for this linked project (partial batch). The counter must show those
      // artifacts (1 of 9), not 0 of 9: count the recorded / linked batches,
      // falling back to the newest stitch batch that holds screens.
      const batchCandidates = [
        prompt.generatedBatchId,
        `stitch-${stitchProjectId}`,
      ].filter((b): b is string => Boolean(b));
      let localImported = 0;
      for (const batchId of batchCandidates) {
        const n = await prisma.upload
          .count({ where: { projectId, batchId, type: "html" } })
          .catch(() => 0);
        if (n > localImported) localImported = n;
      }
      if (localImported === 0) {
        const newest = await prisma.upload
          .findFirst({
            where: { projectId, type: "html", batchId: { startsWith: "stitch-" } },
            orderBy: { createdAt: "desc" },
            select: { batchId: true },
          })
          .catch(() => null);
        if (newest?.batchId) {
          localImported = await prisma.upload
            .count({ where: { projectId, batchId: newest.batchId, type: "html" } })
            .catch(() => 0);
        }
      }
      // While Stitch is still developing, "no screens yet" is not the truth —
      // report the developing state instead of the misleading "noScreens".
      const progress = buildStitchProgress({
        linked: true,
        expected,
        imported: localImported,
        generating: generatingFresh,
      });
      if (progress.developing) {
        return NextResponse.json({
          ok: true,
          stitchProjectId,
          imported: 0,
          updated: 0,
          skipped: 0,
          developing: true,
          expected,
          importedTotal: localImported,
          progress,
        });
      }
      // Linked project with no listed screens: honest state — a prompt that
      // expected screens and no live generation is a dead/empty generation,
      // not "nothing to see".
      return NextResponse.json({
        ok: true,
        stitchProjectId,
        imported: 0,
        updated: 0,
        skipped: 0,
        importedTotal: localImported,
        noScreens: expected === 0 && localImported === 0,
        deadGeneration: progress.expected > 0 && localImported < progress.expected,
        incomplete: progress.expected > 0 && localImported < progress.expected,
        missing: progress.remaining,
        expected,
        progress,
      });
    }
    if (isStitchLinkUnavailable(err)) {
      // The stored link can't be read with the current key (another Stitch
      // account / deleted project): tell the user which key and how to relink.
      const resolved = await resolveStitchKey(auth.user.id).catch(() => null);
      const keySource = resolved?.source ?? null;
      console.warn(
        `[stitch/sync] linked project unreachable (key source: ${stitchKeySourceLabel(keySource)}):`,
        raw.slice(0, 200)
      );
      return NextResponse.json(
        {
          error: stitchLinkUnavailableMessage(keySource),
          needsLink: true,
          staleLink: true,
          keySource,
        },
        { status: 409 }
      );
    }
    console.error("[stitch/sync] failed:", err);
    const code = (err as { code?: string })?.code;
    const friendly = raw.includes("STITCH_DOWNLOAD_BLOCKED")
      ? "Stitch blocks API-key downloads of screen HTML right now. Download the ZIP in Stitch and drop it in the Artifact Archive — it imports exactly the same way."
      : code === "AUTH_FAILED"
        ? "Stitch rejected the API key. Reconnect it in Settings."
        : code === "RATE_LIMITED"
          ? "Stitch rate limit hit. Wait a minute and try syncing again."
          : "Sync failed. Try the Sync button again, or drop the ZIP in the Archive below.";
    const detail = raw ? ` Stitch error: ${raw.slice(0, 400)}` : "";
    return NextResponse.json(
      { error: `${friendly}${detail}`, rawError: raw.slice(0, 1000) },
      { status: 502 }
    );
  }
}
