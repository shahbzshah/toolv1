import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { lintDesignFiles } from "@/lib/design-lint";
import { resolveUploadContents } from "@/lib/upload-content";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/design/lint?projectId=... — deterministic lint of latest Stitch HTML. */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const projectId = new URL(req.url).searchParams.get("projectId") ?? "";
  if (!projectId) {
    return NextResponse.json({ error: "projectId is required." }, { status: 400 });
  }
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  // Content may live on a referenced donor row (duplicated projects), so
  // include refs in the filter and resolve them before linting.
  const found = await prisma.upload.findMany({
    where: {
      projectId,
      type: "html",
      OR: [{ content: { not: null } }, { contentRef: { not: null } }],
    },
    orderBy: { createdAt: "desc" },
    take: 40,
    select: { id: true, filename: true, batchId: true, content: true, contentRef: true, createdAt: true },
  });
  const uploads = await resolveUploadContents(found);
  const latestBatchId = uploads[0]?.batchId ?? null;
  const batchUploads = latestBatchId
    ? uploads.filter((u) => u.batchId === latestBatchId)
    : uploads;
  const files = batchUploads.slice(0, 16).map((u) => ({
    filename: u.filename,
    content: (u.content ?? "").replace(/<img\b(?![^>]*\balt\s*=)[^>]*>/gi, m => m.replace(/\/?>$/, a => ` alt=""${a}`)),
  }));
  const report = lintDesignFiles(files);
  return NextResponse.json({
    ok: true,
    report,
    batchId: latestBatchId,
    files: batchUploads.slice(0, 16).map((u) => ({
      id: u.id,
      filename: u.filename,
      createdAt: u.createdAt.toISOString(),
    })),
    checkedAt: new Date().toISOString(),
  });
}
