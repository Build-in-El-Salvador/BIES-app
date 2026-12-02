CREATE TABLE buildy_policies (
  scope TEXT PRIMARY KEY NOT NULL,
  destination TEXT,
  welcome_en TEXT NOT NULL DEFAULT '',
  welcome_es TEXT NOT NULL DEFAULT '',
  instructions TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1
);
-- A receipt with no message records a join while every welcome is switched off.
CREATE TABLE buildy_welcomes_next (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id TEXT UNIQUE
);
INSERT INTO buildy_welcomes_next SELECT user_id, message_id FROM buildy_welcomes;
DROP TABLE buildy_welcomes;
ALTER TABLE buildy_welcomes_next RENAME TO buildy_welcomes;
