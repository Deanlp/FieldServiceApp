-- Ticket 19 (14 · Warranty Claim readiness). What SMEG pays on, tracked per Warranty Job.
ALTER TABLE job ADD COLUMN ssc_closed_confirmed INTEGER NOT NULL DEFAULT 0;  -- SSC portal shows "Closed confirmed"
ALTER TABLE job ADD COLUMN spares_returned INTEGER NOT NULL DEFAULT 0;       -- used warranty spares sent back to SMEG
ALTER TABLE job ADD COLUMN exchange INTEGER NOT NULL DEFAULT 0;              -- an exchange or loan unit was used
ALTER TABLE job ADD COLUMN unit_returned INTEGER NOT NULL DEFAULT 0;         -- ... and has gone back to SMEG
-- Manual Extras (ZAR, ex-VAT) until typed Extras are built.
ALTER TABLE job ADD COLUMN extras_amount REAL NOT NULL DEFAULT 0;
ALTER TABLE job ADD COLUMN extras_note TEXT;
