// A new version is published while the app is open: staff and setup screens get the "Update Available" pop-up,
// guest pages don't, and Update loads the new version.
import fs from 'node:fs';
import { execSync } from 'node:child_process';
import os from 'node:os'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), SITE = path.join(os.tmpdir(), 'site-newver');
execSync(`rm -rf ${SITE} && mkdir -p ${SITE} && cd ${SRC} && git ls-files -z | xargs -0 -I{} cp --parents {} ${SITE} && cp app.js index.html sw.js ${SITE}/`);
process.env.SITE = SITE;
const { serve, ctx, page, seed, BASE, TT, PIN, closeAll, sleep, until, ok, setArea, step, summary, adb } = await import('./lib.mjs');
await serve(); await seed();
const c = await ctx({ serviceWorkers: 'allow' });
const errs = [];
const popup = p => p.evaluate(() => { const d = document.querySelector('dialog.update'); return d && d.open ? d.innerText : ''; });
const publish = n => {
  fs.writeFileSync(SITE + '/sw.js', fs.readFileSync(SITE + '/sw.js', 'utf8').replace(/eb-v\d+/, 'eb-v' + n));
  fs.writeFileSync(SITE + '/index.html', fs.readFileSync(SITE + '/index.html', 'utf8').replace(/<title>[^<]*<\/title>/, `<title>VERSION ${n}</title>`));
};
// Pretend the app came back on screen (what triggers a check on a phone).
const foreground = p => p.evaluate(() => { Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
setArea('new version pop-up');
await step('first install', async () => {
  const p = await page(c, errs); await p.goto(BASE + '#/'); await until(() => p.locator('.evpick a').count(), 20000); await sleep(3000);
  ok('first ever open shows no pop-up', !(await popup(p)));
  await p.close();
});
let staff, guest;
await step('publish', async () => {
  staff = await page(c, errs); await staff.goto(BASE + '#/'); await until(() => staff.locator('.evpick a').count(), 20000);
  guest = await page(c, errs); await guest.goto(BASE + '#/e/' + TT); await until(() => guest.locator('#next').count(), 20000);
  await sleep(1500);
  ok('no pop-up before anything is published', !(await popup(staff)));
  publish(901);
  await foreground(staff);
  ok('staff screen shows "Update Available" once a new version is published', await until(async () => /Update Available/.test(await popup(staff)), 20000), await popup(staff));
  await sleep(800);
  ok('guest order page never shows the pop-up', !(await popup(guest)));
  ok('guest page keeps working (still on the form)', await guest.locator('#next').count() === 1);
  await staff.click('dialog.update [data-later]');
  ok('Later closes it', !(await popup(staff)));
  await foreground(staff);
  ok('it asks again when the app comes back on screen', await until(async () => /Update Available/.test(await popup(staff)), 8000));
  await staff.click('dialog.update [data-go]');
  ok('Update loads the new version', await until(async () => (await staff.title()) === 'VERSION 901', 10000), await staff.title());
  await sleep(1500);
  ok('no pop-up right after updating', !(await popup(staff)));
});
await step('board of an open event waits', async () => {
  const b = await page(c, errs); await b.goto(BASE + '#/'); await until(() => b.locator('.evpick a').count(), 20000);
  await b.click(`.evpick a[href="#/staff/${TT}"]`); await b.waitForSelector('#pin'); await b.fill('#pin', PIN);
  await b.waitForSelector('[data-nm]', { timeout: 8000 }); await b.locator('[data-nm]').first().click(); await b.waitForSelector('.lanes', { timeout: 10000 });
  await sleep(1500);
  publish(902); await foreground(b); await sleep(6000);
  ok('no pop-up on the board while the event is taking orders', !(await popup(b)));
  ok('board keeps working', await b.locator('.lanes').count() === 1);
  await adb.doc(`events/${TT}`).update({ open: false });
  ok('pop-up shows once the event is closed', await until(async () => /Update Available/.test(await popup(b)), 10000));
  await b.click('dialog.update [data-later]');
  await adb.doc(`events/${TT}`).update({ open: true });
});
ok('no page errors', !errs.length, errs.slice(0, 3).join(' | '));
summary(); await closeAll(); process.exit(0);
