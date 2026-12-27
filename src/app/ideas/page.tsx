"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { apiFetch, readJson } from "@/lib/api";
import { usePageTitle } from "@/lib/usePageTitle";
import { toast } from "@/components/ui";
import { timeAgo } from "@/lib/hunter/ui";
import ScIcon from "@/components/scout/ScIcon";
import WatchlistPanel from "@/components/scout/WatchlistPanel";
import SourcesPanel from "@/components/scout/SourcesPanel";
import AddIdeaPanel from "@/components/scout/AddIdeaPanel";
import {
  FEED_CHIPS,
  rankOf,
  type FeedChipId,
  type FeedItem,
  type FeedResponse,
} from "@/lib/ideas/types";

type RecentScan = { id: string; keyword: string; status: string; resultsCount: number; createdAt: string };

function IdeaCard({
  it,
  topPick,
  busy,
  onPrd,
  onInspect,
  onSave,
  onReview,
}: {
  it: FeedItem;
  topPick: boolean;
  busy: boolean;
  onPrd: () => void;
  onInspect: () => void;
  onSave: () => void;
  onReview: () => void;
}) {
  const when = it.dateLabel || (it.date ? timeAgo(it.date) : "");
  return (
    <article className="sc-icard">
      <div className="sc-icard-top">
        <div className="sc-icard-main">
          <div className="sc-icard-tags">
            <span className="sc-src-tag">{it.sourceLabel}</span>
            {it.badge ? (
              <span
                className={it.badge === "Breakout" ? "sc-toppick" : "sc-item-kw"}
                title={
                  it.badge.startsWith("News spike")
                    ? "Google Trends daily trending search with a weak app angle — kept so the inbox never goes empty (scored low)"
                    : "Google Trends growth — derived from this app's stored daily traffic buckets, not a percentage"
                }
              >
                {it.badge === "Breakout" ? "▲ Breakout" : it.badge}
              </span>
            ) : null}
            {it.keyword ? <span className="sc-item-kw">kw: {it.keyword}</span> : null}
            {it.platform ? <span className="sc-item-kw">{it.platform}</span> : null}
            {topPick ? <span className="sc-toppick">Top pick</span> : null}
          </div>
          {it.url ? (
            <a className="sc-icard-title" href={it.url} target="_blank" rel="noopener noreferrer">
              {it.title}
            </a>
          ) : (
            <span className="sc-icard-title">{it.title}</span>
          )}
          {when ? <div className="sc-icard-meta">{when}</div> : null}
        </div>
        <span className="sc-badge">{it.scoreLabel}</span>
      </div>
      {it.why ? <p className="sc-icard-why">{it.why}</p> : null}
      <div className="sc-icard-actions">
        <button type="button" className="sc-mini go" onClick={onPrd} disabled={busy}>
          {busy ? "Creating project…" : "Make PRD"}
        </button>
        {it.kind === "engine" ? (
          <button
            type="button"
            className="sc-mini"
            onClick={onReview}
            title="Review this idea with the five-agent panel"
          >
            Team review
          </button>
        ) : null}
        {it.kind === "playstore" ? (
          <>
            <button type="button" className="sc-mini" onClick={onInspect}>
              Inspect
            </button>
            <button
              type="button"
              className="sc-mini"
              onClick={onSave}
              aria-pressed={it.saved}
              title={it.saved ? "Remove bookmark" : "Save this find"}
            >
              {it.saved ? "★ Saved" : "☆ Save"}
            </button>
          </>
        ) : null}
        {it.url ? (
          <a className="sc-mini" href={it.url} target="_blank" rel="noopener noreferrer">
            Open source
          </a>
        ) : null}
      </div>
    </article>
  );
}

/**
 * Ideas — the one inbox. Every source the app watches (the morning crawl's
 * Reddit / Hacker News / Product Hunt / GitHub digests, Play Store keyword
 * scans, the news & app-store feeds, and your own adds) lands here as one
 * list; the chips are filters. Type to filter everything, or press
 * "Scan Play Store" to search the store for the keyword.
 */
export default function IdeasPage() {
  usePageTitle("Ideas");
  const router = useRouter();
  const [feed, setFeed] = useState<FeedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedFailed, setFeedFailed] = useState(false);
  // True while the feed request has been waiting unusually long — shows an
  // honest hint + a manual Retry instead of a silent "Gathering ideas…".
  const [feedSlow, setFeedSlow] = useState(false);
  const feedReqRef = useRef(0);
  // Render the inbox in pages (40 at a time) — "410 ideas" used to mount all
  // cards at once and stall the page.
  const [visibleCount, setVisibleCount] = useState(40);
  const [chip, setChip] = useState<FeedChipId>("all");
  const [q, setQ] = useState("");
  const [busyKey, setBusyKey] = useState("");
  const [scans, setScans] = useState<RecentScan[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanElapsed, setScanElapsed] = useState(0);
  const [scanKeyword, setScanKeyword] = useState("");
  // Last keyword whose Play Store scan finished in this session — suppresses
  // the stale "press Scan Play Store" hint once the scan has run.
  const [scannedKeyword, setScannedKeyword] = useState("");
  const [scanError, setScanError] = useState("");
  const [watchOpen, setWatchOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const intentsDone = useRef(false);

  // The feed aggregates every source server-side; if that call stalls we must
  // not sit on "Gathering ideas…" for minutes. Each attempt is bounded by its
  // own timeout, with one automatic retry, then the Retry-able error state.
  const loadFeed = useCallback(async () => {
    const reqId = ++feedReqRef.current;
    setLoading(true);
    setFeedFailed(false);
    setFeedSlow(false);
    const slowTimer = window.setTimeout(() => {
      if (feedReqRef.current === reqId) setFeedSlow(true);
    }, 9000);
    const fetchOnce = async (timeoutMs: number) => {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
      try {
        const res = await apiFetch(
          "/api/ideas/feed",
          { signal: ctrl.signal },
          { redirectOn401: false }
        );
        const j = (await readJson(res)) as FeedResponse | null;
        if (!res.ok || !j || !j.counts) throw new Error("feed");
        return j;
      } finally {
        window.clearTimeout(timer);
      }
    };
    try {
      let j: FeedResponse;
      try {
        j = await fetchOnce(12000);
      } catch {
        // One automatic retry for a slow cold start / transient 5xx.
        j = await fetchOnce(15000);
      }
      if (feedReqRef.current !== reqId) return; // superseded by a newer request
      setFeed(j);
      setFeedFailed(false);
    } catch {
      if (feedReqRef.current === reqId) setFeedFailed(true);
    } finally {
      window.clearTimeout(slowTimer);
      if (feedReqRef.current === reqId) setLoading(false);
    }
  }, []);

  const loadScans = useCallback(async () => {
    try {
      const res = await apiFetch("/api/hunter/scans", undefined, { redirectOn401: false });
      const j = (await readJson(res)) as { scans?: RecentScan[] } | null;
      if (Array.isArray(j?.scans)) setScans(j.scans);
    } catch {
      /* recent scans are optional */
    }
  }, []);

  useEffect(() => {
    void loadFeed();
    void loadScans();
  }, [loadFeed, loadScans]);

  // One-time URL intents: ?source=playstore (old Hunter links), ?probe=<kw>
  // (the radar probe on Home) and ?narrow=1 (the Narrow with AI card on Home).
  useEffect(() => {
    if (intentsDone.current) return;
    intentsDone.current = true;
    const params = new URLSearchParams(window.location.search);
    const src = params.get("source");
    const probe = (params.get("probe") || "").trim();
    const narrow = params.get("narrow") === "1";
    if (src && FEED_CHIPS.some((c) => c.id === src)) setChip(src as FeedChipId);
    if (src || probe || narrow) window.history.replaceState(null, "", "/ideas");
    if (probe) {
      setQ(probe);
      void runScan(probe);
    }
    if (narrow) void narrowWithAi();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function runScan(rawKw?: string) {
    const k = (rawKw ?? q).trim();
    if (!k || scanning) return;
    setScanKeyword(k);
    setScanning(true);
    setScanError("");
    setScanElapsed(0);
    const startedAt = Date.now();
    const timer = window.setInterval(() => setScanElapsed(Math.round((Date.now() - startedAt) / 1000)), 500);
    toast(`Scanning Play Store for "${k}"…`);
    try {
      const res = await apiFetch(
        "/api/hunter/scans",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ keyword: k }),
          signal: AbortSignal.timeout(180_000),
        },
        { redirectOn401: false }
      );
      const data = (await readJson(res)) as {
        error?: string;
        scan?: { resultsCount?: number };
        opportunities?: unknown[];
      } | null;
      if (res.status === 401) {
        router.push("/login");
        return;
      }
      if (!res.ok) {
        setScanError(data?.error ?? "Scan failed.");
        return;
      }
      const found = data?.scan?.resultsCount ?? data?.opportunities?.length ?? 0;
      toast(`Scan finished — ${found} ${found === 1 ? "opportunity" : "opportunities"}.`, "success");
      setScannedKeyword(k);
      setChip("playstore");
      await Promise.all([loadFeed(), loadScans()]);
    } catch (err) {
      setScanError(
        err instanceof DOMException && err.name === "TimeoutError"
          ? "Scan timed out — retry."
          : "Couldn't reach the server — check your connection and retry."
      );
    } finally {
      window.clearInterval(timer);
      setScanning(false);
      setScanElapsed(0);
    }
  }

  async function narrowWithAi() {
    if (busyKey) return;
    setBusyKey("narrow");
    try {
      const scope =
        chip === "hackernews" || chip === "producthunt" || chip === "github" ? chip : "all";
      const res = await apiFetch("/api/scout/rooms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope }),
      });
      const j = (await readJson(res)) as { room?: { id: string }; error?: string } | null;
      if (!res.ok || !j?.room?.id) throw new Error(j?.error || "Could not open the chat.");
      router.push(`/rooms/${j.room.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not open the chat.", "error");
    } finally {
      setBusyKey("");
    }
  }

  /**
   * One funnel for every source: the idea becomes a Project + approved Idea +
   * its PRD.md document in Docs, then opens Refine — step 2 of 5 — so it
   * walks 1 Ideas → 2 Refine → 3 Design → 4 Docs → 5 Export in order.
   */
  async function makePrd(item: FeedItem) {
    if (busyKey) return;
    setBusyKey(item.id);
    try {
      let refineUrl = "";
      if (item.kind === "playstore") {
        const res = await apiFetch("/api/hunter/opportunities/send-to-builder", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: item.refId }),
        });
        const j = (await readJson(res)) as { refineUrl?: string; error?: string } | null;
        if (!res.ok || !j?.refineUrl) throw new Error(j?.error || "Could not create the project.");
        refineUrl = j.refineUrl;
      } else if (item.kind === "crawl") {
        const res = await apiFetch("/api/scout/prd", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: item.refId }),
        });
        const j = (await readJson(res)) as { refineUrl?: string; error?: string } | null;
        if (!res.ok || !j?.refineUrl) throw new Error(j?.error || "Could not create the project.");
        refineUrl = j.refineUrl;
      } else {
        const res = await apiFetch(`/api/engine/items/${item.refId}/to-refine`, { method: "POST" });
        const j = (await readJson(res)) as { refineUrl?: string; error?: string } | null;
        if (!res.ok || !j?.refineUrl) throw new Error(j?.error || "Could not create the project.");
        refineUrl = j.refineUrl;
      }
      toast("Project created — PRD.md is in Docs, opening Refine", "success");
      router.push(refineUrl);
    } catch (err) {
      toast(err instanceof Error ? err.message : "Could not create the project.", "error");
    } finally {
      setBusyKey("");
    }
  }

  async function toggleSaved(item: FeedItem) {
    if (item.kind !== "playstore") return;
    const next = !item.saved;
    setFeed((f) =>
      f
        ? {
            ...f,
            counts: { ...f.counts, saved: Math.max(0, f.counts.saved + (next ? 1 : -1)) },
            items: f.items.map((it) => (it.id === item.id ? { ...it, saved: next } : it)),
          }
        : f
    );
    try {
      const res = await apiFetch(`/api/hunter/opportunities/${item.refId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isBookmarked: next }),
      });
      if (!res.ok) throw new Error("bad");
    } catch {
      toast("Couldn't update the bookmark — try again.", "error");
      void loadFeed();
    }
  }

  const counts = feed?.counts ?? null;
  // Has a Play Store scan already finished for the typed keyword? When yes,
  // the "press Scan Play Store" hint is stale and must not be shown.
  const qTrim = q.trim();
  const qLower = qTrim.toLowerCase();
  const scanDoneForQ =
    qTrim.length > 0 &&
    (scannedKeyword.toLowerCase() === qLower ||
      scans.some(
        (s) =>
          s.keyword.trim().toLowerCase() === qLower &&
          s.status.toLowerCase() === "completed"
      ));
  const chipItems = useMemo(() => {
    const items = feed?.items ?? [];
    const ql = q.trim().toLowerCase();
    let list = items.filter((it) => {
      if (chip === "all") return true;
      if (chip === "saved") return it.saved;
      return it.source === chip;
    });
    if (ql) list = list.filter((it) => `${it.title} ${it.why} ${it.sourceLabel}`.toLowerCase().includes(ql));
    const sorted = [...list];
    if (chip === "all" || chip === "saved") {
      sorted.sort(
        (a, b) =>
          (b.date ? Date.parse(b.date) : 0) - (a.date ? Date.parse(a.date) : 0) || rankOf(b) - rankOf(a)
      );
    } else {
      sorted.sort((a, b) => rankOf(b) - rankOf(a));
    }
    return sorted;
  }, [feed, chip, q]);

  // A new filter or search starts from the first page again.
  useEffect(() => {
    setVisibleCount(40);
  }, [chip, q, feed]);

  return (
    <main className="w-full px-4 md:px-6">
      <div className="sc-page" style={{ maxWidth: 1080 }}>
        <div className="sc-page-head">
          <div>
            <h1 className="sc-page-title">Ideas</h1>
            <p className="sc-page-sub">
              One inbox — everything the app found for you: the morning crawl, Play Store scans,
              news feeds and your own adds. The chips filter it; every card can become a project.
            </p>
          </div>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button
              type="button"
              className="sc-btn"
              onClick={() => setWatchOpen(true)}
              title="Edit the keywords the watchlist auto-scans every morning at 06:51 EAT"
            >
              <span aria-hidden className="material-symbols text-[16px] leading-none">
                visibility
              </span>
              Watchlist
            </button>
            <button
              type="button"
              className="sc-btn"
              onClick={() => setSourcesOpen(true)}
              title="What the app is watching — crawl, Play Store, feeds"
            >
              <span aria-hidden className="material-symbols text-[16px] leading-none">
                radar
              </span>
              Sources
            </button>
            <button type="button" className="sc-btn" onClick={() => setAddOpen(true)}>
              + Add a link
            </button>
            <button
              type="button"
              className="sc-primary"
              onClick={() => void narrowWithAi()}
              disabled={busyKey === "narrow"}
              title="Chat the AI down through these ideas until one fits"
            >
              <ScIcon name="chat" small />
              Narrow with AI
            </button>
          </div>
        </div>

        <form
          className="sc-feed-bar"
          onSubmit={(e) => {
            e.preventDefault();
            void runScan();
          }}
        >
          <div className="sc-feed-search">
            <ScIcon name="search" small className="sc-feed-ico" />
            <input
              className="sc-feed-input"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search every source… or type a keyword and scan the Play Store for it"
              aria-label="Search ideas or Play Store keyword"
              maxLength={80}
            />
          </div>
          <button type="submit" className="sc-probe-btn" disabled={!q.trim() || scanning}>
            <ScIcon name="search" small />
            {scanning ? "Scanning…" : "Scan Play Store"}
          </button>
        </form>

        {scanning ? (
          <p className="sc-scan-status" role="status" aria-live="polite">
            <ScIcon name="refresh" small />
            Scanning &ldquo;{scanKeyword}&rdquo;…{scanElapsed > 0 ? ` ${scanElapsed}s` : ""}
          </p>
        ) : null}
        {scanError ? (
          <p className="sc-scan-error" role="alert">
            {scanError}
          </p>
        ) : null}
        {qTrim && !scanning && !scanDoneForQ ? (
          <p className="sc-pool-note" style={{ margin: "-4px 0 12px" }}>
            Showing matches for &ldquo;{qTrim}&rdquo; across every source — press Scan Play
            Store to search the store for it too.
          </p>
        ) : null}

        <div className="sc-fchips" role="tablist" aria-label="Sources">
          {FEED_CHIPS.map((c) => {
            const n = counts
              ? c.id === "all"
                ? counts.all
                : c.id === "saved"
                  ? counts.saved
                  : counts[c.id]
              : null;
            return (
              <button
                key={c.id}
                type="button"
                role="tab"
                aria-selected={chip === c.id}
                className={`sc-fchip${chip === c.id ? " on" : ""}`}
                onClick={() => setChip(c.id)}
              >
                {c.label}
                <b>{n === null ? "…" : n}</b>
              </button>
            );
          })}
        </div>

        {chip === "playstore" && scans.length > 0 ? (
          <div className="sc-recents">
            <span className="sc-rec-label">Recent scans</span>
            {scans.slice(0, 6).map((s) => (
              <button
                key={s.id}
                type="button"
                className="sc-rec-chip"
                onClick={() => void runScan(s.keyword)}
                disabled={scanning}
                title="Scan this keyword again"
              >
                {s.keyword}{" "}
                <span style={{ color: "#656d7c" }}>
                  · {s.resultsCount} results · {timeAgo(s.createdAt)}
                </span>
              </button>
            ))}
          </div>
        ) : null}

        {loading ? (
          <p className="sc-empty-note">
            {feedSlow
              ? "Still gathering ideas — the server is slow to answer. "
              : "Gathering ideas from every source…"}
            {feedSlow ? (
              <button type="button" className="sc-mini" onClick={() => void loadFeed()}>
                Retry now
              </button>
            ) : null}
          </p>
        ) : feedFailed || !feed || !counts ? (
          <p className="sc-empty-note">
            Couldn&rsquo;t load your ideas.{" "}
            <button type="button" className="sc-mini" onClick={() => void loadFeed()}>
              Retry
            </button>
          </p>
        ) : chipItems.length === 0 ? (
          <p className="sc-empty-note">
            {chip === "saved"
              ? "Nothing saved yet — tap ☆ Save on a Play Store card and it lands here."
              : qTrim
                ? scanDoneForQ
                  ? `No ideas match “${qTrim}” in this view. Try the All chip.`
                  : `No ideas match “${qTrim}” in this view. Try All, or press Scan Play Store to search the store for it.`
                : "Nothing here yet. Type a keyword above to scan the Play Store, or open Sources to see what the app is watching."}
          </p>
        ) : (
          <div className="sc-cards">
            {chipItems.slice(0, visibleCount).map((it, idx) => (
              <IdeaCard
                key={it.id}
                it={it}
                topPick={chip === "playstore" && idx === 0 && !q.trim()}
                busy={busyKey === it.id}
                onPrd={() => void makePrd(it)}
                onInspect={() => router.push(`/hunter/opportunities/${it.refId}`)}
                onSave={() => void toggleSaved(it)}
                onReview={() => router.push(`/engine/${it.refId}`)}
              />
            ))}
            {chipItems.length > visibleCount && (
              <div className="flex items-center justify-between gap-3 rounded-md border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
                <span className="font-mono">
                  Showing {visibleCount} of {chipItems.length} ideas
                </span>
                <button
                  type="button"
                  className="sc-mini"
                  onClick={() => setVisibleCount((c) => c + 40)}
                >
                  Show {Math.min(40, chipItems.length - visibleCount)} more
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      <WatchlistPanel
        open={watchOpen}
        onClose={() => setWatchOpen(false)}
        onSaved={() => void loadFeed()}
      />
      <SourcesPanel
        open={sourcesOpen}
        onClose={() => setSourcesOpen(false)}
        onEditWatchlist={() => {
          setSourcesOpen(false);
          setWatchOpen(true);
        }}
      />
      <AddIdeaPanel
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onAdded={() => {
          setChip("added");
          void loadFeed();
        }}
      />
    </main>
  );
}

