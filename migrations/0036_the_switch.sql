-- The switch from Bigin to the app, and the way back (#58, ADR 0030).

CREATE TABLE bigin_switch (
  business_id TEXT NOT NULL PRIMARY KEY REFERENCES business(id),
  read_all_at INTEGER,                     -- when the last copy that read everything in Bigin began
  highest INTEGER NOT NULL DEFAULT 0,      -- the highest job number that it met, also on a job that was left out
  left_out_ok TEXT,                        -- the records that were left out, when the owner said that they may stay out
  switched_at INTEGER,
  switched_by TEXT,
  went_back_at INTEGER                     -- when the business went back to Bigin after that switch
);

-- An open job that somebody went through before the switch.
CREATE TABLE job_checked (
  job_id TEXT NOT NULL PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  checked_by TEXT NOT NULL,
  checked_at INTEGER NOT NULL,
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, checked_by) REFERENCES app_user(business_id, id)
);

ALTER TABLE bigin_run ADD COLUMN highest INTEGER NOT NULL DEFAULT 0;
ALTER TABLE contact_bigin ADD COLUMN here_at INTEGER; -- since when it is kept here: the copy leaves it alone from then on
