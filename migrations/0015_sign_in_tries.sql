-- Sign-in tries per network address and hour. Old rows are deleted every night.
CREATE TABLE sign_in_try (
  network TEXT NOT NULL,
  hour INTEGER NOT NULL,               -- hours since 1970
  tries INTEGER NOT NULL,
  PRIMARY KEY (network, hour)
);
CREATE INDEX user_session_by_expiry ON user_session (expires_at);
