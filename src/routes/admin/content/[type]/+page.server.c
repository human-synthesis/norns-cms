import { page } from '@human-synthesis/norns/server'
import { error, fail, redirect } from '@sveltejs/kit'
import { cms, canEditEntry, canRemoveEntry, typeOrRedirect, TRASH_DAYS } from '$lib/norns/content/server/public'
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
		sort := if url.searchParams.get('sort') === 'title' then 'title' else 'updated_at'
		dir := url.searchParams.get('dir') ?? (if sort === 'title' then 'asc' else 'desc')
		opts := { status: status || undefined, q: q || undefined, authorId: mine ? user.id : undefined, locale: lang || undefined }
		[entries, filtered, counts] := await Promise.all [
			cms(container).list ct.id, { ...opts, limit: PER_PAGE, offset: (pageNo - 1) * PER_PAGE, order: (if status === 'trash' then undefined else (if sort === 'title' then 'title' else 'updated')), dir, brief: true }
			cms(container).count ct.id, opts
			cms(container).statusCounts ct.id
		]
		tabs := [['', 'All'], ['draft', 'Drafts'], ['in_review', 'In review'], ['scheduled', 'Scheduled'], ['published', 'Live'], ['edited', 'Edited'], ['trash', 'Trash']].map ([id, label]) => ({ id, label, count: counts[id || 'all'] ?? 0 })
		languages := cms(container).languages()
		coverage := languages.length > 1 ? await cms(container).coverage(entries) : {}
		{ ct, entries: entries.map((e) => ({ ...e, removable: canRemoveEntry(user, e) })), trashDays: TRASH_DAYS, done: url.searchParams.get('done') ?? '', status, q, mine, lang, sort, dir, languages, coverage, tabs, page: pageNo, pages: Math.max(1, Math.ceil(filtered / PER_PAGE)), canErase: can(user, 'content.delete'), canPublish: can(user, 'content.publish'), canCreate: can(user, 'content.create') }

// An entry of this type in the trash that the person may handle.
trashedEntry := async (container: any, event: any, user: any) =>
	entry := await cms(container).trashed Number((await event.request.formData()).get('id'))
	unless entry && entry.type === event.params.type
		throw error 404, 'Not in the trash'
	unless canRemoveEntry(user, entry)
		throw error 403, 'You cannot do this with this entry'
	entry

// The selected entries, one by one: each needs the same permission as on its
// own page, and what is not allowed or no longer there is left out.
BULK := {
	publish: { cap: 'content.publish', log: 'content.publish', said: 'published' }
	unpublish: { cap: 'content.publish', log: 'content.unpublish', said: 'unpublished' }
	trash: { cap: 'content.view', log: 'content.delete', said: 'moved to the trash' }
} as Record<string, { cap: string, log: string, said: string }>

export actions := page.actions
	bulk:
		run: async ({ container, event, user }) =>
			fd := await event.request.formData()
			name := String(fd.get('do') ?? '')
			task := BULK[name]
			return fail(400, { error: 'Choose what to do with the selected entries.' }) unless task && Object.hasOwn(BULK, name)
			requireCap user, task.cap
			ct := typeOrRedirect container, event.params.type, event.url
			ids := fd.getAll('id').map(Number).filter(Number.isInteger).slice(0, PER_PAGE)
			done .= 0
			for id of ids
				entry := await cms(container).get ct.id, id
				continue unless entry
				if name === 'trash'
					continue unless canRemoveEntry(user, entry)
					await cms(container).remove ct.id, id, user
				else
					continue unless canEditEntry(user, entry)
					await cms(container).setStatus ct.id, id, (if name === 'publish' then 'published' else 'draft'), { user }
				await audit(container).log user, task.log, `${ct.id}#${id}`, { title: entry.title, bulk: name }
				done++
			left := ids.length - done
			return fail(403, { error: 'You cannot do this with the selected entries.' }) unless done
			{ saved: `${done} ${done === 1 ? 'entry' : 'entries'} ${task.said}.${left ? ` ${left} left as they were: you may not change them.` : ''}` }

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
