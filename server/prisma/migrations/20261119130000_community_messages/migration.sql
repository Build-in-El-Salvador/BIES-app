CREATE TABLE "community_messages" (
    "id" TEXT NOT NULL PRIMARY KEY, "channel" TEXT NOT NULL, "author" TEXT NOT NULL,
    "recipient" TEXT, "parent" TEXT, "envelope" TEXT NOT NULL, "senderCopy" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "community_messages_channel_createdAt_idx" ON "community_messages"("channel","createdAt");
CREATE INDEX "community_messages_recipient_createdAt_idx" ON "community_messages"("recipient","createdAt");
CREATE INDEX "community_messages_author_createdAt_idx" ON "community_messages"("author","createdAt");
