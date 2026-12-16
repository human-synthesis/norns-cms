// The built Worker on this machine, the way Cloudflare runs it (wrangler dev,
// local D1), with its own empty database in a temporary folder. Used by
// smoke.js and e2e.js. Nothing is sent to Cloudflare.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const ROOT = join(import.meta.dir, '..');
const START_TIMEOUT = 60_000;

const freePort = () =>
	new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once('error', reject);
		probe.listen(0, '127.0.0.1', () => {
			const { port } = probe.address();
			probe.close(() => resolve(port));
		});
	});

export function localWorker() {
	const state = mkdtempSync(join(tmpdir(), 'norns-cms-worker-'));
	const env = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };
	let log = '';
	let child;

	const stop = () => {
		if (child?.pid && child.exitCode === null) {
			try {
				// The whole group: wrangler starts workerd as a child process.
				process.kill(-child.pid, 'SIGKILL');
			} catch {
				/* already gone */
			}
		}
		rmSync(state, { recursive: true, force: true });
	};
	for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => (stop(), process.exit(130)));

	const d1 = (...args) => {
		const r = spawnSync('bunx', ['wrangler', 'd1', ...args, '--local', '--persist-to', state], { cwd: ROOT, env, encoding: 'utf8' });
		if (r.status === 0) return;
		log = `${r.stdout ?? ''}${r.stderr ?? ''}`;
		throw new Error(`wrangler d1 ${args[0]} failed`);
	};

	return {
		stop,
		get log() {
			return log;
		},
		/** Run a file of SQL on the database. */
		sql: (file) => d1('execute', 'norns-cms', '--file', file),
		migrate() {
			if (!existsSync(join(ROOT, '.svelte-kit', 'cloudflare', 'worker', 'index.js'))) throw new Error('no build found. Run `bun run build` first.');
			d1('migrations', 'apply', 'norns-cms');
		},
		/** Start it and wait for an answer; any answer counts, a 500 included. @returns the base URL */
		async start(vars = {}) {
			const url = `http://127.0.0.1:${await freePort()}`;
			const extra = Object.entries(vars).flatMap(([k, v]) => ['--var', `${k}:${v}`]);
			child = spawn('bunx', ['wrangler', 'dev', '--local', '--ip', '127.0.0.1', '--port', new URL(url).port, '--persist-to', state, ...extra], {
				cwd: ROOT,
				env,
				detached: true,
				stdio: ['ignore', 'pipe', 'pipe']
			});
			for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (log += chunk));
			const deadline = Date.now() + START_TIMEOUT;
			for (;;) {
				if (child.exitCode !== null) throw new Error(`wrangler dev stopped with code ${child.exitCode}`);
				try {
					await fetch(`${url}/favicon.svg`, { redirect: 'manual', signal: AbortSignal.timeout(5_000) });
					return url;
				} catch {
					if (Date.now() > deadline) throw new Error(`no answer after ${START_TIMEOUT / 1000} s`);
					await Bun.sleep(250);
				}
			}
		}
	};
}
