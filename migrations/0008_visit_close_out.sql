-- What the Technician records when finishing a Visit.
ALTER TABLE visit ADD COLUMN work_notes TEXT;

-- Parts fitted on this Visit ('used') or still needed to finish the repair ('needed').
CREATE TABLE visit_part (
  id TEXT PRIMARY KEY,
  visit_id TEXT NOT NULL REFERENCES visit(id),
  kind TEXT NOT NULL CHECK (kind IN ('used', 'needed')),
  position INTEGER NOT NULL,
  part_number TEXT NOT NULL,
  description TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0)
);
CREATE INDEX visit_part_by_visit ON visit_part (visit_id, kind, position);

-- Photos live privately in R2; this table says whose they are.
CREATE TABLE visit_photo (
  id TEXT PRIMARY KEY,
  visit_id TEXT NOT NULL REFERENCES visit(id),
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  uploaded_by TEXT NOT NULL REFERENCES app_user(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX visit_photo_by_visit ON visit_photo (visit_id, created_at);
