import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import {
  buildStitchProgress,
  isGenerationFresh,
  parseExpectedScreens,
} from "@/lib/stitch-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/stitch/progress?projectId= — honest waiting state for the Design
 * page: prompted screens vs imported screens for the linked Stitch project,
 * and whether Stitch is still developing. No Stitch call — reads our own rows.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;
  const projectId = new URL(req.url).searchParams.get("projectId") ?? "";
  if (!projectId) {
    return NextResponse.json({ error: "projectId is required." }, { status: 400 });
  }
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: { id: true },
  });
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });

  const prompt = await prisma.stitchPrompt.findFirst({
    where: { projectId },
    select: {
      stitchProjectId: true,
      screens: true,
      generatedBatchId: true,
      generatingAt: true,
      keySource: true,
    },
  });
  if (!prompt?.stitchProjectId) {
    return NextResponse.json({
      ok: true,
      progress: buildStitchProgress({
        linked: false,
        expected: 0,
        imported: 0,
        generating: false,
      }),
    });
  }

  const expected = parseExpectedScreens(prompt.screens);
  const imported = prompt.generatedBatchId
    ? await prisma.upload.count({
        where: { projectId, batchId: prompt.generatedBatchId },
      })
    : 0;
  // A live job heartbeat is a second "still generating" signal (the prompt
  // claim can be cleared by an earlier partial import).
  const liveJob = await prisma.stitchGenerationJob.findFirst({
    where: {
      projectId,
      status: { in: ["queued", "generating"] },
      heartbeatAt: { gte: new Date(Date.now() - 3 * 60 * 1000) },
    },
    select: { id: true },
  });
  const generating = isGenerationFresh(prompt.generatingAt) || Boolean(liveJob);

  return NextResponse.json({
    ok: true,
    keySource: prompt.keySource ?? null,
    progress: buildStitchProgress({
      linked: true,
      expected,
      imported,
      generating,
    }),
  });
}
