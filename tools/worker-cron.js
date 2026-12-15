// adapter-cloudflare generates the Worker entry on every build, with a fetch
// handler only. This adds scheduled() to it: each cron trigger becomes
// POST /api/cron through the same fetch handler, with CRON_SECRET and the
// trigger's expression (x-cron). Runs after `norns build` (package.json
// "build"); `bun run smoke` checks that the trigger arrives.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Where adapter-cloudflare 9 writes the entry that its wrangler.json deploys.
const file = join(import.meta.dir, '..', '.svelte-kit', 'cloudflare', 'worker', 'index.js');
const MARK = '// --- tools/worker-cron.js';

function fail(reason) {
	console.error(`worker-cron: ${reason}; the adapter output changed. Without scheduled() no cron trigger runs.`);
	process.exit(1);
}

if (!existsSync(file)) fail(`${file} not found`);
let src = readFileSync(file, 'utf8');
if (src.includes(MARK)) src = src.slice(0, src.indexOf(MARK));
if (/^export default \{/m.test(src)) src = src.replace(/^export default \{/m, 'const worker_default = {');
else if (/^const worker_default = \{/m.test(src)) src = src.replace(/^export default worker_default;\n/m, '');
else fail('no default export found');
src += `${MARK}: cron triggers → POST /api/cron ---
worker_default.scheduled = (controller, env2, ctx) => {
  const base = String(env2.CMS_PUBLIC_URL || "http://localhost").replace(/\\/+$/, "");
  const req = new Request(\`\${base}/api/cron\`, {
    method: "POST",
    headers: { "x-cron-key": env2.CRON_SECRET || "", "x-cron": controller.cron || "" }
  });
  ctx.waitUntil(
    worker_default.fetch(req, env2, ctx).then(async (res) => {
      if (!res.ok) console.error("cron", controller.cron, res.status, (await res.text()).slice(0, 500));
    })
  );
};
export default worker_default;
`;
writeFileSync(file, src);
console.log('worker-cron: scheduled() added to the built Worker');
