CREATE TABLE satlantis_renewal_terms (
    account_id INTEGER PRIMARY KEY, subscription_id INTEGER NOT NULL,
    tier_id INTEGER NOT NULL, expires_at TEXT NOT NULL
);
CREATE TABLE satlantis_renewal_notices (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TEXT NOT NULL, phase TEXT NOT NULL,
    PRIMARY KEY (user_id, expires_at, phase)
);
