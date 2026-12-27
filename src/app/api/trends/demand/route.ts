import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { lookupTrendDemand } from "@/lib/engine/trend-demand";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/trends/demand?q=keyword — Refine's "Check demand".
 * Cached Trends lookup for the typed keyword: real stored numbers only, with
 * honest "no data / paused / off" states. Never invents a percentage.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req, { allowBypass: false });
  if ("response" in auth) return auth.response;

  const q = (new URL(req.url).searchParams.get("q") ?? "").trim();
  if (!q) {
    return NextResponse.json({ error: "Missing q." }, { status: 400 });
  }
  try {
    const demand = await lookupTrendDemand(auth.user.id, q);
    return NextResponse.json({ demand });
  } catch (err) {
    console.error(
      "[trends/demand] lookup failed:",
      err instanceof Error ? err.message.slice(0, 160) : err
    );
    return NextResponse.json(
      {
        demand: {
          query: q,
          found: false,
          status: "no-data",
          fact: null,
          note: "Couldn't check demand right now — try again shortly.",
          related: [],
          exploreUrl: "",
        },
      },
      { status: 200 }
    );
  }
}
