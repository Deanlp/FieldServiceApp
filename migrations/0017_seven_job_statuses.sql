-- Seven job statuses instead of ten (ADR 0011): To book, In progress, To check, Waiting for approval,
-- Waiting for parts, To submit to SMEG, Closed. The fee and the workshop are labels beside them.
-- No table is rebuilt and no row is removed. Timeline entries keep the words that were used at the time.

ALTER TABLE job ADD COLUMN fee_before_visit INTEGER NOT NULL DEFAULT 0;
ALTER TABLE job ADD COLUMN fee_paid_at INTEGER;
ALTER TABLE job ADD COLUMN in_workshop INTEGER NOT NULL DEFAULT 0;
-- The day the Job was closed, YYYY-MM-DD. `outcome` holds the closing reason.
ALTER TABLE job ADD COLUMN closed_on TEXT;

-- Only a Job that nobody has been to yet can still be waiting for the fee.
UPDATE job SET fee_before_visit = 1 WHERE status = 'New' AND warranty = 0 AND partner_id IS NULL;

-- The day of the last move, in Cape Town (UTC+2 all year).
UPDATE job SET closed_on = (
  SELECT date(COALESCE(MAX(e.at), job.created_at) / 1000 + 7200, 'unixepoch') FROM job_event e WHERE e.job_id = job.id AND e.kind = 'status'
) WHERE status IN ('Invoiced', 'Claimed', 'Closed', 'Cancelled');

UPDATE job SET outcome = CASE
  WHEN status = 'Cancelled' THEN 'Cancelled'
  WHEN status IN ('Invoiced', 'Claimed') THEN 'Repaired'
  WHEN outcome = 'Quote declined' THEN 'Client declined'
  WHEN outcome = 'Beyond economic repair' THEN 'Can''t be repaired'
  ELSE COALESCE(outcome, 'Repaired')
END WHERE status IN ('Invoiced', 'Claimed', 'Closed', 'Cancelled');

UPDATE job SET status = CASE
  WHEN status IN ('Invoiced', 'Claimed', 'Closed', 'Cancelled') THEN 'Closed'
  WHEN status = 'Ready to claim' THEN 'To submit to SMEG'
  WHEN status = 'Ready to invoice' THEN 'To check'
  WHEN status = 'Awaiting quote approval' THEN 'Waiting for approval'
  WHEN status = 'Awaiting parts'
    AND EXISTS (SELECT 1 FROM part_order o WHERE o.job_id = job.id)
    AND NOT EXISTS (SELECT 1 FROM part_order o WHERE o.job_id = job.id AND o.arrived_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM visit_part p JOIN visit v ON v.id = p.visit_id WHERE v.job_id = job.id AND p.kind = 'needed' AND p.part_order_id IS NULL) THEN 'To book'
  WHEN status = 'Awaiting parts' THEN 'Waiting for parts'
  WHEN status = 'Scheduled' AND EXISTS (SELECT 1 FROM visit v WHERE v.job_id = job.id AND v.status != 'Done') THEN 'In progress'
  WHEN status = 'Scheduled' AND EXISTS (SELECT 1 FROM visit v WHERE v.job_id = job.id) THEN 'To check'
  ELSE 'To book'
END;
