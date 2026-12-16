import type { Container } from '@human-synthesis/norns/server'
import { registerAdminNav } from '../../content/server/public'
import { JobsService } from './service'
import { registerJobsApi } from './api'

export default (app: Container) =>
	app.bind 'jobs.service', (c: Container) => new JobsService c.resolve('db'), c
	registerAdminNav app, { id: 'logs-jobs', parent: 'logs', label: 'Failed tasks', href: '/admin/jobs', order: 1, capability: 'settings.manage' }
	registerJobsApi app
