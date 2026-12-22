-- Scan-speed + duplicate-scan guards.
--
-- 1. Composite index for per-user keyword lookups (watchlist "scanned in the
--    last 20 h" check, opportunity dedupe lookups, recent-scan lists).
-- 2. Partial unique index: at most one RUNNING ScanJob per (userId, keyword).
--    Closes the check-then-create race between the manual scan route and the
--    watchlist cron (and between two racing manual scans): the second create
--    fails with a unique violation instead of double-scanning Play.
--    Pre-existing duplicate running jobs are settled first (newest wins).

CREATE INDEX IF NOT EXISTS "ScanJob_userId_keyword_createdAt_idx"
  ON "ScanJob"("userId", "keyword", "createdAt");

UPDATE "ScanJob" a
SET status = 'failed',
    error = 'Superseded duplicate running job',
    "finishedAt" = NOW(),
    "updatedAt" = NOW()
WHERE a.status = 'running'
  AND a."userId" IS NOT NULL
  AND EXISTS (
    SELECT 1 FROM "ScanJob" b
    WHERE b.status = 'running'
      AND b."userId" = a."userId"
      AND b.keyword = a.keyword
      AND (b."createdAt" > a."createdAt" OR (b."createdAt" = a."createdAt" AND b.id > a.id))
  );

CREATE UNIQUE INDEX IF NOT EXISTS "ScanJob_running_user_keyword_key"
  ON "ScanJob"("userId", "keyword")
  WHERE status = 'running';
