export type Media =
	id: number
	key: string
	filename: string
	mime: string
	size: number
	width: number | null
	height: number | null
	alt: string
	caption: string
	author_id: number | null
	created_at: number
	folder: string
	version: number

export type MediaQuery =
	q?: string
	kind?: string      // image | document
	folder?: string    // '' is "in no folder"; leave out for all
	limit?: number
	offset?: number

export class MediaRepo
	db: any
	constructor(@db: any)

	async insert(m: Omit<Media, 'id' | 'created_at' | 'version'>): Promise<number>
		r := await @db.run 'INSERT INTO media (key, filename, mime, size, width, height, alt, caption, author_id, folder, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [m.key, m.filename, m.mime, m.size, m.width, m.height, m.alt, m.caption, m.author_id, m.folder, Date.now()]
		r.lastInsertRowid

	async get(id: number): Promise<Media | undefined>
		await @db.get 'SELECT * FROM media WHERE id = ?', [id]

	async byKey(key: string): Promise<Media | undefined>
		await @db.get 'SELECT * FROM media WHERE key = ?', [key]

	async byIds(ids: number[]): Promise<Media[]>
		return [] unless ids.length
		await @db.all `SELECT * FROM media WHERE id IN (${ids.map(=> '?').join(',')})`, ids

	where(q: MediaQuery)
		where := [] as string[]
		params := [] as any[]
		if q.q
			where.push '(filename LIKE ? OR alt LIKE ? OR caption LIKE ?)'
			params.push `%${q.q}%`, `%${q.q}%`, `%${q.q}%`
		if q.kind === 'image'
			where.push "mime LIKE 'image/%'"
		else if q.kind === 'document'
			where.push "mime NOT LIKE 'image/%'"
		if q.folder !== undefined
			where.push 'folder = ?'
			params.push q.folder
		sql := where.length ? `WHERE ${where.join(' AND ')}` : ''
		{ sql, params }

	async list(q: MediaQuery = {}): Promise<any[]>
		{ sql, params } := @where q
		await @db.all `SELECT m.*, (SELECT COUNT(*) FROM media_usage u WHERE u.media_id = m.id) AS usage FROM media m ${sql} ORDER BY m.id DESC LIMIT ? OFFSET ?`, [...params, q.limit ?? 60, q.offset ?? 0]

	async count(q: MediaQuery = {}): Promise<number>
		{ sql, params } := @where q
		row := await @db.get `SELECT COUNT(*) AS n FROM media ${sql}`, params
		Number(row?.n ?? 0)

	async folders(): Promise<{ folder: string, n: number }[]>
		await @db.all "SELECT folder, COUNT(*) AS n FROM media WHERE folder != '' GROUP BY folder ORDER BY folder COLLATE NOCASE", []

	async update(id: number, fields: { alt?: string, caption?: string, filename?: string, folder?: string }): Promise<void>
		await @db.run 'UPDATE media SET alt = COALESCE(?, alt), caption = COALESCE(?, caption), filename = COALESCE(?, filename), folder = COALESCE(?, folder) WHERE id = ?', [fields.alt ?? null, fields.caption ?? null, fields.filename ?? null, fields.folder ?? null, id]
		return

	async replaced(id: number, file: { size: number, width: number | null, height: number | null }): Promise<void>
		await @db.run 'UPDATE media SET size = ?, width = ?, height = ?, version = version + 1 WHERE id = ?', [file.size, file.width, file.height, id]
		return

	async remove(id: number): Promise<void>
		await @db.run 'DELETE FROM media WHERE id = ?', [id]
		return

	async setUsage(entryId: number, mediaIds: number[]): Promise<void>
		await @db.batch [
			['DELETE FROM media_usage WHERE entry_id = ?', [entryId]]
			...mediaIds.map((id) => ['INSERT OR IGNORE INTO media_usage (media_id, entry_id) SELECT ?, ? WHERE EXISTS (SELECT 1 FROM media WHERE id = ?)', [id, entryId, id]])
		]
		return

	// On a page that everyone can read.
	async onPublicPage(mediaId: number): Promise<boolean>
		!!(await @db.get "SELECT 1 AS yes FROM media_usage u JOIN entries e ON e.id = u.entry_id WHERE u.media_id = ? AND e.deleted_at IS NULL AND e.visibility = 'public' AND e.status = 'published' AND (e.published_at IS NULL OR e.published_at <= ?) LIMIT 1", [mediaId, Date.now()])

	async usage(mediaId: number): Promise<any[]>
		await @db.all "SELECT e.id, e.type, e.title || CASE WHEN e.deleted_at IS NULL THEN '' ELSE ' (in the trash)' END AS title, e.slug FROM media_usage u JOIN entries e ON e.id = u.entry_id WHERE u.media_id = ?", [mediaId]
