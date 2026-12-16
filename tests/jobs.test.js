// Work that fails is kept, retried and shown, and its data never leaks.
import { afterEach, describe, expect, test } from 'bun:test';
import { bootApp } from './helpers.js';
import { jobs } from '../src/lib/norns/jobs/server/public.c';
import { mail } from '../src/lib/norns/mail/server/public.c';
import { seo } from '../src/lib/norns/seo/server/public.c';

const realFetch = globalThis.fetch;
const realNow = Date.now;
afterEach(() => {
	globalThis.fetch = realFetch;
	Date.now = realNow;
	delete process.env.AIOSIS_API_KEY;
	delete process.env.CMS_SECRET;
});
const answer = (status, body = {}) => {
	process.env.AIOSIS_API_KEY = 'k';
	const calls = [];
	globalThis.fetch = async (url, init) => {
		calls.push(JSON.parse(init.body));
		return new Response(JSON.stringify(body), { status });
	};
	return calls;
};
const later = (minutes) => {
	const at = realNow() + minutes * 60_000;
	Date.now = () => at;
};
const MESSAGE = { purpose: 'signup', to: 'a@example.com', subject: 'Welcome', text: 'https://x/invite/secret-token' };

describe('mail', () => {
	test('an outage is retried by the cron until the message is sent', async () => {
		const c = await bootApp();
		process.env.CMS_SECRET = 's';
		answer(503, { message: 'down' });
		expect((await mail(c).send(MESSAGE)).ok).toBe(false);
		const [job] = await jobs(c).list();
		expect(job).toMatchObject({ kind: 'Email', label: 'Welcome → a@example.com', status: 'queued', attempts: 1, error: 'down' });
		expect(JSON.stringify(job)).not.toContain('secret-token');
		expect((await c.resolve('db').get('SELECT payload FROM jobs')).payload).not.toContain('secret-token');
		expect(await jobs(c).runDue()).toEqual({ done: 0, failed: 0 }); // not due yet
		later(6);
		expect(await jobs(c).runDue()).toEqual({ done: 0, failed: 1 });
		const calls = answer(200, { id: '1' });
		later(40);
		expect(await jobs(c).runDue()).toEqual({ done: 1, failed: 0 });
		expect(calls[0]).toMatchObject({ to: 'a@example.com', text: MESSAGE.text });
		expect(await jobs(c).list()).toEqual([]);
	});

	test('a refused address waits for a person, who can send it again', async () => {
		const c = await bootApp();
		answer(400, { message: 'not verified' });
		await mail(c).send(MESSAGE);
		expect(await jobs(c).failed()).toBe(1);
		later(100_000 / 60);
		expect(await jobs(c).runDue()).toEqual({ done: 0, failed: 0 });
		const [job] = await jobs(c).list();
		expect(await jobs(c).retry(job.id)).toEqual({ ok: false, error: 'not verified' });
		answer(200);
		expect(await jobs(c).retry(job.id)).toEqual({ ok: true });
		expect(await jobs(c).failed()).toBe(0);
	});
});

describe('jobs', () => {
	test('it gives up after the last wait', async () => {
		const c = await bootApp();
		answer(500);
		await mail(c).send(MESSAGE);
		for (let day = 1; day < 8; day++) {
			later(day * 2 * 24 * 60);
			await jobs(c).runDue();
		}
		expect((await jobs(c).list())[0]).toMatchObject({ status: 'failed', attempts: 6 });
	});

	test('a run that was cut off starts again; one that runs is not started twice', async () => {
		const c = await bootApp();
		answer(500);
		await mail(c).send(MESSAGE);
		const db = c.resolve('db');
		await db.run("UPDATE jobs SET status = 'running'");
		const [job] = await jobs(c).list();
		expect(await jobs(c).retry(job.id)).toBe(null);
		answer(200);
		later(20);
		expect(await jobs(c).runDue()).toEqual({ done: 1, failed: 0 });
	});

	test('a sitemap Google did not take is retried, once however often it fails', async () => {
		const c = await bootApp();
		process.env.CMS_PUBLIC_URL = 'https://site.com';
		process.env.GOOGLE_SERVICE_ACCOUNT = 'not json';
		try {
			for (let i = 0; i < 2; i++) {
				await c.resolve('seo.repo').setState('google_dirty', '1');
				await seo(c).indexingTick();
			}
			const list = await jobs(c).list();
			expect(list).toHaveLength(1);
			expect(list[0]).toMatchObject({ kind: 'Sitemap to Google', error: 'GOOGLE_SERVICE_ACCOUNT is not valid JSON' });
		} finally {
			delete process.env.CMS_PUBLIC_URL;
			delete process.env.GOOGLE_SERVICE_ACCOUNT;
		}
	});

	test('unknown work and changed secrets say what is wrong', async () => {
		const c = await bootApp();
		process.env.CMS_SECRET = 'one';
		await jobs(c).add('nothing', {});
		await jobs(c).add('mail', MESSAGE);
		process.env.CMS_SECRET = 'two';
		await jobs(c).runDue();
		expect((await jobs(c).list()).map((j) => j.error).sort()).toEqual(['Nothing handles "nothing" any more', 'The stored data cannot be read: CMS_SECRET has changed']);
	});
});
