-- Explorer: the language an applicant would rather speak ("es" shows staff a
-- Spanish tag; "" is not known, read as English).
ALTER TABLE explorer_applications ADD COLUMN language TEXT NOT NULL DEFAULT '';

-- Notifications: when someone last opened their list. The app icon's badge
-- counts the unread notifications that came after it.
ALTER TABLE users ADD COLUMN notifications_seen_at DATETIME;
