-- Parts the Office has ordered for a Job, one row per part line.
CREATE TABLE part_order (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES job(id),
  supplier TEXT NOT NULL,
  supplier_ref TEXT,
  part_number TEXT NOT NULL,
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  order_date TEXT NOT NULL,            -- YYYY-MM-DD
  expected_date TEXT,                  -- YYYY-MM-DD, null if the supplier hasn't said
  arrived_at INTEGER,
  created_at INTEGER NOT NULL,
  created_by TEXT NOT NULL REFERENCES app_user(id)
);
CREATE INDEX part_order_by_job ON part_order (job_id);
CREATE INDEX part_order_outstanding ON part_order (arrived_at, expected_date);

-- A part a Technician said was still needed is "ordered" once an order line points at it.
ALTER TABLE visit_part ADD COLUMN part_order_id TEXT REFERENCES part_order(id);
