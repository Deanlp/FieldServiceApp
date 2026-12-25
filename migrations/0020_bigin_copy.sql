-- Copying contacts and companies from Bigin (#38, ADR 0015).

-- Bigin's own description of a contact or company.
ALTER TABLE contact ADD COLUMN notes TEXT;

-- The company a person belongs to, if any: an organisation of the same business.
CREATE TABLE contact_company (
  contact_id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  company_id TEXT NOT NULL,
  FOREIGN KEY (business_id, contact_id) REFERENCES contact(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, company_id) REFERENCES contact(business_id, id) ON DELETE CASCADE
);
CREATE INDEX contact_company_by_company ON contact_company (business_id, company_id);

-- A number that isn't a valid South African one is kept as it was typed, for somebody to check.
CREATE TABLE new_contact_phone (
  contact_id TEXT NOT NULL REFERENCES contact(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  e164 TEXT,                               -- e.g. +27821234567
  as_typed TEXT,                           -- only when it isn't valid
  national TEXT NOT NULL,                  -- the digits, for searching as typed, e.g. 0821234567
  PRIMARY KEY (contact_id, position),
  CHECK ((e164 IS NULL) != (as_typed IS NULL))
);
INSERT INTO new_contact_phone (contact_id, position, e164, national) SELECT contact_id, position, e164, national FROM contact_phone;
DROP TABLE contact_phone;
ALTER TABLE new_contact_phone RENAME TO contact_phone;
CREATE INDEX contact_phone_by_e164 ON contact_phone (e164);

-- Which Bigin record a contact is a copy of. While it has one, the contact is changed in Bigin and not here.
CREATE TABLE contact_bigin (
  contact_id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  module TEXT NOT NULL CHECK (module IN ('Accounts', 'Contacts')),
  bigin_id TEXT NOT NULL,
  company_bigin_id TEXT,                   -- the person's company in Bigin
  hash TEXT NOT NULL,                      -- of what was copied, to see whether anything changed
  copied_at INTEGER NOT NULL,
  UNIQUE (business_id, module, bigin_id),
  FOREIGN KEY (business_id, contact_id) REFERENCES contact(business_id, id) ON DELETE CASCADE
);
CREATE INDEX contact_bigin_by_company ON contact_bigin (business_id, company_bigin_id);

-- One pass over Bigin, done a page at a time. It remembers the next page, so it can stop and go on.
CREATE TABLE bigin_run (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  trial INTEGER NOT NULL,                  -- 1: only a check, which adds and changes no contact
  since INTEGER,                           -- only what changed after this; NULL reads everything
  module TEXT NOT NULL,                    -- being read now: Accounts first, then Contacts
  page_token TEXT,
  page_token_expires_at INTEGER,
  companies INTEGER NOT NULL DEFAULT 0,    -- how many were read
  people INTEGER NOT NULL DEFAULT 0,
  added INTEGER NOT NULL DEFAULT 0,
  changed INTEGER NOT NULL DEFAULT 0,
  linked INTEGER NOT NULL DEFAULT 0,       -- joined to a contact that was already here
  same INTEGER NOT NULL DEFAULT 0,
  skipped INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER NOT NULL,
  busy_until INTEGER,                      -- somebody is doing a page now
  finished_at INTEGER,
  last_error TEXT,
  last_error_at INTEGER
);
-- One at a time.
CREATE UNIQUE INDEX bigin_run_open ON bigin_run (business_id) WHERE finished_at IS NULL;

-- What a person should look at after a check or a copy.
CREATE TABLE bigin_note (
  business_id TEXT NOT NULL REFERENCES business(id),
  trial INTEGER NOT NULL,
  module TEXT NOT NULL,
  bigin_id TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('two_matches', 'match', 'check_number', 'no_name')),
  name TEXT NOT NULL,
  detail TEXT NOT NULL,
  PRIMARY KEY (business_id, trial, module, bigin_id, reason)
);

-- What a check has read so far, to find the same number or email twice. Cleared when it ends, apart from those.
CREATE TABLE bigin_seen (
  business_id TEXT NOT NULL REFERENCES business(id),
  module TEXT NOT NULL,
  key TEXT NOT NULL,                       -- id:…, phone:… or email:…
  bigin_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY (business_id, module, key, bigin_id)
);
