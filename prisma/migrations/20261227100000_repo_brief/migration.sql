-- Imported-repo analysis brief (repo-import Task 3): bounded JSON snapshot of
-- what exists in the repo, stored on the project.
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "importBrief" TEXT;
