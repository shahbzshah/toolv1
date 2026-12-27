import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { trendsStatus } from "@/lib/engine/trends";
import { trendSourceNotice } from "@/lib/engine/trends-parse";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/engine/trends/status — the Sources panel's honest status line for
 * the Google Trends source: on / off (kill switch) / paused (rate limit or
 * repeated failures) + when it resumes. Never exposes any token or key.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  try {
    const status = await trendsStatus();
    return NextResponse.json({
      enabled: status.enabled,
      paused: status.paused,
      pausedUntil: status.pausedUntil,
      reason: status.reason,
      geos: status.geos,
      lastStatus: status.lastStatus,
      notice: trendSourceNotice(status),
    });
  } catch {
    return NextResponse.json({
      enabled: true,
      paused: false,
      pausedUntil: null,
      reason: null,
      geos: ["KE", "US"],
      lastStatus: null,
      notice: "",
    });
  }
}
