import { NextResponse } from "next/server";
import { requireUser, isAdminUser } from "@/lib/auth";
import { trendsStatus } from "@/lib/engine/trends";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/admin/trends — admin status for the Google Trends source
 * (BUILD-PLAN-CLINE-GOOGLE-TRENDS Task 5): on/off, geos, paused state, last
 * HTTP status and the per-geo cache (last fetch time + item count).
 */
export async function GET(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;
  if (!(await isAdminUser(auth.user.id, auth.user.email))) {
    return NextResponse.json({ error: "Admin access required." }, { status: 403 });
  }
  const status = await trendsStatus();
  return NextResponse.json({ trends: status });
}
