import type { Container } from '@human-synthesis/norns/server'
import type { JobsService, JobType, JobInput } from './service'

export type { JobType, JobInput }

svc := (c: Container) => c.resolve('jobs.service') as JobsService

// Background work with retries. Try the work first; when it fails, hand it
// over: jobs(c).add('mail', message, { label, error }). It runs again after 5
// minutes, 30 minutes, 2, 8 and 24 hours (at the next half-hourly cron), then
// waits on Admin → Failed tasks.
export jobs := (c: Container) => {
	add: (type: string, payload: any, input?: JobInput) => svc(c).add(type, payload, input)
	runDue: () => svc(c).runDue()
	retry: (id: number) => svc(c).run(id)
	discard: (id: number) => svc(c).discard(id)
	list: (limit?: number) => svc(c).list(limit)
	failed: () => svc(c).failed()
}

// From a feature's module.c: registerJob(app, { type, label, run(c, payload) }).
export registerJob := (app: Container, job: JobType) =>
	app.single `jobs.type:${job.type}`, => job
