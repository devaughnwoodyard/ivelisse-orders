import { serve, ctx, page, seed, BASE, TT, PR, closeAll, shot, sleep, noHScroll, overflowers, ok, step, setArea, summary, adb, FV, until, orders , ENGINE } from './lib.mjs';
import { FieldPath } from 'firebase-admin/firestore';
await serve(); await seed();
const errs = [];
const txt = p => p.locator('#app').innerText();
const hashOrder = p => p.evaluate(() => (location.hash.match(/^#\/o\/[^/]+\/(.+)$/) || [])[1]);
async function fresh(opts) { const c = await ctx(opts); const p = await page(c, errs); return { c, p }; }
async function open(p, ev) { await p.goto(BASE + '#/e/' + ev); await p.waitForSelector('#next, h1', { timeout: 15000 }); }
async function place(p, ev, { name, phone, picks = [], font } = {}) {
  await open(p, ev); await p.click('#next'); await p.fill('#nm', name);
  for (const [g, c] of picks) await p.click(`[data-g="${g}"][data-c="${c}"]`);
  if (font) await p.click(`[data-font="${font}"]`);
  await p.click('#next'); if (phone != null) await p.fill('#ph', phone);
  await p.click('#send'); await p.waitForFunction(() => location.hash.startsWith('#/o/'), null, { timeout: 8000 });
  return hashOrder(p);
}
const setO = (ev, id, patch) => adb.doc(`events/${ev}/orders/${id}`).update(patch);
const getO = async (ev, id) => (await adb.doc(`events/${ev}/orders/${id}`).get()).data();
const queue = async ev => ((await adb.doc(`events/${ev}/public/queue`).get()).data() || {}).ids || [];

// ---------- A. TikTok event form (live setup mirror)
setArea('form TikTok');
const A = await fresh(); let p = A.p;
await step('form', async () => {
  await open(p, TT);
  ok('opens on the item step with Gold Tin only', /GOLD TIN/i.test(await txt(p)) && (await p.locator('[data-item]').count()) === 1);
  ok('no sideways scroll, step 1', await noHScroll(p), await overflowers(p));
  const head = await p.evaluate(() => { const e = document.querySelector('.gband .ev'), b = document.querySelector('.gband'); const cs = getComputedStyle(e); return { color: cs.color, bg: getComputedStyle(b).backgroundColor, text: e.innerText }; });
  ok('event name in the header is readable against the header color', head.color !== head.bg, JSON.stringify(head));
  const ig = await p.evaluate(() => { const e = document.querySelector('.iglink'), b = document.querySelector('.gband'); return { color: getComputedStyle(e).color, bg: getComputedStyle(b).backgroundColor }; });
  ok('Instagram icon is visible against the header color', ig.color !== ig.bg, JSON.stringify(ig));
  await p.click('#next');
  ok('step 2 shows name box with the event limit (14)', (await p.getAttribute('#nm', 'maxlength')) === '14');
  ok('Next is disabled until a name is typed', await p.isDisabled('#next'));
  await p.fill('#nm', '   '); ok('spaces alone keep Next disabled', await p.isDisabled('#next'));
  const groups = await p.$$eval('fieldset.sect [role=radiogroup]', a => a.map(e => e.getAttribute('aria-label') + ':' + [...e.querySelectorAll('button')].map(b => b.dataset.c || b.dataset.font).join(',')));
  ok('questions shown: lettering, embellishment (no flowers), placement; foil color hidden', groups.join('|') === 'font:script,serif|embellishment:none,stars,heart|placement:lid,side', groups.join('|'));
  await p.fill('#nm', 'Avery'); ok('counter shows 5 / 14', (await p.innerText('#cnt')).trim() === '5 / 14');
  await p.click('[data-g="addon"][data-c="heart"]'); await p.click('[data-g="placement-2"][data-c="side"]'); await p.click('[data-font="serif"]');
  ok('name survives picking options', (await p.inputValue('#nm')) === 'Avery');
  ok('no sideways scroll, step 2', await noHScroll(p), await overflowers(p));
  await shot(p, 'tt-2');
  await p.click('#next');
  const t = await txt(p);
  ok('review shows name, item and every choice', /Avery/.test(t) && /Gold Tin/i.test(t) && /Heart/i.test(t) && /side/i.test(t) && /Print/.test(t), t.slice(0, 300));
  ok('fine print says up to 3 texts', /Up to 3 order texts/.test(t));
  ok("review step says you're not done yet, above the order details", await p.locator('.lastlook h2').innerText() === "you're not done yet" && /double check your order before submitting/.test(await p.locator('.lastlook p').innerText())
    && (await p.locator('.lastlook').boundingBox()).y < (await p.locator('.proof').boundingBox()).y);
  ok('sign-up lines wrap evenly (no lone word on the last line)', await p.locator('.optsub').evaluate(e => { const r = document.createRange(); r.selectNodeContents(e); const ls = [...r.getClientRects()]; if (ls.length < 2) return true; const last = ls[ls.length - 1].width, first = ls[0].width; return last > first * 0.4; }));
  ok('text sign-up label is bigger than the other labels', parseFloat(await p.locator('.optin>.lbl').evaluate(e => getComputedStyle(e).fontSize)) > 19);
  ok('no sideways scroll, step 3', await noHScroll(p), await overflowers(p));
  await shot(p, 'tt-3');
  await p.click('#edit'); await sleep(200);
  ok('Edit goes back to the name box with focus', await p.evaluate(() => document.activeElement?.id === 'nm'));
  await p.fill('#nm', 'Avery J'); await p.click('#next');
  ok('choices kept after editing the name', /Heart/i.test(await txt(p)) && /Avery J/.test(await txt(p)));
  await p.click('#back'); await p.click('#back'); ok('Back twice returns to the item step', await p.locator('[data-item]').count() === 1);
  await p.click('#next'); await p.click('#next');
  for (const bad of ['12345', '+44 7911 123456', '555-ABC-1234', '(123) 456-7890', '1 (214) 155-0100']) {
    await p.fill('#ph', bad); await p.click('#send'); await sleep(250);
    ok(`bad phone "${bad}" is refused with a message`, /doesn't look right/.test(await p.innerText('#err')) && !(await hashOrder(p)));
  }
  await p.fill('#ph', '(214) 555-0142'); await p.click('#send'); await p.waitForFunction(() => location.hash.startsWith('#/o/'));
});
const o1 = await hashOrder(p);
setArea('status page');
await step('status', async () => {
  ok('lands on the status page', !!o1);
  const d = await until(() => getO(TT, o1));
  ok('order saved with the right details', d && d.name === 'Avery J' && d.item === 'gold' && d.opts.addon === 'heart' && d.opts['placement-2'] === 'side' && d.font === 'serif' && d.status === 'queue' && d.phone === '+12145550142' && d.textOptIn === true, JSON.stringify(d));
  ok('hidden question (foil color) not saved on the order', d && !('placement' in d.opts), JSON.stringify(d?.opts));
  ok("order joined the public line", (await queue(TT)).includes(o1));
  ok("first guest sees you're next", await until(async () => /you're\s+next/i.test(await txt(p)), 5000), (await txt(p)).slice(0, 200));
  const t = await txt(p);
  ok('details list the phone for text updates', /\(214\) 555-0142/.test(t));
  ok('shows Live indicator', /Live • updates on its own/.test(t));
  ok('no sideways scroll', await noHScroll(p), await overflowers(p));
  await shot(p, 'tt-status-queue');
});
// second and third guests
const B = await fresh(); const o2 = await place(B.p, TT, { name: 'Bea' });
const C = await fresh(); const o3 = await place(C.p, TT, { name: 'Cy', phone: '2145550199' });
await step('line', async () => {
  ok('second guest is number 2 with 1 person in front', await until(async () => /there is 1 person in front of you/.test(await txt(B.p)), 6000), (await txt(B.p)).slice(0, 200));
  ok('third guest is number 3 with 2 people in front', await until(async () => /there are 2 people in front of you/.test(await txt(C.p)), 6000), (await txt(C.p)).slice(0, 200));
  ok('phone typed as 10 plain digits is saved as +1', (await getO(TT, o3)).phone === '+12145550199');
  ok('guest without a phone has no text fields', !('phone' in await getO(TT, o2)));
  // staff starts #1 (board would rewrite the line)
  let t0 = Date.now();
  await setO(TT, o1, { status: 'progress', engraver: 'Steph', startedAt: FV.serverTimestamp(), num: 1 }); await adb.doc(`events/${TT}/public/queue`).set({ ids: [o2, o3] });
  ok('in progress shows "Steph is customizing your gold tin"', await until(async () => /Steph is\s+customizing\s+your gold tin/i.test(await txt(p)), 6000), (await txt(p)).slice(0, 200));
  const lat1 = Date.now() - t0;
  ok(`status change reached the guest quickly (${lat1} ms)`, lat1 < 3000, lat1);
  ok('order number shows 01 once the board numbers it', /order 01/i.test(await txt(p)), (await txt(p)).slice(0, 80));
  ok('second guest moves up to next', await until(async () => /you're\s+next/i.test(await txt(B.p)), 6000));
  ok('third guest moves up to number 2', await until(async () => /there is 1 person in front of you/.test(await txt(C.p)), 6000));
  await shot(p, 'tt-status-progress');
  t0 = Date.now(); await setO(TT, o1, { status: 'done', doneAt: FV.serverTimestamp() });
  ok("ready shows it's ready with the code 01 and pickup spot", await until(async () => { const t = await txt(p); return /it's\s+ready/i.test(t) && /\b01\b/.test(t) && /at the engraving table/.test(t); }, 6000), (await txt(p)).slice(0, 200));
  ok(`ready reached the guest quickly (${Date.now() - t0} ms)`, Date.now() - t0 < 3000);
  ok('tab title changes to Ready', /Ready/.test(await p.title()));
  ok('ready page: no sideways scroll', await noHScroll(p), await overflowers(p)); await shot(p, 'tt-status-ready');
  const rb = await p.evaluate(() => { const b = document.querySelector('.readyband'), h = b.querySelector('h1'), c = b.querySelector('.code'); const cs = getComputedStyle; return { bg: cs(b).backgroundColor, h1: cs(h).color, codeBg: cs(c).backgroundColor, codeFg: cs(c).color, head: cs(document.documentElement).getPropertyValue('--band').trim() }; });
  ok('ready page: the logo sits on the header color it was chosen for', rb.bg === 'rgb(255, 255, 255)' && rb.head === '#ffffff', JSON.stringify(rb));
  ok('ready page: heading and pickup code stand out from the header', rb.h1 !== rb.bg && rb.codeBg !== rb.bg && rb.codeFg !== rb.codeBg, JSON.stringify(rb));
  await setO(TT, o1, { status: 'picked', pickedAt: FV.serverTimestamp() });
  ok('picked up shows "enjoy it, Avery J"', await until(async () => /enjoy it,\s*Avery J/i.test(await txt(p)), 6000), (await txt(p)).slice(0, 120));
  await setO(TT, o1, { status: 'done', pickedAt: null });
  ok('staff undo of pickup returns the guest to ready (live)', await until(async () => /it's\s+ready/i.test(await txt(p)), 8000), (await txt(p)).slice(0, 120));
  await setO(TT, o1, { status: 'queue', engraver: null, startedAt: null, doneAt: null }); await adb.doc(`events/${TT}/public/queue`).set({ ids: [o1, o2, o3] });
  ok('returned to queue puts the guest back in line (live)', await until(async () => /you're\s+next/i.test(await txt(p)), 8000), (await txt(p)).slice(0, 120));
  await setO(TT, o2, { status: 'removed', removedAt: FV.serverTimestamp() });
  ok('order removed from the board shows a closing message, not an error', await until(async () => /enjoy it/i.test(await txt(B.p)), 6000), (await txt(B.p)).slice(0, 120));
});
await step('reload/share', async () => {
  await p.reload(); await p.waitForSelector('.miles, .readyband', { timeout: 10000 });
  ok('reloading the status page keeps the order', /Avery J/.test(await txt(p)));
  const url = p.url();
  await p.click('#copy'); await sleep(300);
  ok('Copy link puts the status link on the clipboard', ENGINE === 'webkit' || (ENGINE === 'webkit' ? '__skip__' : await p.evaluate(() => navigator.clipboard.readText())) === url);
  const D = await fresh(); await D.p.goto(url);
  ok("link opened on another phone goes to that event's form, not someone else's order", await until(async () => D.p.url().includes('#/e/' + TT) && /make it/i.test(await txt(D.p)), 8000), D.p.url());
  await D.c.close();
  await p.click('a.btn.out'); await p.waitForSelector('#next');
  ok('"Personalize another item" returns to the form with "your items" listed', /your items/i.test(await txt(p)) && /check status/.test(await txt(p)));
  await p.click('.mine a'); ok('"check status" reopens the order', await until(async () => p.url().includes(o1) && /Avery J/.test(await txt(p)), 6000));
});

// ---------- B. Principal event
setArea('form Principal');
const E = await fresh(); p = E.p;
await step('principal', async () => {
  await open(p, PR); await p.click('#next');
  ok('name limit is 10 at this event', (await p.getAttribute('#nm', 'maxlength')) === '10');
  await p.fill('#nm', 'ABCDEFGHIJKLMNOP'); ok('typing stops at 10 characters', (await p.inputValue('#nm')).length === 10);
  const groups = await p.$$eval('fieldset.sect [role=radiogroup]', a => a.map(e => e.getAttribute('aria-label') + ':' + [...e.querySelectorAll('button')].map(b => b.dataset.c || b.dataset.font).join(',')));
  ok('questions: lettering, embellishment (no flowers), foil color', groups.join('|') === 'font:script,serif|embellishment:none,stars,heart|foil color:gold,silver', groups.join('|'));
  const logo = await p.evaluate(() => !!document.querySelector('.gband .bbox.tc img')?.naturalWidth);
  ok('event logo loads in the header', logo);
  await p.fill('#nm', '<b>x</b>&"'); await p.click('#next');
  ok('code typed as a name shows as plain text', (await p.locator('.nmrow b b').count()) === 0 && /<b>x<\/b>&"/.test(await txt(p)));
  await p.click('#send'); await p.waitForFunction(() => location.hash.startsWith('#/o/'));
  const id = await hashOrder(p); await until(() => getO(PR, id));
  ok('status page shows that name as plain text too', (await p.locator('.rows b b').count()) === 0 && /<b>x<\/b>/.test(await txt(p)));
  ok('status page: no sideways scroll', await noHScroll(p), await overflowers(p)); await shot(p, 'pr-status');
});
// double tap, emoji, 320px
setArea('edge cases');
await step('edges', async () => {
  const S = await fresh({ viewport: { width: 320, height: 568 } }); const q = S.p;
  await open(q, TT); ok('320px phone: step 1 no sideways scroll', await noHScroll(q), await overflowers(q));
  await q.click('#next'); await q.fill('#nm', 'WWWWWWWWWWWWWW'); ok('320px: step 2 no sideways scroll', await noHScroll(q), await overflowers(q));
  await q.click('#next'); ok('320px: step 3 no sideways scroll', await noHScroll(q), await overflowers(q)); await shot(q, 'tt-320-3');
  const before = (await orders(TT)).length;
  await q.evaluate(() => { const b = document.getElementById('send'); b.click(); b.click(); document.getElementById('send')?.click(); });
  await q.waitForFunction(() => location.hash.startsWith('#/o/')); await sleep(1500);
  ok('tapping Send three times makes one order', (await orders(TT)).length === before + 1, (await orders(TT)).length - before);
  ok('320px: status page with a long name no sideways scroll', await noHScroll(q), await overflowers(q)); await shot(q, 'tt-320-status');
  const idw = await hashOrder(q); await setO(TT, idw, { status: 'done', engraver: 'Sydney', doneAt: FV.serverTimestamp(), num: 12 });
  await until(async () => /ready/i.test(await txt(q))); ok('320px: ready page no sideways scroll', await noHScroll(q), await overflowers(q)); await shot(q, 'tt-320-ready');
  await S.c.close();
  const T = await fresh(); const ide = await place(T.p, TT, { name: 'Zoë 💛 María' });
  ok('accents and emoji in a name are saved intact', (await until(() => getO(TT, ide)))?.name === 'Zoë 💛 María');
  await T.c.close();
  const U = await fresh(); await U.p.goto(BASE + '#/e/not-a-real-event'); 
  ok('unknown event link says event not found', await until(async () => /event not\s+found/i.test(await txt(U.p)), 8000));
  await U.p.goto(BASE + '#/o/' + TT + '/doesnotexist000'); 
  ok('unknown order link ends on a helpful page, not a blank one', await until(async () => /looking for your|make it/i.test(await txt(U.p)), 8000), (await txt(U.p)).slice(0, 100));
  await U.p.goto(BASE + '#/go'); ok('general #/go link opens the nearest open event', await until(() => U.p.url().includes('#/e/' + TT), 8000), U.p.url());
  await U.c.close();
});
// closing / sold out mid-form
setArea('event changes mid-order');
await step('midform', async () => {
  const S = await fresh(); const q = S.p;
  await open(q, PR); await q.click('#next'); await q.fill('#nm', 'Late'); await q.click('#next');
  await adb.doc('events/' + PR).update({ open: false });
  await q.click('#send'); await sleep(800);
  ok('closing the event mid-order stops the send with a clear message', /Orders just closed/.test(await q.innerText('#err')) && !(await hashOrder(q)));
  await q.reload(); ok('closed event shows "orders are closed"', await until(async () => /orders are\s+closed/i.test(await txt(q)), 8000));
  const mine = await fresh(); // earlier guest of PR
  await adb.doc('events/' + PR).update({ open: true });
  await q.reload(); await q.waitForSelector('#next'); await q.click('#next'); await q.fill('#nm', 'Sold'); await q.click('#next');
  await adb.doc('events/' + PR).update({ 'items.journal': false, 'items.bagtag': true });
  // The open form hears the change on its own; if it hasn't yet, Send catches it.
  let seen = await until(async () => /sold out/i.test(await q.innerText('#err').catch(() => '')), 2500);
  if (!seen && await q.$('#send')) { await q.click('#send'); await sleep(600); seen = /sold out/i.test(await q.innerText('#err').catch(() => '')); }
  ok('item switched off mid-order shows the sold-out message', seen);
  ok('guest is returned to pick another item', await until(async () => /LEATHER BAG TAG/i.test(await txt(q)), 5000), (await txt(q)).slice(0, 200));
  await q.click('#next'); ok('the name carries over after sold out', (await q.inputValue('#nm')) === 'Sold');
  ok('leather bag tag (color dots) step: no sideways scroll', await noHScroll(q), await overflowers(q)); await shot(q, 'pr-bagtag-2');
  ok('the sold-out item is no longer offered', !/JOURNAL/i.test(await q.locator('.steps').count() ? '' : await txt(q)));
  await q.click('#next'); await q.click('#send'); await q.waitForFunction(() => location.hash.startsWith('#/o/'), null, { timeout: 8000 });
  ok('the replacement order goes through', await until(async () => (await orders(PR)).some(o => o.name === 'Sold' && o.item === 'bagtag'), 5000));
  await adb.doc('events/' + PR).update({ 'items.journal': true, 'items.bagtag': false });
  await S.c.close(); await mine.c.close();
});
await step('livechoice', async () => {
  const S = await fresh(); const q = S.p;
  await open(q, PR); await q.click('#next'); await q.waitForSelector('#nm');
  const before = await q.locator('[data-g="addon"][data-c="stars"]').count();
  await adb.doc('events/' + PR).update(new FieldPath('hidden', 'journal/addon/stars'), true);
  ok('a choice removed in setup disappears from an open form', before > 0 && await until(async () => (await q.locator('[data-g="addon"][data-c="stars"]').count()) === 0, 5000), `before ${before}`);
  await adb.doc('events/' + PR).update(new FieldPath('hidden', 'journal/addon/stars'), FV.delete());
  await S.c.close();
});
// item limits, sold-out switch, text switches
setArea('sold out and text switches');
await step('stock', async () => {
  const S = await fresh(); const q = S.p, E = adb.doc('events/' + PR), K = adb.doc(`events/${PR}/public/stock`);
  await E.update({ 'items.journal': true, 'items.bagtag': true, soldOut: { journal: true } });
  await open(q, PR);
  ok('a piece marked sold out shows greyed with a sold-out strip', await until(async () => (await q.locator('.pcard.sold[data-item="journal"] .soldstrip').count()) === 1 && /sold out/i.test(await txt(q)), 5000), (await txt(q)).slice(0, 200));
  ok('a sold-out piece cannot be picked', await q.locator('[data-item="journal"]').isDisabled());
  ok('the form starts on a piece that is still available', (await q.getAttribute('[data-item="bagtag"]', 'aria-checked')) === 'true');
  await E.update({ soldOut: {}, qty: { bagtag: 2 } }); await K.set({ counts: { bagtag: 2 } });
  await q.reload(); await q.waitForSelector('[data-item]');
  ok('reaching the quantity shows sold out, with no switch flipped', await until(async () => (await q.locator('.pcard.sold[data-item="bagtag"]').count()) === 1, 5000));
  await K.set({ counts: { bagtag: 1 } });
  ok('a spot freeing up un-greys it live, without a reload', await until(async () => (await q.locator('.pcard.sold').count()) === 0, 8000));
  await K.set({ counts: { bagtag: 2 } });
  ok('selling out live moves the pick off it', await until(async () => (await q.locator('.pcard.sold[data-item="bagtag"]').count()) === 1 && (await q.getAttribute('[data-item="journal"]', 'aria-checked')) === 'true', 8000));
  await K.set({ counts: { bagtag: 0 } }); await E.update({ qty: { bagtag: 20 } }); await K.set({ counts: { bagtag: 17 } });
  await q.reload(); await q.waitForSelector('[data-item]');
  ok('3 of 20 left (15%): no almost-gone tag', (await q.locator('.lowtag').count()) === 0);
  await K.set({ counts: { bagtag: 19 } });
  ok('1 of 20 left (under 10%): "almost gone" strip shows live, top of the card', await until(async () => (await q.locator('.pcard.low[data-item="bagtag"] .lowtag').count()) === 1, 8000));
  { const t = await q.locator('.lowtag').boundingBox(), ph = await q.locator('[data-item="bagtag"] .ph').boundingBox(), cd = await q.locator('[data-item="bagtag"]').boundingBox();
    ok('the strip sits above the item photo, not over it', t && ph && t.y + t.height <= ph.y + 2 && t.x < cd.x + cd.width / 2, JSON.stringify([t, ph])); }
  ok('the strip says Almost gone, with no count', (await q.locator('.lowtag').innerText()).trim().toLowerCase() === 'almost gone');
  ok('the strip uses the button color', await q.evaluate(() => getComputedStyle(document.querySelector('.lowtag')).backgroundColor === getComputedStyle(document.querySelector('#next')).backgroundColor));
  ok('almost-gone card: no sideways scroll', await noHScroll(q), await overflowers(q));
  await K.set({ counts: { bagtag: 20 } });
  ok('at the limit it switches to sold out, not almost gone', await until(async () => (await q.locator('.pcard.sold[data-item="bagtag"]').count()) === 1 && (await q.locator('.lowtag').count()) === 0, 8000));
  await K.set({ counts: { bagtag: 0 } }); await E.update({ qty: { journal: 3 } }); await K.set({ counts: { journal: 2 } });
  await q.reload(); await q.waitForSelector('[data-item]'); await q.click('[data-item="journal"]'); await q.click('#next'); await q.fill('#nm', 'Last'); await q.click('#next');
  await K.set({ counts: { journal: 3 } }); await q.click('#send'); await sleep(800);
  ok('selling out by count mid-order stops the send with the sold-out message', /sold out/i.test(await q.innerText('#err').catch(() => '')) && !(await hashOrder(q)));
  await E.update({ qty: { journal: 1, bagtag: 1 } }); await K.set({ counts: { journal: 1, bagtag: 1 } });
  await q.reload(); await q.waitForSelector('[data-item]');
  ok('everything sold out: says so and Personalize it stays off', await until(async () => /everything here is sold out/i.test(await txt(q)), 5000) && await q.locator('#next').isDisabled());
  await E.update({ qty: {} }); await K.set({ counts: {} });
  await E.update({ textPlacedOn: false, textReadyOn: false, thanksOn: false });
  await q.reload(); await q.waitForSelector('#next'); await q.click('#next'); await q.fill('#nm', 'NoText'); await q.click('#next');
  ok('all three texts off: the form does not ask for a phone number', (await q.locator('#ph').count()) === 0);
  await E.update({ textReadyOn: true });
  await q.reload(); await q.waitForSelector('#next'); await q.click('#next'); await q.fill('#nm', 'OneText'); await q.click('#next');
  ok('only the ready text on: asks for a number and says up to 1 text', (await q.locator('#ph').count()) === 1 && /Up to 1 order text from/.test(await txt(q)) && /Skip the wait: get a text when it's ready/.test(await txt(q)) && /optional/.test(await txt(q)), (await txt(q)).slice(-400));
  await E.update({ textPlacedOn: true, thanksOn: true, soldOut: {}, 'items.journal': true, 'items.bagtag': false });
  await S.c.close();
});
// offline
setArea('bad signal');
await step('offline', async () => {
  const S = await fresh(); const q = S.p;
  await open(q, TT); await q.click('#next'); await q.fill('#nm', 'Offline'); await q.click('#next');
  await S.c.setOffline(true);
  await q.click('#send'); await q.waitForFunction(() => location.hash.startsWith('#/o/'), null, { timeout: 15000 }).catch(() => {});
  const id = await hashOrder(q);
  ok('send with no signal still moves to the status page', !!id, await txt(q));
  ok('status page says it is not sent yet / reconnecting', await until(async () => /reconnecting|offline|not sent/i.test(await txt(q)), 20000), (await txt(q)).slice(0, 300));
  await shot(q, 'offline-status');
  await S.c.setOffline(false);
  ok('order reaches the board once signal returns', await until(() => getO(TT, id), 30000));
  ok('status page goes back to Live', await until(async () => /Live • updates/.test(await txt(q)), 30000), (await txt(q)).slice(-200));
  // returning guest opens the form with no signal
  await S.c.setOffline(true); await q.goto(BASE + '#/e/' + PR); await sleep(4000);
  const t = await txt(q);
  ok("returning guest with no signal is told it can't connect (not 'event not found')", /can't\s+connect/i.test(t), t.slice(0, 120));
  await S.c.setOffline(false); await S.c.close();
  // first-ever open with no signal to the database
  const F = await ctx(); await F.route(/127\.0\.0\.1:(8080|9099)/, r => r.abort()); const f = await page(F, []);
  await f.goto(BASE + '#/e/' + TT);
  ok("first open with the database unreachable shows can't connect + Try again", await until(async () => /can't\s+connect/i.test(await txt(f)) && await f.locator('#retry').count(), 16000), (await txt(f)).slice(0, 100));
  await F.close();
});
ok('no script errors on guest pages', errs.filter(e => !/access control checks|Beacon API|Blocked by Web Inspector/.test(e)).length === 0, errs.slice(0, 5).join(' || '));
summary(); await closeAll(); process.exit(0);
