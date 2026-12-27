/**
 * Stale engine-run policy (cleanup guard, 2026-12-27).
 *
 * A sync that dies mid-flight (client abort, serverless kill, deploy) leaves
 * its `engineSourceRun` row in status "running" forever. Rows older than
 * STALE_RUN_MS are failed by the reaper at the start of the next sync — the
 * row is KEPT (audit trail) with a note saying why it was failed.
 *
 * Pure: the DB work lives in reaper.ts, so the tests can import this.
 */

/** A run still "running" after this long is stale and gets reaped. */
export const STALE_RUN_MS = 15 * 60 * 1000;

/** Note written on a reaped run (same wording style as the manual cleanup). */
export const STALE_RUN_NOTE =
  "Run left \"running\" over 15 minutes — marked failed by the stale-run reaper; superseded by the next sync.";

/** True when a row is still "running" and started more than `staleMs` ago. */
export function isStaleRunningRun(
  run: { status?: string | null; startedAt?: Date | string | null } | null | undefined,
  now: number = Date.now(),
  staleMs: number = STALE_RUN_MS
): boolean {
  if (!run || run.status !== "running") return false;
  const started =
    run.startedAt instanceof Date
      ? run.startedAt.getTime()
      : Date.parse(String(run.startedAt ?? ""));
  if (!Number.isFinite(started)) return false;
  return now - started > staleMs;
}
