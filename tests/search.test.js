// Full-text search: what is found, in which language, and what must stay hidden.
import { beforeEach, describe, expect, test } from 'bun:test';
import { bootApp } from './helpers.js';
import { cms } from '../src/lib/norns/content/server/public.c';

let c;
const USER = { id: 1 };
const add = async (title, body, { live = true, locale, ...raw } = {}) => {
	const r = await cms(c).save('article', null, { title, body, summary: '', ...raw }, USER, { locale });
	expect(r.ok).toBe(true);
	if (live) await cms(c).setStatus('article', r.id, 'published');
	return r.id;
};
const titles = async (q, opts) => (await cms(c).search(q, opts)).hits.map((h) => h.title);
const admin = async (q) => (await cms(c).list(null, { q, brief: true })).map((e) => e.title);

beforeEach(async () => {
	c = await bootApp();
	await c.resolve('db').run("INSERT INTO users (id, email, password_hash, role, created_at) VALUES (1, 'a@example.com', 'x', 'owner', 0)");
});

describe('visitors', () => {
	test('find words of the text, without accents and from their first letters; titles first', async () => {
		await add('Garden', 'Nothing but **lămpi solare** and [a link](https://secret.example/path).');
		await add('Solar lamps', 'Short.');
		expect(await titles('solar')).toEqual(['Solar lamps', 'Garden']);
		expect(await titles('lampi sol')).toEqual(['Garden']);
		expect(await titles('secret')).toEqual([]);
	});

	test('never find drafts, unpublished changes, members-only or deleted entries', async () => {
		await add('Draft', 'walrus', { live: false });
		await add('Members', 'walrus', { visibility: 'members' });
		const gone = await add('Gone', 'walrus');
		await cms(c).remove('article', gone);
		const edited = await add('Edited', 'public text');
		await cms(c).save('article', edited, { title: 'Edited', body: 'walrus', summary: '' }, USER);
		expect(await titles('walrus')).toEqual([]);
		expect(await titles('public')).toEqual(['Edited']);
		await cms(c).setStatus('article', edited, 'published');
		expect(await titles('walrus')).toEqual(['Edited']);
		expect(await titles('public')).toEqual([]);
	});

	test('only see their own language', async () => {
		await add('Lamps', 'garden');
		expect(await titles('garden', { locale: 'de' })).toEqual([]);
		expect(await titles('garden', { locale: 'en' })).toEqual(['Lamps']);
	});

	test('get excerpts as text, with the words marked', async () => {
		await add('A', 'Use <b>lamps</b> outside.');
		const [hit] = (await cms(c).search('lamps')).hits;
		expect(hit.url).toBe('/articles/a');
		expect(hit.excerpt.filter((p) => p.hit).map((p) => p.text)).toEqual(['lamps']);
		expect(hit.excerpt.map((p) => p.text).join('')).not.toContain('\u0001');
	});

	test.each(['"', '* OR 1', 'NEAR(', "'; DROP TABLE entries", '', '   ', '-', 'title:x'])('%j is only text', async (q) => {
		await add('A', 'b');
		expect(Array.isArray(await titles(q))).toBe(true);
		expect(Array.isArray(await admin(q))).toBe(true);
	});
});

describe('the admin', () => {
	test('lists and quick search look in the text too, and in drafts', async () => {
		await add('Notes', 'about walruses', { live: false });
		expect(await admin('walrus')).toEqual(['Notes']);
		expect(await cms(c).count('article', { q: 'walrus' })).toBe(1);
	});

	test('an erased entry leaves nothing behind; rerender fills the index', async () => {
		const id = await add('Notes', 'about walruses');
		const db = c.resolve('db');
		await db.run("UPDATE entries_fts SET body = '' WHERE rowid = ?", [id]);
		expect(await admin('walrus')).toEqual([]);
		await cms(c).rerender();
		expect(await admin('walrus')).toEqual(['Notes']);
		await cms(c).remove('article', id);
		await cms(c).erase(id);
		expect((await db.get('SELECT COUNT(*) AS n FROM entries_fts')).n).toBe(0);
	});
});

describe('reference fields', () => {
	const pages = async (n) => {
		const db = c.resolve('db');
		for (let i = 1; i <= n; i++) await db.run("INSERT INTO entries (type, locale, slug, title, created_at, updated_at) VALUES ('page', 'en', ?, ?, 0, 0)", [`p${i}`, `Page ${String(i).padStart(3, '0')}`]);
	};
	const FIELD = { name: 'homePage', type: 'reference', to: 'page' };

	test('a short list stays a list', async () => {
		await pages(100);
		const f = await cms(c).withChoices(FIELD, 'entries:page');
		expect(f.options).toHaveLength(100);
		expect(f.lookup).toBeUndefined();
	});

	test('a long one is searched, so that every entry can be reached', async () => {
		await pages(620);
		const f = await cms(c).withChoices(FIELD, 'entries:page');
		expect(f).toMatchObject({ options: [], lookup: 'entries:page' });
		expect((await cms(c).lookup(f.lookup, 'Page 619')).map((o) => o.label)).toEqual(['Page 619']);
		const [first] = await cms(c).lookup(f.lookup, '', [615]);
		expect(first).toEqual({ value: 615, label: 'Page 615' });
		expect(await cms(c).lookup('users:staff', '')).toEqual([]);
	});
});
