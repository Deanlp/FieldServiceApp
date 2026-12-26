-- A photo belongs to a job, and to a visit when it was taken on one. It says what is on it, who added it and when (#48).
CREATE TABLE photo (
  id TEXT PRIMARY KEY,                     -- made on the phone, so that a photo that is sent again is known
  business_id TEXT NOT NULL REFERENCES business(id),
  job_id TEXT NOT NULL,
  visit_id TEXT,
  kind TEXT CHECK (kind IN ('plate', 'release', 'fault', 'appliance')), -- PHOTO_KINDS in src/domain/photo.ts. Null until somebody says
  kind_at INTEGER NOT NULL,                -- when it got its kind: of two rating plates, the last one is shown
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  added_by TEXT NOT NULL,
  added_at INTEGER NOT NULL,
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id),
  FOREIGN KEY (business_id, visit_id) REFERENCES visit(business_id, id),
  FOREIGN KEY (business_id, added_by) REFERENCES app_user(business_id, id)
);
CREATE INDEX photo_by_job ON photo (job_id, kind_at);
CREATE INDEX photo_by_visit ON photo (visit_id) WHERE visit_id IS NOT NULL;

-- Every photo so far was taken on a visit. The pictures themselves stay where they are.
INSERT INTO photo (id, business_id, job_id, visit_id, kind, kind_at, r2_key, content_type, size_bytes, added_by, added_at)
  SELECT p.id, p.business_id, v.job_id, p.visit_id, NULL, p.created_at, p.r2_key, p.content_type, p.size_bytes, p.uploaded_by, p.created_at
  FROM visit_photo p JOIN visit v ON v.id = p.visit_id ORDER BY p.rowid;
DROP TABLE visit_photo;
