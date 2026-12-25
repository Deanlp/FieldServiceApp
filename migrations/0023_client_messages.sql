-- A client message that somebody opened in their own WhatsApp (#42). The app doesn't send it, so it can't say that it went.
CREATE TABLE client_message (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  job_id TEXT NOT NULL,
  kind TEXT NOT NULL,                      -- a key of MESSAGE_KINDS, such as "booked"
  contact_id TEXT NOT NULL,
  to_name TEXT NOT NULL,                   -- as it was then
  to_phone TEXT NOT NULL,                  -- e.g. +27821234567
  text TEXT NOT NULL,                      -- the final text, with what the person changed
  opened_at INTEGER NOT NULL,
  opened_by TEXT NOT NULL,
  FOREIGN KEY (business_id, job_id) REFERENCES job(business_id, id),
  FOREIGN KEY (business_id, contact_id) REFERENCES contact(business_id, id),
  FOREIGN KEY (business_id, opened_by) REFERENCES app_user(business_id, id)
);
CREATE INDEX client_message_by_job ON client_message (job_id, opened_at);
