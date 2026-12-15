// Starts the built Worker the way Cloudflare does (wrangler dev, local D1)
// and requests a few pages. Lint, check, tests and build all pass on a Worker
// that cannot start, so this is the only step that notices.
//
//   bun run build && bun run smoke
//
// Uses its own empty database in a temporary folder: your local data under
// .wrangler/state is not touched, and nothing is sent to Cloudflare.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = join(import.meta.dir, '..');
const START_TIMEOUT = 60_000;
const REQUEST_TIMEOUT = 20_000;

/** path → what a working CMS answers on an empty, migrated database */
const CHECKS = [
	{ path: '/', status: [200], body: /<html/i },
	{ path: '/login', status: [200], body: /type="password"/i },
	// Signed out, the admin must send people to the login page.
	{ path: '/admin', status: [302, 303, 307], location: /\/login/ },
	{ path: '/sitemap.xml', status: [200], body: /<(urlset|sitemapindex)/ }
];

if (!existsSync(join(ROOT, '.svelte-kit', 'cloudflare', 'worker', 'index.js'))) {
	console.error('smoke: no build found. Run `bun run build` first.');
	process.exit(1);
}

const freePort = () =>
	new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address();
			probe.close(() => resolve(port));
		});
	});

const state = mkdtempSync(join(tmpdir(), 'norns-cms-smoke-'));
const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };
let log = '';
let worker;

function stop() {
	if (worker?.pid && worker.exitCode === null) {
		try {
			// The whole group: wrangler starts workerd as a child process.
			process.kill(-worker.pid, 'SIGKILL');
		} catch {
			/* already gone */
		}
	}
	rmSync(state, { recursive: true, force: true });
}
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => (stop(), process.exit(130)));

async function run() {
	const migrated = spawnSync(
		'bunx',
		['wrangler', 'd1', 'migrations', 'apply', 'norns-cms', '--local', '--persist-to', state],
		{ cwd: ROOT, env, encoding: 'utf8' }
	);
	if (migrated.status !== 0) {
		log = `${migrated.stdout ?? ''}${migrated.stderr ?? ''}`;
		return ['D1 migrations failed'];
	}

	const port = await freePort();
	worker = spawn('bunx', ['wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', String(port), '--persist-to', state, '--var', 'CRON_SECRET:smoke'], {
		cwd: ROOT,
		env,
		detached: true,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	for (const stream of [worker.stdout, worker.stderr]) stream.on('data', (chunk) => (log += chunk));

	const request = (path, timeout = REQUEST_TIMEOUT) =>
		fetch(`http://127.0.0.1:${port}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(timeout) });

	// Any answer counts as started, a 500 included: the checks below judge it.
	const deadline = Date.now() + START_TIMEOUT;
	for (;;) {
		if (worker.exitCode !== null) return [`wrangler dev stopped with code ${worker.exitCode}`];
		try {
			await request('/favicon.svg', 5_000);
			break;
		} catch {
			if (Date.now() > deadline) return [`no answer after ${START_TIMEOUT / 1000} s`];
			await Bun.sleep(250);
		}
	}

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
		else if (/^.*\bcron\b.*\b[45]\d\d\b/m.test(log)) cron = 'scheduled() ran, but /api/cron refused the request';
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
	stop();
}

if (failures.length) {
	console.error(`\nsmoke: ${failures.length} failure(s)\n${failures.map((f) => `  ${f}`).join('\n')}`);
	console.error(`\nLast wrangler output:\n${log.slice(-3000)}`);
	process.exit(1);
}
console.log('smoke: the built Worker starts and answers');
process.exit(0);
