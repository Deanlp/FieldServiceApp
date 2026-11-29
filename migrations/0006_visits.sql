-- A single trip by a Technician to the Customer as part of a Job (GLOSSARY.md).
CREATE TABLE visit (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES job(id),
  technician_id TEXT NOT NULL REFERENCES app_user(id),
  date TEXT NOT NULL,                 -- YYYY-MM-DD, Cape Town local date
  start_time TEXT NOT NULL,           -- HH:MM
  duration_minutes INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Scheduled',
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES app_user(id)
);
CREATE INDEX visit_by_job ON visit (job_id, date, start_time);
CREATE INDEX visit_by_tech_date ON visit (technician_id, date);

-- Job timeline entries are either status changes or Visit changes.
ALTER TABLE job_event ADD COLUMN kind TEXT NOT NULL DEFAULT 'status';
