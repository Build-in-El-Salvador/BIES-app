-- Buildy's inbox: "Mark as replied" takes a chat out of Needs reply until they write again.
ALTER TABLE explorer_applications ADD COLUMN replied_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN replied_by_id TEXT;
ALTER TABLE buildy_chats ADD COLUMN replied_at DATETIME;
ALTER TABLE buildy_chats ADD COLUMN replied_by_id TEXT;

-- Explorer: reminders to book the call, whether the team has written to them in
-- the chat (Buildy then sends no follow-ups), and when the call link was sent
-- again after an earlier call. "not_yet" is a new value of status, not a column.
ALTER TABLE explorer_applications ADD COLUMN call_reminders INTEGER NOT NULL DEFAULT 0;
ALTER TABLE explorer_applications ADD COLUMN call_reminded_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN team_spoke_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN call_since DATETIME;
-- Interviews the team has written in already, from the app or the phone (a
-- reminder to finish the interview doesn't count): no follow-ups for them either.
UPDATE explorer_applications SET team_spoke_at = (
    SELECT max(m.created_at) FROM explorer_messages m
    WHERE m.application_id = explorer_applications.id AND m.author = 'team' AND m.delivery NOT IN ('failed', 'not_sent', 'held')
      AND (m.sent_by_id IS NULL OR EXISTS (SELECT 1 FROM audit_logs l WHERE l.action = 'EXPLORER_REPLY' AND l.resource = 'explorer:' || explorer_applications.code))
) WHERE status IN ('interview', 'review');

-- The messages decisions sent, so a changed decision's message never goes. Until
-- now they were told apart by when they were written.
ALTER TABLE explorer_messages ADD COLUMN decision BOOLEAN NOT NULL DEFAULT false;
UPDATE explorer_messages SET decision = true WHERE direction = 'out' AND author = 'team' AND EXISTS (
    SELECT 1 FROM explorer_applications a WHERE a.id = explorer_messages.application_id
      AND (explorer_messages.created_at BETWEEN a.decided_at AND a.decided_at + 120000 OR explorer_messages.created_at BETWEEN a.after_call_at AND a.after_call_at + 120000)
);

-- Team actions: alerts between admins, their replies, and who has dealt with what.
CREATE TABLE "staff_alerts" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "thread_id" TEXT NOT NULL,
    "application_id" TEXT,
    "chat_id" TEXT,
    "person_id" TEXT,
    "by_id" TEXT NOT NULL,
    "note" TEXT NOT NULL DEFAULT '',
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "staff_alerts_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "explorer_applications" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "staff_alerts_chat_id_fkey" FOREIGN KEY ("chat_id") REFERENCES "buildy_chats" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "staff_alerts_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "crm_people" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE TABLE "staff_alert_to" (
    "alert_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'open',
    "done_at" DATETIME,
    PRIMARY KEY ("alert_id", "user_id"),
    CONSTRAINT "staff_alert_to_alert_id_fkey" FOREIGN KEY ("alert_id") REFERENCES "staff_alerts" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "staff_alerts_thread_id_created_at_idx" ON "staff_alerts"("thread_id", "created_at");
CREATE INDEX "staff_alerts_application_id_idx" ON "staff_alerts"("application_id");
CREATE INDEX "staff_alerts_chat_id_idx" ON "staff_alerts"("chat_id");
CREATE INDEX "staff_alerts_person_id_idx" ON "staff_alerts"("person_id");
CREATE INDEX "staff_alert_to_user_id_state_idx" ON "staff_alert_to"("user_id", "state");

-- The alerts sent so far (JSON on the application or the chat), as threads of one
-- message. "past": nobody could mark them as done, so they ring no bell now.
INSERT INTO staff_alerts (id, thread_id, application_id, by_id, note, created_at)
SELECT 'past-' || a.id || '-' || j.key, 'past-' || a.id || '-' || j.key, a.id, json_extract(j.value, '$.by'),
       coalesce(json_extract(j.value, '$.note'), ''), CAST(strftime('%s', json_extract(j.value, '$.at')) AS INTEGER) * 1000
FROM explorer_applications a, json_each(CASE WHEN json_valid(a.alerts) THEN a.alerts ELSE '[]' END) j
WHERE json_extract(j.value, '$.by') IS NOT NULL AND strftime('%s', json_extract(j.value, '$.at')) IS NOT NULL;
INSERT INTO staff_alerts (id, thread_id, chat_id, by_id, note, created_at)
SELECT 'past-' || c.id || '-' || j.key, 'past-' || c.id || '-' || j.key, c.id, json_extract(j.value, '$.by'),
       coalesce(json_extract(j.value, '$.note'), ''), CAST(strftime('%s', json_extract(j.value, '$.at')) AS INTEGER) * 1000
FROM buildy_chats c, json_each(CASE WHEN json_valid(c.alerts) THEN c.alerts ELSE '[]' END) j
WHERE json_extract(j.value, '$.by') IS NOT NULL AND strftime('%s', json_extract(j.value, '$.at')) IS NOT NULL;
INSERT OR IGNORE INTO staff_alert_to (alert_id, user_id, state)
SELECT 'past-' || a.id || '-' || j.key, t.value, 'past'
FROM explorer_applications a, json_each(CASE WHEN json_valid(a.alerts) THEN a.alerts ELSE '[]' END) j, json_each(j.value, '$.to') t
WHERE EXISTS (SELECT 1 FROM staff_alerts s WHERE s.id = 'past-' || a.id || '-' || j.key);
INSERT OR IGNORE INTO staff_alert_to (alert_id, user_id, state)
SELECT 'past-' || c.id || '-' || j.key, t.value, 'past'
FROM buildy_chats c, json_each(CASE WHEN json_valid(c.alerts) THEN c.alerts ELSE '[]' END) j, json_each(j.value, '$.to') t
WHERE EXISTS (SELECT 1 FROM staff_alerts s WHERE s.id = 'past-' || c.id || '-' || j.key);
