-- mirrored from migrations/auth/20261217_001_hashed_sessions.sql by tools/d1-sync.js; edit the source, not this copy
-- sessions.id used to be the cookie's token itself; from now on it is the
-- token's SHA-256. Old rows hold usable tokens, so they go: everyone signs in
-- again once.
DELETE FROM sessions;
