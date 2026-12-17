import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSite, siteName } from '../tools/create.js';

const dir = mkdtempSync(join(tmpdir(), 'create-site-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('a new site from the package', () => {
	test('has its own names and nothing of the live site', () => {
		const { target } = createSite(join(dir, 'my-site'));
		const read = (f) => readFileSync(join(target, f), 'utf8');
		const toml = read('wrangler.toml');
		expect(toml).not.toMatch(/humansynthesis|aiosis\.com|^database_id|^routes = \[\n/m);
		expect(toml).toContain('database_name = "my-site"');
		expect(toml).toContain('bucket_name = "my-site-media"');
		const pkg = JSON.parse(read('package.json'));
		expect(pkg).toMatchObject({ name: 'my-site', private: true });
		expect(pkg.bin).toBeUndefined();
		expect(pkg.scripts['db:migrate']).toContain('apply my-site ');
		expect(read('tools/worker.js')).not.toContain("'norns-cms'");
		expect(read('.gitignore')).toContain('.dev.vars');
		expect(existsSync(join(target, 'tools/create.js'))).toBe(false);
	});

	test('never writes into a folder that has files, and refuses bad names', () => {
		expect(() => createSite(join(dir, 'my-site'))).toThrow('not empty');
		expect(() => siteName('My Site')).toThrow('cannot be used');
	});
});
