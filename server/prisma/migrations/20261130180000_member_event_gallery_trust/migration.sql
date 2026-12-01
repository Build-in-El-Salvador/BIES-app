ALTER TABLE "events" ADD COLUMN "gallery_photos" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "events" ADD COLUMN "show_hosted_by" BOOLEAN NOT NULL DEFAULT true;

UPDATE "directory_listings"
SET "is_certified" = ("status" = 'active' AND "vouch_count" >= 6),
    "certified_at" = CASE WHEN "status" = 'active' AND "vouch_count" >= 6
        THEN COALESCE("certified_at", CURRENT_TIMESTAMP) ELSE NULL END;

-- Access to member features is determined by the linked Satlantis membership.
UPDATE site_settings SET invite_only = false WHERE id='default' AND invite_only=true;

UPDATE directory_listings SET status='active' WHERE status='pending-review';
