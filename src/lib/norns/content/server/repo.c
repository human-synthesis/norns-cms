export type EntryRow =
	id: number
	type: string
	locale: string
	slug: string
	status: string
	visibility: string
	title: string
	data: string
	rendered: string
	markets: string
	translation_group: number | null
	translation_of: number | null
	source_updated_at: number | null
	author_id: number | null
	published_at: number | null
	created_at: number
	updated_at: number
	draft: string | null
	draft_status: string | null
	draft_at: number | null
	version: number
	updated_by: number | null
	deleted_at: number | null

// The unpublished changes of a published entry.
export type Draft =
	title: string
	slug: string
	data: Record<string, any>
	visibility: string
	markets: string[]
	publishAt?: number

// `draft` is only filled in by get() and byId(); elsewhere has_draft says
// whether there is one, so unpublished text never travels with a live entry.
export type Entry = Omit<EntryRow, 'data' | 'rendered' | 'markets' | 'draft'> & { data: Record<string, any>, rendered: Record<string, any>, markets: string[], draft: Draft | null, has_draft: boolean }

export type Content =
	title: string
	slug: string
	data: Record<string, any>
	rendered: Record<string, any>
	visibility: string
	markets: string[]

type Statement = [string, any[]]

// What someone typed → an FTS5 query: every word, the last letters of each
// may be missing. Null when there is nothing to look for.
export matchQuery := (q: string): string | null =>
	words := String(q ?? '').match(/[\p{L}\p{N}]+/gu) ?? []
	return null unless words.length
	words.slice(0, 12).map((w) => `"${w}"*`).join(' ')

export type ListOpts =
	status?: string            // draft | in_review | published | scheduled | live | edited | trash
	q?: string
	limit?: number
	offset?: number
	authorId?: number
	visibility?: string
	termId?: number
	featured?: boolean
	excludeIds?: number[]
	ids?: number[]
	locale?: string            // one language
	market?: string            // only entries available in this localisation
	order?: string             // updated | published | title
	dir?: string               // asc | desc, for title and updated
	brief?: boolean            // no data, rendered HTML or draft: for lists of titles

parse := (row: any): Entry | undefined =>
	return undefined unless row
	{ ...row, data: JSON.parse(row.data || '{}'), rendered: JSON.parse(row.rendered || '{}'), markets: JSON.parse(row.markets || '[]'), draft: null, has_draft: !!row.draft }

parseFull := (row: any): Entry | undefined =>
	return undefined unless row
	{ ...parse(row) as Entry, draft: row.draft ? JSON.parse(row.draft) : null }

// "live" = what the public may see: published and not scheduled for later.
LIVE := "status = 'published' AND (published_at IS NULL OR published_at <= ?)"
REVIEW := "(status = 'in_review' OR draft_status = 'in_review')"
BRIEF := 'id, type, locale, slug, status, visibility, title, markets, translation_group, translation_of, source_updated_at, author_id, published_at, created_at, updated_at, draft IS NOT NULL AS draft, draft_status, draft_at, version, updated_by, deleted_at'

// The only place SQL for entries and revisions lives. `db` is the async
// surface from auth/server/db.js (SQLite locally, D1 on Workers).
export class EntriesRepo
	db: any
	constructor(@db: any)

	where(type: string | null, opts: ListOpts)
		where := [opts.status === 'trash' ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'] as string[]
		params := [] as any[]
		if type
			where.push 'type = ?'
			params.push type
		if opts.status === 'live'
			where.push LIVE
			params.push Date.now()
		else if opts.status === 'scheduled'
			where.push "status = 'published' AND published_at > ?"
			params.push Date.now()
		else if opts.status === 'published'
			where.push LIVE
			params.push Date.now()
		else if opts.status === 'in_review'
			where.push REVIEW
		else if opts.status === 'edited'
			where.push 'draft IS NOT NULL'
		else if opts.status && opts.status !== 'trash'
			where.push 'status = ?'
			params.push opts.status
		if opts.q
			words := matchQuery opts.q
			where.push `(title LIKE ? OR slug LIKE ?${words ? ' OR id IN (SELECT rowid FROM entries_fts WHERE entries_fts MATCH ?)' : ''})`
			params.push `%${opts.q}%`, `%${opts.q}%`
			params.push words if words
		if opts.authorId
			where.push 'author_id = ?'
			params.push opts.authorId
		if opts.visibility
			where.push 'visibility = ?'
			params.push opts.visibility
		if opts.termId
			where.push 'id IN (SELECT entry_id FROM entry_terms WHERE term_id = ?)'
			params.push opts.termId
		if opts.featured
			where.push "json_extract(data, '$.featured') = 1"
		if opts.excludeIds?.length
			where.push `id NOT IN (${opts.excludeIds.map(=> '?').join(',')})`
			params.push ...opts.excludeIds
		if opts.locale
			where.push 'locale = ?'
			params.push opts.locale
		if opts.market
			where.push "(markets = '[]' OR EXISTS (SELECT 1 FROM json_each(entries.markets) WHERE value = ?))"
			params.push opts.market
		if opts.ids
			return { sql: '1 = 0', params: [] } unless opts.ids.length
			where.push `id IN (${opts.ids.map(=> '?').join(',')})`
			params.push ...opts.ids
		{ sql: where.join(' AND '), params }

	orderBy(opts: ListOpts)
		return 'COALESCE(published_at, updated_at) DESC, id DESC' if opts.order === 'published'
		return `title COLLATE NOCASE ${opts.dir === 'desc' ? 'DESC' : 'ASC'}` if opts.order === 'title'
		return 'COALESCE(draft_at, updated_at) ASC, id ASC' if opts.order === 'updated' && opts.dir === 'asc'
		return 'deleted_at DESC, id DESC' if opts.status === 'trash'
		'COALESCE(draft_at, updated_at) DESC, id DESC'

	async list(type: string | null, opts: ListOpts = {}): Promise<Entry[]>
		{ sql, params } := @where type, opts
		rows := await @db.all `SELECT ${opts.brief ? BRIEF : '*'} FROM entries WHERE ${sql} ORDER BY ${@orderBy opts} LIMIT ? OFFSET ?`, [...params, opts.limit ?? 50, opts.offset ?? 0]
		rows.map((r: any) => parse(r) as Entry)

	async count(type: string | null, opts: ListOpts = {}): Promise<number>
		{ sql, params } := @where type, opts
		row := await @db.get `SELECT COUNT(*) AS n FROM entries WHERE ${sql}`, params
		Number(row?.n ?? 0)

	// Public full-text search, best match first. A match in the title counts
	// ten times. Excerpts mark the words found with \u0001 … \u0002.
	async search(q: string, opts: { locale: string, market?: string | null, limit: number, offset: number }): Promise<{ total: number, hits: any[] }>
		words := matchQuery q
		return { total: 0, hits: [] } unless words
		{ sql, params } := @where null, { status: 'live', visibility: 'public', locale: opts.locale, market: opts.market ?? undefined }
		from := `FROM entries_fts JOIN entries ON entries.id = entries_fts.rowid WHERE entries_fts MATCH ? AND ${sql.replaceAll(/\btitle\b/g, 'entries.title')}`
		hits := await @db.all `SELECT entries.id, entries.type, entries.locale, entries.slug, entries.title, snippet(entries_fts, 1, char(1), char(2), '…', 28) AS excerpt ${from} ORDER BY bm25(entries_fts, 10.0, 1.0) LIMIT ? OFFSET ?`, [words, ...params, opts.limit, opts.offset]
		row := await @db.get `SELECT COUNT(*) AS n ${from}`, [words, ...params]
		{ total: Number(row?.n ?? 0), hits }

	async index(id: number, title: string, body: string): Promise<void>
		await @db.batch [
			['DELETE FROM entries_fts WHERE rowid = ?', [id]]
			['INSERT INTO entries_fts (rowid, title, body) VALUES (?, ?, ?)', [id, title, body.slice(0, 200_000)]]
		]
		return

	async countsByType(): Promise<any[]>
		await @db.all `SELECT type, COUNT(*) AS total, SUM(${LIVE}) AS live, SUM(${REVIEW}) AS review FROM entries WHERE deleted_at IS NULL GROUP BY type`, [Date.now()]

	async statusCounts(type: string): Promise<Record<string, number>>
		now := Date.now()
		row := await @db.get `SELECT SUM(deleted_at IS NULL) AS "all", SUM(deleted_at IS NOT NULL) AS trash, SUM(deleted_at IS NULL AND status = 'draft') AS draft, SUM(deleted_at IS NULL AND ${REVIEW}) AS in_review, SUM(deleted_at IS NULL AND status = 'published' AND published_at > ?) AS scheduled, SUM(deleted_at IS NULL AND ${LIVE}) AS published, SUM(deleted_at IS NULL AND draft IS NOT NULL) AS edited FROM entries WHERE type = ?`, [now, now, type]
		Object.fromEntries Object.entries(row ?? {}).map(([k, v]) => [k, Number(v ?? 0)])

	async recent(limit: number): Promise<Entry[]>
		rows := await @db.all `SELECT ${BRIEF} FROM entries WHERE deleted_at IS NULL ORDER BY COALESCE(draft_at, updated_at) DESC LIMIT ?`, [limit]
		rows.map((r: any) => parse(r) as Entry)

	async get(type: string, id: number): Promise<Entry | undefined>
		parseFull await @db.get('SELECT * FROM entries WHERE type = ? AND id = ? AND deleted_at IS NULL', [type, id])

	async byId(id: number): Promise<Entry | undefined>
		parseFull await @db.get('SELECT * FROM entries WHERE id = ? AND deleted_at IS NULL', [id])

	async trashed(id: number): Promise<Entry | undefined>
		parseFull await @db.get('SELECT * FROM entries WHERE id = ? AND deleted_at IS NOT NULL', [id])

	async trashedBefore(time: number): Promise<Entry[]>
		rows := await @db.all 'SELECT * FROM entries WHERE deleted_at < ?', [time]
		rows.map((r: any) => parse(r) as Entry)

	async bySlug(type: string, slug: string, liveOnly: boolean, locale: string): Promise<Entry | undefined>
		if liveOnly
			parse await @db.get(`SELECT * FROM entries WHERE type = ? AND locale = ? AND slug = ? AND deleted_at IS NULL AND ${LIVE}`, [type, locale, slug, Date.now()])
		else
			parse await @db.get('SELECT * FROM entries WHERE type = ? AND locale = ? AND slug = ? AND deleted_at IS NULL', [type, locale, slug])

	async bySlugs(type: string, slugs: string[], locale: string): Promise<Entry[]>
		return [] unless slugs.length
		rows := await @db.all `SELECT * FROM entries WHERE type = ? AND locale = ? AND slug IN (${slugs.map(=> '?').join(',')}) AND deleted_at IS NULL AND ${LIVE}`, [type, locale, ...slugs, Date.now()]
		rows.map((r: any) => parse(r) as Entry)

	async slugTaken(type: string, locale: string, slug: string, excludeId: number | null): Promise<boolean>
		row := await @db.get 'SELECT id FROM entries WHERE type = ? AND locale = ? AND slug = ? AND id != ?', [type, locale, slug, excludeId ?? -1]
		!!row

	// Every entry of a translation group (any status), oldest first.
	async group(groupId: number): Promise<Entry[]>
		rows := await @db.all 'SELECT * FROM entries WHERE translation_group = ? AND deleted_at IS NULL ORDER BY id', [groupId]
		rows.map((r: any) => parse(r) as Entry)

	async groups(groupIds: number[]): Promise<{ translation_group: number, locale: string, status: string, published_at: number | null, id: number }[]>
		return [] unless groupIds.length
		await @db.all `SELECT id, translation_group, locale, status, published_at FROM entries WHERE translation_group IN (${groupIds.map(=> '?').join(',')}) AND deleted_at IS NULL`, groupIds

	async stamp(id: number, sourceUpdatedAt: number | null): Promise<void>
		await @db.run 'UPDATE entries SET source_updated_at = ? WHERE id = ?', [sourceUpdatedAt, id]
		return

	// --- writes: each one is a single batch, so a failure leaves nothing half done ---

	// Run before the entry itself changes, so `version` still has the value
	// the person started from (null: whatever it is).
	revisionOf(id: number, content: { title: string, slug: string, data: Record<string, any> }, userId: number | null, version: number | null = null): Statement[]
		[
			['INSERT INTO revisions (entry_id, title, slug, data, author_id, created_at) SELECT id, ?, ?, ?, ?, ? FROM entries WHERE id = ? AND version = COALESCE(?, version)', [content.title, content.slug, JSON.stringify(content.data), userId, Date.now(), id, version]]
			// Keep the newest 50 per entry.
			['DELETE FROM revisions WHERE entry_id = ? AND id NOT IN (SELECT id FROM revisions WHERE entry_id = ? ORDER BY id DESC LIMIT 50)', [id, id]]
		]

	// True when the last statement (the entry itself) found its version.
	async commit(statements: Statement[]): Promise<boolean>
		results := await @db.batch statements
		results[results.length - 1].changes > 0

	async insert(input: { type: string, locale: string, title: string, slug: string, data: Record<string, any>, rendered: Record<string, any>, visibility: string, markets: string[], authorId: number | null, group?: number | null, translationOf?: number | null, sourceUpdatedAt?: number | null }): Promise<number>
		now := Date.now()
		key := [input.type, input.locale, input.slug]
		SELF := 'type = ? AND locale = ? AND slug = ?'
		[created] := await @db.batch [
			['INSERT INTO entries (type, locale, slug, status, visibility, title, data, rendered, markets, translation_group, translation_of, source_updated_at, author_id, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [...key, 'draft', input.visibility, input.title, JSON.stringify(input.data), JSON.stringify(input.rendered), JSON.stringify(input.markets ?? []), input.group ?? null, input.translationOf ?? null, input.sourceUpdatedAt ?? null, input.authorId, input.authorId, now, now]]
			[`UPDATE entries SET translation_group = COALESCE(translation_group, id) WHERE ${SELF}`, key]
			[`INSERT INTO revisions (entry_id, title, slug, data, author_id, created_at) SELECT id, title, slug, data, author_id, ? FROM entries WHERE ${SELF}`, [now, ...key]]
		]
		created.lastInsertRowid

	// Both saves answer false when someone saved since `version`.
	update(id: number, content: Content, userId: number | null, version: number | null): Promise<boolean>
		@commit [
			...@revisionOf(id, content, userId, version)
			['UPDATE entries SET title = ?, slug = ?, data = ?, rendered = ?, visibility = ?, markets = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = COALESCE(?, version)', [content.title, content.slug, JSON.stringify(content.data), JSON.stringify(content.rendered), content.visibility, JSON.stringify(content.markets ?? []), Date.now(), userId, id, version]]
		]

	// `draft` null: the changes were undone by hand, nothing is pending.
	saveDraft(id: number, content: Draft, draft: Draft | null, userId: number | null, version: number | null): Promise<boolean>
		@commit [
			...@revisionOf(id, content, userId, version)
			@draftTo(id, draft, userId, version)
		]

	async discardDraft(id: number, userId: number | null): Promise<void>
		await @commit [@draftTo(id, null, userId, null)]
		return

	draftTo(id: number, draft: Draft | null, userId: number | null, version: number | null): Statement
		if draft
			["UPDATE entries SET draft = ?, draft_status = COALESCE(draft_status, 'draft'), draft_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND version = COALESCE(?, version)", [JSON.stringify(draft), Date.now(), userId, id, version]]
		else
			['UPDATE entries SET draft = NULL, draft_status = NULL, draft_at = NULL, updated_by = ?, version = version + 1 WHERE id = ? AND version = COALESCE(?, version)', [userId, id, version]]

	async setDraftStatus(id: number, status: string, userId: number | null): Promise<void>
		await @db.run 'UPDATE entries SET draft_status = ?, draft_at = ?, updated_by = ?, version = version + 1 WHERE id = ? AND draft IS NOT NULL', [status, Date.now(), userId, id]
		return

	// A status change. `content` is the pending draft taking the place of the
	// live version; `replaced` is that live version when it goes offline,
	// recorded in the history first.
	async setStatus(id: number, status: string, publishAt: number | null, userId: number | null = null, content: Content | null = null, replaced: Entry | null = null): Promise<void>
		now := Date.now()
		statements := [] as Statement[]
		if content
			if replaced
				statements.push ...@revisionOf(id, replaced, replaced.updated_by), ...@revisionOf(id, content, userId)
			statements.push ['UPDATE entries SET title = ?, slug = ?, data = ?, rendered = ?, visibility = ?, markets = ?, draft = NULL, draft_status = NULL, draft_at = NULL WHERE id = ?', [content.title, content.slug, JSON.stringify(content.data), JSON.stringify(content.rendered), content.visibility, JSON.stringify(content.markets ?? []), id]]
		if status === 'published'
			statements.push ['UPDATE entries SET status = ?, published_at = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?', [status, publishAt ?? now, now, userId, id]]
		else
			statements.push ['UPDATE entries SET status = ?, updated_at = ?, updated_by = ?, version = version + 1 WHERE id = ?', [status, now, userId, id]]
		await @db.batch statements
		return

	// The slug gets a suffix no real slug can have, so the URL is free for a
	// new entry.
	async trash(id: number, userId: number | null): Promise<void>
		await @db.run "UPDATE entries SET deleted_at = ?, status = 'draft', slug = slug || '~' || id, updated_by = ?, version = version + 1 WHERE id = ? AND deleted_at IS NULL", [Date.now(), userId, id]
		return

	// `alone`: its language was translated again meanwhile, so it leaves the group.
	async untrash(id: number, slug: string, userId: number | null, alone: boolean): Promise<void>
		await @db.run `UPDATE entries SET deleted_at = NULL, slug = ?, updated_at = ?, updated_by = ?, version = version + 1${alone ? ', translation_group = id, translation_of = NULL' : ''} WHERE id = ?`, [slug, Date.now(), userId, id]
		return

	async setRendered(id: number, rendered: Record<string, any>): Promise<void>
		await @db.run 'UPDATE entries SET rendered = ? WHERE id = ?', [JSON.stringify(rendered), id]
		return

	async setAuthor(id: number, authorId: number | null): Promise<void>
		await @db.run 'UPDATE entries SET author_id = ? WHERE id = ?', [authorId, id]
		return

	async reassignAuthor(fromId: number, toId: number | null): Promise<void>
		await @db.run 'UPDATE entries SET author_id = ? WHERE author_id = ?', [toId, fromId]
		return

	async remove(id: number): Promise<void>
		await @db.batch [
			['DELETE FROM entries_fts WHERE rowid = ?', [id]]
			['DELETE FROM entries WHERE id = ?', [id]]
		]
		return

	async revisions(entryId: number): Promise<any[]>
		rows := await @db.all 'SELECT r.*, u.email AS author_email, u.name AS author_name FROM revisions r LEFT JOIN users u ON u.id = r.author_id WHERE r.entry_id = ? ORDER BY r.id DESC LIMIT 50', [entryId]
		rows.map((r: any) => ({ ...r, data: JSON.parse(r.data || '{}') }))

	async revisionCount(entryId: number): Promise<number>
		row := await @db.get 'SELECT COUNT(*) AS n FROM revisions WHERE entry_id = ?', [entryId]
		Number(row?.n ?? 0)

	async revision(entryId: number, id: number): Promise<any>
		r := await @db.get 'SELECT * FROM revisions WHERE entry_id = ? AND id = ?', [entryId, id]
		r ? { ...r, data: JSON.parse(r.data || '{}') } : undefined

	async allIds(): Promise<{ id: number, type: string }[]>
		await @db.all 'SELECT id, type FROM entries WHERE deleted_at IS NULL', []

	async localeCounts(type: string): Promise<{ locale: string, n: number }[]>
		await @db.all 'SELECT locale, COUNT(*) AS n FROM entries WHERE type = ? AND deleted_at IS NULL GROUP BY locale', [type]
