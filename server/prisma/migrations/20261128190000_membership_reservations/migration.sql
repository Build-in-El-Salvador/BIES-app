CREATE TABLE "membership_reservations" (
    "email" TEXT NOT NULL PRIMARY KEY,
    "nostr_pubkey" TEXT NOT NULL,
    "encrypted_privkey" TEXT NOT NULL,
    "created_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "membership_reservations_nostr_pubkey_key" ON "membership_reservations"("nostr_pubkey");
ALTER TABLE "users" ADD COLUMN "website_applicant" BOOLEAN NOT NULL DEFAULT false;
