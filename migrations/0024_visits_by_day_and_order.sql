-- A visit has a day, a technician and a place in that technician's day (#45, ADR 0007), and is Planned or Done.
-- start_time and duration_minutes keep what older visits had. Nothing reads or asks for them any more.

ALTER TABLE visit ADD COLUMN position INTEGER NOT NULL DEFAULT 0;

-- The order people saw until now becomes the order of the stops.
UPDATE visit SET position = ranked.place
FROM (SELECT id, ROW_NUMBER() OVER (PARTITION BY technician_id, date ORDER BY start_time, created_at, id) AS place FROM visit) AS ranked
WHERE ranked.id = visit.id;

-- "On my way" and "On site" are gone. "On the way" is a message to the client now.
UPDATE visit SET status = 'Planned' WHERE status != 'Done';

-- With them go the places where a phone was. When a report came in is in the job's history.
DROP TABLE visit_position;
DROP TABLE visit_stamp;

DROP INDEX visit_by_job;
CREATE INDEX visit_by_job ON visit (job_id, date, position);
DROP INDEX visit_by_tech_date;
CREATE INDEX visit_by_tech_date ON visit (technician_id, date, position);
