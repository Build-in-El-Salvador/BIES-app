CREATE TABLE "satlantis_payment_attempts" (
    "user_id" TEXT NOT NULL,
    "payment_hash" TEXT NOT NULL,
    "completed" BOOLEAN NOT NULL DEFAULT false,
    PRIMARY KEY ("user_id", "payment_hash"),
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
