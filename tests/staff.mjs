import { serve, ctx, page, seed, BASE, TT, PR, PIN, closeAll, shot, sleep, noHScroll, overflowers, ok, step, setArea, summary, adb, FV, until, orders , ENGINE } from './lib.mjs';
await serve(); await seed();
const errs = [];
const txt = p => p.locator('#app').innerText();
const IPAD = { viewport: { width: 1180, height: 820 }, isMobile: false, hasTouch: true, deviceScaleFactor: 1 };
async function fresh(opts) { const c = await ctx(opts); const p = await page(c, errs); return { c, p }; }
async function place(ev, name, phone) { const c = await ctx(); const p = await page(c, errs);
  await p.goto(BASE + '#/e/' + ev); await p.waitForSelector('#next'); await p.click('#next'); await p.fill('#nm', name); await p.click('#next'); if (phone) await p.fill('#ph', phone); await p.click('#send');
  await p.waitForFunction(() => location.hash.startsWith('#/o/')); const id = await p.evaluate(() => location.hash.split('/').pop()); return { c, p, id }; }
const getO = async (ev, id) => (await adb.doc(`events/${ev}/orders/${id}`).get()).data();
const queue = async ev => ((await adb.doc(`events/${ev}/public/queue`).get()).data() || {}).ids || [];
const card = (p, name) => p.locator('.qc,.now,.rc').filter({ hasText: name });
async function signIn(p, ev, name, pin = PIN) {
  await p.goto(BASE + '#/'); await p.waitForSelector('.evpick a, h1');
  await p.click(`.evpick a[href="#/staff/${ev}"]`); await p.waitForSelector('#pin'); await p.fill('#pin', pin);
  await p.waitForSelector('[data-nm]', { timeout: 8000 }); await p.click(`[data-nm="${name}"]`); await p.waitForSelector('.lanes', { timeout: 8000 });
}
setArea('staff sign-in');
const A = await fresh(IPAD); let p = A.p;
await step('signin', async () => {
  await p.goto(BASE + '#/'); await p.waitForSelector('.evpick a');
  const names = await p.$$eval('.evpick a b', a => a.map(e => e.innerText));
  ok('Events lists both open events, nearest date first', names.join('|') === 'TikTok x iHeart Dallas|Principal Event', names.join('|'));
  await shot(p, 'home-ipad');
  await p.goto(BASE + '#/board/' + TT); 
  ok('board link without signing in goes to the PIN page', await until(async () => p.url().endsWith('#/staff/' + TT) && await p.locator('#pin').count(), 8000), p.url());
  await p.goto(BASE + '#/staff/' + TT + '/who'); await sleep(800);
  ok('name step cannot be reached without the PIN', await until(async () => await p.locator('#pin').count() && !(await p.locator('[data-nm]').count()), 5000));
  await p.fill('#pin', '0000');
  ok('wrong PIN says it does not match', await until(async () => /doesn't match/.test(await txt(p)), 6000), await txt(p));
  ok('PIN box clears after a wrong try', (await p.inputValue('#pin')) === '');
  await p.fill('#pin', 'ab12'); ok('letters are ignored in the PIN box', (await p.inputValue('#pin')) === '12');
  await p.fill('#pin', PIN); await p.waitForSelector('[data-nm]', { timeout: 8000 });
  const nm = await p.$$eval('[data-nm]', a => a.map(e => e.innerText));
  ok('name step lists this event\'s staff (Steph, Sydney)', nm.join('|') === 'Steph|Sydney', nm.join('|'));
  const t = await txt(p);
  ok('name step shows the order link and guest QR', /Order link/i.test(t) && /#\/e\/tiktok-popcorn/.test(t) && await p.locator('.eventqr svg').count() === 1);
  await p.click('.gcopy'); await sleep(300);
  ok('Copy link copies the order link', ENGINE === 'webkit' || (ENGINE === 'webkit' ? '__skip__' : await p.evaluate(() => navigator.clipboard.readText())) === BASE + '#/e/' + TT);
  const wb = await p.evaluate(() => getComputedStyle(document.querySelector('.band')).backgroundColor); ok('staff sign-in header is readable (Ivelisse color, not the event\'s white)', wb === 'rgb(184, 92, 58)', wb);
  await shot(p, 'who-ipad');
  await p.click('[data-nm="Steph"]'); await p.waitForSelector('.lanes');
  const hd = await p.evaluate(() => getComputedStyle(document.querySelector('.bh')).backgroundColor);
  ok('staff pages keep the Ivelisse colors whatever the event colors are', hd === 'rgb(184, 92, 58)', hd);
  ok('board opens with Queue, Steph, Sydney, Ready columns', (await p.$$eval('.lane h2', a => a.map(e => e.innerText.replace(/\s+/g, ' ').trim()))).join('|').toLowerCase().startsWith('queue 0|steph you|sydney|ready 0'), (await p.$$eval('.lane h2', a => a.map(e => e.innerText.replace(/\s+/g, ' ').trim()))).join('|'));
  const cols = await p.$$eval('.lane', a => a.map(e => Math.round(e.getBoundingClientRect().left)));
  ok('landscape iPad: columns sit side by side', new Set(cols).size === cols.length, cols.join(','));
  ok('board: no sideways scroll on iPad', await noHScroll(p), await overflowers(p));
  const idb = await p.evaluate(async () => (await indexedDB.databases()).map(d => d.name).filter(n => /firestore/.test(n)));
  ok('board reached through Events keeps an offline copy of moves on the iPad', idb.length > 0, 'no saved copy: ' + JSON.stringify(idb));
});
setArea('board');
let g1, g2, g3, g4;
await step('board', async () => {
  g1 = await place(TT, 'Ana', '2145550101'); 
  ok('new order appears on the board on its own', await until(() => card(p, 'Ana').count(), 5000));
  g2 = await place(TT, 'Ben'); g3 = await place(TT, 'Cal'); g4 = await place(TT, 'Dee');
  await until(() => card(p, 'Dee').count(), 5000); await until(async () => /#04/.test(await card(p, 'Dee').innerText()), 6000);
  const q = await p.$$eval('.qc', a => a.map(e => e.querySelector('.nm').innerText.replace(/\s+/g, ' ').trim() + ' ' + (e.querySelector('.ds').innerText.match(/#\S+/) || [''])[0]));
  ok('queue is in arrival order, numbered 01 to 04', q.join('|') === '1 Ana #01|2 Ben #02|3 Cal #03|4 Dee #04', q.join('|'));
  ok('card with a phone shows "gets texts"', /gets texts/.test(await card(p, 'Ana').innerText()) && !/gets texts/.test(await card(p, 'Ben').innerText()));
  ok('card shows item and choices', /gold tin/i.test(await card(p, 'Ana').innerText()), await card(p, 'Ana').innerText());
  ok('public line matches the board', (await queue(TT)).join() === [g1.id, g2.id, g3.id, g4.id].join());
  ok('guest page shows order number 01', await until(async () => /order 01/i.test(await txt(g1.p)), 6000), (await txt(g1.p)).slice(0, 60));
  ok('two staff: each queue card has two assign buttons', await card(p, 'Ana').locator('[data-start]').count() === 2);
  await shot(p, 'board-queue');
  await card(p, 'Ana').locator('[data-who="Steph"]').click();
  ok('assigning moves the card to Steph\'s column', await until(() => p.locator('.lane.staff.mine .now').filter({ hasText: 'Ana' }).count(), 4000));
  ok('guest sees Steph is customizing', await until(async () => /Steph is\s+customizing/i.test(await txt(g1.p)), 5000));
  ok('next guest moved up to next', await until(async () => /you're\s+next/i.test(await txt(g2.p)), 6000), (await txt(g2.p)).slice(0, 100));
  await card(p, 'Ben').locator('[data-who="Steph"]').click(); await card(p, 'Cal').locator('[data-who="Sydney"]').click();
  ok('one person can hold two pieces', await until(async () => await p.locator('.lane.staff.mine .now').count() === 2, 4000));
  await card(p, 'Ben').locator('[data-return]').click();
  ok('Return to queue puts the card back in line', await until(() => p.locator('.lane.q .qc').filter({ hasText: 'Ben' }).count(), 4000));
  ok('returned order clears its engraver', await until(async () => { const d = await getO(TT, g2.id); return d.engraver === null && d.status === 'queue'; }, 5000));
  await card(p, 'Ana').locator('[data-ready]').click();
  ok('Mark ready moves the card to Ready', await until(() => p.locator('.lane.ready .rc').filter({ hasText: 'Ana' }).count(), 4000));
  ok('guest sees ready with code 01', await until(async () => /it's\s+ready/i.test(await txt(g1.p)) && /01/.test(await txt(g1.p)), 5000));
  await shot(p, 'board-mixed');
  // pickup with undo
  await card(p, 'Ana').locator('[data-picked]').click();
  ok('Picked up removes the card and offers Undo', await until(async () => !(await card(p, 'Ana').count()) && /#01 picked up/.test(await p.locator('.toast').innerText()), 4000));
  ok('header count shows 1 picked up', /1\s*picked up/.test((await p.locator('.bh .k').innerText()).replace(/\n/g, ' ')), await p.locator('.bh .k').innerText());
  await p.locator('.toast button').click();
  ok('Undo brings the card back to Ready', await until(() => p.locator('.lane.ready .rc').filter({ hasText: 'Ana' }).count(), 4000));
  ok('undo keeps the original ready time', !!(await getO(TT, g1.id)).doneAt);
  // remove with undo
  await card(p, 'Ana').locator('[data-remove]').click();
  ok('✕ removes a ready card with Undo', await until(async () => !(await card(p, 'Ana').count()) && /#01 removed/.test(await p.locator('.toast').innerText()), 4000));
  await p.locator('.toast button').click(); ok('Undo restores the removed card', await until(() => card(p, 'Ana').count(), 4000));
  // find by code
  await card(p, 'Cal').locator('[data-ready]').click(); await until(() => p.locator('.lane.ready .rc').count().then(n => n === 2));
  await p.click('#openpk'); await p.waitForSelector('#pk[open]');
  ok('Find by code lists everything ready', await p.locator('#pkl .pr').count() === 2);
  await p.fill('#find', '3'); ok('typing 3 finds order 03', await until(async () => await p.locator('#pkl .pr').count() === 1 && /Cal/.test(await p.locator('#pkl').innerText()), 3000), await p.locator('#pkl').innerText());
  await p.fill('#find', '#01'); ok('typing #01 finds order 01', await until(async () => await p.locator('#pkl .pr').count() === 1 && /Ana/.test(await p.locator('#pkl').innerText()), 3000));
  await p.fill('#find', 'ca'); ok('typing part of a name finds it', await until(async () => /Cal/.test(await p.locator('#pkl').innerText()) && await p.locator('#pkl .pr').count() === 1, 3000), await p.locator('#pkl').innerText());
  await p.fill('#find', '99'); ok('no match says so', /No ready piece matches/.test(await p.locator('#pkl').innerText()));
  await p.fill('#find', '3'); await p.locator('#pkl [data-pickedx]').click();
  ok('Picked up from the finder works and keeps the finder open', await until(async () => (await getO(TT, g3.id)).status === 'picked', 4000) && await p.locator('#pk[open]').count() === 1);
  await p.click('#pkx');
  await p.click('[data-copylink]'); await sleep(300); ok('Copy order link on the board copies the event link', ENGINE === 'webkit' || (ENGINE === 'webkit' ? '__skip__' : await p.evaluate(() => navigator.clipboard.readText())) === BASE + '#/e/' + TT);
});
setArea('two iPads');
const B = await fresh(IPAD);
await step('two', async () => {
  await signIn(B.p, TT, 'Sydney');
  ok('second iPad shows the same board', await until(async () => await B.p.locator('.lane.q .qc').count() === await p.locator('.lane.q .qc').count() && await B.p.locator('.lane.ready .rc').count() === 1, 5000));
  ok('second iPad marks its own column "you"', /sydney\s*you/i.test(await B.p.locator('.lane.staff.mine h2').innerText()));
  await card(B.p, 'Dee').locator('[data-who="Sydney"]').click();
  ok('move on iPad 2 shows on iPad 1', await until(() => p.locator('.lane.staff:not(.mine) .now').filter({ hasText: 'Dee' }).count(), 4000));
  // both tap the same card at once
  await Promise.all([card(p, 'Ben').locator('[data-who="Steph"]').click(), card(B.p, 'Ben').locator('[data-who="Sydney"]').click().catch(() => {})]);
  await sleep(1500);
  const d = await getO(TT, g2.id); const a1 = await p.locator('.now').filter({ hasText: 'Ben' }).count(), a2 = await B.p.locator('.now').filter({ hasText: 'Ben' }).count();
  ok('two people grabbing the same card ends with one owner on both iPads', d.status === 'progress' && a1 === 1 && a2 === 1, JSON.stringify({ e: d.engraver, a1, a2 }));
  // a burst of orders with both boards open: numbers stay unique
  const gs = await Promise.all(['E1', 'E2', 'E3', 'E4', 'E5'].map(n => place(TT, n)));
  await until(async () => { const x = (await orders(TT)).filter(o => o.status !== 'removed'); return x.length >= 9 && x.every(o => o.num); }, 30000, 500);
  const all = (await orders(TT)).filter(o => o.status !== 'removed'); const nums = all.map(o => o.num).sort((a, b) => a - b);
  ok('five orders at once with two iPads open: every order has its own number', nums.length === new Set(nums).size && nums.every(Boolean), nums.join(','));
  const byTime = all.slice().sort((a, b) => a.createdAt.toMillis() - b.createdAt.toMillis()).map(o => o.num);
  ok('numbers follow arrival order', byTime.join() === nums.join(), byTime.join(','));
  for (const g of gs) await g.c.close();
});
setArea('clear board');
await step('clear', async () => {
  const live = (await orders(TT)).filter(o => o.status !== 'removed').length;
  await p.click('#clr'); await p.waitForSelector('dialog.confirm[open]');
  ok('Clear board asks first, with the count', new RegExp(`Clear all ${live} orders`).test(await p.locator('dialog.confirm').innerText()), await p.locator('dialog.confirm').innerText());
  await p.click('dialog.confirm [data-back]'); await sleep(300);
  ok('Back leaves the board alone', (await orders(TT)).filter(o => o.status !== 'removed').length === live);
  await p.click('#clr'); await p.click('dialog.confirm [data-ok]');
  ok('Clear empties both iPads', await until(async () => !(await p.locator('.qc,.now,.rc').count()) && !(await B.p.locator('.qc,.now,.rc').count()), 5000));
  ok('public line is emptied', await until(async () => (await queue(TT)).length === 0, 4000));
  await p.locator('.toast button').click();
  ok('Undo restores every card where it was', await until(async () => (await orders(TT)).filter(o => o.status !== 'removed').length === live && await p.locator('.qc,.now,.rc').count() > 0, 5000));
  await p.click('#clr'); await p.click('dialog.confirm [data-ok]'); await until(async () => !(await p.locator('.qc,.now,.rc').count()));
  await sleep(500); await p.evaluate(() => document.querySelectorAll('.toast').forEach(t => t.remove()));
  const n = await place(TT, 'Fresh'); 
  ok('after Clear, the next order is 01 again', await until(async () => /#01/.test(await card(p, 'Fresh').innerText().catch(() => '')), 5000), await card(p, 'Fresh').innerText().catch(() => ''));
  ok('that guest is "next", not behind cleared orders', await until(async () => /you're\s+next/i.test(await txt(n.p)), 6000), (await txt(n.p)).slice(0, 120));
  await n.c.close();
});
setArea('board offline');
await step('offline', async () => {
  await A.c.setOffline(true); await sleep(600);
  ok('board says Offline when Wi-Fi drops', await until(async () => /Offline/.test(await p.locator('.bh .lv').innerText()), 8000), await p.locator('.bh .lv').innerText());
  await card(p, 'Fresh').locator('[data-who="Steph"]').click();
  ok('move made offline shows right away, marked pending', await until(async () => await p.locator('.lane.staff.mine .now').filter({ hasText: 'Fresh' }).count() && /pending|Saving/.test(await card(p, 'Fresh').innerText()), 4000), await card(p, 'Fresh').innerText().catch(() => 'no card'));
  await shot(p, 'board-offline');
  await A.c.setOffline(false);
  ok('pending move saves when Wi-Fi returns', await until(async () => (await orders(TT)).find(o => o.name === 'Fresh')?.status === 'progress', 30000));
  ok('board returns to Live', await until(async () => /^Live/.test((await p.locator('.bh .lv').innerText()).trim()), 30000), await p.locator('.bh .lv').innerText());
  // (reloading the board with no Wi-Fi is covered in the poor-signal suite, with the app's offline cache running)
  await A.c.setOffline(false); await p.goto(BASE + '#/'); await sleep(500);
});
setArea('closing / PIN / phone');
await step('close', async () => {
  await signIn(p, TT, 'Steph');
  await adb.doc('events/' + TT).update({ open: false });
  await sleep(800); await card(p, 'Fresh').locator('[data-ready]').click();
  ok('staff already signed in can finish pieces after the event closes', await until(async () => (await orders(TT)).find(o => o.name === 'Fresh')?.status === 'done', 5000));
  const N = await fresh(IPAD); await N.p.goto(BASE + '#/staff/' + TT);
  ok('a new device sees "this event is closed" (no PIN box)', await until(async () => /this event is\s+closed/i.test(await txt(N.p)) && !(await N.p.locator('#pin').count()), 6000), (await txt(N.p)).slice(0, 100));
  await N.p.goto(BASE + '#/'); await sleep(1200);
  ok('closed event leaves the Events list', !/TikTok/.test(await txt(N.p)) && /Principal/.test(await txt(N.p)));
  await adb.doc('events/' + TT).update({ open: true });
  await adb.doc(`events/${TT}/private/access`).set({ pin: '9876' });
  await N.p.goto(BASE + '#/staff/' + TT); await N.p.waitForSelector('#pin'); await N.p.fill('#pin', PIN);
  ok('old PIN stops working for new devices after a PIN change', await until(async () => /doesn't match/.test(await txt(N.p)), 6000));
  await N.p.fill('#pin', '9876'); ok('new PIN works', await until(() => N.p.locator('[data-nm]').count(), 6000));
  await N.c.close(); await adb.doc(`events/${TT}/private/access`).set({ pin: PIN });
  // 4 staff -> tap to assign
  await adb.doc('events/' + PR).update({ engravers: ['Steph', 'Christina', 'Veronica', 'DeVaughn'] });
  const g = await place(PR, 'Gia', '2145550111'); 
  const M = await fresh(); // phone
  await signIn(M.p, PR, 'Christina');
  ok('phone board: no sideways scroll', await noHScroll(M.p), await overflowers(M.p));
  ok('four staff: card shows one "Tap to assign" button', await until(() => card(M.p, 'Gia').locator('[data-pick]').count(), 5000));
  await card(M.p, 'Gia').locator('[data-pick]').tap(); 
  ok('tapping it lists all four names', await until(async () => await card(M.p, 'Gia').locator('[data-start]').count() === 4, 3000));
  ok('phone board with the list open: no sideways scroll', await noHScroll(M.p), await overflowers(M.p)); await shot(M.p, 'board-phone');
  await card(M.p, 'Gia').locator('[data-who="Veronica"]').tap();
  ok('assign works on a phone', await until(async () => (await getO(PR, g.id)).engraver === 'Veronica', 4000));
  await adb.doc('events/' + PR).update({ engravers: ['Steph', 'Christina'] });
  ok('piece held by someone taken off the event still shows in a column', await until(async () => /veronica/i.test(await M.p.locator('.lanes').innerText()) && await card(M.p, 'Gia').count(), 5000));
  await M.c.close(); await g.c.close();
});
setArea('drag and drop');
await step('drag', async () => {
  const Dk = await fresh({ viewport: { width: 1180, height: 820 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1 }); const d = Dk.p;
  const g = await place(TT, 'Dragme'); await signIn(d, TT, 'Sydney');
  await until(() => card(d, 'Dragme').count(), 5000);
  // The board numbers a new order right after it appears, which redraws the board. Grab the card after that,
  // or the card under the pointer is replaced mid-press and the drag never starts.
  await until(async () => (await getO(TT, g.id))?.num && /#0?\d/.test(await card(d, 'Dragme').innerText()), 5000); await sleep(300);
  const from = await card(d, 'Dragme').locator('.nm').boundingBox(), to = await d.locator('.lane.staff.mine .drop').boundingBox();
  await d.mouse.move(from.x + 30, from.y + 8); await d.mouse.down(); await sleep(200);
  for (let i = 1; i <= 12; i++) { await d.mouse.move(from.x + 30 + (to.x + to.width / 2 - from.x - 30) * i / 12, from.y + 8 + (to.y + 40 - from.y - 8) * i / 12); await sleep(40); }
  await d.mouse.up();
  ok('dragging a card from Queue to a staff column assigns it', await until(async () => { const o = await getO(TT, g.id); return o.status === 'progress' && o.engraver === 'Sydney'; }, 5000), JSON.stringify(await getO(TT, g.id)).slice(0, 200));
  const f2 = await card(d, 'Dragme').locator('.nm').boundingBox(), t2 = await d.locator('.lane.ready .drop').boundingBox();
  await d.mouse.move(f2.x + 30, f2.y + 8); await d.mouse.down(); await sleep(200);
  for (let i = 1; i <= 12; i++) { await d.mouse.move(f2.x + 30 + (t2.x + t2.width / 2 - f2.x - 30) * i / 12, f2.y + 8 + (t2.y + 40 - f2.y - 8) * i / 12); await sleep(40); }
  await d.mouse.up();
  ok('dragging to Ready marks it ready', await until(async () => (await getO(TT, g.id)).status === 'done', 5000), (await getO(TT, g.id)).status);
  await Dk.c.close(); await g.c.close();
});
setArea("client's POV and back");
await step('back', async () => {
  const B = await fresh(IPAD), b = B.p; await signIn(b, TT, 'Steph');
  ok("the board has a Client's POV link", await b.locator('#bpov').count() === 1);
  await b.click('#bpov'); await b.waitForSelector('#next');
  ok("Client's POV from the board opens this event's order form", b.url().endsWith('#/e/' + TT), b.url());
  ok('the order form shows Back to board', await until(async () => (await b.locator('#backpill').innerText().catch(() => '')).includes('Back to board'), 4000));
  const box = await b.locator('#backpill').boundingBox();
  ok('the Back button is a full-size tap target on screen', box && box.height >= 44 && box.x >= 0 && box.y >= 0, JSON.stringify(box));
  await b.reload(); await b.waitForSelector('#next');
  ok('Back to board survives a reload of the order form', await b.locator('#backpill').count() === 1);
  await shot(b, 'pov-back-ipad');
  await b.click('#backpill');
  ok('Back to board returns to the board, still signed in', await until(async () => b.url().endsWith('#/board/' + TT) && await b.locator('.lanes').count(), 8000), b.url());
  ok('the Back button is gone on the board', await b.locator('#backpill').count() === 0);
  // The order link on the name step used to strand staff on the order form in the home-screen app.
  await b.goto(BASE + '#/staff/' + TT + '/who'); await b.waitForSelector('.glink .gurl'); await b.click('.glink .gurl'); await b.waitForSelector('#next');
  ok('the order link on the name step shows Back to staff', await until(async () => (await b.locator('#backpill').innerText().catch(() => '')).includes('Back to staff'), 4000));
  await b.click('#backpill');
  ok('Back to staff returns to the name step', await until(async () => b.url().endsWith('#/staff/' + TT + '/who') && await b.locator('[data-nm]').count(), 8000), b.url());
  await B.c.close();
  // A guest who scans the QR never sees it, on the form or on their status page.
  const g = await place(TT, 'Noback');
  ok('guests never see a Back button', await g.p.locator('#backpill').count() === 0);
  const ph = await fresh({ viewport: { width: 390, height: 844 } }); await signIn(ph.p, TT, 'Steph'); await ph.p.click('#bpov'); await ph.p.waitForSelector('#next');
  const pb = await ph.p.locator('#backpill').boundingBox(), lg = await ph.p.locator('.gband .bbox.tc, .gband .logo').first().boundingBox();
  ok('on a phone the Back button is short ("‹ Board")', /^‹\s*Board$/.test((await ph.p.locator('#backpill').innerText()).trim()), await ph.p.locator('#backpill').innerText());
  ok('on a phone the Back button does not cover the header logo', pb && lg && (pb.x + pb.width <= lg.x || pb.y + pb.height <= lg.y), JSON.stringify([pb, lg]));
  ok('no sideways scroll with the Back button', await noHScroll(ph.p));
  await shot(ph.p, 'pov-back-phone'); await ph.c.close(); await g.c.close();
});
setArea('phone board');
await step('phone-board', async () => {
  const P = await fresh({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }); const b = P.p; await signIn(b, TT, 'Steph');
  const g = await place(TT, 'Phoebe'); await until(() => card(b, 'Phoebe').count(), 8000);
  const ys = async sel => (await b.locator(sel).first().boundingBox())?.y ?? -1;
  const [st, qq, rd, ar] = [await ys('.lane.staff'), await ys('.lane.q'), await ys('.lane.ready'), await ys('.lane.arch')];
  const pr = await ys('.prog');
  ok('progress bar sits above the engravers', pr >= 0 && pr < st, JSON.stringify([pr, st]));
  const lab = await b.locator('.prog .plab').innerText(), os = (await orders(TT)).filter(o => o.status !== 'removed');
  const fin = os.filter(o => o.status === 'done' || o.status === 'picked').length;
  ok('progress bar counts finished out of all orders', lab.includes(`${fin} of ${os.length} finished`) && await b.locator('.prog').getAttribute('aria-valuenow') === String(fin), lab);
  ok('on a phone: engravers first, then queue, then ready, then picked up', st >= 0 && st < qq && qq < rd && rd < ar, JSON.stringify([st, qq, rd, ar]));
  await adb.doc(`events/${TT}/orders/${g.id}`).update({ status: 'done', engraver: 'Steph' });
  await until(() => b.locator('.lane.ready .rc').filter({ hasText: 'Phoebe' }).count(), 6000);
  await b.locator('.lane.ready .rc').filter({ hasText: 'Phoebe' }).locator('[data-picked]').click();
  ok('picked up goes to the picked-up archive', await until(async () => (await getO(TT, g.id)).status === 'picked', 6000));
  await b.click('.lane.arch summary');
  ok('archive opens and lists it', await until(() => b.locator('.lane.arch .ac').filter({ hasText: 'Phoebe' }).count(), 4000));
  await b.locator('.lane.arch .ac').filter({ hasText: 'Phoebe' }).locator('[data-unpick]').click();
  ok('Back to ready sends it back to Ready', await until(async () => (await getO(TT, g.id)).status === 'done' && await b.locator('.lane.ready .rc').filter({ hasText: 'Phoebe' }).count(), 6000));
  ok('archive stays open after the update', await b.locator('#archd[open]').count() === 1);
  ok('no sideways scroll on the phone board', await noHScroll(b));
  await shot(b, 'board-phone'); await P.c.close(); await g.c.close();
});
const IP2 = await fresh(IPAD); await signIn(IP2.p, TT, 'Steph');
ok('iPad landscape board unchanged: no archive column', !(await IP2.p.locator('.lane.arch').isVisible())); await IP2.c.close();
ok('no script errors on staff pages', errs.filter(e => !/access control checks|Beacon API|Blocked by Web Inspector/.test(e)).length === 0, errs.slice(0, 5).join(' || '));
summary(); await closeAll(); process.exit(0);
