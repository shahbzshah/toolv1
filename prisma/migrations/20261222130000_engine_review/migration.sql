-- Idea Room phase 2: agent-panel reviews of Idea Engine items (cached JSON).

CREATE TABLE "EngineReview" (
  "id" TEXT NOT NULL,
  "itemId" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "EngineReview_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EngineReview_itemId_createdAt_idx" ON "EngineReview"("itemId", "createdAt");

ALTER TABLE "EngineReview" ADD CONSTRAINT "EngineReview_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "EngineItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;
