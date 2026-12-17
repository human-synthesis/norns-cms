// One row per user in two_factor; see migrations/twofactor.
export type TwoFactorRow =
	user_id: number
	secret: string
	enabled_at: number | null
	recovery_codes: string
	updated_at: number
	last_step: number

export class TwoFactorRepo
	db: any
	constructor(@db: any)

	get(userId: number): Promise<TwoFactorRow | undefined>
		@db.get 'SELECT * FROM two_factor WHERE user_id = ?', [userId]

	async enabledIds(ids: number[]): Promise<number[]>
		return [] unless ids.length
		rows := await @db.all `SELECT user_id FROM two_factor WHERE enabled_at IS NOT NULL AND user_id IN (${ids.map(() => '?').join(',')})`, ids
		rows.map (r: any) => r.user_id

	// False when two-factor is on already: it has to be turned off first.
	async start(userId: number, secret: string): Promise<boolean>
		r := await @db.run 'INSERT INTO two_factor (user_id, secret, enabled_at, recovery_codes, updated_at) VALUES (?, ?, NULL, ?, ?) ON CONFLICT(user_id) DO UPDATE SET secret = excluded.secret, enabled_at = NULL, recovery_codes = excluded.recovery_codes, updated_at = excluded.updated_at, last_step = 0 WHERE two_factor.enabled_at IS NULL', [userId, secret, '[]', Date.now()]
		r.changes > 0

	async enable(userId: number, codes: string[])
		await @db.run 'UPDATE two_factor SET enabled_at = ?, recovery_codes = ?, updated_at = ? WHERE user_id = ?', [Date.now(), JSON.stringify(codes), Date.now(), userId]
		return

	// Both answer false when another sign-in used the same code first.
	async setCodes(userId: number, codes: string[], before: string): Promise<boolean>
		r := await @db.run 'UPDATE two_factor SET recovery_codes = ?, updated_at = ? WHERE user_id = ? AND recovery_codes = ?', [JSON.stringify(codes), Date.now(), userId, before]
		r.changes > 0

	async useStep(userId: number, step: number): Promise<boolean>
		r := await @db.run 'UPDATE two_factor SET last_step = ? WHERE user_id = ? AND last_step < ?', [step, userId, step]
		r.changes > 0

	async remove(userId: number)
		await @db.run 'DELETE FROM two_factor WHERE user_id = ?', [userId]
		return
