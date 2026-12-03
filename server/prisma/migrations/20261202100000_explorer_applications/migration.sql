-- Explorer: free membership applications, interviewed by Buildy on WhatsApp.
CREATE TABLE explorer_applications (
  id TEXT PRIMARY KEY NOT NULL,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL,
  public_bio TEXT NOT NULL DEFAULT '',
  event_emails BOOLEAN NOT NULL DEFAULT false,
  consent_at DATETIME NOT NULL,
  status TEXT NOT NULL DEFAULT 'awaiting',
  wa_user_id TEXT,
  wa_id TEXT,
  last_inbound_at DATETIME,
  interview TEXT NOT NULL DEFAULT '',
  review_reason TEXT NOT NULL DEFAULT '',
  decided_by TEXT,
  decided_at DATETIME,
  decline_reason TEXT NOT NULL DEFAULT '',
  paid_interest TEXT NOT NULL DEFAULT '',
  follow_up TEXT NOT NULL DEFAULT '',
  buildy_call TEXT NOT NULL DEFAULT '',
  buildy_reason TEXT NOT NULL DEFAULT '',
  buildy_version TEXT NOT NULL DEFAULT '',
  team_note TEXT NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL
);
CREATE UNIQUE INDEX explorer_applications_code_key ON explorer_applications(code);
CREATE INDEX explorer_applications_status_created_at_idx ON explorer_applications(status,created_at);
CREATE INDEX explorer_applications_wa_user_id_idx ON explorer_applications(wa_user_id);
CREATE INDEX explorer_applications_wa_id_idx ON explorer_applications(wa_id);
CREATE TABLE explorer_messages (
  id TEXT PRIMARY KEY NOT NULL,
  application_id TEXT NOT NULL REFERENCES explorer_applications(id) ON DELETE CASCADE ON UPDATE CASCADE,
  direction TEXT NOT NULL,
  author TEXT NOT NULL,
  body TEXT NOT NULL,
  wa_message_id TEXT,
  delivery TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX explorer_messages_wa_message_id_key ON explorer_messages(wa_message_id);
CREATE INDEX explorer_messages_application_id_created_at_idx ON explorer_messages(application_id,created_at);
CREATE TABLE explorer_settings (
  id TEXT PRIMARY KEY NOT NULL DEFAULT 'explorer',
  auto_approve BOOLEAN NOT NULL DEFAULT false,
  notify_admins BOOLEAN NOT NULL DEFAULT true,
  invite_link TEXT NOT NULL DEFAULT '',
  score_ready_at DATETIME,
  updated_at DATETIME NOT NULL
);
