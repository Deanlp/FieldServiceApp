-- Travel km per Visit (ticket 11, #16). Round trip = base -> service address -> base, as two directed legs
-- (docs/research/maps-distance-provider.md). Stored, because the SMEG Warranty Claim is paid months later.
ALTER TABLE visit ADD COLUMN outbound_km REAL;
ALTER TABLE visit ADD COLUMN return_km REAL;
ALTER TABLE visit ADD COLUMN round_trip_km REAL;
-- Where the figure came from: 'calculated' (maps service), 'office' or 'technician' (typed in). NULL: km missing.
ALTER TABLE visit ADD COLUMN km_source TEXT CHECK (km_source IN ('calculated', 'office', 'technician'));
ALTER TABLE visit ADD COLUMN km_set_by TEXT REFERENCES app_user(id);
ALTER TABLE visit ADD COLUMN km_set_at INTEGER;
-- How a calculated figure was worked out (provider and route type), so a claim can be explained later.
ALTER TABLE visit ADD COLUMN km_method TEXT;
-- Lookup state while km is missing: last error, failures so far, and when to try again (NULL: wait for a person).
ALTER TABLE visit ADD COLUMN km_error TEXT;
ALTER TABLE visit ADD COLUMN km_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE visit ADD COLUMN km_next_attempt_at INTEGER;
CREATE INDEX visit_km_due ON visit (km_next_attempt_at) WHERE km_next_attempt_at IS NOT NULL;

-- Visits booked before this change get worked out by the next scheduled run.
UPDATE visit SET km_next_attempt_at = 0;
