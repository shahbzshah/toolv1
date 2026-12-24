import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { resolveUploadContents } from "@/lib/upload-content";
import { coverageSignature, selectCoverageScreens } from "@/lib/coverage-match";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/design/coverage-status?projectId=&versionKey= — is the persisted
 * coverage verdict for this design version still current?
 *
 * Cheap (no AI): hashes the feature list + the version's screens (name,
 * timestamp, content) and compares with the signature saved by the last
 * Analyze run. The Design page calls this on load and after every uploads
 * refresh; `fresh: false` means screens were imported/edited or features
 * changed since the last analysis, so the page re-runs Analyze by itself
 * (2026-12-24: Duka/Dardo sat at a stale 7/8 until the button was clicked).
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const url = new URL(req.url);
  const projectId = url.searchParams.get("projectId") ?? "";
  const versionKey = url.searchParams.get("versionKey");
  if (!projectId) {
    return NextResponse.json({ error: "projectId is required." }, { status: 400 });
  }
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: {
      id: true,
      coverageAi: true,
      ideas: {
        orderBy: { updatedAt: "desc" },
        take: 5,
        select: { features: true, title: true, status: true },
      },
      uploads: {
        where: { type: "html" },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: {
          filename: true,
          type: true,
          content: true,
          contentRef: true,
          batchId: true,
          createdAt: true,
        },
      },
    },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  // Same canonical feature list the analyze route uses (approved idea first).
  const idea = project.ideas.find((i) => i.status === "approved") ?? project.ideas[0];
  let features: string[] = [];
  if (idea) {
    try {
      const parsed = JSON.parse(idea.features);
      if (Array.isArray(parsed)) features = parsed.map(String);
    } catch {
      features = [];
    }
  }
  const resolved = await resolveUploadContents(project.uploads);
  const all = resolved.filter((u) => u.content);
  const base = {
    fresh: false,
    sig: null as string | null,
    storedAt: null as string | null,
    screens: 0,
    features: features.length,
    versionKey: versionKey ?? "unversioned",
  };
  if (features.length === 0) {
    return NextResponse.json({ ...base, reason: "no-features" });
  }
  if (all.length === 0) {
    return NextResponse.json({ ...base, reason: "no-screens" });
  }
  const picked = selectCoverageScreens(all, versionKey);
  const sig = coverageSignature(
    features,
    picked.screens.map((u) => ({
      filename: u.filename,
      createdAt:
        u.createdAt instanceof Date
          ? u.createdAt.toISOString()
          : (u.createdAt as unknown as string) ?? null,
      content: u.content ?? "",
    }))
  );
  let stored: { sig?: string; at?: string; results?: unknown } | null = null;
  try {
    const parsed = JSON.parse(project.coverageAi || "{}") as Record<string, unknown>;
    const entry = parsed?.[picked.versionKey];
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      stored = entry as { sig?: string; at?: string; results?: unknown };
    }
  } catch {
    stored = null;
  }
  const fresh =
    !!stored &&
    stored.sig === sig &&
    !!stored.results &&
    typeof stored.results === "object";
  return NextResponse.json({
    ...base,
    versionKey: picked.versionKey,
    sig,
    screens: picked.screens.length,
    fresh,
    storedAt: typeof stored?.at === "string" ? stored.at : null,
  });
}
