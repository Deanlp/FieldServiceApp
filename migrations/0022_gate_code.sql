-- What the technician needs to get in at the address (#40). Wiped when the job closes, and never in its history.
ALTER TABLE job ADD COLUMN gate_code TEXT;
