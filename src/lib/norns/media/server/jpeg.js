// Removes what a camera writes into a JPEG besides the picture: place, time,
// device and owner (Exif, XMP, IPTC, comments) and the extra images phones
// append. The picture itself is copied byte for byte, and the rotation is kept
// because browsers need it.

const text = (b, at, n) => String.fromCharCode(...b.subarray(at, at + n));

function orientationOf(b, at, end) {
	try {
		const d = new DataView(b.buffer, b.byteOffset + at, end - at);
		const little = d.getUint16(0) === 0x4949;
		const ifd = d.getUint32(4, little);
		const n = d.getUint16(ifd, little);
		for (let i = 0; i < n; i++) {
			const entry = ifd + 2 + i * 12;
			if (d.getUint16(entry, little) === 0x0112) return d.getUint16(entry + 8, little);
		}
	} catch {
		// Damaged Exif: nothing to keep.
	}
	return 1;
}

const orientationSegment = (o) =>
	new Uint8Array([0xff, 0xe1, 0, 34, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, o, 0, 0, 0, 0, 0, 0]);

/** @param {Uint8Array} b a JPEG file; one that cannot be read comes back as it is */
export function stripJpegMetadata(b) {
	const keep = [b.subarray(0, 2)];
	let i = 2;
	while (i + 1 < b.length) {
		if (b[i] !== 0xff) return b;
		const marker = b[i + 1];
		if (marker === 0xff) {
			i++;
			continue;
		}
		if (marker === 0xd9) {
			keep.push(b.subarray(i, i + 2));
			return join(keep);
		}
		if (i + 4 > b.length) return b;
		let end = i + 2 + ((b[i + 2] << 8) | b[i + 3]);
		if (end < i + 4 || end > b.length) return b;
		const exif = marker === 0xe1 && text(b, i + 4, 4) === 'Exif';
		if (exif) {
			const o = orientationOf(b, i + 10, end);
			if (o > 1 && o <= 8) keep.push(orientationSegment(o));
		}
		const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe || (marker === 0xe2 && text(b, i + 4, 3) === 'MPF');
		if (marker === 0xda) {
			// The picture data runs to the next real marker.
			while (end + 1 < b.length && !(b[end] === 0xff && b[end + 1] !== 0 && b[end + 1] !== 0xff && !(b[end + 1] >= 0xd0 && b[end + 1] <= 0xd7))) end++;
			if (end + 1 >= b.length) end = b.length;
		}
		if (!drop) keep.push(b.subarray(i, end));
		i = end;
	}
	return join(keep);
}

function join(parts) {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}
