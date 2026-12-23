import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { STITCH_LINK_RESET } from "@/lib/stitch-link";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/stitch/unlink { projectId, promptId? } — forget the Stitch project
 * linked to this project's prompt (e.g. it was deleted or belongs to another
 * Stitch account). Imported uploads are kept; the next Send to Stitch (auto)
 * creates a fresh Stitch project instead of resuming the unreachable one.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const { projectId, promptId } = (await req.json().catch(() => ({}))) as {
    projectId?: string;
    promptId?: string;
  };
  if (!projectId) {
    return NextResponse.json({ error: "Missing projectId." }, { status: 400 });
  }

  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: { id: true },
  });
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });

  const prompt = promptId
    ? await prisma.stitchPrompt.findFirst({ where: { id: promptId, projectId } })
    : await prisma.stitchPrompt.findFirst({
        where: { projectId },
        orderBy: { createdAt: "desc" },
      });
  if (!prompt) {
    return NextResponse.json(
      { error: "No Stitch prompt exists for this project yet." },
      { status: 404 }
    );
  }

  const oldProjectId = prompt.stitchProjectId;
  await prisma.stitchPrompt.update({
    where: { id: prompt.id },
    data: STITCH_LINK_RESET,
  });
  if (oldProjectId) {
    const batchId = `stitch-${oldProjectId}`;
    // Cancel job rows that pointed at the detached project and clear their
    // result batch so a retry starts clean instead of replaying the old result.
    await prisma.stitchGenerationJob
      .updateMany({
        where: {
          projectId,
          OR: [{ externalProjectId: oldProjectId }, { batchId }],
        },
        data: { status: "cancelled", externalProjectId: null, batchId: null },
      })
      .catch(() => {});
  }
  return NextResponse.json({ ok: true, stitchProjectId: null });
}
