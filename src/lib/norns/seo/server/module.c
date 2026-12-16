import type { Container } from '@human-synthesis/norns/server'
import { SeoRepo } from './repo'
import { SeoService } from './service'
import { IndexingService } from './indexing'
import { registerFieldGroup, registerHook, registerAdminNav, registerBlock } from '../../content/server/public'
import { registerCapabilities } from '../../auth/server/public'
import { registerSettings } from '../../settings/server/public'
import { seoFieldGroup, seoSettings, locationBlock } from '../shared/fields'
import { registerJob } from '../../jobs/server/public'
import { registerSeoApi } from './api'

svc := (c: Container) => c.resolve('seo.service') as SeoService
ix := (c: Container) => c.resolve('seo.indexing') as IndexingService

export default (app: Container) =>
	app.bind 'seo.repo', (c: Container) => new SeoRepo c.resolve('db')
	app.bind 'seo.service', (c: Container) => new SeoService c.resolve('seo.repo'), c
	app.bind 'seo.indexing', (c: Container) => new IndexingService c.resolve('seo.repo'), c

	registerFieldGroup app, seoFieldGroup
	registerSettings app, seoSettings
	registerCapabilities app, [
		{ id: 'seo.manage', label: 'Manage SEO settings, redirects and the 404 log', group: 'SEO' }
	]
	registerAdminNav app, { id: 'seo', label: 'SEO', icon: 'lucide:search', section: 'Site', order: 70, capability: 'seo.manage' }
	registerAdminNav app, { id: 'seo-overview', parent: 'seo', label: 'Overview', href: '/admin/seo', order: 1 }
	registerAdminNav app, { id: 'seo-redirects', parent: 'seo', label: '404s & redirects', href: '/admin/seo/redirects', order: 2 }
	registerAdminNav app, { id: 'seo-engines', parent: 'seo', label: 'Search engines', href: '/admin/seo/engines', order: 3 }
	registerAdminNav app, { id: 'seo-settings', parent: 'seo', label: 'Settings', href: '/admin/settings/seo', order: 4 }

	// A published entry's URL changed: keep the old URL working.
	registerHook app, 'slug', 'seo.redirect', ({ c, fromUrl, toUrl }) =>
		svc(c).slugChanged fromUrl, toUrl

	// Tell search engines about new, updated, moved and removed URLs (the
	// IndexNow rules decide which go out automatically).
	registerHook app, 'afterSave', 'seo.indexing', ({ c, ct, entry, prev }) =>
		ix(c).changed ct, { now: entry, kind: 'updated', gone: (prev?.status === 'published' && prev.slug !== entry.slug ? prev : null) }
	registerHook app, 'status', 'seo.indexing', ({ c, ct, entry, from, to, applied }) =>
		// Unpublished changes going live: afterSave has just sent them.
		return if applied && from === 'published' && to === 'published'
		if to === 'published'
			ix(c).changed ct, { now: entry, kind: (from === 'published' ? 'updated' : 'new') }
		else if from === 'published'
			ix(c).changed ct, { gone: entry }

	registerBlock app, {
		...locationBlock
		resolve: async (_props: any, { c }: any) => ({ location: await svc(c).location() })
	}
	registerJob app, {
		type: 'google-sitemap', label: 'Sitemap to Google'
		run: async (c) =>
			r := await ix(c).submitSitemaps()
			throw new Error(ix(c).problemOf(r)) if r.ok === false
	}
	registerSeoApi app
