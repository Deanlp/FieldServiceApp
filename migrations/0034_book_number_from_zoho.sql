-- Which document in Zoho Books a number was read from (#56, ADR 0028). Empty for a number that somebody typed, which reading never changes.
-- With it, reading again finds the number back when the document got another job or another number.
ALTER TABLE book_number ADD COLUMN zoho_id TEXT;
CREATE UNIQUE INDEX book_number_zoho ON book_number (business_id, kind, zoho_id) WHERE zoho_id IS NOT NULL;
