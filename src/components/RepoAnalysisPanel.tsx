"use client";

import { useCallback, useEffect, useState } from "react";
import { apiFetch, readJson } from "@/lib/api";
import { Card, Spinner } from "@/components/ui";
import { timeAgo } from "@/lib/hunter/ui";

type RepoBrief = {
  version: 1;
  analyzedAt: string;
  repo: { fullName: string; description: string | null; defaultBranch: string; private: boolean; htmlUrl: string };
  languages: Array<{ name: string; percent: number }>;
  stack: string[];
  packageManager: string | null;
  entryPoints: string[];
  folders: Array<{ path: string; files: number }>;
  fileCount: number;
  treeTruncated: boolean;
  docs: string[];
  keyFiles: string[];
  manifests: Array<{ path: string; dependencies: string[] }>;
  tasks: { path: string; done: number; total: number } | null;
  reports: { path: string; entries: number } | null;
  commits: Array<{ message: string; date: string | null }>;
  facts: {
    hasCi: boolean;
    hasTests: boolean;
    todoCount: number;
    envExample: boolean;
    secretsFilePresent: boolean;
    readmeHeadings: string[];
    missingReadmeSections: string[];
  };
  notes: string[];
};

type AnalysisResponse = {
  imported?: boolean;
  brief?: RepoBrief | null;
  error?: string;
  needsReconnect?: boolean;
};

/**
 * Imported repo analysis (repo-import Task 3). Renders only for projects that
 * were imported from a GitHub repo; shows what the repo actually contains —
 * never a guess — and lets the owner refresh the snapshot.
 */
export default function RepoAnalysisPanel({ projectId }: { projectId: string }) {
  const [brief, setBrief] = useState<RepoBrief | null>(null);
  const [imported, setImported] = useState<boolean | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [genNote, setGenNote] = useState("");
  const [genError, setGenError] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    try {
      const res = await apiFetch(
        `/api/github/repos/analysis?projectId=${encodeURIComponent(projectId)}`,
        undefined,
        { redirectOn401: false }
      );
      const data = (await readJson(res)) as AnalysisResponse | null;
      if (!res.ok) {
        setImported(false);
        return;
      }
      setImported(!!data?.imported);
      setBrief(data?.brief ?? null);
      setError("");
    } catch {
      setImported(false);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    void load();
  }, [load]);

  async function refresh() {
    if (refreshing) return;
    setRefreshing(true);
    setError("");
    try {
      const res = await apiFetch("/api/github/repos/analysis", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ projectId }),
      });
      const data = (await readJson(res)) as AnalysisResponse | null;
      if (!res.ok || !data?.brief) {
        setError(data?.error || "The analysis couldn't finish — try again.");
        return;
      }
      setBrief(data.brief);
    } catch {
      setError("Could not reach the server — try again.");
    } finally {
      setRefreshing(false);
    }
  }

  if (loading || imported !== true) return null;

  /**
   * "Generate docs from repo": one call imports the repo's own docs + derives
   * the stack, then the Finish-pack slice runs (looped through the existing
   * /api/github/repos/docs packOnly mode) until the pack reports done.
   */
  async function generateDocsFromRepo() {
    if (generating) return;
    setGenerating(true);
    setGenError("");
    setGenNote("Reading the repo's docs…");
    try {
      let imported = 0;
      let stackNote = "";
      let done = false;
      let ready = 0;
      let total = 0;
      for (let slice = 0; slice < 12 && !done; slice++) {
        const res = await apiFetch("/api/github/repos/docs", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId, ...(slice > 0 ? { packOnly: true } : {}) }),
        });
        const data = (await readJson(res)) as {
          ok?: boolean;
          error?: string;
          importedDocs?: Array<{ kind: string; path: string }>;
          skippedExisting?: Array<{ kind: string; path: string }>;
          stackDerived?: boolean;
          decisionsUpdated?: boolean;
          aiBlocked?: string | null;
          pack?: {
            done: boolean;
            status: { ready: number; total: number };
            failed: Array<{ kind: string; error: string }>;
          } | null;
        } | null;
        if (!res.ok || !data?.ok) {
          setGenError(data?.error || "Generating docs failed — try again.");
          return;
        }
        if (slice === 0) {
          imported = data.importedDocs?.length ?? 0;
          if (data.stackDerived || data.decisionsUpdated) stackNote = " · stack set from the repo";
        }
        ready = data.pack?.status.ready ?? ready;
        total = data.pack?.status.total ?? total;
        if (data.aiBlocked) {
          setGenNote(
            `Imported ${imported} doc${imported === 1 ? "" : "s"} from the repo${stackNote}. ` +
              `The rest needs AI: ${data.aiBlocked}`
          );
          return;
        }
        done = data.pack?.done ?? true;
        setGenNote(`Generating docs… ${ready}/${total} ready`);
      }
      setGenNote(
        `Done — ${imported} doc${imported === 1 ? "" : "s"} imported from the repo, ${ready}/${total} docs ready${stackNote}. ` +
          `Reload to see them.`
      );
      void load();
    } catch {
      setGenError("Could not reach the server — try again.");
    } finally {
      setGenerating(false);
    }
  }

  return (
    <Card className="print-hide mt-4 p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-serif text-lg font-medium">Imported repo analysis</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            What exists in{" "}
            <a
              href={brief?.repo.htmlUrl ?? "#"}
              target="_blank"
              rel="noreferrer"
              className="font-mono underline underline-offset-2"
            >
              {brief?.repo.fullName ?? "the repo"}
            </a>
            {brief ? ` · ${brief.repo.private ? "private" : "public"} · branch ${brief.repo.defaultBranch}` : ""}
            {brief ? ` · analyzed ${timeAgo(brief.analyzedAt)}` : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          disabled={refreshing}
          className="btn-ghost inline-flex min-h-[34px] items-center gap-1.5 text-xs disabled:opacity-40"
        >
          {refreshing ? (
            <Spinner className="h-3.5 w-3.5" />
          ) : (
            <span aria-hidden className="material-symbols text-[16px] leading-none">refresh</span>
          )}
          {refreshing ? "Reading repo…" : "Refresh analysis"}
        </button>
        <button
          type="button"
          onClick={() => void generateDocsFromRepo()}
          disabled={generating}
          className="btn-primary inline-flex min-h-[34px] items-center gap-1.5 text-xs disabled:opacity-40"
        >
          {generating && <Spinner className="h-3.5 w-3.5" />}
          {generating ? "Generating…" : "Generate docs from repo"}
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm text-score-low">
          {error}
        </p>
      )}

      {genError && (
        <p role="alert" className="mt-3 text-sm text-score-low">
          {genError}
        </p>
      )}
      {genNote && (
        <p role="status" className="mt-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
          {genNote}
        </p>
      )}

      {!brief ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No analysis yet — press <strong className="font-medium text-foreground">Refresh analysis</strong> to read the
          repo (stack, folders, docs, tasks, recent commits).
        </p>
      ) : (
        <div className="mt-4 flex flex-col gap-4">
          <div className="flex flex-wrap gap-1.5">
            {brief.stack.length === 0 ? (
              <span className="text-xs text-muted-foreground">Stack not detected from the files read.</span>
            ) : (
              brief.stack.map((s) => (
                <span key={s} className="pill bg-muted text-foreground/90">{s}</span>
              ))
            )}
            {brief.packageManager && (
              <span className="pill bg-muted text-muted-foreground">pkg: {brief.packageManager}</span>
            )}
          </div>

          <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
            <div>
              <dt className="label-caps text-muted-foreground">Files</dt>
              <dd className="font-mono text-foreground">
                {brief.fileCount}
                {brief.treeTruncated ? " (listing truncated)" : ""}
              </dd>
            </div>
            <div>
              <dt className="label-caps text-muted-foreground">Docs found</dt>
              <dd className="font-mono text-foreground">{brief.docs.length}</dd>
            </div>
            <div>
              <dt className="label-caps text-muted-foreground">Tasks file</dt>
              <dd className="font-mono text-foreground">
                {brief.tasks ? `${brief.tasks.done}/${brief.tasks.total} checked` : "none"}
              </dd>
            </div>
            <div>
              <dt className="label-caps text-muted-foreground">CI</dt>
              <dd className="font-mono text-foreground">{brief.facts.hasCi ? "present" : "not detected"}</dd>
            </div>
            <div>
              <dt className="label-caps text-muted-foreground">Tests</dt>
              <dd className="font-mono text-foreground">{brief.facts.hasTests ? "present" : "not detected"}</dd>
            </div>
            <div>
              <dt className="label-caps text-muted-foreground">TODO / FIXME</dt>
              <dd className="font-mono text-foreground">{brief.facts.todoCount}</dd>
            </div>
          </dl>

          {brief.folders.length > 0 && (
            <div>
              <h3 className="label-caps text-muted-foreground">Top folders</h3>
              <p className="mt-1 font-mono text-[11px] leading-relaxed text-muted-foreground">
                {brief.folders.map((f) => `${f.path} (${f.files})`).join(" · ")}
              </p>
            </div>
          )}

          {brief.entryPoints.length > 0 && (
            <div>
              <h3 className="label-caps text-muted-foreground">Entry points</h3>
              <p className="mt-1 font-mono text-[11px] leading-relaxed text-muted-foreground">
                {brief.entryPoints.join(" · ")}
              </p>
            </div>
          )}

          {brief.commits.length > 0 && (
            <div>
              <h3 className="label-caps text-muted-foreground">Recent commits</h3>
              <ul className="mt-1 flex flex-col gap-1">
                {brief.commits.slice(0, 5).map((c, i) => (
                  <li
                    key={`${c.date ?? "d"}-${i}`}
                    className="truncate font-mono text-[11px] text-muted-foreground"
                  >
                    <span className="text-foreground/80">{c.date ? c.date.slice(0, 10) : "---------"}</span> {c.message}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {brief.notes.length > 0 && (
            <ul className="flex flex-col gap-1">
              {brief.notes.map((n, i) => (
                <li key={i} className="text-[11px] leading-relaxed text-score-medium">
                  {n}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}

