CREATE TABLE "wallet_contacts" (
    "user_id" TEXT NOT NULL PRIMARY KEY,
    "address" TEXT NOT NULL,
    CONSTRAINT "wallet_contacts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
