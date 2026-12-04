// TEST EVENT: made from Event setup, dummy orders, clear, on/off, and kept away from guests.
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
  const { c, p } = await fresh(DESK); await mgr(p);
  await p.waitForSelector('#testev');
  ok('Event setup shows the TEST EVENT card, not made yet', /TEST EVENT/.test(await txt(p)) && /Not made yet/i.test(await txt(p)));
  ok('the test event is not among the real event tiles', !(await p.locator('.etile').allInnerTexts()).some(t => /TEST EVENT/.test(t)));
  await p.click('#testev');
  ok('Make TEST EVENT opens its setup', await until(() => p.url().endsWith('#/admin/' + T) && p.locator('.testtools').count(), 10000), p.url());
  const e = await ev();
  ok('it copies the latest real event (menu, staff) and starts off', e && e.test === true && e.name === 'TEST EVENT' && e.open === false && (e.engravers || []).length > 0, JSON.stringify(e).slice(0, 200));
  ok('it has a PIN', !!(await adb.doc(`events/${T}/private/access`).get()).data()?.pin);
  ok('test tools: no sideways scroll on a desktop', await noHScroll(p), await overflowers(p));
  await p.click('#t-add'); ok('adding orders while it is off says to turn it on first', await until(async () => /Turn TEST EVENT on first/.test(await p.locator('.toast').innerText().catch(() => '')), 5000));
  await p.click('[data-open="1"]'); await saved(p);
  ok('the on/off switch turns it on', (await ev()).open === true);
  await p.fill('#t-n', '6'); await p.click('#t-add');
  ok('Add dummy orders puts 6 orders in the queue', await until(async () => (await orders(T)).length === 6, 8000), (await orders(T)).length);
  const os = await orders(T);
  ok('dummy orders are marked demo and have no phone (never text)', os.every(o => o.demo === true && !o.phone && o.status === 'queue'));
  const q = (await adb.doc(`events/${T}/public/queue`).get()).data()?.ids || [];
  ok('they are in the public line in order', q.length === 6 && os.every(o => q.includes(o.id)));
  const one = await p.locator('#t-item option').nth(1).getAttribute('value');
  await p.selectOption('#t-item', one); await p.fill('#t-n', '3'); await p.click('#t-add');
  ok('picking an item adds orders for just that item', await until(async () => (await orders(T)).filter(o => o.item === one).length >= 3 && (await orders(T)).length === 9, 8000));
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
  await p.goto(BASE + '#/admin'); await p.waitForSelector('#testev');
  ok('the card now says Open TEST EVENT and Off', /Open TEST EVENT/i.test(await p.locator('#testev').innerText()) && /^off$/i.test((await p.locator('.testev .chip').innerText()).trim()));
  ok('Reuse/copy lists do not offer TEST EVENT as a starting point', !(await p.locator('#n-from option').allInnerTexts()).some(t => /TEST EVENT/.test(t)));
  await c.close();
});
ok('no script errors', errs.filter(e => !/access control checks|Beacon API/.test(e)).length === 0, errs.slice(0, 3).join(' || '));
summary(); await closeAll(); process.exit(0);
