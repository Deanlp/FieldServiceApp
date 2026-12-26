-- A visit report says how the visit ended, and is saved once however often a phone sends it (#47).

-- One of VISIT_RESULTS in src/domain/job-lifecycle.ts. Null until the report is in, and for visits from Bigin.
ALTER TABLE visit ADD COLUMN result TEXT CHECK (result IN ('Finished', 'Parts needed', 'Taken to the workshop', 'Nobody home', 'Can''t be repaired'));
-- Made on the phone, so that a report that is sent again is known.
ALTER TABLE visit ADD COLUMN report_id TEXT;
-- 0 between saving a report and moving its job along. If it stops there, the next try goes on from there.
ALTER TABLE visit ADD COLUMN job_moved INTEGER NOT NULL DEFAULT 1;
CREATE UNIQUE INDEX visit_by_report ON visit (business_id, report_id);

-- Until now, a report without parts needed counted as finished.
UPDATE visit SET result = CASE WHEN EXISTS (SELECT 1 FROM visit_part WHERE visit_id = visit.id AND kind = 'needed') THEN 'Parts needed' ELSE 'Finished' END
WHERE status = 'Done' AND NOT EXISTS (SELECT 1 FROM visit_bigin WHERE visit_id = visit.id);

-- A part that is needed again, because the one that arrived was the wrong one.
ALTER TABLE visit_part ADD COLUMN wrong_order_id TEXT REFERENCES part_order(id);
CREATE INDEX visit_part_by_wrong_order ON visit_part (wrong_order_id) WHERE wrong_order_id IS NOT NULL;
CREATE INDEX visit_part_by_order ON visit_part (part_order_id) WHERE part_order_id IS NOT NULL;
-- A fitted part is now linked to its order, where it was found by its number before.
UPDATE visit_part SET part_order_id = (
  SELECT o.id FROM part_order o JOIN visit v ON v.job_id = o.job_id
  WHERE v.id = visit_part.visit_id AND lower(o.part_number) = lower(visit_part.part_number) AND o.arrived_at IS NOT NULL ORDER BY o.created_at, o.id LIMIT 1
) WHERE kind = 'used';

-- Why the office should look at a job: a report came in for a visit that it had changed meanwhile.
ALTER TABLE job ADD COLUMN look_at TEXT;

-- Who had a visit before the office gave it to somebody else or took it off, so that their report still finds its job.
CREATE TABLE visit_before (
  visit_id TEXT NOT NULL,                  -- the visit itself may be gone
  technician_id TEXT NOT NULL,
  business_id TEXT NOT NULL REFERENCES business(id),
  job_id TEXT NOT NULL,
  date TEXT NOT NULL,
  PRIMARY KEY (visit_id, technician_id),
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id),
  FOREIGN KEY (business_id, technician_id) REFERENCES app_user(business_id, id)
);
