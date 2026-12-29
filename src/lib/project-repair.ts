/**
 * Repairs EXISTING projects' platform + locked decisions on read (Docs page
 * load and Finish pack start), so pre-round-1 projects stop showing
 * "Web application" and 0/7 decisions. Pure plan lives in lib/decisions.ts
 * (computeProjectRepair); this is the small DB wrapper. Idempotent: when
 * everything already agrees it writes nothing.
 */

import { prisma } from "@/lib/db";
import { computeProjectRepair } from "@/lib/decisions";
import type { AppPlatform } from "@/lib/platforms";

export type ProjectRepairResult = {
  platform: AppPlatform | null;
  changed: boolean;
};

export async function repairProjectDefaults(
  ideaId: string
): Promise<ProjectRepairResult | null> {
  try {
    const idea = await prisma.idea.findUnique({
      where: { id: ideaId },
      select: {
        title: true,
        pitch: true,
        features: true,
        targetAudience: true,
        monetization: true,
        project: {
          select: {
            id: true,
            platform: true,
            stackLock: true,
            techDecisions: true,
            importedAt: true,
            repoFullName: true,
            stitchPrompt: { select: { platform: true, promptText: true } },
          },
        },
        documents: {
          where: { kind: "REFINED_BRIEF" },
          select: { content: true },
        },
      },
    });
    if (!idea) return null;
    let features: string[] = [];
    try {
      const parsed = JSON.parse(idea.features ?? "[]");
      if (Array.isArray(parsed)) features = parsed.map(String);
    } catch {
      features = [];
    }
    const briefText = [
      idea.title,
      idea.pitch,
      idea.targetAudience,
      idea.monetization ?? "",
      features.join("\n"),
      idea.documents[0]?.content ?? "",
    ]
      .filter((s) => s && s.trim())
      .join("\n");

    const plan = computeProjectRepair({
      platform: idea.project.platform,
      promptPlatform: idea.project.stitchPrompt?.platform ?? null,
      promptText: idea.project.stitchPrompt?.promptText ?? null,
      briefText,
      stackLock: idea.project.stackLock,
      techDecisions: idea.project.techDecisions,
      imported: !!idea.project.importedAt || !!idea.project.repoFullName,
    });

    const patch: {
      platform?: AppPlatform;
      stackLock?: string;
      techDecisions?: string;
    } = {};
    if (plan.changed.platform && plan.platform) patch.platform = plan.platform;
    if (plan.changed.stackLock && plan.stackLock) patch.stackLock = plan.stackLock;
    if (plan.changed.decisions && plan.decisionsJson) {
      patch.techDecisions = plan.decisionsJson;
    }
    if (Object.keys(patch).length > 0) {
      await prisma.project.update({
        where: { id: idea.project.id },
        data: patch,
      });
    }
    return { platform: plan.platform, changed: Object.keys(patch).length > 0 };
  } catch (err) {
    // Repair is advisory — a failure must never block the Docs page or pack.
    console.error("[project-repair] failed:", err);
    return null;
  }
}