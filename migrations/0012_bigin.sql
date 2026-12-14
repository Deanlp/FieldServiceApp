-- Ticket 25 (20 · Push Contacts one way to Bigin). ADR 0005.

-- Access tokens for each Zoho service, shared by all Worker isolates. Bigin and
-- Zoho Books each have their own refresh token (a Worker secret, never stored here).
CREATE TABLE oauth_token (
  service TEXT PRIMARY KEY,         -- 'zoho_books' or 'bigin'
  access_token TEXT NOT NULL,
  api_domain TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
DROP TABLE ledger_token;            -- replaced by oauth_token; it only held a one-hour cache

-- Which Bigin module the linked record is in: 'Contacts' (a person) or 'Accounts' (an organisation).
-- If a Contact changes kind, the app starts a new record in the other module.
ALTER TABLE contact_sync ADD COLUMN external_module TEXT;
