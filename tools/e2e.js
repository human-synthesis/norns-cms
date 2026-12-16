// The browser tests in tests/e2e against the built Worker, with a fresh
// database and its own admin user. Needs Chromium once: bunx playwright install chromium
//
//   bun run build && bun run e2e             every test
//   bun run e2e editor                       tests/e2e/editor.mjs only
//   bun run e2e --keep                       leave the server running; prints how to sign in
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hashPassword } from '../src/lib/norns/auth/server/password.js';
import { ROOT, localWorker } from './worker.js';

const names = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const tests = names.length ? names : ['site', 'editor', 'admin'];
const email = 'e2e@example.com';
const password = randomBytes(12).toString('base64url');
const worker = localWorker();
const dir = mkdtempSync(join(tmpdir(), 'norns-cms-e2e-'));
let failed = [];
try {
	worker.migrate();
	const now = Date.now();
	const seed = join(dir, 'seed.sql');
	writeFileSync(
		seed,
		`INSERT INTO users (email, name, password_hash, role, kind, status, slug, email_verified_at, created_at) VALUES ('${email}', 'E2E', '${hashPassword(password)}', 'owner', 'staff', 'active', 'e2e', ${now}, ${now});
INSERT INTO settings ("group", value, updated_at) VALUES ('site', '{"pageCache":"5","search":true}', ${now});
INSERT INTO entries (type, locale, slug, status, title, data, rendered, translation_group, published_at, created_at, updated_at) VALUES ('article', 'en', 'garden-lamps', 'published', 'Garden lamps', '{"body":"How to choose **solar** lights."}', '{"body":"<p>How to choose <strong>solar</strong> lights.</p>"}', 1, ${now - 1000}, ${now}, ${now});
INSERT INTO entries_fts (rowid, title, body) VALUES (1, 'Garden lamps', 'How to choose solar lights.');
INSERT INTO jobs (type, label, payload, status, attempts, error, run_at, created_at, updated_at) VALUES ('gone', 'Test', 'plain:{}', 'failed', 6, 'down', ${now}, ${now}, ${now});
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 120)
INSERT INTO entries (type, locale, slug, title, created_at, updated_at) SELECT 'page', 'en', 'filler-' || i, 'Filler ' || i, 1, 1 FROM n;\n`
	);
	worker.sql(seed);
	const url = await worker.start();
	const env = { ...process.env, E2E_URL: url, E2E_EMAIL: email, E2E_PASSWORD: password };
	if (process.argv.includes('--keep')) {
		console.log(`${url}/login  ${email}  ${password}\nCtrl+C stops it.`);
		await new Promise(() => {});
	}
	for (const name of tests) {
		console.log(`# ${name}`);
		const r = spawnSync('bun', [join('tests', 'e2e', `${name}.mjs`)], { cwd: ROOT, env, stdio: 'inherit' });
		if (r.status !== 0) failed.push(name);
	}
} catch (err) {
	failed.push(String(err), worker.log.slice(-2000));
} finally {
	worker.stop();
	rmSync(dir, { recursive: true, force: true });
}
if (failed.length) {
	console.error(`e2e failed: ${failed.join('\n')}`);
	process.exit(1);
}
console.log('e2e: all passed');
