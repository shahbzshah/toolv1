/**
 * Watchlist run history (WATCHLIST_LAST_RUN setting).
 *
 * The daily cron calls the watchlist endpoint in batches, so a single
 * "last run" slot was overwritten by every batch — a failure in batch 1 of 3
 * read as "ok" once batch 3 succeeded. The setting now stores a capped list
 * of run entries (newest first), and reads tolerate the legacy single-object
 * shape so existing rows keep working.
 */

import { getSetting, setSetting } from "@/lib/settings";

export interface WatchlistRun {
  ok: boolean;
  at: string;
  error?: string;
  scanned?: number;
  keywords?: string[];
  pending?: string[];
}

export const WATCHLIST_LAST_RUN_KEY = "WATCHLIST_LAST_RUN";
const MAX_RUNS = 10;

/** Read the stored run history, newest first (legacy single object → [it]). */
export async function readWatchlistRuns(): Promise<WatchlistRun[]> {
  const raw = await getSetting(WATCHLIST_LAST_RUN_KEY);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed?.runs)) return parsed.runs as WatchlistRun[];
    if (parsed && typeof parsed === "object" && typeof parsed.at === "string") {
      return [parsed as WatchlistRun];
    }
  } catch {
    /* corrupt value — start a fresh history */
  }
  return [];
}

/** Append a run entry to the capped history (newest first). */
export async function recordWatchlistRun(entry: WatchlistRun): Promise<void> {
  try {
    const runs = await readWatchlistRuns();
    const next = [entry, ...runs].slice(0, MAX_RUNS);
    await setSetting(WATCHLIST_LAST_RUN_KEY, JSON.stringify({ runs: next }));
  } catch (err) {
    // Run logging must never take down the scan itself.
    console.error(
      "[watchlist] recordWatchlistRun failed:",
      err instanceof Error ? err.message : err
    );
  }
}
