// Starts the built Worker the way Cloudflare does (wrangler dev, local D1)
// and requests a few pages. Lint, check, tests and build all pass on a Worker
// that cannot start, so this is the only step that notices.
//
//   bun run build && bun run smoke
//
// Uses its own empty database in a temporary folder: your local data under
// .wrangler/state is not touched, and nothing is sent to Cloudflare.
import { localWorker } from './worker.js';

const REQUEST_TIMEOUT = 20_000;

/** path → what a working CMS answers on an empty, migrated database */
const CHECKS = [
	{ path: '/', status: [200], body: /<html/i },
	{ path: '/login', status: [200], body: /type="password"/i },
	// Signed out, the admin must send people to the login page.
	{ path: '/admin', status: [302, 303, 307], location: /\/login/ },
	{ path: '/sitemap.xml', status: [200], body: /<(urlset|sitemapindex)/ }
];

const worker = localWorker();

async function run() {
	worker.migrate();
	const url = await worker.start({ CRON_SECRET: 'smoke' });
	const request = (path, timeout = REQUEST_TIMEOUT) =>
		fetch(url + path, { redirect: 'manual', signal: AbortSignal.timeout(timeout) });

	const failures = [];
	for (const check of CHECKS) {
		let problem = '';
		let status = 'no answer';
		try {
			const res = await request(check.path);
			const body = await res.text();
			status = res.status;
			if (!check.status.includes(res.status)) problem = `expected ${check.status.join('/')}`;
			else if (check.body && !check.body.test(body)) problem = `body does not match ${check.body}`;
			else if (check.location && !check.location.test(res.headers.get('location') ?? ''))
				problem = `redirects to ${res.headers.get('location')}`;
		} catch (err) {
			problem = String(err);
		}
		console.log(`${problem ? 'FAIL' : 'ok  '} ${check.path} ${status}${problem ? ` (${problem})` : ''}`);
		if (problem) failures.push(`${check.path}: ${status}, ${problem}`);
	}

	// Cron triggers: the build has to add scheduled() to the adapter's Worker,
	// and it has to reach /api/cron. wrangler dev exposes it on this path.
	let cron = '';
	try {
		const res = await request('/cdn-cgi/handler/scheduled?cron=17+3+*+*+*');
		const body = await res.text();
		await Bun.sleep(500);
		if (!res.ok || !/ok/i.test(body)) cron = `${res.status} ${body.slice(0, 200)}`;
		else if (/^.*\bcron\b.*\b[45]\d\d\b/m.test(worker.log)) cron = 'scheduled() ran, but /api/cron refused the request';
	} catch (err) {
		cron = String(err);
	}
	console.log(`${cron ? 'FAIL' : 'ok  '} cron trigger${cron ? ` (${cron})` : ''}`);
	if (cron) failures.push(`cron trigger: ${cron}`);
	return failures;
}

let failures;
try {
	failures = await run();
} catch (err) {
	failures = [String(err)];
} finally {
	worker.stop();
}

if (failures.length) {
	console.error(`\nsmoke: ${failures.length} failure(s)\n${failures.map((f) => `  ${f}`).join('\n')}`);
	console.error(`\nLast wrangler output:\n${worker.log.slice(-3000)}`);
	process.exit(1);
}
console.log('smoke: the built Worker starts and answers');
process.exit(0);
