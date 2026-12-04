-- Buildy writes its own replies with Claude (Anthropic's API), switched on separately for
-- typed enquiries and for Explorer interviews, with notes from the team it may use.
ALTER TABLE explorer_settings ADD COLUMN desk_ai BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE explorer_settings ADD COLUMN interview_ai BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE explorer_settings ADD COLUMN buildy_notes TEXT NOT NULL DEFAULT '';
