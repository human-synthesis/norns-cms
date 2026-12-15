/**
 * Unsaved changes of a form, judged by what it would post. Every control
 * counts without reporting anything: typed text, toolbar buttons, blocks,
 * repeaters, media picks, and whatever is added later.
 */

/** Set by the page, not by the person. */
const IGNORED = new Set(['tzOffset', '_version']);

/** @param {HTMLFormElement} form */
export function snapshot(form) {
	const fields = [];
	new FormData(form).forEach((value, name) => {
		if (!IGNORED.has(name)) fields.push([name, typeof value === 'string' ? value : `${value.name}:${value.size}`]);
	});
	return JSON.stringify(fields);
}

/**
 * Calls `notify` shortly after something in the form may have changed.
 * Controls that keep their value in a hidden input send no event when a
 * script writes to it, so those are observed.
 *
 * @param {HTMLFormElement} form
 * @param {() => void} notify
 * @returns {() => void} stop
 */
export function watchForm(form, notify) {
	let timer;
	const soon = () => {
		clearTimeout(timer);
		timer = setTimeout(notify, 100);
	};
	const observer = new MutationObserver((records) => {
		if (records.some((r) => r.type === 'childList' || r.target.type === 'hidden')) soon();
	});
	observer.observe(form, { subtree: true, childList: true, attributes: true, attributeFilter: ['value'] });
	form.addEventListener('input', soon);
	form.addEventListener('change', soon);
	return () => {
		clearTimeout(timer);
		observer.disconnect();
		form.removeEventListener('input', soon);
		form.removeEventListener('change', soon);
	};
}
