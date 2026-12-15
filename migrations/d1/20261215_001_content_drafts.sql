-- mirrored from migrations/content/20261215_001_drafts.sql by tools/d1-sync.js; edit the source, not this copy
-- A draft beside the live version of a published entry, a version number for
-- the conflict check, and the trash.
--   draft         JSON { title, slug, data, visibility, markets, publishAt? }; NULL = no unpublished changes
--   draft_status  'draft' | 'in_review' while there is a draft
--   version       goes up with every save and status change
ALTER TABLE entries ADD COLUMN draft TEXT;
ALTER TABLE entries ADD COLUMN draft_status TEXT;
ALTER TABLE entries ADD COLUMN draft_at INTEGER;
ALTER TABLE entries ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE entries ADD COLUMN updated_by INTEGER;
ALTER TABLE entries ADD COLUMN deleted_at INTEGER;
