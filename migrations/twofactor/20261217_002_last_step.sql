-- The time step of the last code that signed the user in: a code works once.
ALTER TABLE two_factor ADD COLUMN last_step INTEGER NOT NULL DEFAULT 0;
