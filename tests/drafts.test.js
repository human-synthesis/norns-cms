// Safe editing: drafts beside the live version, the conflict check, the trash.
import { describe, test, expect } from 'bun:test';
import { bootApp } from './helpers.js';
import { cms } from '../src/lib/norns/content/server/public.c';
import { auth } from '../src/lib/norns/auth/server/public.c';
import { articles } from '../src/lib/norns/articles/server/public.c';
import { media } from '../src/lib/norns/media/server/public.c';
import { apiKeys, handleApi } from '../src/lib/norns/api/server/public.c';
import { runMaintenance } from '../src/lib/norns/settings/server/maintenance.c';

const DAY = 24 * 60 * 60 * 1000;

async function setup() {
	const c = await bootApp();
	const id = await auth(c).createUser('owner@example.com', 'Olga', 'correct horse battery', 'owner');
	const owner = { ...(await auth(c).getUser(id)), capabilities: ['*'] };
	const live = async (raw, type = 'article') => {
		const r = await cms(c).save(type, null, raw, owner);
		return cms(c).setStatus(type, r.id, 'published', { user: owner });
	};
	const shown = async (slug, viewer = {}) => (await cms(c).resolve(`/articles/${slug}`, viewer))?.entry;
	return { c, owner, live, shown };
}

describe('drafts', () => {
	test('saving a published entry leaves the site alone until it is published', async () => {
		const { c, owner, live, shown } = await setup();
		const e = await live({ title: 'One', body: 'old text', tags: 'a' });
		const r = await cms(c).save('article', e.id, { title: 'Two', slug: 'two', body: 'new text', tags: 'b', visibility: 'members' }, owner);
		expect(r.entry).toMatchObject({ title: 'One', slug: 'one', status: 'published', visibility: 'public', updated_at: e.updated_at, draft_status: 'draft' });
		expect(r.entry.draft).toMatchObject({ title: 'Two', slug: 'two', visibility: 'members' });

		const visitor = await shown('one');
		expect(visitor.rendered.body.html).toContain('old text');
		expect(JSON.stringify([visitor, await cms(c).query('article')])).not.toMatch(/new text|draft|"version"/);
		expect(await shown('two')).toBeUndefined();
		expect((await articles(c).terms('tag')).map((t) => t.name)).toEqual(['a']);

		// Staff can look at either version; the flag alone gives a visitor nothing.
		expect((await shown('one', { preview: true })).title).toBe('One');
		expect((await shown('one', { preview: true, draft: true })).rendered.body.html).toContain('new text');
		expect((await shown('one', { draft: true })).title).toBe('One');

		const published = await cms(c).setStatus('article', e.id, 'published', { user: owner });
		expect(published).toMatchObject({ title: 'Two', slug: 'two', visibility: 'members', draft: null, draft_status: null, published_at: e.published_at });
		expect(published.rendered.body.html).toContain('new text');
		expect((await articles(c).terms('tag')).find((t) => t.name === 'b').count).toBe(1);
	});

	test('saves build on the draft; undoing every change or discarding removes it', async () => {
		const { c, owner, live } = await setup();
		const e = await live({ title: 'One', body: 'x' });
		await cms(c).save('article', e.id, { title: 'Two', slug: 'one', body: 'x', visibility: 'members' }, owner);
		const second = await cms(c).save('article', e.id, { title: 'Three', slug: 'one', body: 'x' }, owner);
		expect(second.entry.draft).toMatchObject({ title: 'Three', visibility: 'members' });
		const undone = await cms(c).save('article', e.id, { title: 'One', slug: 'one', body: 'x', visibility: 'public' }, owner);
		expect(undone.entry).toMatchObject({ draft: null, has_draft: false });

		await cms(c).save('article', e.id, { title: 'Four', slug: 'one', body: 'x' }, owner);
		expect(await cms(c).discard('article', e.id, owner)).toMatchObject({ title: 'One', status: 'published', draft: null });
		expect((await cms(c).revisions(e.id))[0].title).toBe('Four');
	});

	test('a review is about the draft; the live version stays', async () => {
		const { c, owner, live, shown } = await setup();
		const e = await live({ title: 'One' });
		await cms(c).save('article', e.id, { title: 'Two', slug: 'one' }, owner);
		expect(await cms(c).setStatus('article', e.id, 'in_review', { user: owner })).toMatchObject({ status: 'published', draft_status: 'in_review' });
		expect((await shown('one')).title).toBe('One');
		expect((await cms(c).list('article', { status: 'in_review' })).map((x) => x.id)).toEqual([e.id]);
		expect((await cms(c).counts()).find((x) => x.ct.id === 'article').review).toBe(1);
		await cms(c).setStatus('article', e.id, 'published', { user: owner });
		expect((await shown('one')).title).toBe('Two');
		expect(await cms(c).count('article', 'in_review')).toBe(0);
	});

	test('going offline keeps the changes, and the version that was live stays in the history', async () => {
		const { c, owner, live } = await setup();
		const e = await live({ title: 'One' });
		await cms(c).save('article', e.id, { title: 'Two', slug: 'two' }, owner);
		expect(await cms(c).setStatus('article', e.id, 'draft', { user: owner })).toMatchObject({ title: 'Two', slug: 'two', status: 'draft', draft: null });
		expect((await cms(c).revisions(e.id)).slice(0, 2).map((r) => r.title)).toEqual(['Two', 'One']);
	});

	test('a new date waits with the draft; a scheduled entry keeps its schedule', async () => {
		const { c, owner, live } = await setup();
		const e = await live({ title: 'One' });
		const at = Date.now() - 5 * DAY;
		const r = await cms(c).save('article', e.id, { title: 'One', slug: 'one' }, owner, { publishAt: at });
		expect(r.entry.published_at).toBe(e.published_at);
		expect((await cms(c).setStatus('article', e.id, 'published', { user: owner })).published_at).toBe(at);
	});

	test('merging tags changes both versions; images of a draft count as used', async () => {
		const { c, owner, live } = await setup();
		const e = await live({ title: 'One', tags: 'js' });
		const png = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
		const up = await media(c).upload(new File([png], 'p.png', { type: 'image/png' }), owner.id);
		await cms(c).save('article', e.id, { title: 'Two', slug: 'one', tags: 'js, new', body: `![](media:${up.media.id})` }, owner);
		expect(await media(c).usage(up.media.id)).toHaveLength(1);
		const to = await articles(c).saveTerm('tag', null, { name: 'JavaScript' });
		const from = (await articles(c).terms('tag')).find((t) => t.name === 'js');
		await articles(c).mergeTerm(from.id, to.id, owner);
		const now = await cms(c).get('article', e.id);
		expect(now.data.tags).toEqual(['JavaScript']);
		expect(now.title).toBe('One');
		expect(now.draft.data.tags).toEqual(['JavaScript', 'new']);
		await cms(c).discard('article', e.id, owner);
		expect(await media(c).usage(up.media.id)).toHaveLength(0);
	});
});

describe('two people editing', () => {
	test.each([['a draft', false], ['a published entry', true]])('%s: the second save is refused and shows both versions', async (_name, published) => {
		const { c, owner } = await setup();
		const annId = await auth(c).createUser('ann@example.com', 'Ann', 'correct horse battery', 'editor');
		const { id } = await cms(c).save('article', null, { title: 'One' }, owner);
		if (published) await cms(c).setStatus('article', id, 'published');
		const { version } = await cms(c).get('article', id);
		expect((await cms(c).save('article', id, { title: 'Ann' }, { id: annId }, { version })).ok).toBe(true);
		const before = (await cms(c).revisions(id)).length;
		const late = await cms(c).save('article', id, { title: 'Olga' }, owner, { version });
		expect(late.ok).toBe(false);
		expect(late.conflict).toMatchObject({ version: version + 1, userId: annId, theirs: { title: 'Ann' }, mine: { title: 'Olga' } });
		expect(await cms(c).revisions(id)).toHaveLength(before);
		expect((await cms(c).save('article', id, { title: 'Olga' }, owner, { version: late.conflict.version })).ok).toBe(true);
		expect((await cms(c).revisions(id)).map((r) => r.title)).toContain('Ann');
	});

	test('saves that arrive together: one wins, the other leaves no trace', async () => {
		const { c, owner } = await setup();
		const { id } = await cms(c).save('article', null, { title: 'One' }, owner);
		const results = await Promise.all(['A', 'B', 'C'].map((title) => cms(c).save('article', id, { title }, owner, { version: 1 })));
		expect(results.filter((r) => r.ok)).toHaveLength(1);
		expect(await cms(c).revisions(id)).toHaveLength(2);
	});

	test('a save that fails halfway changes nothing', async () => {
		const { c, owner } = await setup();
		const { id } = await cms(c).save('article', null, { title: 'One' }, owner);
		const db = c.resolve('db');
		await expect(db.batch([["UPDATE entries SET title = 'Broken' WHERE id = ?", [id]], ['INSERT INTO nowhere VALUES (1)', []]])).rejects.toThrow();
		expect((await cms(c).get('article', id)).title).toBe('One');
	});
});

describe('trash', () => {
	test('a deleted entry leaves the site, frees its URL and comes back as a draft', async () => {
		const { c, owner, live, shown } = await setup();
		const e = await live({ title: 'One' });
		await cms(c).remove('article', e.id, owner);
		expect(await shown('one', { preview: true })).toBeUndefined();
		expect(await cms(c).get('article', e.id)).toBeUndefined();
		expect(await cms(c).count('article')).toBe(0);
		expect((await cms(c).list('article', { status: 'trash' })).map((x) => x.title)).toEqual(['One']);
		expect((await live({ title: 'One' })).slug).toBe('one');
		expect(await cms(c).untrash(e.id, owner)).toMatchObject({ status: 'draft', slug: 'one-2', deleted_at: null });
	});

	test('a translation made again meanwhile keeps its place; the restored one stands alone', async () => {
		const { c, owner } = await setup();
		const a = await cms(c).save('article', null, { title: 'One' }, owner);
		await c.resolve('db').run("INSERT INTO entries (type, locale, slug, title, translation_group, translation_of, created_at, updated_at) VALUES ('article', 'en', 'again', 'Again', ?, ?, 1, 1)", [a.id, a.id]);
		await cms(c).remove('article', a.id, owner);
		expect((await cms(c).untrash(a.id, owner)).translation_group).toBe(a.id);
		const again = (await c.resolve('db').get("SELECT id FROM entries WHERE slug = 'again'")).id;
		await cms(c).remove('article', again, owner);
		expect(await cms(c).untrash(again, owner)).toMatchObject({ translation_group: again, translation_of: null });
	});

	test('the daily cleanup empties it after 30 days', async () => {
		const { c, owner, live } = await setup();
		const [old, fresh] = [await live({ title: 'Old' }), await live({ title: 'Fresh' })];
		for (const e of [old, fresh]) await cms(c).remove('article', e.id, owner);
		await c.resolve('db').run('UPDATE entries SET deleted_at = ? WHERE id = ?', [Date.now() - 31 * DAY, old.id]);
		expect((await runMaintenance(c)).content).toEqual({ trash: 1 });
		expect((await cms(c).list('article', { status: 'trash' })).map((e) => e.id)).toEqual([fresh.id]);
		expect(await cms(c).revisions(old.id)).toEqual([]);
	});

	test('only the trash can be emptied for good', async () => {
		const { c, owner, live } = await setup();
		const e = await live({ title: 'One' });
		await cms(c).erase(e.id, owner);
		expect(await cms(c).get('article', e.id)).toBeTruthy();
	});
});

describe('API', () => {
	test('PATCH keeps a draft, checks versions, and the trash has its own calls', async () => {
		const { c, owner, live, shown } = await setup();
		const { key } = await apiKeys(c).create({ name: 'K', capabilities: ['*'] }, owner);
		const call = async (method, path, body) => {
			const url = new URL(`http://localhost/api/v1${path}`);
			const request = new Request(url, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
			const r = await handleApi({ request, url, locals: { container: c }, cookies: { get: () => undefined }, getClientAddress: () => '127.0.0.1' }, url.pathname.slice('/api/v1'.length));
			return { status: r.status, body: await r.json() };
		};
		const e = await live({ title: 'One', summary: 's' });
		const at = `/content/article/${e.id}`;
		const patched = await call('PATCH', at, { data: { title: 'Two' }, version: e.version });
		expect(patched.body.data).toMatchObject({ title: 'One', draft: { title: 'Two', data: { summary: 's' } } });
		expect((await call('PATCH', at, { data: { summary: 't' } })).body.data.draft).toMatchObject({ title: 'Two', data: { summary: 't' } });
		const stale = await call('PATCH', at, { data: { title: 'Three' }, version: e.version });
		expect(stale.status).toBe(409);
		expect(stale.body.error.version).toBe(e.version + 2);
		expect((await call('POST', `${at}/status`, { status: 'published', version: e.version })).status).toBe(409);
		expect((await shown('one')).title).toBe('One');
		expect((await call('POST', `${at}/status`, { status: 'published' })).body.data).toMatchObject({ title: 'Two', draft: null });
		await call('PATCH', at, { data: { title: 'Four' } });
		expect((await call('DELETE', `${at}/draft`)).body.data).toMatchObject({ title: 'Two', draft: null });

		await call('DELETE', at);
		expect((await call('GET', at)).status).toBe(404);
		expect((await call('GET', '/content/article?status=trash')).body.meta.total).toBe(1);
		expect((await call('POST', `${at}/restore`)).body.data).toMatchObject({ title: 'Two', status: 'draft' });
		expect((await call('POST', `${at}/restore`)).status).toBe(404);
	});
});
