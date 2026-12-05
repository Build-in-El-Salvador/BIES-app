-- Explorer: approved applicants book a call before they're invited to the group.
-- Buildy's profile of the applicant (score and call notes), frozen when the interview ends.
ALTER TABLE explorer_applications ADD COLUMN buildy_profile TEXT NOT NULL DEFAULT '';
-- When the group invitation went out, after the call.
ALTER TABLE explorer_applications ADD COLUMN group_invited_at DATETIME;
-- Who approved applicants book a call with, and the booking link.
ALTER TABLE explorer_settings ADD COLUMN call_link TEXT NOT NULL DEFAULT '';
ALTER TABLE explorer_settings ADD COLUMN call_with TEXT NOT NULL DEFAULT '';
