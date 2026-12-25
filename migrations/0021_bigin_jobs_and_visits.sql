-- Copying jobs and visits from Bigin (#39, ADR 0016). Only adds: no record that is here changes.

-- "Bigin copy", who made the copied jobs and visits. Nobody can sign in as a system user, and no list of people shows it.
ALTER TABLE app_user ADD COLUMN is_system INTEGER NOT NULL DEFAULT 0;

-- Which Bigin job a job is a copy of, and what Bigin says about it that a job has no place for.
CREATE TABLE job_bigin (
  job_id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  bigin_id TEXT NOT NULL,
  stage TEXT NOT NULL,                     -- as Bigin's screen shows it
  part_status TEXT CHECK (part_status IN ('Needed', 'Quoted', 'Ordered')),  -- the one part "Parts from Bigin", until there is a parts list (#53)
  service_report TEXT,
  note TEXT,                               -- Bigin's own word for a type or make that isn't on our list
  hash TEXT NOT NULL,                      -- of what was copied, to see whether anything changed
  copied_at INTEGER NOT NULL,
  here_at INTEGER,                         -- since when it is worked on here: the copy leaves it alone from then on
  UNIQUE (business_id, bigin_id),
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id) ON DELETE CASCADE
);
CREATE INDEX job_bigin_by_stage ON job_bigin (business_id, stage);

CREATE TABLE visit_bigin (
  visit_id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  bigin_id TEXT NOT NULL,
  technician_name TEXT,                    -- only when Bigin's owner of the visit has no login here
  hash TEXT NOT NULL,
  copied_at INTEGER NOT NULL,
  UNIQUE (business_id, bigin_id),
  FOREIGN KEY (business_id, visit_id) REFERENCES visit(business_id, id) ON DELETE CASCADE
);

ALTER TABLE bigin_run ADD COLUMN jobs INTEGER NOT NULL DEFAULT 0;     -- how many were read
ALTER TABLE bigin_run ADD COLUMN visits INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bigin_run ADD COLUMN removed INTEGER NOT NULL DEFAULT 0;  -- visits that were deleted in Bigin

-- More reasons to look at a record.
CREATE TABLE new_bigin_note (
  business_id TEXT NOT NULL REFERENCES business(id),
  trial INTEGER NOT NULL,
  module TEXT NOT NULL,
  bigin_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN (
    'two_matches', 'match', 'check_number', 'no_name',
    'no_job_number', 'number_twice', 'no_contact', 'unknown_stage', 'unknown_partner', 'job_deleted', 'no_job', 'unknown_technician'
  )),
  name TEXT NOT NULL,
  detail TEXT NOT NULL,
  PRIMARY KEY (business_id, trial, module, bigin_id, reason)
);
INSERT INTO new_bigin_note SELECT business_id, trial, module, bigin_id, reason, name, detail FROM bigin_note;
DROP TABLE bigin_note;
ALTER TABLE new_bigin_note RENAME TO bigin_note;

-- Bigin has one word for an oven and a hob, and "Other" is for what isn't on the list.
INSERT OR IGNORE INTO picklist_item (business_id, list, value, position)
  SELECT b.id, 'appliance_type', t.value, t.nr + (SELECT COALESCE(MAX(position), 0) FROM picklist_item p WHERE p.business_id = b.id AND p.list = 'appliance_type')
  FROM business b CROSS JOIN (SELECT 'Electric oven / hob' AS value, 1 AS nr UNION ALL SELECT 'Gas oven / hob', 2 UNION ALL SELECT 'Other', 3) t;
