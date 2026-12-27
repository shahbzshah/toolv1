"use client";

import { useCallback, useEffect, useState } from "react";
import { SlideOver } from "@/components/ui/modal";
import { Spinner, toast } from "@/components/ui";
import { timeAgo } from "@/lib/hunter/ui";

type EngineSourceRow = {
  key: string;
  label: string;
  enabled: boolean;
  autoAnalyze?: boolean;
  lastSyncedAt: string | null;
  description?: string;
  health?: { status?: string } | null;
};
type RunRow = {
  id: string;
  sourceKey: string;
  label?: string;
  status: string;
  inserted?: number;
  analyzed?: number;
  startedAt: string;
};

/**
 * "Sources" — the one place that shows what the app is watching for ideas:
 * the daily crawl, the Play Store watchlist, and the Idea Engine
 * feeds (news, app stores, HN, GitHub) with their topics and recent runs.
 */
export default function SourcesPanel({
  open,
  onClose,
  onEditWatchlist,
}: {
  open: boolean;
  onClose: () => void;
  onEditWatchlist: () => void;
}) {
  const [crawlLine, setCrawlLine] = useState<string>("");
  const [sources, setSources] = useState<EngineSourceRow[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [topics, setTopics] = useState("");
  const [exclude, setExclude] = useState("");
  const [perRun, setPerRun] = useState("3");
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [running, setRunning] = useState(false);
  const [busyKey, setBusyKey] = useState("");
  // Google Trends source state: "" when healthy, the paused/off line otherwise.
  const [trendNotice, setTrendNotice] = useState("");

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const res = await fetch("/api/engine/sources");
      if (res.ok) {
        const data = (await res.json()) as { sources?: EngineSourceRow[] };
        setSources(data.sources ?? []);
      } else {
        setLoadFailed(true);
      }
    } catch {
      setLoadFailed(true);
    }
    try {
      const res = await fetch("/api/scout/digests", undefined);
      if (res.ok) {
        const d = (await res.json()) as {
          selected?: { meta?: { day?: string; run?: string; shown?: number; candidates?: number } } | null;
        };
        const m = d.selected?.meta;
        setCrawlLine(
          m
            ? `${m.day || "latest"} · run ${m.run || "latest"} · ${m.shown ?? 0} shown of ${m.candidates ?? 0} candidates`
            : "No digest yet — run a crawl to see today's ideas."
        );
      }
    } catch {
      /* crawl line stays empty */
    }
    try {
      const res = await fetch("/api/engine/runs");
      if (res.ok) {
        const data = (await res.json()) as { runs?: RunRow[] };
        setRuns(data.runs ?? []);
      }
    } catch {
      /* runs are optional */
    }
    try {
      const res = await fetch("/api/engine/trends/status");
      if (res.ok) {
        const data = (await res.json()) as { notice?: string };
        setTrendNotice(data.notice ?? "");
      }
    } catch {
      /* the notice is advisory */
    }
    try {
      const res = await fetch("/api/me/preferences");
      if (res.ok) {
        const data = (await res.json()) as {
          preferences?: { engineAnalyzePerRun?: number; engineTopics?: string[]; engineExclude?: string[] };
        };
        const p = data.preferences;
        if (p) {
          setPerRun(String(p.engineAnalyzePerRun ?? 3));
          setTopics((p.engineTopics ?? []).join(", "));
          setExclude((p.engineExclude ?? []).join(", "));
        }
      }
    } catch {
      /* prefs optional */
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setSources(null);
    setCrawlLine("");
    setRuns([]);
    void load();
  }, [open, load]);

  async function toggleSource(key: string, enabled: boolean) {
    setBusyKey(key);
    try {
      const res = await fetch("/api/engine/sources", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sourceKey: key, enabled }),
      });
      const data = (await res.json().catch(() => ({}))) as { sources?: EngineSourceRow[]; error?: string };
      if (!res.ok) {
        toast(data.error || "Could not update the source", "error");
        return;
      }
      if (data.sources) setSources(data.sources);
    } catch {
      toast("Could not reach the server — try again.", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function savePrefs() {
    setSavingPrefs(true);
    try {
      const list = (v: string) =>
        v
          .split(",")
          .map((x) => x.trim())
          .filter(Boolean);
      const res = await fetch("/api/me/preferences", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          engineAnalyzePerRun: Math.max(0, Math.min(20, Number(perRun) || 0)),
          engineTopics: list(topics),
          engineExclude: list(exclude),
        }),
      });
      if (!res.ok) {
        toast("Could not save the preferences", "error");
        return;
      }
      toast("Preferences saved", "success");
    } catch {
      toast("Could not save the preferences", "error");
    } finally {
      setSavingPrefs(false);
    }
  }

  async function runNow() {
    if (running) return;
    setRunning(true);
    try {
      const res = await fetch("/api/engine/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{}",
      });
      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        sources?: Array<{ inserted?: number }>;
      };
      if (!res.ok) {
        toast(data.error || "The sources check failed.", "error");
        return;
      }
      const inserted = (data.sources ?? []).reduce((n, s) => n + (s.inserted ?? 0), 0);
      toast(`Sources checked — ${inserted} new item${inserted === 1 ? "" : "s"}.`, "success");
      await load();
      onClose();
    } catch {
      toast("The sources check failed — try again.", "error");
    } finally {
      setRunning(false);
    }
  }

  return (
    <SlideOver open={open} onClose={onClose} title="Sources">
      <div className="flex flex-col gap-6">
        <p className="text-sm leading-relaxed text-muted-foreground">
          What the app is watching for ideas. Everything it finds lands in the one Ideas list — the
          chips at the top are just filters.
        </p>

        <section className="flex flex-col gap-2 border-b border-border pb-5">
          <h3 className="label-caps text-foreground">Daily crawl · Reddit, Hacker News, Product Hunt, GitHub</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Runs automatically every morning at 07:00 (6 subreddits, Hacker News, Product Hunt,
            GitHub trending).
          </p>
          <p className="font-mono text-xs text-muted-foreground">{crawlLine || "Checking the last digest…"}</p>
        </section>

        <section className="flex flex-col gap-2 border-b border-border pb-5">
          <h3 className="label-caps text-foreground">Play Store scans</h3>
          <p className="text-xs leading-relaxed text-muted-foreground">
            Type a keyword in the search box (or the radar on Home) to scan Play Store results. The
            watchlist keywords are scanned automatically every morning at 06:51 EAT.
          </p>
          <div>
            <button
              type="button"
              onClick={onEditWatchlist}
              className="btn-ghost inline-flex min-h-[38px] items-center gap-1.5 text-xs"
            >
              <span aria-hidden className="material-symbols text-[15px] leading-none">
                visibility
              </span>
              Edit watchlist keywords
            </button>
          </div>
        </section>

        <section className="flex flex-col gap-3 border-b border-border pb-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="label-caps text-foreground">News &amp; app-store feeds</h3>
            <button
              type="button"
              onClick={() => void runNow()}
              disabled={running}
              className="btn-ghost min-h-[36px] text-xs disabled:opacity-40"
            >
              {running ? "Checking…" : "Check now"}
            </button>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            The Idea Engine feeds — switch off anything you don&rsquo;t want in your list.
          </p>
          {loadFailed ? (
            <p role="alert" className="text-sm text-score-low">
              Couldn&rsquo;t load the feeds.{" "}
              <button type="button" onClick={() => void load()} className="underline underline-offset-2">
                Retry
              </button>
            </p>
          ) : sources === null ? (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner className="h-4 w-4" /> Loading feeds…
            </p>
          ) : sources.length === 0 ? (
            <p className="text-sm text-muted-foreground">No feeds returned.</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {sources.map((s) => (
                <li
                  key={s.key}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/40 px-3 py-2"
                >
                  <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={s.enabled}
                      disabled={busyKey === s.key}
                      onChange={(e) => void toggleSource(s.key, e.target.checked)}
                      className="h-4 w-4 accent-primary"
                    />
                    <span className="min-w-0">
                      <span className="block truncate text-xs font-medium text-foreground">{s.label}</span>
                      <span className="block truncate font-mono text-[10px] text-muted-foreground">
                        {s.lastSyncedAt ? `last checked ${timeAgo(s.lastSyncedAt)}` : "never checked"}
                      </span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {trendNotice ? (
            <p
              role="status"
              className="rounded-md border border-score-medium/40 bg-score-medium/10 px-3 py-2 text-xs leading-relaxed text-foreground"
            >
              {trendNotice}
            </p>
          ) : null}
          {runs.length > 0 ? (
            <div className="flex flex-col gap-1 pt-1">
              <span className="label-caps text-muted-foreground">Recent runs</span>
              {runs.slice(0, 4).map((r) => (
                <span key={r.id} className="truncate font-mono text-[10.5px] text-muted-foreground">
                  {r.label || r.sourceKey} · {r.status} · +{r.inserted ?? 0} new · {timeAgo(r.startedAt)}
                </span>
              ))}
            </div>
          ) : null}
        </section>

        <section className="flex flex-col gap-3">
          <h3 className="label-caps text-foreground">What the feeds look for</h3>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">Topics (comma separated)</span>
            <input
              value={topics}
              onChange={(e) => setTopics(e.target.value)}
              placeholder="e.g. small business tools, AI agents, Kenya"
              className="input-paper min-h-[38px] w-full text-xs"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">Exclude (comma separated)</span>
            <input
              value={exclude}
              onChange={(e) => setExclude(e.target.value)}
              placeholder="e.g. crypto, gambling"
              className="input-paper min-h-[38px] w-full text-xs"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">AI briefs per run (0–20)</span>
            <input
              value={perRun}
              onChange={(e) => setPerRun(e.target.value.replace(/[^0-9]/g, "").slice(0, 2))}
              inputMode="numeric"
              className="input-paper min-h-[38px] w-20 text-xs"
            />
          </label>
          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => void savePrefs()}
              disabled={savingPrefs}
              className="btn-primary min-h-[38px] text-xs disabled:opacity-40"
            >
              {savingPrefs ? "Saving…" : "Save preferences"}
            </button>
          </div>
        </section>
      </div>
    </SlideOver>
  );
}

