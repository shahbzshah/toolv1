import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { crawlerList, digestFileInfos, readDigest, readSeen } from "@/lib/scout/files";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/scout/digests?file= — the shared daily digest (same for everyone
 * signed in) plus the crawler cards. Reads the crawler's files on this PC.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  try {
    const params = new URL(req.url).searchParams;
    const files = digestFileInfos(40);
    const wanted = params.get("file");
    const pick = wanted && files.some((f) => f.file === wanted) ? wanted : files[0]?.file;
    let selected = null;
    if (pick) {
      try {
        selected = readDigest(pick);
      } catch {
        selected = null;
      }
    }
    const seen = readSeen();
    const runs = Array.isArray(seen.runs) ? seen.runs : [];
    const lastRun = runs[runs.length - 1] || null;
    return NextResponse.json({
      files,
      selected,
      crawlers: crawlerList(),
      lastRunAt: lastRun?.at ?? null,
      hasData: Boolean(selected),
    });
  } catch (err) {
    console.error("scout digests read failed:", err);
    return NextResponse.json({ error: "Could not read the crawler digests." }, { status: 500 });
  }
}
