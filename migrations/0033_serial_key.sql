-- The serial number as it is matched with that of other jobs: without spaces, dashes and the like, in capitals (#55, ADR 0027).
-- SQLite works it out from serial_number itself, so whatever writes a serial number doesn't have to know about it.
-- `serialKey` in src/domain/serial-number.ts does the same to what somebody types. Change them together.
ALTER TABLE job ADD COLUMN serial_key TEXT GENERATED ALWAYS AS (
  upper(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(serial_number,
    ' ', ''), '-', ''), '.', ''), '/', ''), '_', ''), ':', ''), '#', ''), char(9), ''), char(10), ''), char(160), ''), char(8211), ''), char(8212), ''))
) VIRTUAL;
CREATE INDEX job_serial_key ON job (business_id, serial_key);
