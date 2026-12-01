-- App access an admin grants by hand, without a Satlantis membership.
ALTER TABLE "users" ADD COLUMN "app_access_granted_at" DATETIME;
ALTER TABLE "users" ADD COLUMN "app_access_granted_by_id" TEXT;

-- Whether the member chose their Members visibility. Profiles hidden before
-- the member app (created before 20 Nov 2026) count as chosen, so nobody who
-- hid themselves is shown again. Newer hidden profiles were hidden only
-- because the account had no app access yet; they show once it does.
ALTER TABLE "profiles" ADD COLUMN "visibility_chosen" BOOLEAN NOT NULL DEFAULT false;
UPDATE "profiles" SET "visibility_chosen" = true WHERE "is_public" = false AND "created_at" < 1795132800000;

-- "Find me by email" becomes opt-in. It had been on for everyone for a few
-- days, so a stored "on" is not a choice anyone made: clear it.
UPDATE "profiles" SET "privacy" = json_remove("privacy", '$.emailLookup')
WHERE json_valid("privacy") AND json_extract("privacy", '$.emailLookup') = 'MEMBERS';

-- Buildy welcomes only people new to BIES (Mike, 1 Dec 2026): accounts that
-- exist now count as already welcomed, so launch day doesn't fill the channel.
INSERT OR IGNORE INTO "buildy_welcomes" ("user_id", "message_id")
SELECT "id", NULL FROM "users" WHERE "deleted_at" IS NULL;
