// Poor-signal and edge-case suite. ENGINE=webkit (iPhone Safari engine) or chromium.
import { serve, ctx, page, seed, BASE, TT, PR, PIN, closeAll, shot, sleep, ok, step, setArea, summary, adb, FV, until, orders, net, ENGINE } from './lib.mjs';
await serve(); await seed();
const errs = [];
const txt = p => p.locator('#app').innerText().catch(() => '');
const IPAD = { viewport: { width: 1180, height: 820 }, isMobile: false, hasTouch: true, deviceScaleFactor: 1 };
const tag = s => `${s} [${ENGINE}]`;
const getO = async (ev, id) => (await adb.doc(`events/${ev}/orders/${id}`).get()).data();
const setO = (ev, id, patch) => adb.doc(`events/${ev}/orders/${id}`).update(patch);
const queue = async ev => ((await adb.doc(`events/${ev}/public/queue`).get()).data() || {}).ids || [];
const hashId = p => p.evaluate(() => (location.hash.match(/^#\/o\/[^/]+\/(.+)$/) || [])[1]).catch(() => null);
const SW = ENGINE === 'chromium' ? { serviceWorkers: 'allow' } : {};
// Real devices have the app's offline cache: load once online, then again so the cache holds everything.
async function warm(p, hash) { await p.goto(BASE + hash); await sleep(2500); await p.reload(); await sleep(2000); }
async function device(opts) { const c = await ctx(opts); const n = await net(c); const p = await page(c, errs); return { c, n, p }; }
// Fill the form up to the last step (network should be good while doing this unless the test says otherwise).
async function toReview(p, ev, name, phone) {
  await p.goto(BASE + '#/e/' + ev); await p.waitForSelector('#next', { timeout: 60000 });
  await p.click('#next'); await p.fill('#nm', name); await p.click('#next'); if (phone) await p.fill('#ph', phone);
}
const sendNow = async p => { await p.click('#send'); await p.waitForFunction(() => location.hash.startsWith('#/o/'), null, { timeout: 20000 }); return hashId(p); };
// Board move as the staff would, straight in the database (guest-side tests).
const toStage = (ev, id, s) => setO(ev, id, s === 'progress' ? { status: 'progress', engraver: 'Steph', startedAt: FV.serverTimestamp() } : s === 'done' ? { status: 'done', doneAt: FV.serverTimestamp() } : { status: s });
const READY = /it's\s+ready/i;

// ================= GUEST =================
setArea(tag('guest: slow signal'));
await step('g-slow', async () => {
  const d = await device(); await d.n.set('slow', { ms: 1500 });
  const t0 = Date.now(); await d.p.goto(BASE + '#/e/' + TT);
  const sawFail = { v: false }; const watch = setInterval(async () => { if (/can't\s+connect/i.test(await txt(d.p))) sawFail.v = true; }, 300);
  const loaded = await until(() => d.p.locator('#next').count(), 40000, 200); clearInterval(watch);
  ok('1.5 s per request: order form still opens', loaded, await txt(d.p));
  ok(`1.5 s per request: form opened in ${Math.round((Date.now() - t0) / 1000)} s without flashing "can't connect"`, !sawFail.v);
  await d.p.click('#next'); await d.p.fill('#nm', 'Slow'); await d.p.click('#next');
  const t1 = Date.now(); await d.p.click('#send');
  ok('slow: tapping Send moves to the status page right away', await until(() => d.p.url().includes('#/o/'), 3000), d.p.url());
  const id = await hashId(d.p);
  ok('slow: order reaches the board', await until(() => getO(TT, id), 30000));
  ok(`slow: guest sees their place in line (${Math.round((Date.now() - t1) / 1000)} s)`, await until(async () => /you're\s+next|ahead|in line/i.test(await txt(d.p)), 30000), await txt(d.p));
  const t2 = Date.now(); await toStage(TT, id, 'done');
  const got = await until(async () => READY.test(await txt(d.p)), 45000);
  ok(`slow: ready reaches the guest (${Math.round((Date.now() - t2) / 1000)} s)`, got && Date.now() - t2 < 20000, Math.round((Date.now() - t2) / 1000) + ' s');
  await d.c.close();
});
setArea(tag('guest: very slow signal'));
await step('g-vslow', async () => {
  const d = await device(); await d.n.set('slow', { ms: 6000 });
  await d.p.goto(BASE + '#/e/' + TT);
  const states = new Set(); const watch = setInterval(async () => { const t = await txt(d.p); if (/can't\s+connect/i.test(t)) states.add('fail'); if (/make it/i.test(t)) states.add('form'); }, 400);
  await until(() => d.p.locator('#next').count(), 90000, 400); clearInterval(watch);
  ok('6 s per request: form eventually opens', states.has('form') || await d.p.locator('#next').count(), [...states].join(','));
  ok('6 s per request: no false "can\'t connect" while it is still loading', !states.has('fail'), 'showed "can\'t connect" before the form arrived');
  await d.c.close();
});
setArea(tag('guest: lossy signal'));
await step('g-lossy', async () => {
  const d = await device(); await d.n.set('lossy', { p: 0.35, ms: 400 });
  await d.p.goto(BASE + '#/e/' + TT);
  let tries = 0; const loaded = await until(async () => { if (await d.p.locator('#next').count()) return true; if (await d.p.locator('#retry').count() && tries < 2) { tries++; await d.p.click('#retry').catch(() => {}); } return false; }, 90000, 500);
  ok(`35% of requests dropped: form opens (Try again used ${tries}×)`, loaded);
  if (!(await d.p.locator('#next').count())) return d.c.close();
  await d.p.click('#next'); await d.p.fill('#nm', 'Lossy'); await d.p.click('#next'); const id = await sendNow(d.p);
  ok('lossy: order reaches the board exactly once', await until(async () => (await orders(TT)).filter(o => o.name === 'Lossy').length === 1, 45000), (await orders(TT)).filter(o => o.name === 'Lossy').length);
  ok('lossy: order is in the public line once', await until(async () => (await queue(TT)).filter(x => x === id).length === 1, 30000));
  await toStage(TT, id, 'progress'); await sleep(1500); await toStage(TT, id, 'done');
  ok('lossy: guest ends on "ready"', await until(async () => READY.test(await txt(d.p)), 45000), (await txt(d.p)).slice(0, 120));
  await d.c.close();
});
setArea(tag('guest: dead air'));
await step('g-dead', async () => {
  const d = await device(); await toReview(d.p, TT, 'Dead Air'); const id = await sendNow(d.p);
  await until(() => getO(TT, id), 10000); await until(async () => /you're|ahead/i.test(await txt(d.p)), 10000);
  await d.n.set('dead'); await sleep(1000);
  await toStage(TT, id, 'done');
  await sleep(38000);
  const t = await txt(d.p);
  ok('dead air 38 s: page does not keep claiming "Live" with stale info', !/Live • updates/.test(t) || READY.test(t), t.slice(-160));
  const t0 = Date.now(); await d.n.set('good');
  const got = await until(async () => READY.test(await txt(d.p)), 60000, 300);
  ok(`dead air: ready shows within 15 s of signal coming back (${Math.round((Date.now() - t0) / 1000)} s)`, got && Date.now() - t0 < 15000, got ? Math.round((Date.now() - t0) / 1000) + ' s' : 'never: ' + (await txt(d.p)).slice(0, 160));
  await d.c.close();
});
setArea(tag('guest: flapping signal'));
await step('g-flap', async () => {
  const d = await device(); await toReview(d.p, TT, 'Flappy'); const id = await sendNow(d.p); await until(() => getO(TT, id), 10000);
  let on = true; const flap = setInterval(() => { on = !on; d.n.set(on ? 'good' : 'offline'); }, 3000);
  await sleep(2000); await toStage(TT, id, 'progress'); await sleep(7000); await toStage(TT, id, 'done'); await sleep(7000); await toStage(TT, id, 'picked');
  await sleep(6000); clearInterval(flap); await d.n.set('good');
  ok('signal on/off every 3 s: guest ends on the right state (picked up)', await until(async () => /enjoy it/i.test(await txt(d.p)), 30000), (await txt(d.p)).slice(0, 120));
  await d.c.close();
});
setArea(tag('guest: sent with no signal'));
let lostId = null;
await step('g-offline-submit', async () => {
  const d = await device(); await toReview(d.p, TT, 'NoSignal', '2145550177');
  await d.n.set('offline'); const id = await sendNow(d.p); lostId = id;
  await sleep(2500);
  const t = await txt(d.p);
  ok('no signal: status page shows the order details from the phone', /NoSignal/.test(t), t.slice(0, 200));
  ok('no signal: status page says it is not sent yet (not "your order is safe")', /not sent|waiting for signal|hasn't reached|not received/i.test(t), t.slice(-200));
  await shot(d.p, `sig-offline-${ENGINE}`);
  // guest closes the tab / phone kills Safari before signal returns
  await d.p.close(); const p2 = await page(d.c, errs);
  await d.n.set('good'); await p2.goto(BASE + '#/e/' + TT); await p2.waitForSelector('#next', { timeout: 20000 });
  ok('tab closed before signal returned: order still appears under "your items"', /NoSignal/.test(await txt(p2)));
  await p2.click('.mine a').catch(() => {});
  const reached = await until(() => getO(TT, id), 20000);
  ok('tab closed before signal returned: order still reaches the board', !!reached, 'order was lost');
  ok('…and the guest sees their place in line', reached && await until(async () => /you're\s+next|ahead/i.test(await txt(p2)), 20000), (await txt(p2)).slice(0, 160));
  await d.c.close();
});
await step('g-offline-reload', async () => {
  const d = await device(SW); await warm(d.p, '#/e/' + TT); await toReview(d.p, TT, 'Reloader');
  await d.n.set('offline'); const id = await sendNow(d.p);
  await d.p.reload().catch(() => {}); await sleep(3000);
  const t = await txt(d.p);
  ok('reload with no signal right after Send: page explains, no blank or "event not found"', /Reloader|signal|connect/i.test(t) && !/event not\s+found/i.test(t), t.slice(0, 200));
  await d.n.set('good');
  ok('reload with no signal: order reaches the board once signal returns', await until(() => getO(TT, id), 25000), 'order was lost');
  ok('reload with no signal: page recovers to the live status', await until(async () => /you're\s+next|ahead|in line/i.test(await txt(d.p)), 25000), (await txt(d.p)).slice(0, 160));
  await d.c.close();
});
await step('g-closed-while-offline', async () => {
  const d = await device(); await toReview(d.p, PR, 'TooLate');
  await d.n.set('offline'); const id = await sendNow(d.p);
  await adb.doc('events/' + PR).update({ open: false });
  await d.n.set('good'); await sleep(8000);
  const t = await txt(d.p);
  ok('event closed while the guest had no signal: guest is told the order did not go through', /closed|didn't go through|not sent|ask/i.test(t) && !/Live • updates/.test(t), t.slice(0, 240));
  ok('…and no order was created', !(await getO(PR, id)));
  await adb.doc('events/' + PR).update({ open: true }); await d.c.close();
});
setArea(tag('guest: edge cases'));
await step('g-edge', async () => {
  // signal drops in the middle of the commit: server saves, reply is lost
  const d = await device(); await toReview(d.p, TT, 'LostReply');
  let cut = true; await d.c.route(/127\.0\.0\.1:8080\/.*(commit|Write)/i, async r => { if (cut) { cut = false; const res = await r.fetch().catch(() => null); return r.abort('connectionreset'); } return r.fallback(); });
  const id = await sendNow(d.p); await sleep(6000);
  ok('reply lost after the server saved the order: still exactly one order', (await orders(TT)).filter(o => o.name === 'LostReply').length === 1, (await orders(TT)).filter(o => o.name === 'LostReply').length);
  ok('reply lost: guest page settles on their place in line, no error message', await until(async () => /you're\s+next|ahead|in line/i.test(await txt(d.p)) && !(await d.p.locator('.toast').count()), 20000), (await txt(d.p)).slice(0, 160) + ' | ' + await d.p.locator('.toast').innerText().catch(() => ''));
  await d.c.close();
  // order form left open for a long time, then sent
  const e = await device(); await toReview(e.p, TT, 'Idle');
  await e.n.set('offline'); await sleep(4000); await e.n.set('good'); await sleep(1500);
  const id2 = await sendNow(e.p);
  ok('form left open through a signal drop, then sent: order goes through', await until(() => getO(TT, id2), 15000));
  await e.c.close();
});

// ================= STAFF =================
async function signIn(p, ev, name) { await p.goto(BASE + '#/'); await p.waitForSelector('.evpick a', { timeout: 30000 }); await p.click(`.evpick a[href="#/staff/${ev}"]`); await p.waitForSelector('#pin', { timeout: 30000 }); await p.fill('#pin', PIN); await p.waitForSelector('[data-nm]', { timeout: 30000 }); await p.click(`[data-nm="${name}"]`); await p.waitForSelector('.lanes', { timeout: 30000 }); }
async function guest(ev, name) { const c = await ctx(); const p = await page(c, errs); await toReview(p, ev, name); const id = await sendNow(p); await until(() => getO(ev, id), 10000); return { c, p, id }; }
const card = (p, name) => p.locator('.qc,.now,.rc').filter({ hasText: name });
setArea(tag('staff: sign-in on bad signal'));
await step('s-signin', async () => {
  const d = await device(IPAD); await d.n.set('slow', { ms: 1500 });
  await signIn(d.p, TT, 'Steph');
  ok('1.5 s per request: Events → PIN → name → board works', await d.p.locator('.lanes').count() === 1);
  await d.c.close();
  const e = await device(IPAD); await e.p.goto(BASE + '#/'); await e.p.waitForSelector('.evpick a'); await e.p.click(`.evpick a[href="#/staff/${TT}"]`); await e.p.waitForSelector('#pin');
  await e.n.set('dead'); await e.p.fill('#pin', PIN); await sleep(27000);
  const t = await txt(e.p);
    await e.n.set('good');
  ok('PIN in dead air: tells staff the signal is weak, then lets them try again', /Weak signal|Couldn't reach|no signal/i.test(await e.p.locator('.err').innerText().catch(() => '')), await e.p.locator('.err').innerText().catch(() => ''));
  const t0 = Date.now();
  const got = await until(async () => { if (await e.p.locator('[data-nm]').count()) return true;
    const go = await e.p.locator('#go').innerText().catch(() => ''); if (/Checking/.test(go)) return false;
    if ((await e.p.inputValue('#pin').catch(() => '')).length === 4) await e.p.click('#go').catch(() => {}); else await e.p.fill('#pin', PIN).catch(() => {});
    return false; }, 30000, 1500);
  ok(`…and signs in after one more try once signal returns (${Math.round((Date.now() - t0) / 1000)} s)`, got);
  await e.c.close();
});
setArea(tag('staff: board offline'));
await step('s-offline', async () => {
  const a = await device({ ...IPAD, ...SW }); await warm(a.p, '#/'); await signIn(a.p, TT, 'Steph');
  const g1 = await guest(TT, 'Ana'); const g2 = await guest(TT, 'Ben');
  await until(() => card(a.p, 'Ben').count(), 8000);
  await a.n.set('offline'); await sleep(800);
  await card(a.p, 'Ana').locator('[data-who="Steph"]').click(); await sleep(400);
  await card(a.p, 'Ana').locator('[data-ready]').click().catch(() => {});
  ok('offline: moves show right away on the iPad', await until(() => a.p.locator('.lane.ready .rc').filter({ hasText: 'Ana' }).count(), 4000));
  // iPad app closed / reloaded while still offline
  await a.p.reload().catch(() => {}); await sleep(6000);
  const t = await txt(a.p);
  ok('board reloaded with no Wi-Fi: board still opens (not the PIN or Events page)', await a.p.locator('.lanes').count() === 1, t.slice(0, 160).replace(/\n/g, ' '));
  ok('board reloaded with no Wi-Fi: the offline move is still there', await a.p.locator('.lane.ready .rc').filter({ hasText: 'Ana' }).count() === 1);
  await shot(a.p, `sig-board-offline-reload-${ENGINE}`);
  await a.n.set('good');
  ok('offline moves made before the reload reach the database once Wi-Fi is back', await until(async () => (await getO(TT, g1.id)).status === 'done', 30000), (await getO(TT, g1.id)).status);
  ok('guest sees ready after the iPad reconnects', await until(async () => READY.test(await txt(g1.p)), 20000));
  // Events home with no Wi-Fi after an earlier visit
  await a.n.set('offline'); await a.p.goto(BASE + '#/'); await a.p.reload().catch(() => {}); await sleep(5000);
  const h = await txt(a.p);
  ok('Events home opened with no Wi-Fi: lists the open events from the last visit (not "no event is open")', /TikTok/.test(h), h.slice(0, 160).replace(/\n/g, ' '));
  await a.n.set('good'); await a.c.close(); await g1.c.close(); await g2.c.close();
});
setArea(tag('staff: two iPads, one offline'));
await step('s-two', async () => {
  for (const o of await orders(TT)) await adb.doc(`events/${TT}/orders/${o.id}`).update({ status: 'removed' });
  const a = await device(IPAD), b = await device(IPAD); await signIn(a.p, TT, 'Steph'); await signIn(b.p, TT, 'Sydney');
  const g = await guest(TT, 'Cara'); const g2 = await guest(TT, 'Dev');
  await until(() => card(a.p, 'Dev').count(), 8000); await until(() => card(b.p, 'Dev').count(), 8000);
  await a.n.set('offline'); await sleep(500);
  await card(a.p, 'Cara').locator('[data-who="Steph"]').click();          // A (offline) takes Cara
  await card(b.p, 'Cara').locator('[data-who="Sydney"]').click();         // B (online) also takes Cara
  await sleep(1500); await card(b.p, 'Cara').locator('[data-ready]').click(); await sleep(1500);
  await a.n.set('good'); await sleep(6000);
  const o = await getO(TT, g.id);
  const sa = await card(a.p, 'Cara').count(), sb = await card(b.p, 'Cara').count();
  ok('iPad A offline and iPad B both grab the same piece: both iPads agree afterwards', sa === 1 && sb === 1 && (await a.p.locator('.lanes').innerText()) .includes('Cara'), JSON.stringify({ status: o.status, engraver: o.engraver, sa, sb }));
  ok('…and a piece B already marked ready is not pulled back into progress by A\'s stale move', o.status === 'done', `ended as "${o.status}" with ${o.engraver}: the offline iPad's late move undid "ready"`);
  // new orders while one iPad is offline: numbers stay unique
  await a.n.set('offline'); const gs = []; for (const n of ['E1', 'E2', 'E3']) gs.push(await guest(TT, n));
  await sleep(2000); await a.n.set('good'); await sleep(6000);
  const live = (await orders(TT)).filter(x => x.status !== 'removed'); const nums = live.map(x => x.num);
  ok('orders arriving while one iPad is offline: unique numbers once it reconnects', nums.every(Boolean) && new Set(nums).size === nums.length, nums.join(','));
  ok('public line matches the board after reconnect', JSON.stringify(await queue(TT)) === JSON.stringify(live.filter(x => x.status === 'queue').sort((x, y) => x.createdAt.toMillis() - y.createdAt.toMillis()).map(x => x.id)), JSON.stringify(await queue(TT)));
  for (const x of [a, b, g, g2, ...gs]) await x.c.close();
});
setArea(tag('staff: dead air and slow'));
await step('s-dead', async () => {
  const a = await device(IPAD); await signIn(a.p, TT, 'Steph');
  await a.n.set('dead'); await sleep(38000);
  const lv = await a.p.locator('.bh .lv').innerText().catch(() => '');
  ok('board in dead air for 38 s: header stops saying "Live"', !/^Live$/.test(lv.trim()), lv);
  const g = await guest(TT, 'Quiet');
  await a.n.set('good');
  ok('board picks up an order placed during dead air within 15 s of signal returning', await until(() => card(a.p, 'Quiet').count(), 15000));
  await a.n.set('slow', { ms: 2000 });
  await card(a.p, 'Quiet').locator('[data-who="Steph"]').click();
  ok('2 s per request: move shows instantly with "Saving…"', await until(async () => await a.p.locator('.lane.staff .now').filter({ hasText: 'Quiet' }).count() && /Saving/.test(await card(a.p, 'Quiet').innerText()), 3000), await card(a.p, 'Quiet').innerText().catch(() => ''));
  ok('2 s per request: "Saving…" clears once saved', await until(async () => !/Saving/.test(await card(a.p, 'Quiet').innerText()), 20000));
  await a.c.close(); await g.c.close();
});

const realErrs = errs.filter(e => !/Beacon API|Blocked by Web Inspector|Could not reach Cloud Firestore|WebChannelConnection|transport errored|offline|unavailable|ERR_|network|Failed to fetch|Load failed|timedout|connectionreset|internetdisconnected|access control checks|due to access control/i.test(e));
ok(tag('no script errors during poor-signal tests'), realErrs.length === 0, realErrs.slice(0, 6).join(' || '));
summary(); await closeAll(); process.exit(0);
