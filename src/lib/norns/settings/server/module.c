import type { Container } from '@human-synthesis/norns/server'
import { compileFields } from '../../content/server/public'
import { SettingsRegistry } from './registry'
import { SettingsService } from './service'
import { registerSettings } from './public'
import { registerAdminNav } from '../../content/server/public'
import { registerSettingsApi } from './api'
import { siteSettings, securitySettings } from '../shared/groups'

export default (app: Container) =>
	app.single 'settings.registry', (c: Container) => new SettingsRegistry c
	app.bind 'settings.service', (c: Container) => new SettingsService c.resolve('settings.registry'), c.resolve('db'), compileFields
	registerSettings app, siteSettings
	registerSettings app, securitySettings
	registerAdminNav app, { id: 'settings', label: 'Settings', icon: 'lucide:settings', href: '/admin/settings', hub: true, section: 'Admin', order: 90, capability: 'settings.manage' }
	registerAdminNav app, { id: 'maintenance', parent: 'settings', label: 'Maintenance', icon: 'lucide:wrench', description: 'Clean-up and re-rendering, which also run every night.', href: '/admin/maintenance', order: 97, capability: 'maintenance.run' }
	registerSettingsApi app
