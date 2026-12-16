import { page } from '@human-synthesis/norns/server'
import { seo } from '$lib/norns/seo/server/public'
import { audit } from '$lib/norns/auth/server/public'

export load := page.load
	can: 'seo.manage'
	handler: async ({ container }) => { indexing: await seo(container).indexingStatus() }

export actions := page.actions {
	saveRules:
		run: async ({ container, event, user }) =>
			fd := await event.request.formData()
			current := await seo(container).indexingRules()
			auto := {} as Record<string, any>
			for id of Object.keys(current.auto)
				auto[id] = { new: fd.has(`auto.${id}.new`), updated: fd.has(`auto.${id}.updated`), removed: fd.has(`auto.${id}.removed`) }
			await seo(container).saveIndexingRules { enabled: fd.has('enabled'), auto, comments: fd.has('comments') }
			await audit(container).log user, 'seo.indexing_rules', '', {}
			{ saved: 'IndexNow settings saved.' }
	submitUrls:
		run: async ({ container, event, user }) =>
			r := await seo(container).submitUrls String((await event.request.formData()).get('urls') ?? '')
			return { failed: r.reason } if r.reason
			await audit(container).log user, 'seo.indexing_submit', `${r.sent} URLs`, {}
			skipped := r.skipped.length ? ` Skipped ${r.skipped.length} not on this site's public hosts.` : ''
			{ saved: `Sent ${r.sent} URL${r.sent === 1 ? '' : 's'} to IndexNow.${skipped}` }
	submitAll:
		run: async ({ container, user }) =>
			r := await seo(container).submitAll()
			return { failed: r.reason } if r.reason
			await audit(container).log user, 'seo.indexing_submit', `${r.sent} URLs`, {}
			{ saved: r.sent ? `Sent ${r.sent} URL${r.sent === 1 ? '' : 's'} to IndexNow.` : 'Nothing to send: no public URLs on a live https host.' }
	submitGoogle:
		run: async ({ container, user }) =>
			r := await seo(container).submitSitemaps()
			return { failed: r.skipped } if r.skipped
			await audit(container).log user, 'seo.indexing_google', '', { ok: r.ok }
			r.ok ? { saved: 'Sitemaps submitted to Google.' } : { failed: 'Google refused the sitemap; see the log below.' }
}, { can: 'seo.manage' }
