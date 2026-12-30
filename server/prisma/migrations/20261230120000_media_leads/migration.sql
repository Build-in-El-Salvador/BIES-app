-- CreateTable
CREATE TABLE "media_leads" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "code" TEXT NOT NULL,
    "request_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "business" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "links" TEXT NOT NULL DEFAULT '[]',
    "consent_at" DATETIME,
    "status" TEXT NOT NULL DEFAULT 'awaiting',
    "wa_user_id" TEXT,
    "wa_id" TEXT,
    "last_inbound_at" DATETIME,
    "last_message_at" DATETIME,
    "interview" TEXT NOT NULL DEFAULT '',
    "language" TEXT NOT NULL DEFAULT '',
    "review_reason" TEXT NOT NULL DEFAULT '',
    "summary" TEXT NOT NULL DEFAULT '',
    "research" TEXT NOT NULL DEFAULT '',
    "profile" TEXT NOT NULL DEFAULT '',
    "score" INTEGER,
    "wording" TEXT NOT NULL DEFAULT '',
    "note" TEXT NOT NULL DEFAULT '',
    "with_staff" BOOLEAN NOT NULL DEFAULT false,
    "with_staff_by_id" TEXT,
    "seen_at" DATETIME,
    "notified_at" DATETIME,
    "no_show_alert_at" DATETIME,
    "reminded_at" DATETIME,
    "call_reminders" INTEGER NOT NULL DEFAULT 0,
    "call_reminded_at" DATETIME,
    "team_spoke_at" DATETIME,
    "replied_at" DATETIME,
    "replied_by_id" TEXT,
    "decided_by_id" TEXT,
    "decided_at" DATETIME,
    "decided_quietly" BOOLEAN NOT NULL DEFAULT false,
    "close_code" TEXT NOT NULL DEFAULT '',
    "close_note" TEXT NOT NULL DEFAULT '',
    "closed_by_id" TEXT,
    "closed_at" DATETIME,
    "follow_up_on" TEXT NOT NULL DEFAULT '',
    "follow_up_note" TEXT NOT NULL DEFAULT '',
    "follow_up_to" TEXT NOT NULL DEFAULT '',
    "follow_up_by_id" TEXT,
    "follow_up_sent_at" DATETIME,
    "archived_at" DATETIME,
    "call_invitee" TEXT NOT NULL DEFAULT '',
    "call_start_at" DATETIME,
    "call_end_at" DATETIME,
    "call_booked_at" DATETIME,
    "call_host" TEXT NOT NULL DEFAULT '',
    "call_canceled_at" DATETIME,
    "call_since" DATETIME,
    "crm_person_id" TEXT,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" DATETIME NOT NULL,
    CONSTRAINT "media_leads_crm_person_id_fkey" FOREIGN KEY ("crm_person_id") REFERENCES "crm_people" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "media_lead_messages" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "lead_id" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "author" TEXT NOT NULL,
    "sent_by_id" TEXT,
    "body" TEXT NOT NULL,
    "wa_message_id" TEXT,
    "delivery" TEXT NOT NULL DEFAULT '',
    "error" TEXT NOT NULL DEFAULT '',
    "decision" BOOLEAN NOT NULL DEFAULT false,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "media_lead_messages_lead_id_fkey" FOREIGN KEY ("lead_id") REFERENCES "media_leads" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "media_lead_settings" (
    "id" TEXT NOT NULL PRIMARY KEY DEFAULT 'media',
    "call_link" TEXT NOT NULL DEFAULT '',
    "call_with" TEXT NOT NULL DEFAULT '',
    "start_month" TEXT NOT NULL DEFAULT '2027-02',
    "alert_ids" TEXT NOT NULL DEFAULT '',
    "research" BOOLEAN NOT NULL DEFAULT true,
    "updated_at" DATETIME NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "media_leads_code_key" ON "media_leads"("code");

-- CreateIndex
CREATE UNIQUE INDEX "media_leads_request_id_key" ON "media_leads"("request_id");

-- CreateIndex
CREATE INDEX "media_leads_status_created_at_idx" ON "media_leads"("status", "created_at");

-- CreateIndex
CREATE INDEX "media_leads_follow_up_on_idx" ON "media_leads"("follow_up_on");

-- CreateIndex
CREATE INDEX "media_leads_crm_person_id_idx" ON "media_leads"("crm_person_id");

-- CreateIndex
CREATE INDEX "media_leads_wa_user_id_idx" ON "media_leads"("wa_user_id");

-- CreateIndex
CREATE INDEX "media_leads_wa_id_idx" ON "media_leads"("wa_id");

-- CreateIndex
CREATE UNIQUE INDEX "media_lead_messages_wa_message_id_key" ON "media_lead_messages"("wa_message_id");

-- CreateIndex
CREATE INDEX "media_lead_messages_lead_id_created_at_idx" ON "media_lead_messages"("lead_id", "created_at");


-- Team actions about a media lead (the table is from 20261230100000_team_actions_not_yet).
ALTER TABLE "staff_alerts" ADD COLUMN "lead_id" TEXT REFERENCES "media_leads" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "staff_alerts_lead_id_idx" ON "staff_alerts"("lead_id");

-- The CRM keeps media leads too, tagged beside the membership stage.
ALTER TABLE "crm_people" ADD COLUMN "client" TEXT NOT NULL DEFAULT '';
CREATE INDEX "crm_people_client_active_at_idx" ON "crm_people"("client", "active_at");

-- An enquiry that became a media lead: its conversation goes on with the lead.
ALTER TABLE "buildy_chats" ADD COLUMN "media_lead_id" TEXT REFERENCES "media_leads" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "buildy_chats_media_lead_id_idx" ON "buildy_chats"("media_lead_id");
