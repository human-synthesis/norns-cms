-- mirrored from migrations/twofactor/20261217_002_last_step.sql by tools/d1-sync.js; edit the source, not this copy
-- The time step of the last code that signed the user in: a code works once.
ALTER TABLE two_factor ADD COLUMN last_step INTEGER NOT NULL DEFAULT 0;
