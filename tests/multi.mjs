// Several events at once, with Steph hopping between boards to monitor and help.
import { serve, ctx, page, seed, BASE, TT, PR, PIN, MGR, closeAll, shot, sleep, ok, step, setArea, summary, adb, until, orders, net, ENGINE, phoneOrder, noHScroll } from './lib.mjs';
await serve(); await seed();
const errs = [];
const txt = p => p.locator('#app').innerText().catch(() => '');
const IPAD = { viewport: { width: 1180, height: 820 }, isMobile: false, hasTouch: true, deviceScaleFactor: 1 };
const tag = s => `${s} [${ENGINE}]`;
const getO = async (ev, id) => (await adb.doc(`events/${ev}/orders/${id}`).get()).data();
const live = async ev => (await orders(ev)).filter(o => o.status !== 'removed');
const names = p => p.$$eval('.qc .nm,.now .nm,.rc .nm', a => a.map(e => e.innerText.replace(/^\d+\s*/, '').split('\n')[0].trim()));
const card = (p, name) => p.locator('.qc,.now,.rc').filter({ has: p.locator('.nm', { hasText: new RegExp(`(^|\\d)${name}\\b`) }) });
const onBoard = async (p, ev) => p.url().endsWith('#/board/' + ev) && await p.locator('.lanes').count() === 1;
const header = p => p.locator('.bh .t').innerText({ timeout: 2000 }).catch(() => '');
async function viaEvents(p, ev, who) {
  await p.goto(BASE + '#/'); await p.waitForSelector('.evpick a', { timeout: 20000 });
  await p.click(`.evpick a[href="#/staff/${ev}"]`); await p.waitForSelector('#pin', { timeout: 20000 }); await p.fill('#pin', PIN);
  await p.waitForSelector('[data-nm]', { timeout: 20000 }); await p.click(`[data-nm="${who}"]`); await p.waitForSelector('.lanes', { timeout: 20000 });
  await until(() => header(p).then(h => h.length > 0), 8000);
}
// The way she'd hop in practice: tap the logo (back to Events), pick the other event, PIN, name.
async function hop(p, ev, who) {
  await p.click('.bh .logo'); await p.waitForSelector('.evpick a', { timeout: 20000 });
  await p.click(`.evpick a[href="#/staff/${ev}"]`); await p.waitForSelector('#pin', { timeout: 20000 }); await p.fill('#pin', PIN);
  await p.waitForSelector('[data-nm]', { timeout: 20000 }); await p.click(`[data-nm="${who}"]`); await p.waitForSelector('.lanes', { timeout: 20000 });
  await until(async () => (await header(p)).length > 0, 8000);
}
const evName = { [TT]: 'TikTok x iHeart Dallas', [PR]: 'Principal Event' };
const c0 = await ctx(IPAD); const n0 = await net(c0); const S = await page(c0, errs); // Steph's iPad

setArea(tag('hopping between boards'));
await step('hop', async () => {
  await adb.doc('events/' + PR).update({ engravers: ['Steph', 'Christina'] });
  const t1 = await phoneOrder(TT, 'Tara'), t2 = await phoneOrder(TT, 'Tess');
  const p1 = await phoneOrder(PR, 'Pia'), p2 = await phoneOrder(PR, 'Paul');
  await viaEvents(S, TT, 'Steph');
  ok('TikTok board shows only TikTok orders', await until(async () => (await names(S)).sort().join() === 'Tara,Tess', 8000), (await names(S)).join(','));
  ok('…numbered 01 and 02', await until(async () => (await live(TT)).map(o => o.num).sort().join() === '1,2', 8000));
  await hop(S, PR, 'Steph');
  ok('hop to Principal (logo → Events → PIN → name): board, header and staff columns are Principal\'s', await header(S) === evName[PR] && /christina/i.test(await S.locator('.lanes').innerText()) && !/sydney/i.test(await S.locator('.lanes').innerText()), await header(S));
  ok('…only Principal orders on it, no TikTok cards left over', await until(async () => (await names(S)).sort().join() === 'Paul,Pia', 8000), (await names(S)).join(','));
  ok('…Principal has its own numbers, 01 and 02', await until(async () => (await live(PR)).map(o => o.num).sort().join() === '1,2', 8000), (await live(PR)).map(o => o.num).join(','));
  // Orders arrive at TikTok while she's on Principal, with no other TikTok board open
  const t3 = await phoneOrder(TT, 'Theo'); await sleep(8000);
  ok('nothing from the TikTok board keeps running after she leaves it (new TikTok order not numbered from her iPad)', !(await getO(TT, t3)).num, 'TikTok order was numbered by the board she left: a listener leaked');
  ok('…and the new TikTok order does not appear on the Principal board', !(await names(S)).includes('Theo'));
  await card(S, 'Pia').locator('[data-who="Steph"]').click();
  ok('a move on Principal lands on the Principal order', await until(async () => (await getO(PR, p1)).status === 'progress', 6000));
  ok('…and touches nothing at TikTok', (await live(TT)).every(o => o.status === 'queue'));
  // Straight back to TikTok by its board link (already signed in there on this iPad)
  await S.goto(BASE + '#/board/' + TT); await until(async () => await header(S) === evName[TT], 15000);
  ok('back to TikTok by its board link: opens the board without asking for the PIN again', await onBoard(S, TT) && await header(S) === evName[TT]);
  ok('…shows the order that came in while she was away, now numbered 03', await until(async () => (await names(S)).includes('Theo') && (await getO(TT, t3)).num === 3, 10000), JSON.stringify((await getO(TT, t3)).num));
  ok('…and no Principal cards', !(await names(S)).some(n => /^P/.test(n)), (await names(S)).join(','));
});
setArea(tag('rapid switching'));
await step('rapid', async () => {
  const before = { [TT]: (await live(TT)).length, [PR]: (await live(PR)).length };
  const added = { [TT]: [], [PR]: [] };
  for (let i = 0; i < 10; i++) {
    const ev = i % 2 ? TT : PR;
    S.evaluate(h => { location.hash = h; }, '#/board/' + ev).catch(() => {});
    if (i % 3 === 0) added[ev].push(await phoneOrder(ev, (ev === TT ? 'Tr' : 'Pr') + i));
    await sleep(300 + Math.random() * 500);
  }
  await S.evaluate(h => { location.hash = h; }, '#/board/' + PR);
  await until(async () => await header(S) === evName[PR], 10000); await sleep(4000);
  ok('10 quick switches with orders arriving: ends on the right board (Principal)', await onBoard(S, PR) && await header(S) === evName[PR], S.url());
  const shown = await names(S);
  ok('…showing exactly Principal\'s orders', JSON.stringify(shown.sort()) === JSON.stringify((await live(PR)).map(o => o.name).sort()), JSON.stringify(shown));
  ok('…every Principal order numbered once, no repeats', await until(async () => { const n = (await live(PR)).map(o => o.num); return n.every(Boolean) && new Set(n).size === n.length; }, 10000), (await live(PR)).map(o => o.num).join(','));
  ok('…no lanes or cards drawn twice', await S.locator('.lane:not(.arch)').count() === 4 && await S.locator('.lane.arch').count() === 1 && new Set(shown).size === shown.length, `${await S.locator('.lane').count()} lanes`);
  await S.goto(BASE + '#/board/' + TT); await S.waitForSelector('.lanes');
  ok('…and TikTok\'s orders (including ones that came in mid-switching) are all numbered once', await until(async () => { const n = (await live(TT)).map(o => o.num); return n.every(Boolean) && new Set(n).size === n.length; }, 10000), (await live(TT)).map(o => o.num).join(','));
  ok('…no order changed status during the switching', (await live(PR)).filter(o => o.status !== 'queue').length === 1 && (await live(TT)).every(o => o.status === 'queue'));
});
setArea(tag('two boards in two tabs'));
await step('tabs', async () => {
  const S2 = await page(c0, errs); // second tab on the same iPad
  await S.goto(BASE + '#/board/' + TT); await S.waitForSelector('.lanes');
  await S2.goto(BASE + '#/board/' + PR); await S2.waitForSelector('.lanes', { timeout: 15000 });
  ok('TikTok in one tab and Principal in another, same iPad: both open', await header(S) === evName[TT] && await header(S2) === evName[PR]);
  const n1 = await phoneOrder(TT, 'Tab1'), n2 = await phoneOrder(PR, 'Tab2');
  ok('…new orders show live in both tabs', await until(async () => (await names(S)).includes('Tab1') && (await names(S2)).includes('Tab2'), 10000));
  await card(S, 'Tab1').locator('[data-who="Steph"]').click(); await card(S2, 'Tab2').locator('[data-who="Steph"]').click();
  ok('…moves in both tabs save to the right event', await until(async () => (await getO(TT, n1)).status === 'progress' && (await getO(PR, n2)).status === 'progress', 8000));
  await n0.set('offline'); await sleep(800);
  await card(S, 'Tab1').locator('[data-ready]').click(); await card(S2, 'Tab2').locator('[data-ready]').click();
  ok('…offline: both tabs show their move right away', await until(async () => await S.locator('.lane.ready .rc').filter({ hasText: 'Tab1' }).count() && await S2.locator('.lane.ready .rc').filter({ hasText: 'Tab2' }).count(), 5000));
  await n0.set('good');
  ok('…back online: both offline moves reach their own event', await until(async () => (await getO(TT, n1)).status === 'done' && (await getO(PR, n2)).status === 'done', 30000), `${(await getO(TT, n1)).status} / ${(await getO(PR, n2)).status}`);
  ok('…both tabs say Live again', await until(async () => /^Live/.test((await S.locator('.bh .lv').innerText()).trim()) && /^Live/.test((await S2.locator('.bh .lv').innerText()).trim()), 30000));
  await S2.close();
});
setArea(tag('different name per event'));
await step('names', async () => {
  await hop(S, PR, 'Christina');
  ok('helping at Principal as Christina: her "you" column there is Christina', /christina\s*you/i.test(await S.locator('.lane.staff.mine h2').innerText().catch(() => '')));
  await S.goto(BASE + '#/board/' + TT); await until(async () => await header(S) === evName[TT], 15000);
  ok('…back at TikTok she is still Steph there', /steph\s*you/i.test(await S.locator('.lane.staff.mine h2').innerText().catch(() => '')));
  await S.goto(BASE + '#/board/' + PR); await S.waitForSelector('.lanes');
  const g = await phoneOrder(PR, 'Named'); await until(() => card(S, 'Named').count(), 8000);
  await card(S, 'Named').locator('[data-who="Christina"]').click();
  ok('…a move at Principal is recorded as Christina\'s', await until(async () => (await getO(PR, g)).movedBy === 'Christina', 6000), (await getO(PR, g)).movedBy);
});
setArea(tag('setup and board side by side'));
await step('setup', async () => {
  const M = await page(c0, errs);
  await M.goto(BASE + '#/'); await M.waitForFunction(() => window.__mgr); await M.evaluate(e => window.__mgr(e), MGR);
  await M.goto(BASE + '#/admin/' + PR); await M.reload(); await M.waitForFunction(() => /principal/.test(document.querySelector('.glink .gurl')?.getAttribute('href') || ''), null, { timeout: 20000 });
  await S.goto(BASE + '#/board/' + PR); await S.waitForSelector('.lanes');
  await M.fill('#s-eng', 'Veronica'); await M.click('#addeng');
  ok('adding a staff name in Principal\'s setup (other tab) adds the column on the Principal board live', await until(async () => /veronica/i.test(await S.locator('.lanes').innerText()), 10000));
  const tt = await adb.doc('events/' + TT).get();
  ok('…TikTok\'s staff are untouched', JSON.stringify(tt.data().engravers) === JSON.stringify(['Steph', 'Sydney']), JSON.stringify(tt.data().engravers));
  await M.click('[data-open="0"]'); await until(async () => /All changes saved/.test(await M.locator('#dirty').innerText()), 8000);
  ok('closing Principal while she\'s on its board: she can still finish cards there', await until(async () => { await card(S, 'Named').locator('[data-ready]').click().catch(() => {}); return (await live(PR)).find(o => o.name === 'Named')?.status === 'done'; }, 8000));
  await S.click('.bh .logo'); await S.waitForSelector('.evpick a, h1');
  ok('…Events now lists only TikTok', await until(async () => { const t = await txt(S); return /TikTok/.test(t) && !/Principal/.test(t); }, 8000), (await txt(S)).slice(0, 120));
  await M.click('[data-open="1"]'); await until(async () => /All changes saved/.test(await M.locator('#dirty').innerText()), 8000);
  await M.close();
});
setArea(tag('each event keeps to itself'));
await step('isolation', async () => {
  // a guest at TikTok watching their place while Principal is busy
  const gc = await ctx(); const g = await page(gc, errs);
  await g.goto(BASE + '#/e/' + TT); await g.waitForSelector('#next'); await g.click('#next'); await g.fill('#nm', 'Watcher'); await g.click('#next'); await g.click('#send');
  await g.waitForFunction(() => location.hash.startsWith('#/o/')); const gid = g.url().split('/').pop();
  await S.goto(BASE + '#/board/' + TT); await S.waitForSelector('.lanes');
  const want = async () => { const q = ((await adb.doc(`events/${TT}/public/queue`).get()).data() || {}).ids || []; return q.indexOf(gid) + 1; };
  const pos = async () => { const t = await txt(g); if (/you're\s+next/i.test(t)) return 1; const m = t.match(/(\d+)\s+(?:person|people) in front/); return m ? +m[1] + 1 : null; };
  await until(async () => await pos() === await want(), 10000);
  const p0 = await pos();
  for (let i = 0; i < 4; i++) await phoneOrder(PR, 'Busy' + i);
  await S.goto(BASE + '#/board/' + PR); await S.waitForSelector('.lanes'); await until(() => card(S, 'Busy0').count(), 8000);
  for (const n of ['Busy0', 'Busy1']) await card(S, n).locator('[data-who="Steph"]').click();
  await sleep(4000);
  ok('a TikTok guest\'s place in line is untouched by a rush at Principal', await pos() === p0 && p0 === await want(), `${await pos()} vs ${p0}`);
  // Clear board at Principal, TikTok untouched; Find by code only finds Principal's
  const ttBefore = JSON.stringify((await live(TT)).map(o => o.id + o.status).sort());
  await S.click('#clr'); await S.waitForSelector('dialog.confirm[open]'); await S.click('dialog.confirm [data-ok]');
  ok('Clear board at Principal clears only Principal', await until(async () => (await live(PR)).length === 0, 8000) && JSON.stringify((await live(TT)).map(o => o.id + o.status).sort()) === ttBefore);
  await S.locator('.toast').filter({ hasText: 'Board cleared' }).locator('button').click();
  ok('…Undo brings Principal back', await until(async () => (await live(PR)).length > 0, 8000));
  await S.goto(BASE + '#/board/' + TT); await S.waitForSelector('.lanes');
  const w = await card(S, 'Watcher'); await w.locator('[data-who="Steph"]').click(); await sleep(800); await card(S, 'Watcher').locator('[data-ready]').click();
  await S.click('#openpk'); await S.waitForSelector('#pk[open]');
  const listed = await S.locator('#pkl').innerText();
  ok('Find by code at TikTok lists only TikTok pieces', /Watcher/.test(listed) && !/Named|Busy|Pia/.test(listed), listed.replace(/\n/g, ' | '));
  await S.click('#pkx');
  ok('…and the TikTok guest sees ready', await until(async () => /it's\s+ready/i.test(await txt(g)), 8000));
  await gc.close();
});
setArea(tag('hopping with no Wi-Fi'));
await step('offline-hop', async () => {
  await S.goto(BASE + '#/board/' + TT); await S.waitForSelector('.lanes');
  await n0.set('offline'); await sleep(800);
  await S.evaluate(h => { location.hash = h; }, '#/board/' + PR);
  ok('no Wi-Fi: switching to a board visited before still opens it from the iPad\'s copy', await until(async () => await header(S) === evName[PR] && (await names(S)).length > 0, 10000), (await txt(S)).slice(0, 120));
  const pending = (await live(PR)).find(o => o.status === 'queue');
  if (pending) await card(S, pending.name).locator('[data-who="Steph"]').click();
  await S.evaluate(h => { location.hash = h; }, '#/board/' + TT);
  ok('…and back to TikTok, still offline', await until(async () => await header(S) === evName[TT], 10000));
  await n0.set('good');
  ok('…the move made at Principal while offline saves once Wi-Fi returns (after hopping away)', !pending || await until(async () => (await getO(PR, pending.id)).status === 'progress', 30000), pending ? (await getO(PR, pending.id)).status : '');
  // an event never opened on this iPad, with no Wi-Fi
  await adb.doc('events/third-event').set({ name: 'Third Event', date: '2026-12-02', open: true, engravers: ['Steph'], items: { gold: true }, hidden: {} });
  await adb.doc('events/third-event/private/access').set({ pin: PIN });
  await S.goto(BASE + '#/'); await S.waitForSelector('.evpick a'); await until(async () => /Third Event/.test(await txt(S)), 8000);
  await n0.set('offline'); await sleep(800);
  await S.click('.evpick a[href="#/staff/third-event"]'); await sleep(4000);
  const t = await txt(S);
  ok('no Wi-Fi: opening an event never opened on this iPad explains, instead of hanging', /connect|signal|Wi-Fi|Try again|PIN/i.test(t) && !/^Loading/.test(t.trim()), t.slice(0, 160).replace(/\n/g, ' '));
  if (await S.locator('#pin').count()) { await S.fill('#pin', PIN); await sleep(1500); ok('…and the PIN step says it can\'t sign in with no signal', /no signal|Wi-Fi|Weak signal|Couldn't/i.test(await S.locator('.err').innerText().catch(() => '')), await S.locator('.err').innerText().catch(() => '')); }
  await n0.set('good');
  ok('…and it signs in by itself once Wi-Fi is back', !(await S.locator('#pin').count()) || await until(() => S.locator('[data-nm]').count(), 30000));
});
const realErrs = errs.filter(e => !/Beacon API|Blocked by Web Inspector|Could not reach Cloud Firestore|WebChannelConnection|transport errored|offline|unavailable|ERR_|network|Failed to fetch|Load failed|timedout|connectionreset|internetdisconnected|access control/i.test(e));
ok(tag('no script errors while hopping between events'), realErrs.length === 0, realErrs.slice(0, 5).join(' || '));
summary(); await closeAll(); process.exit(0);
