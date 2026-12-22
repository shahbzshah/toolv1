"use client";

import { useCallback, useEffect, useState } from "react";
import { SlideOver } from "@/components/ui/modal";
import { Spinner } from "@/components/ui";

type WatchRun = { ok: boolean; at: string; error?: string; scanned?: number };

const MAX_KEYWORDS = 30;

/**
 * Tidy editor for the automated Play Store watchlist — the keywords the daily
 * cron scans every morning at 06:51 EAT. Opens from the Home radar tile, the
 * Hunter title pill and the sidebar Watchlist item. Edits a draft locally and
 * saves with PUT; an empty list restores the default keywords.
 */
export default function WatchlistPanel({
  open,
  onClose,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  onSaved?: (count: number) => void;
}) {
  const [saved, setSaved] = useState<string[] | null>(null);
  const [draft, setDraft] = useState<string[] | null>(null);
  const [input, setInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState("");
  const [hint, setHint] = useState("");
  const [justSaved, setJustSaved] = useState("");
  const [lastRun, setLastRun] = useState<WatchRun | null>(null);

  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const res = await fetch("/api/hunter/watchlist/keywords");
      if (!res.ok) throw new Error("bad status");
      const data = (await res.json()) as { keywords?: unknown };
      setSaved(Array.isArray(data.keywords) ? data.keywords.map((k) => String(k)) : []);
      setDraft(null);
    } catch {
      setLoadFailed(true);
    }
    try {
      const res = await fetch("/api/hunter/watchlist/status");
      if (res.ok) {
        const data = (await res.json()) as { lastRun?: WatchRun | null };
        setLastRun(data.lastRun ?? null);
      }
    } catch {
      /* last-run info is optional */
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    setError("");
    setHint("");
    setJustSaved("");
    setInput("");
    setSaved(null);
    setDraft(null);
    setLastRun(null);
    void load();
  }, [open, load]);

  const list = draft ?? saved ?? [];
  const dirty = draft !== null && saved !== null && JSON.stringify(draft) !== JSON.stringify(saved);

  function addKeyword(e?: React.FormEvent) {
    if (e) e.preventDefault();
    const t = input.trim().slice(0, 80);
    if (!t) return;
    if (list.some((k) => k.toLowerCase() === t.toLowerCase())) {
      setInput("");
      setHint("That keyword is already on the list.");
      return;
    }
    if (list.length >= MAX_KEYWORDS) {
      setHint(`At most ${MAX_KEYWORDS} keywords.`);
      return;
    }
    setDraft([...list, t]);
    setInput("");
    setHint("");
    setJustSaved("");
  }

  function removeKeyword(k: string) {
    setDraft(list.filter((x) => x !== k));
    setJustSaved("");
  }

  async function save() {
    if (!dirty || saving) return;
    setSaving(true);
    setError("");
    try {
      const res = await fetch("/api/hunter/watchlist/keywords", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keywords: draft ?? [] }),
      });
      if (res.status === 401) {
        window.location.href = "/login";
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { keywords?: unknown; error?: string };
      if (!res.ok) {
        setError(data.error || "Couldn't save keywords.");
        return;
      }
      const next = Array.isArray(data.keywords) ? data.keywords.map((k) => String(k)) : draft ?? [];
      setSaved(next);
      setDraft(null);
      setJustSaved(`Saved — ${next.length} keyword${next.length === 1 ? "" : "s"} on the morning scan.`);
      onSaved?.(next.length);
    } catch {
      setError("Couldn't reach the server — check your connection and retry.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <SlideOver open={open} onClose={onClose} title="Automated watchlist">
      <div className="flex flex-col gap-5">
        <p className="text-sm leading-relaxed text-muted-foreground">
          Play Store keywords scanned automatically every morning at 06:51 EAT. Each scan lands
          in Hunter&rsquo;s recent scans and ranked table.
        </p>

        {lastRun ? (
          <p
            className={`rounded-lg border px-3 py-2 font-mono text-xs ${
              lastRun.ok
                ? "border-border bg-muted text-muted-foreground"
                : "border-score-low/40 bg-score-low/10 text-score-low"
            }`}
          >
            Last auto-scan {new Date(lastRun.at).toLocaleString()}
            {lastRun.ok
              ? ` — ok${typeof lastRun.scanned === "number" ? `, ${lastRun.scanned} scanned` : ""}`
              : ` — failed${lastRun.error ? `: ${lastRun.error}` : ""}`}
          </p>
        ) : null}

        {loadFailed ? (
          <p role="alert" className="text-sm text-score-low">
            Couldn&apos;t load the watchlist.{" "}
            <button type="button" onClick={() => void load()} className="underline underline-offset-2">
              Retry
            </button>
          </p>
        ) : saved === null ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner className="h-4 w-4" /> Loading keywords…
          </p>
        ) : (
          <>
            <form onSubmit={addKeyword} className="flex gap-2">
              <input
                value={input}
                onChange={(e) => setInput(e.target.value)}
                placeholder="Add a keyword, e.g. plant identifier…"
                aria-label="Add watchlist keyword"
                maxLength={80}
                className="input-paper min-h-[40px] flex-1 !text-xs"
              />
              <button type="submit" disabled={!input.trim()} className="btn-ghost min-h-[40px] text-xs disabled:opacity-40">
                Add
              </button>
            </form>
            {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}

            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-3">
                <span className="label-caps text-muted-foreground">
                  {list.length} keyword{list.length === 1 ? "" : "s"}
                </span>
                {list.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setDraft([]);
                      setJustSaved("");
                    }}
                    className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
                    title="Saving an empty list restores the default keywords"
                  >
                    Clear all
                  </button>
                ) : null}
              </div>
              {list.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  No keywords on the list. Saving now restores the default keywords.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {list.map((k) => (
                    <span
                      key={k}
                      className="inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-border bg-muted py-1 pl-3 pr-1.5 text-xs font-medium text-foreground"
                    >
                      {k}
                      <button
                        type="button"
                        onClick={() => removeKeyword(k)}
                        aria-label={`Remove ${k}`}
                        className="flex h-5 w-5 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card hover:text-foreground"
                      >
                        <span aria-hidden className="material-symbols text-[14px]">
                          close
                        </span>
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {error ? (
              <p role="alert" className="rounded-md border border-score-low/40 bg-score-low/10 px-3 py-2 text-sm text-score-low">
                {error}
              </p>
            ) : null}
            {justSaved ? (
              <p role="status" className="font-mono text-xs text-primary">
                {justSaved}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
              <p className="text-xs text-muted-foreground">Saving an empty list restores the default keywords.</p>
              <button
                type="button"
                onClick={() => void save()}
                disabled={!dirty || saving}
                className="btn-primary inline-flex min-h-[40px] items-center gap-1.5 !px-4 !py-1.5 text-xs disabled:opacity-40"
              >
                {saving ? "Saving…" : "Save keywords"}
              </button>
            </div>
          </>
        )}
      </div>
    </SlideOver>
  );
}
