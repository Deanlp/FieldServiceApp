-- One row each time a Technician taps On my way / On site / Done, with the
-- phone's location at that moment (null if location was denied or unavailable).
CREATE TABLE visit_stamp (
  id TEXT PRIMARY KEY,
  visit_id TEXT NOT NULL REFERENCES visit(id),
  status TEXT NOT NULL CHECK (status IN ('On my way', 'On site', 'Done')),
  at INTEGER NOT NULL,
  lat REAL,
  lng REAL,
  accuracy_meters REAL
);
CREATE INDEX visit_stamp_by_visit ON visit_stamp (visit_id, at);
