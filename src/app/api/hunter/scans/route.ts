import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { requireUser } from "@/lib/auth";
import { sweepStaleJobs } from "@/lib/scan-jobs";
import { scanKeyword } from "@/lib/hunter/scraper";
import { rankScan, persistScanResults } from "@/lib/hunter/persistScan";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Scans fetch up to 20 app detail pages in bounded parallel; give the
// function the full window so it isn't killed mid-scan.
export const maxDuration = 300;

// During `next build`, Next.js may statically evaluate this route; Neon is
// suspended then, so skip DB access while building and return an empty list.
const IS_BUILD = process.env.NEXT_PHASE === "phase-production-build";

function serializeOpportunity(o: any) {
  return {
    ...o,
    installsMin: o.installsMin?.toString() ?? null,
    reviewsCount: o.reviewsCount?.toString() ?? null,
  };
}

/** True when `err` is Prisma's unique-constraint violation (P2002). */
function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

/**
 * POST /api/hunter/scans — run a Play Store opportunity scan.
 * Body: { keyword: string, maxApps?: number }
 * Runs synchronously; a scan is search + up to 20 detail pages in bounded
 * parallel + one (cached) category chart + batched writes.
 */
export async function POST(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const { user } = auth;

  const { keyword, maxApps = 20 } = await req.json().catch(() => ({}));
  if (!keyword || typeof keyword !== "string" || !keyword.trim()) {
    return NextResponse.json({ error: "Missing keyword." }, { status: 400 });
  }
  const kw = keyword.trim();

  // Clean up jobs left "running" by crashed/timed-out scans before starting.
  try {
    await sweepStaleJobs();
  } catch (err) {
    console.warn("sweepStaleJobs failed:", err);
  }

  // Fast pre-check for a friendly message. The real guard is the partial
  // unique index (one running job per user+keyword, see the scan-speed
  // migration), which makes the create below atomic — two racing requests
  // cannot both start the same scan.
  const existing = await prisma.scanJob.findFirst({
    where: { userId: user.id, keyword: kw, status: "running" },
    select: { id: true },
  });
  if (existing) {
    return NextResponse.json(
      { error: "A scan for this keyword is already running.", scan: { id: existing.id } },
      { status: 409 }
    );
  }

  let job: { id: string };
  try {
    job = await prisma.scanJob.create({
      data: { keyword: kw, status: "running", startedAt: new Date(), userId: user.id },
      select: { id: true },
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      const running = await prisma.scanJob.findFirst({
        where: { userId: user.id, keyword: kw, status: "running" },
        select: { id: true },
      });
      return NextResponse.json(
        { error: "A scan for this keyword is already running.", scan: { id: running?.id } },
        { status: 409 }
      );
    }
    throw err;
  }

  try {
    const details = await scanKeyword(kw, 30, Math.min(maxApps, 20));
    // Composite ranking (wedge + velocity + monetisation + freshness).
    // Reads snapshot history from BEFORE today; today's snapshot is
    // recorded after the opportunities are persisted, inside the shared
    // persist step below.
    const ranked = await rankScan(kw, details);

    // Shared with the watchlist cron (hunter/persistScan): dedupes by appId,
    // updates existing rows in place (bookmark preserved), records today's
    // snapshot + score history, batched. An empty ranked list is a valid
    // completed scan with 0 results.
    await persistScanResults(job.id, user.id, kw, ranked);

    const done = await prisma.scanJob.update({
      where: { id: job.id },
      data: { status: "completed", resultsCount: ranked.length, finishedAt: new Date() },
      include: { opportunities: { orderBy: { score: "desc" } } },
    });

    return NextResponse.json({
      scan: {
        id: done.id,
        keyword: done.keyword,
        status: done.status,
        resultsCount: done.resultsCount,
      },
      opportunities: done.opportunities.map(serializeOpportunity),
    });
  } catch (err) {
    await prisma.scanJob.update({
      where: { id: job.id },
      data: {
        status: "failed",
        error: err instanceof Error ? err.message : "Scan failed",
        finishedAt: new Date(),
      },
    });
    return NextResponse.json({ error: "Scan failed." }, { status: 500 });
  }
}

/** GET /api/hunter/scans — the signed-in user's recent scan jobs. */
export async function GET(req: Request) {
  if (IS_BUILD) {
    return NextResponse.json({ scans: [], building: true });
  }
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;
  const { user } = auth;

  const scans = await prisma.scanJob.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  // Dedupe by keyword — show each keyword once (most recent first).
  // Repeated scans of the same keyword (manual re-runs, watchlist cron)
  // otherwise flood the recent-scans row with identical chips.
  const seen = new Set<string>();
  const unique = scans.filter((s) => {
    const key = s.keyword.toLowerCase().trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return NextResponse.json({ scans: unique.slice(0, 20) });
}
