import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

/**
 * Durable per-IP rate limiting (security list B1).
 *
 * The old limiter was an in-memory Map in edge middleware: it reset on every
 * cold start and was not shared across serverless instances. This one keeps
 * fixed-window buckets in Postgres (RateLimitBucket) and is called from Node
 * route handlers — Prisma cannot run in the edge runtime.
 *
 * Rules mirror the previous middleware buckets, plus the expensive AI/upload
 * routes that were missing. Auth routes call enforceRateLimit explicitly;
 * every route using requireUser() gets it automatically for matched paths.
 */

export type RateLimitRule = {
  key: string;
  max: number;
  windowMs: number;
  retryAfterSec?: number;
};

const MINUTE = 60_000;
const AUTH_RULE: RateLimitRule = { key: "auth", max: 5, windowMs: MINUTE };
const SIGNUP_RULE: RateLimitRule = {
  key: "signup",
  max: 5,
  windowMs: 15 * MINUTE,
  retryAfterSec: (15 * MINUTE) / 1000,
};
const AI_RULE: RateLimitRule = { key: "ai", max: 30, windowMs: MINUTE };
const BUILD_PROGRESS_RULE: RateLimitRule = {
  key: "github-build-progress",
  max: 30,
  windowMs: MINUTE,
};
// Repo import (list, import, analysis, PR export) — every one of these calls
// GitHub with the user's own token, so it shares one bucket.
const GITHUB_REPOS_RULE: RateLimitRule = {
  key: "github-repos",
  max: 30,
  windowMs: MINUTE,
};

/** Expensive / abuse-prone endpoints behind the AI budget bucket. */
const AI_RATE_LIMITED = [
  "/api/docs/generate",
  "/api/docs/align",
  "/api/ideas",
  "/api/refine",
  "/api/hunter/scans",
  "/api/stitch-review",
  "/api/stitch-prompt",
  "/api/stitch/generate",
  "/api/stitch/import",
  "/api/uploads",
  "/api/design/analyze-coverage",
  "/api/engine/sync",
];

const AUTH_PATHS = [
  "/api/auth/login",
  "/api/auth/forgot-password",
  "/api/auth/reset-password",
  "/api/auth/change-password",
  "/api/auth/verify-email",
  "/api/auth/verify-email/send",
  "/api/auth/logout-all",
  "/api/me",
  "/api/me/email/change",
  "/api/me/email/verify",
  "/api/me/export",
  "/api/admin/test-email",
];

export function rateLimitRuleForPath(pathname: string): RateLimitRule | null {
  if (pathname === "/api/auth/register") return SIGNUP_RULE;
  if (AUTH_PATHS.includes(pathname)) return AUTH_RULE;
  // Build Progress calls GitHub server-side — limit it even though the card
  // only reads our cached endpoint (never GitHub directly from the client).
  if (/^\/api\/projects\/[^/]+\/build-progress$/.test(pathname)) {
    return BUILD_PROGRESS_RULE;
  }
  // My Repos + repo import (list, import, analysis, PR export).
  if (/^\/api\/github\/repos(\/|$)/.test(pathname)) {
    return GITHUB_REPOS_RULE;
  }
  // Google Trends keyword lookup (Refine "Check demand").
  if (pathname === "/api/trends/demand") {
    return { key: "trends-demand", max: 30, windowMs: MINUTE };
  }
  const ai = AI_RATE_LIMITED.some(
    (p) => pathname === p || pathname.startsWith(p + "/")
  );
  if (ai) return AI_RULE;
  return null;
}

/**
 * Client IP. On Vercel the platform sets `x-vercel-forwarded-for` / `x-real-ip`
 * (overwriting client-supplied values); prefer those and only fall back to
 * `x-forwarded-for` in local/other environments.
 */
export function clientIp(req: Request): string {
  const platform = req.headers.get("x-vercel-forwarded-for") || req.headers.get("x-real-ip");
  const raw = platform || req.headers.get("x-forwarded-for") || "";
  const first = raw.split(",")[0]?.trim();
  return first || "unknown";
}

async function hitRateLimit(
  key: string,
  max: number,
  windowMs: number,
  now: Date
): Promise<{ limited: boolean; resetAt: Date }> {
  const freshResetAt = new Date(now.getTime() + windowMs);
  // Single atomic upsert+increment so concurrent serverless requests agree.
  const rows = await prisma.$queryRaw<Array<{ count: number; resetAt: Date }>>`
    INSERT INTO "RateLimitBucket" ("key", "count", "resetAt", "updatedAt")
    VALUES (${key}, 1, ${freshResetAt}, ${now})
    ON CONFLICT ("key") DO UPDATE SET
      "count" = CASE
        WHEN "RateLimitBucket"."resetAt" <= ${now} THEN 1
        ELSE "RateLimitBucket"."count" + 1
      END,
      "resetAt" = CASE
        WHEN "RateLimitBucket"."resetAt" <= ${now} THEN EXCLUDED."resetAt"
        ELSE "RateLimitBucket"."resetAt"
      END,
      "updatedAt" = ${now}
    RETURNING "count", "resetAt"
  `;
  const row = rows[0];
  if (!row) return { limited: false, resetAt: freshResetAt };
  return { limited: Number(row.count) > max, resetAt: row.resetAt };
}

/**
 * Check the rule for `pathname` (default: request path) and return a 429
 * response when the caller is over the limit, or null when allowed.
 *
 * Fails open on database errors: a Neon blip should not take down login and
 * the whole API.
 */
export async function enforceRateLimit(
  req: Request,
  pathname?: string
): Promise<NextResponse | null> {
  let path = pathname;
  if (!path) {
    try {
      path = new URL(req.url).pathname;
    } catch {
      return null;
    }
  }
  const rule = rateLimitRuleForPath(path);
  if (!rule) return null;

  const now = new Date();
  const key = `${rule.key}:${clientIp(req)}`;
  try {
    const { limited, resetAt } = await hitRateLimit(key, rule.max, rule.windowMs, now);

    // Occasional cleanup so the table does not grow forever.
    if (Math.random() < 0.01) {
      prisma.rateLimitBucket
        .deleteMany({ where: { resetAt: { lt: new Date(now.getTime() - 24 * 60 * MINUTE) } } })
        .catch(() => {});
    }

    if (!limited) return null;
    const retryAfter =
      rule.retryAfterSec ??
      Math.max(1, Math.ceil((resetAt.getTime() - now.getTime()) / 1000));
    return NextResponse.json(
      { error: "Too many requests — please wait and try again." },
      { status: 429, headers: { "Retry-After": String(retryAfter) } }
    );
  } catch (err) {
    console.error("[rate-limit] check failed (failing open):", err);
    return null;
  }
}
