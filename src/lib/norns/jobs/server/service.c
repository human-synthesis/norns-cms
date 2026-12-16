import type { Container } from '@human-synthesis/norns/server'
import { sealValue, openValue } from '../../settings/server/public'

// One kind of background work: `run` does it and throws when it did not
// work. `final: true` on the error means that trying again cannot help.
export type JobType =
	type: string
	label: string
	run: (c: Container, payload: any) => Promise<any>

export type JobInput =
	label?: string
	error?: string        // why the first attempt, made by the caller, failed
	final?: boolean       // do not retry by itself, only show it
	unique?: boolean      // one of this type is enough: keep the one there is

MINUTE := 60_000
// Waits after attempt 1, 2, …; then it is failed and waits for a person.
WAITS := [5 * MINUTE, 30 * MINUTE, 2 * 60 * MINUTE, 8 * 60 * MINUTE, 24 * 60 * MINUTE]
// A run that never reported back (the Worker stopped) counts as lost.
LOST := 15 * MINUTE
KEEP := 30 * 24 * 60 * MINUTE
PURPOSE := 'jobs'

FIELDS := 'id, type, label, status, attempts, error, run_at, created_at, updated_at'

export class JobsService
	db: any
	c: Container
	constructor(@db: any, @c: Container)

	kind(type: string): JobType | undefined
		token := `jobs.type:${type}`
		if @c.has(token) then @c.resolve(token) as JobType else undefined

	// Payloads can hold sign-in links, so they are sealed, never listed, and
	// gone as soon as the job is done.
	async add(type: string, payload: any, input: JobInput = {})
		if input.unique
			there := await @db.get "SELECT id FROM jobs WHERE type = ? AND status != 'running'", [type]
			return there.id as number if there
		now := Date.now()
		tried := input.error ? 1 : 0
		status := if input.final then 'failed' else 'queued'
		r := await @db.run 'INSERT INTO jobs (type, label, payload, status, attempts, error, run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [type, input.label ?? '', sealValue(JSON.stringify(payload), PURPOSE), status, tried, String(input.error ?? '').slice(0, 500), now + (tried ? WAITS[0] : 0), now, now]
		r.lastInsertRowid as number

	// The work that is due, oldest first. Called by the cron.
	async runDue(limit = 25)
		now := Date.now()
		await @db.run "UPDATE jobs SET status = 'queued', run_at = ? WHERE status = 'running' AND updated_at < ?", [now, now - LOST]
		due := await @db.all "SELECT id FROM jobs WHERE status = 'queued' AND run_at <= ? ORDER BY run_at LIMIT ?", [now, limit]
		out := { done: 0, failed: 0 }
		for { id } of due
			r := await @run id
			if r?.ok
				out.done++
			else if r
				out.failed++
		out

	// One attempt. Null when the job is gone or someone else runs it.
	async run(id: number): Promise<{ ok: boolean, error?: string } | null>
		claimed := await @db.run "UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status IN ('queued', 'failed')", [Date.now(), id]
		return null unless claimed.changes
		job := await @db.get 'SELECT * FROM jobs WHERE id = ?', [id]
		try
			kind := @kind job.type
			throw Object.assign(new Error(`Nothing handles "${job.type}" any more`), { final: true }) unless kind
			payload := openValue job.payload, PURPOSE
			throw Object.assign(new Error('The stored data cannot be read: CMS_SECRET has changed'), { final: true }) unless payload
			await kind.run @c, JSON.parse(payload)
			await @db.run 'DELETE FROM jobs WHERE id = ?', [id]
			{ ok: true }
		catch e
			error := String((e as any)?.message ?? e).slice(0, 500)
			wait := WAITS[job.attempts - 1]
			again := !(e as any)?.final && wait !== undefined
			now := Date.now()
			await @db.run 'UPDATE jobs SET status = ?, error = ?, run_at = ?, updated_at = ? WHERE id = ?', [(if again then 'queued' else 'failed'), error, now + (wait ?? 0), now, id]
			{ ok: false, error }

	async list(limit = 100)
		rows := await @db.all `SELECT ${FIELDS} FROM jobs ORDER BY status = 'failed' DESC, updated_at DESC LIMIT ?`, [limit]
		rows.map (j: any) => ({ ...j, kind: @kind(j.type)?.label ?? j.type })

	async failed(): Promise<number>
		Number (await @db.get("SELECT COUNT(*) AS n FROM jobs WHERE status = 'failed'", []))?.n ?? 0

	async discard(id: number): Promise<boolean>
		(await @db.run('DELETE FROM jobs WHERE id = ?', [id])).changes > 0

	// Failed work nobody looked at for a month.
	async purge()
		r := await @db.run "DELETE FROM jobs WHERE status = 'failed' AND updated_at < ?", [Date.now() - KEEP]
		{ jobs: r.changes }
