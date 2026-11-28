// Home-screen launch timing on a weak phone connection. Every request (app files, fonts, Firebase, database) gets
// LAT ms of delay, like weak cell signal. Measures first launch and the usual case: a later launch with the app cached.
import { serve, ctx, page, seed, BASE, TT, PIN, closeAll, sleep, until, net, ENGINE } from './lib.mjs';
await serve(); await seed();
const LAT = +(process.env.LAT || 400);
async function phone() {
  const c = await ctx({ serviceWorkers: 'allow' }); const n = await net(c); await n.set('slow', { ms: LAT });
  await c.route(u => /localhost:51\d\d|gstatic|cdnjs|fonts\./.test(String(u)), async r => { await sleep(LAT); return r.fallback(); });
  return { c, p: await page(c, []) };
}
const time = async (p, url, sel) => { const t0 = Date.now(); await p.goto(url, { waitUntil: 'commit' }); const okk = await until(() => p.locator(sel).count(), 60000, 50); return okk ? Date.now() - t0 : 'timeout'; };
const out = {};
{ // staff home-screen app: opens on Events
  const { c, p } = await phone();
  out.staffFirst = await time(p, BASE, '.evpick a');
  await sleep(3000); await p.close(); // app swiped away; caches stay
  const runs = []; for (let i = 0; i < 3; i++) { const q = await page(c, []); runs.push(await time(q, BASE, '.evpick a')); await sleep(1500); await q.close(); }
  out.staffLater = runs;
  // straight onto a board the iPad signed into before
  const q = await page(c, []); await q.goto(BASE + '#/'); await q.waitForSelector('.evpick a'); await q.click(`.evpick a[href="#/staff/${TT}"]`); await q.fill('#pin', PIN); await q.waitForSelector('[data-nm]'); await q.click('[data-nm="Steph"]'); await q.waitForSelector('.lanes'); await sleep(2000); await q.close();
  const b = await page(c, []); out.boardLater = await time(b, BASE + '#/board/' + TT, '.lanes .qc, .lanes .note'); await c.close();
}
{ // guest scanning the QR: first visit and a second visit
  const { c, p } = await phone();
  out.guestFirst = await time(p, BASE + '#/e/' + TT, '#next'); await sleep(3000); await p.close();
  const q = await page(c, []); out.guestLater = await time(q, BASE + '#/e/' + TT, '#next'); await c.close();
}
console.log(ENGINE, `latency ${LAT} ms per request:`, JSON.stringify(out));
await closeAll(); process.exit(0);
