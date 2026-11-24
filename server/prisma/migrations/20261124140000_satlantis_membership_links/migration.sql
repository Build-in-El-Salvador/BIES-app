CREATE TABLE "satlantis_membership_links" (
    "user_id" TEXT NOT NULL PRIMARY KEY REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "account_id" INTEGER NOT NULL UNIQUE
);
