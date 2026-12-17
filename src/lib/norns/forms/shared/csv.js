// One cell of a CSV export. Spreadsheets run a cell that starts with = + - @
// as a formula, and form answers come from strangers, so those get a leading
// apostrophe. Plain numbers (-5, +40) stay as they are.
export function csvCell(v) {
	let s = Array.isArray(v) ? v.join('; ') : typeof v === 'boolean' ? (v ? 'yes' : 'no') : String(v ?? '');
	if (/^[\s]*[=+\-@]/.test(s) && !/^[+-]?[\d\s.,]+$/.test(s)) s = "'" + s;
	return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
