import { route } from '@human-synthesis/norns/server'
import { cms } from '$lib/norns/content/server/public'

// Entries for the quick search (Ctrl+K), by title or address.
export GET := route
	can: 'content.view'
	handler: async ({ container, event }) =>
		q := (event.url.searchParams.get('q') ?? '').trim().slice(0, 100)
		found := if q then await cms(container).list(null, { q, limit: 8, brief: true }) else []
		data := found.map (e) =>
			ct := cms(container).getType e.type
			{ label: e.title || '(untitled)', hint: `${ct?.label ?? e.type} · /${e.slug}`, href: `/admin/content/${e.type}/${e.id}`, icon: ct?.icon ?? 'lucide:file-text' }
		{ data }
