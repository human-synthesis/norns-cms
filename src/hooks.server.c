import { dev, version } from '$app/env'
import { boot } from '@human-synthesis/norns/server'
import { tronSerializer } from '@human-synthesis/norns-tron/server'
import { sessionHandle, can, audit } from '$lib/norns/auth/server/public'
import { securityHandle, pageCacheHandle, settings } from '$lib/norns/settings/server/public'
import { seoHandle } from '$lib/norns/seo/server/public'
import { consentHandle } from '$lib/norns/consent/server/public'
import { localeHandle } from '$lib/norns/i18n/server/public'
import { blockHandle } from '$lib/norns/protection/server/public'

// Every feature's module.c is eager-loaded at build time so boot() can
// register its bindings up front. Add a feature by adding a folder.
features := import.meta.glob './lib/norns/*/server/module.c', { eager: true }

// Order matters (each wraps the next):
//   pageCacheHandle stored public pages for visitors without a session; on
//                   a hit nothing below runs
//   blockHandle     blocked paths (scanner probes) → empty 403, nothing else runs
//   securityHandle  per-request nonce on every <script>, CSP + headers
//   sessionHandle   cookie → locals.user; guards /admin (staff) and /account
//                   (clients) for every method — actions run before layout
//                   loads, so a layout guard alone would not protect them
//   localeHandle    host + path → localisation and language (locals.locale),
//                   language redirects, <html lang dir>
//   seoHandle       redirects, crawl outputs per locale/host, 404 log
//   consentHandle   consent state → locals.consent; injects consented
//                   scripts and the loader into public pages
// Not `await boot`: a top-level await here leaves the built Worker unable to
// start ("Top-level await in module is unsettled"), so each hook waits instead.
// `bun run smoke` guards this.
booting := boot {
	features,
	serializer: tronSerializer(),
	// `can:` and `audit:` in page and route definitions go through these.
	can: (user, name) => can(user, name)
	audit: (entry, { container, user }) => audit(container).log(user, entry.action, entry.target ?? '', entry.detail ?? {})
	extraHandle: [
		pageCacheHandle({ version, minutes: (event) => settings(event.locals.container).get('site').then((s) => Number(s.pageCache) || 0) })
		blockHandle()
		securityHandle({ dev, mode: (event) => settings(event.locals.container).get('security').then((s) => s.csp) })
		sessionHandle({ protect: ['/admin'] })
		localeHandle()
		seoHandle()
		consentHandle()
	],
}

export handle := (input) =>
	app := await booting
	app.handle input

export handleError := (input) =>
	app := await booting
	app.handleError input
