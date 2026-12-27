import { prisma } from "@/lib/db";
import { STALE_RUN_MS, STALE_RUN_NOTE } from "./reaper-policy.ts";

export { STALE_RUN_MS, STALE_RUN_NOTE, isStaleRunningRun } from "./reaper-policy.ts";

export type ReapResult = {
  /** Rows actually flipped from "running" to "error". */
  reaped: number;
  /** Their ids — the rows are kept (audit trail), never deleted. */
  ids: string[];
  /** Rows still stuck "running" older than the threshold after this pass (-1 = query failed). */
  stuckRemaining: number;
};

/**
 * Fail any `engineSourceRun` still in status "running" that started more than
 * `staleMs` ago (default 15 min). Called at the start of every sync and by the
 * admin endpoint; never deletes rows and never throws (fail-soft — a reaper
 * problem must not break a sync).
 *
 * Scoped to one user when `userId` is given (the per-user sync path), or
 * across all users from the admin path.
 */
export async function reapStaleEngineRuns(
  opts: { userId?: string; note?: string; now?: Date; staleMs?: number } = {}
): Promise<ReapResult> {
  const now = opts.now ?? new Date();
  const staleMs = opts.staleMs ?? STALE_RUN_MS;
  const cutoff = new Date(now.getTime() - staleMs);
  const note = String(opts.note ?? STALE_RUN_NOTE).slice(0, 300);
  const scope = {
    status: "running",
    startedAt: { lt: cutoff },
    ...(opts.userId ? { userId: opts.userId } : {}),
  };

  try {
    const stale = await prisma.engineSourceRun.findMany({
      where: scope,
      select: { id: true },
      take: 500,
    });
    const ids = stale.map((r) => r.id);
    let reaped = 0;
    if (ids.length > 0) {
      const res = await prisma.engineSourceRun.updateMany({
        where: { id: { in: ids }, status: "running" },
        data: { status: "error", error: note, finishedAt: now },
      });
      reaped = res.count;
    }
    const stuckRemaining = await prisma.engineSourceRun.count({
      where: { status: "running", startedAt: { lt: cutoff } },
    });
    return { reaped, ids, stuckRemaining };
  } catch (err) {
    console.warn(
      "[engine] stale-run reaper failed:",
      err instanceof Error ? err.message.slice(0, 160) : err
    );
    return { reaped: 0, ids: [], stuckRemaining: -1 };
  }
}

/** Read-only report of runs stuck "running" older than the threshold (admin UI/diagnostics). */
export async function listStuckEngineRuns(
  opts: { now?: Date; staleMs?: number } = {}
): Promise<
  Array<{ id: string; userId: string; sourceKey: string; startedAt: string; ageMinutes: number }>
> {
  const now = opts.now ?? new Date();
  const cutoff = new Date(now.getTime() - (opts.staleMs ?? STALE_RUN_MS));
  try {
    const rows = await prisma.engineSourceRun.findMany({
      where: { status: "running", startedAt: { lt: cutoff } },
      orderBy: { startedAt: "asc" },
      take: 100,
      select: { id: true, userId: true, sourceKey: true, startedAt: true },
    });
    return rows.map((r) => ({
      id: r.id,
      userId: r.userId,
      sourceKey: r.sourceKey,
      startedAt: r.startedAt.toISOString(),
      ageMinutes: Math.round((now.getTime() - r.startedAt.getTime()) / 60_000),
    }));
  } catch {
    return [];
  }
}
