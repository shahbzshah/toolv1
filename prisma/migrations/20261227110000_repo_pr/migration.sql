-- PR export for imported repos (repo-import Task 5): remember the last pull
-- request opened for the project (docs + redevelop plan).
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "lastPrUrl" TEXT;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "lastPrNumber" INTEGER;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "lastPrBranch" TEXT;
