import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { saveDocWithSnapshot } from "@/lib/docgen";
import { trackEvent } from "@/lib/analytics";
import {
  cleanFeatureList,
  MIN_BRIEF_FEATURES,
} from "@/lib/scout/review-brief";
import { deriveStackLock, inferAppPlatform, type AppPlatform } from "@/lib/platforms";
import {
  deriveDecisions,
  mergeDecisions,
  parseTechDecisions,
} from "@/lib/decisions";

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
    select: {
      id: true,
      name: true,
      platform: true,
      stackLock: true,
      techDecisions: true,
    },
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
  if (cleanFeatureList(features, 12).length < MIN_BRIEF_FEATURES) {
    return NextResponse.json(
      {
        error: `Add at least ${MIN_BRIEF_FEATURES} concrete MVP features before saving the brief — use “Draft idea from analysis” or discuss them in chat.`,
        featuresNeeded: MIN_BRIEF_FEATURES,
        features: cleanFeatureList(features, 12).length,
      },
      { status: 400 }
    );
  }
  // Platform chosen in Refine/Design must persist to the project at write time:
  // use the explicit project platform, else detect it from the brief text.
  const briefText = [
    idea.title,
    idea.pitch,
    idea.targetAudience,
    idea.monetization,
    features.join("\n"),
  ]
    .filter(Boolean)
    .join("\n");
  const explicitPlatform: AppPlatform | null =
    project.platform === "mobile" || project.platform === "web" || project.platform === "desktop"
      ? project.platform
      : null;
  const platform: AppPlatform | null =
    explicitPlatform ?? inferAppPlatform(briefText);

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
    `- Platform: ${platform ?? "AI decides"}`,
  ].join("\n");

  // Snapshot + write in one locked transaction (see saveDocWithSnapshot).
  const { doc } = await saveDocWithSnapshot(ideaId, "REFINED_BRIEF", content);
  await prisma.idea.update({
    where: { id: ideaId },
    data: { status: "approved" },
  });

  // Auto-lock decisions derived from platform + brief (database, frontend,
  // backend, auth, speech, sync, hosting). Values the user already locked
  // always win; stack lock is set only when it is still empty.
  const existingDecisions = parseTechDecisions(project.techDecisions);
  const mergedDecisions = mergeDecisions(
    existingDecisions,
    deriveDecisions(platform, briefText)
  );
  const nextStackLock =
    project.stackLock?.trim() || (platform ? deriveStackLock(platform) : null);
  const nextDecisionsJson =
    Object.keys(mergedDecisions).length > 0 ? JSON.stringify(mergedDecisions) : null;
  const projectPatch: {
    platform?: AppPlatform;
    stackLock?: string;
    techDecisions?: string;
  } = {};
  if (platform && platform !== project.platform) projectPatch.platform = platform;
  if (nextStackLock && nextStackLock !== project.stackLock) {
    projectPatch.stackLock = nextStackLock;
  }
  if (nextDecisionsJson && nextDecisionsJson !== project.techDecisions) {
    projectPatch.techDecisions = nextDecisionsJson;
  }
  if (Object.keys(projectPatch).length > 0) {
    await prisma.project.update({
      where: { id: projectId },
      data: projectPatch,
    });
  }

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
