-- What each AI model answered to the made-up messages in src/domain/sample-messages.ts (#81).
-- It holds nothing of a business or a client, so it belongs to no business.
CREATE TABLE reader_trial (
  trial INTEGER NOT NULL,
  model TEXT NOT NULL,
  message TEXT NOT NULL,        -- the name of the made-up message
  answer TEXT,                  -- as JSON; empty when there was none
  problem TEXT,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  took_ms INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL,
  tried_at INTEGER NOT NULL,
  PRIMARY KEY (trial, model, message)
);
