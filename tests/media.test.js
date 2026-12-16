// The media library: folders, paging, and replacing a file behind its address.
import { beforeEach, describe, expect, test } from 'bun:test';
import { bootApp } from './helpers.js';
import { media } from '../src/lib/norns/media/server/public.c';

let c;
const png = (width = 512, name = 'photo.png') => {
	const b = new Uint8Array(32);
	b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	b[18] = width >> 8;
	b[19] = width & 255;
	b[23] = 100;
	return new File([b], name);
};
const jpeg = () => new File([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0, 0, 0, 0])], 'x.jpg');
const add = async (file, meta) => (await media(c).upload(file, meta)).media;
beforeEach(async () => void (c = await bootApp()));

describe('folders and pages', () => {
	test('filter the list and its count', async () => {
		await add(png(1, 'a.png'), { folder: ' Team / 2026 ' });
		await add(png(1, 'b.png'));
		expect(await media(c).folders()).toEqual([{ folder: 'Team 2026', n: 1 }]);
		expect((await media(c).list({ folder: 'Team 2026' })).map((m) => m.filename)).toEqual(['a.png']);
		expect((await media(c).list({ folder: '' })).map((m) => m.filename)).toEqual(['b.png']);
		expect(await media(c).count()).toBe(2);
		expect(await media(c).count({ folder: 'Team 2026' })).toBe(1);
		expect(await media(c).count({ q: 'b.png' })).toBe(1);
	});

	test('every file can be reached', async () => {
		for (let i = 0; i < 5; i++) await add(png(1, `${i}.png`));
		const seen = [];
		for (let offset = 0; offset < 5; offset += 2) seen.push(...(await media(c).list({ limit: 2, offset })).map((m) => m.filename));
		expect(seen).toEqual(['4.png', '3.png', '2.png', '1.png', '0.png']);
	});

	test('moving a file keeps the rest of it', async () => {
		const m = await add(png(), { alt: 'A lamp' });
		await media(c).update(m.id, { folder: 'Lamps' });
		expect(await media(c).get(m.id)).toMatchObject({ folder: 'Lamps', alt: 'A lamp', url: m.url });
	});
});

describe('replace', () => {
	test('a new file sits behind the same address', async () => {
		const m = await add(png(512), { alt: 'A lamp' });
		const [path, version] = m.url.split('?v=');
		const r = await media(c).replace(m.id, png(640));
		expect(r.media).toMatchObject({ id: m.id, width: 640, alt: 'A lamp', url: `${path}?v=${Number(version) + 1}` });
		const file = await media(c).read(path.slice('/media/'.length));
		expect(file.version).toBe(2);
		expect(file.body[19]).toBe(640 & 255);
	});

	test('another type is refused, and the old file stays', async () => {
		const m = await add(png(512));
		expect(await media(c).replace(m.id, jpeg())).toMatchObject({ ok: false, error: expect.stringContaining('Choose a PNG file') });
		expect((await media(c).get(m.id)).url).toBe(m.url);
		expect((await media(c).replace(999, png())).ok).toBe(false);
	});
});
