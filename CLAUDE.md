# norns-cms — agent guide

A CMS that is an ordinary Norns app on Cloudflare Workers + D1. Start with `bunx norns map`. **Before changing a feature, read its part of [docs/GUIDE.md](docs/GUIDE.md)** (layout, features, extension points, storage, secrets, commands); the API is in [docs/API.md](docs/API.md).

## Rules

- **Boundaries:** other code imports a feature only through `server/public`, `shared/` or `ui/`; relative paths inside `src/lib/norns/`. `norns lint` checks it. Extend through the `register…` functions in a feature's `module.c`, not by editing another feature.
- **Saving:** `cms(c).save()` on a published entry writes a draft; only `setStatus(…, 'published')` changes the site. Edit from `cms(c).working(entry)`. SQL on `entries` outside the repo filters `deleted_at`. Writes that belong together go through one `db.batch([…])`.
- **Database:** only `auth/server/module.c` opens it. Every call is async: `await` it. After adding a migration run `bun run d1:sync` and commit `migrations/d1/` too. Never edit a migration that has run.
- **Permissions:** every admin route and action has `can:` or `requireCap`. A new protected area also goes into `sessionHandle({ protect })` in `hooks.server.c`. Checks on one record stay in the service.
- **Every public form is guarded:** `registerForm` in `module.c`, `FormGuard` inside the form, `protect pageActions, { … }` around the actions.
- **Every feature ships its API:** what a person can do in the admin also works through `/api/v1`, with the same checks: `registerEndpoint` in `<feature>/server/api.c`, audited with `{ via: 'api' }`, tested in `tests/api.test.js`.
- **Languages:** never build public URLs by hand (`cms(c).urlFor`, `i18n(c).link`). Public lists use `cms(c).query`. Text on public pages and in member mail is a key in `i18n/shared/catalog.js`, in all six languages; admin screens stay English. Public settings: `settings(c).localized(group)`.
- **Page cache:** public pages are cached for anonymous visitors. What differs per visitor must not be in the HTML of a page without opting out; see *Page cache* in the guide.
- **Background work** (mail, webhooks, pings) goes through `jobs(c).add`, so that it is retried and failures are visible.
- **Consent:** third-party code only through the consent manager. **Secrets** never in `wrangler.toml`.
- **Menu:** at most ten items; add a tab or a Settings card.
- Never push or deploy without an explicit go-ahead in the current conversation.

After `bun run build`: `bun run smoke` starts the built Worker, `bun run e2e` drives it in a browser.

## Working with norns (Civet + Pug + Svelte 5)

`.c` is Civet, `.n` is a Pug template plus a Civet `<script>`. **When Civet does not parse something, write that file in `.js`**; do not fight the parser.

**Look things up instead of reading files:**

```sh
bunx norns map [feature]     # what each feature offers, every route and who may use it
bunx norns ui [Component]    # props and an example
bunx norns diag <file>       # the JS Civet makes of it; --template for the Svelte markup of a .n
bunx norns review [commit]   # permissions, routes, SQL and public functions this change touches
bunx norns verify            # lint, check, tests, build; prints only what fails
```

**Syntax.** `x := 1` is const, `x .= 1` is let: `$state` you reassign needs `.=`. In Pug: `attr!="{expr}"`, text `{expr}`, `+if('a')` / `+elseif('b')` / `+else`, `+each('rows as row (row.id)')`, `+snippet('name', arg)`, `| {@render name(x)}`, `| {@html x}`. One element per line; a parse error shows on the line after the mistake. `norns lint` explains the other known traps when you hit one.

**What no tool tells you:**

- `raw: any` alone on a line is not a declaration: write `raw .= null` or `let raw: any = null`.
- `x = y if (a)[k]` calls `y`; name the condition first.
- A layout `load` does not protect form actions: SvelteKit runs `?/action` first. Use `can:` on the action or route.
- `page.actions` handlers get `{ input, container, event, user }`; route parameters are in `event.params`.
- `+page.server.c` actions take `formData`; JSON from `fetch` goes to a `+server.c` route.
- norns-ui `Tabs` renders only the active panel: fields on the others are not submitted. For a form, toggle `hidden` on your own panels.
- Bindings and secrets on Cloudflare: `import { env } from 'cloudflare:workers'`. Anything that resolves `db` is bound with `app.bind`, never `single`.
- There is no `svelte.config.js`: options go flat into `sveltekit(nornsConfig({ … }))` in `vite.config.js`. Keep `server.allowedHosts: true` there.
- `svelte-check` does not read `.n` or `.c`; `norns check` does.
- No ORM in apps, Drizzle included: hand-written SQL in `repo.c`, or `resource()`. Why: `resource()` already covers CRUD; SQL stays in one place; the schema has one source, the SQL files `norns migrate` runs; and `and` / `or` / `not` are Civet operators, so `import { and } from 'drizzle-orm'` does not parse. The `norns` drivers still support Drizzle for other projects.
- No `bcrypt` / `argon2` / `Bun.password` (`node:crypto` scrypt).
- `podman-compose restart` keeps old environment variables: `up -d --force-recreate <service>`.

**Done means:** `norns verify` passes, and you requested the changed route through `bun run dev` with `curl`, POST actions included (`-H 'Origin: http://localhost:5173' -H 'Accept: text/html'`).
