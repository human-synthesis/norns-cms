-- mirrored from migrations/content/20261216_002_search.sql by tools/d1-sync.js; edit the source, not this copy
-- Full-text search: one row per entry (rowid = entries.id) with the text of
-- the entry itself, never of unpublished changes. Kept by EntriesRepo.index().
-- Entries that were there before are found by title until they are saved again
-- or Admin → Maintenance → Re-render all has run.
CREATE VIRTUAL TABLE IF NOT EXISTS entries_fts USING fts5(title, body, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3');
INSERT INTO entries_fts (rowid, title, body) SELECT id, title, '' FROM entries;
