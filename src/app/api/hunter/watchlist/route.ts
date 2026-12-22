import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { scanKeyword } from "@/lib/hunter/scraper";
import { rankScan, persistScanResults } from "@/lib/hunter/persistScan";
import { loadWatchlistKeywords } from "@/lib/hunter/watchlist-keywords";
import {
  readWatchlistRuns,
  recordWatchlistRun,
} from "@/lib/hunter/watchlist-runs";
import { requireUser } from "@/lib/auth";
import { sweepStaleJobs } from "@/lib/scan-jobs";
import { verifyCronAuth } from "@/lib/cron-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

// One invocation scans at most PAIR_CONCURRENCY (user × keyword) pairs at a
// time and stops starting new pairs once TIME_BUDGET_MS has elapsed, so it
// always returns a response (listing the leftover `pending` keywords)
// instead of being killed at the 300s function limit.
const PAIR_CONCURRENCY = 2;
const TIME_BUDGET_MS = 220 * 1000;

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

/**
 * POST /api/hunter/watchlist — run the daily automatic watchlist scans.
 * Runs one scan per seed keyword for every user, skipping keywords already
 * scanned in the last 20 hours. Keywords are user-editable in Settings /
 * the Hunter dashboard and fall back to the hardcoded defaults.
 * Optional body { keywords: [...] } filters to a batch (the daily cron calls
 * the endpoint in batches of 2 keywords).
 */
export async function POST(req: Request) {
  // Read the raw body once: it feeds both the signature check (body-bound
  // format hashes the exact bytes) and the keyword parsing below.
  const rawBody = await req.text();

  if (!(await verifyCronAuth(req, rawBody))) {
    await recordWatchlistRun({
      ok: false,
      at: new Date().toISOString(),
      error: "Unauthorized",
    });
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  await sweepStaleJobs();

  const users = await prisma.user.findMany({ select: { id: true } });
  if (!users.length) {
    await recordWatchlistRun({
      ok: true,
      at: new Date().toISOString(),
      scanned: 0,
      keywords: [],
    });
    return NextResponse.json({ ok: true, scanned: 0, note: "no users yet" });
  }

  // Effective keywords: custom setting if the user edited it, else defaults.
  const effectiveKeywords = await loadWatchlistKeywords();

  // Optional body { keywords: [...] } to scan only a batch — the daily cron
  // calls the endpoint in batches so no single invocation exceeds the
  // function time limit. The batch filters against the effective list.
  let keywords = effectiveKeywords;
  const trimmed = rawBody.trim();
  if (trimmed) {
    try {
      const body = JSON.parse(trimmed);
      if (Array.isArray(body?.keywords) && body.keywords.length > 0) {
        const wanted = new Set(body.keywords.map((k: unknown) => String(k)));
        keywords = effectiveKeywords.filter((k) => wanted.has(k));
        if (!keywords.length) {
          await recordWatchlistRun({
            ok: false,
            at: new Date().toISOString(),
            error: "No matching keywords",
          });
          return NextResponse.json({ error: "No matching keywords." }, { status: 400 });
        }
      }
    } catch {
      // no body — scan all
    }
  }

  const since = new Date(Date.now() - 20 * 3600 * 1000);
  const startedAt = Date.now();
  const errors: string[] = [];
  const pending = new Set<string>();
  let scanned = 0;

  // Every (user, keyword) pair is independent — the pool below runs a
  // couple at a time, each scan being ~5s now.
  const pairs: { userId: string; keyword: string }[] = [];
  for (const user of users) {
    for (const keyword of keywords) pairs.push({ userId: user.id, keyword });
  }

  async function scanPair(userId: string, keyword: string): Promise<void> {
    const recent = await prisma.scanJob.findFirst({
      where: { userId, keyword, createdAt: { gte: since } },
      select: { id: true },
    });
    if (recent) return;

    let job: { id: string };
    try {
      job = await prisma.scanJob.create({
        data: { keyword, status: "running", startedAt: new Date(), userId },
        select: { id: true },
      });
    } catch (err) {
      // A manual scan or sibling batch already owns this pair — the partial
      // unique index (one running job per user+keyword) makes the claim
      // atomic. Skip instead of double-scanning.
      if (isUniqueViolation(err)) return;
      throw err;
    }

    try {
      const details = await scanKeyword(keyword, 30, 20);
      const ranked = await rankScan(keyword, details);
      // Shared persist with the manual scan route: dedupe, update in place,
      // snapshots + score history, batched.
      await persistScanResults(job.id, userId, keyword, ranked);
      await prisma.scanJob.update({
        where: { id: job.id },
        data: {
          status: "completed",
          resultsCount: ranked.length,
          finishedAt: new Date(),
        },
      });
      scanned++;
    } catch (err) {
      await prisma.scanJob.update({
        where: { id: job.id },
        data: {
          status: "failed",
          error: err instanceof Error ? err.message : "Scan failed",
          finishedAt: new Date(),
        },
      });
      errors.push(`${keyword}: ${err instanceof Error ? err.message : "failed"}`);
    }
  }

  // Worker pool: bounded concurrency + a wall-clock budget. When the budget
  // runs out the remaining pairs are reported as `pending` (the caller can
  // retry them later) instead of the function being killed mid-scan.
  let cursor = 0;
  async function worker(): Promise<void> {
    for (;;) {
      if (Date.now() - startedAt > TIME_BUDGET_MS && cursor < pairs.length) {
        pending.add(pairs[cursor++].keyword);
        continue;
      }
      const idx = cursor++;
      if (idx >= pairs.length) return;
      const pair = pairs[idx];
      try {
        await scanPair(pair.userId, pair.keyword);
      } catch (err) {
        errors.push(`${pair.keyword}: ${err instanceof Error ? err.message : "failed"}`);
      }
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(PAIR_CONCURRENCY, pairs.length) }, () => worker())
  );

  const ok = errors.length === 0;
  const pendingList = [...pending];
  await recordWatchlistRun({
    ok,
    at: new Date().toISOString(),
    ...(ok ? {} : { error: errors[0] }),
    scanned,
    keywords,
    ...(pendingList.length ? { pending: pendingList } : {}),
  });
  return NextResponse.json({
    ok,
    scanned,
    errors: errors.slice(0, 10),
    ...(pendingList.length ? { pending: pendingList } : {}),
  });
}

/**
 * GET /api/hunter/watchlist — the recent watchlist run history (newest
 * first). Signed-in users only; lastRun is null if none recorded.
 */
export async function GET(req: Request) {
  const auth = await requireUser(req);
  if ("response" in auth) return auth.response;

  const runs = await readWatchlistRuns();
  return NextResponse.json({ ok: true, lastRun: runs[0] ?? null, runs });
}
