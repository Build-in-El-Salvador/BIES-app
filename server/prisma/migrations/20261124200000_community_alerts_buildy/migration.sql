CREATE TABLE community_alert_preferences (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    scope TEXT NOT NULL,
    alerts TEXT NOT NULL DEFAULT '',
    muted BOOLEAN NOT NULL DEFAULT false,
    PRIMARY KEY (user_id, scope)
);
CREATE TABLE buildy_welcomes (
    user_id TEXT NOT NULL PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    message_id TEXT NOT NULL UNIQUE
);
