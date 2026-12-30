-- Explorer: why an applicant was declined after the call, picked from a list
-- (2026-12-18): not_paying | event_first | moving_later | not_fit | other. Empty
-- for earlier declines, and for declines before the call (their reason is free text).
ALTER TABLE explorer_applications ADD COLUMN decline_code TEXT NOT NULL DEFAULT '';

-- CRM: a follow-up the team set for someone (a day, yyyy-mm-dd, and why). On that
-- day Buildy notifies the admins in follow_up_to (JSON list of user ids), once.
ALTER TABLE crm_people ADD COLUMN follow_up_on TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_people ADD COLUMN follow_up_note TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_people ADD COLUMN follow_up_to TEXT NOT NULL DEFAULT '';
ALTER TABLE crm_people ADD COLUMN follow_up_by_id TEXT;
ALTER TABLE crm_people ADD COLUMN follow_up_set_at DATETIME;
ALTER TABLE crm_people ADD COLUMN follow_up_sent_at DATETIME;
CREATE INDEX crm_people_follow_up_on_idx ON crm_people(follow_up_on);
