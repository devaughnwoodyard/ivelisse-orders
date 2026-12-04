// TEST EVENT: made from Event setup, dummy orders, clear, on/off, and kept away from guests.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve, ctx, page, seed, BASE, TT, MGR, closeAll, sleep, ok, step, setArea, summary, adb, until, orders, noHScroll, overflowers } from './lib.mjs';
await serve(); await seed(); const errs = [];
const txt = p => p.locator('#app').innerText();
const DESK = { viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 };
const fresh = async o => { const c = await ctx(o); return { c, p: await page(c, errs) }; };
async function mgr(p, hash = '#/admin') { await p.goto(BASE + '#/'); await p.waitForFunction(() => window.__mgr); await p.evaluate(e => window.__mgr(e), MGR); await p.goto(BASE + hash); await p.reload(); }
const saved = p => until(async () => /All changes saved/.test(await p.locator('#dirty').innerText()), 8000);
const T = 'test-event', ev = async () => (await adb.doc('events/' + T).get()).data();
setArea('TEST EVENT');
await step('make', async () => {
  // The "seed test event" job, run against the test database.
  const run = env => spawnSync('node', ['../scripts/seed-test-event.cjs'], { cwd: path.dirname(fileURLToPath(import.meta.url)), env: { ...process.env, FIRESTORE_EMULATOR_HOST: '127.0.0.1:8080', GCLOUD_PROJECT: 'ivelisse-board', ...env }, encoding: 'utf8' });
  const r = run({ COUNT: '12' });
  ok('the seed job runs', r.status === 0, (r.stdout + r.stderr).slice(-400));
  const e = await ev();
  ok('it makes TEST EVENT from the latest real event, open and dated today', e && e.test === true && e.name === 'TEST EVENT' && e.open === true && (e.engravers || []).length > 0, JSON.stringify(e).slice(0, 200));
  ok('it has a PIN', !!(await adb.doc(`events/${T}/private/access`).get()).data()?.pin);
  let os = await orders(T); const by = s => os.filter(o => o.status === s).length;
  const n0 = os.length;
  ok('fake orders across every stage (at least 13: 3 for sold out, 10 for almost gone)', n0 >= 13 && by('queue') && by('progress') && by('done') && by('picked'), JSON.stringify([n0, ...['queue', 'progress', 'done', 'picked'].map(by)]));
  ok('fake orders are demo with no phone (never text) and numbered from 01', os.every(o => o.demo === true && !o.phone) && os.map(o => o.num).sort((a, b) => a - b).join() === Array.from({ length: n0 }, (_, i) => i + 1).join());
  const qy = e.qty || {}, ids = Object.keys(qy), cnt = (await adb.doc(`events/${T}/public/stock`).get()).data()?.counts || {};
  const soId = ids.find(k => qy[k] === 3), lowId = ids.find(k => qy[k] === 11);
  ok('one item is sold out (3 of 3) and one almost gone (10 of 11)', soId && lowId && cnt[soId] === 3 && cnt[lowId] === 10 && os.filter(o => o.item === soId).length === 3 && os.filter(o => o.item === lowId).length === 10, JSON.stringify({ qy, cnt }));
  { const G = await fresh(); await G.p.goto(BASE + '#/e/' + T); await G.p.waitForSelector('[data-item]');
    ok('the guest form shows the Sold out and Almost gone strips', await until(async () => await G.p.locator(`.pcard.sold[data-item="${soId}"] .soldstrip`).count() === 1 && await G.p.locator(`.pcard.low[data-item="${lowId}"] .lowtag`).count() === 1, 8000));
    await G.c.close(); }
  ok('orders being engraved or done have someone on them', os.filter(o => o.status !== 'queue').every(o => e.engravers.includes(o.engraver)));
  const q = (await adb.doc(`events/${T}/public/queue`).get()).data()?.ids || [];
  ok('the line holds just the waiting orders', q.length === by('queue'));
  const r2 = run({ COUNT: '5' }); os = await orders(T);
  ok('running it again replaces the old fake orders', r2.status === 0 && os.length === n0 && os.map(o => o.num).sort((a, b) => a - b).join() === Array.from({ length: n0 }, (_, i) => i + 1).join(), os.length);
  const r3 = run({ COUNT: '3', RESET: 'false' }); os = await orders(T);
  ok('with reset off it adds on, numbering after the last', r3.status === 0 && os.length === n0 + 3 && Math.max(...os.map(o => o.num)) === n0 + 3);

  const { c, p } = await fresh(DESK); await mgr(p); await p.waitForSelector('.etile');
  ok('Event setup shows TEST EVENT as a tile marked Test', await p.locator('.etile.etest').count() === 1 && /test/i.test(await p.locator('.etile.etest .testchip').innerText()));
  await p.click('.etile.etest .etop');
  ok('its tile opens its setup with the test tools', await until(() => p.url().endsWith('#/admin/' + T) && p.locator('.testtools').count(), 10000), p.url());
  ok('test tools: no sideways scroll on a desktop', await noHScroll(p), await overflowers(p));
  await p.fill('#t-n', '6'); await p.click('#t-add');
  const before = (await orders(T)).length;
  ok('Add dummy orders puts 6 more in the queue', await until(async () => (await orders(T)).length === before + 6, 8000), (await orders(T)).length);
  const one = await p.locator('#t-item option').nth(1).getAttribute('value');
  await p.selectOption('#t-item', one); await p.fill('#t-n', '3'); await p.click('#t-add');
  ok('picking an item adds orders for just that item', await until(async () => (await orders(T)).length === before + 9, 8000));
  await p.click('[data-open="0"]'); await saved(p); await p.click('#t-add');
  ok('adding orders while it is off says to turn it on first', await until(async () => /Turn TEST EVENT on first/.test(await p.locator('.toast').innerText().catch(() => '')), 5000));
  await p.click('[data-open="1"]'); await saved(p);
  ok('the on/off switch works', (await ev()).open === true);
  await c.close();
});
await step('guests', async () => {
  const G = await fresh(); await G.p.goto(BASE + '#/go');
  ok('the general guest link never sends a guest to TEST EVENT', await until(() => G.p.url().includes('#/e/' + TT), 8000), G.p.url());
  await G.p.goto(BASE + '#/e/' + T); await G.p.waitForSelector('#next');
  ok('its own order link works for testing as a guest', /make it/i.test(await txt(G.p)));
  await G.p.goto(BASE + '#/'); await G.p.waitForSelector('.evpick a');
  ok('staff can pick TEST EVENT to try the board while it is on', await G.p.locator(`.evpick a[href="#/staff/${T}"]`).count() === 1);
  await G.c.close();
});
await step('clear', async () => {
  const { c, p } = await fresh(DESK); await mgr(p, '#/admin/' + T); await p.waitForSelector('#t-clear');
  await p.click('#t-clear'); await p.locator('.crow .btn').filter({ hasText: 'Clear all' }).first().click();
  ok('Clear all orders empties it and resets the line and counts', await until(async () => (await orders(T)).length === 0
    && ((await adb.doc(`events/${T}/public/queue`).get()).data()?.ids || []).length === 0 && (await adb.doc(`events/${T}/public/counter`).get()).data()?.n === 0, 8000),
    JSON.stringify({ n: (await orders(T)).length, q: (await adb.doc(`events/${T}/public/queue`).get()).data(), c: (await adb.doc(`events/${T}/public/counter`).get()).data(), toast: await p.locator('.toast').innerText().catch(() => '') }));
  await p.click('[data-open="0"]'); await saved(p);
  ok('the on/off switch turns it off again', (await ev()).open === false);
  await p.goto(BASE + '#/admin'); await p.waitForSelector('.etile');
  ok('the tile shows it closed', /closed/i.test(await p.locator('.etile.etest .chip').first().innerText()));
  ok('Reuse/copy lists do not offer TEST EVENT as a starting point', !(await p.locator('#n-from option').allInnerTexts()).some(t => /TEST EVENT/.test(t)));
  await c.close();
});
ok('no script errors', errs.filter(e => !/access control checks|Beacon API/.test(e)).length === 0, errs.slice(0, 3).join(' || '));
summary(); await closeAll(); process.exit(0);
