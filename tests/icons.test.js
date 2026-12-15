import { expect, test } from 'bun:test';
import { Glob } from 'bun';
import { readFileSync } from 'node:fs';
import icons from '../src/lib/icons.json';

test('every lucide icon named in src is in src/lib/icons.json (bun run icons)', async () => {
	const missing = new Set();
	for (const file of new Glob('src/**/*.{n,c,js}').scanSync('.'))
		for (const [, name] of readFileSync(file, 'utf8').matchAll(/\blucide:([a-z0-9]+(?:-[a-z0-9]+)*)/g)) if (!icons.icons[name]) missing.add(name);
	expect([...missing]).toEqual([]);
});
