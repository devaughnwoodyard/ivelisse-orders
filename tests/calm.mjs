// Calm screens: a new order or count arriving updates the board, guest form and status page in place
// (no rebuild, no reloaded pictures, no lost scroll), and photos with a clear background are saved on white.
import { serve, ctx, page, seed, BASE, TT, PIN, MGR, closeAll, sleep, ok, step, setArea, summary, adb, until, phoneOrder } from './lib.mjs';
await serve(); await seed();
const errs = [];
const IPAD = { viewport: { width: 1180, height: 820 }, isMobile: false, hasTouch: true, deviceScaleFactor: 1 };
async function fresh(opts) { const c = await ctx(opts); const p = await page(c, errs); return { c, p }; }
async function signIn(p, ev, name) {
  await p.goto(BASE + '#/'); await p.waitForSelector('.evpick a');
  await p.click(`.evpick a[href="#/staff/${ev}"]`); await p.waitForSelector('#pin'); await p.fill('#pin', PIN);
  await p.waitForSelector('[data-nm]', { timeout: 8000 }); await p.click(`[data-nm="${name}"]`); await p.waitForSelector('.lanes', { timeout: 8000 });
}
// Tag what's on screen now; after an update, check the same elements are still there (not rebuilt).
const tag = (p, sel) => p.evaluate(s => { let n = 0; document.querySelectorAll(s).forEach(e => { e.__keep = ++n; }); return n; }, sel);
const kept = (p, sel) => p.evaluate(s => { const a = [...document.querySelectorAll(s)]; return { all: a.length, kept: a.filter(e => e.__keep).length }; }, sel);

setArea('board stays calm');
await step('board', async () => {
  for (let i = 0; i < 8; i++) await phoneOrder(TT, 'Calm' + i);
  const { p } = await fresh(IPAD); await signIn(p, TT, 'Steph');
  await until(async () => (await p.locator('.qc').count()) >= 8, 10000);
  await sleep(1500);
  const n = await tag(p, '.boardpage, .bh, .bh img, .bh svg, .lane, .drop, .qc');
  // Scroll the page and the queue lane, like someone partway down a long line.
  await p.evaluate(() => { const d = document.querySelector('.lane.q .drop'); d.scrollTop = 120; window.scrollTo(0, 60); window.__sy = scrollY; window.__dy = d.scrollTop; });
  const before = await p.evaluate(() => ({ y: scrollY, d: document.querySelector('.lane.q .drop').scrollTop }));
  let rebuilt = 0; await p.evaluate(() => { new MutationObserver(m => m.forEach(r => r.removedNodes.forEach(x => { if (x.classList?.contains('boardpage')) window.__rb = (window.__rb || 0) + 1; }))).observe(document.getElementById('app'), { childList: true }); });
  await phoneOrder(TT, 'NewGuest');
  ok('new order appears on the board', await until(async () => (await p.locator('.qc').filter({ hasText: 'NewGuest' }).count()) === 1, 10000));
  await sleep(2000); // numbering + queue sync redraws
  const k = await kept(p, '.boardpage, .bh, .bh img, .bh svg, .lane, .drop');
  ok('board, header, logo and lanes are not rebuilt when an order arrives', k.all > 0 && k.all === k.kept, JSON.stringify(k));
  const kq = await kept(p, '.qc'); ok('existing queue cards stay in place (only the new one is added)', kq.kept === 8 && kq.all === 9, JSON.stringify(kq));
  rebuilt = await p.evaluate(() => window.__rb || 0); ok('page never torn down', rebuilt === 0, rebuilt);
  const after = await p.evaluate(() => ({ y: scrollY, d: document.querySelector('.lane.q .drop').scrollTop }));
  ok('page and lane scroll stay where they were', after.y === before.y && after.d === before.d, JSON.stringify({ before, after }));
  // Board still works after in-place updates: assign, then mark ready.
  await p.locator('.qc').filter({ hasText: 'NewGuest' }).locator('[data-who="Steph"]').click();
  ok('assign still works', await until(async () => (await p.locator('.now').filter({ hasText: 'NewGuest' }).count()) === 1, 8000));
  await p.locator('.now').filter({ hasText: 'NewGuest' }).locator('[data-ready]').click();
  ok('mark ready still works', await until(async () => (await p.locator('.rc').filter({ hasText: 'NewGuest' }).count()) === 1, 8000));
  ok('one drag handler per lane after many redraws', await p.evaluate(() => [...document.querySelectorAll('.drop')].every(d => d._srt)));
  // Find by code dialog stays open and keeps typing across an incoming order.
  await p.click('#openpk'); await p.fill('#find', 'NEW');
  await phoneOrder(TT, 'Another'); await sleep(2500);
  ok('Find by code stays open with what was typed when an order arrives', await p.evaluate(() => document.getElementById('pk').open && document.getElementById('find').value === 'NEW'));
  await p.click('#pkx');
});

setArea('guest pages stay calm');
await step('guest form', async () => {
  await adb.doc(`events/${TT}`).set({ qty: { gold: 500 } }, { merge: true });
  const { p } = await fresh(); await p.goto(BASE + '#/e/' + TT); await p.waitForSelector('#next'); await sleep(1200);
  await tag(p, '.gpage, .band, .band img, .pcard');
  await p.evaluate(() => { window.__rb = 0; new MutationObserver(m => m.forEach(r => r.removedNodes.forEach(x => { if (x.classList?.contains('page')) window.__rb++; }))).observe(document.getElementById('app'), { childList: true }); });
  for (let i = 0; i < 3; i++) { await phoneOrder(TT, 'Rush' + i); await adb.doc(`events/${TT}/public/stock`).set({ counts: { gold: 10 + i } }, { merge: true }); }
  await sleep(2000);
  const k = await kept(p, '.gpage, .band, .band img, .pcard');
  ok('order form is not rebuilt when other guests order', k.all === k.kept && await p.evaluate(() => window.__rb === 0), JSON.stringify(k));
  await adb.doc(`events/${TT}/public/stock`).set({ counts: { gold: 500 } }, { merge: true });
  ok('a piece that sells out still greys out', await until(() => p.evaluate(() => !!document.querySelector('.pcard[data-item="gold"].sold')), 8000));
  await adb.doc(`events/${TT}/public/stock`).set({ counts: { gold: 0 } }, { merge: true });
  await adb.doc(`events/${TT}`).update({ qty: {} });
});
await step('status page', async () => {
  const { p } = await fresh(); await p.goto(BASE + '#/e/' + TT); await p.waitForSelector('#next'); await sleep(800);
  if (await p.locator('.pcard.sold').count()) await p.locator('.pcard:not(.sold)').first().click();
  await p.click('#next'); await p.fill('#nm', 'Watcher'); await p.click('#next'); await p.click('#send');
  await p.waitForFunction(() => location.hash.startsWith('#/o/')); await until(() => p.evaluate(() => !!document.querySelector('.miles')), 10000); await sleep(1500);
  await tag(p, '.page, .band, .band img, .miles, .mydetails');
  await p.evaluate(() => { window.__rb = 0; new MutationObserver(m => m.forEach(r => r.removedNodes.forEach(x => { if (x.classList?.contains('page')) window.__rb++; }))).observe(document.getElementById('app'), { childList: true }); });
  for (let i = 0; i < 3; i++) await phoneOrder(TT, 'Behind' + i);
  await sleep(2500);
  const k = await kept(p, '.page, .band, .band img, .miles, .mydetails');
  ok('status page is not rebuilt when the line changes', k.all === k.kept && await p.evaluate(() => window.__rb === 0), JSON.stringify(k));
});

setArea('photos on white');
await step('transparent png', async () => {
  const { p } = await fresh({ viewport: { width: 1180, height: 820 }, isMobile: false });
  await p.goto(BASE + '#/'); await p.waitForFunction(() => window.__mgr); await p.evaluate(e => window.__mgr(e), MGR);
  await p.goto(BASE + '#/photos'); await p.reload(); await p.waitForSelector('[data-upload]', { timeout: 10000 });
  // A see-through PNG with a small dark square in the middle.
  const png = await p.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#111'; g.fillRect(80, 80, 40, 40); return c.toDataURL('image/png').split(',')[1]; });
  const key = await p.locator('[data-upload]').first().getAttribute('data-upload');
  await p.locator('[data-upload]').first().setInputFiles({ name: 'cutout.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  let data; await until(async () => { const d = (await adb.doc('photos/' + key).get()).data(); data = d?.data; return data && data.startsWith('data:image/jpeg') && d.by === MGR; }, 10000);
  const px = await p.evaluate(async src => { const im = new Image(); im.src = src; await im.decode(); const c = document.createElement('canvas'); c.width = im.width; c.height = im.height; const g = c.getContext('2d'); g.drawImage(im, 0, 0); const a = g.getImageData(3, 3, 1, 1).data, m = g.getImageData(100, 100, 1, 1).data; return { corner: [...a].slice(0, 3), mid: [...m].slice(0, 3) }; }, data);
  ok('clear background is saved white, not black', px.corner.every(v => v > 245), JSON.stringify(px));
  ok('the piece itself keeps its color', px.mid.every(v => v < 40), JSON.stringify(px));
});

ok('no page errors', !errs.length, errs.slice(0, 3).join(' | '));
summary(); await closeAll(); process.exit(0);
