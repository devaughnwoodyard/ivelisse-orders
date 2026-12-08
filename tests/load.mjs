// Load and contention: simultaneous orders, simultaneous moves, two people on the same card with different signal.
import { serve, ctx, page, seed, BASE, TT, PIN, closeAll, sleep, ok, step, setArea, summary, adb, until, orders, net, ENGINE, phoneOrder } from './lib.mjs';
await serve(); await seed();
const errs = [];
const txt = p => p.locator('#app').innerText().catch(() => '');
const IPAD = { viewport: { width: 1180, height: 820 }, isMobile: false, hasTouch: true, deviceScaleFactor: 1 };
const tag = s => `${s} [${ENGINE}]`;
const getO = async id => (await adb.doc(`events/${TT}/orders/${id}`).get()).data();
const queue = async () => ((await adb.doc(`events/${TT}/public/queue`).get()).data() || {}).ids || [];
const live = async () => (await orders(TT)).filter(o => o.status !== 'removed');
const card = (p, name) => p.locator('.qc,.now,.rc').filter({ has: p.locator('.nm', { hasText: new RegExp(`(^|\\d)${name}\\b`) }) });
async function clearAll() { for (const o of await orders(TT)) await adb.doc(`events/${TT}/orders/${o.id}`).update({ status: 'removed' }); await adb.doc(`events/${TT}/public/queue`).set({ ids: [] }); await adb.doc(`events/${TT}/public/counter`).set({ n: 0 }); }
async function iPad(name, opts = {}) { const c = await ctx({ ...IPAD, ...opts }); const n = await net(c); const p = await page(c, errs);
  await p.goto(BASE + '#/'); await p.waitForSelector('.evpick a'); await p.click(`.evpick a[href="#/staff/${TT}"]`); await p.waitForSelector('#pin'); await p.fill('#pin', PIN);
  await p.waitForSelector('[data-nm]'); await p.click(`[data-nm="${name}"]`); await p.waitForSelector('.lanes'); return { c, n, p }; }
// Guests filled in up to the last step, ready to tap Send together.
async function guests(names) { return Promise.all(names.map(async nm => { const c = await ctx(); const p = await page(c, errs);
  await p.goto(BASE + '#/e/' + TT); await p.waitForSelector('#next', { timeout: 30000 }); await p.click('#next'); await p.fill('#nm', nm); await p.click('#next'); return { c, p, nm }; })); }
const sendAll = gs => Promise.all(gs.map(async g => { await g.p.click('#send'); await g.p.waitForFunction(() => location.hash.startsWith('#/o/'), null, { timeout: 20000 }); g.id = g.p.url().split('/').pop(); }));
const posOf = async g => { const t = await txt(g.p); if (/you're\s+next/i.test(t)) return 1; const m = t.match(/(\d+)\s+(?:person|people) in front/); return m ? +m[1] + 1 : null; };

await adb.doc('events/' + TT).update({ engravers: ['Steph', 'Sydney', 'Veronica'] });
const A = await iPad('Steph'), B = await iPad('Sydney'), C = await iPad('Veronica');
const boards = [A, B, C];
const boardsAgree = async () => { const snap = async b => JSON.stringify(await b.p.$$eval('.lane', ls => ls.map(l => [...l.querySelectorAll('.qc .nm,.now .nm,.rc .nm')].map(x => x.innerText.replace(/^\d+\s*/, '').split('\n')[0].trim()).sort()))); const s = await Promise.all(boards.map(snap)); return s.every(x => x === s[0]) ? s[0] : false; };

setArea(tag('load: orders at the same moment'));
await step('burst5', async () => {
  const gs = await guests(['Ava', 'Ben', 'Cy', 'Dee', 'Eli']);
  const t0 = Date.now(); await sendAll(gs);
  ok('5 guests tap Send at the same moment: all 5 orders saved', await until(async () => (await live()).length === 5, 15000), (await live()).length);
  ok(`…all 5 on every iPad (${Math.round((Date.now() - t0) / 100) / 10} s)`, await until(async () => (await Promise.all(boards.map(b => b.p.locator('.lane.q .qc').count()))).every(n => n === 5), 15000));
  const os = await live(); const nums = os.map(o => o.num).sort((a, b) => a - b);
  ok('…numbered 01–05 with no repeats', await until(async () => (await live()).map(o => o.num).sort((a, b) => a - b).join() === '1,2,3,4,5', 15000), nums.join(','));
  const q = await queue();
  ok('…all 5 in the public line, once each, in arrival order', q.length === 5 && new Set(q).size === 5 && q.join() === (await live()).sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis()).map(o => o.id).join(), JSON.stringify(q));
  const pos = await until(async () => { const p = await Promise.all(gs.map(posOf)); return p.every(Boolean) && p; }, 15000);
  ok('…each guest sees a different place in line, 1 to 5', pos && [...pos].sort().join() === '1,2,3,4,5', JSON.stringify(pos));
  for (const g of gs) await g.c.close();
});
setArea(tag('load: big rush'));
await step('burst20', async () => {
  await clearAll(); await sleep(1500);
  // 4 guests in real browsers (to watch their place in line) + 16 phones, all sending in the same second
  const gs = await guests(['Rush01', 'Rush02', 'Rush03', 'Rush04']);
  const t0 = Date.now();
  const phoneIds = await Promise.all([sendAll(gs), ...Array.from({ length: 16 }, (_, i) => phoneOrder(TT, 'Rush' + String(i + 5).padStart(2, '0')))]).then(r => r.slice(1));
  const all = await until(async () => (await live()).length === 20, 30000, 300);
  ok(`20 orders in the same second: all 20 saved (${Math.round((Date.now() - t0) / 100) / 10} s)`, all, (await live()).length);
  ok('…all 20 on all three iPads', await until(async () => (await Promise.all(boards.map(b => b.p.locator('.lane.q .qc').count()))).every(n => n === 20), 20000), JSON.stringify(await Promise.all(boards.map(b => b.p.locator('.lane.q .qc').count()))));
  ok('…numbered 01–20 in arrival order, no repeats or gaps', await until(async () => { const l = (await live()).sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis()); return l.map(o => o.num).join() === Array.from({ length: 20 }, (_, i) => i + 1).join(); }, 20000), (await live()).sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis()).map(o => o.num).join(','));
  ok('…public line holds all 20 once, in arrival order', await until(async () => { const q = await queue(); const want = (await live()).sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis()).map(o => o.id); return q.join() === want.join(); }, 15000), (await queue()).length);
  const posWant = async g => (await queue()).indexOf(g.id) + 1;
  ok('…the 4 watching guests each see their true place in line', await until(async () => { for (const g of gs) if (await posOf(g) !== await posWant(g)) return false; return true; }, 15000), JSON.stringify(await Promise.all(gs.map(async g => [await posOf(g), await posWant(g)]))));
  // three staff pull from the queue at the same moment, 4 rounds
  let bumped = 0; const taps = [];
  for (let r = 0; r < 4; r++) {
    await Promise.all(boards.map(async (b, i) => { const who = ['Steph', 'Sydney', 'Veronica'][i]; const c = b.p.locator('.lane.q .qc').nth(i); taps.push(await c.locator('.nm').innerText().catch(() => '?')); await c.locator(`[data-who="${who}"]`).click().catch(() => {}); }));
    await sleep(900);
    for (const b of boards) if (/Someone else moved/.test(await b.p.locator('.toast').innerText().catch(() => ''))) { bumped++; await b.p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove())); }
  }
  const dupTaps = taps.length - new Set(taps.map(t => t.replace(/^\d+/, ''))).size;
  const took = await until(async () => { const n = (await live()).filter(o => o.status === 'progress').length; return n === 12 - dupTaps && n; }, 15000);
  ok(`3 staff taking cards at the same time, 4 rounds: every tap on a different card landed (${12 - dupTaps} of 12; ${dupTaps} double-tapped cards)`, !!took, `${(await live()).filter(o => o.status === 'progress').length} in progress`);
  ok(`…each double-tapped card went to one person and the other was told (${bumped} told)`, bumped === dupTaps, `${bumped} told, ${dupTaps} doubles`);
  const inProg = (await live()).filter(o => o.status === 'progress').length;
  ok('…all three iPads show the same board', !!(await until(boardsAgree, 10000)));
  ok('…public line is the rest, in order', await until(async () => { const q = await queue(); const want = (await live()).filter(o => o.status === 'queue').sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis()).map(o => o.id); return q.join() === want.join(); }, 10000));
  ok('…watching guests see the right new place or who is customizing', await until(async () => { for (const g of gs) { const o = (await live()).find(x => x.id === g.id); const t = await txt(g.p); if (o.status === 'queue' ? await posOf(g) !== await posWant(g) : !new RegExp(`${o.engraver} is\\s+customizing`, 'i').test(t)) return false; } return true; }, 15000));
  await Promise.all(boards.map(async b => { for (let i = 0; i < 6; i++) { const r = b.p.locator('.lane.staff.mine [data-ready]').first(); if (!(await r.count())) break; await r.click().catch(() => {}); await sleep(200); } }));
  ok('everyone marking their pieces ready at once: all of them ready', await until(async () => (await live()).filter(o => o.status === 'done').length === inProg, 15000), (await live()).filter(o => o.status === 'done').length + ' of ' + inProg);
  ok('…watching guests whose piece was made see "it\'s ready"', await until(async () => { for (const g of gs) { const o = (await live()).find(x => x.id === g.id); if (o.status === 'done' && !/it's\s+ready/i.test(await txt(g.p))) return false; } return true; }, 15000));
  for (const g of gs) await g.c.close();
});
setArea(tag('contention: same card'));
await step('same-card', async () => {
  await clearAll(); await sleep(1500);
  const [g] = await guests(['Solo']); await sendAll([g]); await until(() => card(A.p, 'Solo').count(), 10000); await until(() => card(B.p, 'Solo').count(), 10000);
  // both online, same instant
  await Promise.all([card(A.p, 'Solo').locator('[data-who="Steph"]').click(), card(B.p, 'Solo').locator('[data-who="Sydney"]').click().catch(() => {})]);
  await sleep(2500);
  const o = await getO(g.id);
  ok('two staff tap the same card at the same instant: one of them gets it', o.status === 'progress' && ['Steph', 'Sydney'].includes(o.engraver), JSON.stringify({ s: o.status, e: o.engraver }));
  ok('…every iPad shows it in that person\'s column', !!(await until(boardsAgree, 8000)));
  ok('…guest sees one name customizing', new RegExp(`${o.engraver} is\\s+customizing`, 'i').test(await txt(g.p)) || await until(async () => new RegExp(`${o.engraver} is\\s+customizing`, 'i').test(await txt(g.p)), 6000));
  // A on slow signal taps first, B on good signal taps a moment later
  await card(o.engraver === 'Steph' ? A.p : B.p, 'Solo').locator('[data-return]').click(); await until(async () => (await getO(g.id)).status === 'queue', 8000); await sleep(1200);
  await A.n.set('slow', { ms: 3000 });
  await card(A.p, 'Solo').locator('[data-who="Steph"]').click(); await sleep(400);
  await card(B.p, 'Solo').locator('[data-who="Sydney"]').click();
  await sleep(8000); await A.n.set('good'); await sleep(2000);
  const o2 = await getO(g.id);
  ok('weak-signal iPad taps first, strong-signal iPad a moment later: the card ends with one owner', o2.status === 'progress' && ['Steph', 'Sydney'].includes(o2.engraver), JSON.stringify({ s: o2.status, e: o2.engraver }));
  ok('…both iPads agree on who has it', !!(await until(boardsAgree, 10000)), JSON.stringify(await Promise.all([A, B].map(b => b.p.locator('.lane.staff').filter({ hasText: 'Solo' }).locator('h2').innerText().catch(() => '')))));
  const toastA = await A.p.locator('.toast').innerText().catch(() => '');
  if (o2.engraver === 'Sydney') ok('…the weak-signal iPad is told someone else moved it first', /Someone else moved/.test(toastA) || await until(async () => /Someone else moved/.test(await A.p.locator('.toast').innerText().catch(() => '')), 4000), toastA);
  // A offline marks ready; B (online) sends it back to the queue meanwhile; A reconnects
  const holder = o2.engraver === 'Steph' ? A : B; if (holder !== A) { await card(B.p, 'Solo').locator('[data-return]').click(); await sleep(1500); await card(A.p, 'Solo').locator('[data-who="Steph"]').click(); await until(async () => (await getO(g.id)).engraver === 'Steph', 8000); await sleep(1500); }
  await A.n.set('offline'); await sleep(600);
  await card(A.p, 'Solo').locator('[data-ready]').click();
  await card(B.p, 'Solo').locator('[data-return]').click(); await until(async () => (await getO(g.id)).status === 'queue', 8000);
  await A.n.set('good'); await sleep(8000);
  const o3 = await getO(g.id);
  ok('offline iPad marks ready while another iPad sends it back to the queue: the newer move (queue) stands', o3.status === 'queue', `ended "${o3.status}"`);
  ok('…the offline iPad snaps back to the real state after reconnecting', await until(async () => await A.p.locator('.lane.q .qc').filter({ hasText: 'Solo' }).count() === 1, 10000));
  ok('…and is told why', await until(async () => /Someone else moved/.test(await A.p.locator('.toast').innerText().catch(() => '')), 3000) || /Someone else moved/.test(await A.p.locator('.toast').innerText().catch(() => '')), await A.p.locator('.toast').innerText().catch(() => 'no message'));
  ok('…the guest page settles on "in line"', await until(async () => /you're\s+next|in line/i.test(await txt(g.p)), 10000), (await txt(g.p)).slice(0, 120));
  // quick chain by one person on a lossy connection
  await A.n.set('lossy', { p: 0.3, ms: 500 });
  await card(A.p, 'Solo').locator('[data-who="Steph"]').click(); await sleep(300);
  await card(A.p, 'Solo').locator('[data-ready]').click(); await sleep(300);
  await card(A.p, 'Solo').locator('[data-picked]').click();
  await sleep(10000); await A.n.set('good');
  ok('one person taps assign → ready → picked up in a second on lossy signal: ends picked up', await until(async () => (await getO(g.id)).status === 'picked', 20000), (await getO(g.id)).status);
  ok('…with no "someone else moved it" false alarm', !/Someone else moved/.test(await A.p.locator('.toast').innerText().catch(() => '')));
  await g.c.close();
});
setArea(tag('contention: clear board vs moves'));
await step('clear-race', async () => {
  await clearAll(); await sleep(1500);
  const gs = await guests(['K1', 'K2', 'K3', 'K4']); await sendAll(gs); await until(async () => (await Promise.all([A, B].map(b => b.p.locator('.qc').count()))).every(n => n === 4), 10000);
  await A.p.click('#clr'); await A.p.waitForSelector('dialog.confirm[open]');
  await Promise.all([A.p.click('dialog.confirm [data-ok]'), card(B.p, 'K2').locator('[data-who="Sydney"]').click().catch(() => {})]);
  await sleep(1500); const toastsA = await A.p.locator('.toast').innerText().catch(() => 'none'), toastsB = await B.p.locator('.toast').innerText().catch(() => 'none');
  await sleep(2500);
  const os = (await orders(TT)).filter(o => gs.some(g => g.id === o.id));
  ok('Clear board on one iPad while another assigns a card: every iPad ends the same', !!(await until(boardsAgree, 10000)), JSON.stringify(os.map(o => o.name + ':' + o.status)));
  await A.p.locator('.toast').filter({ hasText: 'Board cleared' }).locator('button').click().catch(() => {}); await sleep(4000);
  const os2 = (await orders(TT)).filter(o => gs.some(g => g.id === o.id));
  ok('…Undo brings every card back', os2.every(o => o.status !== 'removed'), JSON.stringify(os2.map(o => o.name + ':' + o.status)) + ` | A toast: ${toastsA} | B toast: ${toastsB}`);
  for (const g of gs) await g.c.close();
});
const realErrs = errs.filter(e => !/Beacon API|Blocked by Web Inspector|Could not reach Cloud Firestore|WebChannelConnection|transport errored|offline|unavailable|ERR_|network|Failed to fetch|Load failed|timedout|connectionreset|internetdisconnected|access control/i.test(e));
ok(tag('no script errors under load'), realErrs.length === 0, realErrs.slice(0, 5).join(' || '));
summary(); await closeAll(); process.exit(0);
