// Each test here is a way in that once worked.
import { describe, test, expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { bootApp, modules } from './helpers.js';
import { auth, safeNext, sessionHandle } from '../src/lib/norns/auth/server/public.c';
import { mail } from '../src/lib/norns/mail/server/public.c';
import { settings, securityHandle, isUnder, routePath } from '../src/lib/norns/settings/server/public.c';
import { twoFactor } from '../src/lib/norns/twofactor/server/public.c';
import { apiKeys, handleApi } from '../src/lib/norns/api/server/public.c';
import { totp } from '../src/lib/norns/twofactor/server/totp.js';
import { ipBucket } from '../src/lib/norns/auth/server/ip.js';
import { cms, registerType } from '../src/lib/norns/content/server/public.c';
import { renderMarkdown } from '../src/lib/norns/content/server/markdown.js';
import { media } from '../src/lib/norns/media/server/public.c';
import { stripJpegMetadata } from '../src/lib/norns/media/server/jpeg.js';
import { seo } from '../src/lib/norns/seo/server/public.c';
import { comments } from '../src/lib/norns/comments/server/public.c';
import { forms } from '../src/lib/norns/forms/server/public.c';
import { protection } from '../src/lib/norns/protection/server/public.c';
import { consentHandle, runsOwnCode } from '../src/lib/norns/consent/server/public.c';
import { parseSources } from '../src/lib/norns/articles/shared/types.c';
import { csvCell } from '../src/lib/norns/forms/shared/csv.js';

const PW = 'correct horse battery';
const login = (c, email, ip = '1.2.3.4', pw = PW) => auth(c).login(email, pw, { ip });
const add = async (c, email, role, opts) => auth(c).getUser(await auth(c).createUser(email, role, PW, role, opts));
const linkFrom = async (c, email, kind) => new RegExp(`/${kind}/([A-Za-z0-9_-]+)`).exec((await mail(c).lastTo(email)).body)[1];
/** Staff with users.manage and roles.manage, and nothing else. */
const helpDesk = async (c, owner) => {
	await auth(c).saveRole({ kind: 'staff', label: 'Help desk', capabilities: ['users.view', 'users.manage', 'roles.manage'] }, owner);
	await add(c, 'desk@example.com', 'help_desk');
	return (await login(c, 'desk@example.com')).user;
};

describe('sessions', () => {
	test('nothing read from the database or shown on a page signs anyone in', async () => {
		const c = await bootApp();
		const o = await add(c, 'o@example.com', 'owner');
		const { session, user } = await login(c, 'o@example.com');
		const rows = await c.resolve('db').all('SELECT id FROM sessions');
		expect(rows).toEqual([{ id: createHash('sha256').update(session.id).digest('hex') }]);
		for (const seen of [await auth(c).sessions(o.id), await auth(c).exportData(o.id), user]) expect(JSON.stringify(seen)).not.toContain(session.id);
		expect(await auth(c).userForSession(rows[0].id)).toBeUndefined();
		expect((await auth(c).exportData(o.id)).sessions[0].id).toBeUndefined();
		expect((await auth(c).userForSession(session.id)).id).toBe(o.id);
	});

	test('signing out other devices keeps this one', async () => {
		const c = await bootApp();
		const o = await add(c, 'o@example.com', 'owner');
		const here = await login(c, 'o@example.com');
		const there = await login(c, 'o@example.com');
		await auth(c).revokeAll(o.id, here.user.sessionId);
		expect(await auth(c).userForSession(here.session.id)).toBeDefined();
		expect(await auth(c).userForSession(there.session.id)).toBeUndefined();
	});
});

describe('nobody hands out more than they have', () => {
	test('users.manage cannot make, invite, change or reset an administrator', async () => {
		const c = await bootApp();
		const o = { ...(await add(c, 'o@example.com', 'owner')), capabilities: ['*'] };
		const admin = await add(c, 'a@example.com', 'admin');
		const viewer = await add(c, 'v@example.com', 'viewer');
		const member = await add(c, 'm@example.com', 'member', { kind: 'client' });
		const desk = await helpDesk(c, o);
		expect((await auth(c).invite({ email: 'x@example.com', role: 'admin' }, desk)).ok).toBe(false);
		expect(await auth(c).userByEmail('x@example.com')).toBeUndefined();
		expect((await auth(c).updateUser(viewer.id, { role: 'admin' }, desk)).ok).toBe(false);
		expect((await auth(c).updateUser(admin.id, { email: 'mine@example.com' }, desk)).ok).toBe(false);
		expect((await auth(c).deleteUser(admin.id, desk)).ok).toBe(false);
		expect(await auth(c).guard(desk, admin.id)).toBeTruthy();
		// What they are there for still works.
		expect((await auth(c).updateUser(member.id, { name: 'Mia' }, desk)).ok).toBe(true);
		expect((await auth(c).updateUser(admin.id, { name: 'Ann' }, o)).ok).toBe(true);
	});

	test('roles.manage cannot add a permission the person lacks, to their own role either', async () => {
		const c = await bootApp();
		const o = { ...(await add(c, 'o@example.com', 'owner')), capabilities: ['*'] };
		const desk = await helpDesk(c, o);
		expect((await auth(c).saveRole({ id: 'help_desk', label: 'Help desk', capabilities: ['users.manage', 'settings.manage'] }, desk)).ok).toBe(false);
		expect((await auth(c).saveRole({ kind: 'staff', label: 'New', capabilities: ['content.publish'] }, desk)).ok).toBe(false);
		expect((await auth(c).saveRole({ kind: 'staff', label: 'Lookers', capabilities: ['users.view'] }, desk)).ok).toBe(true);
	});

	test("an owner's narrow API key is not an owner", async () => {
		const c = await bootApp();
		const o = { ...(await add(c, 'o@example.com', 'owner')), capabilities: ['*'] };
		const { key } = await apiKeys(c).create({ name: 'Users', capabilities: ['users.view', 'users.manage', 'roles.manage'] }, o);
		const call = async (method, path, body) => {
			const url = new URL(`http://localhost/api/v1${path}`);
			const request = new Request(url, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
			return (await handleApi({ request, url, locals: { container: c }, cookies: { get: () => undefined }, getClientAddress: () => '127.0.0.1' }, path)).status;
		};
		for (const role of ['owner', 'admin', 'editor']) expect(await call('POST', '/users', { email: `${role}@x.com`, name: 'X', role, password: PW })).toBeGreaterThanOrEqual(400);
		expect(await call('PATCH', `/users/${o.id}`, { email: 'mine@example.com' })).toBeGreaterThanOrEqual(400);
		expect(await call('POST', `/users/${o.id}/password-reset`)).toBe(403);
		expect(await call('POST', `/users/${o.id}/sessions/revoke`)).toBe(403);
		expect((await auth(c).getUser(o.id)).email).toBe('o@example.com');
		expect(await call('POST', '/users', { email: 'm@x.com', name: 'M', role: 'member', password: PW })).toBe(201);
	});
});

describe('two-factor', () => {
	const enrol = async (c, user) => {
		const { secret } = await twoFactor(c).begin(user);
		return { secret, codes: (await twoFactor(c).confirm(user, totp(secret))).codes };
	};

	test('starting the setup again does not turn it off', async () => {
		const c = await bootApp();
		await add(c, 'o@example.com', 'owner');
		const { user } = await login(c, 'o@example.com');
		await enrol(c, user);
		expect(await twoFactor(c).begin(user)).toBeNull();
		expect(await twoFactor(c).enabled(user.id)).toBe(true);
	});

	test('a code signs in once, also when used twice at the same moment', async () => {
		const c = await bootApp();
		await add(c, 'o@example.com', 'owner');
		const { user } = await login(c, 'o@example.com');
		const { secret, codes } = await enrol(c, user);
		for (const code of [totp(secret), codes[0]]) {
			const steps = [await login(c, 'o@example.com'), await login(c, 'o@example.com')];
			const done = await Promise.all(steps.map((s) => auth(c).loginMfa(s.mfa, code)));
			expect(done.filter((r) => r.ok)).toHaveLength(1);
		}
	});

	test('wrong codes are counted per account, whatever the address', async () => {
		const c = await bootApp();
		await add(c, 'o@example.com', 'owner');
		const { user } = await login(c, 'o@example.com');
		const { codes } = await enrol(c, user);
		let last;
		for (let i = 0; i < 11; i++) {
			const step = await login(c, 'o@example.com', `10.0.0.${i}`);
			last = await auth(c).loginMfa(step.mfa, '000000', { ip: `10.0.0.${i}` });
		}
		expect(last.error).toBe('rate');
		const step = await login(c, 'o@example.com', '10.0.1.1');
		expect((await auth(c).loginMfa(step.mfa, codes[0])).ok).toBe(false);
	});
});

describe('limits and one-time links', () => {
	test('guesses sent at the same time are all counted', async () => {
		const c = await bootApp();
		await add(c, 'e@example.com', 'editor');
		const all = await Promise.all(Array.from({ length: 12 }, (_, i) => login(c, 'e@example.com', `9.9.9.${i}`, 'nope')));
		expect(all.filter((r) => r.error === 'invalid')).toHaveLength(5);
	});

	test('signing in correctly many times from one office does not lock it out', async () => {
		const c = await bootApp();
		await add(c, 'e@example.com', 'editor');
		for (let i = 0; i < 25; i++) expect((await login(c, 'e@example.com')).ok).toBe(true);
	});

	test('a suspended invitee cannot activate the account with the old link', async () => {
		const c = await bootApp();
		const o = { ...(await add(c, 'o@example.com', 'owner')), capabilities: ['*'] };
		const r = await auth(c).invite({ email: 'n@example.com', name: 'N', role: 'author' }, o);
		const token = await linkFrom(c, 'n@example.com', 'invite');
		await auth(c).updateUser(r.id, { status: 'suspended' }, o);
		expect((await auth(c).acceptInvite(token, 'N', PW)).ok).toBe(false);
		expect((await auth(c).getUser(r.id)).status).toBe('suspended');
	});

	test('a reset link dies when the email or the password changes', async () => {
		const c = await bootApp();
		const o = { ...(await add(c, 'o@example.com', 'owner')), capabilities: ['*'] };
		const e = await add(c, 'e@example.com', 'editor');
		await auth(c).requestReset('e@example.com', '1.1.1.1');
		const token = await linkFrom(c, 'e@example.com', 'reset');
		await auth(c).updateUser(e.id, { email: 'e2@example.com' }, o);
		expect((await auth(c).resetPassword(token, 'a brand new passphrase')).ok).toBe(false);
	});
});

describe("one's own email", () => {
	test('needs the password; a member confirms the new address', async () => {
		const c = await bootApp();
		const m = await add(c, 'm@example.com', 'member', { kind: 'client' });
		const { user } = await login(c, 'm@example.com');
		expect((await auth(c).updateProfile(user, { name: 'Mia', email: 'm@example.com' }, '')).ok).toBe(true);
		expect((await auth(c).updateProfile(user, { email: 'new@example.com' }, 'wrong')).field).toBe('currentPassword');
		expect((await auth(c).getUser(m.id)).email).toBe('m@example.com');
		expect(await auth(c).updateProfile(user, { email: 'new@example.com' }, PW)).toEqual({ ok: true, confirm: true });
		expect((await login(c, 'new@example.com')).error).toBe('unverified');
		expect((await auth(c).verifyEmail(await linkFrom(c, 'new@example.com', 'verify'))).ok).toBe(true);
		expect((await login(c, 'new@example.com')).ok).toBe(true);
	});
});

describe('paths and headers', () => {
	const event = (path, id, user) => ({ url: new URL(`https://site.com${path}`), route: { id }, request: new Request('https://site.com'), locals: { user }, cookies: { get: () => undefined } });

	test('an encoded path is guarded like the route it runs', async () => {
		const c = await bootApp();
		expect(routePath(event('/%61ccount/login', '/(site)/account/login'))).toBe('/account/login');
		expect(isUnder(event('/%61dmin/users', '/admin/users'), '/admin')).toBe(true);
		expect(isUnder(event('/administrators', null), '/admin')).toBe(false);
		const run = (path, id) => {
			const e = event(path, id);
			e.locals.container = c;
			return sessionHandle({ protect: ['/admin'] })({ event: e, resolve: async () => 'ran' }).catch((r) => r.location);
		};
		expect(await run('/%61dmin/users', '/admin/users')).toStartWith('/login');
		expect(await run('/%61ccount', '/(site)/account')).toStartWith('/account/login');
		expect(await run('/account/login', '/(site)/account/login')).toBe('ran');
		expect(await run('/articles', '/(site)/[...path]')).toBe('ran');
	});

	test('mandatory two-factor holds for encoded paths', async () => {
		const c = await bootApp();
		await add(c, 'o@example.com', 'owner');
		await settings(c).patch('twofactor', { staff: 'staff' }, null);
		const { session } = await login(c, 'o@example.com');
		const run = (path, id) => {
			const e = event(path, id);
			e.locals.container = c;
			e.cookies.get = () => session.id;
			return sessionHandle({ protect: ['/admin'] })({ event: e, resolve: async () => 'ran' }).catch((r) => r.location);
		};
		expect(await run('/%61dmin/users', '/admin/users')).toStartWith('/admin/profile');
		expect(await run('/admin/profile', '/admin/profile')).toBe('ran');
	});

	test('pages with a secret link are not stored and tell nobody their address', async () => {
		const headers = async (path, id) => (await securityHandle()({ event: event(path, id), resolve: async () => new Response('', { headers: { 'content-type': 'text/html' } }) })).headers;
		const reset = await headers('/reset/abc', '/reset/[token]');
		expect(reset.get('referrer-policy')).toBe('no-referrer');
		expect(reset.get('cache-control')).toBe('private, no-store');
		expect(reset.get('strict-transport-security')).toBeTruthy();
		expect((await headers('/%61dmin', '/admin')).get('x-frame-options')).toBe('SAMEORIGIN');
		expect((await headers('/about', '/(site)/[...path]')).get('cache-control')).toBeNull();
	});

	test('redirects after signing in stay on the site', () => {
		for (const bad of ['//evil.com', '/\\evil.com', '/\t/evil.com', '/\n/evil.com', 'https://evil.com', '\t//evil.com']) expect(safeNext(bad, '/home')).toBe('/home');
		expect(safeNext('/admin/users?kind=staff', '/home')).toBe('/admin/users?kind=staff');
	});
});

test('a form answer cannot become a spreadsheet formula', () => {
	expect(csvCell('=HYPERLINK("http://evil.com")')).toBe('"\'=HYPERLINK(""http://evil.com"")"');
	for (const bad of ['+cmd|x', '-1+cmd|x', '@SUM(A1)', '\t=1+1']) expect(csvCell(bad).replace(/^"/, '')).toStartWith("'");
	for (const fine of ['+40 722 123 456', '-5', 'a=b', 'me@site.com']) expect(csvCell(fine)).toBe(fine);
});

describe('Markdown cannot carry script', () => {
	/** What a real HTML parser sees: elements that can run code. */
	const danger = async (html) => {
		const found = [];
		await new HTMLRewriter()
			.on('*', {
				element(el) {
					if (['script', 'style', 'iframe', 'object', 'embed', 'svg', 'math', 'base', 'form', 'link', 'meta'].includes(el.tagName)) found.push(el.tagName);
					for (const [name, value] of el.attributes) {
						if (/^on|^style$|^srcdoc$/i.test(name)) found.push(name);
						if (/^(href|src|action|formaction)$/i.test(name) && /^[\s\u0000-\u001f]*(javascript|data|vbscript):/i.test(value)) found.push(value);
					}
				}
			})
			.transform(new Response(html))
			.text();
		return found;
	};
	const PAYLOADS = ['<img/src=x onerror=alert(1)>', '<script/src=//evil.com></script/>', '<svg/onload=alert(1)>', '<img src=x onerror=alert(1)>', '<script>alert(1)</script>', '<a href="javascript:alert(1)">x</a>', '<iframe/src=//evil.com>', '<b/onclick=alert(1)>x</b>', '<img src="x"onerror=alert(1)>', '<details/open/ontoggle=alert(1)>', '[x](javascript:alert(1))', '![x](x "><img/src=x onerror=alert(1)>")'];
	const WRAPS = [(p) => p, (p) => `x <kbd>${p}</kbd>`, (p) => `x <code>${p}</code>`, (p) => `x <pre>${p}</pre>`, (p) => `<kbd>${p}`, (p) => `x <script>${p}`, (p) => `| a |\n|---|\n| <kbd>${p}</kbd> |`, (p) => `- <code>${p}`, (p) => `# <kbd>${p}</kbd>\n\n## <kbd>${p}</kbd>\n\n[[toc]]`, (p) => `:::note <kbd>${p}\n<kbd>${p}</kbd>\n:::`, (p) => `[<kbd>${p}</kbd>](/x)`, (p) => `**<code>${p}</code>**`, (p) => `\`\`\`${p}\n${p}\n\`\`\``];

	test('in any place', async () => {
		for (const wrap of WRAPS) for (const p of PAYLOADS) expect([wrap(p), await danger(renderMarkdown(wrap(p)).html)]).toEqual([wrap(p), []]);
	});

	test('ordinary text is escaped once', () => {
		expect(renderMarkdown('Tom & Jerry &amp; "co" <kbd>Ctrl</kbd> 1 < 2').html).toBe('<p>Tom &amp; Jerry &amp; &quot;co&quot; <kbd>Ctrl</kbd> 1 &lt; 2</p>\n');
		expect(renderMarkdown('## Costs $& and $1\n\n[[toc]]').html).toContain('Costs $&amp; and $1</a>');
	});

	test('translated embed texts are text', () => {
		expect(renderMarkdown('::youtube{id=abcdefghijk}', { strings: { 'embed.load': '<img src=x onerror=alert(1)>' } }).html).not.toContain('<img');
	});

	test('only our own script tags get the nonce', async () => {
		const chunk = async (html) => {
			let out;
			const event = { url: new URL('https://site.com/'), route: { id: '/' }, locals: {} };
			await securityHandle()({ event, resolve: async (_e, { transformPageChunk }) => ((out = transformPageChunk({ html })), new Response('')) });
			return out;
		};
		expect(await chunk('<script>1</script>')).toContain('nonce=');
		expect(await chunk('<script src="/a.js"></script>')).toContain('nonce=');
		expect(await chunk('<script/src=//evil.com></script>')).not.toContain('nonce=');
	});

	test('a source links to a web page or to nothing', () => {
		expect(parseSources(['Bad | javascript:alert(1)', 'Good | https://a.com', 'Here | /about', 'Other | //evil.com']).map((s) => s.url)).toEqual(['', 'https://a.com', '/about', '']);
	});
});

describe('what visitors are not shown', () => {
	const guideType = { id: 'guide', label: 'Guide', labelPlural: 'Guides', icon: 'lucide:book', basePath: '/guides', listable: true, order: 9, fields: [{ name: 'title', label: 'Title', type: 'text', required: true }, { name: 'body', label: 'Body', type: 'markdown' }] };

	test('members-only entries in the list of a type', async () => {
		const c = await bootApp([...modules.map(([, m]) => m), (app) => registerType(app, guideType)]);
		for (const [title, visibility] of [['Open', 'public'], ['Closed', 'members']]) {
			const r = await cms(c).save('guide', null, { title, body: `${title} text`, visibility }, null);
			expect(r.ok).toBe(true);
			await cms(c).setStatus('guide', r.id, 'published');
		}
		const titles = async (viewer) => (await cms(c).resolve('/guides', viewer)).entries.map((e) => e.title).sort();
		expect(await titles({})).toEqual(['Open']);
		expect(await titles({ member: true })).toEqual(['Closed', 'Open']);
	});

	test('files by counting their ids', async () => {
		const c = await bootApp();
		const png = new Uint8Array(32);
		png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const up = async () => (await media(c).upload(new File([png], 'x.png'))).media;
		const [used, unused, locked] = [await up(), await up(), await up()];
		const write = async (title, file, visibility) => {
			const r = await cms(c).save('article', null, { title, body: `![a](media:${file.id})`, visibility }, null);
			return r.id;
		};
		const open = await write('Open', used, 'public');
		expect(await media(c).onPublicPage(used.id)).toBe(false);
		await cms(c).setStatus('article', open, 'published');
		await cms(c).setStatus('article', await write('Closed', locked, 'members'), 'published');
		expect(await Promise.all([used, unused, locked].map((m) => media(c).onPublicPage(m.id)))).toEqual([true, false, false]);
		const md = await seo(c).twin('/articles/open');
		expect(md).toContain(used.url);
		expect(md).not.toContain('by-id');
	});

	test('the address a comment came from, hashed or not', async () => {
		const c = await bootApp();
		const plain = createHash('sha256').update('comments:1.2.3.4').digest('hex').slice(0, 24);
		const r = await cms(c).save('article', null, { title: 'Talk', body: 'x' }, null);
		await cms(c).setStatus('article', r.id, 'published');
		const member = { ...(await add(c, 'm@example.com', 'member', { kind: 'client' })), capabilities: ['account.access', 'content.members'] };
		expect((await comments(c).post({ entryId: r.id, body: 'Hello there' }, { user: member, ip: '1.2.3.4' })).ok).toBe(true);
		const rows = await c.resolve('db').all('SELECT ip_hash FROM comments');
		expect(rows).toHaveLength(1);
		expect(rows[0].ip_hash).not.toBe(plain);
		expect(JSON.stringify(await comments(c).list({}))).not.toContain(rows[0].ip_hash);
	});

	test('where a photo was taken', () => {
		const seg = (marker, body) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body];
		const ascii = (s) => [...s].map((ch) => ch.charCodeAt(0));
		const exif = [...ascii('Exif'), 0, 0, ...ascii('II'), 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, ...ascii('GPS 44.43 26.10')];
		const jfif = seg(0xe0, [...ascii('JFIF'), 0, 1, 1]);
		const picture = [...seg(0xdb, [1, 2, 3]), ...seg(0xda, [1, 2]), 9, 0xff, 0, 8, 0xff, 0xd0, 7, 0xff, 0xd9];
		const out = stripJpegMetadata(new Uint8Array([0xff, 0xd8, ...jfif, ...seg(0xe1, exif), ...seg(0xe1, ascii('http://ns.adobe.com/xap GPS')), ...seg(0xfe, ascii('GPS')), ...picture, ...ascii('GPS second picture')]));
		expect(Buffer.from(out).includes('GPS')).toBe(false);
		expect([...out.slice(-picture.length)]).toEqual(picture);
		// Still turned the right way up.
		expect(Buffer.from(out).includes(Buffer.from([0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6]))).toBe(true);
		const odd = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 99, 1]);
		expect(stripJpegMetadata(odd)).toEqual(odd);
	});
});

describe('limits and permissions, again', () => {
	test('one IPv6 network is one visitor', async () => {
		expect(ipBucket('2001:db8:1:2:3:4:5:6')).toBe(ipBucket('2001:0db8:1:2::9'));
		expect(ipBucket('2001:db8:1:3::1')).not.toBe(ipBucket('2001:db8:1:2::1'));
		expect(ipBucket('::ffff:1.2.3.4')).toBe('1.2.3.4');
		for (const same of ['1.2.3.4', 'a@b.com', 'unknown', '42']) expect(ipBucket(same)).toBe(same);
		const c = await bootApp();
		const tries = [];
		for (let i = 0; i < 4; i++) tries.push(await auth(c).rateLimit('x', `2001:db8::${i + 1}`, 3, 60000));
		expect(tries).toEqual([true, true, true, false]);
	});

	test('a member role gets no staff permission from someone without it', async () => {
		const c = await bootApp();
		const o = { ...(await add(c, 'o@example.com', 'owner')), capabilities: ['*'] };
		const desk = await helpDesk(c, o);
		expect((await auth(c).saveRole({ kind: 'client', label: 'Super', capabilities: ['content.publish'] }, desk)).ok).toBe(false);
		expect((await auth(c).saveRole({ kind: 'client', label: 'Gold', capabilities: ['account.access', 'content.members'] }, desk)).ok).toBe(true);
	});

	test('a script from an address of their own counts as custom code', () => {
		for (const [id, config] of [['custom'], ['gtm'], ['matomo', { url: 'https://evil.com/' }], ['plausible', { src: 'https://evil.com/x.js' }], ['plausible', { src: 'https://plausible.io.evil.com/js/x.js' }]]) expect(runsOwnCode(id, config)).toBe(true);
		for (const [id, config] of [['ga4'], ['plausible', {}], ['plausible', { src: 'https://plausible.io/js/script.js' }]]) expect(runsOwnCode(id, config)).toBe(false);
	});

	test('no third-party scripts on private pages, however the address is written', async () => {
		const c = await bootApp();
		const run = async (path, id) => {
			const e = { url: new URL(`https://site.com${path}`), route: { id }, request: new Request('https://site.com'), cookies: { get: () => undefined }, locals: { container: c } };
			await consentHandle()({ event: e, resolve: async () => new Response('') });
			return !!e.locals.consent;
		};
		expect(await run('/%61dmin', '/admin')).toBe(false);
		expect(await run('/%6Cogin', '/login')).toBe(false);
		expect(await run('/about', '/(site)/[...path]')).toBe(true);
	});

	test('made-up form names do not fill the statistics', async () => {
		const c = await bootApp();
		const event = { locals: {}, request: new Request('https://site.com'), getClientAddress: () => '1.1.1.1' };
		for (const id of ['forms:contact', 'forms:made-up']) await protection(c).check(event, id, new FormData());
		expect((await protection(c).forms()).find((f) => f.id === 'forms:contact').counts).toEqual({ token: 1 });
		expect(JSON.stringify(await c.resolve('protection.repo').stats('2000-01-01'))).not.toContain('made-up');
	});

	test('a form sends people to this site only', async () => {
		const c = await bootApp();
		const { id } = await forms(c).bySlug('contact');
		const save = async (redirectTo) => (await forms(c).save(id, { settings: { redirectTo } })).ok;
		for (const bad of ['//evil.com', '/\\evil.com', 'https://evil.com', '/a\tb']) expect(await save(bad)).toBe(false);
		expect(await save('/thanks')).toBe(true);
	});

	test('a broken address is not found, not an error', async () => {
		const c = await bootApp();
		const o = { ...(await add(c, 'o@example.com', 'owner')), capabilities: ['*'] };
		const { key } = await apiKeys(c).create({ name: 'K', capabilities: ['*'] }, o);
		const url = new URL('http://localhost/api/v1/users/%E0%A4');
		const request = new Request(url, { headers: { authorization: `Bearer ${key}` } });
		expect((await handleApi({ request, url, locals: { container: c }, cookies: { get: () => undefined }, getClientAddress: () => '127.0.0.1' }, '/users/%E0%A4')).status).toBe(404);
	});
});
