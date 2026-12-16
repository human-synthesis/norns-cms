// The page cache with two visitors: what one of them has must never reach the other.
import { beforeEach, expect, test } from 'bun:test';
import './helpers.js';

const { pageCacheHandle } = await import('../src/lib/norns/settings/server/public.c');
const { encodeConsent } = await import('../src/lib/norns/consent/shared/config.c');
const { signValue } = await import('../src/lib/norns/settings/server/public.c');

let stored, renders, minutes, handle;
beforeEach(() => {
	stored = new Map();
	renders = 0;
	minutes = 5;
	handle = pageCacheHandle({
		version: 'b1',
		minutes: async () => minutes,
		store: () => ({
			match: async (key) => stored.get(key)?.clone(),
			put: async (key, response) => void stored.set(key, response)
		})
	});
});

const token = (ts = String(Date.now() - 5000)) => `${ts}.${signValue(ts, 'form-token').slice(0, 32)}`;
const visit = (path = '/articles/a', { cookies = {}, headers = {}, country = 'DE', method = 'GET', cacheable = true, status = 200 } = {}) => {
	const url = new URL(`https://example.com${path}`);
	const request = Object.assign(new Request(url, { headers, method }), { cf: { country } });
	const event = { url, request, cookies: { get: (k) => cookies[k] }, locals: {} };
	return handle({
		event,
		resolve: async () => {
			renders++;
			const nonce = `nonce${renders}==`;
			Object.assign(event.locals, { nonce, cacheable, locale: { language: 'en' } });
			const id = cookies.cms_consent?.split('.')[1] ?? '';
			return new Response(`<script nonce="${nonce}">id="${id}"</script><input value="${token()}">render ${renders}`, {
				status,
				headers: { 'content-type': 'text/html', 'set-cookie': 'cms_lang=en', etag: '"x"', 'content-security-policy': `script-src 'nonce-${nonce}'` }
			});
		}
	});
};
const consent = (id, choice) => encodeConsent(id, 1, { preferences: false, analytics: false, marketing: false, ...choice });
const A = 'a'.repeat(32);
const B = 'b'.repeat(32);

test('the second visitor gets the stored page with a nonce and form time of their own', async () => {
	expect((await visit()).headers.get('x-cms-cache')).toBe('miss');
	const one = await visit();
	const two = await visit();
	expect(renders).toBe(1);
	expect(one.headers.get('x-cms-cache')).toBe('hit');
	const [a, b] = [await one.text(), await two.text()];
	const nonce = (html) => /nonce="([^"]+)"/.exec(html)[1];
	expect(nonce(a)).not.toBe(nonce(b));
	expect(nonce(a)).not.toBe('nonce1==');
	expect(one.headers.get('content-security-policy')).toContain(`'nonce-${nonce(a)}'`);
	const [ts, sig] = /value="([^"]+)"/.exec(a)[1].split('.');
	expect(Date.now() - Number(ts)).toBeLessThan(2000);
	expect(sig).toBe(signValue(ts, 'form-token').slice(0, 32));
	expect(a).not.toContain('__cms_');
	expect(one.headers.get('cache-control')).toBe('private, no-cache');
	expect(one.headers.get('etag')).toBeNull();
});

test('the stored copy holds nothing of the first visitor', async () => {
	await visit('/', { cookies: { cms_consent: consent(A, {}) } });
	const [copy] = [...stored.values()];
	const text = await copy.clone().text();
	expect(text).not.toContain(A);
	expect(text).not.toContain('nonce1');
	expect(copy.headers.get('set-cookie')).toBeNull();
	expect(JSON.stringify([...copy.headers])).not.toContain('nonce1');
});

test('cookie choices do not mix, and the consent id is the visitor\'s own', async () => {
	await visit('/', { cookies: { cms_consent: consent(A, {}) } });
	await visit('/', { cookies: { cms_consent: consent(B, { marketing: true }) } });
	await visit('/');
	expect(renders).toBe(3);
	const same = await visit('/', { cookies: { cms_consent: consent(B, {}) } });
	expect(renders).toBe(3);
	expect(await same.text()).toContain(`id="${B}"`);
});

test('country, privacy signal and, on the home page, languages are kept apart', async () => {
	await visit('/');
	await visit('/', { country: 'US' });
	await visit('/', { headers: { 'sec-gpc': '1' } });
	await visit('/', { headers: { 'accept-language': 'de-DE,de;q=0.9' } });
	expect(renders).toBe(4);
	await visit('/', { headers: { 'accept-language': 'de-DE, de;q=0.5' } });
	expect(renders).toBe(4);
});

test.each([
	['a session', '/', { cookies: { cms_session: 'x' } }],
	['another query string', '/a?draft=1', {}],
	['an admin page', '/admin', {}],
	['a form post', '/', { method: 'POST' }],
	['a page that did not say it may be', '/a', { cacheable: false }],
	['a missing page', '/a', { status: 404 }]
])('%s is never cached', async (_, path, options) => {
	await visit(path, options);
	await visit(path, options);
	expect(renders).toBe(2);
	expect(stored.size).toBe(0);
});

test('a signed-in person does not get the page stored for visitors', async () => {
	await visit('/');
	await visit('/', { cookies: { cms_session: 'x' } });
	expect(renders).toBe(2);
});

test('off means off', async () => {
	minutes = 0;
	await visit();
	expect(stored.size).toBe(0);
});

test('a tracked link is answered from the cache but never stored', async () => {
	await visit('/a?utm_source=x');
	expect(stored.size).toBe(0);
	await visit('/a');
	await visit('/a?utm_source=y&gclid=1');
	expect(renders).toBe(2);
});

test('the language cookie is set as on a rendered page', async () => {
	await visit();
	expect((await visit()).headers.get('set-cookie')).toContain('cms_lang=en');
	expect((await visit('/articles/a', { cookies: { cms_lang: 'en' } })).headers.get('set-cookie')).toBeNull();
});
