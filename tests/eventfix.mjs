// Fixes after the Principal event (Dec 7):
// 1. An order that reached the server, on a phone that never heard back, is not shown as "didn't go through".
// 2. The same phone ordering the same name and item again within 10 minutes is asked first.
// 3. A really refused order (event closed) still says it didn't go through.
import { serve, ctx, page, seed, BASE, TT, closeAll, sleep, until, ok, setArea, step, summary, adb } from './lib.mjs';
await serve(); await seed();
const errs = [];
async function fill(p, name) {
  await p.goto(BASE + '#/e/' + TT); await p.waitForSelector('#next'); await sleep(800);
  if (await p.locator('.pcard.sold').count()) await p.locator('.pcard:not(.sold)').first().click();
  await p.click('#next'); await p.fill('#nm', name); await p.click('#next');
}
const orders = async name => (await adb.collection(`events/${TT}/orders`).where('name', '==', name).get()).docs;
const text = p => p.evaluate(() => document.getElementById('app').innerText);

setArea('order saved, answer lost');
await step('dropped answer', async () => {
  const c = await ctx(); const p = await page(c, errs);
  await fill(p, 'Dropped');
  // What the phone saw on weak signal: its first send landed but the answer never came back, so its automatic
  // re-send was refused ("already exists"). Reproduce it: when the send goes out, put the same order on the server
  // first (as the lost first send did), then let the phone's send through to be refused.
  let cut = 0;
  await p.route(/google\.firestore\.v1\.Firestore\/Write\/channel/, async r => {
    const body = decodeURIComponent(r.request().postData() || '');
    const m = !cut && r.request().method() === 'POST' && /Dropped/.test(body) && body.match(/events\/[^/"]+\/orders\/([A-Za-z0-9]{20})/);
    if (m) {
      cut++; const uid = (body.match(/"uid":\{"stringValue":"([^"]+)"/) || [])[1];
      await adb.doc(`events/${TT}/orders/${m[1]}`).set({ uid, name: 'Dropped', item: 'gold', service: 'tumbler', opts: {}, font: 'script', status: 'queue', engraver: null, createdAt: new Date(), clientAt: Date.now() });
      await adb.doc(`events/${TT}/public/queue`).set({ ids: (await import('firebase-admin/firestore')).FieldValue.arrayUnion(m[1]) }, { merge: true });
    }
    return r.continue();
  });
  await p.click('#send');
  await p.waitForFunction(() => location.hash.startsWith('#/o/'), null, { timeout: 10000 });
  ok('the order was on the server before the phone\'s send arrived', await until(async () => (await orders('Dropped')).length === 1, 15000) && cut === 1, cut);
  // Give the phone time to retry and (before the fix) be refused.
  let sawFail = false; const t0 = Date.now();
  while (Date.now() - t0 < 20000) { if (/didn't go through/.test(await text(p))) sawFail = true; await sleep(400); }
  ok('the guest never sees "didn\'t go through"', !sawFail);
  ok('the guest sees their order status', await until(async () => /in line/.test(await text(p)), 10000), (await text(p)).slice(0, 120));
  await sleep(3000);
  const mine = await p.evaluate(() => { const k = Object.keys(localStorage).find(x => x.startsWith('eb-mine-')); return k ? localStorage.getItem(k) : Object.keys(localStorage).join(','); });
  ok('the phone doesn\'t remember it as failed', !/"failed":"/.test(mine), mine.slice(0, 200));
  // Reopen on weak signal (the live connection can't get through for a while): it must not claim it failed.
  await p.unroute(/google\.firestore\.v1\.Firestore\/Write\/channel/);
  await p.route(/google\.firestore\.v1\.Firestore\/(Listen|Write)\/channel/, r => r.abort('connectionreset'));
  await p.reload(); let failShown = false; const t1 = Date.now();
  while (Date.now() - t1 < 6000) { if (/didn't go through/.test(await text(p))) failShown = true; await sleep(300); }
  ok('reopened on weak signal: never says "didn\'t go through"', !failShown, (await text(p)).slice(0, 120));
  await p.unroute(/google\.firestore\.v1\.Firestore\/(Listen|Write)\/channel/);
  ok('and shows the order once signal is back', await until(async () => /in line/.test(await text(p)), 20000));
  ok('only one order was saved', (await orders('Dropped')).length === 1);
  await c.close();
});

setArea('same order twice');
await step('duplicate guard', async () => {
  const c = await ctx(); const p = await page(c, errs);
  await fill(p, 'Twin'); await p.click('#send'); await p.waitForFunction(() => location.hash.startsWith('#/o/'));
  const first = await p.evaluate(() => location.hash);
  await until(async () => (await orders('Twin')).length === 1, 10000);
  await fill(p, 'twin '); await p.click('#send');
  ok('ordering the same name and item again asks first', await until(() => p.evaluate(() => !!document.querySelector('dialog.confirm[open]')), 5000));
  ok('the question names the order', /already ordered .* for twin/i.test(await p.locator('dialog.confirm p').innerText()));
  await p.click('dialog.confirm [data-back]');
  ok('"See my order" goes to the first order', await until(() => p.evaluate(h => location.hash === h, first), 5000));
  await sleep(1000); ok('nothing extra saved', (await orders('Twin')).length === 1);
  await fill(p, 'Twin'); await p.click('#send');
  await until(() => p.evaluate(() => !!document.querySelector('dialog.confirm[open]')), 5000);
  await p.click('dialog.confirm [data-ok]');
  ok('"Order another" sends a second one', await until(async () => (await orders('Twin')).length === 2, 10000));
  // A different name on the same phone is not asked.
  await fill(p, 'Someone Else'); await p.click('#send');
  ok('a different name goes straight through', await until(() => p.evaluate(() => location.hash.startsWith('#/o/')), 8000) && !(await p.evaluate(() => !!document.querySelector('dialog.confirm[open]'))));
  await c.close();
});

setArea('really refused');
await step('closed event', async () => {
  const c = await ctx(); const p = await page(c, errs);
  await fill(p, 'TooLate');
  await adb.doc(`events/${TT}`).update({ open: false });
  await p.click('#send');
  ok('a closed event still says so', await until(async () => /closed|didn't go through/i.test(await text(p)), 15000), (await text(p)).slice(0, 160));
  ok('nothing saved', (await orders('TooLate')).length === 0);
  await adb.doc(`events/${TT}`).update({ open: true });
  await c.close();
});

const real = errs.filter(e => !/Could not reach Cloud Firestore backend/.test(e)); // the test cuts the connection on purpose
ok('no page errors', !real.length, real.slice(0, 3).join(' | '));
summary(); await closeAll(); process.exit(0);
