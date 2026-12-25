-- Remember the GitHub repo each project was exported to (Build Progress reads
-- it with the owner's GitHub token).
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "repoFullName" TEXT;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "repoUrl" TEXT;
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "repoPushedAt" TIMESTAMP(3);
