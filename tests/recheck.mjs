import { serve, ctx, page, seed, BASE, TT, PR, PIN, MGR, closeAll, sleep, ok, step, setArea, summary, adb, until, orders, noHScroll, overflowers, shot } from './lib.mjs';
await serve(); await seed(); const errs = [];
const txt = p => p.locator('#app').innerText();
const IPAD = { viewport: { width: 1180, height: 820 }, isMobile: false, hasTouch: true, deviceScaleFactor: 1 };
const DESK = { viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 };
const fresh = async o => { const c = await ctx(o); return { c, p: await page(c, errs) }; };
const canon = v => JSON.stringify(v, (k, x) => x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(q => [q, x[q]])) : x);
const ev = async id => (await adb.doc('events/' + id).get()).data();
async function place(evId, name) { const { c, p } = await fresh(); await p.goto(BASE + '#/e/' + evId); await p.waitForSelector('#next'); await p.click('#next'); await p.fill('#nm', name); await p.click('#next'); await p.click('#send'); await p.waitForFunction(() => location.hash.startsWith('#/o/')); return { c, p, id: await p.evaluate(() => location.hash.split('/').pop()) }; }
async function signIn(p, e, name) { await p.goto(BASE + '#/'); await p.waitForSelector('.evpick a'); await p.click(`.evpick a[href="#/staff/${e}"]`); await p.waitForSelector('#pin'); await p.fill('#pin', PIN); await p.waitForSelector('[data-nm]'); await p.click(`[data-nm="${name}"]`); await p.waitForSelector('.lanes'); }
setArea('event changes mid-order');
await step('soldout', async () => {
  const { c, p: q } = await fresh();
  await q.goto(BASE + '#/e/' + PR); await q.waitForSelector('#next'); await q.click('#next'); await q.fill('#nm', 'Sold'); await q.click('#next');
  await adb.doc('events/' + PR).update({ 'items.journal': false, 'items.bagtag': true });
  // The open form hears the change on its own; if it hasn't yet, Send catches it.
  let seen = await until(async () => /sold out/i.test(await q.innerText('#err').catch(() => '')), 2500);
  if (!seen && await q.$('#send')) { await q.click('#send'); await sleep(500); seen = /sold out/i.test(await q.innerText('#err').catch(() => '')); }
  ok('item switched off mid-order shows the sold-out message', seen, await txt(q));
  ok('guest is returned to pick another item', await until(async () => /LEATHER BAG TAG/i.test(await txt(q)), 5000), (await txt(q)).slice(0, 200));
  await q.click('#next'); ok('the name carries over after sold out', (await q.inputValue('#nm')) === 'Sold');
  ok('leather bag tag (color dots) step: no sideways scroll', await noHScroll(q), await overflowers(q));
  await q.click('#next'); await q.click('#send'); await q.waitForFunction(() => location.hash.startsWith('#/o/'));
  ok('the replacement order goes through', await until(async () => (await orders(PR)).some(o => o.name === 'Sold' && o.item === 'bagtag'), 5000));
  await adb.doc('events/' + PR).update({ 'items.journal': true, 'items.bagtag': false }); await c.close();
});
setArea('board');
await step('return+numbers', async () => {
  const a = await fresh(IPAD), b = await fresh(IPAD); await signIn(a.p, TT, 'Steph'); await signIn(b.p, TT, 'Sydney');
  const g = await place(TT, 'Ben'); const card = a.p.locator('.qc,.now').filter({ hasText: 'Ben' });
  await until(() => card.count()); await card.locator('[data-who="Steph"]').click(); await until(async () => (await orders(TT))[0].status === 'progress');
  await card.locator('[data-return]').click();
  ok('returned order clears its engraver and start time', await until(async () => { const o = (await orders(TT))[0]; return o.status === 'queue' && o.engraver === null && o.startedAt === null; }, 5000), JSON.stringify((await orders(TT))[0]).slice(0, 300));
  await Promise.all(['E1', 'E2', 'E3', 'E4', 'E5'].map(n => place(TT, n)));
  const fin = await until(async () => { const all = await orders(TT); return all.length === 6 && all.every(o => o.num); }, 30000, 500);
  const all = (await orders(TT)).sort((x, y) => x.createdAt.toMillis() - y.createdAt.toMillis()); const nums = all.map(o => o.num);
  ok('five orders at once with two iPads open: each gets its own number, in arrival order', fin && nums.join() === '1,2,3,4,5,6', nums.join(','));
  await a.c.close(); await b.c.close();
});
setArea('new event');
await step('copy', async () => {
  const { p } = await fresh(DESK);
  await p.goto(BASE + '#/'); await p.waitForFunction(() => window.__mgr); await p.evaluate(e => window.__mgr(e), MGR); await p.goto(BASE + '#/admin'); await p.reload(); await p.waitForSelector('.etile'); await sleep(800);
  await p.click('details.newev summary'); await p.fill('#n-name', 'UAT Copy'); await p.fill('#n-date', '2026-12-21'); await p.selectOption('#n-from', TT); await p.click('#new .btn');
  await p.waitForFunction(() => /uat-copy/.test(document.querySelector('.glink .gurl')?.getAttribute('href') || ''), null, { timeout: 20000 });
  const c = await ev('uat-copy-2026-12-21'), s = await ev(TT);
  ok('copy carries staff, menu, hidden choices, colors, name limit, question order', canon([c.engravers, c.items, c.hidden, c.theme, c.maxChars, c.blockOrder]) === canon([s.engravers, s.items, s.hidden, s.theme, s.maxChars, s.blockOrder]), JSON.stringify([c.engravers, c.items, c.hidden, c.theme, c.maxChars, c.blockOrder]));
  ok('copy carries the branding logo', ((await adb.doc('events/uat-copy-2026-12-21/public/branding').get()).data() || {}).tc?.length > 1000);
  ok('copy carries the PIN', (await adb.doc('events/uat-copy-2026-12-21/private/access').get()).data().pin === PIN);
  ok('copy starts closed with no orders', c.open === false && (await orders('uat-copy-2026-12-21')).length === 0);
  await p.goto(BASE + '#/admin/' + PR); await p.waitForFunction(() => /principal/.test(document.querySelector('.glink .gurl')?.getAttribute('href') || '')); await sleep(500);
  // copying an event with its own photos
  await p.goto(BASE + '#/admin'); await p.waitForFunction(() => document.querySelectorAll('.etile').length >= 2 && !document.getElementById('s-name')); await sleep(800);
  if (!(await p.evaluate(() => document.querySelector('details.newev').open))) await p.click('details.newev summary');
  await p.fill('#n-name', 'UAT Copy2'); await p.fill('#n-date', '2026-12-22'); await p.selectOption('#n-from', PR); await p.click('#new .btn');
  await p.waitForFunction(() => /uat-copy2/.test(document.querySelector('.glink .gurl')?.getAttribute('href') || ''), null, { timeout: 20000 });
  const ph = (await adb.collection('events/uat-copy2-2026-12-22/public').get()).docs.map(d => d.id).sort();
  ok("copy carries the event's own item photos", ph.includes('photo_journal') && ph.includes('photo_gold'), ph.join(','));
});
setArea('default colors');
await step('default', async () => {
  await adb.doc('events/plain').set({ name: 'Plain Event', date: '2026-12-10', open: true, engravers: ['Steph'], items: { bagtag: true }, hidden: {}, pickupNote: 'at the engraving table' });
  const g = await place('plain', 'Default'); await shot(g.p, 'plain-queue');
  await adb.doc('events/plain/orders/' + g.id).update({ status: 'done', engraver: 'Steph', doneAt: new Date(), num: 4 });
  await until(async () => /it's\s+ready/i.test(await txt(g.p)), 8000); await sleep(400); await shot(g.p, 'plain-ready');
  const rb = await g.p.evaluate(() => { const b = document.querySelector('.readyband'), c = b.querySelector('.code'); return [getComputedStyle(b).backgroundColor, getComputedStyle(b.querySelector('h1')).color, getComputedStyle(c).backgroundColor, getComputedStyle(c).color].join(' | '); });
  ok('default Ivelisse colors: ready page is terracotta with white heading and a white code chip', rb === 'rgb(184, 92, 58) | rgb(255, 255, 255) | rgb(255, 255, 255) | rgb(184, 92, 58)', rb);
});
ok('no script errors', errs.length === 0, errs.slice(0, 3).join(' || '));
summary(); await closeAll(); process.exit(0);
