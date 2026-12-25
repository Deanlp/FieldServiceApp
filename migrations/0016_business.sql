-- Every record belongs to a business (#33, ADR 0010). The app starts with one.
--
-- SQLite can't add a required column that points at another table, or change a unique rule, on a
-- table that holds rows. So the tables are rebuilt: rename the old one, make the new one, copy every
-- row into the first business, then drop the old ones, children first so that nothing cascades.

CREATE TABLE business (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  message_name TEXT NOT NULL,              -- how it signs its messages to clients
  created_at INTEGER NOT NULL
);
INSERT INTO business (id, name, message_name, created_at)
VALUES ('happy-appliances', 'Happy Appliances', 'Happy Appliances', unixepoch() * 1000);

ALTER TABLE app_user RENAME TO old_app_user;
ALTER TABLE sign_in_code RENAME TO old_sign_in_code;
ALTER TABLE user_session RENAME TO old_user_session;
ALTER TABLE contact RENAME TO old_contact;
ALTER TABLE contact_phone RENAME TO old_contact_phone;
ALTER TABLE contact_address RENAME TO old_contact_address;
ALTER TABLE contact_sync RENAME TO old_contact_sync;
ALTER TABLE job RENAME TO old_job;
ALTER TABLE job_event RENAME TO old_job_event;
ALTER TABLE visit RENAME TO old_visit;
ALTER TABLE visit_stamp RENAME TO old_visit_stamp;
ALTER TABLE visit_position RENAME TO old_visit_position;
ALTER TABLE visit_part RENAME TO old_visit_part;
ALTER TABLE visit_photo RENAME TO old_visit_photo;
ALTER TABLE part_order RENAME TO old_part_order;
ALTER TABLE picklist_item RENAME TO old_picklist_item;
ALTER TABLE app_setting RENAME TO old_app_setting;
ALTER TABLE ledger_item RENAME TO old_ledger_item;

-- People who can sign in. The email address is the login, so it is unique across all businesses.
CREATE TABLE app_user (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,              -- stored lower-case
  role TEXT NOT NULL CHECK (role IN ('office', 'technician')),
  is_owner INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  UNIQUE (business_id, id)
);

CREATE TABLE sign_in_code (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_user(id),
  code_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  failed_attempts INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE user_session (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES app_user(id),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE contact (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  kind TEXT NOT NULL CHECK (kind IN ('person', 'organisation')),
  name TEXT NOT NULL,
  email TEXT,                              -- lower-case
  is_partner INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (business_id, id)
);

CREATE TABLE contact_phone (
  contact_id TEXT NOT NULL REFERENCES contact(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  e164 TEXT NOT NULL,                      -- e.g. +27821234567
  national TEXT NOT NULL,                  -- e.g. 0821234567, for searching as typed
  PRIMARY KEY (contact_id, position)
);

CREATE TABLE contact_address (
  contact_id TEXT NOT NULL REFERENCES contact(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  line TEXT NOT NULL,
  suburb TEXT NOT NULL,
  PRIMARY KEY (contact_id, position)
);

CREATE TABLE contact_sync (
  contact_id TEXT NOT NULL REFERENCES contact(id) ON DELETE CASCADE,
  system TEXT NOT NULL,
  external_id TEXT,
  external_person_id TEXT,
  external_module TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'ok', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_attempt_at INTEGER,
  next_attempt_at INTEGER,
  synced_at INTEGER,
  PRIMARY KEY (contact_id, system)
);

-- The links that name business_id too make sure that a job, visit, part or photo can only point at
-- records of its own business.
CREATE TABLE job (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  number INTEGER NOT NULL,
  status TEXT NOT NULL,
  customer_id TEXT NOT NULL,
  payer_id TEXT NOT NULL,
  partner_id TEXT,
  service_line TEXT NOT NULL,
  service_suburb TEXT NOT NULL,
  lead_channel TEXT NOT NULL CHECK (lead_channel IN ('Partner', 'Website', 'Google', 'Repeat', 'Word of mouth', 'Other')),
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
  outcome TEXT,
  ssc_closed_confirmed INTEGER NOT NULL DEFAULT 0,
  spares_returned INTEGER NOT NULL DEFAULT 0,
  exchange INTEGER NOT NULL DEFAULT 0,
  unit_returned INTEGER NOT NULL DEFAULT 0,
  extras_amount REAL NOT NULL DEFAULT 0,
  extras_note TEXT,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES app_user(id),
  UNIQUE (business_id, number),
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, customer_id) REFERENCES contact(business_id, id),
  FOREIGN KEY (business_id, payer_id) REFERENCES contact(business_id, id),
  FOREIGN KEY (business_id, partner_id) REFERENCES contact(business_id, id)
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

CREATE TABLE picklist_item (
  business_id TEXT NOT NULL REFERENCES business(id),
  list TEXT NOT NULL CHECK (list IN ('appliance_type', 'brand', 'fault_category')),
  value TEXT NOT NULL COLLATE NOCASE,
  position INTEGER NOT NULL,
  PRIMARY KEY (business_id, list, value)
);

CREATE TABLE app_setting (
  business_id TEXT NOT NULL REFERENCES business(id),
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  PRIMARY KEY (business_id, key)
);

CREATE TABLE ledger_item (
  business_id TEXT NOT NULL REFERENCES business(id),
  item_id TEXT NOT NULL,
  sku TEXT,
  name TEXT NOT NULL,
  description TEXT,
  rate REAL NOT NULL,
  unit TEXT,
  synced_at INTEGER NOT NULL,
  PRIMARY KEY (business_id, item_id)
);

-- Copy every row, parents first.
INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, created_at)
  SELECT id, 'happy-appliances', name, email, role, is_owner, active, created_at FROM old_app_user ORDER BY rowid;
INSERT INTO sign_in_code (id, user_id, code_hash, created_at, expires_at, used_at, failed_attempts)
  SELECT id, user_id, code_hash, created_at, expires_at, used_at, failed_attempts FROM old_sign_in_code ORDER BY rowid;
INSERT INTO user_session (token_hash, user_id, created_at, expires_at)
  SELECT token_hash, user_id, created_at, expires_at FROM old_user_session ORDER BY rowid;
INSERT INTO contact (id, business_id, kind, name, email, is_partner, created_at, updated_at)
  SELECT id, 'happy-appliances', kind, name, email, is_partner, created_at, updated_at FROM old_contact ORDER BY rowid;
INSERT INTO contact_phone (contact_id, position, e164, national)
  SELECT contact_id, position, e164, national FROM old_contact_phone ORDER BY rowid;
INSERT INTO contact_address (contact_id, position, line, suburb)
  SELECT contact_id, position, line, suburb FROM old_contact_address ORDER BY rowid;
INSERT INTO contact_sync (contact_id, system, external_id, external_person_id, external_module, status, attempts, last_error, last_attempt_at, next_attempt_at, synced_at)
  SELECT contact_id, system, external_id, external_person_id, external_module, status, attempts, last_error, last_attempt_at, next_attempt_at, synced_at FROM old_contact_sync ORDER BY rowid;
INSERT INTO job (id, business_id, number, status, customer_id, payer_id, partner_id, service_line, service_suburb, lead_channel, partner_reference, payer_reference,
    warranty, appliance_type, brand, model, serial_number, purchase_date, reported_fault, fault_category, outcome, ssc_closed_confirmed, spares_returned, exchange,
    unit_returned, extras_amount, extras_note, created_at, created_by)
  SELECT id, 'happy-appliances', number, status, customer_id, payer_id, partner_id, service_line, service_suburb, lead_channel, partner_reference, payer_reference,
    warranty, appliance_type, brand, model, serial_number, purchase_date, reported_fault, fault_category, outcome, ssc_closed_confirmed, spares_returned, exchange,
    unit_returned, extras_amount, extras_note, created_at, created_by FROM old_job ORDER BY rowid;
INSERT INTO job_event (id, job_id, at, by_user, kind, from_status, to_status, outcome, note)
  SELECT id, job_id, at, by_user, kind, from_status, to_status, outcome, note FROM old_job_event ORDER BY rowid;
INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, status, work_notes, outbound_km, return_km, round_trip_km, km_source,
    km_set_by, km_set_at, km_method, km_error, km_attempts, km_next_attempt_at, created_at, created_by)
  SELECT id, 'happy-appliances', job_id, technician_id, date, start_time, duration_minutes, status, work_notes, outbound_km, return_km, round_trip_km, km_source,
    km_set_by, km_set_at, km_method, km_error, km_attempts, km_next_attempt_at, created_at, created_by FROM old_visit ORDER BY rowid;
INSERT INTO visit_stamp (id, visit_id, status, at, lat, lng, accuracy_meters)
  SELECT id, visit_id, status, at, lat, lng, accuracy_meters FROM old_visit_stamp ORDER BY rowid;
INSERT INTO visit_position (visit_id, lat, lng, accuracy_meters, at)
  SELECT visit_id, lat, lng, accuracy_meters, at FROM old_visit_position ORDER BY rowid;
INSERT INTO part_order (id, business_id, job_id, supplier, supplier_ref, part_number, description, quantity, order_date, expected_date, arrived_at, created_at, created_by)
  SELECT id, 'happy-appliances', job_id, supplier, supplier_ref, part_number, description, quantity, order_date, expected_date, arrived_at, created_at, created_by FROM old_part_order ORDER BY rowid;
INSERT INTO visit_part (id, business_id, visit_id, kind, position, part_number, description, quantity, part_order_id, item_id, unit_price)
  SELECT id, 'happy-appliances', visit_id, kind, position, part_number, description, quantity, part_order_id, item_id, unit_price FROM old_visit_part ORDER BY rowid;
INSERT INTO visit_photo (id, business_id, visit_id, r2_key, content_type, size_bytes, uploaded_by, created_at)
  SELECT id, 'happy-appliances', visit_id, r2_key, content_type, size_bytes, uploaded_by, created_at FROM old_visit_photo ORDER BY rowid;
INSERT INTO picklist_item (business_id, list, value, position)
  SELECT 'happy-appliances', list, value, position FROM old_picklist_item ORDER BY rowid;
-- 'app_name' is left behind: the business has a name now.
INSERT INTO app_setting (business_id, key, value)
  SELECT 'happy-appliances', key, value FROM old_app_setting WHERE key != 'app_name' ORDER BY rowid;
INSERT INTO ledger_item (business_id, item_id, sku, name, description, rate, unit, synced_at)
  SELECT 'happy-appliances', item_id, sku, name, description, rate, unit, synced_at FROM old_ledger_item ORDER BY rowid;

-- Children first: dropping a parent deletes its rows, and the old contact tables cascade.
DROP TABLE old_visit_photo;
DROP TABLE old_visit_part;
DROP TABLE old_part_order;
DROP TABLE old_visit_position;
DROP TABLE old_visit_stamp;
DROP TABLE old_visit;
DROP TABLE old_job_event;
DROP TABLE old_job;
DROP TABLE old_contact_sync;
DROP TABLE old_contact_address;
DROP TABLE old_contact_phone;
DROP TABLE old_contact;
DROP TABLE old_user_session;
DROP TABLE old_sign_in_code;
DROP TABLE old_app_user;
DROP TABLE old_picklist_item;
DROP TABLE old_app_setting;
DROP TABLE old_ledger_item;

-- The old indexes went with their tables.
CREATE INDEX sign_in_code_by_user ON sign_in_code (user_id, created_at);
CREATE INDEX user_session_by_user ON user_session (user_id);
CREATE INDEX user_session_by_expiry ON user_session (expires_at);
CREATE INDEX contact_by_name ON contact (business_id, name);
CREATE INDEX contact_by_email ON contact (business_id, email);
CREATE INDEX contact_phone_by_e164 ON contact_phone (e164);
CREATE INDEX contact_sync_due ON contact_sync (status, next_attempt_at);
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
CREATE INDEX ledger_item_by_sku ON ledger_item (business_id, sku);
CREATE INDEX ledger_item_by_name ON ledger_item (business_id, name);
