-- Scout rooms: private per-user idea-chat rooms + messages (the crawler chat
-- blended into The-Tool). Rooms are scoped by userId; nothing is shared.

CREATE TABLE "ScoutRoom" (
  "id" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "scope" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "model" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ScoutRoom_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ScoutRoom_userId_updatedAt_idx" ON "ScoutRoom"("userId", "updatedAt");

CREATE TABLE "ScoutMessage" (
  "id" TEXT NOT NULL,
  "roomId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "content" TEXT NOT NULL,
  "meta" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ScoutMessage_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "ScoutMessage_roomId_createdAt_idx" ON "ScoutMessage"("roomId", "createdAt");

ALTER TABLE "ScoutRoom" ADD CONSTRAINT "ScoutRoom_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ScoutMessage" ADD CONSTRAINT "ScoutMessage_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "ScoutRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;
