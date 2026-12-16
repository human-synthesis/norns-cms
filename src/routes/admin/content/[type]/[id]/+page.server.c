import { page } from '@human-synthesis/norns/server'
import { error, fail, redirect } from '@sveltejs/kit'
import { cms, canEditEntry, canRemoveEntry, diff, formToObject, typeOrRedirect } from '$lib/norns/content/server/public'
import { requireCap, can, auth, audit } from '$lib/norns/auth/server/public'
import { seo } from '$lib/norns/seo/server/public'
import { settings } from '$lib/norns/settings/server/public'
import { i18n, aiAvailable, aiTranslateData } from '$lib/norns/i18n/server/public'

typeOr404 := (container: any, id: string) =>
	ct := cms(container).getType id
	unless ct
		throw error 404, `Unknown content type "${id}"`
	ct

entryOr404 := async (container: any, ct: any, idParam: string) =>
	return null if idParam === 'new'
	entry := await cms(container).get ct.id, Number(idParam)
	unless entry
		throw error 404, 'Entry not found'
	entry

// datetime-local carries no zone; the browser sends its offset alongside.
parseLocal := (value: any, offsetMinutes: any) =>
	s := String(value ?? '').trim()
	return null unless s
	ms := Date.parse(s.length === 16 ? `${s}:00Z` : `${s}Z`)
	return null unless Number.isFinite(ms)
	ms + (Number(offsetMinutes) || 0) * 60000

// The date to publish with: undefined keeps what is there, null is now. The
// field holds minutes, so an untouched one must not cut off the seconds.
publishDate := (raw: any, entry: any) =>
	return undefined if raw.publishAt === undefined
	at := parseLocal raw.publishAt, raw.tzOffset
	minute := (ms: any) => Math.floor(Number(ms) / 60000)
	if at && entry?.published_at && minute(at) === minute(entry.published_at) then entry.published_at else at

export load := page.load
	handler: async ({ container, params, url, user }) =>
		requireCap user, 'content.view'
		ct := typeOrRedirect container, params.type, url
		[entry, form, site, seoCfg, rules] := await Promise.all [
			entryOr404 container, ct, params.id
			cms(container).form ct.id
			settings(container).get 'site'
			settings(container).get 'seo'
			seo(container).indexingRules()
		]
		[translations, author, revisions] := if entry then await Promise.all [
			cms(container).translations entry
			if entry.author_id then auth(container).getUser(entry.author_id) else null
			cms(container).revisionCount entry.id
		] else [[], null, 0]
		working := entry ? cms(container).working(entry) : null
		values := working ? { ...working.data, slug: working.slug, visibility: working.visibility, markets: working.markets } : {}
		codes := cms(container).languages()
		languageOf := (code: string) =>
			l := i18n(container).language code
			{ code, name: l.native || l.name || code }
		locale := entry?.locale ?? (codes.includes(url.searchParams.get('lang') ?? '') ? url.searchParams.get('lang') : cms(container).defaultLanguage())
		unless entry
			for f of form.fields
				values[f.name] = f.default if f.default !== undefined
		{
			ct
			// The draft is in `values`; it need not travel twice.
			entry: entry ? { ...entry, draft: null } : null
			title: working?.title ?? ''
			publishAt: working?.publishAt ?? entry?.published_at ?? null
			form
			values
			saved: url.searchParams.get('saved') ?? ''
			publicUrl: entry ? cms(container).urlFor(ct, entry) : null
			author: author ? (author.name || author.email) : null
			locale
			languages: codes.map(languageOf)
			translations
			ai: aiAvailable()
			markets: i18n(container).markets().filter((m) => m.languages.some((l) => l.code === locale)).map((m) => ({ code: m.code, name: m.name }))
			revisions
			seoContext: { siteTitle: site.title, template: seoCfg.titleTemplate }
			indexNow: rules.enabled
			perms: {
				edit: canEditEntry(user, entry)
				publish: can(user, 'content.publish')
				remove: entry ? canRemoveEntry(user, entry) : false
			}
		}

// Someone else saved first: who, when, and the fields that differ.
describe := async (container: any, ct: any, conflict: any) =>
	who := conflict.userId ? await auth(container).getUser(conflict.userId) : null
	fields := [...cms(container).fields(ct), { name: 'slug', label: 'URL' }, { name: 'visibility', label: 'Visibility' }]
	flat := (x: any) => ({ ...x.data, slug: x.slug, visibility: x.visibility })
	{ version: conflict.version, by: who ? (who.name || who.email) : 'Someone', at: conflict.at, changes: diff(fields, flat(conflict.theirs), flat(conflict.mine)) }

// Save the posted fields; returns the result or a fail() for the form.
saveFrom := async (container: any, ct: any, entry: any, raw: any, user: any) =>
	unless canEditEntry(user, entry)
		throw error 403, 'You cannot edit this entry'
	version := entry && raw._version ? Number(raw._version) : null
	result := await cms(container).save ct.id, entry?.id ?? null, raw, user, { version, publishAt: can(user, 'content.publish') ? publishDate(raw, entry) : undefined }
	if !result.ok && result.conflict
		return { failed: fail(409, { conflict: await describe(container, ct, result.conflict), values: raw }) }
	unless result.ok
		return { failed: fail(400, { errors: result.issues, values: raw }) }
	if !entry
		await audit(container).log user, 'content.create', `${ct.id}#${result.id}`, { title: result.entry.title }
	{ result }

export actions := page.actions
	// Actions receive { input, container, event, user }; route params come
	// from event.params.
	save:
		run: async ({ container, event, user }) =>
			ct := typeOr404 container, event.params.type
			entry := await entryOr404 container, ct, event.params.id
			raw := formToObject await event.request.formData()
			{ failed, result } := await saveFrom container, ct, entry, raw, user
			return failed if failed
			throw redirect 303, `/admin/content/${ct.id}/${result.id}?saved=${entry?.status !== 'published' ? 'saved' : (result.entry.has_draft ? 'draft' : 'same')}`

	// Background save, never visible on the site. A new entry is created as
	// soon as it is valid; the page then continues at its address.
	autosave:
		run: async ({ container, event, user }) =>
			ct := typeOr404 container, event.params.type
			entry := await entryOr404 container, ct, event.params.id
			return fail(403, { reason: 'you cannot edit this entry' }) unless canEditEntry(user, entry)
			raw := formToObject await event.request.formData()
			{ failed, result } := await saveFrom container, ct, entry, raw, user
			if failed?.data.conflict
				return fail 409, { conflict: true, reason: `${failed.data.conflict.by} saved a newer version. Press \"Save draft\" to compare; nothing is overwritten.` }
			if failed
				issue := failed.data.errors?.[0]
				name := issue?.path?.[0]?.key
				label := (await cms(container).form(ct.id)).fields.find((f) => f.name === name)?.label ?? name
				return fail 400, { reason: [label, issue?.message].filter(Boolean).join(': ') or 'some fields are not valid' }
			{ id: result.id, version: result.entry.version, draft: result.entry.has_draft, url: cms(container).urlFor(ct, result.entry) }

	submit:
		run: async ({ container, event, user }) =>
			ct := typeOr404 container, event.params.type
			entry := await entryOr404 container, ct, event.params.id
			raw := formToObject await event.request.formData()
			{ failed, result } := await saveFrom container, ct, entry, raw, user
			return failed if failed
			// Nothing differs from the live version: there is nothing to review,
			// and it must not go offline.
			throw redirect(303, `/admin/content/${ct.id}/${result.id}?saved=same`) if entry?.status === 'published' && !result.entry.has_draft
			await cms(container).setStatus ct.id, result.id, 'in_review', { user }
			await audit(container).log user, 'content.submit', `${ct.id}#${result.id}`, { title: result.entry.title }
			throw redirect 303, `/admin/content/${ct.id}/${result.id}?saved=submitted`

	publish:
		run: async ({ container, event, user }) =>
			requireCap user, 'content.publish'
			ct := typeOr404 container, event.params.type
			entry := await entryOr404 container, ct, event.params.id
			raw := formToObject await event.request.formData()
			{ failed, result } := await saveFrom container, ct, entry, raw, user
			return failed if failed
			at := publishDate raw, entry
			scheduled := !!at && at > Date.now() + 60000
			await cms(container).setStatus ct.id, result.id, 'published', { publishAt: at, user }
			await audit(container).log user, (scheduled ? 'content.schedule' : 'content.publish'), `${ct.id}#${result.id}`, { title: result.entry.title, at }
			throw redirect 303, `/admin/content/${ct.id}/${result.id}?saved=${scheduled ? 'scheduled' : 'published'}`

	// Create the entry in another language (a linked draft copied from this
	// one) and open it.
	translate:
		run: async ({ container, event, user }) =>
			ct := typeOr404 container, event.params.type
			entry := await entryOr404 container, ct, event.params.id
			unless entry && canEditEntry(user, null)
				throw error 403, 'You cannot create entries'
			fd := await event.request.formData()
			locale := String(fd.get('locale') ?? '')
			data .= null as any
			if fd.get('ai') === '1' && aiAvailable()
				try
					data = await aiTranslateData container, cms(container).fields(ct), entry.data, cms(container).blockLookup, entry.locale, locale
				catch e
					return fail 400, { error: `AI translation failed: ${e.message}` }
			r := await cms(container).translate ct.id, entry.id, locale, user, data
			throw redirect(303, `/admin/content/${ct.id}/${r.existing}`) if !r.ok && r.existing
			return fail(400, { error: r.issues?.[0]?.message ?? 'Could not create the translation' }) unless r.ok
			await audit(container).log user, 'content.translate', `${ct.id}#${entry.id}`, { locale, id: r.id }
			throw redirect 303, `/admin/content/${ct.id}/${r.id}?saved=${data ? 'aitranslated' : 'translated'}`

	current:
		run: async ({ container, event, user }) =>
			ct := typeOr404 container, event.params.type
			entry := await entryOr404 container, ct, event.params.id
			unless entry && canEditEntry(user, entry)
				throw error 403, 'You cannot edit this entry'
			await cms(container).markCurrent entry
			throw redirect 303, `/admin/content/${ct.id}/${entry.id}?saved=current`

	indexnow:
		run: async ({ container, event, user }) =>
			requireCap user, 'content.publish'
			ct := typeOr404 container, event.params.type
			entry := await entryOr404 container, ct, event.params.id
			unless entry
				throw error 404, 'Entry not found'
			r := await seo(container).submitEntry ct, entry
			return fail(400, { error: r.reason }) if r.reason
			return fail(502, { error: `IndexNow did not accept it (${r.results.map((x) => x.status || 'no answer').join(', ')}); see Admin → SEO & GEO.` }) unless r.results.every((x) => x.ok)
			await audit(container).log user, 'seo.indexing_submit', `${ct.id}#${entry.id}`, { urls: r.sent }
			throw redirect 303, `/admin/content/${ct.id}/${entry.id}?saved=indexed`

	discard:
		run: async ({ container, event, user }) =>
			ct := typeOr404 container, event.params.type
			entry := await entryOr404 container, ct, event.params.id
			unless entry && canEditEntry(user, entry)
				throw error 403, 'You cannot edit this entry'
			await cms(container).discard ct.id, entry.id, user
			await audit(container).log user, 'content.discard', `${ct.id}#${entry.id}`, { title: entry.title }
			throw redirect 303, `/admin/content/${ct.id}/${entry.id}?saved=discarded`

	unpublish:
		run: async ({ container, event, user }) =>
			requireCap user, 'content.publish'
			ct := typeOr404 container, event.params.type
			entry := await entryOr404 container, ct, event.params.id
			unless entry
				throw error 404, 'Entry not found'
			await cms(container).setStatus ct.id, entry.id, 'draft', { user }
			await audit(container).log user, 'content.unpublish', `${ct.id}#${entry.id}`, { title: entry.title }
			throw redirect 303, `/admin/content/${ct.id}/${entry.id}?saved=unpublished`

	remove:
		run: async ({ container, event, user }) =>
			ct := typeOr404 container, event.params.type
			entry := await entryOr404 container, ct, event.params.id
			unless entry
				throw error 404, 'Entry not found'
			unless canRemoveEntry(user, entry)
				throw error 403, 'You cannot delete this entry'
			await cms(container).remove ct.id, entry.id, user
			await audit(container).log user, 'content.delete', `${ct.id}#${entry.id}`, { title: entry.title }
			throw redirect 303, `/admin/content/${ct.id}`
