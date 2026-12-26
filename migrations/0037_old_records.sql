-- Deleting old photos and jobs on time, after the owner has looked at the list (#59, ADR 0031).

-- One list of what is old enough to go, usually one a month. Once it is done only the numbers stay.
CREATE TABLE clean_up (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  made_at INTEGER NOT NULL,
  jobs_before TEXT NOT NULL,               -- YYYY-MM-DD: what was closed before this day
  photos_before TEXT NOT NULL,
  backup_before TEXT NOT NULL,             -- the full backup of Bigin, when it was saved before this day
  approved_at INTEGER,                     -- nothing is deleted while this is empty
  approved_by TEXT,
  finished_at INTEGER,
  jobs INTEGER NOT NULL DEFAULT 0,         -- how many are deleted
  photos INTEGER NOT NULL DEFAULT 0,
  contacts INTEGER NOT NULL DEFAULT 0,
  backup INTEGER NOT NULL DEFAULT 0,
  busy_until INTEGER,                      -- somebody is doing a step now
  last_error_at INTEGER,
  CHECK ((approved_at IS NULL) = (approved_by IS NULL)),
  CHECK (finished_at IS NULL OR approved_at IS NOT NULL),
  FOREIGN KEY (business_id, approved_by) REFERENCES app_user(business_id, id)
);
CREATE UNIQUE INDEX clean_up_open ON clean_up (business_id) WHERE finished_at IS NULL;

-- What is on the open list, by id only. Who and what it is comes from the records themselves.
CREATE TABLE clean_up_item (
  clean_up_id TEXT NOT NULL REFERENCES clean_up(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('photos', 'job', 'contact', 'backup')),
  record_id TEXT NOT NULL,                 -- of the job, the contact or the business
  PRIMARY KEY (clean_up_id, kind, record_id)
) WITHOUT ROWID;

-- How many jobs of each month are deleted, without names, and the highest number among them, so that no new job gets it again.
CREATE TABLE deleted_jobs (
  business_id TEXT NOT NULL REFERENCES business(id),
  month TEXT NOT NULL,                     -- YYYY-MM in which they were closed
  jobs INTEGER NOT NULL,
  highest INTEGER NOT NULL DEFAULT 0,      -- of the numbers that carry on from Bigin
  highest_own INTEGER NOT NULL DEFAULT 0,  -- of the numbers from AR90001 up
  PRIMARY KEY (business_id, month)
) WITHOUT ROWID;

-- Whether a contact still has a message, without reading all of them.
CREATE INDEX client_message_by_contact ON client_message (contact_id);

-- A file from Bigin can be deleted. Its id stays, without its name, so that it is never copied again.
CREATE TABLE bigin_file_new (
  business_id TEXT NOT NULL REFERENCES business(id),
  bigin_id TEXT NOT NULL,
  module TEXT,                             -- what kind of record it is on, or NULL when Bigin doesn't say
  record_id TEXT NOT NULL,                 -- and which one, by Bigin's id
  belongs_to TEXT NOT NULL,                -- the same, or what the note is on when it is on a note
  name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,             -- as Bigin says
  made_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'saved', 'failed', 'deleted')),
  problem TEXT,                            -- why it failed
  tries INTEGER NOT NULL DEFAULT 0,
  content_type TEXT,                       -- what it turned out to be, once it is here
  PRIMARY KEY (business_id, bigin_id)
) WITHOUT ROWID;
INSERT INTO bigin_file_new (business_id, bigin_id, module, record_id, belongs_to, name, size_bytes, made_at, state, problem, tries, content_type)
  SELECT business_id, bigin_id, module, record_id, belongs_to, name, size_bytes, made_at, state, problem, tries, content_type FROM bigin_file;
DROP TABLE bigin_file;
ALTER TABLE bigin_file_new RENAME TO bigin_file;
-- Of every state now, because a job takes all of its files along.
CREATE INDEX bigin_file_belongs_to ON bigin_file (business_id, belongs_to);
CREATE INDEX bigin_file_on_note ON bigin_file (business_id, record_id) WHERE module = 'Notes';
CREATE INDEX bigin_file_failed ON bigin_file (business_id, bigin_id) WHERE state = 'failed';
