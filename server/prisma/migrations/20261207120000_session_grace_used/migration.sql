-- Bound how often one rotated-out refresh token may redeem the grace
-- window: a counter, reset on every successful rotation.
ALTER TABLE "sessions" ADD COLUMN "grace_uses" INTEGER NOT NULL DEFAULT 0;
