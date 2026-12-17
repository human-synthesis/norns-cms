import type { Container } from '@human-synthesis/norns/server'
import type { SettingsService } from './service'

export { envVar, binding, backgroundTask, currentEvent, siteOrigin } from './env.js'
export { securityHandle, buildCsp } from './security.js'
export { routePath, isUnder } from './route-path.js'
export { pageCacheHandle } from './page-cache'
export { sealValue, openValue, signValue } from './secrets.js'
export { runMaintenance } from './maintenance'

svc := (c: Container) => c.resolve('settings.service') as SettingsService

// Settings facade. Groups are declared in code (registerSettings) with the
// same field definitions as content types; values live in one row per group.
export settings := (c: Container) => {
	groups: () => svc(c).groups()
	group: (id: string) => svc(c).group(id)
	get: (id: string) => svc(c).get(id)
	localized: (id: string, locale?: string | null) => svc(c).localized(id, locale ?? null)
	saveTranslation: (id: string, locale: string, raw: Record<string, any>, userId: number | null) => svc(c).saveTranslation(id, locale, raw, userId)
	translatable: (group: any) => svc(c).translatable(group)
	save: (id: string, raw: Record<string, any>, userId: number | null) => svc(c).save(id, raw, userId)
	patch: (id: string, values: Record<string, any>, userId: number | null) => svc(c).patch(id, values, userId)
}

// group: { id, label, icon?, order?, capability?, description?, fields: FieldDef[] }
export registerSettings := (app: Container, group: any) =>
	app.single `settings.group:${group.id}`, => group
