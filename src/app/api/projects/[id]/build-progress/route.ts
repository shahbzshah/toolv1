import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { getGitHubConnection } from "@/lib/github-connection";
import {
  GitHubError,
  getGitHubFile,
  getLatestGitHubCommit,
  getPullRequest,
} from "@/lib/github";
import {
  readBuildProgressCache,
  readStaleBuildProgressCache,
  summarizeBuildProgress,
  writeBuildProgressCache,
  type BuildProgressPayload,
} from "@/lib/build-progress";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * GET /api/projects/[id]/build-progress[?force=1]
 *
 * Reads the project's linked GitHub repo with THAT USER's token:
 *  - docs/TASKS.md (fallback TASKS.md): checkbox + phase counts
 *  - REPORTS.md: latest append-only entry summary
 *  - latest commit: message + time
 * Cached 60s server-side (force=1 bypasses the cache on an explicit Refresh).
 * GitHub unreachable → returns last known cached state + error note, never 500.
 * Disconnected GitHub → 200 { needsReconnect:true } so the card asks to reconnect.
 */
export async function GET(
  req: Request,
  { params }: { params: { id: string } }
) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const project = await prisma.project.findFirst({
    where: { id: params.id, userId: auth.user.id },
    select: {
      id: true,
      repoFullName: true,
      repoUrl: true,
      repoPushedAt: true,
      lastPrNumber: true,
      lastPrUrl: true,
      lastPrBranch: true,
    },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found." }, { status: 404 });
  }
  if (!project.repoFullName || !project.repoUrl) {
    return NextResponse.json({ linked: false, ok: true });
  }

  const repoMeta = {
    repoFullName: project.repoFullName,
    repoUrl: project.repoUrl,
    repoPushedAt: project.repoPushedAt?.toISOString() ?? null,
  };
  // Last PR opened for an imported repo (default push flow never sets one).
  const prMeta =
    project.lastPrNumber && project.lastPrUrl
      ? {
          number: project.lastPrNumber,
          url: project.lastPrUrl,
          state: "open" as "open" | "merged" | "closed",
          branch: project.lastPrBranch ?? null,
        }
      : null;
  const force = new URL(req.url).searchParams.get("force") === "1";

  // Disconnect must be visible immediately (never mask it behind a cache hit).
  const connection = await getGitHubConnection(auth.user.id);
  if (!connection) {
    return NextResponse.json({
      linked: true,
      ok: false,
      ...repoMeta,
      pr: prMeta,
      needsReconnect: true,
      error:
        "GitHub is not connected for your account — reconnect GitHub to see build progress.",
    } satisfies BuildProgressPayload);
  }

  if (!force) {
    const cached = readBuildProgressCache(project.id);
    if (cached) {
      return NextResponse.json({
        ...cached,
        ...repoMeta,
        pr: cached.pr ?? prMeta,
        cached: true,
      });
    }
  }

  try {
    const [tasksDoc, tasksRoot, reports, latestCommit, prLive] = await Promise.all([
      getGitHubFile(connection.token, project.repoFullName, "docs/TASKS.md"),
      getGitHubFile(connection.token, project.repoFullName, "TASKS.md"),
      getGitHubFile(connection.token, project.repoFullName, "REPORTS.md"),
      getLatestGitHubCommit(connection.token, project.repoFullName),
      // PR state on refresh: open / merged / closed (fail-soft — the card
      // still renders with the last known state).
      project.lastPrNumber
        ? getPullRequest(connection.token, project.repoFullName, project.lastPrNumber).catch(() => null)
        : Promise.resolve(null),
    ]);
    const summary = summarizeBuildProgress({
      tasksMarkdown: tasksDoc ?? tasksRoot,
      reportsMarkdown: reports,
      latestCommit,
    });
    const payload: BuildProgressPayload = {
      ...summary,
      ...repoMeta,
      pr: prMeta ? { ...prMeta, state: prLive?.state ?? "open" } : null,
      ok: true,
      error: null,
      cachedAt: new Date().toISOString(),
    };
    writeBuildProgressCache(project.id, payload);
    return NextResponse.json(payload);
  } catch (err) {
    const stale = readStaleBuildProgressCache(project.id);
    let needsReconnect = false;
    let message = "Couldn't reach GitHub — showing last known state. Try again shortly.";
    if (err instanceof GitHubError) {
      if (err.status === 401) {
        needsReconnect = true;
        message =
          "GitHub rejected the stored token — reconnect GitHub to see build progress.";
      } else if (err.status === 404) {
        message =
          "That repo isn't reachable with your GitHub account — re-export or reconnect GitHub.";
      } else if (err.status === 403) {
        message = `GitHub refused the request (${err.message}). Try again shortly.`;
      } else {
        message = `GitHub error: ${err.message}`;
      }
    } else if (err instanceof Error && /fetch|network|timeout/i.test(err.message)) {
      message = "GitHub is unreachable right now — showing last known state.";
    }
    console.warn(
      "[build-progress] GitHub read failed:",
      err instanceof Error ? err.message.slice(0, 200) : err
    );
    const payload: BuildProgressPayload = {
      ...(stale ?? {
        linked: true,
        ok: false,
        progressPct: 0,
        tasksDone: 0,
        tasksTotal: 0,
        phasesDone: 0,
        phasesTotal: 0,
        latestCommit: null,
        latestReport: null,
        reportsCount: 0,
        waiting: true,
      }),
      ...repoMeta,
      pr: prMeta,
      ok: false,
      needsReconnect,
      error: message,
    };
    return NextResponse.json({ ...payload, stale: !!stale });
  }
}