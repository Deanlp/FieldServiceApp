ALTER TABLE job ADD COLUMN outcome TEXT;

-- Every status change on a Job: who, when, from, to, and any note.
CREATE TABLE job_event (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES job(id),
  at INTEGER NOT NULL,
  by_user TEXT NOT NULL REFERENCES app_user(id),
  from_status TEXT,
  to_status TEXT NOT NULL,
  outcome TEXT,
  note TEXT
);
CREATE INDEX job_event_by_job ON job_event (job_id, at);
