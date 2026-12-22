import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { listModels } from "@/lib/scout/providers";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/scout/models — each configured provider's chat models (probed once
 * per 5 min, cached server-side) plus the default pick. ?fresh=1 re-probes.
 * Only model ids and status notes reach the browser — never keys.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const fresh = new URL(req.url).searchParams.get("fresh") === "1";
  try {
    const data = await listModels(auth.user.id, { fresh });
    return NextResponse.json(data);
  } catch (err) {
    console.error("scout models failed:", err);
    return NextResponse.json({ error: "Could not list models." }, { status: 500 });
  }
}
