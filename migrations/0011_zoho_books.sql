-- Ticket 21 (16 · Zoho Books link). ADR 0002, ADR 0005.

-- Where a Contact has been pushed (one way) and how the last push went.
-- One row per Contact per outside system; Bigin will use system = 'bigin'.
-- A row only exists once a push has been asked for: Contacts go to Zoho Books
-- when a Quote or invoice needs them, or when the Office sends them.
CREATE TABLE contact_sync (
  contact_id TEXT NOT NULL REFERENCES contact(id) ON DELETE CASCADE,
  system TEXT NOT NULL,
  external_id TEXT,                 -- e.g. Zoho Books contact_id
  external_person_id TEXT,          -- e.g. Zoho Books primary contact_person_id
  status TEXT NOT NULL CHECK (status IN ('pending', 'ok', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,  -- failed attempts since the last success
  last_error TEXT,
  last_attempt_at INTEGER,
  next_attempt_at INTEGER,          -- null: no automatic retry scheduled
  synced_at INTEGER,
  PRIMARY KEY (contact_id, system)
);
CREATE INDEX contact_sync_due ON contact_sync (status, next_attempt_at);

-- A copy of the Zoho Books item list, refreshed nightly and on demand.
-- Rates are ex-VAT ZAR as Zoho holds them, and are never sent to Technicians.
CREATE TABLE ledger_item (
  item_id TEXT PRIMARY KEY,
  sku TEXT,
  name TEXT NOT NULL,
  description TEXT,
  rate REAL NOT NULL,
  unit TEXT,
  synced_at INTEGER NOT NULL
);
CREATE INDEX ledger_item_by_sku ON ledger_item (sku);
CREATE INDEX ledger_item_by_name ON ledger_item (name);

-- The short-lived Zoho access token, shared by all Worker isolates.
-- The long-lived refresh token is a Worker secret and never stored here.
CREATE TABLE ledger_token (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  access_token TEXT NOT NULL,
  api_domain TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

-- Parts used can now come from the item list; the price is taken from it at close-out.
ALTER TABLE visit_part ADD COLUMN item_id TEXT;
ALTER TABLE visit_part ADD COLUMN unit_price REAL;
