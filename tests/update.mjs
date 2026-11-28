// Publishing a new version: does the home-screen app pick it up, and how soon?
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import os from 'node:os'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), SITE = path.join(os.tmpdir(), 'site-upd');
execSync(`rm -rf ${SITE} && mkdir -p ${SITE} && cd ${SRC} && git ls-files -z | xargs -0 -I{} cp --parents {} ${SITE}`);
process.env.SITE = SITE;
const { serve, ctx, page, seed, BASE, closeAll, sleep, until } = await import('./lib.mjs');
await serve(); await seed();
const c = await ctx({ serviceWorkers: 'allow' });
const ver = async p => p.evaluate(() => fetch('sw.js').then(r => r.text()).then(t => (t.match(/eb-v\d+/) || [''])[0]).catch(() => '?'));
const marker = async p => p.evaluate(() => document.title);
const open = async () => { const p = await page(c, []); await p.goto(BASE); await until(() => p.locator('.evpick a, h1').count(), 20000); await sleep(2500); return p; };
let p = await open(); await p.close(); p = await open(); console.log('launch 2 title:', await marker(p)); await p.close();
// publish a new version: new cache name and a visible change
const h = fs.readFileSync(SITE + '/index.html', 'utf8').replace(/<title>[^<]*<\/title>/, '<title>NEW VERSION</title>'); fs.writeFileSync(SITE + '/index.html', h);
fs.writeFileSync(SITE + '/sw.js', fs.readFileSync(SITE + '/sw.js', 'utf8').replace(/eb-v\d+/, 'eb-v999'));
for (let i = 3; i <= 5; i++) { p = await open(); console.log(`launch ${i} after publishing:`, await marker(p)); await p.close(); }
await closeAll(); process.exit(0);
