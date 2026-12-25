import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { getGitHubConnection } from "@/lib/github-connection";
import { buildExportPack } from "@/lib/export-pack";
import { clearBuildProgressCache } from "@/lib/build-progress";
import {
  pushPackToGitHub,
  isValidRepoName,
  GitHubError,
} from "@/lib/github";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Project name → valid GitHub repo slug (same rule as the Export page). */
function repoSlugFrom(raw: string): string {
  return (
    String(raw ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "tool-project"
  );
}

/**
 * POST /api/github/push — export the pack to GitHub as a repo.
 * Body: { ideaId, tool, repo, isPrivate }. Creates the repo when it doesn't
 * exist; otherwise commits on top of its default branch (never a second
 * repo). Stores repoFullName/repoUrl/repoPushedAt on the project so Build
 * Progress can read TASKS/REPORTS from the same repo.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;
  // Any signed-in user may push their own idea's pack (buildExportPack is
  // owner-scoped to auth.user.id), using their own GitHub connection.

  try {
    const body = await req.json().catch(() => ({}));
    const ideaId = String(body?.ideaId ?? "");
    const toolId = String(body?.tool ?? "");
    let repo = String(body?.repo ?? "").trim();
    const isPrivate = body?.isPrivate !== false;

    if (!ideaId || !toolId) {
      return NextResponse.json(
        { error: "ideaId and tool are required." },
        { status: 400 }
      );
    }
    const ideaRow = await prisma.idea.findFirst({
      where: { id: ideaId, project: { userId: auth.user.id } },
      select: {
        title: true,
        projectId: true,
        project: { select: { name: true } },
      },
    });
    if (!repo && ideaRow) {
      repo = repoSlugFrom(ideaRow.project.name || ideaRow.title);
    }
    if (!isValidRepoName(repo)) {
      return NextResponse.json(
        {
          error:
            "Repo name must be 1–100 characters of letters, digits, . _ -, and must not start with . or -.",
        },
        { status: 400 }
      );
    }

    const connection = await getGitHubConnection(auth.user.id);
    if (!connection) {
      return NextResponse.json(
        { error: "GitHub is not connected for your account — connect it from the Export page first." },
        { status: 409 }
      );
    }
    const token = connection.token;

    const pack = await buildExportPack({
      ideaId,
      userId: auth.user.id,
      toolId,
    });

    const result = await pushPackToGitHub({
      token,
      repo,
      isPrivate,
      description: `Export pack for "${pack.ideaTitle}"`,
      files: pack.files,
    });
    const pushedAt = new Date();
    if (ideaRow) {
      await prisma.project.update({
        where: { id: ideaRow.projectId },
        data: {
          repoFullName: result.repoFullName,
          repoUrl: result.repoUrl,
          repoPushedAt: pushedAt,
          status: "export",
        },
      });
      clearBuildProgressCache(ideaRow.projectId);
    }
    return NextResponse.json({
      ...result,
      repoPushedAt: pushedAt.toISOString(),
      ideaTitle: pack.ideaTitle,
    });
  } catch (err) {
    console.error("GitHub push failed:", err);
    if (err instanceof GitHubError) {
      // 401 from GitHub means the stored token is dead — say so plainly
      // instead of a generic failure.
      const status = err.status === 401 ? 401 : 502;
      const message =
        err.status === 401
          ? "GitHub rejected the stored token — reconnect GitHub and try again."
          : err.message;
      return NextResponse.json({ error: message }, { status });
    }
    const message =
      err instanceof Error ? err.message : "GitHub push failed.";
    const status =
      /idea not found|approve this idea|no documents|unknown export tool/i.test(
        message
      )
        ? 400
        : 500;
    return NextResponse.json({ error: message }, { status });
  }
}
