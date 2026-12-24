-- Persist the last design review per version (Synthesis Scorecard survives
-- reloads) and record which Stitch key created a linked project.
ALTER TABLE "Project" ADD COLUMN IF NOT EXISTS "designReviewAi" TEXT;
ALTER TABLE "StitchPrompt" ADD COLUMN IF NOT EXISTS "keySource" TEXT;
