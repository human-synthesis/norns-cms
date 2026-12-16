// The editor in a browser, against a running server (see browser.mjs for how
// to start one). Creates its own article and deletes it at the end.
//
//   E2E_URL=http://localhost:8787 E2E_EMAIL=… E2E_PASSWORD=… bun tests/e2e/editor.mjs
//
// Checks that every kind of edit counts as a change, that autosave covers new
// entries and says when it fails, that updating keeps the publish date, that a
// published entry changes only when its draft is published, that two open tabs
// cannot overwrite each other, and that the trash gives entries back.
import { chromium } from 'playwright';

const BASE = process.env.E2E_URL ?? 'http://localhost:8787';
let failures = 0;
const check = (ok, label) => {
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
	if (!ok) failures++;
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ timezoneId: 'Europe/Bucharest' });
const page = await ctx.newPage();
const errors = [];
const outside = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('request', (r) => !r.url().startsWith(BASE) && /^http/.test(r.url()) && outside.push(r.url()));
// Questions of the admin are its own dialog: press the button that goes ahead.
const confirm = (name) => page.locator('dialog').getByRole('button', { name, exact: true }).click();
// Autosave runs every 30 s; the test moves the clock instead of waiting.
await page.clock.install();

const note = () => page.locator('.save-note').textContent({ timeout: 2000 }).then((t) => t.trim()).catch(() => '');
const settle = async () => {
	await page.clock.runFor(300);
	await page.waitForTimeout(100);
};
const open = async (path) => {
	await page.goto(BASE + path);
	await page.waitForLoadState('networkidle');
	await settle();
};
const autosave = async () => {
	await page.clock.runFor(30_000);
	await page.waitForTimeout(600);
	await settle();
};
const press = async (name, sure) => {
	const act = async () => {
		await page.getByRole('button', { name, exact: true }).click();
		if (sure) await confirm(sure);
	};
	await Promise.all([page.waitForURL(/saved=/), act()]);
	await page.waitForLoadState('networkidle');
	await settle();
};

await open('/login');
await page.locator('input[name=email]').fill(process.env.E2E_EMAIL);
await page.locator('input[name=password]').fill(process.env.E2E_PASSWORD);
await Promise.all([page.waitForURL(/\/admin/), page.locator('form button[type=submit]').first().click()]);

// --- a new entry ---------------------------------------------------------------
await open('/admin/content/article/new');
check((await note()) === '', 'an untouched page has no changes');
await page.locator('.md-input').first().fill('Text');
await settle();
check((await note()) === 'Unsaved changes', 'typing counts as a change');
await autosave();
check(/^Not saved: .*title/i.test(await note()), `without a title it says why (${await note()})`);
await page.locator('input[name=title]').fill('Editor test');
await autosave();
check(/^Draft saved/.test(await note()), `a new entry is autosaved (${await note()})`);
const path = new URL(page.url()).pathname;
check(/\/article\/\d+$/.test(path), `and the page moves to its address (${path})`);

// --- toolbar, failure, typing during a save ----------------------------------------
await page.getByRole('button', { name: 'Heading', exact: true }).first().click();
await settle();
check((await note()) === 'Unsaved changes', 'a toolbar button counts as a change');
await page.route('**/*autosave*', (r) => r.abort());
await autosave();
check(/^Not saved: no connection/.test(await note()), `a failed save is shown (${await note()})`);
await page.unroute('**/*autosave*');
await page.route('**/*autosave*', async (r) => {
	await page.locator('input[name=title]').fill('Editor test, typed meanwhile');
	await r.continue();
});
await autosave();
check((await note()) === 'Unsaved changes', 'text typed during a save stays unsaved');
await page.unroute('**/*autosave*');
await autosave();
await open(path);
check((await page.locator('input[name=title]').inputValue()) === 'Editor test, typed meanwhile', 'the next autosave has it');
check((await note()) === '', 'a reloaded page has no changes');

// --- publish date ------------------------------------------------------------------
await page.locator('input[name=publishAt]').fill('2025-07-01T10:30');
await press('Publish');
const date = () => page.locator('input[name=publishAt]').inputValue();
check((await date()) === '2025-07-01T10:30', `the date is shown, in local summer time (${await date()})`);
await page.locator('input[name=title]').fill('Editor test 2');
await settle();
check((await note()) === 'Unsaved changes', 'editing a published entry counts as a change');
await press('Publish changes');
check((await date()) === '2025-07-01T10:30', 'Update keeps it');
await page.locator('input[name=publishAt]').fill('2025-01-15T09:00');
await press('Publish changes');
check((await date()) === '2025-01-15T09:00', 'it can be changed');

// --- a draft beside the live version -------------------------------------------------
const visitor = await (await browser.newContext()).newPage();
// Visitors may see a page from the cache for a few minutes; any other query
// string is always rendered.
const fresh = visitor.goto.bind(visitor);
visitor.goto = (url, options) => fresh(`${url}${url.includes('?') ? '&' : '?'}fresh`, options);
const site = BASE + new URL(await page.getByRole('link', { name: 'View', exact: true }).getAttribute('href'), BASE).pathname;
const onSite = async () => {
	await visitor.goto(site);
	return (await visitor.locator('h1').first().textContent()).trim();
};
const title = page.locator('input[name=title]');
await title.fill('Editor draft');
await autosave();
check(/^Draft saved/.test(await note()), `a published entry autosaves too (${await note()})`);
check((await onSite()) === 'Editor test 2', 'and the site does not change');
await open(path);
check((await title.inputValue()) === 'Editor draft', 'the draft is there after a reload');
const preview = await ctx.newPage();
await preview.goto(BASE + (await page.getByRole('link', { name: 'Preview changes' }).getAttribute('href')));
check((await preview.locator('h1').first().textContent()).trim() === 'Editor draft', 'staff can preview it');
await preview.close();
await visitor.goto(site + '?draft=1');
check(!(await visitor.content()).includes('Editor draft'), 'a visitor cannot');
await press('Discard changes', 'Discard');
check((await title.inputValue()) === 'Editor test 2', 'Discard changes goes back to the live version');
await title.fill('Editor draft 2');
await press('Save draft');
check((await onSite()) === 'Editor test 2', 'Save draft leaves the site alone');
await press('Publish changes');
check((await onSite()) === 'Editor draft 2', 'Publish changes puts it live');

// --- two tabs ------------------------------------------------------------------------
const other = await ctx.newPage();
await other.goto(BASE + path);
await other.waitForLoadState('networkidle');
await other.locator('input[name=title]').fill('From the other tab');
await Promise.all([other.waitForURL(/saved=/), other.getByRole('button', { name: 'Save draft', exact: true }).click()]);
await title.fill('From this tab');
await autosave();
check(/^Not saved: .* saved a newer version/.test(await note()), `autosave does not overwrite the other tab (${await note()})`);
await page.getByRole('button', { name: 'Save draft', exact: true }).click();
await page.getByText('after you opened it').waitFor();
await settle();
check((await title.inputValue()) === 'From this tab', 'a conflict keeps what was typed');
const sides = await page.locator('.diff').first().innerText();
check(sides.includes('From the other tab') && sides.includes('From this tab'), 'and shows both versions');
await press('Save draft');
check((await title.inputValue()) === 'From this tab', 'saving again replaces the other version');
await open(`${path}/revisions`);
check((await page.locator('.revision-list').innerText()).includes('From the other tab'), 'which stays in the history');
await other.close();

// --- trash ---------------------------------------------------------------------------
const trash = async () => {
	await open(path);
	await page.getByRole('button', { name: 'Move to trash', exact: true }).click();
	await confirm('Move to trash');
	await page.waitForURL(/\/article$/);
	await open('/admin/content/article?status=trash');
};
await trash();
check((await visitor.goto(site)).status() === 404, 'an entry in the trash is off the site');
await press('Restore');
check(new URL(page.url()).pathname === path && (await title.inputValue()) === 'From this tab', 'Restore opens it again, with the newest text');
check((await visitor.goto(site)).status() === 404, 'as a draft');
await trash();
await page.getByRole('button', { name: 'Delete for good' }).first().click();
await Promise.all([page.waitForURL(/done=erased/), confirm('Delete for good')]);
check(await page.getByText('The trash is empty').isVisible(), 'Delete for good empties it');

// --- blocks ------------------------------------------------------------------------
await open('/admin/content/page/new');
await page.locator('input[name=title]').fill('Blocks test');
const layout = page.locator('select[name=layout]');
if (await layout.count()) await layout.selectOption('blocks');
await autosave();
check(/^Draft saved/.test(await note()), `a page is autosaved (${await note()})`);
await page.locator('.blocks-palette').getByRole('button', { name: 'Text', exact: true }).click();
await settle();
check((await note()) === 'Unsaved changes', 'adding a block counts as a change');
await autosave();
await page.locator('.block-card .md-input').fill('In a block');
await settle();
check((await note()) === 'Unsaved changes', 'typing in a block counts as a change');
await autosave();
await open(new URL(page.url()).pathname);
check((await page.locator('.block-card .md-input').inputValue()) === 'In a block', 'block text was autosaved');
await page.getByLabel('Search blocks').fill('call to');
await page.keyboard.press('Enter');
const order = () => page.locator('.block-toggle .font-semibold').allTextContents();
check((await order()).at(-1) === 'Call to action', 'the block search adds the first match');
const last = (await order()).length - 1;
await page.locator('.block-grip').nth(last).dragTo(page.locator('.block-card').first());
check((await order())[0] === 'Call to action', 'a block is moved by dragging');
await page.getByRole('button', { name: 'Remove block' }).first().click();
await confirm('Remove');
await page.getByRole('button', { name: 'Live preview' }).click();
await page.clock.runFor(1500);
const seen = page.frameLocator('.editor-preview iframe');
await seen.locator('main').waitFor();
await page.locator('.block-card .md-input').first().fill('Seen before it is published.');
await page.waitForTimeout(200);
await page.clock.runFor(1500);
await seen.getByText('Seen before it is published.').waitFor({ timeout: 10000 }).then(() => check(true, 'the live preview shows unsaved typing'), () => check(false, 'the live preview shows unsaved typing'));
await page.getByRole('button', { name: 'Live preview' }).click();
await settle();
await page.getByRole('button', { name: 'Duplicate' }).click();
await settle();
check((await note()) === 'Unsaved changes', 'duplicating a block counts as a change');
await page.getByRole('button', { name: 'Move to trash', exact: true }).click();
await Promise.all([page.waitForURL(/\/page$/), confirm('Move to trash')]);

check(outside.length === 0, `no request leaves the site${outside.length ? ': ' + outside[0] : ''}`);
check(errors.length === 0, `no page errors${errors.length ? ': ' + errors.slice(0, 3).join(' | ') : ''}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nall editor checks passed');
process.exit(failures ? 1 : 0);
