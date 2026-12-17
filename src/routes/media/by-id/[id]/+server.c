import { route } from '@human-synthesis/norns/server'
import { error, redirect } from '@sveltejs/kit'
import { media } from '$lib/norns/media/server/public'
import { can } from '$lib/norns/auth/server/public'

// A media id → the file (/media/by-id/12). File addresses cannot be guessed but
// ids can be counted, so visitors only get files shown on a public page.
export GET := route
	handler: async ({ container, event, user }) =>
		id := Number event.params.id
		unless Number.isInteger(id) && (can(user, 'media.view') || await media(container).onPublicPage(id))
			throw error 404, 'Not found'
		m := await media(container).get id
		unless m
			throw error 404, 'Not found'
		throw redirect 302, m.url
