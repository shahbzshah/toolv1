-- Per-document generation state for the Finish-pack runner: survives reloads
-- so a pack resumes where it stopped and failure reasons stay on the card.
CREATE TABLE "DocGeneration" (
    "id" TEXT NOT NULL,
    "ideaId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DocGeneration_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DocGeneration_ideaId_kind_key" ON "DocGeneration"("ideaId", "kind");
CREATE INDEX "DocGeneration_ideaId_status_idx" ON "DocGeneration"("ideaId", "status");

ALTER TABLE "DocGeneration" ADD CONSTRAINT "DocGeneration_ideaId_fkey" FOREIGN KEY ("ideaId") REFERENCES "Idea"("id") ON DELETE CASCADE ON UPDATE CASCADE;
