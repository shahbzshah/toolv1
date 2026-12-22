import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { getEvidencePacketDetailed } from "@/lib/hunter/evidence";

/**
 * GET /api/hunter/opportunities/[id]/evidence — the computed evidence
 * packet for one opportunity (wedge audit, velocity, review themes with
 * code-verified quotes, monetisation strip, freshness, trend slope, range
 * estimate, composite score, cross-check links).
 *
 * The packet is cached for 7 days; ?refresh=1 rebuilds it. Building runs
 * Play fetches (details + reviews, capped) and can take ~10–30s, so the
 * detail page loads the opportunity first and fetches this second.
 * Never throws: a failed build returns { evidence: null, note } and the
 * page degrades to scan-time data.
 */
export async function GET(
  req: Request,
  { params }: { params: { id: string } }
) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const opp = await prisma.opportunity.findFirst({
    where: { id: params.id, scanJob: { userId: auth.user.id } },
    select: { id: true },
  });
  if (!opp) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  const url = new URL(req.url);
  const { packet, error } = await getEvidencePacketDetailed(opp.id, {
    force: url.searchParams.get("refresh") === "1",
  });
  if (!packet) {
    // Surface WHY the panel is empty — a failed build (recorded in the
    // cache row) is no longer indistinguishable from "no evidence".
    return NextResponse.json({
      evidence: null,
      stale: true,
      error: error ?? "Evidence build failed",
      note:
        "Evidence could not be built right now — Play data was unreachable. Scan-time scores still apply." +
        (error ? ` (${String(error).slice(0, 200)})` : ""),
    });
  }
  return NextResponse.json({ evidence: packet });
}
