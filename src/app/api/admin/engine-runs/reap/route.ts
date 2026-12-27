import { NextResponse } from "next/server";
import { requireUser, isAdminUser } from "@/lib/auth";
import {
  STALE_RUN_MS,
  STALE_RUN_NOTE,
  listStuckEngineRuns,
  reapStaleEngineRuns,
} from "@/lib/engine/reaper";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Admin-only guard (401 signed out, 403 not admin). */
async function requireAdmin(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return { response: auth.response };
  if (!(await isAdminUser(auth.user.id, auth.user.email))) {
    return { response: NextResponse.json({ error: "Admin access required." }, { status: 403 }) };
  }
  return { auth };
}

/**
 * GET /api/admin/engine-runs/reap — read-only report of `engineSourceRun`
 * rows still in status "running" that started more than 15 minutes ago (stuck
 * runs), across all users. Nothing is modified.
 */
export async function GET(req: Request) {
  const g = await requireAdmin(req);
  if (g.response) return g.response;
  const stuck = await listStuckEngineRuns();
  return NextResponse.json({
    thresholdMs: STALE_RUN_MS,
    note: STALE_RUN_NOTE,
    stuckCount: stuck.length,
    stuck,
  });
}

/**
 * POST /api/admin/engine-runs/reap — fail every stuck run (status "running",
 * older than 15 min) right now instead of waiting for the next sync. Rows are
 * KEPT (audit trail): status → "error", error → the note, finishedAt → now.
 * Optional body: { note? } to override the default note.
 */
export async function POST(req: Request) {
  const g = await requireAdmin(req);
  if (g.response) return g.response;

  const body = (await req.json().catch(() => ({}))) as { note?: unknown };
  const note =
    typeof body.note === "string" && body.note.trim() ? body.note.trim().slice(0, 300) : undefined;

  const result = await reapStaleEngineRuns({ note });
  return NextResponse.json({ ok: true, ...result });
}
