import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { getGitHubConnection } from "@/lib/github-connection";
import {
  GitHubError,
  getGitHubFile,
  getGitHubTree,
  getPullRequest,
  openOrGetPullRequest,
  pushFilesToBranch,
} from "@/lib/github";
import { buildExportPack } from "@/lib/export-pack";
import { clearBuildProgressCache } from "@/lib/build-progress";
import { findTool } from "@/lib/exporters";
import {
  PR_TITLE,
  appendRedevelopPhases,
  appendReportsEntry,
  buildPrBody,
  buildPrReportEntry,
  planPrAction,
  readTasksProgress,
} from "@/lib/repo-pr";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function isoDate(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * POST /api/github/repos/pr — { ideaId, tool? }
 *
 * "Export as Pull Request" for an imported repo (BUILD-PLAN-CLINE-REPO-IMPORT
 * Task 5). The ONLY write path for imported repos: nothing is ever pushed to
 * the default branch.
 *   1. build the export pack (docs/, START_HERE.md, REPORTS.md, TASKS.md …),
 *   2. merge the repo's existing TASKS.md with the new redevelop phases
 *      (existing checked tasks preserved, numbering continues),
 *   3. append ONE entry to the repo's REPORTS.md,
 *   4. push everything as ONE commit to `thetool/docs-<yyyymmdd-hhmm>`
 *      (branch created from the default branch HEAD; reused while its PR is
 *      still open so no duplicate PR is opened),
 *   5. open the PR and store url/number/branch on the project.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const body = (await req.json().catch(() => ({}))) as { ideaId?: unknown; tool?: unknown };
  const ideaId = typeof body.ideaId === "string" ? body.ideaId.trim() : "";
  const toolId = typeof body.tool === "string" && findTool(body.tool) ? body.tool : "cursor";
  if (!ideaId) return NextResponse.json({ error: "Missing ideaId." }, { status: 400 });

  const idea = await prisma.idea.findFirst({
    where: { id: ideaId, project: { userId: auth.user.id } },
    select: {
      id: true,
      title: true,
      features: true,
      project: {
        select: {
          id: true,
          importedAt: true,
          repoFullName: true,
          repoUrl: true,
          defaultBranch: true,
          lastPrNumber: true,
          lastPrUrl: true,
          lastPrBranch: true,
        },
      },
    },
  });
  if (!idea) return NextResponse.json({ error: "Idea not found." }, { status: 404 });
  const project = idea.project;
  if (!project.importedAt || !project.repoFullName) {
    return NextResponse.json(
      {
        error:
          "This project wasn't imported from GitHub — use Export to GitHub (direct push) for Tool-created projects.",
      },
      { status: 400 }
    );
  }
  const repoFullName = project.repoFullName;
  const baseBranch = project.defaultBranch || "main";

  const connection = await getGitHubConnection(auth.user.id);
  if (!connection) {
    return NextResponse.json(
      {
        error: "GitHub is not connected for your account — reconnect it and open the pull request again.",
        needsReconnect: true,
      },
      { status: 409 }
    );
  }
  const token = connection.token;
  const now = new Date();

  try {
    // Existing repo docs are INPUTS: read them before the pack is merged in.
    const [repoTasksDoc, repoTasksRoot, repoReports] = await Promise.all([
      getGitHubFile(token, repoFullName, "docs/TASKS.md"),
      getGitHubFile(token, repoFullName, "TASKS.md"),
      getGitHubFile(token, repoFullName, "REPORTS.md"),
    ]);
    const repoTasks = repoTasksDoc ?? repoTasksRoot ?? null;
    const tasksPath =
      repoTasksDoc != null ? "docs/TASKS.md" : repoTasksRoot != null ? "TASKS.md" : "docs/TASKS.md";

    // Duplicate-PR guard: keep pushing to the branch of a still-open PR.
    let lastPrState: "open" | "merged" | "closed" | null = null;
    if (project.lastPrNumber) {
      const current = await getPullRequest(token, repoFullName, project.lastPrNumber).catch(() => null);
      lastPrState = current?.state ?? null;
    }
    const action = planPrAction({
      lastPrNumber: project.lastPrNumber,
      lastPrUrl: project.lastPrUrl,
      lastPrBranch: project.lastPrBranch,
      lastPrState,
      now,
    });
    const branch = action.branch;

    // 1. The pack (docs/, START_HERE.md, REPORTS.md, TASKS.md …).
    const pack = await buildExportPack({ ideaId, userId: auth.user.id, toolId });
    const files: Record<string, string> = { ...pack.files };

    // 2. TASKS: existing repo tasks + new redevelop phases (never drops checked work).
    const features = (() => {
      try {
        const parsed = JSON.parse(idea.features ?? "[]");
        return Array.isArray(parsed) ? parsed.map(String) : [];
      } catch {
        return [];
      }
    })();
    const existingProgress = readTasksProgress(repoTasks);
    const merge = appendRedevelopPhases({ repoTasks, features, date: isoDate(now) });
    if (merge.merged) {
      files[tasksPath] = merge.merged;
      // The repo's own TASKS location wins — drop the pack's copy if it differs.
      if (tasksPath !== "docs/TASKS.md") delete files["docs/TASKS.md"];
    }

    // 3. REPORTS: append exactly one entry to whatever is already there.
    const docsCount = Object.keys(files).filter((f) => f.startsWith("docs/")).length;
    const reportEntry = buildPrReportEntry({
      ideaTitle: idea.title,
      branch,
      date: isoDate(now),
      docsCount,
      newTasks: merge.newTasks.length,
      existingDone: existingProgress.tasksDone,
      existingTotal: existingProgress.tasksTotal,
    });
    files["REPORTS.md"] = appendReportsEntry(repoReports ?? files["REPORTS.md"] ?? "", reportEntry);

    // How many files are new vs already in the repo (honest PR body numbers).
    let filesAdded: number | null = null;
    let filesUpdated: number | null = null;
    try {
      const tree = await getGitHubTree(token, repoFullName, baseBranch);
      const existingPaths = new Set(tree.entries.filter((e) => e.type === "blob").map((e) => e.path));
      const all = Object.keys(files);
      filesAdded = all.filter((f) => !existingPaths.has(f)).length;
      filesUpdated = all.length - filesAdded;
    } catch {
      // counts are nice-to-have; the PR still opens without them
    }

    // 4. One commit on the PR branch (default branch untouched).
    const pushed = await pushFilesToBranch({
      token,
      repoFullName,
      branch,
      baseBranch,
      files,
      message: `TheTool: docs + redevelop plan (${isoDate(now)})`,
    });

    // 5. Open (or reuse) the pull request.
    const pr = await openOrGetPullRequest({
      token,
      repoFullName,
      title: PR_TITLE,
      body: buildPrBody({
        repoFullName,
        baseBranch,
        branch,
        docsCount,
        filesAdded,
        filesUpdated,
        existingDone: existingProgress.tasksDone,
        existingTotal: existingProgress.tasksTotal,
        newTasks: merge.newTasks.length,
        newPhase: merge.newPhase,
        startHerePath: "START_HERE.md",
      }),
      head: branch,
      base: baseBranch,
    });

    await prisma.project.update({
      where: { id: project.id },
      data: {
        lastPrUrl: pr.url,
        lastPrNumber: pr.number,
        lastPrBranch: branch,
        repoPushedAt: now,
      },
    });
    clearBuildProgressCache(project.id);

    return NextResponse.json({
      ok: true,
      pr: {
        number: pr.number,
        url: pr.url,
        state: pr.state,
        created: pr.created,
        branch,
        base: baseBranch,
      },
      commitSha: pushed.commitSha,
      branchCreated: pushed.branchCreated,
      files: { total: pushed.filesPushed, added: filesAdded, updated: filesUpdated },
      tasks: {
        path: tasksPath,
        existingDone: existingProgress.tasksDone,
        existingTotal: existingProgress.tasksTotal,
        newTasks: merge.newTasks.length,
        newPhase: merge.newPhase,
      },
      updatedExistingPr: action.action === "update",
    });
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
          { error: `${repoFullName} isn't reachable with your GitHub account.` },
          { status: 404 }
        );
      }
      if (err.status === 403 || err.status === 422) {
        return NextResponse.json(
          {
            error: /rate limit/i.test(err.message)
              ? "GitHub rate limit hit — wait a few minutes and try again."
              : `GitHub refused the request: ${err.message}`,
          },
          { status: 429 }
        );
      }
      return NextResponse.json({ error: `GitHub error: ${err.message}` }, { status: 502 });
    }
    const message = err instanceof Error ? err.message : "Pull request export failed.";
    console.error(
      "[github/repos/pr] failed:",
      err instanceof Error ? err.message.slice(0, 200) : err
    );
    const status = /no documents generated|approve this idea/i.test(message) ? 400 : 500;
    return NextResponse.json({ error: message }, { status });
  }
}