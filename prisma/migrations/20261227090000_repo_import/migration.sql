-- Import existing GitHub repos (repo-import Task 2): mark a Project as
-- imported and remember the repo's default branch (the PR base).
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "importedAt" TIMESTAMP(3);
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "defaultBranch" TEXT;
