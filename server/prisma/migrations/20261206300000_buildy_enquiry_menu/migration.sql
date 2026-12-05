-- Buildy answers general enquiries with a menu (when switched on in Interview settings).
-- Who has each enquiry chat: Buildy (with_staff false) or the team; Buildy's place in it; a sponsorship or media lead.
ALTER TABLE buildy_chats ADD COLUMN with_staff BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE buildy_chats ADD COLUMN with_staff_by_id TEXT;
ALTER TABLE buildy_chats ADD COLUMN desk TEXT NOT NULL DEFAULT '';
ALTER TABLE buildy_chats ADD COLUMN topic TEXT NOT NULL DEFAULT '';
-- The switch, and the call sponsors and media partners book.
ALTER TABLE explorer_settings ADD COLUMN enquiry_menu BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE explorer_settings ADD COLUMN partner_call_link TEXT NOT NULL DEFAULT '';
ALTER TABLE explorer_settings ADD COLUMN partner_call_with TEXT NOT NULL DEFAULT '';
-- An admin's live alerts: a notification when someone starts chatting with Buildy.
ALTER TABLE user_settings ADD COLUMN notify_buildy_live BOOLEAN NOT NULL DEFAULT false;
