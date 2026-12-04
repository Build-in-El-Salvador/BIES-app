-- Staff → Buildy → Inbox: every WhatsApp chat on the BIES number, answered from the app.
-- Chats with people who aren't Explorer applicants (general enquiries). Kept 12 months after the last message.
CREATE TABLE buildy_chats (
  id TEXT PRIMARY KEY NOT NULL,
  wa_user_id TEXT,
  wa_id TEXT,
  name TEXT NOT NULL DEFAULT '',
  last_inbound_at DATETIME,
  last_message_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  seen_at DATETIME,
  notified_at DATETIME,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL
);
CREATE INDEX buildy_chats_wa_user_id_idx ON buildy_chats(wa_user_id);
CREATE INDEX buildy_chats_wa_id_idx ON buildy_chats(wa_id);
CREATE INDEX buildy_chats_last_message_at_idx ON buildy_chats(last_message_at);
CREATE TABLE buildy_chat_messages (
  id TEXT PRIMARY KEY NOT NULL,
  chat_id TEXT NOT NULL REFERENCES buildy_chats(id) ON DELETE CASCADE ON UPDATE CASCADE,
  direction TEXT NOT NULL,
  author TEXT NOT NULL,
  sent_by_id TEXT,
  body TEXT NOT NULL,
  wa_message_id TEXT,
  delivery TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX buildy_chat_messages_wa_message_id_key ON buildy_chat_messages(wa_message_id);
CREATE INDEX buildy_chat_messages_chat_id_created_at_idx ON buildy_chat_messages(chat_id,created_at);
-- Explorer chats: staff can take over from Buildy and hand back; who wrote a team message in the app.
ALTER TABLE explorer_applications ADD COLUMN with_staff BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE explorer_applications ADD COLUMN with_staff_by_id TEXT;
ALTER TABLE explorer_applications ADD COLUMN seen_at DATETIME;
ALTER TABLE explorer_applications ADD COLUMN notified_at DATETIME;
ALTER TABLE explorer_messages ADD COLUMN sent_by_id TEXT;
