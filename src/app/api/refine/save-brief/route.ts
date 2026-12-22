import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { saveDocWithSnapshot } from "@/lib/docgen";
import { trackEvent } from "@/lib/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** POST /api/refine/save-brief { projectId, ideaId } — deterministic brief save + approve. */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const body = (await req.json().catch(() => ({}))) as {
    projectId?: unknown;
    ideaId?: unknown;
  };
  const projectId = typeof body.projectId === "string" ? body.projectId : "";
  const ideaId = typeof body.ideaId === "string" ? body.ideaId : "";
  if (!projectId || !ideaId) {
    return NextResponse.json({ error: "Missing projectId or ideaId." }, { status: 400 });
  }
  const project = await prisma.project.findFirst({
    where: { id: projectId, userId: auth.user.id },
    select: { id: true, name: true, platform: true },
  });
  if (!project) return NextResponse.json({ error: "Project not found." }, { status: 404 });
  const idea = await prisma.idea.findFirst({
    where: { id: ideaId, projectId },
    select: {
      id: true,
      title: true,
      pitch: true,
      features: true,
      targetAudience: true,
      monetization: true,
    },
  });
  if (!idea) return NextResponse.json({ error: "Idea not found." }, { status: 404 });
  let features: string[] = [];
  try {
    const parsed = JSON.parse(idea.features ?? "[]");
    if (Array.isArray(parsed)) features = parsed.map(String).filter((f) => f.trim());
  } catch {
    features = [];
  }
  const content = [
    `# Refined Brief - ${idea.title}`,
    "",
    "## Pitch",
    idea.pitch?.trim() || "Not set yet.",
    "",
    "## Target Audience",
    idea.targetAudience?.trim() || "Not set yet.",
    "",
    "## Monetization",
    idea.monetization?.trim() || "Undecided",
    "",
    "## MVP Features",
    ...(features.length ? features.map((f, i) => `${i + 1}. ${f}`) : ["No features locked yet."]),
    "",
    "## Project",
    `- Name: ${project.name}`,
    `- Platform: ${project.platform ?? "AI decides"}`,
  ].join("\n");

  // Snapshot + write in one locked transaction (see saveDocWithSnapshot).
  const { doc } = await saveDocWithSnapshot(ideaId, "REFINED_BRIEF", content);
  await prisma.idea.update({
    where: { id: ideaId },
    data: { status: "approved" },
  });
  await trackEvent({
    userId: auth.user.id,
    name: "brief_saved",
    projectId,
    ideaId,
  });
  return NextResponse.json({
    ok: true,
    brief: doc.content,
    updatedAt: doc.updatedAt.toISOString(),
    designUrl: `/stitch/${projectId}/${ideaId}`,
  });
}
