import { backgroundTask } from './env.js'
import { signValue } from './secrets.js'
import { buildCsp } from './security.js'
import { decodeConsent } from '../../consent/shared/config'

// The page cache: rendered public pages, feeds, sitemaps and llms.txt, kept
// for the minutes set in Settings → Site and answered without a database
// query. It wraps every other handle, so nothing else runs on a hit.
//
// Only what is the same for everybody is stored. A page says so itself by
// setting `event.locals.cacheable` in its load; crawl outputs always qualify.
// What differs per visitor is either
//
//   part of the key     the build, host, path, page number, country, Global
//                       Privacy Control, the cookie choice, and on / the
//                       languages the browser asks for (it may redirect)
//   put in afterwards   the script nonce, the signed form time, the consent
//                       id: the stored copy holds placeholders
//   not cached at all   anyone with a session, any other query string,
//                       anything but a 200
//
// Pages are not cleared when content changes: they are at most that many
// minutes old. Staff are signed in, so they always see the current page.

NONCE := '__cms_nonce__'
TOKEN := '__cms_token__'
VISITOR := '__cms_visitor__'
TOKEN_RE := /\b\d{13}\.[0-9a-f]{32}\b/g
SKIP := /^\/(admin|account|login|api|media|invite|reset|verify|forms|comments|_app|cdn-cgi)(\/|$)/
CRAWL := /\.(xml|txt|md)$/
// Added by advertisements and newsletters; the page does not read them.
TRACKING := /^(utm_\w+|gclid|gbraid|wbraid|fbclid|msclkid|mc_cid|mc_eid)$/
// Kept with the stored copy, never sent.
LANG_HEADER := 'x-cms-lang'
AGE_HEADER := 'x-cms-stored'

// The languages a browser asks for, in order, without their weights.
languagesOf := (header: string | null) =>
	String(header ?? '').toLowerCase().split(',').map((x) => x.split(';')[0].trim()).filter((x) => /^[a-z]{1,8}(-[a-z0-9]{1,8})*$/.test(x)).slice(0, 8).join(',')

// Where a request's page is stored, or null when it must be rendered.
export cacheKey := (event: any, version: string) =>
	{ request, url, cookies } := event
	return null unless request.method === 'GET' && !event.isDataRequest && !SKIP.test(url.pathname)
	return null if cookies.get('cms_session') || cookies.get('cms_mfa') || request.headers.get('authorization')
	page .= ''
	tracked .= false
	for [name, value] of url.searchParams
		if name === 'page' && /^\d{1,4}$/.test(value)
			page = value
		else if TRACKING.test name
			tracked = true
		else
			return null
	consent := decodeConsent cookies.get('cms_consent')
	parts := [
		version, url.host, url.pathname, page
		String(request.cf?.country ?? request.headers.get('cf-ipcountry') ?? '').toUpperCase()
		request.headers.get('sec-gpc') === '1' ? 'gpc' : ''
		consent ? `${consent.version}:${JSON.stringify(consent.choice)}` : ''
		url.pathname === '/' ? languagesOf(request.headers.get('accept-language')) : ''
	]
	{ key: `${url.origin}/__cms_page_cache?k=${encodeURIComponent(JSON.stringify(parts))}`, visitor: consent?.id ?? '', tracked }

formToken := =>
	ts := String(Date.now())
	`${ts}.${signValue(ts, 'form-token').slice(0, 32)}`

// `store` is the Cache API (caches.default); without one nothing is cached.
// `minutes(event)` reads the setting and runs only after a miss.
export pageCacheHandle := (opts: { version: string, minutes: (event: any) => Promise<number>, store?: () => any }) =>
	storeOf := opts.store ?? (=> (globalThis as any).caches?.default)
	async ({ event, resolve }: any) =>
		store := storeOf()
		where := store ? cacheKey(event, opts.version) : null
		return resolve(event) unless where

		hit := await store.match(where.key).catch(=> undefined)
		return await personal(event, hit, where.visitor) if hit

		response := await resolve event
		// A tracking parameter could have reached the page, so that copy is not kept.
		return response unless response.status === 200 && !where.tracked && (event.locals.cacheable || CRAWL.test(event.url.pathname))
		minutes := await opts.minutes(event).catch(=> 0)
		return response unless minutes > 0

		body := await response.text()
		headers := new Headers response.headers
		kept := neutral body, headers, event.locals.nonce, where.visitor
		kept.headers.set LANG_HEADER, event.locals.locale?.language ?? ''
		kept.headers.set AGE_HEADER, String(Date.now())
		kept.headers.set 'cache-control', `public, max-age=${Math.round(minutes * 60)}`
		writing := store.put(where.key, new Response(kept.body, { headers: kept.headers })).catch((e: any) => console.error('page cache', e))
		later := backgroundTask()
		if later then later(writing) else await writing
		headers.set 'x-cms-cache', 'miss'
		new Response body, { status: 200, headers }

// The copy everybody can share.
neutral := (body: string, from: Headers, nonce: string | undefined, visitor: string) =>
	headers := new Headers from
	for name of ['set-cookie', 'etag', 'content-length']
		headers.delete name
	text .= body.replace(TOKEN_RE, TOKEN)
	text = text.replaceAll(nonce, NONCE) if nonce
	text = text.replaceAll(visitor, VISITOR) if visitor
	for name of ['content-security-policy', 'content-security-policy-report-only']
		headers.set name, buildCsp(NONCE) if headers.has(name)
	{ body: text, headers }

personal := async (event: any, hit: Response, visitor: string) =>
	headers := new Headers hit.headers
	// A browser may not keep a page longer than the cache itself does.
	crawl := CRAWL.test event.url.pathname
	headers.set 'cache-control', crawl ? 'public, max-age=600' : 'private, no-cache'
	headers.set 'x-cms-cache', 'hit'
	headers.set 'age', String(Math.max(0, Math.round((Date.now() - Number(headers.get(AGE_HEADER))) / 1000)))
	lang := headers.get LANG_HEADER
	headers.delete LANG_HEADER
	headers.delete AGE_HEADER
	return new Response(hit.body, { headers }) if crawl
	// What localeHandle does on a page it renders.
	if lang && event.cookies.get('cms_lang') !== lang
		headers.append 'set-cookie', `cms_lang=${lang}; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax${event.url.protocol === 'https:' ? '; Secure' : ''}`
	nonce := newNonce()
	for name of ['content-security-policy', 'content-security-policy-report-only']
		headers.set name, buildCsp(nonce) if headers.has(name)
	text := (await hit.text()).replaceAll(NONCE, nonce).replaceAll(TOKEN, formToken()).replaceAll(VISITOR, visitor)
	new Response text, { headers }

newNonce := => btoa String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16)))
