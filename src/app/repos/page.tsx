"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { apiFetch, readJson } from "@/lib/api";
import { usePageTitle } from "@/lib/usePageTitle";
import { Button, Card, EmptyState, LoadingState, toast } from "@/components/ui";
import { timeAgo } from "@/lib/hunter/ui";

type RepoItem = {
  fullName: string;
  name: string;
  owner: string;
  private: boolean;
  description: string | null;
  language: string | null;
  defaultBranch: string;
  pushedAt: string | null;
  htmlUrl: string;
  archived: boolean;
  fork: boolean;
  size: number;
  imported: boolean;
  projectId: string | null;
  ideaId: string | null;
};

type ReposResponse = {
  needsReconnect?: boolean;
  repos?: RepoItem[];
  page?: number;
  nextPage?: number | null;
  error?: string | null;
};

const LANGUAGE_TONE: Record<string, string> = {
  TypeScript: "#3178c6",
  JavaScript: "#f1e05a",
  Python: "#3572A5",
  Dart: "#00B4AB",
  Go: "#00ADD8",
  Rust: "#dea584",
  PHP: "#4F5D95",
  Java: "#b07219",
  Kotlin: "#A97BFF",
  "C#": "#178600",
  "C++": "#f34b7d",
  HTML: "#e34c26",
  CSS: "#563d7c",
  Shell: "#89e051",
};

/**
 * My Repos — the signed-in user's own GitHub repositories (private included),
 * so an existing app can be imported into TheTool instead of starting from an
 * idea. Every row is read with that user's own token; nothing is shared.
 */
export default function ReposPage() {
  usePageTitle("My Repos");
  const router = useRouter();
  const [repos, setRepos] = useState<RepoItem[] | null>(null);
  const [needsReconnect, setNeedsReconnect] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [activeQuery, setActiveQuery] = useState("");
  const [page, setPage] = useState(1);
  const [nextPage, setNextPage] = useState<number | null>(null);
  const [busyRepo, setBusyRepo] = useState("");
  const requestId = useRef(0);

  const load = useCallback(async (q: string, p: number) => {
    const id = ++requestId.current;
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ page: String(p) });
      if (q.trim()) params.set("q", q.trim());
      const res = await apiFetch(`/api/github/repos?${params.toString()}`, undefined, {
        redirectOn401: false,
      });
      const data = (await readJson(res)) as ReposResponse | null;
      if (id !== requestId.current) return; // a newer request won
      if (res.status === 401) {
        setNeedsReconnect(true);
        setRepos([]);
        return;
      }
      if (data?.needsReconnect) {
        setNeedsReconnect(true);
        setRepos([]);
        setError(data.error ?? "");
        return;
      }
      if (!res.ok) {
        setNeedsReconnect(false);
        setRepos([]);
        setError(data?.error || "Couldn't load your repositories.");
        return;
      }
      setNeedsReconnect(false);
      setRepos(data?.repos ?? []);
      setNextPage(data?.nextPage ?? null);
    } catch {
      if (id !== requestId.current) return;
      setRepos([]);
      setError("Couldn't reach the server — check your connection and retry.");
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  // First load + every search/page change (typed search is debounced).
  useEffect(() => {
    const t = setTimeout(() => {
      setActiveQuery(query);
      void load(query, page);
    }, query ? 320 : 0);
    return () => clearTimeout(t);
  }, [query, page, load]);

  async function importRepo(repo: RepoItem) {
    if (busyRepo) return;
    setBusyRepo(repo.fullName);
    try {
      const res = await apiFetch("/api/github/repos/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fullName: repo.fullName }),
      });
      const data = (await readJson(res)) as { docsUrl?: string; error?: string } | null;
      if (data?.error) {
        if (res.status === 401) setNeedsReconnect(true);
        toast(data.error, "error");
        return;
      }
      if (!res.ok) {
        toast("Import failed — try again.", "error");
        return;
      }
      toast(`Imported ${repo.name}`, "success");
      if (data?.docsUrl) router.push(data.docsUrl);
      else void load(activeQuery, page);
    } catch {
      toast("Could not reach the server — try again.", "error");
    } finally {
      setBusyRepo("");
    }
  }

  const count = repos?.length ?? 0;

  return (
    <main className="mx-auto w-full max-w-4xl px-4 py-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-serif text-3xl font-semibold">My Repos</h1>
          <p className="mt-1 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            Your own GitHub repositories — private and public. Import one to document it, review
            what exists, and plan new work as a pull request.
          </p>
        </div>
        {!needsReconnect && (
          <span className="label-caps text-muted-foreground">
            {loading ? "Loading…" : `${count} ${count === 1 ? "repo" : "repos"}`}
          </span>
        )}
      </header>

      {needsReconnect ? (
        <Card className="mt-6 flex flex-col gap-3 p-5">
          <h2 className="font-serif text-xl font-medium">Connect GitHub to see your repos</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {error ||
              "Your GitHub account isn't connected for this session. Reconnect it once and your repositories appear here."}
          </p>
          <div>
            <a
              className="btn-primary inline-flex min-h-[40px] items-center"
              href="/api/github/auth?returnTo=/repos"
            >
              Connect GitHub
            </a>
          </div>
        </Card>
      ) : (
        <>
          <div className="mt-6 flex flex-wrap items-center gap-2">
            <label className="relative min-w-[240px] flex-1">
              <span className="sr-only">Search your repositories</span>
              <input
                value={query}
                onChange={(e) => {
                  setPage(1);
                  setQuery(e.target.value);
                }}
                placeholder="Search by name or description"
                className="input-paper min-h-[42px] w-full text-sm"
              />
            </label>
            {activeQuery && (
              <span className="font-mono text-[11px] text-muted-foreground">
                filter: {activeQuery}
              </span>
            )}
          </div>

          {error && (
            <p
              role="alert"
              className="mt-4 rounded-md border border-score-low/30 bg-score-low/10 px-4 py-3 text-sm text-score-low"
            >
              {error}{" "}
              <button
                type="button"
                onClick={() => void load(activeQuery, page)}
                className="underline underline-offset-2"
              >
                Retry
              </button>
            </p>
          )}

          {loading && repos === null ? (
            <div className="mt-6">
              <LoadingState label="Reading your repositories…" />
            </div>
          ) : repos !== null && repos.length === 0 ? (
            <div className="mt-6">
              <EmptyState
                icon="folder_off"
                title={activeQuery ? "No repo matches that search" : "No repositories found"}
                description={
                  activeQuery
                    ? `Nothing in your account matches “${activeQuery}”. Clear the search to see all repos.`
                    : "Your GitHub account has no repositories yet. Create one on GitHub, then refresh this page."
                }
                action={
                  activeQuery ? (
                    <Button variant="ghost" onClick={() => setQuery("")}>
                      Clear search
                    </Button>
                  ) : (
                    <Button variant="ghost" onClick={() => void load(activeQuery, page)}>
                      Refresh
                    </Button>
                  )
                }
              />
            </div>
          ) : (
            <ul className="mt-5 flex flex-col gap-3">
              {(repos ?? []).map((repo) => {
                const dot = repo.language ? LANGUAGE_TONE[repo.language] : undefined;
                return (
                  <li key={repo.fullName}>
                    <Card className="flex flex-wrap items-start justify-between gap-4 p-4">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            href={repo.htmlUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="truncate font-mono text-sm font-semibold text-foreground hover:text-primary"
                          >
                            {repo.fullName}
                          </a>
                          <span
                            className={`pill ${repo.private ? "bg-muted text-muted-foreground" : "bg-score-high/15 text-score-high"}`}
                          >
                            {repo.private ? "Private" : "Public"}
                          </span>
                          {repo.imported && (
                            <span className="pill bg-primary/15 text-primary">Imported ✓</span>
                          )}
                          {repo.archived && (
                            <span className="pill bg-score-medium/15 text-score-medium">Archived</span>
                          )}
                          {repo.fork && (
                            <span className="pill bg-muted text-muted-foreground">Fork</span>
                          )}
                        </div>
                        {repo.description && (
                          <p className="mt-1.5 line-clamp-2 text-sm leading-relaxed text-muted-foreground">
                            {repo.description}
                          </p>
                        )}
                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[11px] text-muted-foreground">
                          {repo.language && (
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                aria-hidden
                                className="inline-block h-2 w-2 rounded-full"
                                style={{ backgroundColor: dot ?? "#8b8f98" }}
                              />
                              {repo.language}
                            </span>
                          )}
                          <span>
                            {repo.pushedAt ? `last push ${timeAgo(repo.pushedAt)}` : "no pushes yet"}
                          </span>
                          <span>branch {repo.defaultBranch}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        {repo.imported && repo.ideaId ? (
                          <Link
                            href={`/docs/${repo.ideaId}`}
                            className="btn-secondary inline-flex min-h-[38px] items-center text-sm"
                          >
                            Open project
                          </Link>
                        ) : (
                          <Button
                            size="sm"
                            loading={busyRepo === repo.fullName}
                            disabled={!!busyRepo}
                            onClick={() => void importRepo(repo)}
                          >
                            Import
                          </Button>
                        )}
                      </div>
                    </Card>
                  </li>
                );
              })}
            </ul>
          )}

          {(page > 1 || nextPage) && (
            <nav className="mt-6 flex items-center justify-between" aria-label="Pagination">
              <Button
                variant="ghost"
                size="sm"
                disabled={page <= 1 || loading}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <span className="font-mono text-[11px] text-muted-foreground">page {page}</span>
              <Button
                variant="ghost"
                size="sm"
                disabled={!nextPage || loading}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </nav>
          )}
        </>
      )}
    </main>
  );
}
