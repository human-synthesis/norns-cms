// What a rate limit counts as one visitor. A home or a server gets a whole /64
// of IPv6 addresses (2^64 of them), so counting single ones would limit nobody.

/** An IPv6 address → its /64 network; anything else unchanged. */
export function ipBucket(value) {
	const s = String(value ?? '').split('%')[0].toLowerCase();
	const v4 = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
	if (v4) return v4[1];
	if (!/^[0-9a-f:]+$/.test(s) || !(s.includes('::') || s.split(':').length === 8)) return String(value ?? '');
	const [head, tail] = s.split('::').map((p) => p.split(':').filter(Boolean));
	const groups = tail ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
	return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':') + '::/64';
}
