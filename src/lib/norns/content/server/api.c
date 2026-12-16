import type { Container } from '@human-synthesis/norns/server'
import { registerEndpoint, apiError, validationError, paging, need, allow } from '../../api/server/public'
import { cms, canEditEntry, canRemoveEntry, renderMarkdown, collectRefs, TRASH_DAYS } from './public'
import { can, audit } from '../../auth/server/public'
import { aiAvailable, aiTranslateData } from '../../i18n/server/public'

// Entries as API objects: data plus URL, without the cached render tree.
present := (c: Container, ct: any, e: any) =>
	{ rendered, ...rest } := e
	{ ...rest, url: cms(c).urlFor(ct, e) }

typeOf := (c: Container, id: string) =>
	need cms(c).getType(id), `Unknown content type "${id}"`

entryOf := async (c: Container, ct: any, id: string) =>
	entry := await cms(c).get(ct.id, Number(id))
	need entry, 'Entry not found'

// `version` in a body: refuse when someone saved since that version.
conflict := (version: number) =>
	apiError 409, 'Someone saved this entry since that version', { version }

checkVersion := (entry: any, version: any) =>
	throw conflict(entry.version) if version !== undefined && Number(version) !== entry.version

parseAt := (v: any) =>
	return undefined if v === undefined
	return null if v == null || v === ''
	ms := typeof v === 'number' ? v : Date.parse(String(v))
	throw apiError(400, 'publishAt must be an ISO date or a timestamp in ms') unless Number.isFinite(ms)
	ms

// Status changes with the same rules as the editor: publishing needs
// content.publish; submitting for review needs edit rights.
setStatus := async (c: Container, ct: any, entry: any, status: string, publishAt: any, user: any) =>
	// Sending unpublished changes to review leaves the live version alone.
	if status === 'in_review' && entry.draft
		allow canEditEntry(user, entry), 'This key cannot edit this entry'
	else if status === 'published' || (entry.status === 'published' && status !== 'published')
		allow can(user, 'content.publish'), 'Publishing needs the content.publish capability'
	else
		allow canEditEntry(user, entry), 'This key cannot edit this entry'
	throw apiError(400, 'status must be draft, in_review or published') unless ['draft', 'in_review', 'published'].includes(status)
	await cms(c).setStatus ct.id, entry.id, status, { publishAt: parseAt(publishAt), user }
	await audit(c).log user, `content.${status === 'published' ? 'publish' : status === 'in_review' ? 'submit' : 'unpublish'}`, `${ct.id}#${entry.id}`, { via: 'api' }
	await cms(c).get ct.id, entry.id

export registerContentApi := (app: Container) =>
	registerEndpoint app, {
		method: 'GET', path: '/types', capability: 'content.view', tag: 'Content'
		summary: 'Content types with their fields, tabs and the available blocks'
		handler: async ({ c }) =>
			out := [] as any[]
			for ct of cms(c).types()
				form := await cms(c).form ct.id
				out.push { id: ct.id, label: ct.label, labelPlural: ct.labelPlural, basePath: ct.basePath, listable: !!ct.listable, aliases: ct.aliases ?? [], tabs: form.tabs, fields: form.fields }
			{ data: out, meta: { blocks: (await cms(c).form(out[0]?.id ?? 'page')).blocks } }
	}
	registerEndpoint app, {
		method: 'GET', path: '/content/:type', capability: 'content.view', tag: 'Content'
		summary: 'List entries of a type'
		query: [
			{ name: 'status', description: 'draft | in_review | scheduled | published (live) | edited (live with unpublished changes) | trash' }
			{ name: 'q', description: 'Full-text search in the published text, titles and slugs' }
			{ name: 'author', description: 'A user id, or "me"' }
			{ name: 'locale', description: 'Only entries in this language' }
			{ name: 'limit', description: '1–100, default 50' }
			{ name: 'offset', description: 'Default 0' }
		]
		handler: async ({ c, params, query, user }) =>
			ct := typeOf c, params.type
			{ limit, offset } := paging query
			author := query.author === 'me' ? user.id : (Number(query.author) || undefined)
			opts := { status: query.status || undefined, q: query.q || undefined, authorId: author, locale: query.locale || undefined }
			entries := await cms(c).list ct.id, { ...opts, limit, offset }
			{ data: entries.map((e) => present(c, ct, e)), meta: { total: await cms(c).count(ct.id, opts), limit, offset } }
	}
	registerEndpoint app, {
		method: 'POST', path: '/content/:type', capability: 'content.create', tag: 'Content', created: true
		summary: 'Create an entry (a draft unless status says otherwise)'
		body: { description: 'data: field values by field name (see GET /types). Optional locale (default: the primary language), slug, visibility (public | members), markets (localisation codes), status, publishAt (ISO).', example: { locale: 'en', data: { title: 'Hello', summary: 'One line.', body: '## Hi\n\nText', tags: ['news'] }, visibility: 'public', status: 'draft' } }
		handler: async ({ c, params, body, user }) =>
			ct := typeOf c, params.type
			r := await cms(c).save ct.id, null, { ...(body.data ?? {}), slug: body.slug ?? '', visibility: body.visibility ?? 'public', markets: body.markets, locale: body.locale }, user
			throw validationError(r.issues) unless r.ok
			await audit(c).log user, 'content.create', `${ct.id}#${r.id}`, { via: 'api', title: r.entry.title }
			entry .= r.entry
			if body.status && body.status !== 'draft'
				entry = await setStatus c, ct, entry, body.status, body.publishAt, user
			present c, ct, entry
	}
	registerEndpoint app, {
		method: 'GET', path: '/content/:type/:id', capability: 'content.view', tag: 'Content'
		summary: 'One entry, with its rendered HTML per Markdown field'
		description: 'A published entry with unpublished changes carries them in draft; the other values are what the site shows.'
		handler: async ({ c, params }) =>
			ct := typeOf c, params.type
			e := await entryOf c, ct, params.id
			{ ...present(c, ct, e), html: cms(c).htmlOf(e) }
	}
	registerEndpoint app, {
		method: 'PATCH', path: '/content/:type/:id', capability: 'content.view', tag: 'Content'
		summary: 'Update an entry: fields in data are merged into the current values'
		description: 'Needs content.edit_any, or content.edit_own for your own unpublished entries. A published entry stays as it is on the site: the changes are kept in draft until POST …/status with published. With version, answers 409 when someone saved since.'
		body: { description: 'data (partial field values), slug, visibility, markets, version (optional, from an earlier answer)', example: { data: { summary: 'Better summary.' }, version: 3 } }
		handler: async ({ c, params, body, user }) =>
			ct := typeOf c, params.type
			e := await entryOf c, ct, params.id
			allow canEditEntry(user, e), 'This key cannot edit this entry'
			base := cms(c).working e
			raw := { ...cms(c).rawFrom(ct, base.data), ...(body.data ?? {}), slug: body.slug ?? base.slug, visibility: body.visibility ?? base.visibility, markets: body.markets ?? base.markets }
			r := await cms(c).save ct.id, e.id, raw, user, { version: (body.version === undefined ? null : Number(body.version)), publishAt: base.publishAt }
			throw conflict(r.conflict.version) if !r.ok && r.conflict
			throw validationError(r.issues) unless r.ok
			await audit(c).log user, 'content.update', `${ct.id}#${e.id}`, { via: 'api', fields: Object.keys(body.data ?? {}) }
			present c, ct, r.entry
	}
	registerEndpoint app, {
		method: 'DELETE', path: '/content/:type/:id', capability: 'content.view', tag: 'Content'
		summary: 'Move an entry to the trash'
		description: `It can be restored for ${TRASH_DAYS} days. ` + 'Needs content.delete, or content.edit_own for your own unpublished entries.'
		handler: async ({ c, params, user }) =>
			ct := typeOf c, params.type
			e := await entryOf c, ct, params.id
			allow canRemoveEntry(user, e), 'This key cannot delete this entry'
			await cms(c).remove ct.id, e.id, user
			await audit(c).log user, 'content.delete', `${ct.id}#${e.id}`, { via: 'api', title: e.title }
			{ deleted: e.id }
	}
	registerEndpoint app, {
		method: 'POST', path: '/content/:type/:id/restore', capability: 'content.view', tag: 'Content'
		summary: 'Take an entry out of the trash, as a draft'
		handler: async ({ c, params, user }) =>
			ct := typeOf c, params.type
			e := need await cms(c).trashed(Number(params.id)), 'Not in the trash'
			need e.type === ct.id, 'Not in the trash'
			allow canRemoveEntry(user, e), 'This key cannot restore this entry'
			entry := await cms(c).untrash e.id, user
			await audit(c).log user, 'content.untrash', `${ct.id}#${e.id}`, { via: 'api', title: e.title }
			present c, ct, entry
	}
	registerEndpoint app, {
		method: 'DELETE', path: '/content/:type/:id/draft', capability: 'content.view', tag: 'Content'
		summary: 'Discard the unpublished changes of a published entry'
		handler: async ({ c, params, user }) =>
			ct := typeOf c, params.type
			e := await entryOf c, ct, params.id
			allow canEditEntry(user, e), 'This key cannot edit this entry'
			entry := await cms(c).discard ct.id, e.id, user
			await audit(c).log user, 'content.discard', `${ct.id}#${e.id}`, { via: 'api', title: e.title }
			present c, ct, entry
	}
	registerEndpoint app, {
		method: 'POST', path: '/content/:type/:id/status', capability: 'content.view', tag: 'Content'
		summary: 'Change status: draft, in_review, or published (now or scheduled with publishAt; an entry that is already live keeps its date unless publishAt is sent)'
		description: 'published puts unpublished changes live; in_review sends them to review while the live version stays. An entry without unpublished changes goes offline with draft or in_review.'
		body: { description: 'status, publishAt (ISO; future = scheduled), version (optional)', example: { status: 'published', publishAt: '2026-11-01T09:00:00Z' } }
		handler: async ({ c, params, body, user }) =>
			ct := typeOf c, params.type
			e := await entryOf c, ct, params.id
			checkVersion e, body.version
			present c, ct, await setStatus(c, ct, e, String(body.status ?? ''), body.publishAt, user)
	}
	registerEndpoint app, {
		method: 'GET', path: '/content/:type/:id/revisions', capability: 'content.view', tag: 'Content'
		summary: 'Revisions of an entry, newest first (with their data)'
		handler: async ({ c, params }) =>
			ct := typeOf c, params.type
			e := await entryOf c, ct, params.id
			(await cms(c).revisions e.id).map((r) => ({ id: r.id, title: r.title, slug: r.slug, created_at: r.created_at, author: r.author_email ?? null, data: r.data }))
	}
	registerEndpoint app, {
		method: 'POST', path: '/content/:type/:id/revisions/:rev/restore', capability: 'content.view', tag: 'Content'
		summary: 'Restore a revision (saved as a new revision)'
		handler: async ({ c, params, user }) =>
			ct := typeOf c, params.type
			e := await entryOf c, ct, params.id
			allow canEditEntry(user, e), 'This key cannot edit this entry'
			r := await cms(c).restore ct.id, e.id, Number(params.rev), user
			throw validationError(r.issues) unless r.ok
			await audit(c).log user, 'content.restore', `${ct.id}#${e.id}`, { via: 'api', revision: Number(params.rev) }
			present c, ct, r.entry
	}
	registerEndpoint app, {
		method: 'GET', path: '/content/:type/:id/translations', capability: 'content.view', tag: 'Content'
		summary: 'The entry in every language: state, and whether it is behind its source'
		handler: async ({ c, params }) =>
			ct := typeOf c, params.type
			e := await entryOf c, ct, params.id
			await cms(c).translations e
	}
	registerEndpoint app, {
		method: 'POST', path: '/content/:type/:id/translations', capability: 'content.create', tag: 'Content', created: true
		summary: 'Create the entry in another language (a linked draft; data replaces the copied values)'
		body: { description: 'locale, data? (translated field values; omitted fields are copied from the source), ai? (true: machine-translate the copied texts with Claude; needs ANTHROPIC_API_KEY)', example: { locale: 'de', ai: true } }
		handler: async ({ c, params, body, user }) =>
			ct := typeOf c, params.type
			e := await entryOf c, ct, params.id
			merged .= body.data ? { ...e.data, ...body.data } : null
			if body.ai
				throw apiError(400, 'AI translation needs the ANTHROPIC_API_KEY secret') unless aiAvailable()
				try
					merged = await aiTranslateData c, cms(c).fields(ct), (merged ?? e.data), cms(c).blockLookup, e.locale, String(body.locale ?? '')
				catch err
					throw apiError(502, `AI translation failed: ${err.message}`)
			r := await cms(c).translate ct.id, e.id, String(body.locale ?? ''), user, merged
			throw apiError(409, 'That translation exists already', { id: r.existing }) if !r.ok && r.existing
			throw validationError(r.issues) unless r.ok
			await audit(c).log user, 'content.translate', `${ct.id}#${e.id}`, { locale: body.locale, id: r.id, via: 'api' }
			present c, ct, r.entry
	}
	registerEndpoint app, {
		method: 'POST', path: '/content/:type/:id/translations/current', capability: 'content.view', tag: 'Content'
		summary: 'Mark a translation as up to date with its source'
		handler: async ({ c, params, user }) =>
			ct := typeOf c, params.type
			e := await entryOf c, ct, params.id
			allow canEditEntry(user, e), 'This key cannot edit this entry'
			await cms(c).markCurrent e
			{ current: true }
	}
	registerEndpoint app, {
		method: 'POST', path: '/render', capability: 'content.view', tag: 'Content'
		summary: 'Render Markdown with the site renderer (media resolved, sanitised)'
		body: { description: 'markdown', example: { markdown: '## Title\n\n:::tip\nHello\n:::' } }
		handler: async ({ c, body }) =>
			md := String(body.markdown ?? '').slice(0, 500000)
			renderMarkdown md, { media: await cms(c).lookupMedia(collectRefs(md).media) }
	}
