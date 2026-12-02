CREATE TABLE "discovery_marks" (
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "kind" TEXT NOT NULL,
  "target" TEXT NOT NULL,
  "field" TEXT NOT NULL,
  PRIMARY KEY ("user_id","kind","target","field")
);
CREATE INDEX "discovery_marks_kind_target_field_idx" ON "discovery_marks"("kind","target","field");
