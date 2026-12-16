// The public site on the built Worker, as a visitor: the page cache, search
// and a form on a page that came from the cache. Needs a seeded article
// "Garden lamps" and the settings from tools/e2e.js.
import assert from 'node:assert/strict';

const base = process.env.E2E_URL;
const get = (path, headers = {}) => fetch(base + path, { redirect: 'manual', headers });
const nonce = (html) => /nonce="([^"]+)"/.exec(html)?.[1];
const step = async (name, run) => {
	await run();
	console.log(`ok   ${name}`);
};

await step('the second visitor gets the stored page, with a nonce of their own', async () => {
	const path = '/articles/garden-lamps';
	const first = await get(path);
	assert.equal(first.status, 200, await first.clone().text());
	assert.equal(first.headers.get('x-cms-cache'), 'miss');
	const a = await first.text();
	assert.match(a, /Garden lamps/);
	const second = await get(path);
	assert.equal(second.headers.get('x-cms-cache'), 'hit');
	const b = await second.text();
	assert.notEqual(nonce(a), nonce(b));
	assert.ok(second.headers.get('content-security-policy').includes(nonce(b)));
	assert.ok(!b.includes('__cms_'), 'a placeholder was left in the page');
	assert.equal(b.replaceAll(nonce(b), '').replace(/\d{13}\.[0-9a-f]{32}/g, ''), a.replaceAll(nonce(a), '').replace(/\d{13}\.[0-9a-f]{32}/g, ''));
});

await step('feeds and sitemaps are stored too', async () => {
	for (const path of ['/sitemap.xml', '/feed.xml', '/llms.txt']) {
		assert.equal((await get(path)).status, 200, path);
		assert.equal((await get(path)).headers.get('x-cms-cache'), 'hit', path);
	}
});

await step('signed-in people are never answered from the cache', async () => {
	const r = await get('/articles/garden-lamps', { cookie: 'cms_session=anything' });
	assert.equal(r.headers.get('x-cms-cache'), null);
});

await step('what visitors chose about cookies is theirs', async () => {
	const banner = await (await get('/articles/garden-lamps')).text();
	const chosen = await get('/articles/garden-lamps', { cookie: `cms_consent=v1.${'a'.repeat(32)}.1.7.${Date.now()}` });
	assert.equal(chosen.headers.get('x-cms-cache'), 'miss');
	assert.notEqual(/__cmsConsent=(\{[^}]*\})/.exec(banner)[1], /__cmsConsent=(\{[^}]*\})/.exec(await chosen.text())[1]);
	const other = await get('/articles/garden-lamps', { cookie: `cms_consent=v1.${'b'.repeat(32)}.1.7.${Date.now()}` });
	assert.equal(other.headers.get('x-cms-cache'), 'hit');
	const html = await other.text();
	assert.ok(!html.includes('a'.repeat(32)));
});

await step('the search page finds words of the text and prints what was typed as text', async () => {
	const html = await (await get('/search?q=sol')).text();
	assert.match(html, /href="\/articles\/garden-lamps"/);
	assert.match(html, /<mark>solar<\/mark>/);
	assert.match(html, /noindex/);
	const odd = await get('/search?q=%3Cscript%3Ealert(1)%3C%2Fscript%3E');
	assert.equal(odd.status, 200);
	assert.ok(!(await odd.text()).includes('<script>alert(1)'));
});
