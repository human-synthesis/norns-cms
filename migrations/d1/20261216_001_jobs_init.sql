-- mirrored from migrations/jobs/20261216_001_init.sql by tools/d1-sync.js; edit the source, not this copy
-- Background work that did not succeed at once. A finished job is deleted, so
-- the table holds only what still has to happen and what failed.
CREATE TABLE IF NOT EXISTS jobs (
	id         INTEGER PRIMARY KEY AUTOINCREMENT,
	type       TEXT    NOT NULL,
	label      TEXT    NOT NULL DEFAULT '',       -- what the admin screen shows
	payload    TEXT    NOT NULL,                  -- JSON, sealed with CMS_SECRET
	status     TEXT    NOT NULL DEFAULT 'queued', -- queued | running | failed
	attempts   INTEGER NOT NULL DEFAULT 0,
	error      TEXT    NOT NULL DEFAULT '',
	run_at     INTEGER NOT NULL,
	created_at INTEGER NOT NULL,
	updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS jobs_status_idx ON jobs(status, run_at);
