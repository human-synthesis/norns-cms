/** JSON with sorted keys, so equal data compares equal whatever its key order. */
export function stable(value) {
	return JSON.stringify(value ?? null, (_key, v) =>
		v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v
	);
}

/** Field-by-field differences between two data objects, as display strings. */
export function diff(fields, a, b) {
	const show = (x) => (typeof x === 'string' ? x : JSON.stringify(x ?? '', null, 1));
	const out = [];
	for (const f of fields) {
		const before = show(a?.[f.name]);
		const after = show(b?.[f.name]);
		if (before !== after) out.push({ name: f.name, label: f.label, before, after });
	}
	return out;
}
