-- Staff → Buildy, the team's tools (2026-12-08):
-- approving or inviting without a WhatsApp message (sent from the phone instead),
-- reminders for an interview that stalled, the group introduction the team edits
-- and Buildy posts when they join, alerts to another admin, and archiving.
ALTER TABLE explorer_applications ADD COLUMN decided_quietly BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE explorer_applications ADD COLUMN invited_quietly BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE explorer_applications ADD COLUMN reminders INTEGER NOT NULL DEFAULT 0;
ALTER TABLE explorer_applications ADD COLUMN reminded_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN intro TEXT NOT NULL DEFAULT '';
ALTER TABLE explorer_applications ADD COLUMN intro_by_id TEXT;
ALTER TABLE explorer_applications ADD COLUMN intro_requested_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN introduced_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN alerts TEXT NOT NULL DEFAULT '';
ALTER TABLE explorer_applications ADD COLUMN archived_at DATETIME;
ALTER TABLE buildy_chats ADD COLUMN alerts TEXT NOT NULL DEFAULT '';
ALTER TABLE buildy_chats ADD COLUMN archived_at DATETIME;
