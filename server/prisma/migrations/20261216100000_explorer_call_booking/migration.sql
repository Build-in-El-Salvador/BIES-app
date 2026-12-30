-- Explorer: the call an applicant booked on Calendly with the call link (2026-12-16),
-- shown under "Call link sent" in Staff → Buildy. Read from Calendly's API when
-- CALENDLY_TOKEN is set (services/calendly.ts); empty until then.
ALTER TABLE explorer_applications ADD COLUMN call_invitee TEXT NOT NULL DEFAULT '';
ALTER TABLE explorer_applications ADD COLUMN call_start_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN call_end_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN call_booked_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN call_host TEXT NOT NULL DEFAULT '';
ALTER TABLE explorer_applications ADD COLUMN call_canceled_at DATETIME;
