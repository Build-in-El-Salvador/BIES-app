-- Explorer: a call before approval (2026-12-09). "Schedule call" sends the call
-- link (status scheduled); after the call the team approves (added to the group,
-- with the invite link or by hand) or declines. Buildy's introductions in the
-- community group get a switch, off by default, and staff can mark one done.
ALTER TABLE explorer_applications ADD COLUMN after_call_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN after_call_by_id TEXT;
ALTER TABLE explorer_applications ADD COLUMN introduced_by_id TEXT;
ALTER TABLE explorer_settings ADD COLUMN auto_introductions BOOLEAN NOT NULL DEFAULT false;

-- Call link sent, not yet invited to the group: now "scheduled".
UPDATE explorer_applications SET status = 'scheduled' WHERE status = 'approved' AND group_invited_at IS NULL;
-- Invited to the group after the call: approved then.
UPDATE explorer_applications SET after_call_at = group_invited_at WHERE status = 'approved' AND group_invited_at IS NOT NULL;
