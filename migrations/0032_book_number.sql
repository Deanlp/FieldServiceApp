-- The numbers of a job's quotes, invoices and purchase orders in Zoho Books, typed by hand (#54, ADR 0026). Never a price.
CREATE TABLE book_number (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('Quote', 'Invoice', 'Purchase order')),
  number TEXT NOT NULL,
  UNIQUE (job_id, kind, number),
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id)
);
