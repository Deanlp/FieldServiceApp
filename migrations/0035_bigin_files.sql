-- The files on Bigin's records, and one full backup of Bigin (#57, ADR 0029).

-- Every file that Bigin has. It is saved in the private storage under its own id, once.
CREATE TABLE bigin_file (
  business_id TEXT NOT NULL REFERENCES business(id),
  bigin_id TEXT NOT NULL,
  module TEXT,                             -- what kind of record it is on, or NULL when Bigin doesn't say
  record_id TEXT NOT NULL,                 -- and which one, by Bigin's id
  belongs_to TEXT NOT NULL,                -- the same, or what the note is on when it is on a note
  name TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,             -- as Bigin says
  made_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'saved', 'failed')),
  problem TEXT,                            -- why it failed
  tries INTEGER NOT NULL DEFAULT 0,
  content_type TEXT,                       -- what it turned out to be, once it is here
  PRIMARY KEY (business_id, bigin_id)
) WITHOUT ROWID;
-- Each index is one more row to write per file, and the smallest Cloudflare plan allows so many a day.
CREATE INDEX bigin_file_belongs_to ON bigin_file (business_id, belongs_to) WHERE state = 'saved';
CREATE INDEX bigin_file_on_note ON bigin_file (business_id, record_id) WHERE module = 'Notes';
CREATE INDEX bigin_file_failed ON bigin_file (business_id, bigin_id) WHERE state = 'failed';

-- Where the backup is.
CREATE TABLE bigin_backup (
  business_id TEXT NOT NULL PRIMARY KEY REFERENCES business(id),
  step TEXT NOT NULL,                      -- one of STEPS in src/worker/bigin-backup.ts
  place TEXT,                              -- where in that step it goes on from
  part INTEGER NOT NULL DEFAULT 0,         -- how many pages of the step are done
  measured_at INTEGER,                     -- since when it is known how much there is
  started_at INTEGER,                      -- when the owner said to copy
  finished_at INTEGER,
  -- What the screen shows, kept up to date step by step, so that looking at it doesn't read every file.
  files INTEGER NOT NULL DEFAULT 0,
  bytes INTEGER NOT NULL DEFAULT 0,
  saved INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  photos INTEGER NOT NULL DEFAULT 0,       -- how many of them hang on a job
  other_bytes INTEGER NOT NULL DEFAULT 0,  -- photos that were taken in this app
  stopped INTEGER NOT NULL DEFAULT 0,
  busy_until INTEGER,                      -- somebody is doing a step now
  last_error TEXT,
  last_error_at INTEGER
);

-- How many records of each kind Bigin has, and how many are in the backup.
CREATE TABLE bigin_backup_list (
  business_id TEXT NOT NULL REFERENCES business(id),
  name TEXT NOT NULL,
  in_bigin INTEGER,                        -- NULL when Bigin gives no count
  saved INTEGER NOT NULL,
  size_bytes INTEGER NOT NULL,
  saved_at INTEGER NOT NULL,
  PRIMARY KEY (business_id, name)
) WITHOUT ROWID;
