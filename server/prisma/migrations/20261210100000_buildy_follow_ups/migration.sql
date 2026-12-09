-- Buildy follows up on its own, at most twice, when an Explorer applicant stops
-- answering mid-interview: within WhatsApp's 24 hours, never at night. On by default.
ALTER TABLE explorer_settings ADD COLUMN follow_ups BOOLEAN NOT NULL DEFAULT true;
