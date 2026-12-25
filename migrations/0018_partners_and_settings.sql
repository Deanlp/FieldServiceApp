-- Partners are a list in the settings, not contacts (#35). A job points at one, or at none when it came direct.
-- How the lead came in is no longer asked, so it may be empty.
--
-- SQLite can't change what a column points at, so `job` and the tables under it are rebuilt, the same way as in 0016:
-- rename the old one, make the new one, copy every row, then drop the old ones, children first.

CREATE TABLE partner (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  name TEXT NOT NULL COLLATE NOCASE,
  active INTEGER NOT NULL DEFAULT 1,             -- 0: old jobs keep it, new jobs can't choose it
  shows_release_form INTEGER NOT NULL DEFAULT 0, -- asks for a photo of the signed release form
  joins_smeg_claim INTEGER NOT NULL DEFAULT 0,   -- its finished warranty jobs wait for the monthly claim
  position INTEGER NOT NULL,
  UNIQUE (business_id, id),
  UNIQUE (business_id, name)
);
INSERT INTO partner (id, business_id, name, shows_release_form, joins_smeg_claim, position) VALUES
  ('smeg', 'happy-appliances', 'SMEG', 0, 1, 1),
  ('azoza', 'happy-appliances', 'Azoza', 1, 0, 2),
  ('hirschs', 'happy-appliances', 'Hirschs', 0, 0, 3);

-- Contacts that were partners. One with the name of a partner above becomes that one.
INSERT INTO partner (id, business_id, name, position)
  SELECT MIN(c.id), c.business_id, c.name, 100 + ROW_NUMBER() OVER (ORDER BY c.name)
  FROM contact c
  WHERE (c.is_partner = 1 OR c.id IN (SELECT partner_id FROM job)) AND NOT EXISTS (SELECT 1 FROM partner p WHERE p.business_id = c.business_id AND p.name = c.name)
  GROUP BY c.business_id, c.name COLLATE NOCASE;

-- Until now every warranty job joined the claim, whoever its partner was. Those partners keep doing so.
UPDATE partner SET joins_smeg_claim = 1 WHERE EXISTS (
  SELECT 1 FROM job j JOIN contact c ON c.id = j.partner_id WHERE j.warranty = 1 AND c.business_id = partner.business_id AND partner.name = c.name
);
-- A warranty job without a partner gets the first one that joins the claim, so that it still does.
CREATE TABLE job_partner AS
  SELECT j.id AS job_id, COALESCE(
    (SELECT p.id FROM partner p JOIN contact c ON c.business_id = p.business_id AND p.name = c.name WHERE c.id = j.partner_id),
    CASE WHEN j.warranty = 1 THEN (SELECT p.id FROM partner p WHERE p.business_id = j.business_id AND p.joins_smeg_claim = 1 ORDER BY p.position LIMIT 1) END
  ) AS partner_id FROM job j;

ALTER TABLE job RENAME TO old_job;
ALTER TABLE job_event RENAME TO old_job_event;
ALTER TABLE visit RENAME TO old_visit;
ALTER TABLE visit_stamp RENAME TO old_visit_stamp;
ALTER TABLE visit_position RENAME TO old_visit_position;
ALTER TABLE part_order RENAME TO old_part_order;
ALTER TABLE visit_part RENAME TO old_visit_part;
ALTER TABLE visit_photo RENAME TO old_visit_photo;

CREATE TABLE job (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  number INTEGER NOT NULL,
  status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  partner_id TEXT,                         -- null: came direct
  service_line TEXT NOT NULL,
  service_suburb TEXT NOT NULL,
  lead_channel TEXT CHECK (lead_channel IN ('Partner', 'Website', 'Google', 'Repeat', 'Word of mouth', 'Other')),
  partner_reference TEXT,
  payer_reference TEXT,
  warranty INTEGER NOT NULL,
  appliance_type TEXT NOT NULL,
  brand TEXT,
  model TEXT,
  serial_number TEXT,
  purchase_date TEXT,
  reported_fault TEXT NOT NULL,
  fault_category TEXT,
  outcome TEXT,                            -- the closing reason
  ssc_closed_confirmed INTEGER NOT NULL DEFAULT 0,
  spares_returned INTEGER NOT NULL DEFAULT 0,
  exchange INTEGER NOT NULL DEFAULT 0,
  unit_returned INTEGER NOT NULL DEFAULT 0,
  extras_amount REAL NOT NULL DEFAULT 0,
  extras_note TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES app_user(id),
  fee_before_visit INTEGER NOT NULL DEFAULT 0,
  fee_paid_at INTEGER,
  in_workshop INTEGER NOT NULL DEFAULT 0,
  closed_on TEXT,                          -- YYYY-MM-DD, only while the job is closed
  UNIQUE (business_id, number),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES contact(business_id, id),
  FOREIGN KEY (business_id, payer_id) REFERENCES contact(business_id, id),
  FOREIGN KEY (business_id, partner_id) REFERENCES partner(business_id, id)
);

CREATE TABLE job_event (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES job(id),
  at INTEGER NOT NULL,
  by_user TEXT NOT NULL REFERENCES app_user(id),
  kind TEXT NOT NULL DEFAULT 'status',     -- 'status', or what the note is about
  from_status TEXT,
  to_status TEXT NOT NULL,
  outcome TEXT,
  note TEXT
);

CREATE TABLE visit (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  job_id TEXT NOT NULL,
  technician_id TEXT NOT NULL,
  date TEXT NOT NULL,                      -- YYYY-MM-DD, Cape Town local date
  start_time TEXT NOT NULL,                -- HH:MM
  duration_minutes INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'Scheduled',
  work_notes TEXT,
  outbound_km REAL,
  return_km REAL,
  round_trip_km REAL,
  km_source TEXT CHECK (km_source IN ('calculated', 'office', 'technician')),
  km_set_by TEXT REFERENCES app_user(id),
  km_set_at INTEGER,
  km_method TEXT,
  km_error TEXT,
  km_attempts INTEGER NOT NULL DEFAULT 0,
  km_next_attempt_at INTEGER,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES app_user(id),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id),
  FOREIGN KEY (business_id, technician_id) REFERENCES app_user(business_id, id)
);

CREATE TABLE visit_stamp (
  id TEXT PRIMARY KEY,
  visit_id TEXT NOT NULL REFERENCES visit(id),
  status TEXT NOT NULL CHECK (status IN ('On my way', 'On site', 'Done')),
  at INTEGER NOT NULL,
  lat REAL,
  lng REAL,
  accuracy_meters REAL
);

CREATE TABLE visit_position (
  visit_id TEXT PRIMARY KEY REFERENCES visit(id),
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  accuracy_meters REAL,
  at INTEGER NOT NULL
);

CREATE TABLE part_order (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  job_id TEXT NOT NULL,
  supplier TEXT NOT NULL,
  supplier_ref TEXT,
  part_number TEXT NOT NULL,
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  order_date TEXT NOT NULL,                -- YYYY-MM-DD
  expected_date TEXT,                      -- YYYY-MM-DD, null if the supplier hasn't said
  arrived_at INTEGER,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES app_user(id),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id)
);

CREATE TABLE visit_part (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  visit_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('used', 'needed')),
  position INTEGER NOT NULL,
  part_number TEXT NOT NULL,
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  part_order_id TEXT,                      -- set once an order line covers this needed part
  item_id TEXT,
  unit_price REAL,
  FOREIGN KEY (business_id, visit_id) REFERENCES visit(business_id, id),
  FOREIGN KEY (business_id, part_order_id) REFERENCES part_order(business_id, id)
);

CREATE TABLE visit_photo (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  visit_id TEXT NOT NULL,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL REFERENCES app_user(id),
  created_at INTEGER NOT NULL,
  FOREIGN KEY (business_id, visit_id) REFERENCES visit(business_id, id)
);

-- Copy every row, parents first.
INSERT INTO job (id, business_id, number, status, customer_id, payer_id, partner_id, service_line, service_suburb, lead_channel, partner_reference,
    payer_reference, warranty, appliance_type, brand, model, serial_number, purchase_date, reported_fault, fault_category, outcome,
    ssc_closed_confirmed, spares_returned, exchange, unit_returned, extras_amount, extras_note, created_at, created_by,
    fee_before_visit, fee_paid_at, in_workshop, closed_on)
  SELECT id, business_id, number, status, customer_id, payer_id, (SELECT partner_id FROM job_partner WHERE job_id = old_job.id), service_line, service_suburb, lead_channel, partner_reference,
    payer_reference, warranty, appliance_type, brand, model, serial_number, purchase_date, reported_fault, fault_category, outcome,
    ssc_closed_confirmed, spares_returned, exchange, unit_returned, extras_amount, extras_note, created_at, created_by,
    fee_before_visit, fee_paid_at, in_workshop, closed_on
  FROM old_job ORDER BY rowid;
INSERT INTO job_event (id, job_id, at, by_user, kind, from_status, to_status, outcome, note)
  SELECT id, job_id, at, by_user, kind, from_status, to_status, outcome, note
  FROM old_job_event ORDER BY rowid;
INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, status, work_notes, outbound_km, return_km,
    round_trip_km, km_source, km_set_by, km_set_at, km_method, km_error, km_attempts, km_next_attempt_at, created_at, created_by)
  SELECT id, business_id, job_id, technician_id, date, start_time, duration_minutes, status, work_notes, outbound_km, return_km,
    round_trip_km, km_source, km_set_by, km_set_at, km_method, km_error, km_attempts, km_next_attempt_at, created_at, created_by
  FROM old_visit ORDER BY rowid;
INSERT INTO visit_stamp (id, visit_id, status, at, lat, lng, accuracy_meters)
  SELECT id, visit_id, status, at, lat, lng, accuracy_meters
  FROM old_visit_stamp ORDER BY rowid;
INSERT INTO visit_position (visit_id, lat, lng, accuracy_meters, at)
  SELECT visit_id, lat, lng, accuracy_meters, at
  FROM old_visit_position ORDER BY rowid;
INSERT INTO part_order (id, business_id, job_id, supplier, supplier_ref, part_number, description, quantity, order_date, expected_date, arrived_at,
    created_at, created_by)
  SELECT id, business_id, job_id, supplier, supplier_ref, part_number, description, quantity, order_date, expected_date, arrived_at,
    created_at, created_by
  FROM old_part_order ORDER BY rowid;
INSERT INTO visit_part (id, business_id, visit_id, kind, position, part_number, description, quantity, part_order_id, item_id, unit_price)
  SELECT id, business_id, visit_id, kind, position, part_number, description, quantity, part_order_id, item_id, unit_price
  FROM old_visit_part ORDER BY rowid;
INSERT INTO visit_photo (id, business_id, visit_id, r2_key, content_type, size_bytes, uploaded_by, created_at)
  SELECT id, business_id, visit_id, r2_key, content_type, size_bytes, uploaded_by, created_at
  FROM old_visit_photo ORDER BY rowid;

DROP TABLE old_visit_photo;
DROP TABLE old_visit_part;
DROP TABLE old_part_order;
DROP TABLE old_visit_position;
DROP TABLE old_visit_stamp;
DROP TABLE old_visit;
DROP TABLE old_job_event;
DROP TABLE old_job;
DROP TABLE job_partner;

-- The old indexes went with their tables.
CREATE INDEX job_by_customer ON job (business_id, customer_id);
CREATE INDEX job_by_payer ON job (business_id, payer_id);
CREATE INDEX job_by_partner ON job (business_id, partner_id);
CREATE INDEX job_by_status ON job (business_id, status);
CREATE INDEX job_event_by_job ON job_event (job_id, at);
CREATE INDEX visit_by_job ON visit (job_id, date, start_time);
CREATE INDEX visit_by_tech_date ON visit (technician_id, date);
CREATE INDEX visit_by_date ON visit (business_id, date);
CREATE INDEX visit_km_due ON visit (km_next_attempt_at) WHERE km_next_attempt_at IS NOT NULL;
CREATE INDEX visit_stamp_by_visit ON visit_stamp (visit_id, at);
CREATE INDEX visit_position_by_time ON visit_position (at);
CREATE INDEX visit_part_by_visit ON visit_part (visit_id, kind, position);
CREATE INDEX visit_photo_by_visit ON visit_photo (visit_id, created_at);
CREATE INDEX part_order_by_job ON part_order (job_id);
CREATE INDEX part_order_outstanding ON part_order (business_id, arrived_at, expected_date);

ALTER TABLE contact DROP COLUMN is_partner;
