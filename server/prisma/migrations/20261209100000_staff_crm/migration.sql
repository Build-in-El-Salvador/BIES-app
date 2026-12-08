-- Staff → CRM (beta), 2026-12-09: one record per applicant or contact, with
-- Buildy's profile, email updates and the calls the team uploads.
CREATE TABLE "crm_people" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "source" TEXT NOT NULL DEFAULT 'manual',
    "plan" TEXT NOT NULL DEFAULT '',
    "stage" TEXT NOT NULL DEFAULT 'contact',
    "stage_set_by_id" TEXT,
    "explorer_application_id" TEXT,
    "explorer_seen" TEXT NOT NULL DEFAULT '',
    "website_application_id" TEXT,
    "website_application" TEXT NOT NULL DEFAULT '',
    "email_updates" BOOLEAN NOT NULL DEFAULT false,
    "email_updates_by" TEXT NOT NULL DEFAULT '',
    "email_updates_at" DATETIME,
    "email_updates_note" TEXT NOT NULL DEFAULT '',
    "email_updates_by_id" TEXT,
    "profile" TEXT NOT NULL DEFAULT '',
    "profiled_at" DATETIME,
    "profile_due" BOOLEAN NOT NULL DEFAULT true,
    "profile_tried_at" DATETIME,
    "profile_error" TEXT NOT NULL DEFAULT '',
    "notes" TEXT NOT NULL DEFAULT '',
    "active_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "crm_people_explorer_application_id_key" ON "crm_people"("explorer_application_id");
CREATE UNIQUE INDEX "crm_people_website_application_id_key" ON "crm_people"("website_application_id");
CREATE INDEX "crm_people_stage_active_at_idx" ON "crm_people"("stage", "active_at");
CREATE INDEX "crm_people_email_idx" ON "crm_people"("email");

CREATE TABLE "crm_calls" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "person_id" TEXT NOT NULL,
    "held_on" TEXT NOT NULL DEFAULT '',
    "transcript" TEXT NOT NULL,
    "reading" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'reading',
    "added_by_id" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "crm_calls_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "crm_people" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "crm_calls_person_id_created_at_idx" ON "crm_calls"("person_id", "created_at");

CREATE TABLE "crm_skips" (
    "key" TEXT NOT NULL PRIMARY KEY,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
