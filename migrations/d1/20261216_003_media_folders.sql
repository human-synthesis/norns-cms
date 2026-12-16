-- mirrored from migrations/media/20261216_003_folders.sql by tools/d1-sync.js; edit the source, not this copy
-- A folder is only a name on the file; it does not change the address.
-- `version` counts replacements: the address stays, ?v= tells browsers apart.
ALTER TABLE media ADD COLUMN folder TEXT NOT NULL DEFAULT '';
ALTER TABLE media ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS media_folder_idx ON media(folder, id);
