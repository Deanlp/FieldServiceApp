-- Who added, changed or merged a contact or company, and what it was before (#52). It goes with the contact when that is deleted.
CREATE TABLE contact_event (
  id TEXT PRIMARY KEY,
  business_id TEXT NOT NULL REFERENCES business(id),
  contact_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  by_user TEXT NOT NULL,
  note TEXT NOT NULL,
  FOREIGN KEY (business_id, contact_id) REFERENCES contact(business_id, id) ON DELETE CASCADE,
  FOREIGN KEY (business_id, by_user) REFERENCES app_user(business_id, id)
);
CREATE INDEX contact_event_by_contact ON contact_event (contact_id, at);
