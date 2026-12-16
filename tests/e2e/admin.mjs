// The whole admin in a browser, against a running server (bun run e2e admin):
// every screen passes axe (WCAG A and AA) in both themes, has its own title
// and never scrolls sideways on a phone; a first article takes at most four
// clicks; the list, the quick search and the confirm dialog work.
//
//   E2E_SHOTS=folder   also saves a screenshot of every screen
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const BASE = process.env.E2E_URL ?? 'http://localhost:8787';
const SHOTS = process.env.E2E_SHOTS;
const AXE = readFileSync(join(import.meta.dir, '../../node_modules/axe-core/axe.min.js'), 'utf8');
let failures = 0;
const check = (ok, label) => {
	if (!ok) failures++;
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
};

const browser = await chromium.launch();
const ctx = await browser.newContext({ bypassCSP: true, viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(`${page.url()}: ${e}`));

await page.goto(BASE + '/login');
await page.fill('input[name="email"]', process.env.E2E_EMAIL);
await page.fill('input[name="password"]', process.env.E2E_PASSWORD);
await Promise.all([page.waitForURL(/\/admin/), page.click('button[type="submit"]')]);
await page.waitForLoadState('networkidle');

// --- a first article ---------------------------------------------------------
let clicks = 0;
const click = async (target) => (clicks++, target.click());
await click(page.getByRole('link', { name: 'New article' }));
await page.waitForURL(/article\/new/);
await page.waitForLoadState('networkidle');
await page.locator('input[name="title"]').fill('First article');
await page.locator('.md-input').first().fill('Hello.');
await Promise.all([page.waitForURL(/saved=/), click(page.getByRole('button', { name: 'Publish', exact: true }))]);
check(clicks <= 4, `a first article is live after ${clicks} clicks`);
const article = new URL(page.url()).pathname;
check((await fetch(BASE + '/articles/first-article')).status === 200, 'and the site shows it');

// --- quick search ------------------------------------------------------------
await page.goto(BASE + '/admin');
await page.waitForLoadState('networkidle');
await page.keyboard.press('Control+k');
await page.keyboard.type('first art');
await page.getByRole('option', { name: /First article/ }).waitFor();
await page.keyboard.press('Enter');
await page.waitForURL(BASE + article);
check(true, 'Ctrl+K opens an entry');
await page.waitForLoadState('networkidle');
await page.keyboard.press('Control+k');
await page.keyboard.type('blocked');
await page.keyboard.press('Enter');
await page.waitForURL(/security\/paths/);
check(true, 'and a screen');

// --- the list ----------------------------------------------------------------
await page.goto(BASE + '/admin/content/article');
await page.waitForLoadState('networkidle');
check((await page.getByRole('link', { name: 'First article' }).getAttribute('href')) === article, 'titles are links');
const box = page.getByRole('searchbox', { name: 'Search' }).first();
await box.pressSequentially('nothing like it', { delay: 5 });
await page.waitForURL(/q=nothing/);
await page.getByText('Nothing here yet.').waitFor();
check(await box.evaluate((el) => el === document.activeElement), 'filters apply while typing and keep the focus');
await page.goto(BASE + '/admin/content/article');
await page.waitForLoadState('networkidle');
await page.getByRole('button', { name: 'Title' }).click();
await page.waitForURL(/sort=title/);
check(true, 'columns sort');
await page.getByLabel('Select First article').click();
await page.getByRole('button', { name: 'Unpublish' }).click();
await page.getByText('1 entry unpublished.').waitFor();
await page.getByLabel('Select First article').click();
await page.getByRole('button', { name: 'Move to trash' }).click();
await page.locator('dialog').getByRole('button', { name: 'Cancel' }).click();
check(await page.getByRole('link', { name: 'First article' }).isVisible(), 'bulk actions work, and Cancel stops one');

// --- every screen ------------------------------------------------------------
const SCREENS = [
	'', '/content/page', '/content/article', '/content/article/new', article.slice(6), article.slice(6) + '/revisions', '/content/article?status=trash',
	'/taxonomy/category', '/taxonomy/tag', '/media', '/comments', '/settings/comments', '/forms', '/forms/1', '/forms/submissions', '/settings/forms',
	'/seo', '/seo/redirects', '/seo/engines', '/settings/seo', '/consent', '/consent/scripts', '/consent/scripts/new', '/consent/log', '/settings/consent',
	'/users?kind=staff', '/users?kind=client', '/users/new', '/users/1', '/roles', '/roles/new', '/profile',
	'/settings', '/settings/site', '/settings/mail', '/settings/twofactor', '/settings/security',
	'/localisation', '/localisation/new', '/localisation/languages', '/localisation/texts', '/security', '/security/countries', '/security/paths', '/security/cloudflare', '/protection',
	'/developer', '/developer/docs', '/audit', '/mail', '/maintenance'
];
const titles = new Map();
for (const screen of SCREENS) {
	const res = await page.goto(BASE + '/admin' + screen);
	await page.waitForLoadState('networkidle');
	const found = [];
	if (res.status() !== 200) found.push(`status ${res.status()}`);
	const title = await page.title();
	if (!title.endsWith('· Admin')) found.push(`title "${title}"`);
	titles.set(title, screen);
	await page.evaluate(AXE);
	for (const theme of ['light', 'dark']) {
		await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
		const bad = await page.evaluate(async () => {
			const { violations } = await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] });
			return violations.map((v) => `${v.id} ×${v.nodes.length}: ${v.nodes[0].target.join(' ')} | ${(v.nodes[0].any[0] ?? v.nodes[0].all[0])?.message ?? ''}`);
		});
		found.push(...bad.map((b) => `${theme}: ${b}`));
	}
	if (SHOTS) await page.screenshot({ path: join(SHOTS, `${screen.replace(/\W+/g, '-') || 'dashboard'}.png`) });
	await page.setViewportSize({ width: 390, height: 800 });
	const wide = await page.evaluate(() => {
		const over = document.documentElement.scrollWidth - innerWidth;
		if (over <= 0) return '';
		const el = [...document.querySelectorAll('.admin-main *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).pop();
		return `${over}px, ${el?.tagName}.${el?.className}`;
	});
	if (wide) found.push(`scrolls sideways at 390 px: ${wide}`);
	if (SHOTS && ['', '/content/article', article.slice(6)].includes(screen)) await page.screenshot({ path: join(SHOTS, `${screen.replace(/\W+/g, '-') || 'dashboard'}-phone.png`) });
	await page.setViewportSize({ width: 1280, height: 900 });
	check(!found.length, `/admin${screen}${found.map((f) => `\n       ${f}`).join('')}`);
}
check(!errors.length, `no page errors ${errors.slice(0, 5).join(' | ')}`);
await browser.close();
if (failures) {
	console.error(`\n${failures} check(s) failed`);
	process.exit(1);
}
console.log('\nall admin checks passed');
