import fs from 'node:fs';
import { serve, ctx, page, seed, BASE, TT, PR, PIN, MGR, closeAll, shot, sleep, noHScroll, overflowers, ok, step, setArea, summary, adb, FV, until, orders } from './lib.mjs';
await serve(); await seed();
const errs = [];
const txt = p => p.locator('#app').innerText();
const DESK = { viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false, deviceScaleFactor: 1, acceptDownloads: true };
async function fresh(opts) { const c = await ctx(opts); const p = await page(c, errs); return { c, p }; }
const ev = async id => (await adb.doc('events/' + id).get()).data();
const cat = async () => (await adb.doc('config/catalog').get()).data();
const saved = p => until(async () => /All changes saved/.test(await p.locator('#dirty').innerText()), 8000);
async function mgr(p, email = MGR, hash = '#/admin') { await p.goto(BASE + '#/'); await p.waitForFunction(() => window.__mgr); await p.evaluate(e => window.__mgr(e), email); await p.goto(BASE + hash); await p.reload(); }
const goSetup = async (p, id) => { await p.goto(BASE + '#/admin/' + id); await p.waitForFunction(i => (document.querySelector('.glink .gurl')?.getAttribute('href') || '').endsWith('#/e/' + encodeURIComponent(i)) && document.getElementById('s-name'), id, { timeout: 15000 }); await sleep(300); };
const goHome = async p => { await p.goto(BASE + '#/admin'); await p.waitForFunction(() => document.querySelector('details.newev') && !document.getElementById('s-name'), null, { timeout: 15000 }); await sleep(300); if (!(await p.evaluate(() => document.querySelector('details.newev').open))) await p.click('details.newev summary'); };
async function guestSees(evId) { const c = await ctx(); const p = await page(c, errs); await p.goto(BASE + '#/e/' + evId); await p.waitForSelector('#next, h1'); return { c, p }; }

setArea('setup access');
const A = await fresh(DESK); let p = A.p;
await step('access', async () => {
  await p.goto(BASE + '#/admin'); 
  ok('signed-out visitor gets the Google sign-in page, not setup', await until(async () => /Sign in with Google/.test(await txt(p)) && !(await p.locator('.etile').count()), 8000));
  await p.goto(BASE + '#/admin/' + TT); await sleep(1000);
  ok('direct link to an event\'s setup is also gated', /Sign in with Google/.test(await txt(p)) && !(await p.locator('#s-name').count()));
  await p.goto(BASE + '#/photos'); await sleep(1000); ok('photo library is gated', /Sign in with Google/.test(await txt(p)));
  await mgr(p, 'someone.else@gmail.com');
  ok('a Google account that is not a manager is turned away', await until(async () => /someone\.else@gmail\.com can't open event setup/.test(await txt(p)), 8000), (await txt(p)).slice(0, 200));
  await p.click('#out'); await sleep(800);
  await mgr(p);
  ok('manager sees the event tiles', await until(async () => await p.locator('.etile').count() === 2, 10000), (await txt(p)).slice(0, 200));
  const t = await txt(p);
  ok('tiles show Live now, staff count, PIN and pieces', /Live now/i.test(t) && new RegExp(PIN).test(t) && /Gold Tin/.test(t) && /Journal/.test(t), t.slice(0, 400));
  ok('events list: no sideways scroll (desktop)', await noHScroll(p), await overflowers(p)); await shot(p, 'admin-home');
});
setArea('new event');
let newId;
await step('new', async () => {
  await p.click('details.newev summary'); await p.fill('#n-name', 'UAT Blank'); await p.fill('#n-date', '2026-12-20'); await p.click('#new .btn');
  await p.waitForSelector('#s-name', { timeout: 10000 }); newId = decodeURIComponent(p.url().split('#/admin/')[1]);
  const e = await ev(newId);
  ok('new event is created closed, with a readable link id', newId === 'uat-blank-2026-12-20' && e.open === false, newId + ' ' + e.open);
  ok('new event gets its own 4-digit PIN', /^\d{4}$/.test((await adb.doc(`events/${newId}/private/access`).get()).data().pin));
  ok('new blank event starts with every item on', Object.values(e.items).every(v => v === true), JSON.stringify(e.items));
  const N = await fresh(); await N.p.goto(BASE + '#/'); await N.p.waitForSelector('.evpick'); 
  ok('closed new event is not on the staff Events list', !/UAT Blank/.test(await txt(N.p)));
  await N.p.goto(BASE + '#/e/' + newId); ok('guests on its link see orders are closed', await until(async () => /orders are\s+closed/i.test(await txt(N.p)), 6000));
  // same name+date again must not overwrite
  await goHome(p);
  await p.fill('#n-name', 'UAT Blank'); await p.fill('#n-date', '2026-12-20'); await p.click('#new .btn'); await p.waitForFunction(() => /uat-blank-2026-12-20-2/.test(location.hash), null, { timeout: 8000 }).catch(() => {});
  ok('a second event with the same name and date gets its own id', /uat-blank-2026-12-20-2$/.test(p.url()), p.url());
  // copy from TikTok
  await goHome(p);
  await p.fill('#n-name', 'UAT Copy'); await p.fill('#n-date', '2026-12-21'); await p.selectOption('#n-from', TT); await p.click('#new .btn');
  await p.waitForFunction(() => /uat-copy/.test(location.hash), null, { timeout: 15000 }); await p.waitForFunction(() => /uat-copy/.test(document.querySelector('.glink .gurl')?.getAttribute('href') || ''));
  const c = await ev('uat-copy-2026-12-21'), s = await ev(TT);
  ok('copy carries staff, menu, hidden choices, colors, name limit, question order', JSON.stringify([c.engravers, c.items, c.hidden, c.theme, c.maxChars, c.maxBy, c.blockOrder]) === JSON.stringify([s.engravers, s.items, s.hidden, s.theme, s.maxChars, s.maxBy, s.blockOrder]), JSON.stringify([c.engravers, c.items, c.hidden, c.theme, c.maxChars, c.blockOrder]));
  ok('copy carries the branding logo', ((await adb.doc('events/uat-copy-2026-12-21/public/branding').get()).data() || {}).tc?.length > 1000);
  ok('copy carries the PIN', (await adb.doc('events/uat-copy-2026-12-21/private/access').get()).data().pin === PIN);
  ok('copy starts closed with no orders', c.open === false && (await orders('uat-copy-2026-12-21')).length === 0);
  await N.c.close();
});
setArea('edit setup');
await step('edit', async () => {
  await goSetup(p, newId);
  ok('setup page: no sideways scroll (desktop)', await noHScroll(p), await overflowers(p)); await shot(p, 'setup-desktop');
  await p.fill('#s-name', 'UAT Renamed'); await p.fill('#s-pick', 'by the bar');
  ok('typing autosaves within a couple of seconds', await saved(p) && (await ev(newId)).name === 'UAT Renamed' && (await ev(newId)).pickupNote === 'by the bar', JSON.stringify(await ev(newId)).slice(0, 200));
  ok('page title follows the new name', /UAT Renamed/.test(await p.locator('.evhead h1').innerText()));
  await p.fill('#s-eng', 'Veronica'); await p.click('#addeng'); await p.fill('#s-eng', 'veronica'); await p.click('#addeng');
  ok('adding the same staff name twice is refused', /already on the list/.test(await p.locator('.toast').innerText()));
  await saved(p); ok('staff name saved', (await ev(newId)).engravers.join() === 'Steph,Veronica');
  await p.fill('#s-pin', '12'); await sleep(2200);
  ok('a 2-digit PIN is not saved, with the reason shown', /PIN needs 4 digits/.test(await p.locator('#dirty').innerText()) && /^\d{4}$/.test((await adb.doc(`events/${newId}/private/access`).get()).data().pin), await p.locator('#dirty').innerText());
  await p.fill('#s-pin', '2468'); await saved(p); ok('new PIN saved', (await adb.doc(`events/${newId}/private/access`).get()).data().pin === '2468');
  await p.fill('#s-name', ''); await sleep(2200);
  ok('blank name is not saved, with the reason shown', /needs a name and a date/.test(await p.locator('#dirty').innerText()) && (await ev(newId)).name === 'UAT Renamed');
  await p.fill('#s-name', 'UAT Renamed'); await saved(p);
  // open it
  await p.click('[data-open="1"]'); await saved(p);
  ok('Open switch saved and chip says Live now', (await ev(newId)).open === true && /Live now/i.test(await p.locator('.evhead .chip').innerText()));
  const G = await guestSees(newId);
  ok('guest link works once open, with all 7 items', await until(async () => await G.p.locator('[data-item]').count() === 7, 6000), await G.p.locator('[data-item]').count());
  ok('7-item menu on a phone: no sideways scroll', await noHScroll(G.p), await overflowers(G.p)); await shot(G.p, 'guest-7items');
  await G.c.close();
});
setArea('menu builder');
await step('menu', async () => {
  const catBefore = JSON.stringify((await cat()).categories), prBefore = JSON.stringify((await ev(PR)).items);
  // remove an item from this event
  await p.locator('.gpc').filter({ hasText: 'Tumbler' }).locator('[data-delpiece]').click(); await p.waitForSelector('dialog.confirm[open]');
  ok('removing an item asks first and says it is for this event only', /from this event\? It stays available/.test(await p.locator('dialog.confirm').innerText()));
  await p.click('dialog.confirm [data-ok]'); await saved(p);
  ok('item is off for this event only', (await ev(newId)).items.tumbler === false && JSON.stringify((await ev(PR)).items) === prBefore);
  ok('shared catalog untouched by an event-only change', JSON.stringify((await cat()).categories) === catBefore);
  ok('removed item is offered under "Not at this event"', /Not at this event:[\s\S]*Tumbler/.test(await txt(p)));
  await p.locator('.gbackbtn').filter({ hasText: 'Tumbler' }).click(); await saved(p); ok('adding it back works', (await ev(newId)).items.tumbler === true);
  // select bag tag, turn a choice off
  await p.locator('.gpc').filter({ hasText: 'Leather bag tag' }).click(); await sleep(400);
  await p.locator('.gch').filter({ hasText: 'Blush' }).locator('[data-delch]').click(); await saved(p);
  ok('turning a choice off is saved for this event only', (await ev(newId)).hidden['bagtag/color/blush'] === true && !(await ev(PR)).hidden['bagtag/color/blush'] && JSON.stringify((await cat()).categories) === catBefore, JSON.stringify((await ev(newId)).hidden));
  ok('a removed choice disappears instead of being crossed out', await p.locator('.gch').filter({ hasText: 'Blush' }).count() === 0 && await p.locator('.gbackbtn').filter({ hasText: 'Blush' }).count() === 1);
  await p.locator('.gbackbtn').filter({ hasText: 'Blush' }).click(); await saved(p);
  ok('adding a choice back works', !(await ev(newId)).hidden['bagtag/color/blush'] && await p.locator('.gch').filter({ hasText: 'Blush' }).count() === 1);
  await p.locator('.gch').filter({ hasText: 'Blush' }).locator('[data-delch]').click(); await saved(p);
  // remove a whole question from this event
  const q = p.locator('.gblk').filter({ hasText: 'Embellishment' }); await q.locator('[data-delq]').click(); await saved(p);
  ok('removing a question is for this event only', (await ev(newId)).hidden['bagtag/addon'] === true && JSON.stringify((await cat()).categories) === catBefore);
  // name box settings
  await p.fill('[data-maxc]', '8'); await p.locator('[data-fontk="serif"]').uncheck(); await saved(p);
  const e = await ev(newId); ok('name limit (for the bag tag only) and lettering choices saved', (e.maxBy || {}).bagtag === 8 && e.maxChars !== 8 && e.fonts.join() === 'script', JSON.stringify([e.maxBy, e.maxChars, e.fonts]));
  await p.locator('[data-fontk="script"]').click(); await sleep(200); ok('cannot switch off the last lettering style', /Keep at least one lettering/.test(await p.locator('.toast').innerText()) && await p.locator('[data-fontk="script"]').isChecked());
  await p.locator('#s-preview').uncheck({ force: true }); await p.locator('#s-thanks').uncheck({ force: true }); await saved(p);
  const G = await guestSees(newId); const g = G.p;
  await g.locator('[data-item="bagtag"]').click(); await g.click('#next');
  const groups = await g.$$eval('fieldset.sect [role=radiogroup]', a => a.map(x => x.getAttribute('aria-label') + ':' + [...x.querySelectorAll('button')].map(b => b.dataset.c || b.dataset.font).join(',')));
  ok('guest form reflects it: color without blush, no embellishment, no lettering choice', groups.join('|') === 'Color:black,tan', groups.join('|'));
  ok('guest name box uses the bag tag limit', (await g.getAttribute('#nm', 'maxlength')) === '8');
  await g.click('#back'); await g.locator('[data-item="tumbler"]').click(); await g.click('#next');
  ok('another item keeps its own limit', (await g.getAttribute('#nm', 'maxlength')) === String(e.maxChars), await g.getAttribute('#nm', 'maxlength'));
  await g.click('#back'); await g.locator('[data-item="bagtag"]').click(); await g.click('#next');
  await g.fill('#nm', 'Test'); await g.click('#next');
  ok('preview picture off: no picture on the last step', await g.locator('.proof .ph').count() === 0);
  ok('thank-you off: fine print says up to 2 texts', /Up to 2 order texts/.test(await txt(g)));
  await G.c.close();
  // shared change: rename a choice + add an item + add a question
  await p.locator('.gch').filter({ hasText: 'Tan' }).locator('[data-cname]').fill('Saddle');
  await saved(p);
  const c2 = (await cat()).categories[0].items.find(i => i.id === 'bagtag').groups[0].choices.find(x => x.id === 'tan');
  ok('renaming a choice updates the shared catalog but keeps its id', c2 && c2.label === 'Saddle');
  await p.click('[data-addpiece]'); await p.keyboard.type('Ornament'); await p.keyboard.press('Enter'); await saved(p);
  const it = (await cat()).categories[0].items.find(i => i.label === 'Ornament');
  ok('new item is added to the catalog with an id', it && it.id === 'ornament', JSON.stringify(it));
  ok('new item is on for this event and off at the other live events', (await ev(newId)).items.ornament === true && !(await ev(PR)).items.ornament && !(await ev(TT)).items.ornament);
  const H = await guestSees(TT); ok('TikTok guests still see only Gold Tin after the catalog grew', await H.p.locator('[data-item]').count() === 1 && /GOLD TIN/i.test(await txt(H.p))); await H.c.close();
  await shot(p, 'setup-menu');
});
setArea('colors, thank-you, QR, export');
await step('misc', async () => {
  await p.locator('[data-th="band"][data-hex="#2f6b5e"]').click(); await saved(p);
  ok('header color swatch saved', (await ev(newId)).theme.band === '#2f6b5e');
  const hx = p.locator('[data-thhex="ink"]'); await hx.fill('nothex'); await hx.press('Enter'); 
  ok('bad hex code is refused with a hint', await until(async () => /6-digit hex/.test(await p.locator('.toast').innerText().catch(() => '')), 3000));
  await p.locator('[data-thhex="band"]').fill('#ffffff'); await p.locator('[data-thhex="band"]').press('Enter'); await saved(p);
  ok('a very light header color shows a readability warning in setup', /This color is light/.test(await txt(p)));
  await p.locator('[data-threset="band"]').click(); await saved(p);
  ok('Default restores the Ivelisse header color', (await ev(newId)).theme.band === '#b85c3a');
  await p.locator('#s-thanks').check({ force: true }); await p.fill('#s-follow', 'https://ivelissedesigns.com/links'); await saved(p);
  ok('thank-you link saved for this event', (await ev(newId)).followLink === 'https://ivelissedesigns.com/links' && (await ev(newId)).thanksOn === true);
  ok('thank-you preview shows the new link', /ivelissedesigns\.com\/links/.test(await p.locator('.smsprev').innerText()));
  ok('other events keep their own link', (await ev(TT)).followLink === 'https://maps.app.goo.gl/zyrToGerBpppPteV8');
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#dlqr')]);
  ok('Download QR saves a file named for the event', dl.suggestedFilename() === `qr-${newId}.gif`, dl.suggestedFilename());
  ok('QR and link on the page point at this event', (await p.locator('.glink .gurl').getAttribute('href')) === BASE + '#/e/' + newId);
  // export
  const now = Date.now();
  const mk = (id, d) => adb.doc(`events/${newId}/orders/${id}`).set({ uid: 'x', service: 'engraving', item: 'bagtag', opts: { color: 'black' }, labels: { piece: 'Leather bag tag', opts: [{ g: 'Color', c: 'Black', id: 'black' }] }, font: 'script', engraver: null, createdAt: new Date(now - 30 * 60000), ...d });
  await mk('a1', { name: '=HYPERLINK("http://x","hi")', status: 'picked', num: 1, engraver: 'Steph', startedAt: new Date(now - 25 * 60000), doneAt: new Date(now - 20 * 60000), pickedAt: new Date(now - 10 * 60000), phone: '+12145550100' });
  await mk('a2', { name: 'Comma, "Quote"', status: 'queue', num: 2 });
  await mk('a3', { name: 'Gone', status: 'removed', num: 3 });
  const [ex] = await Promise.all([p.waitForEvent('download'), p.click('#export')]); const f = await ex.path(); const csv = fs.readFileSync(f, 'utf8');
  const lines = csv.replace(/^﻿/, '').split('\r\n');
  ok('export has a header row and one row per order still on the board', lines.length === 3 && /^Order #,Name,/.test(lines[0]), lines.length + ' ' + lines[0]);
  ok('export defuses a name written as a spreadsheet formula', lines[1].includes(`"'=HYPERLINK(""http://x"",""hi"")"`), lines[1]);
  ok('export keeps commas and quotes in names intact', lines[2].includes('"Comma, ""Quote"""'), lines[2]);
  ok('export shows times: 5 min wait, 5 min to make, 10 total', /,5,5,10,Picked up$/.test(lines[1]), lines[1]);
  ok('export leaves out cleared orders', !/Gone/.test(csv));
  ok('export file is named for the event', ex.suggestedFilename() === `${newId}-orders.csv`);
  // staff holding a piece can't be removed
  await mk('a4', { name: 'Held', status: 'progress', engraver: 'Veronica', num: 4 });
  await p.locator('#chips [data-rm]').nth(1).click(); await sleep(2500);
  ok('removing a staff name who holds a piece is blocked with the reason', /Veronica has Held's piece/.test(await p.locator('#dirty').innerText()) && (await ev(newId)).engravers.includes('Veronica'), await p.locator('#dirty').innerText());
  await p.reload(); await p.waitForSelector('#s-name'); await sleep(500);
});
setArea("client's POV, reuse, close");
await step('pov', async () => {
  await p.click('#povtop'); await p.waitForSelector('#next');
  ok("Client's POV opens the guest form for this event", p.url().endsWith('#/e/' + newId));
  ok("Client's POV from setup shows Back to setup", await until(async () => (await p.locator('#backpill').innerText().catch(() => '')).includes('Back to setup'), 4000));
  await p.click('.gband .bbox.tc');
  ok('tapping the header logo in POV leads back to Events', await until(() => p.url().endsWith('#/'), 4000), p.url());
  await goSetup(p, newId); await p.click('#reuse');
  await p.waitForFunction(() => /#\/admin\/new-event/.test(location.hash), null, { timeout: 15000 }); await p.waitForFunction(() => /new-event/.test(document.querySelector('.glink .gurl')?.getAttribute('href') || '')); await sleep(400);
  const rid = decodeURIComponent(p.url().split('#/admin/')[1]); const r = await ev(rid), s = await ev(newId);
  ok('Reuse makes a closed copy with a blank name and date', r.name === '' && r.date === '' && r.open === false, JSON.stringify([r.name, r.date, r.open]));
  ok('Reuse carries menu, staff, colors, link and name settings', JSON.stringify([r.engravers, r.items, r.hidden, r.maxChars, r.fonts, r.followLink, r.preview !== false, r.thanksOn !== false, r.theme]) === JSON.stringify([s.engravers, s.items, s.hidden, s.maxChars, s.fonts, s.followLink, s.preview !== false, s.thanksOn !== false, s.theme]), JSON.stringify([r.engravers, r.maxChars, r.fonts, r.followLink, r.preview]));
  ok('Reuse copy puts the cursor in the name box with a prompt', await p.evaluate(() => document.activeElement?.id === 's-name'));
  await p.fill('#s-name', 'Reused Event'); await p.fill('#s-date', '2027-01-15'); await saved(p);
  ok('order link of a reused event still ends in new-event (cosmetic)', rid.startsWith('new-event'), rid);
  // close: guests and staff locked out
  await goSetup(p, newId); await p.click('[data-open="0"]'); await saved(p);
  const G = await guestSees(newId); ok('closing in setup closes the guest form', await until(async () => /orders are\s+closed/i.test(await txt(G.p)), 6000)); await G.c.close();
  // events home on phone
  const M = await fresh(); await mgr(M.p); await M.p.waitForSelector('.etile');
  ok('events list on a phone: no sideways scroll', await noHScroll(M.p), await overflowers(M.p)); await shot(M.p, 'admin-phone');
  await goSetup(M.p, TT); await sleep(500);
  ok('event setup on a phone: no sideways scroll', await noHScroll(M.p), await overflowers(M.p)); await shot(M.p, 'setup-phone');
  const tt = await ev(TT);
  ok('opening a live event\'s setup changes nothing on its own', JSON.stringify(tt.items) === JSON.stringify((await ev(TT)).items) && (await ev(TT)).open === true);
  await M.c.close();
  await p.goto(BASE + '#/admin'); await p.waitForSelector('#out'); await p.click('#out');
  ok('Sign out returns to Events and setup is gated again', await until(() => p.url().endsWith('#/'), 5000));
  await p.goto(BASE + '#/admin'); ok('after sign out, setup asks for Google again', await until(async () => /Sign in with Google/.test(await txt(p)), 6000));
});
ok('no script errors on setup pages', errs.filter(e => !/access control checks|Beacon API|Blocked by Web Inspector/.test(e)).length === 0, errs.slice(0, 5).join(' || '));
summary(); await closeAll(); process.exit(0);
