-- Sign in with Apple (services/appleSignIn.service.ts): the Apple ID's user
-- id for this app, unique so one Apple ID is one account, and the refresh
-- token that account deletion revokes with Apple, encrypted at rest.
ALTER TABLE "users" ADD COLUMN "apple_sub" TEXT;
ALTER TABLE "users" ADD COLUMN "apple_refresh_token" TEXT;

CREATE UNIQUE INDEX "users_apple_sub_key" ON "users"("apple_sub");
