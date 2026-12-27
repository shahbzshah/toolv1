import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { getGitHubConnection } from "@/lib/github-connection";
import { GitHubError } from "@/lib/github";
import { buildRepoSnapshot, parseRepoBrief } from "@/lib/repo-snapshot";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function ownedImportedProject(userId: string, projectId: string) {
  return prisma.project.findFirst({
    where: { id: projectId, userId },
    select: {
      id: true,
      repoFullName: true,
      repoUrl: true,
      defaultBranch: true,
      importedAt: true,
      importBrief: true,
    },
  });
}

/**
 * GET /api/github/repos/analysis?projectId= — the stored import brief.
 * `imported: false` for a Tool-created project (the panel then hides itself).
 */
export async function GET(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const projectId = (new URL(req.url).searchParams.get("projectId") ?? "").trim();
  if (!projectId) {
    return NextResponse.json({ error: "Missing projectId." }, { status: 400 });
  }
  const project = await ownedImportedProject(auth.user.id, projectId);
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  if (!project.importedAt || !project.repoFullName) {
    return NextResponse.json({ imported: false, projectId: project.id, brief: null });
  }
  return NextResponse.json({
    imported: true,
    projectId: project.id,
    repoFullName: project.repoFullName,
    repoUrl: project.repoUrl,
    defaultBranch: project.defaultBranch,
    brief: parseRepoBrief(project.importBrief),
  });
}

/**
 * POST /api/github/repos/analysis — { projectId } → rebuild the brief from the
 * repo with the caller's own token and store it. Nothing is pushed.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const body = (await req.json().catch(() => ({}))) as { projectId?: unknown };
  const projectId = typeof body.projectId === "string" ? body.projectId.trim() : "";
  if (!projectId) {
    return NextResponse.json({ error: "Missing projectId." }, { status: 400 });
  }
  const project = await ownedImportedProject(auth.user.id, projectId);
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  if (!project.importedAt || !project.repoFullName) {
    return NextResponse.json(
      { error: "This project wasn't imported from a GitHub repo — there is nothing to analyze." },
      { status: 400 }
    );
  }

  const connection = await getGitHubConnection(auth.user.id);
  if (!connection) {
    return NextResponse.json(
      {
        error: "GitHub is not connected for your account — reconnect it and refresh the analysis.",
        needsReconnect: true,
      },
      { status: 409 }
    );
  }

  try {
    const snapshot = await buildRepoSnapshot(connection.token, project.repoFullName, {
      defaultBranch: project.defaultBranch,
      now: new Date(),
    });
    await prisma.project.update({
      where: { id: project.id },
      data: { importBrief: JSON.stringify(snapshot.brief) },
    });
    return NextResponse.json({
      ok: true,
      imported: true,
      projectId: project.id,
      repoFullName: project.repoFullName,
      repoUrl: project.repoUrl,
      brief: snapshot.brief,
      readFiles: snapshot.readFiles,
      skippedFiles: snapshot.skippedFiles,
    });
  } catch (err) {
    if (err instanceof GitHubError) {
      if (err.status === 401) {
        return NextResponse.json(
          {
            error: "GitHub rejected the stored token — reconnect GitHub and refresh the analysis.",
            needsReconnect: true,
          },
          { status: 401 }
        );
      }
      if (err.status === 404) {
        return NextResponse.json(
          {
            error: `${project.repoFullName} isn't reachable with your GitHub account — check your access to the repo.`,
          },
          { status: 404 }
        );
      }
      if (err.status === 403) {
        return NextResponse.json(
          {
            error: /rate limit/i.test(err.message)
              ? "GitHub rate limit hit — wait a few minutes and refresh the analysis."
              : `GitHub refused the request (${err.message}).`,
          },
          { status: 429 }
        );
      }
      return NextResponse.json({ error: `GitHub error: ${err.message}` }, { status: 502 });
    }
    console.error(
      "[github/repos/analysis] failed:",
      err instanceof Error ? err.message.slice(0, 200) : err
    );
    return NextResponse.json(
      { error: "The analysis couldn't finish — nothing was changed. Try again." },
      { status: 500 }
    );
  }
}
