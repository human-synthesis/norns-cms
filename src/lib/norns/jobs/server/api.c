import type { Container } from '@human-synthesis/norns/server'
import { registerEndpoint, apiError, paging } from '../../api/server/public'
import { audit } from '../../auth/server/public'
import { jobs } from './public'

can := 'settings.manage'

export registerJobsApi := (app: Container) =>
	registerEndpoint app, {
		method: 'GET', path: '/jobs', capability: can, tag: 'Background tasks'
		summary: 'Tasks that wait for a retry or failed (their data is never returned: it can hold sign-in links)'
		query: [{ name: 'limit', description: '1–200' }]
		handler: async ({ c, query }) => ({ data: await jobs(c).list(paging(query, 200).limit), meta: { failed: await jobs(c).failed() } })
	}
	registerEndpoint app, {
		method: 'POST', path: '/jobs/:id/retry', capability: can, tag: 'Background tasks'
		summary: 'Run a task now'
		handler: async ({ c, params, user }) =>
			id := Number params.id
			r := await jobs(c).retry id
			throw apiError(404, 'No such task, or it is running') unless r
			await audit(c).log user, 'jobs.retry', `job#${id}`, { ok: r.ok, via: 'api' }
			r
	}
	registerEndpoint app, {
		method: 'DELETE', path: '/jobs/:id', capability: can, tag: 'Background tasks'
		summary: 'Give up on a task'
		handler: async ({ c, params, user }) =>
			id := Number params.id
			throw apiError(404, 'No such task') unless await jobs(c).discard(id)
			await audit(c).log user, 'jobs.discard', `job#${id}`, { via: 'api' }
			{ deleted: id }
	}
