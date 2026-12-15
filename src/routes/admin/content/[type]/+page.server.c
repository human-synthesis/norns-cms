import { page } from '@human-synthesis/norns/server'
import { error, redirect } from '@sveltejs/kit'
import { cms, canRemoveEntry, typeOrRedirect, TRASH_DAYS } from '$lib/norns/content/server/public'
import { requireCap, can, audit } from '$lib/norns/auth/server/public'

PER_PAGE := 50

export load := page.load
	handler: async ({ container, params, url, user }) =>
		requireCap user, 'content.view'
		ct := typeOrRedirect container, params.type, url
		status := url.searchParams.get('status') ?? ''
		q := url.searchParams.get('q') ?? ''
		mine := url.searchParams.get('mine') === '1'
		lang := url.searchParams.get('lang') ?? ''
		pageNo := Math.max 1, Number(url.searchParams.get('page')) || 1
		opts := { status: status || undefined, q: q || undefined, authorId: mine ? user.id : undefined, locale: lang || undefined }
		entries := await cms(container).list ct.id, { ...opts, limit: PER_PAGE, offset: (pageNo - 1) * PER_PAGE }
		filtered := await cms(container).count ct.id, opts
		tabs := [] as any[]
		for [id, label] of [['', 'All'], ['draft', 'Drafts'], ['in_review', 'In review'], ['scheduled', 'Scheduled'], ['published', 'Live'], ['edited', 'Edited'], ['trash', 'Trash']]
			tabs.push { id, label, count: await cms(container).count(ct.id, { status: id || undefined }) }
		languages := cms(container).languages()
		coverage := languages.length > 1 ? await cms(container).coverage(entries) : {}
		{ ct, entries: entries.map((e) => ({ ...e, removable: canRemoveEntry(user, e) })), trashDays: TRASH_DAYS, done: url.searchParams.get('done') ?? '', status, q, mine, lang, languages, coverage, tabs, page: pageNo, pages: Math.max(1, Math.ceil(filtered / PER_PAGE)), canErase: can(user, 'content.delete'), canCreate: can(user, 'content.create') }

// An entry of this type in the trash that the person may handle.
trashedEntry := async (container: any, event: any, user: any) =>
	entry := await cms(container).trashed Number((await event.request.formData()).get('id'))
	unless entry && entry.type === event.params.type
		throw error 404, 'Not in the trash'
	unless canRemoveEntry(user, entry)
		throw error 403, 'You cannot do this with this entry'
	entry

export actions := page.actions
	restore:
		run: async ({ container, event, user }) =>
			entry := await trashedEntry container, event, user
			await cms(container).untrash entry.id, user
			await audit(container).log user, 'content.untrash', `${entry.type}#${entry.id}`, { title: entry.title }
			throw redirect 303, `/admin/content/${entry.type}/${entry.id}?saved=restored`

	erase:
		run: async ({ container, event, user }) =>
			requireCap user, 'content.delete'
			entry := await trashedEntry container, event, user
			await cms(container).erase entry.id, user
			await audit(container).log user, 'content.erase', `${entry.type}#${entry.id}`, { title: entry.title }
			throw redirect 303, `/admin/content/${entry.type}?status=trash&done=erased`
