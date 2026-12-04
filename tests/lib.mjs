import http from 'node:http'; import { fileURLToPath } from 'node:url'; import netmod from 'node:net'; import fs from 'node:fs'; import path from 'node:path';
import { chromium, webkit } from 'playwright';
export const ENGINE = process.env.ENGINE || 'chromium';
import { initializeApp as adminInit } from 'firebase-admin/app';
import { getFirestore, FieldValue, Timestamp } from 'firebase-admin/firestore';
import { docOf } from './un.mjs';
process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SITE = process.env.SITE || path.resolve(HERE, '..');
export const OUT = path.join(HERE, 'out');
export const PORT = +(process.env.PORT || 5173);
export const BASE = `http://localhost:${PORT}/`;
adminInit({ projectId: 'ivelisse-board' });
export const adb = getFirestore();
export const FV = FieldValue;
export const TS = Timestamp;
const NM = path.join(HERE, 'node_modules');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
function patchApp(src) {
  const a = src;
  src = src.replace("signInWithPopup, signOut }", "signInWithPopup, signOut, connectAuthEmulator, signInWithCredential }");
  src = src.replace(/(getDocFromServer, Timestamp, deleteDoc[^\n]*)\n\}/, "$1, connectFirestoreEmulator\n}");
  src = src.replace("const auth = getAuth(fb);", "const auth = getAuth(fb); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });");
  src = src.replace(/(localCache: staffView[^\n]*\n\}\);)/, "$1\nconnectFirestoreEmulator(db, '127.0.0.1', window.__FSPORT || 8080);\nwindow.__mgr = email => signInWithCredential(auth, GoogleAuthProvider.credential(JSON.stringify({ sub: email, email, email_verified: true })));\nwindow.__uid = () => auth.currentUser && auth.currentUser.uid;window.__out=()=>signOut(auth);");
  if (!src.includes('connectFirestoreEmulator(db') || !src.includes('connectAuthEmulator(auth,') || !/deleteDoc[^\n]*connectFirestoreEmulator\n\}/.test(src)) throw new Error('patch failed');
  return src;
}
let server;
export function serve() {
  return new Promise(res => {
    server = http.createServer((req, rsp) => {
      let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
      const f = path.join(SITE, p);
      if (!f.startsWith(SITE) || !fs.existsSync(f)) { rsp.writeHead(404); return rsp.end('nf'); }
      let body = fs.readFileSync(f);
      if (p === '/app.js') body = Buffer.from(patchApp(body.toString()));
      rsp.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store' }); rsp.end(body);
    }).listen(PORT, '127.0.0.1', res);
  });
}
export const stop = () => server && server.close();
let browser;
export async function ctx(opts = {}) {
  if (!browser) browser = ENGINE === 'webkit' ? await webkit.launch() : await chromium.launch({ args: ['--proxy-bypass-list=<-loopback>', '--no-proxy-server'] });
  const base = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, serviceWorkers: 'block' };
  if (ENGINE !== 'webkit') base.permissions = ['clipboard-read', 'clipboard-write'];
  else base.userAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
  const o = { ...opts }; if (ENGINE === 'webkit') { delete o.permissions; if (o.isMobile === false) delete o.isMobile; }
  const c = await browser.newContext({ ...base, ...o });
  await c.route(/^https?:\/\/(?!localhost|127\.0\.0\.1)/, r => {
    const u = r.request().url(); let m;
    if ((m = u.match(/gstatic\.com\/firebasejs\/10\.12\.2\/(firebase-[\w-]+\.js)/))) return r.fulfill({ path: `${NM}/firebase/${m[1]}`, contentType: 'text/javascript' });
    if (/Sortable\.min\.js/.test(u)) return r.fulfill({ path: `${NM}/sortablejs/Sortable.min.js`, contentType: 'text/javascript' });
    if (/qrcode\.min\.js/.test(u)) return r.fulfill({ path: `${NM}/qrcode-generator/dist/qrcode.js`, contentType: 'text/javascript' });
    if (/fonts\.googleapis/.test(u)) return r.fulfill({ body: '', contentType: 'text/css' });
    return r.abort();
  });
  return c;
}
export async function page(c, errs) {
  const p = await c.newPage();
  p.on('pageerror', e => errs && errs.push('pageerror: ' + e.message));
  p.on('console', m => { if (m.type() === 'error' && errs && !/Failed to load resource|ERR_FAILED|ERR_INTERNET|net::/.test(m.text())) errs.push('console: ' + m.text().slice(0, 300)); });
  p.on('dialog', d => d.accept().catch(() => {}));
  return p;
}
export const closeAll = async () => { if (browser) await browser.close(); stop(); };
// ---- results
export const R = []; let area = '';
export const setArea = a => { area = a; };
export function ok(name, cond, detail = '') { R.push({ area, name, pass: !!cond, detail: cond ? '' : String(detail).slice(0, 400) }); console.log(`${cond ? 'PASS' : 'FAIL'}  [${area}] ${name}${cond ? '' : '  -> ' + String(detail).slice(0, 400)}`); return !!cond; }
export async function step(name, fn) { try { const r = await fn(); return r; } catch (e) { ok(name, false, 'threw: ' + e.message.split('\n')[0]); } }
export const summary = file => { const f = R.filter(x => !x.pass); console.log(`\n== ${R.length - f.length}/${R.length} passed`); f.forEach(x => console.log('  FAIL', x.area, '|', x.name, '|', x.detail)); if (file) fs.writeFileSync(file, JSON.stringify(R, null, 1)); };
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export async function until(fn, ms = 8000, every = 150) { const t = Date.now(); for (;;) { try { const v = await fn(); if (v) return v; } catch (e) {} if (Date.now() - t > ms) return false; await sleep(every); } }
// no sideways scroll
export const noHScroll = p => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
export const overflowers = p => p.evaluate(() => [...document.querySelectorAll('body *')].filter(e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + 1 && getComputedStyle(e).position !== 'fixed'; }).slice(0, 5).map(e => e.tagName + '.' + e.className + ':' + Math.round(e.getBoundingClientRect().right)));
// ---- seed
const fix = v => { if (v && typeof v === 'object') { if ('__ts' in v) return TS.fromDate(new Date(v.__ts)); if (Array.isArray(v)) return v.map(fix); return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fix(x)])); } return v; };
export const MGR = 'manager@example.com';
export const PIN = '4321';
export async function wipe() {
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/ivelisse-board/databases/(default)/documents', { method: 'DELETE' });
}
const dayFromToday = n => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export async function seed() {
  await wipe();
  await adb.doc('staff/' + MGR).set({ ok: true }); await adb.doc('staff/owner@example.com').set({ ok: true });
  const fx = JSON.parse(fs.readFileSync(path.join(HERE, 'fixtures.json')));
  await adb.doc('config/catalog').set(fix(fx.catalog));
  await adb.doc('config/followup').set({ link: 'https://maps.app.goo.gl/zyrToGerBpppPteV8' });
  for (const d of fx.photos) { const { id, ...r } = d; await adb.doc('photos/' + id).set(fix(r)); }
  for (const e of fx.events) {
    const { id, public: pub, ...r } = e;
    // Dates follow today, so "nearest event first" never flips as the calendar moves: TikTok is today, Principal is in 6 days.
    if (id === TT) r.date = dayFromToday(0); else if (id === PR) r.date = dayFromToday(6);
    await adb.doc('events/' + id).set(fix(r));
    await adb.doc(`events/${id}/private/access`).set({ pin: PIN });
    for (const [did, x] of Object.entries(pub)) await adb.doc(`events/${id}/public/${did}`).set(fix(x));
  }
}
export const TT = 'tiktok-popcorn-2026-12-01', PR = 'principal-event-2026-12-07';
export const orders = async ev => (await adb.collection(`events/${ev}/orders`).get()).docs.map(d => ({ id: d.id, ...d.data() }));
export const shot = (p, name) => { fs.mkdirSync(path.join(OUT, 'shots'), { recursive: true }); return p.screenshot({ path: path.join(OUT, 'shots', name + '.png'), fullPage: false }).catch(() => {}); };

// ---- network conditions for one device (its own context). Only the database and sign-in traffic is affected.
// good | slow {ms} | lossy {p, ms} | dead (requests hang with no reply, like overloaded venue Wi-Fi) | offline
// A relay between one device and the database. "Frozen" = connections stay open but no bytes move either way.
async function relay() {
  const pairs = new Set(); let frozen = false; const stats = { conns: 0 };
  const srv = netmod.createServer(cl => {
    const up = netmod.connect(8080, '127.0.0.1'); const pr = { cl, up }; pairs.add(pr);
    const end = () => { pairs.delete(pr); cl.destroy(); up.destroy(); };
    cl.on('error', end); up.on('error', end); cl.on('close', end); up.on('close', end);
    stats.conns++;
    if (frozen) { cl.pause(); up.pause(); } else { cl.pipe(up); up.pipe(cl); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  return { stats, port: srv.address().port, freeze() { frozen = true; for (const p of pairs) { p.cl.unpipe(p.up); p.up.unpipe(p.cl); p.cl.pause(); p.up.pause(); } },
    thaw() { frozen = false; for (const p of [...pairs]) { p.cl.destroy(); p.up.destroy(); } }, close() { srv.close(); } };
}
export async function net(c) {
  let mode = 'good', o = {}; const held = []; const st = { aborted: 0, delayed: 0, held: 0 };
  const rl = await relay(); await c.addInitScript(p => { window.__FSPORT = p; }, rl.port);
  await c.route(u => /^http:\/\/127\.0\.0\.1:(8080|9099|\d{4,5})\//.test(String(u)) && !/:5173|:5174/.test(String(u)), async r => {
    const m = mode, opt = o;
    if (m === 'offline') { st.aborted++; return r.abort('internetdisconnected').catch(() => {}); }
    if (m === 'dead') { st.held++; return new Promise(res => held.push({ r, res })); }
    if (m === 'lossy' && Math.random() < (opt.p ?? 0.3)) { st.aborted++; return r.abort('connectionreset').catch(() => {}); }
    const ms = m === 'slow' || m === 'lossy' ? (opt.ms ?? 0) : 0;
    if (ms) { st.delayed++; await sleep(ms * (0.6 + Math.random() * 0.8)); }
    return r.continue().catch(() => {});
  });
  return {
    st, rl,
    async set(m, opt = {}) {
      const was = mode; mode = m; o = opt;
      if (m === 'dead') rl.freeze(); else if (was === 'dead') rl.thaw();
      await c.setOffline(m === 'offline');
      if (m !== 'dead') { // hung requests finally time out, like a real dead connection
        const h = held.splice(0); for (const x of h) { x.r.abort('timedout').catch(() => {}); x.res(); }
      }
    },
    get mode() { return mode; }
  };
}

// ---- lightweight guest phones: the same sign-in, rules and writes as the order form, without a browser each.
import { initializeApp as cInit } from 'firebase/app';
import { getAuth as cAuth, connectAuthEmulator as cAuthEmu, signInAnonymously as cAnon } from 'firebase/auth';
import { initializeFirestore as cFs, connectFirestoreEmulator as cFsEmu, doc as cDoc, writeBatch as cBatch, arrayUnion as cUnion, serverTimestamp as cTs, terminate as cTerm } from 'firebase/firestore';
let phoneN = 0;
export async function phoneOrder(ev, name) {
  const app = cInit({ apiKey: 'x', projectId: 'ivelisse-board', authDomain: 'x' }, 'phone' + (++phoneN));
  const au = cAuth(app); cAuthEmu(au, 'http://127.0.0.1:9099', { disableWarnings: true });
  const fs = cFs(app, { experimentalForceLongPolling: true }); cFsEmu(fs, '127.0.0.1', 8080);
  const u = (await cAnon(au)).user;
  const id = Math.random().toString(36).slice(2, 12) + Math.random().toString(36).slice(2, 12);
  const b = cBatch(fs);
  b.set(cDoc(fs, 'events', ev, 'orders', id), { uid: u.uid, service: 'engraving', item: 'gold', opts: { addon: 'none', 'placement-2': 'lid' }, labels: { piece: 'Gold Tin', opts: [] }, font: 'script', name, status: 'queue', engraver: null, createdAt: cTs(), clientAt: Date.now() });
  b.set(cDoc(fs, 'events', ev, 'public', 'queue'), { ids: cUnion(id), updatedAt: cTs() }, { merge: true });
  await b.commit(); cTerm(fs).catch(() => {});
  return id;
}
