import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { getGitHubConnection } from "@/lib/github-connection";
import { GitHubError, listGitHubRepos } from "@/lib/github";
import { filterRepos, mapRepoRows } from "@/lib/github-repos";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How many GitHub pages a text search scans (100 repos per page). */
const SEARCH_PAGES = 3;

/**
 * GET /api/github/repos?q=&page= — the signed-in user's own repos (private
 * included), newest push first. Each repo says whether this user already
 * imported it (owner-scoped Project row with the same repoFullName).
 *
 * Not connected → 200 { needsReconnect: true } (same convention as
 * build-progress) so the page can ask for a reconnect instead of failing.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const url = new URL(req.url);
  const q = (url.searchParams.get("q") ?? "").trim().slice(0, 100);
  const page = Math.max(
    1,
    Math.min(50, parseInt(url.searchParams.get("page") ?? "1", 10) || 1)
  );

  const connection = await getGitHubConnection(auth.user.id);
  if (!connection) {
    return NextResponse.json({
      needsReconnect: true,
      repos: [],
      page,
      nextPage: null,
      error:
        "GitHub is not connected for your account — reconnect GitHub to list your repositories.",
    });
  }

  try {
    // No search: one page + GitHub's own next-page link. With a search: scan
    // the first few pages and filter by name/description/language, because
    // the /user/repos endpoint has no text filter.
    let rows: unknown[] = [];
    let nextPage: number | null = null;
    if (q) {
      for (let p = 1; p <= SEARCH_PAGES; p++) {
        const res = await listGitHubRepos(connection.token, p);
        rows = rows.concat(res.rows);
        if (!res.nextPage) break;
      }
    } else {
      const res = await listGitHubRepos(connection.token, page);
      rows = res.rows;
      nextPage = res.nextPage;
    }

    const repos = filterRepos(mapRepoRows(rows), q);

    const imported = repos.length
      ? await prisma.project
          .findMany({
            where: {
              userId: auth.user.id,
              repoFullName: { in: repos.map((r) => r.fullName) },
            },
            select: {
              id: true,
              repoFullName: true,
              ideas: {
                select: { id: true },
                orderBy: { createdAt: "asc" },
                take: 1,
              },
            },
          })
          .catch(() => [])
      : [];
    const byRepo = new Map(
      imported
        .filter((p) => p.repoFullName)
        .map((p) => [String(p.repoFullName).toLowerCase(), p] as const)
    );

    return NextResponse.json({
      needsReconnect: false,
      repos: repos.map((r) => {
        const hit = byRepo.get(r.fullName.toLowerCase());
        return {
          ...r,
          imported: !!hit,
          projectId: hit?.id ?? null,
          ideaId: hit?.ideas?.[0]?.id ?? null,
        };
      }),
      page,
      nextPage,
      query: q || null,
      error: null,
    });
  } catch (err) {
    if (err instanceof GitHubError) {
      if (err.status === 401) {
        return NextResponse.json({
          needsReconnect: true,
          repos: [],
          page,
          nextPage: null,
          error: "GitHub rejected the stored token — reconnect GitHub and try again.",
        });
      }
      if (err.status === 403) {
        const rate = /rate limit/i.test(err.message);
        return NextResponse.json(
          {
            needsReconnect: false,
            repos: [],
            page,
            nextPage: null,
            error: rate
              ? "GitHub rate limit hit — wait a few minutes and try again."
              : `GitHub refused the request (${err.message}).`,
          },
          { status: 429 }
        );
      }
      return NextResponse.json(
        {
          needsReconnect: false,
          repos: [],
          page,
          nextPage: null,
          error: `GitHub error: ${err.message}`,
        },
        { status: 502 }
      );
    }
    console.error(
      "[github/repos] list failed:",
      err instanceof Error ? err.message.slice(0, 200) : err
    );
    return NextResponse.json(
      {
        needsReconnect: false,
        repos: [],
        page,
        nextPage: null,
        error: "Couldn't reach GitHub right now — try again shortly.",
      },
      { status: 502 }
    );
  }
}
