import { route } from '@human-synthesis/norns/server'
import { error } from '@sveltejs/kit'
import { media } from '$lib/norns/media/server/public'

// Media files from R2 (or the local media directory). An address with the
// current ?v= is kept for a year; a plain one is checked again every hour,
// because the file behind it can be replaced. Only sniffed, allow-listed
// types are ever stored (no SVG / HTML), and nosniff stops reinterpretation.
export GET := route
	handler: async ({ container, event }) =>
		obj := await media(container).read event.params.key
		unless obj
			throw error 404, 'Not found'
		headers := {
			'content-type': obj.mime
			'cache-control': event.url.searchParams.get('v') === String(obj.version) ? 'public, max-age=31536000, immutable' : 'public, max-age=3600'
			etag: obj.etag
			'x-content-type-options': 'nosniff'
			'content-security-policy': "default-src 'none'; sandbox"
		} as Record<string, string>
		headers['content-disposition'] = `inline; filename="${obj.filename.replace(/"/g, '')}"` if obj.mime === 'application/pdf'
		return new Response(null, { status: 304, headers }) if event.request.headers.get('if-none-match') === obj.etag
		new Response(obj.body, { headers })
