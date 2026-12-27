import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { getGitHubConnection } from "@/lib/github-connection";
import { GitHubError, getGitHubRepo } from "@/lib/github";
import { isValidRepoFullName } from "@/lib/github-repos";
import { planRepoImport, reuseImportPayload } from "@/lib/repo-import";
import { trackEvent } from "@/lib/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * POST /api/github/repos/import — { fullName: "owner/repo" }
 *
 * Turns an EXISTING repo into a TheTool project using the caller's own GitHub
 * token: verifies the repo is reachable, reuses the project when this user
 * already imported that repo (idempotent — one project per repo), otherwise
 * creates the project (status "docs", repo linked for Build Progress) plus the
 * one idea Docs/Export/Refine expect. Nothing is pushed to GitHub here.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const body = (await req.json().catch(() => ({}))) as { fullName?: unknown };
  const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
  if (!isValidRepoFullName(fullName)) {
    return NextResponse.json(
      { error: "Send a repo as owner/repo — e.g. octocat/hello-world." },
      { status: 400 }
    );
  }

  const connection = await getGitHubConnection(auth.user.id);
  if (!connection) {
    return NextResponse.json(
      {
        error: "GitHub is not connected for your account — connect it and try again.",
        needsReconnect: true,
      },
      { status: 409 }
    );
  }

  // Already imported by this user? Reuse it, never duplicate.
  const existingRow = await prisma.project.findFirst({
    where: {
      userId: auth.user.id,
      repoFullName: { equals: fullName, mode: "insensitive" },
      importedAt: { not: null },
    },
    select: {
      id: true,
      ideas: { select: { id: true }, orderBy: { createdAt: "asc" }, take: 1 },
    },
  });
  if (existingRow) {
    return NextResponse.json({
      ok: true,
      existing: true,
      ...reuseImportPayload({ id: existingRow.id, ideaId: existingRow.ideas[0]?.id ?? null }),
    });
  }

  try {
    const repo = await getGitHubRepo(connection.token, fullName);
    const plan = planRepoImport(repo, null, new Date());
    if (plan.action !== "create") {
      // Unreachable unless existing was passed — keeps the union honest.
      return NextResponse.json({ error: "Import state error." }, { status: 409 });
    }

    const project = await prisma.project.create({
      data: { userId: auth.user.id, ...plan.project },
      select: { id: true },
    });
    const idea = await prisma.idea.create({
      data: { projectId: project.id, ...plan.idea },
      select: { id: true },
    });

    await trackEvent({
      userId: auth.user.id,
      name: "github_repo_imported",
      props: { repoFullName: repo.fullName, private: repo.private },
    }).catch(() => {});

    return NextResponse.json(
      {
        ok: true,
        existing: false,
        projectId: project.id,
        ideaId: idea.id,
        repoFullName: repo.fullName,
        repoUrl: repo.htmlUrl,
        defaultBranch: repo.defaultBranch,
        docsUrl: `/docs/${idea.id}`,
        refineUrl: `/refine/${project.id}/${idea.id}`,
        exportUrl: `/export/${idea.id}`,
      },
      { status: 201 }
    );
  } catch (err) {
    if (err instanceof GitHubError) {
      if (err.status === 401) {
        return NextResponse.json(
          {
            error: "GitHub rejected the stored token — reconnect GitHub and try again.",
            needsReconnect: true,
          },
          { status: 401 }
        );
      }
      if (err.status === 404) {
        return NextResponse.json(
          {
            error: `GitHub can't see ${fullName} with your account — check the name, or that your GitHub access includes this repo.`,
          },
          { status: 404 }
        );
      }
      if (err.status === 403) {
        return NextResponse.json(
          {
            error: /rate limit/i.test(err.message)
              ? "GitHub rate limit hit — wait a few minutes and import again."
              : `GitHub refused the request (${err.message}).`,
          },
          { status: 429 }
        );
      }
      return NextResponse.json(
        { error: `GitHub error: ${err.message}` },
        { status: 502 }
      );
    }
    console.error(
      "[github/repos/import] failed:",
      err instanceof Error ? err.message.slice(0, 200) : err
    );
    return NextResponse.json(
      { error: "Import failed — nothing was changed. Try again." },
      { status: 500 }
    );
  }
}
