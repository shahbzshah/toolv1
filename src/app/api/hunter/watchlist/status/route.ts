import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { readWatchlistRuns } from "@/lib/hunter/watchlist-runs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/hunter/watchlist/status — last automatic scan result + the
 * recent run history (newest first; the cron calls the watchlist in
 * batches, so one run entry per batch).
 * Thin wrapper so the dashboard doesn't need to parse the collection route.
 * Auth-required; returns { ok: true, lastRun, runs }.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const runs = await readWatchlistRuns();
  return NextResponse.json({ ok: true, lastRun: runs[0] ?? null, runs });
}
