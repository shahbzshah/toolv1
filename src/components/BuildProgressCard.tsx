"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";
import type { BuildProgressPayload } from "@/lib/build-progress";

/**
 * Build Progress card (BUILD-PLAN Task 3). Reads ONLY our server endpoint
 * `/api/projects/[id]/build-progress` (never GitHub directly); the server
 * caches GitHub reads for 60s and Refresh forces a fresh read.
 */
export default function BuildProgressCard({
  projectId,
  repoFullName,
  repoUrl,
}: {
  projectId: string;
  repoFullName: string;
  repoUrl: string;
}) {
  const [data, setData] = useState<
    (BuildProgressPayload & { cached?: boolean; stale?: boolean }) | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [fetchError, setFetchError] = useState<string | null>(null);

  const load = useCallback(
    async (force: boolean) => {
      if (force) setRefreshing(true);
      else setLoading(true);
      setFetchError(null);
      try {
        const res = await apiFetch(
          `/api/projects/${projectId}/build-progress${force ? "?force=1" : ""}`,
          undefined,
          { redirectOn401: false }
        );
        const json = (await res.json().catch(() => ({}))) as
          | (BuildProgressPayload & { cached?: boolean; stale?: boolean; error?: string })
          | {};
        if (!res.ok) {
          throw new Error(
            ("error" in json && json.error) || "Could not load build progress."
          );
        }
        setData(json as BuildProgressPayload & { cached?: boolean; stale?: boolean });
      } catch (err) {
        setFetchError(
          err instanceof Error ? err.message : "Could not load build progress."
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [projectId]
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  const linkedRepoUrl = data?.repoUrl || repoUrl;
  const fullRepo = data?.repoFullName || repoFullName;
  const pct = Math.max(0, Math.min(100, Math.round(data?.progressPct ?? 0)));
  const tasksDone = data?.tasksDone ?? 0;
  const tasksTotal = data?.tasksTotal ?? 0;
  const phasesTotal = data?.phasesTotal ?? 0;
  const phasesDone = data?.phasesDone ?? 0;
  const waiting =
    !!data &&
    (data.waiting ||
      (tasksTotal === 0 && (data.reportsCount ?? 0) === 0 && !data.latestReport));
  const errorNote = data?.error || fetchError;

  return (
    <div className="mt-3 rounded-lg border border-border bg-muted/40 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="material-symbols text-[18px] text-primary">rocket_launch</span>
          <h3 className="font-serif text-base font-medium text-foreground">
            Build Progress
          </h3>
          <span className="truncate font-mono text-[11px] text-muted-foreground" title={fullRepo}>
            {fullRepo}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {data && !waiting && !errorNote && (
            <span className="pill border border-primary/30 bg-primary/10 font-mono text-primary">
              {pct}%
            </span>
          )}
          <button
            type="button"
            onClick={() => void load(true)}
            disabled={loading || refreshing}
            className="inline-flex min-h-[32px] items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground disabled:opacity-50"
            title="Refresh from the GitHub repo (bypasses the 60s server cache)"
          >
            <span className={`material-symbols text-[15px] ${refreshing ? "animate-spin" : ""}`}>
              refresh
            </span>
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {data?.pr && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`pill ${
              data.pr.state === "open"
                ? "bg-score-medium/15 text-score-medium"
                : data.pr.state === "merged"
                  ? "bg-score-high/15 text-score-high"
                  : "bg-muted text-muted-foreground"
            }`}
          >
            PR #{data.pr.number} {data.pr.state}
          </span>
          {data.pr.state === "open" && (
            <span className="text-muted-foreground">review &amp; merge on GitHub</span>
          )}
          <a
            href={data.pr.url}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-[11px] text-primary hover:underline"
          >
            Open pull request
          </a>
        </div>
      )}

      {loading && !data ? (
        <p className="mt-3 text-xs text-muted-foreground" role="status">
          Reading build progress from your GitHub repo…
        </p>
      ) : (
        <>
          {errorNote && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-md border border-score-medium/40 bg-score-medium/10 px-3 py-2 text-xs text-foreground">
              <span>{errorNote}</span>
              {data?.needsReconnect && (
                <a
                  href={`/api/github/auth?returnTo=${encodeURIComponent("/projects")}`}
                  className="shrink-0 font-medium text-primary hover:underline"
                >
                  Reconnect GitHub
                </a>
              )}
            </div>
          )}

          {waiting ? (
            <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
              Waiting for builder — clone the repo and tell your agent to read{" "}
              <span className="font-mono text-foreground">START_HERE.md</span>.
            </p>
          ) : (
            <>
              <div className="mt-3 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-muted-foreground">
                  <span>
                    {tasksDone} of {tasksTotal} task{tasksTotal === 1 ? "" : "s"} checked
                    {phasesTotal > 0 ? ` · phases ${phasesDone}/${phasesTotal} done` : ""}
                  </span>
                  <span className="font-semibold text-foreground">{pct}%</span>
                </div>
                <div
                  className="h-2 w-full overflow-hidden rounded-full bg-border"
                  role="progressbar"
                  aria-label="Build progress"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                >
                  <div
                    className="h-full rounded-full bg-primary transition-all duration-300"
                    style={{ width: `${pct}%` }}
                  />
                </div>
              </div>

              <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
                <div className="rounded-md border border-border bg-background px-3 py-2">
                  <dt className="label-caps text-muted-foreground">Last commit</dt>
                  <dd className="mt-1 leading-snug text-foreground">
                    {data?.latestCommit ? (
                      <>
                        <span className="block break-words">{data.latestCommit.message}</span>
                        <span className="mt-0.5 block font-mono text-[11px] text-muted-foreground">
                          {data.latestCommit.sha.slice(0, 7)}
                          {data.latestCommit.date
                            ? ` · ${new Date(data.latestCommit.date).toLocaleString()}`
                            : ""}
                        </span>
                      </>
                    ) : (
                      <span className="text-muted-foreground">No commit yet.</span>
                    )}
                  </dd>
                </div>
                <div className="rounded-md border border-border bg-background px-3 py-2">
                  <dt className="label-caps text-muted-foreground">
                    Latest reports.md entry
                  </dt>
                  <dd className="mt-1 leading-snug text-foreground">
                    {data?.latestReport ? (
                      <>
                        <span className="block break-words font-medium">
                          {data.latestReport.heading}
                          {data.latestReport.status ? ` — ${data.latestReport.status}` : ""}
                        </span>
                        {data.latestReport.summary && (
                          <span className="mt-0.5 block text-muted-foreground">
                            {data.latestReport.summary}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-muted-foreground">
                        No REPORTS.md entry yet.
                      </span>
                    )}
                  </dd>
                </div>
              </dl>
            </>
          )}

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <a
              href={linkedRepoUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="min-w-0 break-all font-mono text-primary hover:underline"
            >
              {linkedRepoUrl}
            </a>
            <span>
              Progress only moves when your builder commits and pushes to this repo.
            </span>
          </div>
        </>
      )}
    </div>
  );
}
