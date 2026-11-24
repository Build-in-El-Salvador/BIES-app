CREATE TABLE "chat_attachments" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "ownerId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "bytes" BLOB NOT NULL,
  "size" INTEGER NOT NULL,
  "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "chat_attachments_ownerId_idx" ON "chat_attachments"("ownerId");
ALTER TABLE "community_messages" ADD COLUMN "attachmentId" TEXT REFERENCES "chat_attachments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "community_messages_attachmentId_idx" ON "community_messages"("attachmentId");
CREATE TABLE "audio_calls" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "callerId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "calleeId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "offer" TEXT NOT NULL,
  "answer" TEXT,
  "expiresAt" DATETIME NOT NULL
);
CREATE INDEX "audio_calls_callerId_expiresAt_idx" ON "audio_calls"("callerId","expiresAt");
CREATE INDEX "audio_calls_calleeId_expiresAt_idx" ON "audio_calls"("calleeId","expiresAt");
CREATE TABLE "voip_registrations" (
  "token" TEXT NOT NULL PRIMARY KEY,
  "sessionId" TEXT NOT NULL REFERENCES "sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "voip_registrations_sessionId_idx" ON "voip_registrations"("sessionId");

