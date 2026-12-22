-- Idea Room phase 1: agent-panel reviews of one opportunity (cached JSON).

CREATE TABLE "OpportunityReview" (
  "id" TEXT NOT NULL,
  "opportunityId" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "OpportunityReview_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "OpportunityReview_opportunityId_createdAt_idx" ON "OpportunityReview"("opportunityId", "createdAt");

ALTER TABLE "OpportunityReview" ADD CONSTRAINT "OpportunityReview_opportunityId_fkey" FOREIGN KEY ("opportunityId") REFERENCES "Opportunity"("id") ON DELETE CASCADE ON UPDATE CASCADE;
