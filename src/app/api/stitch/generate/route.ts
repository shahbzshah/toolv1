import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import {
  generateWithStitch,
  generationKeyFor,
  importScreensFromStitch,
  resolveStitchKey,
  StitchNotConnectedError,
} from "@/lib/stitch";
import {
  decideDeadProjectRelink,
  decideResumeOutcome,
  decideStitchLinkAction,
  isStitchLinkUnavailable,
  STITCH_LINK_RESET,
  stitchKeySourceLabel,
  stitchLinkUnavailableMessage,
} from "@/lib/stitch-link";
import { estimateTokens, logAiUsage, completeAiUsage } from "@/lib/usage";
import { trimHtmlForStorage } from "@/lib/design-worker";
import {
  buildStitchProgress,
  isGenerationFresh,
  parseExpectedScreens,
} from "@/lib/stitch-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * POST /api/stitch/generate { projectId, ideaId } — the auto hand:
 * sends the stored Stitch prompt to Google Stitch via the official SDK
 * (device type from the project's platform), then imports every
 * generated screen as an Upload so preview/coverage/docs pick it up
 * exactly like a manual zip import. 409 needsKey when no Stitch key is
 * connected (own key, else the shared app key).
 */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const { projectId, ideaId, promptId, addendum } = (await req.json().catch(() => ({}))) as {
    projectId?: string;
    ideaId?: string;
    /** StitchPrompt.id — the stable per-prompt key a fix set points at. */
    promptId?: string;
    /**
     * Extra instructions appended to the stored prompt for this run only —
     * used by "Send fixes to Stitch" to apply a review's gaps. The stored
     * prompt stays canonical; the addendum changes the generation key, so a
     * revision generates a new batch instead of replaying the old one.
     */
    addendum?: string;
  };
  if (!projectId || !ideaId) {
    return NextResponse.json({ error: "Missing projectId or ideaId." }, { status: 400 });
  }
  const revision = typeof addendum === "string" ? addendum.trim().slice(0, 12000) : "";

  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: { id: true, platform: true },
  });
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });

  const idea = await prisma.idea.findFirst({
    where: { id: ideaId, projectId },
    select: { id: true, title: true, status: true },
  });
  if (!idea) return NextResponse.json({ error: "Idea not found." }, { status: 404 });
  if (idea.status !== "approved") {
    return NextResponse.json({ error: "Approve this idea first (click 'I Like This!')." }, { status: 400 });
  }

  // Bind to the exact prompt the caller means when it names one; otherwise
  // fall back to the newest prompt for the project.
  const prompt = promptId
    ? await prisma.stitchPrompt.findFirst({
        where: { id: promptId, projectId, project: { userId: auth.user.id } },
      })
    : await prisma.stitchPrompt.findFirst({
        where: { projectId, project: { userId: auth.user.id } },
        orderBy: { createdAt: "desc" },
      });
  if (!prompt?.promptText?.trim()) {
    return NextResponse.json(
      { error: "Generate the Stitch prompt first (the button above), then send it to Stitch." },
      { status: 400 }
    );
  }

  // The prompt actually sent.
  //  - Base run: the stored Stitch prompt (design the whole app).
  //  - Revision (Send fixes / lint fixes / coverage fixes): ONLY the fix
  //    instructions, framed as edits to the existing screens. The original
  //    "design the app from scratch" brief must NOT ride along — Stitch
  //    read it as a new-design request and generated new screens instead
  //    of fixing the existing ones. The route edits via `edit_screens` with
  //    the project's existing screens selected, so no screen list is needed.
  const EDIT_PREAMBLE = [
    "Edit the existing screens of this Stitch project in place to apply the fixes below.",
    "Do NOT create new screens, a new design, or a new project.",
    "Keep the current layout, navigation, theme/palette, typography and working behaviour unless a fix explicitly asks to change it; apply only these fixes.",
    "",
    "FIXES TO APPLY:",
  ].join("\n");
  const effectivePrompt = revision ? `${EDIT_PREAMBLE}\n${revision}` : prompt.promptText;

  // Idempotency: the same prompt + device type must never generate twice.
  // A completed generation for this exact prompt returns its already-
  // imported screens; an in-flight one (claimed <6 min ago) 409s.
  const deviceType = project.platform === "web" || project.platform === "desktop" ? "DESKTOP" : "MOBILE";
  // Keyed by the prompt record + this revision, not by the prompt text:
  // one prompt = one key, each fix set = one revision of it.
  const genKey = generationKeyFor(prompt.id, deviceType, revision);
  const existingJob = await prisma.stitchGenerationJob.findUnique({
    where: { projectId_generationKey: { projectId, generationKey: genKey } },
  });
  if (existingJob?.status === "completed" && existingJob.batchId) {
    const existing = await prisma.upload.findMany({
      where: { projectId, batchId: existingJob.batchId },
      orderBy: { createdAt: "asc" },
      select: { id: true, filename: true },
    });
    const expected = parseExpectedScreens(prompt.screens);
    if (existing.length > 0 && (expected === 0 || existing.length >= expected)) {
      return NextResponse.json({
        ok: true,
        alreadyGenerated: true,
        stitchProjectId: existingJob.externalProjectId ?? prompt.stitchProjectId,
        batchId: existingJob.batchId,
        imported: existing.length,
        uploads: existing,
        jobId: existingJob.id,
        status: existingJob.status,
      });
    }
  }
  const jobFresh =
    existingJob &&
    (existingJob.status === "generating" || existingJob.status === "queued") &&
    Date.now() - existingJob.heartbeatAt.getTime() < 2 * 60 * 1000;
  if (jobFresh) {
    return NextResponse.json(
      {
        error: "This prompt is already generating in Stitch. You can leave this page - the job will keep running and can be resumed.",
        generating: true,
        jobId: existingJob.id,
        status: existingJob.status,
      },
      { status: 409 }
    );
  }
  if (prompt.generationKey === genKey && prompt.generatedAt && prompt.generatedBatchId) {
    const existing = await prisma.upload.findMany({
      where: { projectId, batchId: prompt.generatedBatchId },
      orderBy: { createdAt: "asc" },
      select: { id: true, filename: true },
    });
    const expected = parseExpectedScreens(prompt.screens);
    if (existing.length > 0 && (expected === 0 || existing.length >= expected)) {
      return NextResponse.json({
        ok: true,
        alreadyGenerated: true,
        stitchProjectId: prompt.stitchProjectId,
        batchId: prompt.generatedBatchId,
        imported: existing.length,
        uploads: existing,
        ...(existingJob ? { jobId: existingJob.id, status: existingJob.status } : {}),
      });
    }
    // Batch was deleted since — fall through and regenerate.
  }
  if (
    !existingJob &&
    prompt.generationKey === genKey &&
    prompt.generatingAt &&
    Date.now() - prompt.generatingAt.getTime() < 2 * 60 * 1000
  ) {
    return NextResponse.json(
      { error: "This prompt is already generating in Stitch. Wait for it to finish, then check the uploads below.", generating: true },
      { status: 409 }
    );
  }

  // Canonical project resolution: one prompt id maps to one Stitch project,
  // so a retry or "send fixes" revision reuses that same project and never
  // creates another.
  //
  // A run that dies mid-flight (server restart, MCP timeout) leaves the prompt
  // pointing at a project that never received screens, while the real design
  // lives in the newest imported batch. Prefer the newest imported stitch
  // batch's project, then the prompt's stored id, then the job's id.
  //
  // Only when this prompt still HAS a link state though: after a prompt
  // regeneration or a manual unlink the prompt's link fields are cleared and
  // stale stitch uploads from the old prompt must not resurrect the old
  // project — the run creates a fresh Stitch project instead.
  // A fix send (revision) is different: it edits the screens the page is
  // showing and linting, and those come from the newest imported Stitch
  // batch. After a theme/prompt regeneration clears the link, the fix send
  // must still edit that project instead of failing with "no existing
  // screens to edit".
  const linkStateKnown = Boolean(
    prompt.stitchProjectId || prompt.generationKey || prompt.generatedAt
  );
  const newestBatch = linkStateKnown || revision
    ? await prisma.upload.findFirst({
        where: { projectId, type: "html", batchId: { startsWith: "stitch-" } },
        orderBy: { createdAt: "desc" },
        select: { batchId: true },
      })
    : null;
  const batchProjectId = newestBatch?.batchId?.replace(/^stitch-/, "") ?? null;
  const resumeProjectId = batchProjectId ?? prompt.stitchProjectId ?? existingJob?.externalProjectId ?? null;

  // Durable job: retries/resumes reuse the same Stitch project and job row.
  let job: Awaited<ReturnType<typeof prisma.stitchGenerationJob.create>>;
  if (existingJob) {
    job = await prisma.stitchGenerationJob.update({
      where: { id: existingJob.id },
      data: {
        status: "generating",
        attempts: { increment: 1 },
        lastErrorCode: null,
        lastErrorMessage: null,
        heartbeatAt: new Date(),
        finishedAt: null,
        startedAt: existingJob.startedAt,
        // Re-point a job that previously pointed at a stale/duplicate project.
        ...(resumeProjectId ? { externalProjectId: resumeProjectId } : {}),
      },
    });
  } else {
    try {
      job = await prisma.stitchGenerationJob.create({
        data: {
          projectId,
          generationKey: genKey,
          status: "generating",
          attempts: 1,
          externalProjectId: resumeProjectId,
        },
      });
    } catch (err) {
      if ((err as { code?: string })?.code === "P2002") {
        // Lost a race to another request creating the same prompt's job row.
        const raced = await prisma.stitchGenerationJob.findUnique({
          where: { projectId_generationKey: { projectId, generationKey: genKey } },
        });
        if (raced?.status === "completed" && raced.batchId) {
          const existing = await prisma.upload.findMany({
            where: { projectId, batchId: raced.batchId },
            orderBy: { createdAt: "asc" },
            select: { id: true, filename: true },
          });
          if (existing.length > 0) {
            return NextResponse.json({
              ok: true,
              alreadyGenerated: true,
              stitchProjectId: raced.externalProjectId ?? prompt.stitchProjectId,
              batchId: raced.batchId,
              imported: existing.length,
              uploads: existing,
              jobId: raced.id,
              status: raced.status,
            });
          }
        }
        return NextResponse.json(
          {
            error: "This prompt is already generating in Stitch. You can leave this page - the job will keep running and can be resumed.",
            generating: true,
            ...(raced ? { jobId: raced.id, status: raced.status } : {}),
          },
          { status: 409 }
        );
      }
      throw err;
    }
  }
  const jobId = job.id;
  const heartbeat = setInterval(() => {
    prisma.stitchGenerationJob
      .update({ where: { id: jobId }, data: { heartbeatAt: new Date() } })
      .catch(() => {});
  }, 30_000);
  const stopHeartbeat = () => clearInterval(heartbeat);
  const resumeTargetProjectId = job.externalProjectId ?? resumeProjectId;
  // Project id this run may reuse. A base run clears it when the linked
  // project is unreachable with the current key (see the relink branch).
  let stitchTarget: string | null = resumeTargetProjectId;

  await prisma.stitchPrompt.update({
    where: { id: prompt.id },
    data: {
      generatingAt: new Date(),
      // The last completed result stays linked until this run succeeds.
    },
  });
  try {
    if (!revision && resumeTargetProjectId) {
      // A previous attempt may have died after Stitch accepted the prompt;
      // screens can finish server-side minutes later. Import whatever the
      // existing project now holds instead of triggering another generation
      // inside the same project.
      let resumed: Awaited<ReturnType<typeof importScreensFromStitch>> | null = null;
      try {
        resumed = await importScreensFromStitch(auth.user.id, projectId, resumeTargetProjectId, {});
      } catch (err) {
        const raw = err instanceof Error ? err.message : "";
        const noScreens = raw.includes("has no screens yet");
        // Dead project with a partial local batch: Stitch reports zero screens
        // while the app already imported some -> clear the link and create ONE
        // fresh project. After that relink the fresh project has no local batch
        // and never matches the old generatedBatchId, so we never loop.
        const deadProject =
          noScreens && Boolean(prompt.generatedBatchId)
            ? decideDeadProjectRelink({
                linkedProjectId: resumeTargetProjectId,
                generatedBatchId: prompt.generatedBatchId,
                localUploadsForLinkedBatch: resumeTargetProjectId
                  ? await prisma.upload
                      .count({
                        where: {
                          projectId,
                          batchId: `stitch-${resumeTargetProjectId}`,
                          type: "html",
                        },
                      })
                      .catch(() => 0)
                  : 0,
              })
            : false;
        const linkGone = !noScreens && isStitchLinkUnavailable(err);
        // No screens yet is the normal first-run case — fall through and generate.
        if (linkGone || deadProject) {
          if (
            decideStitchLinkAction({ revision: false, linkUnavailable: true }) !== "relink"
          ) {
            throw err;
          }
          // The linked project no longer exists or belongs to another Stitch
          // account/key. Forget the dead link and let this base run create one
          // fresh project instead of failing every retry with the same error.
          console.warn(
            "[stitch/generate] linked project unreachable — clearing the link and generating a fresh project:",
            raw.slice(0, 200)
          );
          await prisma.stitchPrompt
            .update({ where: { id: prompt.id }, data: STITCH_LINK_RESET })
            .catch(() => {});
          await prisma.stitchGenerationJob
            .update({ where: { id: jobId }, data: { externalProjectId: null } })
            .catch(() => {});
          stitchTarget = null;
        } else if (!noScreens || Boolean(prompt.generatedBatchId)) {
          // Any other read error must surface (never fall through as if the
          // project were empty).
          if (!noScreens) throw err;
        }
      }
      if (resumed) {
        const batchId = `stitch-${resumeTargetProjectId}`;
        const existing = await prisma.upload.findMany({
          where: { projectId, batchId, type: "html" },
          orderBy: { createdAt: "asc" },
          select: { id: true, filename: true },
        });
        const expectedScreens = parseExpectedScreens(prompt.screens);
        const haveCount = existing.length;
        if (
          decideResumeOutcome({ expected: expectedScreens, existingInBatch: haveCount }) ===
          "complete"
        ) {
          const resumeKey = await resolveStitchKey(auth.user.id).catch(() => null);
          await prisma.stitchPrompt.update({
            where: { id: prompt.id },
            data: {
              generationKey: genKey,
              stitchProjectId: resumeTargetProjectId,
              generatedBatchId: batchId,
              generatedAt: new Date(),
              generatingAt: null,
              keySource: resumeKey?.source ?? null,
            },
          }).catch(() => {});
          await prisma.stitchGenerationJob.update({
            where: { id: jobId },
            data: {
              status: "completed",
              externalProjectId: resumeTargetProjectId,
              batchId,
              heartbeatAt: new Date(),
              finishedAt: new Date(),
              lastErrorCode: null,
              lastErrorMessage: null,
            },
          }).catch(() => {});
          stopHeartbeat();
          return NextResponse.json({
            ok: true,
            ...(resumed.created.length === 0 ? { alreadyGenerated: true } : {}),
            stitchProjectId: resumeTargetProjectId,
            batchId,
            imported: existing.length,
            uploads: existing,
            jobId,
            status: "completed",
            resumed: true,
          });
        }
        // Dead/partial generation: resume imported fewer screens than prompted
        // and no generation is running. Do NOT mark the job completed — fall
        // through and let Stitch generate the remaining screens once in this
        // same project (2026-12-25: 1/7 sign-in only used to stick forever).
        console.warn(
          `[stitch/generate] resume imported ${haveCount}/${expectedScreens} screens — continuing generation for the remaining ${expectedScreens - haveCount}`
        );
      }
    }

    const attemptId = await logAiUsage({
      userId: auth.user.id,
      projectId,
      kind: "design",
      tokensIn: estimateTokens(effectivePrompt.length),
    });

    const resolvedKey = await resolveStitchKey(auth.user.id).catch(() => null);
    const keySource = resolvedKey?.source ?? null;
    const { stitchProjectId, screens, canvasRetained } = await generateWithStitch(auth.user.id, {
      title: idea.title,
      promptText: effectivePrompt,
      deviceType,
      // Revisions EDIT the existing screens in place (edit_screens); base runs
      // generate the first design.
      edit: Boolean(revision),
      // Apply inside the project this prompt already owns — reconciled above
      // so it is the project that actually holds the current screens (null
      // after a dead link was cleared: create one fresh project).
      stitchProjectId: stitchTarget,
      // Never overwrite a known project: project creation only happens for a
      // prompt that has no Stitch project yet (one prompt = one project).
      onProjectCreated: async (sid) => {
        await prisma.stitchPrompt
          .updateMany({ where: { id: prompt.id, stitchProjectId: null }, data: { stitchProjectId: sid } })
          .catch(() => {});
        await prisma.stitchGenerationJob
          .updateMany({ where: { id: jobId, externalProjectId: null }, data: { externalProjectId: sid } })
          .catch(() => {});
      },
    });

    const batchId = `stitch-${stitchProjectId}`;
    // A revision replaces this prompt's screens rather than stacking another
    // batch: same prompt, same Stitch project, same batch id. Only clear the
    // old set once we actually have new screens to put there.
    if (screens.length > 0) {
      await prisma.upload
        .deleteMany({ where: { projectId, batchId, type: "html" } })
        .catch(() => {});
    }
    const created = [];
    for (const s of screens) {
      const row = await prisma.upload.create({
        data: {
          projectId,
          type: "html",
          filename: s.filename,
          path: `uploads/${projectId}/${s.filename}`,
          // Full worker-processed screen (2M cap + truncation marker), same
          // as importScreensFromStitch. The old 60k slice cut the document
          // dead mid-body: previews broke and Design Lint scored the missing
          // tail as "no findings", so a lint-fix send looked improved until
          // the next sync restored the full screen.
          content: trimHtmlForStorage(s.html, 2_000_000),
          batchId,
        },
        select: { id: true, filename: true },
      });
      created.push(row);
    }

    const expectedScreens = parseExpectedScreens(prompt.screens);
    const progress = buildStitchProgress({
      linked: true,
      expected: expectedScreens,
      imported: created.length,
      // Stitch often returns the first screen before the rest: keep the claim
      // alive while screens are still outstanding so the page keeps waiting.
      generating: true,
    });
    await prisma.stitchPrompt.update({
      where: { id: prompt.id },
      data: {
        generationKey: genKey,
        stitchProjectId,
        generatedBatchId: batchId,
        generatedAt: new Date(),
        generatingAt: progress.developing ? new Date() : null,
        // Which key created/updated this Stitch project (own vs app-level) —
        // Stitch projects are account-scoped, so this explains 404s.
        keySource,
      },
    }).catch(() => {});

    await prisma.stitchGenerationJob
      .update({
        where: { id: jobId },
        data: {
          status: "completed",
          externalProjectId: stitchProjectId,
          batchId,
          heartbeatAt: new Date(),
          finishedAt: new Date(),
          lastErrorCode: null,
          lastErrorMessage: null,
        },
      })
      .catch(() => {});
    stopHeartbeat();
    await completeAiUsage(
      attemptId,
      estimateTokens(screens.reduce((n, s) => n + s.html.length, 0))
    );
    return NextResponse.json({
      ok: true,
      stitchProjectId,
      batchId,
      imported: created.length,
      uploads: created,
      jobId,
      status: "completed",
      expected: expectedScreens,
      developing: progress.developing,
      progress,
      // Edit runs only: false = the edits were imported here but Stitch's
      // project canvas still points at the previous screens.
      ...(canvasRetained === undefined ? {} : { canvasRetained }),
    });
  } catch (err) {
    stopHeartbeat();
    // Release the claim so the user can retry immediately — EXCEPT when a fix
    // send hit "no screens to edit yet" while Stitch is still developing: the
    // claim must stay alive so the page keeps waiting instead of dead-ending.
    const catchMessage = err instanceof Error ? err.message : "";
    const developingDeadEnd =
      catchMessage.includes("STITCH_NO_SCREENS_TO_EDIT") &&
      isGenerationFresh(prompt.generatingAt);
    const errCode = (err as { code?: string })?.code ?? null;
    await prisma.stitchGenerationJob
      .update({
        where: { id: jobId },
        data: {
          status: developingDeadEnd ? "generating" : "failed",
          heartbeatAt: new Date(),
          finishedAt: developingDeadEnd ? null : new Date(),
          lastErrorCode: errCode,
          lastErrorMessage: (err instanceof Error ? err.message : "Stitch generation failed.").slice(0, 400),
        },
      })
      .catch(() => {});
    if (!developingDeadEnd) {
      await prisma.stitchPrompt
        .update({ where: { id: prompt.id }, data: { generatingAt: null } })
        .catch(() => {});
    }
    if (err instanceof StitchNotConnectedError) {
      return NextResponse.json(
        { error: "Stitch is not connected yet. Add your Stitch API key to auto-generate.", needsKey: true },
        { status: 409 }
      );
    }
    if (developingDeadEnd) {
      return NextResponse.json(
        {
          error:
            "Stitch is still developing screens — the fixes will be applied once the first screens arrive. The page keeps checking automatically.",
          developing: true,
          generating: true,
        },
        { status: 409 }
      );
    }
    if (isStitchLinkUnavailable(err)) {
      // Revision (or any run that still names a project) pointed at a Stitch
      // project the current key can't read: answer with relink guidance
      // instead of the generic "generation failed" retry loop.
      const resolved = await resolveStitchKey(auth.user.id).catch(() => null);
      const keySource = resolved?.source ?? null;
      console.warn(
        `[stitch/generate] linked Stitch project unreachable (key source: ${stitchKeySourceLabel(keySource)}):`,
        err instanceof Error ? err.message.slice(0, 200) : err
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
    console.error("[stitch/generate] failed:", err);
    const raw = err instanceof Error ? err.message : "";
    const code = (err as { code?: string })?.code;
    const friendly = raw.includes("API keys are not supported")
      ? "Stitch's API currently rejects API keys for generation (it wants an OAuth sign-in session). Use “Copy prompt & Open Stitch” above — generation in the Stitch tab, then drop the export here."
      : raw.includes("STITCH_DOWNLOAD_BLOCKED")
        ? "Stitch generated your screens (they're in your Stitch account) but blocks API-key downloads of the HTML. Download the ZIP in Stitch and drop it in the Artifact Archive below — it imports exactly the same way."
        : code === "AUTH_FAILED"
        ? "Stitch rejected the API key. Reconnect it in Settings."
        : code === "RATE_LIMITED"
          ? "Stitch rate limit hit. Wait a minute and try again."
          : raw.includes("STITCH_HTML_UNAVAILABLE")
            ? "Stitch returned the screens, but one screen file could not be downloaded in time. Nothing was changed — press Send again to import the finished screens without regenerating."
          : raw.includes("STITCH_NO_SCREENS_TO_EDIT")
            ? "There are no existing Stitch screens to edit yet — click “Send to Stitch (auto)” once to generate the first design (one linked Stitch project), then send fixes and they will be applied to those screens in place."
            : raw.includes("STITCH_EXISTING_PROJECT_FAILED")
            ? "Stitch didn't return this update of the prompt's existing design project, so no new Stitch project was created. Your existing screens are unchanged. Stitch can still finish the design in the background — wait a few minutes, then click Send to Stitch (auto) again (it will import them without regenerating) or use Sync from Stitch."
            : "Stitch generation failed. Try again, or use Copy prompt & Open Stitch manually.";
    // Always show the exact Stitch error next to the friendly hint — never a
    // generic message alone (the raw text is what makes a failure diagnosable).
    const detail = raw ? ` Stitch error: ${raw.slice(0, 500)}` : "";
    return NextResponse.json(
      { error: `${friendly}${detail}`, rawError: raw.slice(0, 1000) },
      { status: 502 }
    );
  }
}
