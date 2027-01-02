import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import JSZip from "jszip";
import { DOC_KINDS } from "@/lib/constants";
import { averageScore, parseJsonField, type IdeaScores } from "@/lib/constants";
import { attachmentHeader } from "@/lib/download-filename";
import { buildStartHere, buildReportsTemplate } from "@/lib/start-here";
import { buildSettingsChecklist } from "@/lib/settings-checklist";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function slug(text: string): string {
  return (
    text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "project"
  );
}

/**
 * GET /api/projects/[id]/export
 * One-click bundle for the whole project: ideas overview, stitch prompt,
 * and every document generated for approved ideas.
 */
export async function GET(
  req: Request,
  { params }: { params: { id: string } }
) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  try {
    // C5: user-scoped lookup — cross-user exports 404, not 403.
    const project = await prisma.project.findFirst({
      where: { id: params.id, userId: auth.user.id },
      include: {
        ideas: {
          orderBy: { createdAt: "asc" },
          include: { documents: true },
        },
        stitchPrompt: true,
      },
    });
    if (!project) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    const zip = new JSZip();

    // IDEAS.md — overview of every idea with scores
    const ideaLines = project.ideas.map((idea, i) => {
      const scores = parseJsonField<IdeaScores>(idea.scores);
      const features = (() => {
        try {
          const arr = JSON.parse(idea.features);
          return Array.isArray(arr) ? arr.map(String) : [];
        } catch {
          return [];
        }
      })();
      return [
        `## ${i + 1}. ${idea.title}`,
        "",
        `**Status:** ${idea.status}${scores ? ` | **Score:** ${averageScore(scores)}/10 (novelty ${scores.novelty}, feasibility ${scores.feasibility}, demand ${scores.marketDemand})` : ""}`,
        "",
        idea.pitch,
        "",
        features.length ? `**Features:**\n${features.map((f) => `- ${f}`).join("\n")}` : "",
        `**Target audience:** ${idea.targetAudience}`,
        idea.monetization ? `**Monetization:** ${idea.monetization}` : "",
      ]
        .filter(Boolean)
        .join("\n");
    });

    zip.file(
      "IDEAS.md",
      [
        `# ${project.name}`,
        "",
        `**Category:** ${project.category}`,
        project.preferences ? `**Preferences:** ${project.preferences}` : "",
        `**Generated:** ${new Date(project.createdAt).toISOString().slice(0, 10)}`,
        "",
        "---",
        "",
        ...ideaLines,
      ]
        .filter(Boolean)
        .join("\n")
    );

    // Stitch prompt if generated
    if (project.stitchPrompt) {
      zip.file("stitch-prompt.md", project.stitchPrompt.promptText);
    }

    // All documents for approved ideas, grouped per idea
    for (const idea of project.ideas) {
      if (idea.status !== "approved" || idea.documents.length === 0) continue;
      const dir = `docs/${slug(idea.title)}`;
      for (const doc of idea.documents) {
        const label = DOC_KINDS.find((d) => d.kind === doc.kind)?.label ?? `${doc.kind}.md`;
        zip.file(`${dir}/${label}`, doc.content);
      }
    }

    // START_HERE + REPORTS + AGENTS at bundle root (2026-12-30: bundle had
    // docs but no agent entry point — builder had nothing to read first).
    const approvedWithDocs = project.ideas.filter(
      (i) => i.status === "approved" && i.documents.length > 0
    );
    if (approvedWithDocs.length > 0) {
      const primary = approvedWithDocs[0];
      const dir = `docs/${slug(primary.title)}`;
      const labels = new Set(
        primary.documents.map(
          (d) => DOC_KINDS.find((k) => k.kind === d.kind)?.label ?? `${d.kind}.md`
        )
      );
      // Settings checklist — 15 things every app's settings page needs.
      zip.file(
        `${dir}/SETTINGS_CHECKLIST.md`,
        buildSettingsChecklist({ ideaTitle: primary.title })
      );
      labels.add("SETTINGS_CHECKLIST.md");
      zip.file(
        "START_HERE.md",
        buildStartHere({
          ideaTitle: primary.title,
          filePaths: [
            ...[...labels].map((l) => `${dir}/${l}`),
            "IDEAS.md",
            "START_HERE.md",
            "REPORTS.md",
            "AGENTS.md",
            "README.md",
            ...(project.stitchPrompt ? ["stitch-prompt.md"] : []),
          ],
          missingDocs: [],
          docDir: dir,
          tasksPath: `${dir}/TASKS.md`,
          reportsPath: "REPORTS.md",
        })
      );
      zip.file("REPORTS.md", buildReportsTemplate(primary.title, `${dir}/TASKS.md`));
      zip.file(
        "AGENTS.md",
        `> FIRST: read START_HERE.md and follow it exactly — it orders you through every document in this bundle, phase by phase, with a REPORTS.md entry after each phase.\n`
      );
    }

    const docCount = project.ideas.reduce(
      (sum, i) => sum + i.documents.length,
      0
    );

    zip.file(
      "README.md",
      [
        `# Export bundle — ${project.name}`,
        "",
        `Generated by TheTool on ${new Date().toISOString().slice(0, 10)}.`,
        "",
        "## Contents",
        "- `START_HERE.md` — builder agent entry point: tell it \"Read START_HERE.md and follow it\"",
        "- `REPORTS.md` — append-only phase report log for the builder agent",
        "- `AGENTS.md` — agent rule file pointing at START_HERE.md",
        "- `IDEAS.md` — all generated ideas with AI scores",
        project.stitchPrompt ? "- `stitch-prompt.md` — the Google Stitch prompt for this project" : "",
        docCount > 0
          ? `- \`docs/<idea>/\` — full documentation sets (${docCount} documents across approved ideas)`
          : "- (No documents yet — approve an idea and generate docs to include them here)",
      ]
        .filter(Boolean)
        .join("\n")
    );

    const buffer = await zip.generateAsync({ type: "nodebuffer" });
    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": attachmentHeader(`${slug(project.name)}-bundle.zip`, "project-bundle.zip"),
        "Content-Length": String(buffer.length),
      },
    });
  } catch (err) {
    console.error("Project export failed:", err);
    return NextResponse.json({ error: "Export failed." }, { status: 500 });
  }
}