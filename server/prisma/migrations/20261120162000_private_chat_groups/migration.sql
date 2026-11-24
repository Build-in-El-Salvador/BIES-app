CREATE TABLE "private_chat_groups" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "founder" TEXT NOT NULL
);
CREATE TABLE "private_chat_members" (
    "group_id" TEXT NOT NULL REFERENCES "private_chat_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "state" TEXT NOT NULL CHECK ("state" IN ('invited','joined','left')),
    PRIMARY KEY ("group_id", "user_id")
);
CREATE INDEX "private_chat_members_user_id_state_idx" ON "private_chat_members"("user_id", "state");
