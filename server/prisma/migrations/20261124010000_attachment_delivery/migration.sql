-- Give existing files a full pickup window starting at upgrade.
ALTER TABLE "chat_attachments" ADD COLUMN "expiresAt" DATETIME;
UPDATE "chat_attachments" SET "expiresAt" = (CAST(strftime('%s','now') AS INTEGER) + 30 * 86400) * 1000;
ALTER TABLE "chat_attachments" ADD COLUMN "spoolKey" TEXT;
CREATE UNIQUE INDEX "chat_attachments_spoolKey_key" ON "chat_attachments"("spoolKey");
CREATE INDEX "chat_attachments_expiresAt_idx" ON "chat_attachments"("expiresAt");
ALTER TABLE "community_messages" ADD COLUMN "attachmentSavedAt" DATETIME;
