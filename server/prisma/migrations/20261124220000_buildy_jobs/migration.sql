CREATE TABLE buildy_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  scope TEXT NOT NULL,
  staff_only BOOLEAN NOT NULL DEFAULT false,
  body TEXT NOT NULL,
  cron TEXT,
  phrase TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  revision INTEGER NOT NULL DEFAULT 1,
  next_run_at DATETIME,
  last_run_at DATETIME,
  paused_reason TEXT
);
CREATE INDEX buildy_jobs_enabled_next_run_at_idx ON buildy_jobs(enabled,next_run_at);
CREATE INDEX buildy_jobs_kind_scope_enabled_idx ON buildy_jobs(kind,scope,enabled);
CREATE TABLE buildy_replies (
  source_id TEXT PRIMARY KEY NOT NULL,
  job_id TEXT NOT NULL REFERENCES buildy_jobs(id) ON DELETE CASCADE ON UPDATE CASCADE,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX buildy_replies_job_id_idx ON buildy_replies(job_id);
CREATE INDEX buildy_replies_created_at_idx ON buildy_replies(created_at);
