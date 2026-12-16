import { route } from '@human-synthesis/norns/server'
import { cms } from '$lib/norns/content/server/public'

// Choices for a reference field with many entries: ?key=entries:page&q=… or
// &ids=1,2 for the titles of what is already chosen.
export GET := route
	can: 'content.view'
	handler: async ({ container, event }) =>
		ask := (name: string) => (event.url.searchParams.get(name) ?? '').trim()
		ids := ask('ids').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 100)
		{ data: await cms(container).lookup(ask('key'), ask('q').slice(0, 100), ids) }
