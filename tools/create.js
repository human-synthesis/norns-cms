#!/usr/bin/env node
// Starts a new site from this package:
//
//   bunx @human-synthesis/norns-cms my-site
//
// The site gets its own copy of the source, with its own Worker, database and
// bucket names, and nothing that points at the project's live site.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGE = join(dirname(fileURLToPath(import.meta.url)), '..');
const COPIED = [
	'src', 'static', 'migrations', 'tests', 'tools', 'docs',
	'.env.example', 'bunfig.toml', 'jsconfig.json', 'vite.config.js', 'wrangler.toml', 'CLAUDE.md', 'README.md', 'LICENSE'
];
// Only the package needs these.
const LEFT_OUT = [join('tools', 'create.js'), join('tests', 'create.test.js')];
// npm never ships a .gitignore.
const GITIGNORE = `node_modules
.DS_Store
.svelte-kit
.wrangler
build
dist
.env
.env.*
!.env.example
*.tokens
data/
.dev.vars
`;

/** Replace every match, and fail when there is none: a silent miss would leave the live site's values in. */
function swap(text, pattern, value) {
	if (text.search(pattern) < 0) throw new Error(`create: ${pattern} not found`);
	return text.replace(pattern, value);
}

export function siteName(dir) {
	const name = basename(resolve(dir));
	if (!/^[a-z0-9]([a-z0-9-]{0,48}[a-z0-9])?$/.test(name)) {
		throw new Error(`"${name}" cannot be used as a name. Use up to 50 lowercase letters, digits and dashes.`);
	}
	return name;
}

export function createSite(dir) {
	const target = resolve(dir);
	const name = siteName(target);
	if (existsSync(target) && readdirSync(target).length) throw new Error(`${target} is not empty.`);
	mkdirSync(target, { recursive: true });
	for (const entry of COPIED) cpSync(join(PACKAGE, entry), join(target, entry), { recursive: true, filter: (from) => !LEFT_OUT.some((f) => from === join(PACKAGE, f)) });
	writeFileSync(join(target, '.gitignore'), GITIGNORE);

	const { bin, files, publishConfig, repository, homepage, keywords, author, license, ...pkg } = JSON.parse(readFileSync(join(PACKAGE, 'package.json'), 'utf8'));
	Object.assign(pkg, { name, version: '0.0.1', description: '' });
	pkg.scripts = Object.fromEntries(Object.entries(pkg.scripts).map(([k, v]) => [k, v.replaceAll('apply norns-cms ', `apply ${name} `)]));
	const { name: n, version, description, ...rest } = pkg;
	writeFileSync(join(target, 'package.json'), JSON.stringify({ name: n, version, description, private: true, ...rest }, null, 2) + '\n');

	const edit = (file, change) => writeFileSync(join(target, file), change(readFileSync(join(target, file), 'utf8')));
	edit('wrangler.toml', (t) => {
		t = swap(t, / — served at \S+$/m, '');
		t = swap(t, /^routes = \[\n[^\]]*\]$/m, '# routes = [\n#\t{ pattern = "example.com", custom_domain = true }\n# ]');
		t = swap(t, /^CMS_PUBLIC_URL = .*$/m, '# CMS_PUBLIC_URL = "https://example.com"');
		t = swap(t, /^MAIL_DOMAIN = .*$/m, '# MAIL_DOMAIN = "example.com"');
		t = swap(t, /^database_id = .*$/m, `# database_id = "…"   printed by \`wrangler d1 create ${name}\``);
		return swap(t, /"norns-cms(?=["-])/g, `"${name}`);
	});
	for (const tool of ['seed.js', 'domains.js', 'worker.js']) edit(join('tools', tool), (t) => swap(t, /'norns-cms'/g, `'${name}'`));
	return { target, name };
}

// Package runners start this through a link, so import.meta.main is not enough under Node.
const run = process.argv[1] && /(^|[\\/])(create\.js|norns-cms)(\.(exe|cmd))?$/.test(process.argv[1]);
if (run) {
	const dir = process.argv[2];
	if (!dir || dir.startsWith('-')) {
		console.log('Usage: bunx @human-synthesis/norns-cms <folder>');
		process.exit(dir ? 0 : 1);
	}
	try {
		createSite(dir);
		console.log(`Created ${dir}. Next:

  cd ${dir}
  bun install
  bun run db:migrate
  CMS_ADMIN_EMAIL=you@example.com CMS_ADMIN_PASSWORD=change-me bun run db:seed
  bun run dev`);
	} catch (err) {
		console.error(err.message);
		process.exit(1);
	}
}
