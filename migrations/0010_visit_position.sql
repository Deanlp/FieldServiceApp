-- The Technician's latest position while a Visit is "On my way", so the Office can
-- give the Customer an arrival time. One row per Visit, overwritten on every update:
-- no movement history is kept, and the row is deleted when the Technician is on site.
CREATE TABLE visit_position (
  visit_id TEXT PRIMARY KEY REFERENCES visit(id),
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  accuracy_meters REAL,
  at INTEGER NOT NULL
);
CREATE INDEX visit_position_by_time ON visit_position (at);
