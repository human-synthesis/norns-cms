import type { Container } from '@human-synthesis/norns/server'
import { error, redirect } from '@sveltejs/kit'
import type { ContentService, Viewer } from './service'
import type { ContentType, BlockDef } from '../shared/types'
import type { Entry, ListOpts } from './repo'
import { can } from '../../auth/shared/can'

export type { ContentType, Entry, BlockDef, Viewer }
export { compileFields } from './compile'
export { renderMarkdown, collectRefs, sanitizeHtml, escapeHtml, embedHtml } from './markdown.js'
export { formToObject } from './walk.js'
export { slugify, TRASH_DAYS } from './service'
export { diff } from './diff.js'

svc := (c: Container) => c.resolve('content.service') as ContentService

// The content facade: routes and other features call this, never the
// service or the repo directly. Everything that touches the database is
// async — await it.
export cms := (c: Container) => {
	types: () => svc(c).types()
	getType: (id: string) => svc(c).getType(id)
	typeByAlias: (id: string) => (c.resolve('content.registry') as any).byAlias(id)
	fields: (ct: ContentType) => svc(c).fields(ct)
	compile: (fields: any[]) => svc(c).compile(fields)
	form: (typeId: string) => svc(c).form(typeId)
	optionsFor: (key: string) => svc(c).optionsFor(key)
	withChoices: (field: any, key: string) => svc(c).withChoices(field, key)
	lookup: (key: string, q: string, ids?: number[]) => svc(c).lookup(key, q, ids)
	list: (typeId: string | null, opts?: ListOpts) => svc(c).list(typeId, opts)
	count: (typeId: string | null, opts?: ListOpts | string) => svc(c).count(typeId, opts)
	get: (typeId: string, id: number) => svc(c).get(typeId, id)
	byId: (id: number) => svc(c).byId(id)
	recent: (limit?: number) => svc(c).recent(limit)
	save: (typeId: string, id: number | null, raw: Record<string, any>, user: any, extra?: any) => svc(c).save(typeId, id, raw, user, extra)
	translate: (typeId: string, sourceId: number, locale: string, user: any, data?: any) => svc(c).translate(typeId, sourceId, locale, user, data)
	translations: (entry: Entry) => svc(c).translations(entry)
	markCurrent: (entry: Entry) => svc(c).markCurrent(entry)
	coverage: (entries: Entry[]) => svc(c).coverage(entries)
	localeCounts: (typeId: string) => svc(c).localeCounts(typeId)
	languages: () => svc(c).languages()
	currentLocale: () => svc(c).current()
	defaultLanguage: () => svc(c).defaultLanguage()
	rawFrom: (ct: ContentType, data: Record<string, any>) => svc(c).rawFrom(ct, data)
	setStatus: (typeId: string, id: number, status: string, opts?: { publishAt?: number | null, user?: any }) => svc(c).setStatus(typeId, id, status, opts)
	working: (entry: Entry) => svc(c).working(entry)
	discard: (typeId: string, id: number, user?: any) => svc(c).discard(typeId, id, user)
	trashed: (id: number) => svc(c).trashed(id)
	untrash: (id: number, user?: any) => svc(c).untrash(id, user)
	erase: (id: number, user?: any) => svc(c).erase(id, user)
	remove: (typeId: string, id: number, user?: any) => svc(c).remove(typeId, id, user)
	revisions: (entryId: number) => svc(c).revisions(entryId)
	revisionCount: (entryId: number) => svc(c).revisionCount(entryId)
	revision: (entryId: number, revId: number) => svc(c).revision(entryId, revId)
	restore: (typeId: string, id: number, revId: number, user: any) => svc(c).restore(typeId, id, revId, user)
	rerender: (ids?: number[]) => svc(c).rerender(ids)
	present: (ct: ContentType, entry: Entry, viewer?: Viewer) => svc(c).present(ct, entry, viewer)
	htmlOf: (entry: Entry) => svc(c).htmlOf(entry)
	urlFor: (ct: ContentType, entry: { slug: string, locale?: string }) => svc(c).urlFor(ct, entry)
	absoluteUrlFor: (ct: ContentType, entry: { slug: string, locale?: string }) => svc(c).absoluteUrlFor(ct, entry)
	pathIn: (ct: ContentType, entry: { slug: string, locale?: string }) => svc(c).pathIn(ct, entry)
	sectionPath: (ct: ContentType, locale: string) => svc(c).sectionPath(ct, locale)
	placesOf: (locale: string) => svc(c).placesOf(locale)
	alternatesOf: (ct: ContentType, entry: Entry) => svc(c).alternatesOf(ct, entry)
	resolve: (path: string, viewer?: Viewer | boolean, where?: any) => svc(c).resolve(path, viewer, where)
	search: (q: string, opts?: { page?: number, perPage?: number, locale?: string }) => svc(c).search(q, opts)
	query: (typeId: string, opts?: ListOpts & { member?: boolean, anyLocale?: boolean }) => svc(c).query(typeId, opts)
	lookupMedia: (ids: number[]) => svc(c).lookupMedia(ids)
	mediaRefs: (ct: ContentType, data: Record<string, any>) => svc(c).mediaRefs(ct, data)
	reassignAuthor: (fromId: number, toId: number | null) => (c.resolve('content.repo') as any).reassignAuthor(fromId, toId)
	nav: () => svc(c).nav()
	adminNav: (user?: any) => svc(c).adminNav(user)
	counts: () => svc(c).counts()
	statusCounts: (typeId: string) => svc(c).statusCounts(typeId)
	blocks: () => (c.resolve('content.registry') as any).blocks()
	blockLookup: (id: string) => (c.resolve('content.registry') as any).block(id)
}

// Who may edit an entry: anyone with content.edit_any, or its author with
// content.edit_own while it is not published.
export canEditEntry := (user: any, entry: Entry | null | undefined) =>
	return can(user, 'content.create') unless entry
	return true if can(user, 'content.edit_any')
	can(user, 'content.edit_own') && entry.author_id === user?.id && entry.status !== 'published'

// Who may delete: content.delete, or the author of an unpublished entry.
export canRemoveEntry := (user: any, entry: Entry | null | undefined) =>
	can(user, 'content.delete') || (can(user, 'content.edit_own') && entry?.author_id === user?.id && entry?.status !== 'published')

// --- extension points (called from a feature's module.c) --------------------

// Content types are bindings on the container, so registration order never
// matters.
export registerType := (app: Container, ct: ContentType) =>
	app.single `cms.type:${ct.id}`, => ct

// Extra fields added to every type the group applies to, on their own tab:
// { id, label, tab?, appliesTo?(ct), fields }
export registerFieldGroup := (app: Container, group: any) =>
	app.single `cms.fieldgroup:${group.id}`, => group

// A page block: { id, label, icon, fields, resolve?(props, { c, viewer, entry }) }.
// `resolve` runs per request and its result reaches the block component as `data`.
export registerBlock := (app: Container, block: BlockDef) =>
	app.single `cms.block:${block.id}`, => block

// Lifecycle hooks: beforeSave (may return replacement data), afterSave,
// draft (unpublished changes saved or discarded), status, slug, trash,
// delete (for good). fn receives { c, ct, entry?, prev?, data?, user, … }.
export registerHook := (app: Container, event: string, id: string, fn: (ctx: any) => any) =>
	app.single `cms.hook:${event}:${id}`, => fn

// Dynamic options for select-like fields: fn(c) → [{ value, label }].
export registerOptions := (app: Container, key: string, fn: (c: Container) => Promise<any[]>) =>
	app.single `cms.options:${key}`, => fn

// Admin navigation: { id, label, icon, href, section, order?, capability? }.
export registerAdminNav := (app: Container, item: any) =>
	app.single `cms.nav:${item.id}`, => item

// For routes taking a type id: the type, a redirect when the id is an old
// alias (renamed types keep working URLs), or a 404.
export typeOrRedirect := (c: Container, id: string, url: URL) =>
	ct := cms(c).getType id
	return ct if ct
	renamed := cms(c).typeByAlias id
	if renamed
		throw redirect 301, url.pathname.replace(`/${id}`, `/${renamed.id}`) + url.search
	throw error 404, `Unknown content type "${id}"`
