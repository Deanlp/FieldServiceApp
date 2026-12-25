-- A phone number for each person who can sign in, and when they last did (#36).
ALTER TABLE app_user ADD COLUMN phone TEXT;              -- E.164, e.g. +27821234567
ALTER TABLE app_user ADD COLUMN last_sign_in_at INTEGER;

UPDATE app_user SET last_sign_in_at = (SELECT MAX(s.created_at) FROM user_session s WHERE s.user_id = app_user.id);
