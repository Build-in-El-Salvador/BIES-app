-- App access an admin grants by hand, without a Satlantis membership.
ALTER TABLE "users" ADD COLUMN "app_access_granted_at" DATETIME;
ALTER TABLE "users" ADD COLUMN "app_access_granted_by_id" TEXT;

-- Whether the member chose their Members visibility. A profile hidden before
-- this database first ran the member server (when its first migration,
-- community_messages, was applied) counts as chosen, so nobody who hid
-- themselves is shown again. Later hidden profiles were hidden only because
-- the account had no app access yet; they show once it does. Without that
-- record every hidden profile counts as chosen.
ALTER TABLE "profiles" ADD COLUMN "visibility_chosen" BOOLEAN NOT NULL DEFAULT false;
UPDATE "profiles" SET "visibility_chosen" = true WHERE "is_public" = false AND "created_at" < COALESCE(
    (SELECT MIN("started_at") FROM "_prisma_migrations"
     WHERE "migration_name" = '20261119130000_community_messages' AND "finished_at" IS NOT NULL),
    9007199254740991);

-- "Find me by email" becomes opt-in. It had been on for everyone for a few
-- days, so a stored "on" is not a choice anyone made: clear it.
UPDATE "profiles" SET "privacy" = json_remove("privacy", '$.emailLookup')
WHERE json_valid("privacy") AND json_extract("privacy", '$.emailLookup') = 'MEMBERS';

-- Buildy welcomes only people new to BIES (Mike, 1 Dec 2026): accounts that
-- exist now count as already welcomed, so launch day doesn't fill the channel.
INSERT OR IGNORE INTO "buildy_welcomes" ("user_id", "message_id")
SELECT "id", NULL FROM "users" WHERE "deleted_at" IS NULL;
