-- One record per part on a job, from needed to fitted, with who moved it when (#53, ADR 0025).
CREATE TABLE part (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  job_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Needed', 'Quoted', 'Approved', 'Ordered', 'Arrived', 'Fitted')),
  part_number TEXT NOT NULL,               -- empty when nobody knows it
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  supplier TEXT,
  order_number TEXT,                       -- of the purchase order in Zoho Books
  expected_date TEXT,                      -- YYYY-MM-DD, null if the supplier hasn't said
  item_id TEXT,                            -- when it was picked from the Zoho Books item list
  UNIQUE (business_id, id),
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id)
);
CREATE INDEX part_by_job ON part (job_id, status);
CREATE INDEX part_open ON part (business_id, status) WHERE status != 'Fitted';

-- Every step of a part. What a visit report says about parts is here too, under its visit.
CREATE TABLE part_event (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  part_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  by_user TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('Needed', 'Quoted', 'Approved', 'Ordered', 'Arrived', 'Fitted')),
  visit_id TEXT,
  wrong INTEGER NOT NULL DEFAULT 0 CHECK (wrong = 0 OR status = 'Needed'), -- needed again, because it was the wrong part
  note TEXT,                               -- what was wrong with it
  FOREIGN KEY (business_id, part_id) REFERENCES part(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, visit_id) REFERENCES visit(business_id, id),
  FOREIGN KEY (business_id, by_user) REFERENCES app_user(business_id, id)
);
CREATE INDEX part_event_by_part ON part_event (part_id);
CREATE INDEX part_event_by_visit ON part_event (visit_id) WHERE visit_id IS NOT NULL;

-- A wrong part and the order that replaced it are one part. `part_id` is the first order for it, and `turn` counts the orders.
CREATE TABLE old_turn (order_id TEXT PRIMARY KEY, part_id TEXT NOT NULL, turn INTEGER NOT NULL);
INSERT OR IGNORE INTO old_turn
  WITH RECURSIVE again (order_id, part_id, turn) AS (
    SELECT o.id, o.id, 0 FROM part_order o WHERE NOT EXISTS (SELECT 1 FROM visit_part w WHERE w.part_order_id = o.id AND w.wrong_order_id IS NOT NULL)
    UNION ALL
    SELECT w.part_order_id, a.part_id, a.turn + 1 FROM again a JOIN visit_part w ON w.wrong_order_id = a.order_id WHERE w.part_order_id IS NOT NULL AND a.turn < 50
  )
  SELECT order_id, part_id, turn FROM again;

-- The order that counts now is the last one. Without one, what the technician still needs.
INSERT INTO part (id, business_id, job_id, status, part_number, description, quantity, supplier, order_number, expected_date, item_id)
  SELECT t.part_id, o.business_id, o.job_id,
    CASE WHEN EXISTS (SELECT 1 FROM visit_part w WHERE w.wrong_order_id = o.id) THEN 'Needed'
         WHEN EXISTS (SELECT 1 FROM visit_part u WHERE u.part_order_id = o.id AND u.kind = 'used') THEN 'Fitted'
         WHEN o.arrived_at IS NOT NULL THEN 'Arrived' ELSE 'Ordered' END,
    o.part_number, o.description, o.quantity, o.supplier, o.supplier_ref, o.expected_date,
    (SELECT n.item_id FROM visit_part n WHERE n.part_order_id = o.id AND n.item_id IS NOT NULL LIMIT 1)
  FROM old_turn t JOIN part_order o ON o.id = t.order_id
  WHERE t.turn = (SELECT MAX(turn) FROM old_turn l WHERE l.part_id = t.part_id) GROUP BY t.part_id ORDER BY o.created_at, o.rowid;
INSERT INTO part (id, business_id, job_id, status, part_number, description, quantity, item_id)
  SELECT p.id, p.business_id, v.job_id, CASE p.kind WHEN 'used' THEN 'Fitted' ELSE 'Needed' END, p.part_number, p.description, p.quantity, p.item_id
  FROM visit_part p JOIN visit v ON v.id = p.visit_id WHERE p.part_order_id IS NULL AND p.wrong_order_id IS NULL ORDER BY v.date, v.position, p.position, p.rowid;
-- Bigin says only that there are parts, not which: one part per job, like any other from now on.
INSERT INTO part (id, business_id, job_id, status, part_number, description, quantity)
  SELECT 'bigin-' || job_id, business_id, job_id, part_status, '', 'Parts from Bigin', 1 FROM job_bigin WHERE part_status IS NOT NULL;

-- What happened to each, in order. What a report said has the time of its visit's day.
INSERT INTO part_event (id, business_id, part_id, at, by_user, status, visit_id, wrong)
  SELECT id, business_id, part_id, at, by_user, status, visit_id, wrong FROM (
    SELECT 'n-' || p.id AS id, p.business_id, COALESCE(t.part_id, p.id) AS part_id, unixepoch(v.date) * 1000 AS at, v.technician_id AS by_user,
      CASE p.kind WHEN 'used' THEN 'Fitted' ELSE 'Needed' END AS status, p.visit_id, 0 AS wrong,
      COALESCE(t.turn, 0) * 10 + CASE p.kind WHEN 'used' THEN 3 ELSE 0 END AS step
      FROM visit_part p JOIN visit v ON v.id = p.visit_id LEFT JOIN old_turn t ON t.order_id = p.part_order_id WHERE p.wrong_order_id IS NULL
    UNION ALL
    SELECT 'w-' || p.id, p.business_id, t.part_id, unixepoch(v.date) * 1000, v.technician_id, 'Needed', p.visit_id, 1, t.turn * 10 + 4
      FROM visit_part p JOIN visit v ON v.id = p.visit_id JOIN old_turn t ON t.order_id = p.wrong_order_id
    UNION ALL
    SELECT 'o-' || o.id, o.business_id, t.part_id, o.created_at, o.created_by, 'Ordered', NULL, 0, t.turn * 10 + 1 FROM part_order o JOIN old_turn t ON t.order_id = o.id
    UNION ALL
    SELECT 'a-' || o.id, o.business_id, t.part_id, o.arrived_at, o.created_by, 'Arrived', NULL, 0, t.turn * 10 + 2 FROM part_order o JOIN old_turn t ON t.order_id = o.id WHERE o.arrived_at IS NOT NULL
    UNION ALL
    SELECT 'b-' || b.job_id, b.business_id, 'bigin-' || b.job_id, b.copied_at, j.created_by, b.part_status, NULL, 0, 0 FROM job_bigin b JOIN job j ON j.id = b.job_id WHERE b.part_status IS NOT NULL
  ) ORDER BY part_id, step, at;
ALTER TABLE job_bigin DROP COLUMN part_status;

DROP TABLE old_turn;
DROP TABLE visit_part;
DROP TABLE part_order;
