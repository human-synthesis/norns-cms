# norns-cms — guide to the code

Reference for whoever changes the CMS; read the part you need. The rules in short are in [CLAUDE.md](../CLAUDE.md).

A content management system that is an ordinary Norns app: SvelteKit 3 + Svelte 5 with Pug + Civet (`.n` components, `.c` modules), the `@human-synthesis/norns` runtime (feature folders, DI container, `page` / `route` wrappers with valibot validation) and `@human-synthesis/norns-ui`. Started from `norns-app`.

## Layout

```
src/
  hooks.server.c        boots the runtime; handles in order: blockHandle (blocked scanner paths and the country
                        filter → empty 403, nothing else runs), securityHandle (nonce + CSP), sessionHandle
                        (guards /admin for staff and /account for members, every method), localeHandle
                        (host + path → localisation + language, language redirects, <html lang dir>),
                        seoHandle (redirects, crawl outputs per locale/host, 404 log), consentHandle
  routes/
    (site)/[...path]    the whole public site, one locale-aware dispatcher: home, article list, category /
                        tag archives, author pages, entries, /cookies — matched against the language's
                        URL words inside the locale base; (site)/account/ is the members area
    admin/              staff area; content/[type] (generic list) and [id] (generic editor, revisions),
                        media, taxonomy/[taxonomy], users, roles, audit, profile, settings/[group], seo,
                        consent (stats, scripts, log), mail, maintenance; api/ (preview, media JSON)
    login/ reset/ invite/ verify/    staff sign-in and two-factor step, one-time links ((site)/account/login/2fa is the
                        members' step, in their language)
    forms/[slug]        public form submissions (POST; not localised by URL — the form posts its _locale)
    api/v1/[...path]   management API (bearer API keys); api/consent, api/content (public read), api/cron
    media/[...key]      media files. Crawl outputs (/robots.txt, /sitemap.xml per host; {base}/feed.xml,
                        {base}/llms.txt, {base}/llms-full.txt, {base}/sitemap-<type>.xml, *.md twins)
                        are served by seoHandle, not routes, because they exist per locale
  lib/norns/<feature>/  server/module.c (DI + registrations), repo.c / service.c (private),
                        server/public.c (the ONLY cross-feature import), shared/ (pure), ui/ (.n)
  lib/components/       auto-imported app components (Stat, EmptyState, PageHead)
tools/worker-cron.js    run by `bun run build`: appends scheduled() → POST /api/cron to the Worker entry the
                        adapter writes to .svelte-kit/cloudflare/worker/index.js
tools/smoke.js          `bun run smoke`: starts the built Worker on an empty local D1 and requests a few pages
migrations/<feature>/   source of truth (timestamped; applied in file-name order across features)
migrations/d1/          flat mirror for wrangler — run `bun run d1:sync` after adding a migration
tests/                  bun tests through the DI container; tests/e2e/browser.mjs and editor.mjs (Playwright, opt-in)
```

Features:

| Feature | Owns |
|---|---|
| `auth` | the `db` token; staff and client users, roles (rows) with capabilities (declared in code), sessions, invites / verification / reset / sign-in-step tokens, rate limits, audit log, `sessionHandle`; asks the registered second factor (`registerSecondFactor`) during sign-in |
| `settings` | settings groups (`registerSettings`), env access (`envVar`, `binding`, `siteOrigin`), `securityHandle`, `runMaintenance` |
| `content` | the engine: type registry, field types, field groups, blocks, hooks, option providers, admin nav; entries, revisions, rich Markdown renderer with cached HTML, public routing, members-only locking |
| `pages` | the page type (Markdown or blocks layout) and the general blocks (hero, text, columns, CTA, image, gallery, FAQ, embed) |
| `articles` | the article type, categories and tags (`terms`), authors, review notifications, article-list block |
| `media` | uploads (sniffed type, size limit) to R2 (`MEDIA`) or `data/media`, usage tracking, `/media/*` |
| `mail` | Aiosis Emails (`POST https://emails.aiosis.com/api/v1/messages`) with the required `AIOSIS_API_KEY` (scope `messages:send`). Every `mail(c).send` names a `purpose` that picks the sender on the mail domain: `signup@` (invite, verify, account exists), `signin@` (password reset), `notification@` (review requests, non-contact form submissions), `contact@` (contact form). Without the key, dev / tests / `MAIL_LOG_ONLY=true` only log to `mail_log` (dev "inbox"); anywhere else mail is refused and logged as failed (provider `missing`). Mail domain and notification addresses in Settings → Email (`MAIL_DOMAIN` var as fallback). Aiosis delivers only to addresses verified on its account, so it is for notifications to the team; failures are logged with the provider's message |
| `forms` | admin-defined forms (fields, delivery options, translations; contact and newsletter seeded), public `POST /forms/<slug>` (honeypot, minimum fill time, link count, rate limit; JSON or redirect), submissions inbox with statuses and CSV, notifications, the Form block and the optional footer form |
| `seo` | SEO field group and settings, head tags, JSON-LD (plus per-entry `seoJsonLd`), sitemaps, robots (AI crawler toggles), llms.txt, Markdown twins, feeds, redirects, 404 log, editor checks, location block. **Search engine notifications** (`server/indexing.c`): URLs go to IndexNow by hand (entry editor "Send to search engines", chosen URLs, whole site) and automatically per content type for new / updated / removed entries as set in the rules (`seo_state.indexnow_rules`, Admin → SEO & GEO, `PUT /seo/indexing/rules`); queued URLs are sent after the response (`waitUntil`); the key is made on first use and served at `/<key>.txt`; only public https hosts are announced (never localhost, `*.workers.dev`, `*.pages.dev`). Google gets `/sitemap.xml` of every host through the Search Console API (`GOOGLE_SERVICE_ACCOUNT`) from the cron when something changed; the cron also announces scheduled entries that went live. Status, log and "send now" at Admin → SEO & GEO |
| `consent` | banner settings, regional rules, GPC, script presets, consent records, injection + loader, cookie table block |
| `i18n` | languages (fallback, direction, URL words), localisations (sub-folder / sub-domain / domain hosting, languages, countries, content fallback), the URL builder and resolver (`shared/urls.js`), `localeHandle`, interface texts (`shared/catalog.js` + overrides), machine translation with Claude (`server/translator.js`) |
| `twofactor` | two-factor sign-in (TOTP + hashed recovery codes, secrets sealed with `CMS_SECRET`) in its own `two_factor` table; setup with a server-drawn QR code (`uqr`); **separate policies** for CMS staff (optional / owners and admins / all staff) and members (off / optional / required) in Settings → Two-factor sign-in. Registers itself as auth's second factor; `ui/TwoFactorCard.n` + `twoFactorActions` serve the admin profile (English) and the members' account page (translated). A member who must enrol keeps only `account.access` until they do, so members-only content and app routes guarded by a capability refuse them |
| `comments` | comments and threaded replies on any content type (`ct.comments !== false`): Settings → Comments (on/off, **which types** have them by default — a `checks` field — who may write: members or anyone, approval: all / visitors / none, reply depth, closing after N days, link limit, team email) and a per-entry switch (`commentsMode`: type default / open / closed / off, Details tab); public `POST /comments` (registered form `comments.post`, rate-limited, plain text → escaped HTML with `nofollow ugc` links); `ui/Comments.n` under entries (reply / messages via `?reply=`, `?commented=`, `?commentError=`, no JavaScript needed); Admin → Comments (Waiting / Approved / Spam / Trash, answer as the team, edit, delete — replies move up); `Comment` + `commentCount` in the JSON-LD; optional IndexNow ping on approval; in the member's data export; deleted members' comments anonymised by the daily purge, spam and trash purged after 30 days |
| `protection` | The **Security** panel (Admin → System → Security: overview, Country filter, Blocked paths, Cloudflare firewall, Form protection, Headers & CSP). **Cloudflare firewall** (`server/cloudflare.c`, `shared/firewall.js`): with an API token (Zone WAF: Edit, Zone: Read; sealed with `CMS_SECRET`, or the `CLOUDFLARE_API_TOKEN` secret; zone found from the site host or `CLOUDFLARE_ZONE_ID`) the blocked paths and the country filter are written as WAF custom rules (`ref` `norns_cms_*`, action block, `wildcard` paths, `ip.src.country`, limited to the site's hostnames, split under 3800 characters) — only the CMS's own rules are created, patched or deleted; automatic sync after each change (`waitUntil`), Sync now, Remove, preview; the Worker keeps filtering too. **Country filter** (`server/countries.c`, `shared/countries.js`): off / allow only the listed countries / block the listed ones, by Cloudflare's `request.cf.country` (`T1` = Tor; unknown → `unknown: allow | block`); the team's paths (admin, sign-in, `/api/v1`) are filtered only with `admin` on, and saving is refused when it would lock out the person saving; `/api/cron` is never filtered; settings cached per isolate 60 s, refusals counted per country. **Blocked paths** (`server/paths.c`, `shared/paths.js`): patterns (`/wp-login.php`, `/wp-admin*`, `*.php`) answered by `blockHandle` with an empty 403 before anything else runs; compiled list cached per isolate for 60 s, hits counted in memory and written about once a minute; a starting list of common scanner paths (migration, re-addable); patterns that would match a path the site needs (`PROTECTED`) are refused; Admin → System → Blocked paths (add, test a path, pause, remove, suggestions from the 404 log) and a Block button per row in the SEO 404 log (`seo(c).blockFromLog` blocks and clears the rows it covers). A Worker cannot drop the TCP connection; a Cloudflare WAF rule can. Form protection for **every public form**: the registry (`registerForm` for forms in code, `registerFormSource` for runtime ones like Forms), a managed honeypot (`_hp`) and signed render time (`_g`, per-form `minMs`), Cloudflare Turnstile when keys are set (Admin → Form protection; secret sealed with `CMS_SECRET`; `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` env win, `TURNSTILE_ENABLED=false` switches it off), per-form switches and 30-day outcome counts. `ui/FormGuard.n` goes inside the form, `protect(pageActions, { action: '<form id>' })` wraps the route's actions; the root layout puts its settings on `page.data.guard` |
| `api` | API keys (hashed, capability-limited, acting for their creator), the endpoint registry, router (`/api/v1`), OpenAPI document, admin key management and docs |

**Extension points** (all called from a feature's `module.c`, all bindings on the root container so order never matters): `registerType`, `registerFieldGroup`, `registerBlock` (a block's `resolve(props, { c, viewer, entry })` runs per request; add its component to `pages/ui/BlockRenderer.n`), `registerHook` (`beforeSave` may return replacement data; `afterSave`, `status`, `draft`, `slug`, `trash`, `delete`), `registerOptions`, `registerAdminNav` (from `content/server/public`; see *Admin menu* below); `registerCapabilities`, `registerSecondFactor` (from `auth/server/public`); `registerForm`, `registerFormSource` (from `protection/server/public`); `registerSettings` (from `settings/server/public`).

**Admin menu.** `cms.adminNav(user)` builds sections **Content**, **Site**, **Admin** → items → children, from `registerAdminNav`. An item is `{ id, label, icon, section, order, capability?, href? }`; its children `{ id, parent, label, href, order, capability? }` are the tabs on its screens. Screens for the few who run the site go under `parent: 'settings'` with an `icon` and `description` (a card on the Settings page) and may have children of their own. Without `href` an item opens its first child, and goes when the user may see none. Content types are items with id `type-<type id>`, so a feature can add a tab (Categories under `type-article`). Keep the menu at nine items: add a tab or a Settings card. Ctrl+K finds every screen and entry.

**Adding a content type** is a feature folder with `shared/types.c` (`id`, `label`, `labelPlural`, `icon`, `basePath`, `listable`, `tabs?`, `fields`) and a `server/module.c` that calls `registerType`. The admin list, editor (tabs, SEO tab, revisions), public routing, sitemap, llms.txt and API pick it up. Field types: `text`, `textarea`, `markdown`, `code`, `number`, `boolean`, `datetime`, `select`, `tags`, `lines`, `email`, `url`, `image`, `reference`, `references`, `users`, `term`, `blocks`, `repeater`, `json`, `checks` (several values from `options` or `optionsFrom`) (see `content/server/fields.c`, `content/ui/FieldEditor.n`, `content/ui/JsonField.n`). `showIf: { field, equals }` hides a field in the editor; `default` applies when a key is absent.

**Saving and publishing.** `cms(c).save()` on a published entry writes `entries.draft` (JSON) and leaves the live columns alone; `setStatus(…, 'published')` puts the draft live, `'in_review'` sends it to review (`draft_status`), `discard()` drops it. So a test or script that changes a live entry needs `save` **and** `setStatus`. `afterSave` runs when the live values change, `draft` when only the draft does. Edit from `cms(c).working(entry)`, not `entry.data`. `save(…, { version })` returns `{ ok: false, conflict }` when someone saved since. `remove()` moves to the trash (`deleted_at`; the repo hides it everywhere), `untrash()` restores a draft, `erase()` and the daily purge (30 days) delete for good and run `delete`. SQL on `entries` outside the repo must filter `deleted_at`. Several writes that belong together go through `db.batch([[sql, params], …])`, never separate `run` calls.

**Permissions.** Routes check capabilities with `requireCap(user, 'content.publish')`; the admin nav hides what the user lacks. Owners and admins hold `*`; editor, author, viewer and member are built-in rows in `roles`; custom roles pick from the capabilities features declare. Only owners manage owners, the last active owner cannot be removed, nobody changes their own role or status. **Nobody hands out more than they have**: giving a staff role, or changing, resetting or signing out someone who has it, needs every capability of that role (`auth(c).grantProblem`, part of `auth(c).guard`); the same goes for the capabilities of a custom role. An API key counts with its own capabilities, not its maker's.

**Guarding a path.** Never compare `event.url.pathname` to decide who may see something: it is not decoded, while the router does decode it (`/%61dmin` runs `/admin`). Use `isUnder(event, '/admin')` or `routePath(event)` from `settings/server/public`.

**Sessions.** The cookie holds a random token; the `sessions` table, and so `user.sessionId`, only its SHA-256. Changing one's own email needs the current password, and a member confirms the new address.

**Secrets** (`wrangler secret put`, `.dev.vars` locally — never in `wrangler.toml`): `CMS_SECRET` (encrypts 2FA secrets and the Turnstile secret key, signs form tokens), `CRON_SECRET` (cron triggers: daily maintenance at `17 3 * * *`, search engine notifications every half hour), `GOOGLE_SERVICE_ACCOUNT` (optional: service-account key file JSON; sitemap submission to Search Console), `AIOSIS_API_KEY` (required: mail through Aiosis Emails), `TURNSTILE_SECRET_KEY` (optional: overrides the key saved in Admin → Form protection), `CLOUDFLARE_API_TOKEN` / `CLOUDFLARE_ZONE_ID` (optional: override the token and zone saved in Security → Cloudflare firewall), `ANTHROPIC_API_KEY` (optional: AI translation; `ANTHROPIC_MODEL` overrides the default `claude-opus-5-5`). Vars: `CMS_PUBLIC_URL` (the primary localisation's host); `MAIL_DOMAIN` (sender domain set up in Aiosis); `AIOSIS_API_URL` overrides the Aiosis base URL.

**Sub-domain and domain localisations** need their host attached to the Worker: `bun run domains` lists them, `bun run domains -- --remote --apply` attaches missing ones as Workers custom domains (Cloudflare token required).

Import project code explicitly (`import { cms } from '$lib/norns/content/server/public'`); inside `src/lib/norns/**` use relative paths (`../../content/server/public`) so `bun test` can resolve them. Only framework helpers and norns-ui components (plus `src/lib/components`) are auto-imported.

## Localisation (every feature must respect it)

Content is stored **per language** (`entries.locale`); translations share a `translation_group`. A request's locale (localisation + language, its `base` and `origin`) is on `event.locals.locale` and, for code without the event, through `cms(c).currentLocale()` / the i18n service, which read it from the request scope.

- **URLs:** never build public URLs by hand. Use `cms(c).urlFor(ct, entry)` (path in the request's localisation), `cms(c).absoluteUrlFor`, `cms(c).sectionPath(ct, lang)`, `articles(c).termUrl(term, lang)`, `i18n(c).link(lang)` for a language's base, and `i18n(c).placesOf(lang)` for every place a language is shown.
- **Queries:** public lists go through `cms(c).query(...)`, which filters by the request's language and localisation; pass `anyLocale: true` only for deliberate cross-language lists.
- **Texts:** every string the public theme, members' pages or member emails show is a catalogue key in `i18n/shared/catalog.js`, **with values in all six built-in languages** (en, de, fr, es, it, ro); components use `t('key', vars)` and `fmtDate()` from `i18n/ui/t.js`, server code `tFor(c, lang)`. Admin screens stay English.
- **Settings:** a field read on the public site that people write in their language gets `translatable: true`; read it with `settings(c).localized(group)`, never `get()` on public pages.
- **Layouts that depend on the locale must read `url.pathname` in their load**, or SvelteKit will not rerun them on client-side navigation into another language.
- **Crawl outputs are edge-cached for 10 minutes** (`Cache-Control: public` + adapter-cloudflare's cache), so a just-published page shows up in feeds and sitemaps after that.

## Every public form is protected

A form a visitor can submit without being signed in (sign-in, registration, password reset, contact, newsletter, anything an app adds) must be registered and guarded — `tests/protection.test.js` fails otherwise:

1. Register it from the owning feature's `module.c`: `registerForm(app, { id: '<feature>.<name>', label, group, path, audience?: 'staff', minMs?, turnstile?: false })`. `minMs: 0` for sign-in forms (password managers submit instantly).
2. Put `FormGuard(id="<id>" form!="{form}")` inside the `<form>`, before the submit button (import from `$lib/norns/protection/ui/FormGuard.n`).
3. Rename `export actions := page.actions` to `pageActions := page.actions` and export `protect pageActions, { <action>: '<id>' }`. A `+server.c` endpoint calls `protection(c).check(event, id, formData)` itself.

## Every feature ships its API

The CMS has a management API at `/api/v1` (API keys from Admin → API; guide in `docs/API.md`; live reference at Admin → API → Documentation and `/api/v1/openapi.json`). **Anything a person can do in the admin must also be possible through the API.** When you add or change a feature:

1. Register its endpoints in `<feature>/server/api.c` with `registerEndpoint(app, { method, path, capability, tag, summary, query?, body?, handler })` and call that from the feature's `module.c`. Shape and helpers (`apiError`, `validationError`, `paging`, `need`, `allow`): `src/lib/norns/api/server/router.js` and `public.c`.
2. Reuse the feature's facade and the same permission rules as the admin route (`canEditEntry`, owner rules, capability per action). Never add an API-only shortcut around a check.
3. Audit writes with `{ via: 'api' }` in the meta, like the admin does.
4. Give every endpoint a `summary`, a `tag`, its `capability` (or `null` for any key), `query` docs and a `body` example: the reference and OpenAPI are generated from them, and `tests/api.test.js` fails on undocumented endpoints.
5. Add a test in `tests/api.test.js` driving the endpoint through `handleApi`, and update `docs/API.md` when you add a new concept (not for each endpoint — the reference covers those).

API keys themselves are managed only in the admin, never through the API.

## Commands

```sh
bun run migrate up     # apply migrations to data/app.db (DATABASE_URL=file:... to override)
bun run cms:seed       # first admin: CMS_ADMIN_EMAIL / CMS_ADMIN_PASSWORD from env, or argv
bun run dev            # http://localhost:5173 — admin at /admin, sign in at /login
bun run lint           # norns lint — Civet / Pug pitfall scan (templates + script blocks)
bun run check          # norns check — preprocess + compile every .n / .c; file:line:column errors
bun run build          # full Vite build
bun test               # tests/*.test.js (features through the DI container)
bun tests/e2e/browser.mjs         # Playwright smoke test against a running server (E2E_URL, E2E_EMAIL, E2E_PASSWORD)
bunx norns diag <file>            # JS that Civet emits for a .c / .n script
bunx norns diag --template <f.n>  # Svelte source the compiler sees after Pug / Civet / auto-import
```

```sh
bun run db:migrate     # local D1 (.wrangler/state), read by `bun run dev` via the adapter's dev emulation
bun run db:seed        # first admin on the local D1; db:migrate:remote / db:seed:remote for production
bun run preview        # wrangler dev (workerd) over the production build — the closest thing to production
bun run smoke          # after a build: start the Worker and request a few pages (lint, check and tests cannot see a Worker that does not start)
bun run deploy         # build + smoke + remote migrations + wrangler deploy; needs a logged-in wrangler
```

**Storage.** `auth/server/db.js` exposes one async surface (`all`, `get`, `run`, `exec`) over two backends: D1 when `env.DB` from `cloudflare:workers` is present (production, and `bun run dev` through adapter-cloudflare's emulation; read only through `envVar()` / `binding()` in `settings/server/env.js`, since SvelteKit 3 no longer fills `event.platform`), otherwise the SQLite file at `DATABASE_URL` (`bun test`, a Bun/Node server without D1; under Node install `better-sqlite3`). Because `db` is resolved per request, `db`, repos and services are **transient** bindings (`app.bind`), never `single`. Every repo/service/facade call that touches the database returns a promise: always `await`.

Deploys and pushes are user-gated: never push or run `wrangler deploy` without an explicit go-ahead in the current conversation.

## Details worth knowing

- `event.locals.container` is the per-request scope set by `contextHandle`; `event.locals.user` is set by `sessionHandle` and reaches handlers as `user`.
- The editor validates inside the service, not through the `input` of `page.actions`, because the schema depends on `params.type`. Return `fail(400, { errors: issues, values })` so `<Form>` / `<Field>` show the messages.
- A script-level name `state`, `derived` or `effect` in a `.n` file collides with the compiled runes (`norns lint` reports it).
- Keep `optimizeDeps.exclude: ['@human-synthesis/norns-ui']` in `vite.config.js`: otherwise a dev-time re-optimization hands `.n` files to esbuild ("No loader is configured for .n files").
- `$lib` comes from `nornsCivetPlugin()`; `$app/environment` is now `$app/env`; the visitor's country is `event.request.cf`.
- With `curl`, form actions need `-H 'Origin: http://localhost:5173'` (CSRF check) and `-H 'Accept: text/html'`; without Accept, SvelteKit answers in its JSON action protocol with status 200. Use `--data-urlencode 'body@file'` for multi-line Markdown; the container shell is `sh`, so `$'…'` does not work.

## Content is not trusted

Anyone who writes may be someone else tomorrow, so nothing typed into the CMS may run in a visitor's or colleague's browser:

- `renderMarkdown` escapes all text and filters raw HTML through an allowlist. A new renderer or directive must escape what it prints, and `tests/security.test.js` (*Markdown cannot carry script*) must get its case.
- The nonce goes only to `<script>` tags written as `<script>` or `<script …>`.
- `consent.scripts_custom` is needed for everything that decides which code runs on the site: pasted code, Google Tag Manager, Matomo and a Plausible script from another address.
- After an update that changes the renderer, run Maintenance → *Re-render all*: pages keep the HTML of their last save.
- A list for visitors filters `visibility`: an entry in the page data arrives whole, also when the page shows only its title.

## Page cache

Settings → Site → *Page cache* keeps rendered public pages, feeds, sitemaps and `llms.txt` for the chosen minutes (Off by default). `pageCacheHandle` (`settings/server/page-cache.c`) runs before every other handle, so a hit makes no database query.

- A page is stored only when its `load` sets `event.locals.cacheable = true` and it answers 200 to a person without a session. Crawl outputs (`.xml`, `.txt`, `.md`) always qualify.
- **Nothing on a cacheable page may depend on who asks**, except what the handle knows about: country, Global Privacy Control, the cookie choice and the language negotiation on `/` are part of the key; the script nonce, the form time and the consent id are put in per visitor. A new per-visitor value needs the same treatment and a test in `tests/page-cache.test.js`, or the page must not set `cacheable`.
- Changes are not pushed to the cache: a page is at most that many minutes old. Signed-in people always get the current page.
- A new build starts with an empty cache. The response header `x-cms-cache` says `hit` or `miss`. The Cache API does nothing on `*.workers.dev`, so test it on a custom domain or with `bun run e2e site`.

## Background tasks

`jobs(c).add(type, payload, { label, error, final })` hands over work that failed; `registerJob(app, { type, label, run(c, payload) })` in a `module.c` says how to do it. It runs again after 5 and 30 minutes, 2, 8 and 24 hours (at the next half-hourly cron), then stays on Admin → Failed tasks, where a person can retry it. `run` throws when it fails; an error with `final: true` is not retried by itself. Payloads are sealed with `CMS_SECRET`, never shown, and deleted when the task is done. IndexNow keeps its own queue of URLs (Admin → SEO → Search engines), because it sends them in batches.

## Search

`entries_fts` (FTS5) holds the title and readable text of every entry as it is on the site; unpublished changes are never in it. `EntriesRepo.index()` keeps it on save, publish and re-render. `cms(c).list(type, { q })`, the quick search and the API look in it too; `cms(c).search(q)` is for visitors (live, public entries in the request's language, best match first) and feeds `/search`, switched on in Settings → Site. After the migration, older entries are found by title only until Maintenance → *Re-render all* has run. `wrangler d1 export` cannot export a database with FTS5 tables: drop `entries_fts` in a copy first, or use D1 Time Travel for backups.

Reference fields list up to 100 entries; with more, `ReferencePicker` finds them while typing (`/admin/options.json`).

## Media

JPEG files lose what the camera wrote besides the picture (place, time, device) on upload; only the rotation is kept. PNG, WebP and AVIF files are stored as they are. `/media/by-id/<id>` leads visitors only to files shown on a live, public entry; staff with `media.view` reach all of them.

A folder is only a name on the file. The address `/media/<key>` never changes: *Replace the file* puts new bytes of the same type behind it and raises `version`, which the CMS adds as `?v=` so that browsers fetch the new one (addresses with the current `v` are kept for a year, plain ones for an hour). The browser shrinks photos over 2560 pixels before the upload, unless that is switched off; *Cloudflare Image Resizing* in Settings → Site adds smaller sizes per screen.
