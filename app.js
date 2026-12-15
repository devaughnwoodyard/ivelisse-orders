import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, signInAnonymously, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signOut } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import {
  initializeFirestore, persistentLocalCache, persistentSingleTabManager, memoryLocalCache, disableNetwork, enableNetwork,
  doc, collection, setDoc, updateDoc, getDoc, getDocs, getDocFromCache, getDocsFromCache, onSnapshot, query, orderBy, serverTimestamp, writeBatch, arrayUnion, getDocFromServer, Timestamp, deleteDoc, runTransaction
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
// Staff pages (board/admin) keep an offline cache owned by this tab so moves survive Wi-Fi drops.
// Guest pages use an in-memory cache: a direct live connection with no cross-tab relay, so updates land in about a second.
// Guest pages are the order form (#/e), status page (#/o) and the general link (#/go); everything else is staff
// (Events home, PIN, board, setup), which is also how the home-screen app opens.
const staffView = !/^#\/(e|o|go)(\/|$)/.test(location.hash);
const db = initializeFirestore(fb, {
  // Long-polling instead of a streaming connection: venue Wi-Fi, proxies and some phone/browser filters
  // buffer streams, which delays live updates by many seconds.
  experimentalForceLongPolling: true,
  // The first staff window keeps the offline copy (the home-screen app is always one window). Extra Safari tabs
  // run on their own connection, so each signs in and shows its own Live status.
  localCache: staffView ? persistentLocalCache({ tabManager: persistentSingleTabManager() }) : memoryLocalCache()
});

// ---------- weak signal ----------
// Venue Wi-Fi often stays "connected" while nothing gets through. Reads that should be quick get a time limit,
// and when one runs out (or the phone says it's back online) the connection is restarted instead of waiting
// out the SDK's slow retry.
const timeout = (p, ms) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(Object.assign(new Error('timeout'), { code: 'timeout' })), ms))]);
let kicking = null, lastKick = 0, lastLive = 0;
// Restart at most once every 45 s on its own (a busy server answers slowly; restarting more often cuts off saves).
function kickNetwork(force = false) {
  if (kicking || (!force && Date.now() - lastKick < 45000)) return kicking;
  lastKick = Date.now();
  kicking = disableNetwork(db).then(() => enableNetwork(db)).catch(() => {}).finally(() => { kicking = null; });
  return kicking;
}
addEventListener('online', () => kickNetwork(true));
// A real round trip to the server: a tiny record no page listens to (a listened-to record answers from the phone's copy).
// First-load reads on a lossy connection: one dropped request shouldn't mean "can't connect". Try up to 3 times.
async function retry(fn, n = 3) {
  for (let i = 0; ; i++) {
    try { return await fn(); }
    catch (e) { if (i >= n - 1 || e.code === 'permission-denied' || e.code === 'not-found') throw e; await new Promise(r => setTimeout(r, 600 * (i + 1))); }
  }
}
const ping = (ms = 8000) => timeout(getDocFromServer(doc(db, 'config', 'ping')), ms);
// Something just arrived from the server: the connection is alive.
const heardServer = s => { if (s && !s.metadata.fromCache) lastLive = Date.now(); };
// Dead-air watch for a page: every 10 s, unless the server was heard from in the last 15 s, check with a ping.
// Two misses in a row (not counting misses caused by a restart) = weak signal: tell the page, restart the connection.
function signalWatch(onChange) {
  let fails = 0, stalled = false;
  const set = v => { if (stalled !== v) { stalled = v; onChange(v); } };
  timers.push(setInterval(async () => {
    if (document.visibilityState !== 'visible') return;
    if (Date.now() - lastLive < 15000) { fails = 0; return set(false); }
    const started = Date.now();
    try { await ping(); lastLive = Date.now(); fails = 0; set(false); }
    catch (e) { if (lastKick >= started - 5000) return; if (++fails >= 2) { set(true); kickNetwork(); } }
  }, 10000));
}

// ---------- catalog ----------
// One shared catalog in /config/catalog: categories → pieces → option groups → choices.
// Each event turns pieces and single choices on or off. Ids never change once made, so
// old orders and photos keep matching when a label is renamed.
const DETAIL = () => ({ id: 'addon', label: 'Embellishment', swatch: false, choices: [{ id: 'none', label: 'None' }, { id: 'stars', label: 'Stars' }, { id: 'heart', label: 'Heart' }, { id: 'flowers', label: 'Flowers' }] });
// Little drawings on the embellishment pills.
const EMB_ICON = {
  stars: '<svg class="embi" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2l2.6 6.6L21 9l-5 4.4L17.6 21 12 17.3 6.4 21 8 13.4 3 9l6.4-.4z" fill="currentColor"/></svg>',
  heart: '<svg class="embi" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21C5 15.5 2 12.3 2 8.5 2 5.4 4.4 3 7.4 3c1.8 0 3.5.9 4.6 2.3C13.1 3.9 14.8 3 16.6 3 19.6 3 22 5.4 22 8.5c0 3.8-3 7-10 12.5z" fill="currentColor"/></svg>',
  flowers: '<svg class="embi" viewBox="0 0 24 24" aria-hidden="true"><g fill="currentColor"><circle cx="12" cy="6" r="3.6"/><circle cx="17.7" cy="10.2" r="3.6"/><circle cx="15.5" cy="17" r="3.6"/><circle cx="8.5" cy="17" r="3.6"/><circle cx="6.3" cy="10.2" r="3.6"/></g><circle cx="12" cy="12" r="2.6" fill="#fff"/></svg>',
  heart_outline: ''
};
const embIcon = (g, c) => g && g.id === 'addon' ? (EMB_ICON[c.id] || '') : '';
const DEFAULT_CATALOG = { categories: [
  { id: 'engraving', label: 'Engraving', items: [
    { id: 'bagtag', label: 'Leather bag tag', material: 'leather', preview: 'bagtag', groups: [
      { id: 'color', label: 'Color', swatch: true, choices: [{ id: 'black', label: 'Black', color: '#1d1b1a' }, { id: 'tan', label: 'Tan', color: '#a86b43' }, { id: 'blush', label: 'Blush', color: '#d9aa98' }] }, DETAIL()] },
    { id: 'tumbler', label: 'Tumbler', material: 'stainless steel', preview: 'tumbler', groups: [
      { id: 'color', label: 'Color', swatch: true, choices: [{ id: 'black', label: 'Black', color: '#1d1b1a' }, { id: 'white', label: 'White', color: '#efece6' }, { id: 'terracotta', label: 'Terracotta', color: '#b9623f' }] }, DETAIL()] }] },
  { id: 'calligraphy', label: 'Calligraphy', items: [] }] };
let CAT = DEFAULT_CATALOG, catLoading = null;
// Saved catalogs keep their old wording; rename the two defaults in place (only when untouched).
function relabel(cat) {
  cat.categories.forEach(c => (c.items || []).forEach(it => (it.groups || []).forEach(g => {
    if (g.id === 'addon' && g.label === 'Detail') g.label = 'Embellishment';
    if (g.id === 'addon') g.choices.forEach(x => { if (x.id === 'none' && x.label === 'Name only') x.label = 'None'; });
    if (g.id === 'color' && g.label === 'Leather') g.label = 'Color';
  })));
}
// The built-in menu above is only a fallback for a brand-new database. If the saved menu can't be read
// (no signal), loading fails and the page offers Try again, instead of showing guests the wrong menu.
function loadCatalog(force = false) {
  if (!catLoading || force) catLoading = retry(() => getDoc(doc(db, 'config', 'catalog')))
    .then(s => { const c = s.exists() && s.data().categories; if (Array.isArray(c)) { CAT = { categories: c }; relabel(CAT); } })
    .catch(e => { catLoading = null; throw e; });
  return catLoading;
}
const FONTS = { script: 'Script', serif: 'Print' };
// Board cards: PRINT in caps so it stands out at the engraving table; script stays lowercase.
const fontTag = k => k === 'serif' ? 'PRINT' : (FONTS[k] || '').toLowerCase();
const SWATCH = { black: '#1d1b1a', tan: '#a86b43', blush: '#d9aa98', white: '#efece6', terracotta: '#b9623f' };
const STATUS_LABEL = { queue: 'Waiting', progress: 'Engraving', done: 'Ready for pickup', picked: 'Picked up' };
const WAVE = w => `<svg class="wave" viewBox="0 0 ${w} 24" preserveAspectRatio="none" aria-hidden="true"><path d="M0 15 C ${w * .23} 0 ${w * .44} 28 ${w * .64} 11 S ${w * .92} 5 ${w} 15 L${w} 24 L0 24Z" fill="#fff8f0"/></svg>`;
const LOGO = `<img class="logo" src="logo.png" alt="Ivelisse Designs">`;
// Instagram link, top right of every guest-facing header.
const IG = `<a class="iglink" href="https://www.instagram.com/ivelissedesigns/" target="_blank" rel="noopener" aria-label="Ivelisse Designs on Instagram"><svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="3" width="18" height="18" rx="5"/><circle cx="12" cy="12" r="4.2"/><circle cx="17.4" cy="6.6" r="1.1" fill="currentColor" stroke="none"/></svg></a>`;

// ---------- helpers ----------
const $app = document.getElementById('app');
// Live pages (board, guest form, status) redraw by changing only what's different instead of rebuilding the page.
// Pictures don't reload, scroll and focus stay put, and nothing jumps when a new order or count arrives.
// Nothing changed = nothing touched. A page built some other way (innerHTML) gets a full morph next time.
function paint(el, html, force = false) {
  if (!force && el._painted === html && el.firstChild && el.firstChild === el._paintedFirst) return;
  if (!el.firstChild) el.innerHTML = html;
  else { const t = document.createElement('template'); t.innerHTML = html; morphKids(el, t.content); }
  el._painted = html; el._paintedFirst = el.firstChild;
}
const sameNode = (a, b) => a.nodeType === b.nodeType && a.nodeName === b.nodeName &&
  (a.nodeType !== 1 || (a.id === b.id && a.getAttribute('data-id') === b.getAttribute('data-id')));
function morphKids(a, b) {
  const an = [...a.childNodes], bn = [...b.childNodes];
  bn.forEach((n, i) => { const o = an[i]; if (!o) a.appendChild(n); else if (sameNode(o, n)) morphNode(o, n); else a.replaceChild(n, o); });
  for (let i = bn.length; i < an.length; i++) an[i].remove();
}
function morphNode(o, n) {
  if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; return; }
  const keepOpen = o.tagName === 'DIALOG' && o.open;
  for (const { name } of [...o.attributes]) if (!n.hasAttribute(name) && !(keepOpen && name === 'open')) o.removeAttribute(name);
  for (const { name, value } of [...n.attributes]) if (o.getAttribute(name) !== value) o.setAttribute(name, value);
  // A field someone is typing in keeps what they typed; others show the fresh value.
  if ((o.tagName === 'INPUT' || o.tagName === 'TEXTAREA') && o !== document.activeElement) { const v = n.getAttribute('value') ?? n.textContent ?? ''; if (o.tagName === 'INPUT' && o.value !== v) o.value = v; }
  if (o.tagName !== 'TEXTAREA') morphKids(o, n);
}
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const shortId = id => id.slice(-4).toUpperCase();
// Order number shown everywhere: 01, 02, … per event (set by the board); older orders without one keep their 4-letter code.
const orderNo = o => o && o.num ? String(o.num).padStart(2, '0') : shortId(o.id);
// Guests only ever see the real order number; until it lands (a second or two) they see a placeholder, not the short code.
const guestNo = o => o && o.num ? String(o.num).padStart(2, '0') : '';
// US mobile numbers only: returns +1XXXXXXXXXX, '' when empty, or null when it isn't a valid US number.
// A US number is 10 digits, or 11 with a leading 1.
// Texts only go to US numbers, so anything else is refused here instead of being saved and never texted.
const normPhone = v => {
  const raw = String(v || '').trim(); if (!raw) return '';
  const d = raw.replace(/\D/g, '');
  if (d.length === 11 && d[0] === '1') return /^1[2-9]\d{2}[2-9]\d{6}$/.test(d) ? '+' + d : null;
  if (d.length === 10) return /^[2-9]\d{2}[2-9]\d{6}$/.test(d) ? '+1' + d : null;
  return null;
};
const fmtPhone = e => { const d = String(e || '').replace(/^\+1/, ''); return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : e; };
const fmtDate = d => { if (!d) return ''; const t = new Date(d + 'T12:00:00'); return isNaN(t) ? d : t.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
const fmtTime = d => d ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).toLowerCase() : '';
const tsDate = t => (t && typeof t.toDate === 'function') ? t.toDate() : (typeof t === 'number' ? new Date(t) : null);
let unsubs = [], timers = [];
// Per-event colors for the guest pages: header band and buttons. Defaults are the Ivelisse colors.
const THEME_DEFAULT = { band: '#b85c3a', ink: '#a9532f' };
const THEME_SWATCHES = ['#b85c3a', '#a9532f', '#8a5341', '#be836f', '#d9aa98', '#c0392b', '#8e1b2e', '#6b2737', '#7a4069', '#4b2e5a',
  '#2c3e66', '#1f4e79', '#2f6f8f', '#2f6b5e', '#3f6b4a', '#6b7a3a', '#b08d3c', '#c98a2b', '#5b4636', '#3a3a3a', '#1d1b1a', '#9aa3a8'];
const hexOk = h => /^#[0-9a-f]{6}$/i.test(h || '');
const themeOf = ev => ({ band: hexOk(ev?.theme?.band) ? ev.theme.band : THEME_DEFAULT.band, ink: hexOk(ev?.theme?.ink) ? ev.theme.ink : THEME_DEFAULT.ink });
// Too light for white text on top of it?
const tooLight = h => { const n = parseInt(h.slice(1), 16), c = [n >> 16, (n >> 8) & 255, n & 255].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }); return .2126 * c[0] + .7152 * c[1] + .0722 * c[2] > .4; };
// Text and icons on the header: white, or dark when the header color is light (a white header, say).
const onBand = h => tooLight(h) ? '#2b2522' : '#fff';
function applyTheme(ev) { const r = document.documentElement.style, m = document.querySelector('meta[name="theme-color"]');
  if (!ev) { r.removeProperty('--band'); r.removeProperty('--onband'); r.removeProperty('--ink'); if (m) m.content = THEME_DEFAULT.band; return; }
  const t = themeOf(ev); r.setProperty('--band', t.band); r.setProperty('--onband', onBand(t.band)); r.setProperty('--ink', t.ink); if (m) m.content = t.band; }
const cleanup = () => { applyTheme(null); document.querySelectorAll('.toast').forEach(t => t.remove()); photoRerender = null; unsubs.forEach(u => { try { u(); } catch (e) {} }); unsubs = []; timers.forEach(clearInterval); timers = []; };
function toast(msg, action) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button type="button">${esc(action.label)}</button>` : ''}`;
  if (action) t.querySelector('button').onclick = () => { action.run(); t.remove(); };
  document.body.appendChild(t); setTimeout(() => t.remove(), action ? (action.ms || 10000) : 2800);
}
const baseUrl = () => location.href.split('#')[0];
function driveToDirect(url) {
  const m = String(url).match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:export=\w+&)?id=)([\w-]{20,})/);
  return m ? `https://lh3.googleusercontent.com/d/${m[1]}=w900` : String(url).trim();
}
const allPieces = () => CAT.categories.flatMap(c => c.items.map(it => ({ cat: c, it })));
const pieceDef = id => allPieces().find(p => p.it.id === id) || null;
// Orders before the catalog change stored color/addon directly instead of opts.
const optsOf = o => o.opts || { color: o.color, addon: o.addon };
// An event lists the pieces it offers (new catalog pieces don't appear in it by surprise) and the choices it hides.
const offered = (ev, id) => !ev?.items || ev.items[id] === true;
const choicesFor = (ev, it, g) => g.choices.filter(c => !(ev?.hidden || {})[`${it.id}/${g.id}/${c.id}`]);
// Questions this event asks (an event can leave a question out without deleting it).
const groupsFor = (ev, it) => it.groups.filter(g => !(ev?.hidden || {})[`${it.id}/${g.id}`]);
// Stock: each event can cap how many of a piece it takes (optional) and mark a piece sold out by hand.
// The order counts live in events/<id>/public/stock, kept by the server as orders come in.
const limitOf = (ev, id) => { const n = Math.floor(+(ev?.qty || {})[id]); return n > 0 ? n : null; };
const orderedOf = (stock, id) => +((stock?.counts || {})[id]) || 0;
// Almost gone: a limit is set and fewer than 10% of it are left (but not sold out).
const almostGone = (ev, stock, id) => { const lim = limitOf(ev, id); if (lim == null || soldOutOf(ev, stock, id)) return false; return (lim - orderedOf(stock, id)) < lim * 0.1; };
const soldOutOf = (ev, stock, id) => !!(ev?.soldOut || {})[id] || (limitOf(ev, id) != null && orderedOf(stock, id) >= limitOf(ev, id));
const stockRef = id => doc(db, 'events', id, 'public', 'stock');
// Which of the three order texts this event sends. Each one has its own switch in event setup.
const textsOn = ev => ({ placed: ev?.textPlacedOn !== false, ready: ev?.textReadyOn !== false, thanks: ev?.thanksOn !== false });
const firstOpts = (ev, it) => Object.fromEntries(it.groups.map(g => [g.id, (choicesFor(ev, it, g)[0] || g.choices[0] || {}).id]));
const pieceLabel = o => o.labels?.piece || pieceDef(o.item)?.it.label || o.item || '';
function choiceLabels(o) { // [{ g: group label, c: choice label, id }]
  if (o.labels?.opts) return o.labels.opts;
  const p = pieceDef(o.item), op = optsOf(o);
  if (!p) return Object.entries(op).filter(([, v]) => v).map(([g, v]) => ({ g, c: v, id: v }));
  return p.it.groups.filter(g => op[g.id] != null).map(g => { const ch = g.choices.find(c => c.id === op[g.id]); return { g: g.label, c: ch ? ch.label : op[g.id], id: op[g.id] }; });
}
// Example photos live in /photos/{key}, shared by every event. A piece's photos follow its first two
// option groups: piece_choice1, or piece_choice1_choice2 (a "none" second choice uses the shorter key).
// Each photo is fetched the first time a screen needs it, so a guest's phone only downloads what it shows.
const photoLib = {};       // key -> image data URL, or null once we know there is none
let photoRerender = null;  // the open page's redraw, run when a photo arrives
// How each photo sits in its square frame: z = zoom (1 = full width), x/y = offset in % of the frame.
const photoFits = {};
const fitVars = f => `--z:${+(f && f.z) || 1};--x:${+(f && f.x) || 0};--y:${+(f && f.y) || 0}`;
const photoImg = (src, key) => `<img class="pfit" src="${esc(src)}" alt="" loading="lazy" style="${fitVars(photoFits[key])}">`;
function takePhoto(key, s) { const d = s.exists() ? s.data() : null; photoLib[key] = d ? (d.data || null) : null; photoFits[key] = d ? (d.fit || null) : null; }
let photoTimer = null;
// Photos are per event: events/{id}/public/photo_{key}. An event without its own photo for a key
// falls back to the shared library in /photos/{key}. Copying an event copies its photos.
let photoEvent = null; const photoOwn = {};
const evPhotoRef = (e, k) => doc(db, 'events', e, 'public', 'photo_' + k);
function setPhotoEvent(id) { if (id === photoEvent) return; photoEvent = id || null; [photoLib, photoFits, photoOwn].forEach(m => Object.keys(m).forEach(k => delete m[k])); }
async function fetchPhoto(key) {
  if (photoEvent) { const e = await getDoc(evPhotoRef(photoEvent, key)); if (e.exists()) { photoOwn[key] = true; return e; } }
  photoOwn[key] = false; return getDoc(doc(db, 'photos', key));
}
function requestPhoto(key) {
  if (key in photoLib) return;
  photoLib[key] = undefined;
  fetchPhoto(key).then(s => {
    takePhoto(key, s);
    if (photoLib[key]) { clearTimeout(photoTimer); photoTimer = setTimeout(() => photoRerender && photoRerender(), 60); }
  }).catch(() => { photoLib[key] = null; });
}
function photoKeys(o) {
  const p = pieceDef(o.item), op = optsOf(o);
  const [g1, g2] = p ? p.it.groups : [{ id: 'color' }, { id: 'addon' }];
  const v1 = g1 && op[g1.id], v2 = g2 && op[g2.id];
  return [...new Set([v1 && v2 && v2 !== 'none' ? `${o.item}_${v1}_${v2}` : null, v1 ? `${o.item}_${v1}` : null, o.item].filter(Boolean))];
}
function photoHit(ev, o) {
  const p = (ev && ev.photos) || {}; // older events may still hold pasted photo links
  for (const k of photoKeys(o)) { if (p[k]) return { src: p[k], key: k }; requestPhoto(k); if (photoLib[k]) return { src: photoLib[k], key: k }; }
  return null;
}
const photoFor = (ev, o) => photoHit(ev, o)?.src || null;
function previewHTML(ev, o, withName = true) {
  const hit = photoHit(ev, o);
  if (hit) return photoImg(hit.src, hit.key);
  const p = pieceDef(o.item), op = optsOf(o);
  const sg = p?.it.groups.find(g => g.swatch), ch = sg && sg.choices.find(c => c.id === op[sg.id]);
  const kind = p?.it.preview || (o.item === 'tumbler' || o.item === 'bagtag' ? o.item : 'card');
  const mark = Object.values(op).find(v => v === 'stars' || v === 'heart') || 'none';
  return window.EngravePreview.renderPreview({ item: kind, color: sg ? op[sg.id] : op.color, hex: ch?.color, addon: mark, name: withName ? o.name : '', font: o.font });
}
function describe(ev, o) {
  const parts = choiceLabels(o).filter(x => x.id !== 'none').map(x => String(x.c).toLowerCase());
  const pl = pieceLabel(o).toLowerCase();
  return parts.length ? [`${parts[0]} ${pl}`, ...parts.slice(1)].join(' • ') : pl;
}
const myOrdersKey = id => 'eb-mine-' + id;
function myOrders(eventId) { try { return JSON.parse(localStorage.getItem(myOrdersKey(eventId)) || '[]'); } catch (e) { return []; } }
function patchMine(eventId, id, patch) { try { const a = myOrders(eventId).map(x => x.id === id ? { ...x, ...patch } : x); localStorage.setItem(myOrdersKey(eventId), JSON.stringify(a)); } catch (e) {} }
const mineEntry = (eventId, id) => myOrders(eventId).find(x => x.id === id) || null;
// One batch: create the order and add it to the bottom of the public line, so the guest's
// "pieces ahead" count works even when no board is open. Resolves once the server has it.
const sending = new Set();
function sendOrder(eventId, id, data) {
  const key = eventId + '/' + id; if (sending.has(key)) return; sending.add(key);
  const batch = writeBatch(db);
  batch.set(doc(db, 'events', eventId, 'orders', id), data);
  batch.set(doc(db, 'events', eventId, 'public', 'queue'), { ids: arrayUnion(id), updatedAt: serverTimestamp() }, { merge: true });
  batch.commit().then(() => patchMine(eventId, id, { pending: null, failed: null }))
    // A refusal isn't proof the order is missing: on weak signal the first send can land while the phone never hears
    // back, and the phone's automatic re-send is then refused because the order already exists. Ask the server first.
    .catch(async e => {
      let there = null; // true: saved; false: really not there; null: no answer yet
      try { there = (await timeout(getDocFromServer(doc(db, 'events', eventId, 'orders', id)), 8000)).exists(); }
      catch (x) { if (x.code === 'permission-denied') there = false; } // a guest can't read an order that doesn't exist
      if (there) patchMine(eventId, id, { pending: null, failed: null });
      else if (there === false) patchMine(eventId, id, { pending: null, failed: e.code || 'failed' });
      // No answer: keep the copy on the phone; it's checked and sent again when signal is back.
    })
    .finally(() => { sending.delete(key); window.dispatchEvent(new CustomEvent('orderstate', { detail: { eventId, id } })); });
}
// Orders that never reached the server (Safari closed before signal came back): check, then send again.
async function flushPending(eventId) {
  const list = myOrders(eventId).filter(x => x.pending); if (!list.length) return;
  try { await ensureGuest(); } catch (e) { return; }
  for (const o of list) {
    if (sending.has(eventId + '/' + o.id)) continue;
    try { const s = await timeout(getDocFromServer(doc(db, 'events', eventId, 'orders', o.id)), 8000); if (s.exists()) { patchMine(eventId, o.id, { pending: null }); continue; } }
    catch (e) { if (e.code !== 'permission-denied') continue; } // no answer: try next time. permission-denied: it isn't there yet
    sendOrder(eventId, o.id, { ...o.pending, uid: user.uid, createdAt: serverTimestamp() });
  }
}
function rememberOrder(eventId, o) { try { const a = myOrders(eventId).filter(x => x.id !== o.id); a.unshift(o); localStorage.setItem(myOrdersKey(eventId), JSON.stringify(a.slice(0, 8))); } catch (e) {} }

// ---------- auth ----------
let user = null;
const authReady = new Promise(res => { let first = true; onAuthStateChanged(auth, u => { user = u; if (first) { first = false; res(); } }); });
// Anonymous sign-in for guests and staff devices. On a lossy connection one try can fail: retry a few times.
async function ensureGuest() {
  await authReady;
  for (let i = 0; !user; i++) {
    try { const c = await signInAnonymously(auth); user = c.user; }
    catch (e) { if (i >= 2 || e.code !== 'auth/network-request-failed') throw e; await new Promise(r => setTimeout(r, 800 * (i + 1))); }
  }
  return user;
}
async function isStaff() {
  await authReady;
  if (!user || user.isAnonymous || !user.email) return false;
  try { return (await getDoc(doc(db, 'staff', user.email))).exists(); } catch (e) { return false; }
}
// Event setup, catalog and photos are for the managers (Google accounts listed in /staff).
async function staffGate(render) {
  if (await isStaff()) return render();
  $app.innerHTML = `<div class="page"><header class="band">${LOGO}<div class="ev">event setup</div>${WAVE(390)}</header>
    <main class="content">${crumbs([['Events', '#/'], ['Event setup', '#/admin'], ['Sign in']])}<h1>event <em>setup</em></h1>
    <p class="note">${user && !user.isAnonymous ? `${esc(user.email)} can't open event setup.` : "Sign in with Steph's Google account."}</p>
    <button class="btn" id="g" type="button">Sign in with Google</button>
    ${user && !user.isAnonymous ? '<button class="btn out" id="out" type="button">Sign out</button>' : ''}
    <p class="note" style="font-size:.8125rem">On an iPad home-screen app, if the sign-in window doesn't open, open this page in Safari once and sign in there.</p></main></div>`;

  document.getElementById('g').onclick = async () => {
    try { await signInWithPopup(auth, new GoogleAuthProvider()); route(); }
    catch (e) { toast('Sign-in did not finish: ' + (e.code || e.message)); }
  };
  const out = document.getElementById('out'); if (out) out.onclick = () => signOut(auth).then(route);
}

// Event staff: tap the event, enter the staff PIN once on this device, then pick your name.
// Each event has its own PIN (set in its setup). The database rules check it, and only while the event is open.
const staffKey = id => 'eb-staff-' + id;
function staffName(id) { try { return localStorage.getItem(staffKey(id)) || ''; } catch (e) { return ''; } }
function setStaffName(id, n) { try { localStorage.setItem(staffKey(id), n); } catch (e) {} }
const newPin = () => String(crypto.getRandomValues(new Uint32Array(1))[0] % 10000).padStart(4, '0');
const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (s, n) => { const d = new Date(s + 'T12:00:00'); d.setDate(d.getDate() + n); return ymd(d); };
// Each event has its own staff PIN, set in that event's setup.
const pinRef = id => doc(db, 'events', id, 'private', 'access');
async function loadPin(id) { // managers only
  const s = await getDoc(pinRef(id));
  if (s.exists() && s.data().pin) return s.data().pin;
  // Events from before per-event PINs start with the old shared PIN, if there was one.
  let p = ''; try { const old = await getDoc(doc(db, 'private', 'access')); p = old.exists() ? (old.data().pin || '') : ''; } catch (e) {}
  p = p || newPin(); await setDoc(pinRef(id), { pin: p, updatedAt: serverTimestamp() }); return p;
}
// Events running now: whatever is switched Open in its setup. Date doesn't matter, so nothing appears
// or disappears on its own. Closest date first, then by name. Two can run at once.
function openEvents(evs) {
  const today = todayStr();
  const dist = e => Math.abs(new Date((e.date || today) + 'T12:00:00') - new Date(today + 'T12:00:00'));
  return evs.filter(e => e.id !== DEMO_ID && e.open !== false)
    .sort((a, b) => dist(a) - dist(b) || String(a.name).localeCompare(String(b.name)));
}
async function canWorkBoard(eventId) {
  if (eventId === DEMO_ID || await isStaff()) return true;
  if (!user) return false;
  // This iPad's own copy first (instant on launch); the server only when it has none. The database still checks every read.
  const ref = doc(db, 'events', eventId, 'staffSessions', user.uid);
  try { if ((await getDocFromCache(ref)).exists()) return true; } catch (e) {}
  try { return (await getDocFromServer(ref)).exists(); }
  catch (e) { try { return (await getDoc(ref)).exists(); } catch (x) { return false; } }
}
async function boardGate(eventId) {
  await authReady;
  if (eventId === DEMO_ID) await ensureGuest();
  if (await canWorkBoard(eventId)) return boardPage(eventId);
  location.replace(`${baseUrl()}#/staff/${encodeURIComponent(eventId)}`);
}

// Managers previewing the guest side, or on the board, always get a way back to the event's setup.
const POV_KEY = 'eb-pov';
const povOn = id => { try { return sessionStorage.getItem(POV_KEY) === id; } catch (e) { return false; } };
const setPov = id => { try { id ? sessionStorage.setItem(POV_KEY, id) : sessionStorage.removeItem(POV_KEY); } catch (e) {} };
// Staff who open the client's side (Client's POV, or the order link on the sign-in and setup screens) get a Back button
// to the screen they came from. The home-screen app has no browser back button, so without it they were stuck there.
// Guests never see it: it only appears in a window that was on a staff screen first.
const BACK_KEY = 'eb-back';
const isGuestHash = h => /^#\/(e|o|go)(\/|$)/.test(h || '');
function noteBack(cameFrom) {
  let from = null;
  try {
    if (!isGuestHash(location.hash)) sessionStorage.removeItem(BACK_KEY);
    else if (cameFrom && !isGuestHash(cameFrom)) sessionStorage.setItem(BACK_KEY, cameFrom);
    from = isGuestHash(location.hash) ? sessionStorage.getItem(BACK_KEY) : null;
  } catch (e) {}
  let el = document.getElementById('backpill');
  if (!from) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('a'); el.id = 'backpill'; el.className = 'backpill'; document.body.appendChild(el); }
  el.href = from;
  // On a phone the words "Back to" drop off so the pill stays clear of the header logo.
  const where = from.startsWith('#/board') ? 'board' : from.startsWith('#/admin') ? 'setup' : 'staff';
  el.innerHTML = `<span>\u2039 <span class="bl">Back to </span><span class="bw">${where}</span></span>`; el.setAttribute('aria-label', `Back to ${where}`);
}
// The Ivelisse Designs logo leads back to Events (the staff home), instead of a button on screen.
let logoHref = null;
function setupPill() {
  logoHref = '#/'; document.body.classList.add('logolink');
  unsubs.push(() => { logoHref = null; document.body.classList.remove('logolink'); });
}
document.addEventListener('click', e => { const l = e.target.closest('.logo, .gband .bbox.tc, .readyband .bbox.tc'); if (l && logoHref) { e.preventDefault(); location.hash = logoHref; } });

// Smart sizing: 1–3 items stack full width and share the screen; 4 or more become a two-across grid.
const smart = n => `smart n${Math.max(1, Math.min(n, 4))}`;

// Breadcrumbs: [[label, href], …, [label]] — the last one is where you are.
const crumbs = list => `<nav class="crumbs" aria-label="Breadcrumb">${list.map(([l, h], i) => i < list.length - 1 && h ? `<a href="${h}">${esc(l)}</a>` : `<span aria-current="page">${esc(l)}</span>`).join('<i aria-hidden="true">›</i>')}</nav>`;

// Events home → tap an event → staff PIN → pick your name (the event's guest QR shows here) → board.
async function staffSignIn(eventId, step) {
  $app.innerHTML = `<div class="page"><p class="note" style="padding:40px">Loading…</p></div>`;
  await authReady;
  const head = `<header class="band">${LOGO}<div class="ev">events</div>${WAVE(390)}</header>`;
  const setupLink = `<a class="barlink" href="#/admin">Event setup</a>`;

  if (!eventId) {
    let live = [];
    let failed = false;
    // The list saved on this iPad shows at once; the server's copy replaces it a moment later.
    const here = location.hash;
    let cached = null; try { const c = await getDocsFromCache(collection(db, 'events')); if (!c.empty) cached = c.docs.map(d => ({ id: d.id, ...d.data() })); } catch (e) {}
    const fresh = listEvents();
    if (cached && openEvents(cached).length) {
      live = openEvents(cached);
      fresh.then(evs => { if (location.hash === here && document.querySelector('.evpick')) { const n = openEvents(evs); if (n.map(e => e.id + e.name + e.date).join() !== live.map(e => e.id + e.name + e.date).join()) route(); } }).catch(() => {});
    } else { try { live = openEvents(await fresh); } catch (e) { failed = true; } }
    $app.innerHTML = `<div class="page">${head}<main class="content">${crumbs([['Events']])}
      ${live.length ? `<div class="evpick tall ${smart(live.length)}">${live.map(e => `<a href="#/staff/${encodeURIComponent(e.id)}"><b>${esc(e.name)}</b><small>${esc(fmtDate(e.date))}</small></a>`).join('')}</div>`
        : failed || !navigator.onLine ? `<div class="rule"></div><h1>can't <em>connect</em></h1><p class="note">Check the Wi-Fi, then try again.</p><button class="btn" id="retry" type="button">Try again</button>`
        : `<div class="rule"></div><h1>no event is <em>open</em></h1>`}
      </main><div class="bar stack">${setupLink}</div></div>`;
    const r = document.getElementById('retry'); if (r) r.onclick = () => { kickNetwork(true); route(); };
    return;
  }

  let ev = null;
  try { const s = await getDoc(doc(db, 'events', eventId)); ev = s.exists() ? s.data() : null; } catch (e) {}
  if (!ev) { location.replace(`${baseUrl()}#/`); return; }
  const trail = [['Events', '#/'], [ev.name, `#/staff/${encodeURIComponent(eventId)}`]];
  // Everyone signs in the same way, Steph and DeVaughn included: event, PIN, then name.
  // The PIN is asked every time someone comes in through Events; only the name step right after it skips it.
  const pinKey = 'eb-pinok-' + eventId;
  let signedIn = eventId === DEMO_ID;
  if (!signedIn && step === 'who') { try { signedIn = sessionStorage.getItem(pinKey) === '1'; } catch (e) {} }
  if (!signedIn && step === 'who') { location.replace(`${baseUrl()}#/staff/${encodeURIComponent(eventId)}`); return; }
  try { if (step !== 'who') sessionStorage.removeItem(pinKey); } catch (e) {}
  // A device that already signed in to this event can still see the closed message's way out below.
  let hadSession = false;
  if (ev.open === false && user) { try { hadSession = (await getDoc(doc(db, 'events', eventId, 'staffSessions', user.uid))).exists(); } catch (x) {} }

  if (ev.open === false && hadSession) return boardPage(eventId); // already signed in: finish up on the board
  if (ev.open === false) {
    $app.innerHTML = `<div class="page">${head}<main class="content">${crumbs([trail[0], [ev.name]])}<div class="rule"></div><h1>this event is <em>closed</em></h1></main><div class="bar stack">${setupLink}</div></div>`;
    return;
  }

  // Step 1: the PIN (skipped once this device is in, and for Steph and DeVaughn).
  if (!signedIn) {
    const st = { pin: '', busy: false, err: '' };
    const render = () => {
      $app.innerHTML = `<div class="page">${head}<main class="content">${crumbs([trail[0], [ev.name]])}
        <div class="evnow"><h1>${esc(ev.name)}</h1><p class="note">${esc(fmtDate(ev.date))}</p></div>
        <div class="field"><label class="lbl" for="pin" style="text-align:center">Staff PIN</label>
          <input id="pin" class="pinfield" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="one-time-code" value="${esc(st.pin)}"></div>
        <p class="err" role="alert">${esc(st.err)}</p></main>
        <div class="bar stack"><button class="btn" id="go" type="button" ${st.busy || st.pin.length !== 4 ? 'disabled' : ''}>${st.busy ? 'Checking…' : 'Continue'}</button></div></div>`;
      const p = document.getElementById('pin'); p.focus();
      p.oninput = () => { st.pin = p.value.replace(/\D/g, '').slice(0, 4); p.value = st.pin; st.err = ''; document.getElementById('go').disabled = st.pin.length !== 4; if (st.pin.length === 4) go(); };
      document.getElementById('go').onclick = go;
    };
    let tries = 0;
    const go = async () => {
      if (st.busy) return; st.busy = true; render();
      const mine = ++tries, here = location.hash;
      if (!navigator.onLine) { st.err = "No signal. This finishes signing in once the iPad is back on Wi-Fi."; document.querySelector('.err').textContent = st.err; }
      // Weak signal: say so after 6 s; after 25 s let them try again (the first try can still land and sign them in).
      const t1 = setTimeout(() => { if (mine === tries && st.busy) { st.err = 'Weak signal. Still checking…'; document.querySelector('.err').textContent = st.err; } }, 6000);
      const t2 = setTimeout(() => { if (mine === tries && st.busy) { st.busy = false; st.err = "Couldn't reach the server. Move closer to the Wi-Fi and try again."; render(); kickNetwork(true); } }, 25000);
      try {
        await ensureGuest();
        await setDoc(doc(db, 'events', eventId, 'staffSessions', user.uid), { pin: st.pin, at: serverTimestamp() });
        clearTimeout(t1); clearTimeout(t2);
        if (location.hash !== here) return;
        try { sessionStorage.setItem(pinKey, '1'); } catch (x) {}
        location.hash = `#/staff/${encodeURIComponent(eventId)}/who`;
      } catch (e) { clearTimeout(t1); clearTimeout(t2); if (mine !== tries) return; st.busy = false; st.pin = ''; st.err = e.code === 'permission-denied' ? "That PIN doesn't match." : "Couldn't sign in: no signal. Try again when you're on Wi-Fi."; render(); }
    };
    render();
    return;
  }

  // Step 2: who are you? The guest QR for this event sits right here to show guests.
  const names = ev.engravers || [];
  const url = guestUrl(eventId);
  $app.innerHTML = `<div class="page">${head}<main class="content">${crumbs([...trail, ['Who are you?']])}
    <fieldset><legend>who are <em>you?</em></legend>
      <div class="namegrid ${smart(names.length)}">${names.map(n => `<button type="button" data-nm="${esc(n)}">${esc(n)}</button>`).join('') || '<p class="note">No staff names on this event yet.</p>'}</div></fieldset>
    ${linkBox(eventId)}
    <section class="eventqr"><div class="qr" aria-label="QR code guests scan to order">${qrSvg(url)}</div><div><b>Guests scan to order</b><span>${esc(ev.name)}</span><button class="btn out" id="dlqr" type="button">Download QR</button></div></section>
    </main></div>`;
  document.getElementById('dlqr').onclick = () => downloadQr(url, eventId);
  $app.querySelectorAll('[data-nm]').forEach(b => b.onclick = () => { setStaffName(eventId, b.dataset.nm); location.hash = `#/board/${encodeURIComponent(eventId)}`; });
}

// The one guest QR: always opens whichever event is open now.
async function goToCurrent() {
  $app.innerHTML = `<div class="page"><p class="note" style="padding:40px">Loading…</p></div>`;
  let live = [];
  try { live = openEvents(await listEvents()).filter(e => !e.test); } catch (e) {}
  // Guests arrive from an event QR or a shared link; this fallback just opens the closest open event.
  if (live.length) { location.replace(`${baseUrl()}#/e/${encodeURIComponent(live[0].id)}`); return; }
  if (live.length > 1) {
    $app.innerHTML = `<div class="page"><header class="band">${IG}${LOGO}${WAVE(390)}</header><main class="content"><div class="rule"></div><h1>which event are <em>you at?</em></h1>
      <div class="evpick tall ${smart(live.length)}">${live.map(e => `<a href="#/e/${encodeURIComponent(e.id)}"><b>${esc(e.name)}</b><small>${esc(fmtDate(e.date))}</small></a>`).join('')}</div></main></div>`;
    return;
  }
  $app.innerHTML = `<div class="page"><header class="band">${IG}${LOGO}${WAVE(390)}</header><main class="content"><div class="rule"></div><h1>see you at the <em>next event</em></h1>
    <p class="note">We're not taking orders right now.</p></main></div>`;
}

// ---------- router ----------
// Setup and form builder pages set leaveGuard while they hold unsaved changes.
let leaveGuard = null, lastHash = location.hash;
// Pages load over the network, so a slow page can finish after the person has already tapped on to another one.
// Each navigation gets a number; a page that finishes late is redrawn over, and a page that fails to load
// (no connection on the first visit) shows a Try again screen instead of sitting on "Loading…".
let routeSeq = 0, routesRunning = 0;
function loadFailed(e) {
  console.warn('page failed to load', e);
  $app.innerHTML = `<div class="page"><header class="band">${LOGO}${WAVE(390)}</header><main class="content"><div class="rule"></div><h1>can't <em>connect</em></h1>
    <p class="note">Check your Wi-Fi or signal, then try again.</p><button class="btn" id="retry" type="button">Try again</button></main></div>`;
  document.getElementById('retry').onclick = () => route();
}
async function route() {
  if (leaveGuard && leaveGuard() && location.hash !== lastHash && !confirm('Leave without saving your changes?')) { history.replaceState(null, '', lastHash || '#/'); return; }
  leaveGuard = null; const cameFrom = lastHash; lastHash = location.hash;
  noteBack(cameFrom);
  cleanup();
  const seq = ++routeSeq; routesRunning++;
  // Still on "Loading…" after 12 seconds: say so, with a way to retry.
  // Still loading: say the signal is weak (6 s), then offer Try again (20 s), while it keeps loading underneath.
  // Only a real error (no connection at all) shows "can't connect".
  const stillLoading = () => seq === routeSeq && /^Loading/.test($app.textContent.trim());
  const slow = setTimeout(() => { if (stillLoading()) { const n = $app.querySelector('.note'); if (n) n.insertAdjacentHTML('afterend', '<p class="note slownote" style="padding:0 40px">Weak signal. Still loading…</p>'); } }, 6000);
  const slow2 = setTimeout(() => { if (stillLoading() && !$app.querySelector('#retry')) { const n = $app.querySelector('.slownote') || $app.querySelector('.note'); if (!n) return; n.insertAdjacentHTML('afterend', '<p style="padding:12px 40px"><button class="btn out" id="retry" type="button">Try again</button></p>'); const b = document.getElementById('retry'); if (b) b.onclick = () => { kickNetwork(true); route(); }; } }, 20000);
  try { await openView(); }
  catch (e) { if (seq === routeSeq) loadFailed(e); }
  finally {
    clearTimeout(slow); clearTimeout(slow2); routesRunning--;
    // This page finished loading after a newer one was already on screen, so it just drew over it: redraw the newer one.
    // (If the newer page is still loading, it will draw last anyway.)
    if (seq !== routeSeq && !routesRunning) route();
  }
}
async function openView() {
  const [view, a, b] = location.hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  window.scrollTo(0, 0);
  // The status page works without the menu (orders carry their own labels), so a reopened page with no signal
  // can still show a guest's unsent order.
  if (view === 'o') await loadCatalog().catch(() => {});
  else if (!view || view === 'staff') loadCatalog().catch(() => {});
  else if (view === 'board') loadCatalog().then(() => photoRerender && photoRerender()).catch(() => {});
  else if (view === 'e' && a) { prefetchEvent(a); await loadCatalog(); }
  else await loadCatalog();
  if (view === 'go') return goToCurrent();
  if (view === 'e' && a) return guestForm(a);
  if (view === 'o' && a && b) return statusPage(a, b);
  if (view === 'board' && a) return boardGate(a);
  if (view === 'admin') return staffGate(() => a ? setupPage(a) : adminPage());
  if (view === 'photos') return staffGate(photosPage);
  if (view === 'catalog') { location.replace(`${baseUrl()}#/admin`); return; }
  return staffSignIn(view === 'staff' ? a : undefined, view === 'staff' ? b : undefined);
}
addEventListener('hashchange', route);

// The guest form's event and branding start loading together with the menu instead of after it.
const prefetched = {};
function prefetchEvent(id) {
  prefetched[id] = { at: Date.now(), ev: retry(() => getDoc(doc(db, 'events', id))), brand: getDoc(brandRef(id)).catch(() => null) };
  prefetched[id].ev.catch(() => {});
}
const takePrefetch = id => { const p = prefetched[id]; delete prefetched[id]; return p && Date.now() - p.at < 15000 ? p : null; };

// ---------- guest form ----------
async function guestForm(eventId) {
  setPhotoEvent(eventId);
  $app.innerHTML = `<div class="page"><p class="note" style="padding:40px">Loading…</p></div>`;
  if (povOn(eventId)) setupPill(eventId);
  // Sign-in, the event and its branding load side by side (on a slow connection one after another adds up).
  let guestP = ensureGuest(); guestP.catch(() => {});
  const pre = takePrefetch(eventId);
  const brandP = pre ? pre.brand : getDoc(brandRef(eventId)).catch(() => null);
  let ev = null;
  // No signal throws here, and the page shows "can't connect" with Try again instead of "event not found".
  { const s = await (pre ? pre.ev : retry(() => getDoc(doc(db, 'events', eventId)))); ev = s.exists() ? s.data() : null; }
  applyTheme(ev);
  flushPending(eventId);
  const head = () => `<header class="band gband">${IG}${brandCorners(brand)}${brandTop(brand)}<div class="ev">${esc(ev?.name || '')}${ev?.date ? ' · ' + esc(fmtDate(ev.date)) : ''}</div>${WAVE(390)}</header>`;
  if (!ev) { $app.innerHTML = `<div class="page"><main class="content"><h1>event not <em>found</em></h1><p class="note">Check the QR code or ask the engraver.</p></main></div>`; return; }
  let brand = {}, brandLate = false;
  { const b = await Promise.race([brandP, new Promise(r => setTimeout(() => r('late'), 1500))]);
    if (b === 'late') { brandLate = true; brandP.then(x => { if (x && x.exists()) { brand = x.data(); if (location.hash.startsWith('#/e/' + encodeURIComponent(eventId)) && typeof render === 'function') render(); } }); }
    else brand = b && b.exists() ? b.data() : {}; }
  const mine = myOrders(eventId);
  if (ev.open === false) { $app.innerHTML = `<div class="page">${head(false)}<main class="content"><h1>orders are <em>closed</em></h1><p class="note">Thanks for stopping by. Items already ordered are still being finished.</p>${mineHTML()}${brandBottom(brand)}</main></div>`; return; }

  // Categories with at least one piece this event offers (and every option group still has a choice on).
  const menu = () => CAT.categories.map(c => ({ c, items: c.items.filter(it => offered(ev, it.id) && groupsFor(ev, it).every(g => choicesFor(ev, it, g).length)) })).filter(x => x.items.length);
  let cats = menu();
  const fonts = fontKeys(ev), maxc = () => maxChars(ev, st.item), nameLabel = ev.nameLabel || 'Personalization';
  // Sold-out pieces stay on the menu, greyed out. Counts arrive live; until they do nothing shows sold out
  // except pieces turned off by hand (the order still gets checked again on Send).
  let stock = {}, stockSig = null;
  const sold = id => soldOutOf(ev, stock, id);
  const firstAvail = c => (c?.items || []).find(it => !sold(it.id)) || null;
  const st = { step: 1, cat: (cats.find(x => firstAvail(x)) || cats[0])?.c.id, item: null, opts: {}, name: '', font: fonts[0], phone: '', sending: false };
  const curCat = () => cats.find(x => x.c.id === st.cat);
  const curItem = () => curCat()?.items.find(it => it.id === st.item) || null;
  function setItem(id) {
    st.item = id; const it = curItem(); if (!it) return;
    // Keep choices that still apply when switching pieces (black stays black), else take the first offered one.
    st.opts = Object.fromEntries(groupsFor(ev, it).map(g => { const ch = choicesFor(ev, it, g); return [g.id, ch.some(c => c.id === st.opts[g.id]) ? st.opts[g.id] : ch[0].id]; }));
  }
  if (curCat()) setItem(firstAvail(curCat())?.id);
  const order = () => ({ item: st.item, opts: st.opts, name: st.name, font: st.font });
  const submitKey = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random())).replace(/-/g, '').slice(0, 20);

  function mineHTML() {
    if (!mine.length) return '';
    return `<div class="mine"><div class="eyebrow" style="text-align:left">your items</div>${mine.map(o => `<a href="#/o/${encodeURIComponent(eventId)}/${esc(o.id)}"><span>${esc(o.name)}</span><b>check status ›</b></a>`).join('')}</div>`;
  }
  const stepsHTML = () => `<ol class="steps">${['item', 'personalize', 'one last look'].map((s, i) => `<li class="${i + 1 < st.step ? 'dn' : ''}" ${i + 1 === st.step ? 'aria-current="step"' : ''}>${s}</li>`).join('')}</ol>`;
  const radios = (name, entries, cur, cls) => `<div class="${cls}" role="radiogroup" aria-label="${esc(name)}">${entries.map(([k, v]) => `<button type="button" role="radio" aria-checked="${k === cur}" data-${name}="${esc(k)}">${esc(v)}</button>`).join('')}</div>`;
  const groupHTML = (it, g) => {
    const ch = choicesFor(ev, it, g);
    return `<fieldset class="sect"><legend>choose your <em>${esc(g.label.toLowerCase())}</em></legend><div class="${g.swatch ? 'sw' : 'seg'}" role="radiogroup" aria-label="${esc(g.label)}">${ch.map(c =>
      `<button type="button" role="radio" aria-checked="${c.id === st.opts[g.id]}" data-g="${esc(g.id)}" data-c="${esc(c.id)}">${g.swatch ? `<span class="dot" style="background:${esc(c.color || SWATCH[c.id] || '#ccc')}"></span>` : ''}${embIcon(g, c)}${esc(c.label.toLowerCase())}</button>`).join('')}</div></fieldset>`;
  };

  function render() {
    const it = curItem(), tx = textsOn(ev), nTexts = Object.values(tx).filter(Boolean).length;
    let body = '', bar = '';
    if (st.step === 1) {
      const items = curCat()?.items || [];
      body = `<div class="rule"></div><h1>make it <em>yours</em></h1>
        ${mineHTML()}
        ${cats.length > 1 ? `<fieldset><legend>what are we <em>making?</em></legend>${radios('cat', cats.map(x => [x.c.id, x.c.label]), st.cat, 'seg')}</fieldset>` : ''}
        <fieldset><legend>what are we personalizing?</legend>
          <div class="pick ${smart(items.length)}" role="radiogroup" aria-label="Item">${items.map(p => { const so = sold(p.id), low = almostGone(ev, stock, p.id); return `<button type="button" class="pcard ${so ? 'sold' : ''} ${low ? 'low' : ''}" role="radio" aria-checked="${!so && p.id === st.item}" ${so ? 'disabled aria-disabled="true"' : ''} data-item="${esc(p.id)}">
            ${!so && p.id === st.item ? '<span class="tick" aria-hidden="true">✓</span>' : ''}${so ? '<span class="strip soldstrip">Sold out</span>' : ''}${low ? '<span class="strip lowtag">Almost gone</span>' : ''}<span class="ph">${previewHTML(ev, { item: p.id, opts: firstOpts(ev, p), name: '' }, false)}</span><span class="chip">${esc(p.label.toLowerCase())}</span></button>`; }).join('') || '<p class="note">Nothing is on the menu yet.</p>'}</div></fieldset>
        ${items.length && items.every(p => sold(p.id)) ? `<p class="note" style="text-align:center">Everything here is sold out${cats.length > 1 ? '. Try another one above.' : '. Thanks for stopping by.'}</p>` : ''}`;
      bar = `<button class="btn" id="next" type="button" ${it && !sold(it.id) ? '' : 'disabled'}>Personalize it</button>`;
    } else if (st.step === 2) {
      if (st.name.length > maxc()) st.name = st.name.slice(0, maxc()); // a shorter limit on the newly picked item
      // A group with a single choice left is decided already; it still shows on the review step.
      const nameBlock = `<fieldset class="sect"><legend>personalize it</legend>
          <label class="lbl" for="nm">${esc(nameLabel)}</label>
          <input id="nm" class="namefield" placeholder="Name or initials" maxlength="${maxc()}" autocomplete="off" autocapitalize="words" spellcheck="false" value="${esc(st.name)}">
          <div class="count" id="cnt">${st.name.length} / ${maxc()}</div>
          ${fonts.length > 1 ? radios('font', fonts.map(k => [k, FONTS[k]]), st.font, 'seg') : ''}</fieldset>`;
      const blocks = orderBlocks(ev, [{ id: 'name', html: nameBlock }, ...groupsFor(ev, it).filter(g => choicesFor(ev, it, g).length > 1).map(g => ({ id: 'q:' + g.id, html: groupHTML(it, g) }))]);
      body = `${stepsHTML()}
        ${blocks.map(x => x.html).join('')}`;
      bar = `<button class="btn sec" id="back" type="button">Back</button><button class="btn" id="next" type="button" ${st.name.trim() ? '' : 'disabled'}>Next: one last look</button>`;
    } else {
      body = `${stepsHTML()}
        <div class="lastlook" role="note"><h2>you're not <em>done</em> yet</h2><p>Please make sure to double check your order before submitting.</p></div>
        <div class="proof">${ev.preview === false ? '' : `<span class="ph">${previewHTML(ev, order())}</span>`}
          <dl class="rows"><div><dt>Name</dt><dd class="nmrow"><b style="font-size:1.125rem">${esc(st.name.trim())}</b><button class="editbtn" id="edit" type="button" aria-label="Edit the name">✎ Edit</button></dd></div><div><dt>Item</dt><dd>${esc(it.label)}</dd></div>
          ${groupsFor(ev, it).map(g => `<div><dt>${esc(g.label)}</dt><dd>${esc(g.choices.find(c => c.id === st.opts[g.id])?.label || '')}</dd></div>`).join('')}
          <div><dt>Lettering</dt><dd>${esc(FONTS[st.font])}</dd></div>
          </dl></div>
        ${nTexts ? `<div class="optin"><label class="lbl" for="ph">${tx.ready ? "Skip the wait: get a text when it's ready" : 'Get a text about your order'} <span>optional</span></label>
          ${tx.ready ? `<p class="optsub">Enjoy the event and we'll text you the moment your piece is done.</p>` : ''}
          <input id="ph" class="phonefield" type="tel" inputmode="tel" autocomplete="tel" placeholder="Your phone number here" value="${esc(st.phone)}">
          <p class="fine" style="text-align:center">Up to ${nTexts} order text${nTexts === 1 ? '' : 's'} from Ivelisse Designs. Msg &amp; data rates may apply. Reply STOP to opt out, HELP for help. <a href="privacy.html" target="_blank" rel="noopener">Privacy Policy</a> · <a href="sms-terms.html" target="_blank" rel="noopener">Terms &amp; Conditions</a></p></div>` : ''}
        <p class="err" id="err" role="alert"></p>`;
      bar = `<button class="btn sec" id="back" type="button">Back</button><button class="btn" id="send" type="button" ${st.sending || st.held ? 'disabled' : ''}>${st.sending ? 'Sending…' : 'Send for engraving'}</button>`;
    }
    paint($app, `<div class="page gpage step${st.step}">${head()}<main class="content">${body}</main>${st.step === 3 && brandBottom(brand) ? `<div class="bfoot">${brandBottom(brand)}</div>` : ''}<div class="bar">${bar}</div></div>`);
    bind();
  }
  function bind() {
    $app.querySelectorAll('[data-cat]').forEach(b => b.onclick = () => { st.cat = b.dataset.cat; st.item = null; setItem(firstAvail(curCat())?.id); render(); });
    $app.querySelectorAll('[data-item]').forEach(b => b.onclick = () => { if (!sold(b.dataset.item)) { setItem(b.dataset.item); render(); } });
    $app.querySelectorAll('[data-g]').forEach(b => b.onclick = () => { st.opts[b.dataset.g] = b.dataset.c; render(); });
    $app.querySelectorAll('[data-font]').forEach(b => b.onclick = () => { st.font = b.dataset.font; render(); });
    const nm = document.getElementById('nm');
    if (nm) nm.oninput = () => {
      st.name = nm.value.replace(/^\s+/, '');
      document.getElementById('cnt').textContent = `${st.name.length} / ${maxc()}`;
      document.getElementById('next').disabled = !st.name.trim();
    };
    const go = (id, fn) => { const el = document.getElementById(id); if (el) el.onclick = fn; };
    go('next', () => { st.step++; render(); window.scrollTo(0, 0); });
    go('back', () => { st.step--; render(); window.scrollTo(0, 0); });
    go('edit', () => { st.step = 2; render(); setTimeout(() => document.getElementById('nm')?.focus(), 50); });
    go('send', submit);
    const ph = document.getElementById('ph'); if (ph) ph.oninput = () => { st.phone = ph.value; document.getElementById('err').textContent = ''; };
  }
  async function submit() {
    const name = st.name.trim().slice(0, maxc());
    const phone = textsOn(ev).placed || textsOn(ev).ready || textsOn(ev).thanks ? normPhone(st.phone) : '';
    if (phone === null) { document.getElementById('err').textContent = "That number doesn't look right. Texts go to US numbers only: use 10 digits, or leave it blank."; document.getElementById('ph')?.focus(); return; }
    const it = curItem();
    if (st.sending || st.held) return;
    // Same phone, same name and item in the last 10 minutes: most likely the same order sent twice (a guest who saw an
    // error, or tapped Try again). Check before sending another.
    const twin = myOrders(eventId).find(o => o.at && Date.now() - o.at < 10 * 60 * 1000 && o.item === it?.id && !o.failed
      && String(o.name || '').trim().toLowerCase() === name.toLowerCase());
    if (twin && !(await confirmBox(`You already ordered a ${String(it.label || 'piece').toLowerCase()} for ${name} a few minutes ago. Order another one?`, 'Order another', 'plain'))) {
      location.hash = `#/o/${encodeURIComponent(eventId)}/${twin.id}`; return;
    }
    st.sending = true; render();
    // Re-check the event is still taking orders and the piece and choices are still offered.
    // On weak signal this gives up after 2.5 s and sends anyway (the database refuses a closed event).
    try {
      const [s, sk] = await timeout(Promise.all([getDoc(doc(db, 'events', eventId)), getDoc(stockRef(eventId)).catch(() => null)]), 2500); const fresh = s.exists() ? s.data() : null;
      if (sk && sk.exists()) stock = sk.data();
      const gone = f => !offered(f, it.id) || soldOutOf(f, stock, it.id) || groupsFor(f, it).some(g => !choicesFor(f, it, g).some(c => c.id === st.opts[g.id]));
      if (fresh && (fresh.open === false || gone(fresh))) { st.sending = false; render(); }
      if (fresh && fresh.open === false) { document.getElementById('err').textContent = 'Orders just closed for this event.'; return; }
      if (fresh && gone(fresh)) {
        document.getElementById('err').textContent = 'That just sold out. Pick another and your name will carry over.';
        // Rebuild the menu from the event as it is now, so the item that just went away is not offered again.
        ev = fresh; cats = menu(); if (!curCat()) st.cat = cats[0]?.c.id;
        if (curItem() && !sold(st.item)) setItem(st.item); else if (curCat()) { st.item = null; setItem(firstAvail(curCat())?.id); } else st.item = null;
        st.step = 1; setTimeout(render, 1600); return;
      }
    } catch (e) { /* weak or no signal: the order still queues on the phone */ }
    let u; try { u = await guestP; } catch (e) {
      // The background sign-in failed earlier (bad signal): try it again now.
      try { guestP = ensureGuest(); u = await guestP; } catch (x) { st.sending = false; render(); document.getElementById('err').textContent = 'No signal right now. Move to better signal and tap Send again.'; return; }
    }
    // The order id is fixed for this form visit, so a retry overwrites the same order instead of creating a second one.
    const ref = doc(db, 'events', eventId, 'orders', submitKey);
    // Labels are copied onto the order so the board and exports still read right if the catalog is renamed later.
    const labels = { piece: it.label, opts: groupsFor(ev, it).map(g => ({ g: g.label, c: g.choices.find(c => c.id === st.opts[g.id])?.label || st.opts[g.id], id: st.opts[g.id] })) };
    const data = { uid: u.uid, service: allPieces().find(p => p.it.id === it.id)?.cat.id || st.cat, item: it.id, opts: { ...st.opts }, labels, font: st.font, name, status: 'queue', engraver: null, createdAt: serverTimestamp(), clientAt: Date.now(), ...(phone ? { phone, textOptIn: true, optInAt: Date.now() } : {}) };
    // A copy stays on the phone until the server has the order, so closing Safari on bad signal doesn't lose it.
    const { createdAt, ...keep } = data;
    rememberOrder(eventId, { id: ref.id, name, item: it.id, at: Date.now(), pending: keep });
    sendOrder(eventId, ref.id, data);
    location.hash = `#/o/${encodeURIComponent(eventId)}/${ref.id}`;
  }
  // A photo arriving mid-typing only swaps the preview, so the name field keeps focus.
  photoRerender = () => { if (document.activeElement?.id === 'nm') { const pv = document.getElementById('pv'); if (pv) pv.innerHTML = previewHTML(ev, order()); } else render(); };
  render();
  // Live counts: a piece that sells out greys out on the first screen. Further along, Send checks again.
  unsubs.push(onSnapshot(stockRef(eventId), s => {
    stock = s.exists() ? s.data() : {};
    if (st.step !== 1 || st.sending) return;
    // Another guest's order bumps the counts; only redraw when a piece's sold-out / almost-gone strip changes.
    const sig = allPieces().map(p => (sold(p.it.id) ? 's' : '') + (almostGone(ev, stock, p.it.id) ? 'l' : '')).join(',');
    if (sig === stockSig && st.item && !sold(st.item)) return; stockSig = sig;
    if (st.item && sold(st.item)) { st.item = null; setItem(firstAvail(curCat())?.id); }
    else if (!st.item) setItem(firstAvail(curCat())?.id);
    render();
  }, () => {}));
  // Menu changes made in event setup (a choice or piece removed) reach an open form right away,
  // so nobody can pick something that was just taken off.
  const menuSig = d => JSON.stringify([d?.hidden || {}, d?.items || null, d?.soldOut || {}, d?.qty || {}]);
  let lastMenu = null, typingHeld = false;
  unsubs.push(onSnapshot(doc(db, 'events', eventId), s => {
    if (!s.exists() || s.metadata.hasPendingWrites || s.metadata.fromCache) return;
    // The first answer from the server is the menu as the form already drew it.
    const d = s.data(), sig = menuSig(d), first = lastMenu === null; if (sig === lastMenu) return; lastMenu = sig;
    if (first && sig === menuSig(ev)) return;
    ev = { ...ev, hidden: d.hidden, items: d.items, soldOut: d.soldOut, qty: d.qty };
    cats = menu(); if (st.sending) return;
    const before = JSON.stringify([st.item, st.opts]), itemGone = !curItem() || sold(st.item);
    if (!curCat()) st.cat = (cats.find(x => firstAvail(x)) || cats[0])?.c.id;
    if (!itemGone) setItem(st.item); else { st.item = null; setItem(firstAvail(curCat())?.id); }
    // Past the first screen and their pick just went away: say so, then take them back to choose again.
    if (st.step > 1 && JSON.stringify([st.item, st.opts]) !== before) {
      const msg = itemGone ? 'That just sold out. Pick another and your name will carry over.' : 'One of your choices just came off the menu. Pick again and your name will carry over.';
      const to = itemGone ? 1 : 2;
      if (st.step === 3) { // say why on the Send screen (Send locked), then take them back
        st.held = true; render(); const err = document.getElementById('err'); if (err) err.textContent = msg;
        setTimeout(() => { st.held = false; st.step = Math.min(st.step, to); render(); }, 1600); return;
      }
      st.step = Math.min(st.step, to); render(); toast(msg); return;
    }
    const nm = document.getElementById('nm');
    if (document.activeElement === nm) { if (!typingHeld) { typingHeld = true; nm.addEventListener('blur', () => { typingHeld = false; render(); }, { once: true }); } return; }
    render();
  }, () => {}));
}

// ---------- guest status ----------
async function statusPage(eventId, orderId) {
  setPhotoEvent(eventId);
  $app.innerHTML = `<div class="page"><p class="note" style="padding:40px">Loading…</p></div>`;
  if (povOn(eventId)) setupPill(eventId);
  try { await ensureGuest(); } catch (e) { if (!mineEntry(eventId, orderId)) throw e; }
  let ev = null, order = null, queue = null, connected = true, lastSig = '', brand = {}, unsent = false, stalled = false;
  const openedAt = Date.now();
  // Don't hold the page on the event details; the order itself is what the guest is waiting for.
  getDoc(doc(db, 'events', eventId)).then(s => { ev = s.exists() ? s.data() : null; applyTheme(ev); render(); }).catch(() => {});
  getDoc(brandRef(eventId)).then(s => { brand = s.exists() ? s.data() : {}; render(); }).catch(() => {});
  const link = `${baseUrl()}#/o/${encodeURIComponent(eventId)}/${orderId}`;
  // A shared link opened on someone else's phone can't read this order: send them to the form to order their own.
  let sent = false;
  const notMine = e => { if (sent || e?.code !== 'permission-denied' || myOrders(eventId).some(o => o.id === orderId) || !location.hash.startsWith('#/o/')) return false; sent = true; location.replace(`${baseUrl()}#/e/${encodeURIComponent(eventId)}`); return true; };

  function aheadText(n) { return n === 0 ? "you're next" : `there ${n === 1 ? 'is 1 person' : `are ${n} people`} in front of you`; }
  function render() {
    const mineO = mineEntry(eventId, orderId);
    // The order never reached the server: say so plainly, with what happens next.
    if (mineO?.failed && !(order && !unsent)) {
      const closed = ev && ev.open === false;
      $app.innerHTML = `<div class="page"><header class="band">${IG}${LOGO}<div class="ev">your order</div>${WAVE(390)}</header><main class="content"><h1>your order <em>didn't go through</em></h1>
        <p class="note">${closed ? 'Orders closed for this event before your phone could send it.' : 'Your phone couldn\'t send it.'} Please ask at the engraving table${closed ? '' : ', or try again'}.</p>
        ${closed ? '' : `<a class="btn" href="#/e/${encodeURIComponent(eventId)}">Try again</a>`}</main></div>`; return;
    }
    // Sent with no signal (still on this phone only), or this page was reopened before it got through.
    if ((!order || unsent) && mineO?.pending) {
      const p = { ...mineO.pending, id: orderId };
      $app.innerHTML = `<div class="page"><header class="band">${IG}${LOGO}<div class="ev">your order</div>${WAVE(390)}</header><main class="content">
        <div class="eyebrow">waiting for signal</div><h1>not sent <em>yet</em></h1>
        <p class="note">Your order is saved on this phone and sends as soon as you have signal. Keep this page open, or come back to it.</p>
        <div class="proof mydetails"><dl class="rows"><div><dt>Name</dt><dd><b style="font-size:1.125rem">${esc(p.name)}</b></dd></div><div><dt>Item</dt><dd>${esc(pieceLabel(p))}</dd></div>
          ${choiceLabels(p).map(x => `<div><dt>${esc(x.g)}</dt><dd>${esc(x.c)}</dd></div>`).join('')}</dl></div>
        <div class="live off"><i aria-hidden="true"></i>Not sent yet • waiting for signal</div></main></div>`; return;
    }
    if (!order) { $app.innerHTML = `<div class="page"><header class="band">${IG}${LOGO}<div class="ev">your order</div>${WAVE(390)}</header><main class="content"><h1>looking for your <em>order</em></h1><p class="note">If this doesn't change in a few seconds, it may have been placed on a different phone. Ask at the engraving table with your name.</p><a class="btn out" href="#/e/${encodeURIComponent(eventId)}">Back to the form</a></main></div>`; return; }
    const s = order.status === 'removed' ? 'picked' : order.status, pos = queue ? queue.indexOf(orderId) : -1;
    const sig = s + '|' + pos + '|' + (order.engraver || '') + '|' + (order.num || '');
    const steps = ['in line', 'being customized', 'ready'];
    const curIdx = { queue: 0, progress: 1, done: 2, picked: 2 }[s] ?? 0;
    const miles = `<ol class="miles">${steps.map((t, i) => `<li class="${i < curIdx || s === 'picked' ? 'dn' : ''}" ${i === curIdx && s !== 'picked' ? 'aria-current="step"' : ''}><b aria-hidden="true"></b>${t}</li>`).join('')}</ol>`;
    const item = `<div class="mini ${ev?.preview === false ? 'nopic' : ''}">${ev?.preview === false ? '' : `<span class="ph">${previewHTML(ev, order)}</span>`}<div><div class="nm">${esc(order.name)}</div><div class="ds">${esc(describe(ev, order, true))}<br>${esc((FONTS[order.font] || '').toLowerCase())}</div></div></div>`;
    const ok = connected && !stalled;
    const live = `<div class="live ${ok ? '' : 'off'}"><i aria-hidden="true"></i>${ok ? 'Live • updates on its own' : 'Weak signal • reconnecting…'}</div>`;
    const save = `<div class="save"><span>Copy link to save for later, or share with another person so they can order too!</span><button class="linkbtn" id="copy" type="button">Copy link</button></div>`;
    let html;
    if (s === 'done' || s === 'picked') {
      const pick = ev?.pickupNote || 'at the engraving table';
      html = `<header class="band readyband">${IG}${brandCorners(brand)}${brandTop(brand)}
        ${s === 'done' ? `<h1 style="margin-top:8px">it's <em>ready!</em></h1><div style="font-size:1.0625rem;margin-top:6px">pick it up ${esc(pick)}</div><div class="code">${orderNo({ ...order, id: orderId })}</div><div style="font-size:.875rem;margin-top:8px">show this code</div>`
        : `<h1 style="margin-top:8px">enjoy it, <em>${esc(order.name)}</em></h1><div style="font-size:1.0625rem;margin-top:6px">thanks for celebrating with us</div>`}${WAVE(390)}</header>
        <main class="content"><div class="proof">${ev?.preview === false ? '' : `<span class="ph">${previewHTML(ev, order)}</span>`}<div style="font:800 1.125rem var(--body)">${esc(order.name)}</div><div style="font-size:.875rem;color:var(--muted)">${order.engraver ? 'made by ' + esc(order.engraver) : ''}${tsDate(order.doneAt) ? ' • ' + fmtTime(tsDate(order.doneAt)) : ''}</div></div>${brandBottom(brand)}</main>
        <div class="bar"><a class="btn out" href="#/e/${encodeURIComponent(eventId)}">Personalize another item</a></div>`;
    } else {
      const state = s === 'progress'
        ? `<div class="eyebrow">it's happening</div><h1 class="cust">${esc(order.engraver || 'we')} ${order.engraver ? 'is' : 'are'} <em>customizing</em> your ${esc(pieceLabel(order).toLowerCase() || 'item')}</h1>`
        : `<div class="eyebrow">your order number</div><div class="big ${guestNo(order) ? '' : 'pending'}" aria-hidden="true">${guestNo(order) || 'just a sec…'}</div>${pos >= 0 ? `<h1 style="font-size:1.5rem;margin-top:8px" aria-hidden="true">${pos === 0 ? `you're <em>next</em>` : aheadText(pos)}</h1>` : `<p class="note" style="margin-top:8px;font-size:.9375rem">${queue === null ? 'finding your place…' : "we've got yours"}</p>`}`;
      html = `<header class="band gband">${IG}${brandCorners(brand)}${brandTop(brand)}<div class="ev">${guestNo(order) ? 'order ' + guestNo(order) : 'your order'}</div>${WAVE(390)}</header>
        <main class="content"><section class="hero"><div class="state">${state}</div>${miles}
          <button type="button" class="morehint" onclick="document.getElementById('details').scrollIntoView({behavior:'smooth',block:'start'})">your details ↓</button></section>
        <p class="vh" role="status" aria-atomic="true" id="announce"></p>
        <div class="proof mydetails" id="details">${ev?.preview === false ? '' : `<span class="ph">${previewHTML(ev, order)}</span>`}
          <dl class="rows"><div><dt>Name</dt><dd><b style="font-size:1.125rem">${esc(order.name)}</b></dd></div>
            <div><dt>Item</dt><dd>${esc(order.labels?.piece || pieceDef(order.item)?.it.label || order.item || '')}</dd></div>
            ${choiceLabels(order).map(x => `<div><dt>${esc(x.g)}</dt><dd>${esc(x.c)}</dd></div>`).join('')}
            <div><dt>Lettering</dt><dd>${esc(FONTS[order.font] || order.font || '')}</dd></div>
            ${order.phone ? `<div><dt>Text updates</dt><dd>${esc(fmtPhone(order.phone))}</dd></div>` : ''}
            <div><dt>Order</dt><dd>${guestNo(order) || 'just a sec…'}</dd></div></dl></div>
        ${save}${live}<a class="btn out" href="#/e/${encodeURIComponent(eventId)}">Personalize another item</a>${brandBottom(brand)}</main>`;
    }
    paint($app, `<div class="page">${html}</div>`);
    const ann = document.getElementById('announce');
    if (ann && sig !== lastSig) ann.textContent = s === 'progress' ? `${order.engraver || 'Your engraver'} is customizing your ${pieceLabel(order).toLowerCase() || 'item'}.` : (guestNo(order) ? `Your order number is ${guestNo(order)}. ` : '') + (pos >= 0 ? (pos === 0 ? "You're next." : `${aheadText(pos)[0].toUpperCase() + aheadText(pos).slice(1)}.`) : "You're in line.");
    if (sig !== lastSig && lastSig && s === 'done') { try { navigator.vibrate && navigator.vibrate([200, 100, 200]); } catch (e) {} document.title = '✓ Ready — Ivelisse'; }
    lastSig = sig;
    const c = document.getElementById('copy');
    if (c) c.onclick = () => (navigator.clipboard?.writeText(link) || Promise.reject()).then(() => toast('Link copied')).catch(() => toast(link));
  }
  let stopOrder = null, relisten = null, listenFails = 0, alive = true;
  const listen = () => {
    if (stopOrder) stopOrder(); clearTimeout(relisten);
    stopOrder = onSnapshot(doc(db, 'events', eventId, 'orders', orderId), { includeMetadataChanges: true }, s => {
      heardServer(s); if (!s.metadata.fromCache) listenFails = 0;
      // The first answer on opening comes from the phone's copy: don't flash "weak signal" in the first 3 s.
      connected = !s.metadata.fromCache || (Date.now() - openedAt < 3000 && connected); order = s.exists() ? s.data({ serverTimestamps: 'estimate' }) : null;
      unsent = s.exists() && s.metadata.hasPendingWrites && !!mineEntry(eventId, orderId)?.pending;
      if (s.exists() && !s.metadata.hasPendingWrites && !s.metadata.fromCache) patchMine(eventId, orderId, { pending: null, failed: null });
      render();
    }, e => {
      if (notMine(e)) return;
      render();
      // The live connection can be refused when it opens a moment before the order finishes saving
      // (or drops on bad signal). It doesn't come back on its own, so open it again.
      clearTimeout(relisten); if (alive) relisten = setTimeout(listen, Math.min(15000, 1500 * ++listenFails));
    });
  };
  listen();
  unsubs.push(() => { alive = false; clearTimeout(relisten); stopOrder && stopOrder(); });
  // Only trust the line once it comes from the server. Right after submitting, the phone's own pending
  // write makes the line look like it holds just this order, which would wrongly say "you're next".
  unsubs.push(onSnapshot(doc(db, 'events', eventId, 'public', 'queue'), { includeMetadataChanges: true }, s => {
    heardServer(s); if (s.metadata.hasPendingWrites || s.metadata.fromCache) return;
    queue = s.exists() ? (s.data().ids || []) : []; render();
  }, () => {}));
  // Phones pause live connections in the background; re-check straight from the server when the page
  // comes back on screen and every 15s until the piece is ready, so the status can't get stuck.
  // A check that gets no answer in 8 s means the signal is dead even if the phone says it's connected:
  // show it, and restart the connection so updates resume the moment signal is back.
  async function refresh(full = true) {
    try {
      const q = await timeout(getDocFromServer(doc(db, 'events', eventId, 'public', 'queue')), 8000);
      queue = q.exists() ? (q.data().ids || []) : [];
      if (full || !order || unsent) {
        try { const o = await timeout(getDocFromServer(doc(db, 'events', eventId, 'orders', orderId)), 8000); if (o.exists()) { order = o.data({ serverTimestamps: 'estimate' }); unsent = false; patchMine(eventId, orderId, { pending: null, failed: null }); } }
        catch (e) { if (e.code === 'timeout') throw e; if (mineEntry(eventId, orderId)?.pending) flushPending(eventId); else throw e; }
      }
      connected = true; render();
    } catch (e) { if (notMine(e)) return; connected = false; render(); }
  }
  // Dead air: Wi-Fi says connected but nothing gets through. Checked every 12 s while the page is on screen.
  signalWatch(v => { stalled = v; render(); if (!v) { listen(); refresh(); } });
  const onState = e => { if (e.detail?.id === orderId) { listen(); refresh(); } };
  addEventListener('orderstate', onState); unsubs.push(() => removeEventListener('orderstate', onState));
  const vis = () => { if (document.visibilityState === 'visible') { listen(); refresh(); } };
  document.addEventListener('visibilitychange', vis); addEventListener('focus', vis); addEventListener('pageshow', vis);
  unsubs.push(() => { document.removeEventListener('visibilitychange', vis); removeEventListener('focus', vis); removeEventListener('pageshow', vis); });
  // Live listeners usually win, but phones can be slow to open them. Fetch right away, then
  // re-check the line every 5s and the order itself every 10s until the piece is ready.
  refresh();
  let tick = 0;
  // Once it's ready the page only needs a slow safety check (every 30s), in case staff undo it.
  const settled = () => order && ['done', 'picked', 'removed'].includes(order.status);
  timers.push(setInterval(() => { tick++; if (settled()) { if (tick % 6 === 0) refresh(true); } else refresh(tick % 2 === 0); }, 5000));
  photoRerender = render;
  render();
}

// ---------- text preview ----------
// Shows guests what the order texts look like, laid out like the iPhone Messages app.
// Nothing is sent; it's a simulation built from this order.
const TEXT_FROM = '+1 (469) 398-8476';
// Steph's Google Business Profile link.
const REVIEW_URL = 'https://share.google/pYr87ENQgaxoU85Ng';
const IG_URL = 'https://instagram.com/ivelissedesigns';
const FOLLOW_URL = 'https://orders.ivelissedesigns.com/review'; // clean address that forwards to the Google Maps review page
const OLD_FOLLOW_URL = 'https://maps.app.goo.gl/zyrToGerBpppPteV8'; // events saved with this are sent the clean address instead
const reviewLink = l => (!l || l === OLD_FOLLOW_URL) ? FOLLOW_URL : l;
// Picture texted with the thank-you when an event doesn't set its own (public, so Twilio can fetch it).
const FOLLOW_IMG = 'followup.jpg';
const followRef = id => doc(db, 'events', id, 'public', 'followup');
// The finished picture texted with the thank-you (square JPEG, cropped as framed in the adjust window).
const followImgRef = id => doc(db, 'events', id, 'public', 'followupImg');
// The most recently saved thank-you link and picture, used as the starting point for new events.
const lastFollowRef = () => doc(db, 'config', 'followup'), lastFollowImgRef = () => doc(db, 'config', 'followupImg');
// The texted picture also goes to Firebase Storage so Twilio gets a public link (followupImg.url).
async function uploadFollow(eventId, dataUrl) {
  const S = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js');
  const st = S.getStorage(fb), r = S.ref(st, `followup/${eventId}-${Date.now()}.jpg`);
  await S.uploadString(r, dataUrl, 'data_url', { contentType: 'image/jpeg', cacheControl: 'public,max-age=31536000' });
  return S.getDownloadURL(r);
}
async function bakeFit(src, fit, size = 1080) {
  const im = new Image(); im.src = src; await im.decode();
  const c = document.createElement('canvas'); c.width = c.height = size; const g = c.getContext('2d');
  g.fillStyle = '#ffffff'; g.fillRect(0, 0, size, size);
  const w = size * (fit?.z || 1), h = w * im.naturalHeight / im.naturalWidth;
  const cx = size / 2 + size * (fit?.x || 0) / 100, cy = size / 2 + size * (fit?.y || 0) / 100;
  g.imageSmoothingQuality = 'high'; g.drawImage(im, cx - w / 2, cy - h / 2, w, h);
  let out = c.toDataURL('image/jpeg', 0.88); if (out.length > 850000) out = c.toDataURL('image/jpeg', 0.75);
  return out;
}
let textCssDone = false;
function textCss() {
  if (textCssDone) return; textCssDone = true;
  const s = document.createElement('style');
  s.textContent = `
.txtbtn{position:fixed;top:max(10px,env(safe-area-inset-top));right:10px;z-index:40;display:flex;align-items:center;gap:6px;min-height:40px;padding:0 14px;border:0;border-radius:20px;background:rgba(255,255,255,.94);color:#2b2522;font:700 .875rem var(--body);box-shadow:0 2px 10px rgba(0,0,0,.18);cursor:pointer}
.txtbtn svg{width:18px;height:18px}
.ims-wrap{position:fixed;inset:0;z-index:100;background:rgba(20,14,10,.55);display:flex;align-items:center;justify-content:center;animation:imsFade .2s ease}
@keyframes imsFade{from{opacity:0}to{opacity:1}}
.ims{width:100%;height:100%;background:#fff;display:flex;flex-direction:column;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text','Helvetica Neue',Helvetica,Arial,sans-serif;color:#000;-webkit-font-smoothing:antialiased;overflow:hidden;position:relative}
@media (min-width:520px) and (min-height:760px){.ims{width:390px;height:844px;max-height:94vh;border-radius:54px;border:11px solid #111;box-shadow:0 30px 80px rgba(0,0,0,.45)}.ims .ims-island{display:block}}
.ims-status{height:47px;flex:none;display:flex;align-items:center;justify-content:space-between;padding:0 30px 0 34px;font-weight:600;font-size:16px;letter-spacing:-.2px;position:relative}
.ims-island{display:none;position:absolute;top:10px;left:50%;transform:translateX(-50%);width:122px;height:35px;border-radius:20px;background:#000}
.ims-icons{display:flex;gap:6px;align-items:center}
.ims-icons svg{height:12px;width:auto;display:block}
.ims-head{flex:none;display:grid;grid-template-columns:70px 1fr 70px;align-items:start;padding:2px 8px 8px;background:rgba(249,249,249,.94);border-bottom:.5px solid rgba(0,0,0,.18)}
.ims-back{border:0;background:none;color:#007aff;font-size:17px;display:flex;align-items:center;gap:2px;padding:10px 0 0;cursor:pointer;font-family:inherit}
.ims-back svg{width:12px;height:20px}
.ims-who{display:flex;flex-direction:column;align-items:center;gap:4px}
.ims-av{width:48px;height:48px;border-radius:50%;background:linear-gradient(#a5abb8,#858a96);display:flex;align-items:flex-end;justify-content:center;overflow:hidden}
.ims-av svg{width:40px;height:40px}
.ims-name{font-size:11px;color:#000;display:flex;align-items:center;gap:2px}
.ims-name svg{width:6px;height:10px;opacity:.4}
.ims-body{flex:1;overflow-y:auto;padding:10px 16px 14px;display:flex;flex-direction:column;-webkit-overflow-scrolling:touch}
.ims-meta{text-align:center;font-size:11px;color:#8a8a8e;margin:14px 0 8px;line-height:1.35}
.ims-meta b{font-weight:600}
.ims-row{display:flex;margin-top:2px;animation:imsPop .28s cubic-bezier(.2,.9,.3,1.2)}
@keyframes imsPop{from{opacity:0;transform:translateY(8px) scale(.96)}to{opacity:1;transform:none}}
.ims-b{position:relative;max-width:75%;background:#e9e9eb;color:#000;border-radius:18px;padding:7px 12px 8px;font-size:17px;line-height:1.29;letter-spacing:-.2px;word-wrap:break-word;overflow-wrap:anywhere}
.ims-b a{color:#000;text-decoration:underline}
.ims-row.tail .ims-b:not(.ims-pic)::before{content:'';position:absolute;left:-7px;bottom:0;width:20px;height:18px;background:#e9e9eb;border-bottom-right-radius:16px 14px}
.ims-row.tail .ims-b:not(.ims-pic)::after{content:'';position:absolute;left:-26px;bottom:0;width:26px;height:18px;background:#fff;border-bottom-right-radius:10px}
.ims-pic{padding:0;overflow:hidden;width:220px;max-width:62%;background:#e9e9eb;border-radius:18px}
.ims-pic img,.ims-pic svg{display:block;width:100%;height:auto}
.ims-pic .ph-wrap{aspect-ratio:3/4;display:flex;align-items:center;justify-content:center;background:#f4ece5}
.ims-pic .ph-wrap>*{width:100%;height:100%;object-fit:cover}
.ims-card{max-width:75%;width:260px;border-radius:18px;overflow:hidden;background:#e9e9eb;margin-top:2px}
.ims-card .hero{height:120px;background:linear-gradient(135deg,#b85c3a,#d9aa98);display:flex;align-items:center;justify-content:center;color:#fff8f0;font:400 30px var(--script,cursive)}
.ims-card .meta{padding:8px 12px 10px;font-size:13px;line-height:1.3}
.ims-card .t{font-weight:600;color:#000}
.ims-card .d{color:#8a8a8e}
.ims-typing{display:flex;gap:4px;align-items:center;padding:12px 14px}
.ims-typing i{width:8px;height:8px;border-radius:50%;background:#8e8e93;animation:imsDot 1.2s infinite}
.ims-typing i:nth-child(2){animation-delay:.15s}.ims-typing i:nth-child(3){animation-delay:.3s}
@keyframes imsDot{0%,60%,100%{opacity:.35;transform:none}30%{opacity:1;transform:translateY(-2px)}}
.ims-foot{flex:none;display:flex;align-items:center;gap:10px;padding:6px 12px 10px;background:#fff}
.ims-plus{width:34px;height:34px;border-radius:50%;background:#eeeef0;display:flex;align-items:center;justify-content:center;flex:none}
.ims-plus svg{width:16px;height:16px}
.ims-field{flex:1;height:36px;border:1px solid #c7c7cc;border-radius:18px;display:flex;align-items:center;justify-content:space-between;padding:0 6px 0 14px;color:#b0b0b5;font-size:16px}
.ims-field svg{width:18px;height:18px}
.ims-home{flex:none;height:22px;display:flex;align-items:center;justify-content:center}
.ims-home i{width:134px;height:5px;border-radius:3px;background:#000}
.ims-note{flex:none;display:flex;align-items:center;justify-content:center;gap:8px;padding:6px 12px 2px;font-size:11px;color:#8a8a8e}
.ims-replay{border:0;background:none;color:#007aff;font:600 12px -apple-system,system-ui,sans-serif;padding:4px 6px;cursor:pointer}
@media (prefers-reduced-motion:reduce){.ims-row,.ims-wrap{animation:none}.ims-typing i{animation:none}}`;
  document.head.appendChild(s);
}
const TXT_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z"/></svg>`;
function textButtonHTML() { textCss(); return `<button class="txtbtn" id="txtsim" type="button" aria-label="Preview the texts you'll get">${TXT_ICON}Texts</button>`; }

function showTextSim(ev, order, pos, link) {
  textCss();
  const name = order.name || 'there';
  const piece = pieceLabel(order).toLowerCase() || 'item';
  const pick = ev?.pickupNote || 'at the engraving table';
  const t0 = tsDate(order.createdAt) || tsDate(order.clientAt) || new Date();
  const at = m => new Date(t0.getTime() + m * 60000);
  const clock = d => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  const day = d => { const n = new Date(); n.setHours(0, 0, 0, 0); const x = new Date(d); x.setHours(0, 0, 0, 0); const diff = Math.round((x - n) / 864e5); return diff === 0 ? 'Today' : diff === 1 ? 'Tomorrow' : x.toLocaleDateString('en-US', { weekday: 'long' }); };
  const stamp = d => `${day(d)} ${clock(d)}`;
  // The thank-you goes out a few hours later, but never overnight: late orders get it the next morning at 10.
  // The thank-you goes out at 9 AM the morning after the event.
  const thanksAt = (() => { const m = ev?.date ? new Date(ev.date + 'T09:00:00') : new Date(at(0)); m.setDate(m.getDate() + 1); m.setHours(9, 0, 0, 0); return m; })();
  const follow = reviewLink(ev?.followLink);
  const now = new Date();
  const linkA = u => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u)}</a>`;
  const card = (title, domain, hero) => `<div class="ims-card"><div class="hero">${hero}</div><div class="meta"><div class="t">${esc(title)}</div><div class="d">${esc(domain)}</div></div></div>`;
  // Each step: a centered timestamp (optional) and the bubbles that arrive together.
  const on = textsOn(ev);
  const steps = [
    ...(!on.placed ? [] : [{ meta: `<b>Text Message</b><br>${stamp(at(0))}`, items: [
      `Ivelisse Designs: You're in line, ${esc(name)}! Order #${orderNo(order)} (${esc(piece)}) is being made. ${on.ready ? "Enjoy the event and we'll text when it's ready." : 'Enjoy the event!'} Reply STOP to opt out, HELP for help.`] }]),
    ...(!on.ready ? [] : [{ meta: `${stamp(at(18))}`, items: [`Ivelisse Designs: Your order is READY! Order #${orderNo(order)} (${esc(piece)}) is waiting for you ${esc(pick)}. Reply STOP to opt out.`] }]),
    ...(!on.thanks ? [] : [{ meta: `${stamp(thanksAt)}`, items: [
      `Ivelisse Designs: Hi ${esc(name)}, the @ivelissedesigns team hopes you're enjoying your ${esc(piece)}! We'd be so grateful if you left us a quick review. It keeps us doing what we love. Thank you!<br>${linkA(follow)}<br><br>Reply STOP to opt out.`,
      { card: card('Ivelisse Designs', follow.replace(/^https?:\/\//, '').split('/')[0], `<img src="${FOLLOW_IMG}" alt="" style="width:100%;height:100%;object-fit:cover">`) }] }])
  ];

  const wrap = document.createElement('div');
  wrap.className = 'ims-wrap';
  wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-modal', 'true'); wrap.setAttribute('aria-label', 'Preview of your order texts');
  wrap.innerHTML = `<div class="ims">
    <div class="ims-status"><span>${clock(now).replace(/\s?[AP]M$/i, '')}</span><span class="ims-island"></span>
      <span class="ims-icons"><svg viewBox="0 0 18 12"><rect x="0" y="8" width="3" height="4" rx="1"/><rect x="5" y="5.5" width="3" height="6.5" rx="1"/><rect x="10" y="3" width="3" height="9" rx="1"/><rect x="15" y="0" width="3" height="12" rx="1"/></svg>
      <svg viewBox="0 0 16 12"><path d="M8 2.6c2.2 0 4.2.9 5.7 2.3l1.1-1.1A9.6 9.6 0 0 0 8 1 9.6 9.6 0 0 0 1.2 3.8l1.1 1.1A8 8 0 0 1 8 2.6zm0 3.3c1.3 0 2.5.5 3.4 1.4l1.1-1.1A6.4 6.4 0 0 0 8 4.3a6.4 6.4 0 0 0-4.5 1.9l1.1 1.1A4.8 4.8 0 0 1 8 5.9zm0 3.3a1.6 1.6 0 0 0-1.1.5L8 11l1.1-1.3A1.6 1.6 0 0 0 8 9.2z"/></svg>
      <svg viewBox="0 0 27 12"><rect x=".5" y=".5" width="22" height="11" rx="3.2" fill="none" stroke="currentColor" opacity=".4"/><rect x="2" y="2" width="16" height="8" rx="2"/><path d="M24 4v4c.8-.3 1.4-1.1 1.4-2s-.6-1.7-1.4-2z" opacity=".4"/></svg></span></div>
    <div class="ims-head"><button class="ims-back" type="button" aria-label="Close preview"><svg viewBox="0 0 12 20"><path d="M10 2 2 10l8 8" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <div class="ims-who"><div class="ims-av"><svg viewBox="0 0 40 40" fill="#fff"><circle cx="20" cy="15" r="8"/><path d="M4 40c0-9 7-15 16-15s16 6 16 15z"/></svg></div><div class="ims-name">${TEXT_FROM}<svg viewBox="0 0 6 10"><path d="M1 1l4 4-4 4" fill="none" stroke="#000" stroke-width="1.5"/></svg></div></div><span></span></div>
    <div class="ims-body" aria-live="polite"></div>
    <div class="ims-note"><span>Preview only. No texts were sent.</span><button class="ims-replay" type="button">Replay</button></div>
    <div class="ims-foot"><span class="ims-plus"><svg viewBox="0 0 16 16"><path d="M8 2v12M2 8h12" stroke="#8e8e93" stroke-width="2" stroke-linecap="round"/></svg></span>
      <span class="ims-field">Text Message • SMS<svg viewBox="0 0 24 24" fill="none" stroke="#b0b0b5" stroke-width="2" stroke-linecap="round"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg></span></div>
    <div class="ims-home"><i></i></div></div>`;
  document.body.appendChild(wrap);
  const body = wrap.querySelector('.ims-body');
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let timer = null, alive = true;
  const wait = ms => new Promise(r => { timer = setTimeout(r, reduce ? 0 : ms); });
  const scroll = () => body.scrollTo({ top: body.scrollHeight, behavior: reduce ? 'auto' : 'smooth' });
  function bubble(it, tail) {
    const row = document.createElement('div'); row.className = 'ims-row' + (tail ? ' tail' : '');
    if (typeof it === 'string') row.innerHTML = `<div class="ims-b">${it}</div>`;
    else if (it.pic) row.innerHTML = `<div class="ims-b ims-pic"><div class="ph-wrap">${it.pic}</div></div>`;
    else row.innerHTML = it.card;
    body.appendChild(row); scroll();
  }
  async function play() {
    body.innerHTML = '';
    for (const st of steps) {
      if (!alive) return;
      const m = document.createElement('div'); m.className = 'ims-meta'; m.innerHTML = st.meta; body.appendChild(m);
      for (let i = 0; i < st.items.length; i++) {
        const it = st.items[i];
        if (typeof it === 'string' || it.pic) {
          const ty = document.createElement('div'); ty.className = 'ims-row tail'; ty.innerHTML = `<div class="ims-b ims-typing"><i></i><i></i><i></i></div>`;
          body.appendChild(ty); scroll(); await wait(1100); if (!alive) return; ty.remove();
        } else await wait(250);
        if (!alive) return;
        const lastText = st.items.slice(i + 1).every(x => typeof x !== 'string' && !x.pic);
        bubble(it, (typeof it === 'string' || it.pic) && lastText);
      }
      await wait(1300);
    }
  }
  function close() { alive = false; clearTimeout(timer); removeEventListener('keydown', key); wrap.remove(); document.getElementById('txtsim')?.focus(); }
  const key = e => { if (e.key === 'Escape') close(); };
  addEventListener('keydown', key);
  wrap.querySelector('.ims-back').onclick = close;
  wrap.onclick = e => { if (e.target === wrap) close(); };
  wrap.querySelector('.ims-replay').onclick = () => { alive = false; clearTimeout(timer); setTimeout(() => { alive = true; play(); }, 0); };
  wrap.querySelector('.ims-back').focus();
  play();
}

// ---------- demo event ----------
// A practice event with sample orders in every stage. Reset wipes its orders (including any test
// orders placed through the guest form) and puts the samples back. Real events are never touched.
const DEMO_ID = 'demo';
const DEMO_ENGRAVERS = ['Steph', 'Veronica', 'Christina', 'DeVaughn'];
const DEMO_ORDERS = [
  // [id, name, item, color, addon, font, status, engraver, minutes ago submitted, started, ready, picked up]
  ['demo-r3k8', 'Harper', 'bagtag', 'black', 'none', 'script', 'picked', 'Steph', 48, 44, 39, 35],
  ['demo-w5n2', 'Ethan', 'tumbler', 'black', 'stars', 'serif', 'picked', 'Veronica', 45, 41, 34, 30],
  ['demo-h7q4', 'Camila', 'bagtag', 'blush', 'heart', 'script', 'done', 'Christina', 38, 33, 27, null],
  ['demo-t9b6', 'Noah', 'tumbler', 'white', 'none', 'serif', 'done', 'Steph', 34, 28, 21, null],
  ['demo-m2x7', 'Ava', 'bagtag', 'tan', 'stars', 'script', 'done', 'Veronica', 30, 24, 16, null],
  ['demo-c4j9', 'Priya', 'tumbler', 'terracotta', 'heart', 'script', 'progress', 'Steph', 22, 5, null, null],
  ['demo-p6d3', 'Jordan', 'bagtag', 'black', 'stars', 'serif', 'progress', 'Veronica', 19, 3, null, null],
  ['demo-k8f5', 'Maya', 'bagtag', 'tan', 'none', 'script', 'queue', null, 14, null, null, null],
  ['demo-y3g7', 'Liam', 'tumbler', 'black', 'none', 'serif', 'queue', null, 11, null, null, null],
  ['demo-b5v2', 'Sofia', 'bagtag', 'blush', 'heart', 'script', 'queue', null, 7, null, null, null],
  ['demo-z7s4', 'Zoe', 'tumbler', 'white', 'stars', 'script', 'queue', null, 3, null, null, null]
];
async function resetDemo() {
  const evRef = doc(db, 'events', DEMO_ID);
  const old = await getDoc(evRef).catch(() => null);
  const prev = old && old.exists() ? old.data() : null;
  const today = new Date(); const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
  if (await isStaff()) await setDoc(evRef, { name: 'Demo event', date, engravers: DEMO_ENGRAVERS, items: { bagtag: true, tumbler: true }, hidden: prev?.hidden || {},
    photos: prev?.photos || {}, pickupNote: prev?.pickupNote || 'at the engraving table', open: true, demo: true, createdAt: prev?.createdAt || serverTimestamp() });
  // Clear every order in the demo event.
  const snap = await getDocs(collection(db, 'events', DEMO_ID, 'orders'));
  for (let i = 0; i < snap.docs.length; i += 400) { const b = writeBatch(db); snap.docs.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); }
  // Orders have to start in the queue (same rule guests follow), then get moved to their stage.
  const ago = m => m == null ? null : Timestamp.fromMillis(Date.now() - m * 60000);
  const make = writeBatch(db), place = writeBatch(db);
  DEMO_ORDERS.forEach(([id, name, item, color, addon, font, status, engraver, sub, started, ready, picked]) => {
    const ref = doc(db, 'events', DEMO_ID, 'orders', id);
    make.set(ref, { uid: user.uid, service: 'engraving', item, opts: { color, addon }, font, name, status: 'queue', engraver: null, createdAt: ago(sub), clientAt: Date.now() - sub * 60000, demo: true });
    if (status !== 'queue') place.update(ref, { status, engraver, startedAt: ago(started), doneAt: ago(ready), pickedAt: ago(picked), updatedAt: serverTimestamp() });
  });
  await make.commit();
  place.set(doc(db, 'events', DEMO_ID, 'public', 'queue'), { ids: DEMO_ORDERS.filter(o => o[6] === 'queue').map(o => o[0]), updatedAt: serverTimestamp() });
  await place.commit();
}
async function confirmResetDemo(exists) {
  if (exists && !confirm('Reset the demo event? This clears every order in it and puts the sample orders back. Real events are not touched.')) return false;
  try { await resetDemo(); toast(exists ? 'Demo reset' : 'Demo event ready'); return true; }
  catch (e) { toast('Demo reset failed: ' + (e.code || e.message)); return false; }
}

// ---------- board ----------
// Each move carries a fresh id with the status it moved from; the database only takes it if that's still the status.
const mvId = () => Math.random().toString(36).slice(2, 10);
async function boardPage(eventId) {
  setPhotoEvent(eventId);
  let ev = null, orders = [], fromCache = false, lastQueueSig = '', dragging = false, openWho = null, pickupQuery = '', archOpen = false;
  setupPill();
  const me = staffName(eventId);
  let stalled = false;
  const online = () => navigator.onLine && !fromCache && !stalled;
  signalWatch(v => { stalled = v; render(); });
  let evGone = false;
  unsubs.push(onSnapshot(doc(db, 'events', eventId), s => { heardServer(s); ev = s.exists() ? s.data() : null; evGone = !s.exists() && !s.metadata.fromCache;
    boardLive = ev && ev.open !== false ? eventId : null; if (!boardLive) showUpdate(); render(); }));
  unsubs.push(() => { if (boardLive === eventId) boardLive = null; });
  unsubs.push(onSnapshot(query(collection(db, 'events', eventId, 'orders'), orderBy('createdAt')), { includeMetadataChanges: true }, s => {
    heardServer(s); orders = s.docs.map(d => ({ id: d.id, pending: d.metadata.hasPendingWrites, ...d.data({ serverTimestamps: 'estimate' }) }));
    fromCache = s.metadata.fromCache; render(); housekeeping();
  }, e => { if (e.code === 'permission-denied') location.replace(`${baseUrl()}#/staff/${encodeURIComponent(eventId)}`); }));
  const onl = () => render(); addEventListener('online', onl); addEventListener('offline', onl);
  unsubs.push(() => { removeEventListener('online', onl); removeEventListener('offline', onl); });
  timers.push(setInterval(() => render(), 30000)); // refresh wait ages

  // Number orders 01, 02, … in the order they came in. Every board device works it out the same way,
  // so two iPads open at once write the same numbers.
  // Housekeeping (numbers and the public line) waits a moment, with each iPad waiting a slightly different time,
  // so a rush doesn't have every iPad rewriting the same records at once. An iPad skips what another already did,
  // and a check every 5 s catches anything missed.
  let houseTimer = null, serverQueueSig = null, queueInFlight = null; const numInFlight = new Set();
  unsubs.push(onSnapshot(doc(db, 'events', eventId, 'public', 'queue'), s => { if (!s.metadata.fromCache && !s.metadata.hasPendingWrites) serverQueueSig = (s.exists() ? (s.data().ids || []) : []).join(','); }, () => {}));
  const housekeeping = () => { clearTimeout(houseTimer); houseTimer = setTimeout(() => { numberOrders(); syncQueue(); }, 300 + Math.random() * 900); };
  unsubs.push(() => clearTimeout(houseTimer));
  timers.push(setInterval(() => { numberOrders(); syncQueue(); }, 5000));
  // Order numbers come from one shared counter, taken in turn (a transaction), so two iPads that see orders arrive in a
  // slightly different order can never hand out the same number. Older database rules that don't allow the counter
  // yet: fall back to each iPad counting up on its own.
  const counterRef = doc(db, 'events', eventId, 'public', 'counter');
  let numbering = false, legacyNums = false;
  const byArrival = (x, y) => (tsDate(x.createdAt) || 0) - (tsDate(y.createdAt) || 0);
  async function numberOrders() {
    if (fromCache || numbering) return;
    const todo = orders.filter(o => !o.num && !o.pending && tsDate(o.createdAt) && o.status !== 'removed' && !numInFlight.has(o.id)).sort(byArrival);
    if (!todo.length) return;
    if (legacyNums) {
      let top = Math.max(0, ...orders.filter(o => o.status !== 'removed').map(o => o.num || 0));
      todo.forEach(o => { o.num = ++top; numInFlight.add(o.id); updateDoc(doc(db, 'events', eventId, 'orders', o.id), { num: o.num }).catch(() => {}).finally(() => numInFlight.delete(o.id)); });
      return;
    }
    numbering = true;
    try {
      for (const o of todo) {
        const floor = Math.max(0, ...orders.filter(x => x.status !== 'removed').map(x => x.num || 0));
        await timeout(runTransaction(db, async tx => {
          const r = doc(db, 'events', eventId, 'orders', o.id);
          const os = await tx.get(r), cs = await tx.get(counterRef);
          if (!os.exists() || os.data().num || os.data().status === 'removed') return;
          const n = (cs.exists() ? (cs.data().n || 0) : floor) + 1;
          tx.set(counterRef, { n, updatedAt: serverTimestamp() }); tx.update(r, { num: n });
        }), 15000);
      }
    } catch (e) { if (e.code === 'permission-denied') { legacyNums = true; numbering = false; return numberOrders(); } }
    finally { numbering = false; }
  }
  function syncQueue() {
    if (fromCache) return; // never publish the line from this iPad's saved copy; wait for the live list
    const ids = orders.filter(o => o.status === 'queue').map(o => o.id), sig = ids.join(',');
    if (sig === serverQueueSig || sig === queueInFlight) return; queueInFlight = sig;
    setDoc(doc(db, 'events', eventId, 'public', 'queue'), { ids, updatedAt: serverTimestamp() }).catch(() => {}).finally(() => { if (queueInFlight === sig) queueInFlight = null; });
  }
  const staff = () => (ev?.engravers?.length ? ev.engravers : ['Steph']);
  // Anyone can hold any number of pieces; oldest started sits at the top of their column.
  const holding = e => orders.filter(o => o.status === 'progress' && o.engraver === e).sort((a, b) => (tsDate(a.startedAt) || 0) - (tsDate(b.startedAt) || 0));
  const mins = o => { const d = tsDate(o.createdAt) || tsDate(o.clientAt); return d ? Math.max(0, Math.round((Date.now() - d) / 60000)) : 0; };
  const pendChip = o => o.pending ? `<div class="pend">${online() ? 'Saving…' : 'Offline • move pending'}</div>` : '';

  // Up to 3 staff: one button each (1 = full width, 2 = left and right, 3 = thirds). More than 3: tap to open the list.
  function assignRow(o) {
    const names = staff();
    const btn = e => `<button type="button" class="as ${e === me ? 'me' : ''}" data-start="${o.id}" data-who="${esc(e)}" aria-label="Assign to ${esc(e)}">${names.length === 1 ? 'Assign to ' : ''}${esc(e)}</button>`;
    if (names.length <= 3) return `<div class="assign n${names.length}">${names.map(btn).join('')}</div>`;
    return `<div class="assign n1"><button type="button" class="as" data-pick="${o.id}" aria-expanded="${openWho === o.id}">${openWho === o.id ? 'Assign to… ▴' : 'Tap to assign ▾'}</button></div>
      ${openWho === o.id ? `<div class="assign n2">${names.map(btn).join('')}</div>` : ''}`;
  }
  function queueCard(o, i) {
    const m = mins(o);
    return `<div class="qc" data-id="${o.id}"><div class="nm"><span class="pos" aria-label="Position ${i + 1}">${i + 1}</span>${esc(o.name)}</div><div class="ds">#${orderNo(o)} • ${esc(describe(ev, o, true))} • ${esc(fontTag(o.font))}${o.phone ? ' • <b class="txt">gets texts</b>' : ''}</div>
      <div class="ft"><span class="age ${m >= 10 ? 'hot' : ''}">waiting ${m} min</span></div>${assignRow(o)}${pendChip(o)}</div>`;
  }
  function nowCard(o) {
    const st = tsDate(o.startedAt); const m = st ? Math.max(0, Math.round((Date.now() - st) / 60000)) : 0;
    return `<div class="now" data-id="${o.id}"><div class="top"><div><div class="nm">${esc(o.name)}</div><div class="ds">#${orderNo(o)} • ${esc(describe(ev, o, true))}<br>${esc(fontTag(o.font))} • ${m} min in</div></div></div>
      <div class="acts2"><button class="ret" type="button" data-return="${o.id}">Return to queue</button><button class="rd" type="button" data-ready="${o.id}">Mark ready!</button></div>${pendChip(o)}</div>`;
  }
  function readyCard(o) {
    return `<div class="rc" data-id="${o.id}"><button class="rmx" type="button" data-remove="${o.id}" aria-label="Remove ${esc(o.name)}'s order from the board">✕</button><div><div class="nm">${esc(o.name)} <span class="cd">#${orderNo(o)}</span></div><div class="ds">${esc(describe(ev, o))}${o.engraver ? ' • ' + esc(o.engraver) : ''}</div></div>
      <button class="pk2" type="button" data-picked="${o.id}">Picked up</button>${pendChip(o)}</div>`;
  }
  function archCard(o) {
    const pk = tsDate(o.pickedAt), m = pk ? Math.max(0, Math.round((Date.now() - pk) / 60000)) : null;
    return `<div class="ac" data-id="${o.id}"><div><div class="nm">${esc(o.name)} <span class="cd">#${orderNo(o)}</span></div><div class="ds">${esc(describe(ev, o))}${o.engraver ? ' • ' + esc(o.engraver) : ''}${m != null ? ` • picked up ${m} min ago` : ''}</div></div>
      <button class="unpk" type="button" data-unpick="${o.id}" aria-label="Send ${esc(o.name)}'s order back to Ready">Back to ready</button>${pendChip(o)}</div>`;
  }
  // Whole-event progress: finished (ready + picked up) and engraving now, out of every order still on the board.
  function progHTML(n) {
    const total = n.q + n.p + n.r + n.x, fin = n.r + n.x;
    if (!total) return '';
    const pc = v => (v / total * 100).toFixed(2) + '%';
    return `<div class="prog" role="progressbar" aria-label="Orders finished" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${fin}">
      <div class="pbar"><i class="pf" style="width:${pc(fin)}"></i><i class="pe" style="width:${pc(n.p)}"></i></div>
      <div class="plab"><b>${fin} of ${total} finished</b><span>${n.p} engraving • ${n.q} waiting</span></div></div>`;
  }
  let force = false;
  function render(again = false) {
    if (again === true) force = true;
    if (dragging) return;
    if (!ev && evGone) { $app.innerHTML = `<div class="page"><main class="content"><h1>event not <em>found</em></h1><a class="btn out" href="#/">Back to Events</a></main></div>`; return; }
    if (!ev) { $app.innerHTML = `<div class="page"><p class="note" style="padding:40px">Loading board…</p></div>`; return; }
    const dlgOpen = document.getElementById('pk')?.open; const qv = document.getElementById('find')?.value ?? pickupQuery;
    const q = orders.filter(o => o.status === 'queue'), ready = orders.filter(o => o.status === 'done');
    // Picked-up archive, newest pickup first.
    const arch = orders.filter(o => o.status === 'picked').sort((a, b) => (tsDate(b.pickedAt) || 0) - (tsDate(a.pickedAt) || 0));
    const n = { q: q.length, p: orders.filter(o => o.status === 'progress').length, r: ready.length, x: orders.filter(o => o.status === 'picked').length };
    // Pieces held by someone no longer on the event still need a home on screen.
    const names = [...staff(), ...new Set(orders.filter(o => o.status === 'progress' && o.engraver && !staff().includes(o.engraver)).map(o => o.engraver))];
    paint($app, `<div class="boardpage">
      <header class="bh">${LOGO}<div><div class="t">${esc(ev.name)}</div><div class="sub">${esc(fmtDate(ev.date))}</div></div>
        <div class="k"><span><b>${n.q}</b>waiting</span><span><b>${n.p}</b>in progress</span><span><b>${n.x}</b>picked up</span>
          <button class="pu" id="openpk" type="button">Find by code ›</button><button class="pu clr" type="button" data-copylink="${esc(guestUrl(eventId))}">Copy order link</button><a class="pu clr" id="bpov" href="#/e/${encodeURIComponent(eventId)}">Client's POV</a><button class="pu clr" id="clr" type="button">Clear board</button>
          <span class="lv ${online() ? '' : 'off'}"><i aria-hidden="true"></i>${online() ? 'Live' : navigator.onLine && !fromCache ? 'Weak signal • moves save on this iPad' : 'Offline • moves save on this iPad'}</span></div>${WAVE(1180)}</header>
      ${progHTML(n)}
      <main class="lanes">
        <section class="lane q" aria-label="Queue"><h2>queue <small>${n.q}</small></h2>
          <div class="drop" data-status="queue" data-engraver="">${q.map(queueCard).join('') || '<p class="note">No one waiting.</p>'}</div></section>
        ${names.map(e => { const h = holding(e); 
          return `<section class="lane staff ${e === me ? 'mine' : ''}" aria-label="${esc(e)}"><h2><span>${esc(e.toLowerCase())}${e === me ? ' <small class="you">you</small>' : ''}</span> <small>${h.length || ''}</small></h2>
            <div class="drop zone" data-status="progress" data-engraver="${esc(e)}">${h.map(nowCard).join('')}<div class="free"><div><b>free</b></div></div></div>
            </section>`; }).join('')}
        <section class="lane ready" aria-label="Ready for pickup"><h2>ready <small>${n.r}</small></h2>
          <div class="drop" data-status="done" data-engraver="">${ready.map(readyCard).join('') || '<p class="note">Nothing waiting for pickup.</p>'}</div></section>
        <section class="lane arch" aria-label="Picked up"><details id="archd" ${archOpen ? 'open' : ''}><summary><h2>picked up <small>${n.x}</small></h2></summary>
          <div class="archlist">${arch.map(archCard).join('') || '<p class="note">Nothing picked up yet.</p>'}</div>
          <p class="note" style="font-size:.8125rem;text-align:left">Marked picked up by mistake? Tap Back to ready.</p></details></section>
      </main>
      <dialog class="pickup" id="pk" aria-labelledby="pkt"><div class="pk-in">
        <h2 id="pkt"><span>ready for <em>pickup</em></span><button class="close" id="pkx" type="button" aria-label="Close">×</button></h2>
        <label class="lbl" for="find">Find by code</label>
        <input class="find" id="find" autocapitalize="characters" autocomplete="off" spellcheck="false" maxlength="4" value="${esc(qv)}">
        <div class="pk-list" id="pkl"></div>
        <p class="note" style="font-size:.8125rem;text-align:left">Picked up by mistake? Tap Undo on the message that appears.</p></div></dialog>
    </div>`, force); force = false;
    bindBoard();
    if (dlgOpen) { const pk = document.getElementById('pk'); if (!pk.open) pk.showModal(); renderPickup(); const f = document.getElementById('find'); f.focus(); f.setSelectionRange(f.value.length, f.value.length); }
  }
  const pickedUp = id => { move(id, 'picked'); toast(`#${orderNo(orders.find(x => x.id === id) || { id })} picked up`, { label: 'Undo', run: () => move(id, 'done', null, true) }); };
  function renderPickup() {
    const v = (document.getElementById('find')?.value || '').trim().toUpperCase().replace(/^#/, ''); pickupQuery = v;
    const hitNo = o => { const c = orderNo(o); return v && (c === v || c === v.padStart(2, '0')); };
    const list = orders.filter(o => o.status === 'done' && (!v || orderNo(o).startsWith(v) || hitNo(o) || o.name.toUpperCase().startsWith(v)));
    document.getElementById('pkl').innerHTML = list.map(o => `<div class="pr ${hitNo(o) ? 'match' : ''}"><span class="c">#${orderNo(o)}</span>
      <div><div style="font:800 1.0625rem var(--body)">${esc(o.name)}</div><div style="font-size:.8125rem;color:var(--muted)">${esc(describe(ev, o))}${o.engraver ? ' • by ' + esc(o.engraver) : ''}</div></div>
      <button class="pk" type="button" data-pickedx="${o.id}">Picked up</button></div>`).join('') || `<p class="note">${v ? 'No ready piece matches that code.' : 'Nothing waiting for pickup.'}</p>`;
    document.querySelectorAll('[data-pickedx]').forEach(b => b.onclick = () => pickedUp(b.dataset.pickedx));
  }
  function bindBoard() {
    document.querySelectorAll('[data-pick]').forEach(b => b.onclick = () => { openWho = openWho === b.dataset.pick ? null : b.dataset.pick; render(); });
    document.querySelectorAll('[data-start]').forEach(b => b.onclick = () => { openWho = null; move(b.dataset.start, 'progress', b.dataset.who); });
    document.querySelectorAll('[data-return]').forEach(b => b.onclick = () => move(b.dataset.return, 'queue'));
    document.querySelectorAll('[data-ready]').forEach(b => b.onclick = () => move(b.dataset.ready, 'done'));
    document.querySelectorAll('[data-picked]').forEach(b => b.onclick = () => pickedUp(b.dataset.picked));
    document.querySelectorAll('[data-unpick]').forEach(b => b.onclick = () => { const id = b.dataset.unpick; move(id, 'done', null, true); toast(`#${orderNo(orders.find(x => x.id === id) || { id })} back in Ready`); });
    const ad = document.getElementById('archd'); if (ad) ad.ontoggle = () => { archOpen = ad.open; };
    document.querySelectorAll('[data-remove]').forEach(b => b.onclick = () => { const id = b.dataset.remove, o = orders.find(x => x.id === id); move(id, 'removed'); toast(`#${orderNo(o || { id })} removed`, { label: 'Undo', run: () => move(id, 'done', null, true) }); });
    document.getElementById('clr').onclick = async () => {
      const live = orders.filter(o => o.status !== 'removed');
      if (!live.length) { toast('The board is already clear.'); return; }
      if (!(await confirmBox(`Clear all ${live.length} ${live.length === 1 ? 'order' : 'orders'} off this board? Use this after a demo. Numbers start over at 01.`, 'Clear board'))) return;
      const was = live.map(o => ({ id: o.id, status: o.status })), by = me || user?.email || null;
      const b = writeBatch(db); live.forEach(o => b.update(doc(db, 'events', eventId, 'orders', o.id), { status: 'removed', from: o.status, mv: mvId(), removedAt: serverTimestamp(), movedBy: by }));
      // Tapped by mistake during an event? Undo puts every card back where it was, with its number.
      const undo = () => { const u = writeBatch(db); was.forEach(o => u.update(doc(db, 'events', eventId, 'orders', o.id), { status: o.status, from: 'removed', mv: mvId(), removedAt: null, updatedAt: serverTimestamp(), movedBy: by }));
        u.commit().then(() => { setDoc(doc(db, 'events', eventId, 'public', 'counter'), { n: topNum, updatedAt: serverTimestamp() }).catch(() => {}); toast('Board restored'); }).catch(e => toast('Could not undo: ' + (e.code || e.message))); };
      const topNum = Math.max(0, ...live.map(o => o.num || 0));
      b.commit().then(() => setDoc(doc(db, 'events', eventId, 'public', 'counter'), { n: 0, updatedAt: serverTimestamp() }).catch(() => {}))
        .catch(e => toast('Could not clear the board: ' + (e.code || e.message)));
      toast(`Board cleared (${live.length})`, { label: 'Undo', run: undo, ms: 30000 });
    };
    const d = document.getElementById('pk');
    document.getElementById('openpk').onclick = () => { d.showModal(); renderPickup(); document.getElementById('find').focus(); };
    document.getElementById('pkx').onclick = () => { d.close(); document.getElementById('openpk').focus(); };
    document.getElementById('find').oninput = renderPickup;
    document.getElementById('find').onkeydown = e => { if (e.key === 'Enter') e.preventDefault(); };
    // On a phone the cards fill the screen, so a touch has to scroll the page first; dragging needs a longer hold.
    const phone = matchMedia('(max-width:820px)').matches;
    // Cards and lanes now stay on screen between redraws, so each lane gets its drag handler once.
    document.querySelectorAll('.drop').forEach(el => el._srt || (el._srt = new Sortable(el, {
      group: 'orders', animation: 150, delay: phone ? 350 : 120, delayOnTouchOnly: true, touchStartThreshold: phone ? 8 : 1, ...(phone ? { supportPointer: false } : {}), draggable: '.qc,.now,.rc', filter: 'button,.assign', preventOnFilter: false,
      onStart: () => { dragging = true; },
      onEnd: evt => {
        dragging = false;
        const id = evt.item.dataset.id, from = evt.from, to = evt.to;
        // The drag moved the card on screen itself; the next redraw puts every card back where the board says it is.
        force = true;
        if (from !== to) { move(id, to.dataset.status, to.dataset.engraver || null); setTimeout(() => { if (force) render(); }, 600); } else render();
      }
    })));
  }
  function move(id, status, engraver = null, undo = false) {
    const o = orders.find(x => x.id === id); if (!o) return;
    // "from" lets the database refuse a move made on an out-of-date board (an iPad that was offline).
    const patch = { status, from: o.status, mv: mvId(), updatedAt: serverTimestamp(), movedBy: me || user?.email || null };
    if (status === 'queue') { patch.engraver = null; patch.startedAt = null; patch.doneAt = null; patch.pickedAt = null; }
    if (status === 'progress') { patch.engraver = engraver; if (o.status !== 'progress') patch.startedAt = serverTimestamp(); patch.doneAt = null; patch.pickedAt = null; }
    if (status === 'done') { if (!undo) patch.doneAt = serverTimestamp(); patch.pickedAt = null; }
    if (status === 'picked') patch.pickedAt = serverTimestamp();
    if (status === 'removed') patch.removedAt = serverTimestamp();
    updateDoc(doc(db, 'events', eventId, 'orders', id), patch).catch(e => { toast(e.code === 'permission-denied' ? `Someone else moved #${orderNo(o)} first. The board shows where it is now.` : 'That move did not save: ' + (e.code || e.message), { label: 'OK', run: () => {}, ms: 15000 }); });
  }
  photoRerender = render;
  render();
}

// ---------- export ----------
const fmtStamp = d => d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '';
const minsBetween = (a, b) => (a && b && b >= a) ? Math.round((b - a) / 6000) / 10 : '';
async function exportOrders(eventId, ev) {
  const snap = await getDocs(query(collection(db, 'events', eventId, 'orders'), orderBy('createdAt')));
  const head = ['Order #', 'Name', 'Category', 'Piece', 'Choices', 'Lettering', 'Texts', 'Submitted', 'Handled by', 'Started', 'Ready', 'Picked up', 'Wait in queue (min)', 'Time to make (min)', 'Submit to ready (min)', 'Status'];
  const rows = snap.docs.filter(d => d.data().status !== 'removed').map(d => {
    const o = d.data();
    const sub = tsDate(o.createdAt), st = tsDate(o.startedAt), dn = (o.status === 'done' || o.status === 'picked') ? tsDate(o.doneAt) : null, pk = o.status === 'picked' ? tsDate(o.pickedAt) : null;
    return [orderNo({ ...o, id: d.id }), o.name, CAT.categories.find(c => c.id === o.service)?.label || o.service || '', pieceLabel(o), choiceLabels(o).map(x => `${x.g}: ${x.c}`).join('; '),
      FONTS[o.font] || o.font || '', o.phone ? 'yes' : '', fmtStamp(sub), o.engraver || '', fmtStamp(st), fmtStamp(dn), fmtStamp(pk), minsBetween(sub, st), minsBetween(st, dn), minsBetween(sub, dn), STATUS_LABEL[o.status] || o.status];
  });
  const cell = v => { let t = String(v ?? ''); if (/^[=+\-@\t\r]/.test(t)) t = "'" + t; // so a spreadsheet never runs a guest's name as a formula
    return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
  const csv = '\ufeff' + [head, ...rows].map(r => r.map(cell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const a = document.createElement('a'); a.href = url; a.download = `${eventId}-orders.csv`; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(`${rows.length} orders exported. In Google Sheets: File → Import → Upload.`);
}

// ---------- staff: event setup, catalog, photos ----------
const slug = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const guestUrl = id => `${baseUrl()}#/e/${encodeURIComponent(id)}`;
// The event's guest link, shown in full with a Copy button (event setup, staff sign-in).
const linkBox = id => { const u = guestUrl(id); return `<div class="glink"><span class="glbl">Order link</span><a class="gurl" href="${esc(u)}">${esc(u.replace(/^https?:\/\//, ''))}</a><button type="button" class="btn out gcopy" data-copylink="${esc(u)}">Copy link</button></div>`; };
document.addEventListener('click', e => { const b = e.target.closest('[data-copylink]'); if (!b) return; const u = b.dataset.copylink;
  (navigator.clipboard?.writeText(u) || Promise.reject()).then(() => toast('Order link copied')).catch(() => toast(u)); });
const qrSvg = url => { const q = qrcode(0, 'M'); q.addData(url); q.make(); return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }); };
function downloadQr(url, name) { const q = qrcode(0, 'M'); q.addData(url); q.make(); const l = document.createElement('a'); l.href = q.createDataURL(12, 4); l.download = `qr-${name}.gif`; l.click(); }
const staffHead = (title, tab, here) => `<header class="band"><a href="#/" aria-label="Events">${LOGO}</a><div class="ev">event setup</div>${WAVE(1180)}</header>
  <div class="shead2">${crumbs([['Events', '#/'], ['Event setup', '#/admin'], ...(tab === 'photos' ? [['Photos']] : here ? [[here]] : [])].slice(0, tab === 'photos' || here ? 3 : 2))}
  <nav class="snav" aria-label="Event setup"><span>${esc(user.email)}</span><a href="#" id="out">Sign out</a></nav></div>`;
function bindStaffHead() { const o = document.getElementById('out'); if (o) o.onclick = e => { e.preventDefault(); signOut(auth).then(() => { location.hash = '#/'; }); }; }
const staffLoading = msg => `<div class="page"><p class="note" style="padding:40px">${esc(msg)}</p></div>`;
const dropHidden = h => Object.fromEntries(Object.entries(h || {}).filter(([, v]) => v === true));
async function listEvents() { return (await getDocs(collection(db, 'events'))).docs.map(d => ({ id: d.id, ...d.data() })); }
const byDateDesc = (a, b) => String(b.date || '').localeCompare(String(a.date || ''));

// The parts of an event's setup that carry over to the next one.
const setupFrom = src => ({ engravers: [...(src.engravers || [])], pickupNote: src.pickupNote || 'at the engraving table',
  items: Object.fromEntries(allPieces().map(({ it }) => [it.id, offered(src, it.id)])), hidden: dropHidden(src.hidden),
  ...(src.maxChars ? { maxChars: src.maxChars } : {}), ...(src.maxBy ? { maxBy: { ...src.maxBy } } : {}), ...(src.followLink ? { followLink: src.followLink } : {}), ...(src.thanksOn === false ? { thanksOn: false } : {}), ...(src.textPlacedOn === false ? { textPlacedOn: false } : {}), ...(src.textReadyOn === false ? { textReadyOn: false } : {}), ...(src.qty ? { qty: { ...src.qty } } : {}), ...(src.theme ? { theme: { ...src.theme } } : {}), ...(src.nameLabel ? { nameLabel: src.nameLabel } : {}), ...(Array.isArray(src.fonts) ? { fonts: [...src.fonts] } : {}),
  ...(Array.isArray(src.blockOrder) ? { blockOrder: [...src.blockOrder] } : {}), ...(src.preview === false ? { preview: false } : {}) });

// ---------- branding images ----------
// Logos shrink to a small PNG (keeps transparency) stored in the event's public branding doc.
async function fileToLogo(file, max = 360) {
  const img = await loadPicture(file), w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  let size = max, out = '';
  for (let i = 0; i < 4; i++) {
    const s = Math.min(1, size / Math.max(w, h));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    out = c.toDataURL('image/png');
    if (out.length < 250000) return out;
    size = Math.round(size * 0.7);
  }
  return out;
}
const BRAND_SLOTS = [['tc', 'Top center'], ['tl', 'Top left'], ['tr', 'Top right'], ['bc', 'Bottom center']];
// Each branding image sits in a fixed box, evenly spaced: corners are 24×14 (in % of the header width), 4% in from the edges.
const BRAND_ASPECT = { tl: 24 / 14, tr: 24 / 14, bc: 3, tc: 3 / 2 };
const brandRef = id => doc(db, 'events', id, 'public', 'branding');
const brandImg = (b, k) => { const f = b?.fit?.[k]; return f ? `<img class="pfit" src="${esc(b[k])}" alt="" style="${fitVars(f)}">` : `<img class="bcontain" src="${esc(b[k])}" alt="">`; };
const brandCorners = b => ['tl', 'tr'].map(k => b?.[k] ? `<span class="bbox ${k}">${brandImg(b, k)}</span>` : '').join('');
const brandBottom = b => b?.bc ? `<div class="bbottom"><span class="bbox bc">${brandImg(b, 'bc')}</span></div>` : '';
const STEPH_LOGO = 'logo-steph.png';
// The top center logo's box: 30% of the header wide (older setups), or wider once re-framed: 40% between the corner
// images, or 64% when there are none. The width is saved with the framing (fit.w) so guests see what was framed.
const tcW = b => [40, 64].includes(b?.fit?.tc?.w) ? b.fit.tc.w : 30;
const tcCls = b => b?.tc && tcW(b) !== 30 ? ` w${tcW(b)}` : '';
const tcRoom = b => (b?.tl || b?.tr) ? 40 : 64;
const brandTop = b => `<span class="bbox tc${tcCls(b)}">${b?.tc ? brandImg(b, 'tc') : `<img class="bcontain" src="${STEPH_LOGO}" alt="Ivelisse Designs">`}</span>`;
// Starting fit that shows the whole image inside a box of the given width/height ratio.
async function containFit(src, aspect) {
  const im = new Image(); im.src = src; try { await im.decode(); } catch (e) { return { z: 1, x: 0, y: 0 }; }
  const a = (im.naturalWidth || 1) / (im.naturalHeight || 1);
  return { z: +Math.min(1, a / aspect).toFixed(3), x: 0, y: 0 };
}
// What surrounds each box on the guest's screen, drawn around the frame in the adjust window
// (positions are in % of the frame, so it reads like a zoomed-in view of that part of the page).
const ADJ_CTX = {
  tl: { bg: 'var(--band)', html: '<img class="adjghost" src="logo.png" alt="" style="left:142%;top:-7%;width:98%"><i class="adjoff" style="right:116.7%"></i>' },
  tr: { bg: 'var(--band)', html: '<img class="adjghost" src="logo.png" alt="" style="right:142%;top:-7%;width:98%"><i class="adjoff" style="left:116.7%"></i>' },
  bc: { bg: 'var(--cream)', html: '<i class="adjfield" style="left:-14%;right:-14%;bottom:150%;height:62%"></i><i class="adjline" style="left:-8%;right:-8%;bottom:118%"></i><i class="adjline" style="left:4%;right:4%;bottom:106%"></i><i class="adjbtn" style="left:-14%;right:-14%;top:132%;height:62%"></i>' },
  tc: { bg: 'var(--band)', html: '<i class="adjoff" style="right:150%"></i><i class="adjoff" style="left:150%"></i>' },
  photo: { bg: '#ffffff', html: '' } // photos sit on white for guests, so frame them on white
};
// Header layout for adjusting the three top logos together, in % of the header width (matches .bbox in index.html):
// [left, top, width, height]. The header shown is HDR_H wide-units tall. The top center box's width varies (tcW).
const HDR_H = 34, HDR_BOX = { tl: [4, 4, 24, 14], tr: [72, 4, 24, 14] };
const tcBox = w => [(100 - w) / 2, 3, w, 20];
// Adjusting one top logo shows the whole header: band color, the other logos as guests see them, and the event name.
function headerCtx(brand, k, evName, band) {
  const at = ([l, t, w, h]) => `left:${l}%;top:${t / HDR_H * 100}%;width:${w}%;height:${h / HDR_H * 100}%`;
  const others = ['tl', 'tc', 'tr'].filter(x => x !== k).map(x => {
    const img = brand?.[x] ? brandImg(brand, x) : x === 'tc' ? `<img class="bcontain" src="${STEPH_LOGO}" alt="">` : '';
    const box = x === 'tc' ? tcBox(brand?.tc ? tcW(brand) : 30) : HDR_BOX[x];
    return img ? `<span class="adjslot" style="${at(box)}">${img}</span>` : `<span class="adjslot empty" style="${at(box)}"></span>`; }).join('');
  return { header: true, bg: '#2b2522', band, at: at(k === 'tc' ? tcBox(tcRoom(brand)) : HDR_BOX[k]), html: `${others}<span class="adjev">${esc(evName || 'your event')}</span>` };
}
// Canva-style framing: drag to move, pinch / scroll / slider to zoom, 3×3 grid, undo and redo.
// The dimmed part outside the frame is kept with the image but never shown to guests.
function openAdjust({ src, fit, aspect = 1, title = 'Adjust', ctx = ADJ_CTX.photo, base = null, onSave }) {
  let f = { z: 1, x: 0, y: 0, ...(fit || {}) };
  const hist = [{ ...f }]; let hi = 0;
  const d = document.createElement('dialog'); d.className = 'adj';
  const fw = aspect >= 2.5 ? 80 : aspect > 1.2 ? 46 : 56, light = /cream|#fff/.test(ctx.bg);
  // A top logo is framed in place inside a full header; other images get a frame centered on a plain stage.
  const frameOpen = ctx.header ? `<div class="adjhdr" style="aspect-ratio:${100 / HDR_H}${ctx.band ? `;background:${ctx.band}` : ''}">${ctx.html}<div class="adjframe inhdr" style="${ctx.at}">` : `<div class="adjframe" style="width:${fw}%;aspect-ratio:${aspect}">${ctx.html}`;
  d.innerHTML = `<div class="adjtop"><button type="button" class="btn out" data-undo>↶ Undo</button><b>${esc(title)}</b><button type="button" class="btn out" data-redo>Redo ↷</button></div>
    <div class="adjstage ${light ? 'light' : ''} ${ctx.header ? 'hdr' : ''}" style="background:${ctx.bg}">${frameOpen}<img class="pfit adjdim" src="${esc(src)}" alt=""><div class="adjclip"><img class="pfit" src="${esc(src)}" alt=""></div><div class="adjgrid" aria-hidden="true"><i></i><i></i><i></i><i></i></div></div>${ctx.header ? '</div>' : ''}</div>
    <label class="adjzoom"><span>Zoom <b data-zv>(100%)</b></span><input type="range" min="20" max="400" step="5" list="adjticks" data-zoom></label>
    <datalist id="adjticks">${Array.from({ length: 77 }, (_, i) => `<option value="${20 + i * 5}"></option>`).join('')}</datalist>
    <div class="adjpos"><label>Zoom %<input type="number" step="5" data-nz></label><label>Left / right %<input type="number" step="1" data-nx></label><label>Up / down %<input type="number" step="1" data-ny></label></div>
    <p class="hint">${ctx.header ? 'This is the whole header guests see. ' : ''}Drag to move. Pinch, scroll or use the slider to zoom. Only what's inside the box shows to guests.</p>
    <div class="adjbar"><button type="button" class="linkbtn" data-reset>Reset</button><button type="button" class="btn out" data-cancel>Back</button><button type="button" class="btn" data-save>Save</button></div>`;
  document.body.appendChild(d);
  const frame = d.querySelector('.adjframe'), stage = d.querySelector('.adjstage'), imgs = d.querySelectorAll('.pfit'), zoom = d.querySelector('[data-zoom]');
  const undoB = d.querySelector('[data-undo]'), redoB = d.querySelector('[data-redo]');
  const zv = d.querySelector('[data-zv]'), nz = d.querySelector('[data-nz]'), nx = d.querySelector('[data-nx]'), ny = d.querySelector('[data-ny]');
  const paint = () => { imgs.forEach(i => { i.style.cssText = fitVars(f); }); zoom.value = Math.round(f.z * 100); zv.textContent = `(${Math.round(f.z * 100)}%)`;
    [[nz, Math.round(f.z * 100)], [nx, Math.round(f.x)], [ny, Math.round(f.y)]].forEach(([el, v]) => { if (document.activeElement !== el) el.value = v; });
    undoB.disabled = hi === 0; redoB.disabled = hi === hist.length - 1; };
  [[nz, v => { f.z = v / 100; }], [nx, v => { f.x = v; }], [ny, v => { f.y = v; }]].forEach(([el, set]) => { el.oninput = () => { const v = +el.value; if (el.value !== '' && isFinite(v)) { set(v); clampF(); paint(); } }; el.onchange = () => { commit(); paint(); }; });
  const commit = () => { const l = hist[hi]; if (l.z === f.z && l.x === f.x && l.y === f.y) return; hist.splice(hi + 1); hist.push({ ...f }); hi = hist.length - 1; paint(); };
  const clampF = () => { f.z = Math.min(4, Math.max(0.2, f.z)); const lim = 50 + 100 * f.z; f.x = Math.max(-lim, Math.min(lim, f.x)); f.y = Math.max(-lim, Math.min(lim, f.y)); };
  const pts = new Map(); let start = null;
  const snap = () => { start = { f: { ...f }, pts: [...pts.values()].map(v => ({ ...v })) }; };
  stage.addEventListener('pointerdown', e => { stage.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); snap(); stage.classList.add('moving'); });
  stage.addEventListener('pointermove', e => {
    if (!pts.has(e.pointerId) || !start) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const a = [...pts.values()], b = start.pts, r = frame.getBoundingClientRect();
    if (a.length >= 2 && b.length >= 2) { const dist = p => Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y); f.z = start.f.z * dist(a) / Math.max(1, dist(b)); }
    else if (b.length) { f.x = start.f.x + (a[0].x - b[0].x) / r.width * 100; f.y = start.f.y + (a[0].y - b[0].y) / r.height * 100; }
    clampF(); paint();
  });
  const up = e => { pts.delete(e.pointerId); snap(); if (!pts.size) { stage.classList.remove('moving'); commit(); } };
  stage.addEventListener('pointerup', up); stage.addEventListener('pointercancel', up);
  let wt = null;
  stage.addEventListener('wheel', e => { e.preventDefault(); f.z *= Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)); clampF(); paint(); clearTimeout(wt); wt = setTimeout(commit, 300); }, { passive: false });
  zoom.oninput = () => { f.z = Math.round(zoom.value / 5) * 5 / 100; clampF(); paint(); }; zoom.onchange = commit;
  undoB.onclick = () => { if (hi > 0) { hi--; f = { ...hist[hi] }; paint(); } };
  redoB.onclick = () => { if (hi < hist.length - 1) { hi++; f = { ...hist[hi] }; paint(); } };
  d.addEventListener('keydown', e => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); (e.shiftKey ? redoB : undoB).click(); } });
  d.querySelector('[data-reset]').onclick = async () => { f = base ? { ...base } : await containFit(src, aspect); commit(); paint(); };
  let closed = false; const close = () => { if (closed) return; closed = true; try { d.close(); } catch (e) {} d.remove(); };
  d.querySelector('[data-cancel]').onclick = close; d.addEventListener('cancel', e => { e.preventDefault(); close(); });
  const sb = d.querySelector('[data-save]');
  sb.onclick = async () => { sb.disabled = true; sb.textContent = 'Saving…';
    try { await onSave({ z: +f.z.toFixed(3), x: +f.x.toFixed(2), y: +f.y.toFixed(2) }); close(); }
    catch (err) { toast('Could not save: ' + (err.code || err.message)); sb.disabled = false; sb.textContent = 'Save'; } };
  d.showModal(); paint();
}
// "Are you sure?" with Confirm and Back.
function confirmBox(msg, ok = 'Confirm', kind = 'danger') {
  return new Promise(res => {
    const d = document.createElement('dialog'); d.className = 'confirm';
    d.innerHTML = `<p>${esc(msg)}</p><div class="crow"><button type="button" class="btn out" data-back>${kind === 'plain' ? 'See my order' : 'Back'}</button><button type="button" class="btn ${kind === 'plain' ? '' : 'danger'}" data-ok>${esc(ok)}</button></div>`;
    document.body.appendChild(d);
    let done = false; const fin = v => { if (done) return; done = true; try { d.close(); } catch (e) {} d.remove(); res(v); };
    d.querySelector('[data-back]').onclick = () => fin(false); d.querySelector('[data-ok]').onclick = () => fin(true);
    d.addEventListener('cancel', e => { e.preventDefault(); fin(false); });
    d.showModal(); d.querySelector('[data-back]').focus();
  });
}
// Page order on the guest form after the item: the name box and each question, as the event sets it.
const orderBlocks = (ev, blocks) => { const o = (ev && ev.blockOrder) || []; return blocks.map((b, i) => ({ b, k: o.includes(b.id) ? o.indexOf(b.id) : 1000 + i })).sort((a, c) => a.k - c.k).map(x => x.b); };
const fontKeys = ev => { const f = Array.isArray(ev?.fonts) ? ev.fonts.filter(k => FONTS[k]) : []; return f.length ? f : Object.keys(FONTS); };
const maxChars = (ev, item) => Math.min(30, Math.max(1, +((ev?.maxBy || {})[item]) || +(ev && ev.maxChars) || 14));

const goUrl = () => `${baseUrl()}#/go`;

// New event, optionally reusing another event's staff, pickup spot, menu and branding.
async function createEvent(name, date, src) {
  // Never overwrite an existing event that happens to share the name and date.
  const base = (name || date ? slug(`${name}-${date}`) : '') || 'new-event'; let id = base;
  for (let n = 2; (await getDoc(doc(db, 'events', id))).exists(); n++) id = `${base}-${n}`;
  const setup = src ? setupFrom(src) : { engravers: ['Steph'], pickupNote: 'at the engraving table', items: Object.fromEntries(allPieces().map(({ it }) => [it.id, true])), hidden: {} };
  await setDoc(doc(db, 'events', id), { name, date, ...setup, photos: {}, open: false, createdAt: serverTimestamp(), ...(src ? { copiedFrom: src.id } : {}) });
  let pin = ''; if (src) { try { pin = await loadPin(src.id); } catch (x) {} }
  await setDoc(pinRef(id), { pin: pin || newPin(), updatedAt: serverTimestamp() });
  if (src) { try { const b = await getDoc(brandRef(src.id)); if (b.exists()) await setDoc(brandRef(id), b.data()); } catch (x) {} }
  if (src) { try { const ps = (await getDocs(collection(db, 'events', src.id, 'public'))).docs.filter(d => d.id.startsWith('photo_'));
    await Promise.all(ps.map(d => setDoc(doc(db, 'events', id, 'public', d.id), d.data()))); } catch (x) {} }
  try {
    const pairs = src ? [[followRef(src.id), followRef(id)], [followImgRef(src.id), followImgRef(id)]] : [[lastFollowRef(), followRef(id)], [lastFollowImgRef(), followImgRef(id)]];
    for (const [a, b] of pairs) { const f = await getDoc(a); if (f.exists()) { const { link, ...rest } = f.data(); await setDoc(b, rest); if (!src && link) await updateDoc(doc(db, 'events', id), { followLink: link }); } }
  } catch (x) {}
  return id;
}

// ---------- TEST EVENT (QA) ----------
// One fixed event for trying changes, made and filled by the "seed test event" GitHub job. Its dummy orders are marked
// demo, so they never text anyone, but they count toward item quantities (to try Almost gone / Sold out).
// The general guest link (#/go) never sends a guest here.
const TEST_NAMES = ['Ava', 'Liam', 'Sofia', 'Noah', 'Maya', 'Ethan', 'Camila', 'Jordan', 'Priya', 'Zoe', 'Harper', 'Mateo', 'Isla', 'Leo', 'Nia', 'Kai', 'Ruby', 'Omar', 'Elena', 'Jude'];
const pickOne = a => a[Math.floor(Math.random() * a.length)];
async function addTestOrders(eventId, ev, count, itemId) {
  const pieces = allPieces().filter(({ it }) => offered(ev, it.id) && groupsFor(ev, it).every(g => choicesFor(ev, it, g).length));
  const pool = itemId ? pieces.filter(p => p.it.id === itemId) : pieces;
  if (!pool.length) throw new Error('No items are on at this event.');
  const fonts = fontKeys(ev), b = writeBatch(db), ids = [];
  for (let i = 0; i < count; i++) {
    const { cat, it } = pickOne(pool), opts = {};
    groupsFor(ev, it).forEach(g => { opts[g.id] = pickOne(choicesFor(ev, it, g)).id; });
    const labels = { piece: it.label, opts: groupsFor(ev, it).map(g => ({ g: g.label, c: g.choices.find(c => c.id === opts[g.id])?.label || opts[g.id], id: opts[g.id] })) };
    const ref = doc(collection(db, 'events', eventId, 'orders')); ids.push(ref.id);
    b.set(ref, { uid: user.uid, service: cat.id, item: it.id, opts, labels, font: pickOne(fonts), name: pickOne(TEST_NAMES), status: 'queue', engraver: null, createdAt: serverTimestamp(), clientAt: Date.now() + i, demo: true });
  }
  b.set(doc(db, 'events', eventId, 'public', 'queue'), { ids: arrayUnion(...ids), updatedAt: serverTimestamp() }, { merge: true });
  await b.commit();
}
async function clearTestOrders(eventId) {
  const refs = (await getDocs(collection(db, 'events', eventId, 'orders'))).docs.map(d => d.ref);
  for (let i = 0; i < refs.length; i += 400) { const b = writeBatch(db); refs.slice(i, i + 400).forEach(r => b.delete(r)); await b.commit(); }
  const b = writeBatch(db);
  b.set(doc(db, 'events', eventId, 'public', 'queue'), { ids: [], updatedAt: serverTimestamp() });
  b.set(doc(db, 'events', eventId, 'public', 'counter'), { n: 0, updatedAt: serverTimestamp() });
  b.set(stockRef(eventId), { counts: {}, updatedAt: serverTimestamp() });
  await b.commit();
  return refs.length;
}

// One-time cleanup (Nov 2026): delete the old test and demo events, keeping only TikTok Popcorn.
// Runs when a manager opens Event setup; safe to run again since missing events are skipped.
const OLD_EVENTS = ['demo', 'event-2-2026-11-21', 'test-1-2026-11-20', 'test-2026-11-09'];
async function purgeOldEvents() {
  for (const id of OLD_EVENTS) {
    if (!(await getDoc(doc(db, 'events', id))).exists()) continue;
    const refs = [];
    for (const sub of ['orders', 'public', 'private', 'staffSessions']) (await getDocs(collection(db, 'events', id, sub))).docs.forEach(d => refs.push(d.ref));
    refs.push(doc(db, 'events', id));
    for (let i = 0; i < refs.length; i += 400) { const b = writeBatch(db); refs.slice(i, i + 400).forEach(r => b.delete(r)); await b.commit(); }
  }
}

async function adminPage() {
  $app.innerHTML = staffLoading('Loading events…');
  let evs;
  try { if (await isStaff()) await purgeOldEvents(); } catch (e) { toast('Cleanup of old events failed: ' + (e.code || e.message)); }
  try { evs = await listEvents(); }
  catch (e) { $app.innerHTML = `<div class="wrap"><p class="err">Could not load events: ${esc(e.code || e.message)}</p></div>`; return; }
  const today = todayStr();
  const real = evs.filter(e => e.id !== DEMO_ID && !e.test), tests = evs.filter(e => e.test);
  const live = openEvents(evs), isLive = ev => live.some(e => e.id === ev.id);
  // TEST EVENT always sits with the current events (it's re-dated each time it's refilled), marked as a test.
  const upcoming = [...tests, ...real.filter(e => isLive(e) || (e.date || '') >= addDays(today, -1)).sort((a, b) => -byDateDesc(a, b))];
  const past = real.filter(e => !isLive(e) && (e.date || '') < addDays(today, -1)).sort(byDateDesc);
  // Each event's PIN, for the tiles (managers can read them).
  const pins = {};
  await Promise.all(upcoming.map(e => loadPin(e.id).then(p => { pins[e.id] = p; }).catch(() => {})));
  const making = ev => allPieces().filter(({ it }) => offered(ev, it.id)).map(({ it }) => it.label);
  const tile = ev => { const to = `#/admin/${encodeURIComponent(ev.id)}`, on = isLive(ev), staff = (ev.engravers || []).length, m = making(ev);
    return `<article class="etile ${on ? 'live' : ''} ${ev.test ? 'etest' : ''} ${ev.open === false ? 'closed' : ''}">
      <a class="etop" href="${to}" aria-label="Set up ${esc(ev.name)}">
        <span class="chip ${on ? 'live' : ''}">${on ? 'Live now' : 'Closed'}</span>${ev.test ? '<span class="chip testchip">Test</span>' : ''}
        <h2>${esc(ev.name)}</h2><p class="edate">${esc(fmtDate(ev.date))}</p>
        <dl class="estats"><div><dt>Staff</dt><dd>${staff}</dd></div><div><dt>PIN</dt><dd class="epin">${esc(pins[ev.id] || '····')}</dd></div><div><dt>Pieces</dt><dd>${m.length}</dd></div></dl>
        <p class="emaking">${m.length ? m.map(esc).join(' · ') : 'Nothing on the menu yet'}</p>
        <span class="eedit">Edit event setup</span></a>
      <a class="btn pov" data-pov="${esc(ev.id)}" href="#/e/${encodeURIComponent(ev.id)}">Client's POV</a></article>`; };
  const row = ev => `<a class="evcard" href="#/admin/${encodeURIComponent(ev.id)}"><div><b>${esc(ev.name)}</b><span>${esc(fmtDate(ev.date))} · ${(ev.engravers || []).length} staff</span></div><span class="chip">${ev.open === false ? 'Closed' : 'Open'}</span><span class="chev" aria-hidden="true">›</span></a>`;
  setPov(null);
  $app.innerHTML = `${staffHead('event setup', 'setup')}<main class="wrap">
    <div class="etiles ${smart(upcoming.length)}">${upcoming.slice().sort((a, b) => isLive(b) - isLive(a)).map(tile).join('') || '<p class="note">Nothing scheduled. Create an event below.</p>'}</div>
    <details class="newev card" ${upcoming.length ? '' : 'open'}><summary>+ New event</summary>
      <form id="new" class="newform">
        <div class="field"><label class="lbl" for="n-name">Event name</label><input id="n-name" required placeholder="Coach · NorthPark"></div>
        <div class="field"><label class="lbl" for="n-date">Date</label><input id="n-date" type="date" required value="${today}"></div>
        <div class="field wide"><label class="lbl" for="n-from">Start from</label><select id="n-from"><option value="">Blank: every piece on</option>
          ${real.slice().sort(byDateDesc).map(e => `<option value="${esc(e.id)}">Copy ${esc(e.name)} · ${esc(fmtDate(e.date))}</option>`).join('')}</select></div>
        <button class="btn">Create event</button></form></details>
    ${past.length ? `<details class="pastev"><summary>Past events (${past.length})</summary><div class="evlist">${past.map(row).join('')}</div></details>` : ''}
  </main>`;
  bindStaffHead();
  document.querySelectorAll('[data-pov]').forEach(a => a.onclick = () => setPov(a.dataset.pov));
  document.getElementById('new').onsubmit = async e => {
    e.preventDefault();
    const name = document.getElementById('n-name').value.trim(), date = document.getElementById('n-date').value;
    if (!name || !date) return;
    const src = evs.find(x => x.id === document.getElementById('n-from').value);
    const btn = e.target.querySelector('.btn'); btn.disabled = true;
    try {
      const id = await createEvent(name, date, src);
      location.hash = `#/admin/${encodeURIComponent(id)}`;
    } catch (err) { btn.disabled = false; toast('Could not create: ' + (err.code || err.message)); }
  };
}

// ---------- menu tree ----------
// The event's menu, top-down: category → piece → question → choice. Tap a row to open its branch and edit
// names right on it. Switches turn a piece or a choice on or off for this event only; names, photos and
// anything added or deleted are shared by every event. Photos come straight from the camera roll.
function menuTree(cat, { changed, rerender, st, stockNow = () => ({}) }) {
  // Step 3 is the guest form itself. Tap a word to rename it, tap a piece or choice for its options,
  // tap × to delete (with Undo), tap a dashed + to add. "Off" applies to this event only; everything
  // else is shared by every event. A question shows color dots when its choices have colors.
  const uniq = (label, taken, fallback) => { const b = slug(label) || fallback; let id = b; for (let n = 2; taken.has(id); n++) id = `${b}-${n}`; taken.add(id); return id; };
  cat.categories.forEach(c => c.items.forEach(it => it.groups.forEach(g => { if (g.swatch) g.choices.forEach(x => { x.color = x.color || SWATCH[x.id] || '#cccccc'; }); })));
  let sc = Math.max(0, cat.categories.findIndex(c => c.items.some(it => it._on))), sp = 0, focus = null; // focus: {t:'piece'} | {t:'ch', q, x}
  const C = () => cat.categories[sc] || null, P = () => C()?.items[sp] || null;
  sp = Math.max(0, (C()?.items || []).findIndex(it => it._on));
  const colored = g => g.choices.some(x => x.color);
  const img = key => key && typeof photoLib[key] === 'string' ? photoImg(photoLib[key], key) : '';
  const drawFor = it => { const g = it.groups.find(colored), c0 = g?.choices.find(x => !x._off);
    return window.EngravePreview.renderPreview({ item: it.preview || 'card', color: c0?.id, hex: c0?.color, addon: 'none', name: '', font: 'script' }); };
  const keyIf = (it, x) => it._new || (x && x._new) ? null : x ? `${it.id}_${x.id}` : it.id;
  const pieceIds = () => new Set(cat.categories.flatMap(c => c.items).filter(i => !i._new).map(i => i.id));
  const ensureId = (o, taken, fb) => { if (o._new) { if (!o.label.trim()) return null; o.id = uniq(o.label, taken, fb); delete o._new; } return o.id; };
  const fresh = o => { const c = JSON.parse(JSON.stringify(o)); const mark = v => { delete v.id; v._new = true; }; mark(c); (c.groups || []).forEach(g => { mark(g); g.choices.forEach(mark); }); return c; };
  const ed = (attr, val, text, ph) => `<span class="ged" contenteditable="true" spellcheck="false" ${attr}="${val}" data-ph="${esc(ph)}">${esc(text)}</span>`;
  const x_ = (attr, val, what) => `<button type="button" class="gx" ${attr}="${val}" aria-label="Delete ${esc(what)}">×</button>`;
  let undoSnap = null;
  function remove(fn, what) {
    undoSnap = JSON.stringify({ categories: cat.categories, sc, sp });
    fn(); focus = null; changed(true); rerender();
    toast(`${what} deleted`, { label: 'Undo', run: () => { const s = JSON.parse(undoSnap); cat.categories = s.categories; sc = s.sc; sp = s.sp; changed(true); rerender(); } });
  }

  const grip = '<span class="ggrip" title="Drag to reorder" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>';
  const blockId = (g, qi) => g._new || !g.id ? `q:new${qi}` : `q:${g.id}`;
  function guest() {
    const c = C(), it = P(), cats = cat.categories;
    // Categories only matter when more than one has items; otherwise the guest just sees items.
    const multi = cats.filter(x => x.items.length).length > 1;
    const nameBlk = `<div class="gblk gq" data-blk="name">${grip}<div class="glegend">personalize it</div>
        <div class="gnamefld">${ed('data-nlabel', 0, st.nameLabel || 'Personalization', 'Personalization')}
          <div class="gnamebox">Name or initials</div>
          <label class="gmax">Max characters${it ? ` for ${esc((it.label || 'this item').toLowerCase())}` : ''} <input type="number" min="1" max="30" inputmode="numeric" data-maxc value="${esc(it?.id && st.maxBy[it.id] || st.maxChars)}"></label></div>
        <div class="gfonts"><span>Lettering guests can pick</span>${Object.entries(FONTS).map(([k, l]) => `<label class="gfont"><input type="checkbox" data-fontk="${k}" ${st.fonts.includes(k) ? 'checked' : ''}><b data-font="${k}">${esc(l)}</b></label>`).join('')}</div>
        <small class="hint">${st.fonts.length === 1 ? `Guests won't see a choice: everything is ${esc(FONTS[st.fonts[0]].toLowerCase())}.` : 'Guests pick one. Required: at least 1 character.'}</small></div>`;
    const qBlks = it ? it.groups.map((g, qi) => ({ id: blockId(g, qi), html: `<div class="gblk gq ${g._hid ? 'ghid' : ''}" data-blk="${blockId(g, qi)}">${grip}
          <div class="glegend">choose your <em>${ed('data-qtitle', qi, g.label, 'question')}</em>${g._hid ? `<button type="button" class="gx gaddback" data-delq="${qi}" aria-label="Add this question back">+</button>` : x_('data-delq', qi, g.label || 'question')}</div>${g._hid ? '<small class="goff">not asked at this event</small>' : ''}
          <div class="${colored(g) ? 'gsw' : 'gseg'}">${g.choices.map((x, xi) => x._off ? '' : `<span class="gch ${focus?.t === 'ch' && focus.q === qi && focus.x === xi ? 'focus' : ''}" data-ch="${qi}.${xi}">
              ${colored(g) ? `<b style="background:${esc(x.color || '#fff')}"></b>` : ''}${embIcon(g, x)}${ed('data-cname', `${qi}.${xi}`, x.label, 'choice')}${x_('data-delch', `${qi}.${xi}`, x.label || 'choice')}</span>`).join('')}
<button type="button" class="gbub" data-addch="${qi}" aria-label="Add another ${esc((g.label || 'option').toLowerCase())}" title="Add another ${esc((g.label || 'option').toLowerCase())}">+</button></div>${g.choices.some(x => x._off) ? `<div class="gback"><span>Not at this event:</span>${g.choices.map((x, xi) => x._off ? `<button type="button" class="gbackbtn" data-delch="${qi}.${xi}" aria-label="Add ${esc(x.label)} back to this event">+ ${esc(x.label)}</button>` : '').join('')}</div>` : ''}</div>` })) : [];
    const blocks = orderBlocks({ blockOrder: st.blockOrder }, [{ id: 'name', html: nameBlk }, ...qBlks]);
    return `<div class="gphone"><div class="pb-band"><img class="logo" src="logo.png" alt=""></div><div class="gbody">
      ${multi ? `<div class="glegend">what are we <em>making?</em></div>
      <div class="gcats">${cats.map((x, i) => `<span class="gcat ${i === sc ? 'sel' : ''}" data-cat="${i}">${ed('data-catname', i, x.label, 'Category')}${x_('data-delcat', i, x.label || 'category')}</span>`).join('')}</div>` : ''}
      ${c ? `<div class="glegend"><span class="gstep">1</span>what are we personalizing?</div>
      <div class="gpick ${smart(c.items.filter(p => p._on || p._new).length + 1)}">${c.items.map((p, i) => !(p._on || p._new) ? '' : `<div class="gpc ${i === sp ? 'sel' : ''} ${p._on ? '' : 'off'} ${focus?.t === 'piece' && i === sp ? 'focus' : ''}" data-piece="${i}">
          ${p._on ? x_('data-delpiece', i, p.label || 'item') : `<button type="button" class="gx gaddback" data-delpiece="${i}" aria-label="Add ${esc(p.label)} back to this event">+</button>`}<div class="gph">${img(keyIf(p)) || drawFor(p)}</div>${ed('data-pname', i, p.label, 'Name this item')}${p._on ? stockTag(p) : '<small class="goff">off at this event</small>'}</div>`).join('')}
        <button type="button" class="gpc gplus" data-addpiece>+ Add an item</button></div>
      ${c.items.some(p => !p._on && !p._new) ? `<div class="gback"><span>Not at this event:</span>${c.items.map((p, i) => p._on || p._new ? '' : `<button type="button" class="gbackbtn" data-addback="${i}">+ ${esc(p.label)}</button>`).join('')}</div>` : ''}` : ''}
      ${it ? `<p class="hint gorder">Drag <b>⠿</b> to change the order guests see these in. The item always comes first.</p>
        <div class="gblocks">${blocks.map(x => x.html).join('')}</div>
        <div class="gq"><button type="button" class="gaddq" data-addq><b>+ Ask guests something else</b><small>like size or font color</small></button></div>
` : ''}
    </div></div>`;
  }
  // Sold out (by hand or by count), or how many are left when there's a limit.
  const ordered = it => it._new ? 0 : orderedOf(stockNow(), it.id);
  const stockTag = it => { const lim = +it._qty || 0, n = ordered(it);
    if (it._sold || (lim && n >= lim)) return '<small class="gsold">sold out</small>';
    return lim ? `<small class="goff">${lim - n} of ${lim} left</small>` : ''; };
  const stockBox = it => { const lim = +it._qty || 0, n = ordered(it);
    return `<div class="gstock"><label class="lbl" for="g-qty">How many for this event <span>optional</span></label>
      <input id="g-qty" type="number" min="1" max="9999" inputmode="numeric" placeholder="No limit" data-qty value="${lim || ''}">
      <small class="hint" id="g-qtyhint">${n} ordered so far${lim ? ` · ${Math.max(0, lim - n)} left` : ''}. Leave blank for no limit. Guests see sold out once orders reach this number.</small>
      <label class="pvtog"><span class="sw2"><input type="checkbox" data-sold ${it._sold ? 'checked' : ''}><i></i></span><span><b>Sold out</b><small>${it._sold ? 'On: guests see it greyed out and can\'t order it.' : 'Turn on to stop orders for this item right now.'}</small></span></label></div>`; };
  function panel() {
    const it = P();
    if (!focus || !it) return `<div class="gpanel"><h4>options</h4><p class="hint" style="margin:0">Tap an item or a choice to see its options here.</p></div>`;
    const [ci, pi] = [sc, sp];
    const shut = '<button type="button" class="gshut" data-act="shut" aria-label="Close options">×</button>';
    const adj = k => k && typeof photoLib[k] === 'string' ? `<button type="button" class="btn out" data-adjust="${esc(k)}">Adjust photo</button><button type="button" class="linkbtn" data-droppic="${esc(k)}">Remove photo</button>` : '';
    if (focus.t === 'piece') return `<div class="gpanel"><h4>${ed('data-ptitle', sp, it.label, 'Name this item')}${shut}</h4>
      <label class="gdrop" data-drop="p:${ci}.${pi}"><span class="gdthumb">${img(keyIf(it)) || drawFor(it)}</span><span><b>${img(keyIf(it)) ? 'Change photo' : 'Add photo'}</b><small>Click to choose, drag one here, or paste with ⌘V</small></span><input type="file" accept="image/*,.heic,.heif" data-pfile="p:${ci}.${pi}"></label>
      ${adj(keyIf(it))}
      ${it._on ? stockBox(it) : ''}
      <button type="button" class="btn out" data-act="toggle">${it._on ? 'Remove from this event' : 'Add back to this event'}</button>
      <button type="button" class="btn out" data-act="dup">Duplicate</button>
      <div class="gmove"><button type="button" class="btn out" data-act="up" ${sp === 0 ? 'disabled' : ''}>‹ Earlier</button><button type="button" class="btn out" data-act="down" ${sp === C().items.length - 1 ? 'disabled' : ''}>Later ›</button></div>
</div>`;
    const g = it.groups[focus.q], x = g.choices[focus.x];
    return `<div class="gpanel"><h4>${esc(x.label || 'New choice')}${shut}</h4>
      ${focus.q === 0 ? `<label class="gdrop" data-drop="x:${ci}.${pi}.${focus.q}.${focus.x}"><span class="gdthumb">${img(keyIf(it, x)) || (x.color ? `<i style="background:${esc(x.color)}"></i>` : '')}</span><span><b>${img(keyIf(it, x)) ? 'Change photo' : 'Add photo'}</b><small>Click to choose, drag one here, or paste with ⌘V</small></span><input type="file" accept="image/*,.heic,.heif" data-pfile="x:${ci}.${pi}.${focus.q}.${focus.x}"></label>${adj(keyIf(it, x))}` : ''}
      <label class="btn out gcolor">Color <input type="color" data-color value="${esc(x.color || '#cccccc')}"></label>
      ${x.color ? '<button type="button" class="btn out" data-act="nocolor">No color</button>' : ''}
      <button type="button" class="btn out" data-act="toggle">${x._off ? 'Add back to this event' : 'Remove from this event'}</button>
      <div class="gmove"><button type="button" class="btn out" data-act="up" ${focus.x === 0 ? 'disabled' : ''}>‹ Earlier</button><button type="button" class="btn out" data-act="down" ${focus.x === g.choices.length - 1 ? 'disabled' : ''}>Later ›</button></div>
</div>`;
  }
  const html = () => `<div class="gb">${guest()}<div class="gside">${panel()}</div></div>`;

  function keyFor(ref) {
    const [kind, path] = ref.split(':'), [ci, pi, gi, xi] = path.split('.').map(Number);
    const it = cat.categories[ci].items[pi];
    const pid = ensureId(it, pieceIds(), 'piece'); if (!pid) return null;
    if (kind === 'p') return pid;
    const g = it.groups[gi], x = g.choices[xi];
    const xid = ensureId(x, new Set(g.choices.filter(c => !c._new).map(c => c.id)), 'choice'); if (!xid) return null;
    return `${pid}_${xid}`;
  }
  function act(a) {
    if (a === 'shut') { focus = null; return rerender(); }
    const it = P();
    if (focus.t === 'piece') {
      const arr = C().items;
      if (a === 'toggle') { it._on = !it._on; if (!it._on) { const j = arr.findIndex(q => q._on || q._new); sp = Math.max(0, j); focus = null; } changed(false); return rerender(); }
      if (a === 'dup') { const cp = fresh(it); cp.label = it.label + ' copy'; arr.splice(sp + 1, 0, cp); sp++; changed(true); rerender(); return editNow(`[data-pname="${sp}"]`); }
      if (a === 'up' || a === 'down') { const j = sp + (a === 'up' ? -1 : 1); [arr[sp], arr[j]] = [arr[j], arr[sp]]; sp = j; changed(true); return rerender(); }
      if (a === 'del') return confirmBox(`Delete ${it.label ? `"${it.label}"` : 'this item'} from every event? Past orders keep their details. This can't be undone after you leave the page.`, 'Delete everywhere').then(ok => ok && remove(() => { arr.splice(sp, 1); sp = Math.max(0, sp - 1); }, it.label || 'Item'));
    } else {
      const g = it.groups[focus.q], arr = g.choices, x = arr[focus.x];
      if (a === 'toggle') { if (!x._off && arr.filter(c => !c._off).length === 1) return toast('Leave at least one choice on.'); x._off = !x._off; changed(false); return rerender(); }
      if (a === 'nocolor') { delete x.color; changed(true); return rerender(); }
      if (a === 'up' || a === 'down') { const j = focus.x + (a === 'up' ? -1 : 1); [arr[focus.x], arr[j]] = [arr[j], arr[focus.x]]; focus.x = j; changed(true); return rerender(); }
      if (a === 'del') return remove(() => arr.splice(focus.x, 1), x.label || 'Choice');
    }
  }
  // Bring the thing being worked on to the middle of the screen.
  let centerNext = false;
  // On a phone the options panel covers the bottom half, so center in the space above it.
  const center = () => {
    const go = smooth => { const el = document.querySelector('.gb .focus'); if (!el) return;
      const panel = innerWidth <= 760 ? document.querySelector('.gb .gpanel') : null;
      const bottom = panel ? panel.getBoundingClientRect().top : innerHeight, r = el.getBoundingClientRect();
      const d = r.top + r.height / 2 - bottom / 2; if (Math.abs(d) > 8) scrollBy({ top: d, behavior: smooth ? 'smooth' : 'auto' }); };
    requestAnimationFrame(() => go(true)); setTimeout(() => go(false), 450);
  };
  function editNow(sel) {
    const e = document.querySelector('.gb ' + sel); if (!e) return;
    e.focus(); const r = document.createRange(); r.selectNodeContents(e); const s = getSelection(); s.removeAllRanges(); s.addRange(r);
  }
  function bind() {
    const root = document.querySelector('.gb'); if (!root) return;
    root.addEventListener('pointerdown', () => document.querySelectorAll('.bslot2.armed').forEach(x => x.classList.remove('armed')));
    const sideOnly = () => { const s = root.querySelector('.gside'); s.innerHTML = panel(); bindPanel(); root.querySelectorAll('.focus').forEach(e => e.classList.remove('focus')); };
    if (centerNext) { centerNext = false; center(); }
    root.querySelectorAll('[contenteditable]').forEach(e => {
      e.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); e.blur(); } };
      e.onclick = ev => ev.stopPropagation();
    });
    root.querySelectorAll('[data-catname]').forEach(e => e.oninput = () => { cat.categories[+e.dataset.catname].label = e.textContent.trim(); changed(true); });
    root.querySelectorAll('[data-pname]').forEach(e => { e.oninput = () => { C().items[+e.dataset.pname].label = e.textContent.trim(); changed(true); const m = document.querySelector('.gb .gside [data-ptitle]'); if (m && +e.dataset.pname === sp) m.textContent = e.textContent.trim(); }; e.onfocus = () => { const i = +e.dataset.pname; if (sp !== i || focus?.t !== 'piece') { sp = i; focus = { t: 'piece' }; sideOnly(); e.closest('.gpc').classList.add('focus'); center(); } }; });
    root.querySelectorAll('[data-qtitle]').forEach(e => e.oninput = () => { P().groups[+e.dataset.qtitle].label = e.textContent.trim(); changed(true); });
    root.querySelectorAll('[data-cname]').forEach(e => { e.oninput = () => { const [q, x] = e.dataset.cname.split('.').map(Number); P().groups[q].choices[x].label = e.textContent.trim(); changed(true); }; e.onfocus = () => { const [q, x] = e.dataset.cname.split('.').map(Number); focus = { t: 'ch', q, x }; sideOnly(); e.closest('.gch').classList.add('focus'); center(); }; });
    root.querySelectorAll('[data-cat]').forEach(e => e.onclick = ev => { if (ev.target.closest('.gx')) return; const i = +e.dataset.cat; if (i !== sc) { sc = i; sp = 0; focus = null; rerender(); } });
    root.querySelectorAll('[data-piece]').forEach(e => e.onclick = ev => { if (ev.target.closest('.gx')) return; const i = +e.dataset.piece; const same = sp === i; sp = i; focus = { t: 'piece' }; if (same) { sideOnly(); e.classList.add('focus'); center(); } else { centerNext = true; rerender(); } });
    root.querySelectorAll('[data-ch]').forEach(e => e.onclick = ev => { if (ev.target.closest('.gx')) return; const [q, x] = e.dataset.ch.split('.').map(Number); focus = { t: 'ch', q, x }; sideOnly(); e.classList.add('focus'); center(); });
    root.querySelectorAll('[data-delcat]').forEach(b => b.onclick = () => { const c = cat.categories[+b.dataset.delcat];
      if (c._new) return remove(() => { cat.categories.splice(+b.dataset.delcat, 1); sc = 0; sp = 0; }, 'Category');
      const was = c.items.map(it => it._on); c.items.forEach(it => { it._on = false; }); changed(false); rerender();
      toast(`${c.label} removed from this event`, { label: 'Undo', run: () => { c.items.forEach((it, i) => { it._on = was[i]; }); changed(false); rerender(); } }); });
    root.querySelectorAll('[data-addback]').forEach(b => b.onclick = () => { const p = C().items[+b.dataset.addback]; p._on = true; changed(false); rerender(); });
    root.querySelectorAll('[data-delpiece]').forEach(b => b.onclick = async () => { const i = +b.dataset.delpiece, p = C().items[i];
      if (p._new) return remove(() => { C().items.splice(i, 1); sp = Math.max(0, Math.min(sp, C().items.length - 1)); }, 'Item');
      if (!p._on) { p._on = true; changed(false); return rerender(); }
      if (!(await confirmBox(`Remove ${p.label ? `"${p.label}"` : 'this item'} from this event? It stays available to add back, and other events keep it.`, 'Remove'))) return;
      p._on = false; if (sp === i) { const j = C().items.findIndex(q => q._on || q._new); sp = Math.max(0, j); focus = null; } changed(false); rerender(); toast(`${p.label || 'Item'} removed from this event`, { label: 'Undo', run: () => { p._on = true; changed(false); rerender(); } }); });
    root.querySelectorAll('[data-delq]').forEach(b => b.onclick = () => { const i = +b.dataset.delq, g = P().groups[i];
      if (g._new) return remove(() => P().groups.splice(i, 1), g.label || 'Question');
      g._hid = !g._hid; changed(false); rerender();
      if (g._hid) toast(`${g.label || 'Question'} removed from this event`, { label: 'Undo', run: () => { g._hid = false; changed(false); rerender(); } }); });
    root.querySelectorAll('[data-delch]').forEach(b => b.onclick = () => { const [q, x] = b.dataset.delch.split('.').map(Number), g = P().groups[q], ch = g.choices[x];
      if (ch._new) return remove(() => g.choices.splice(x, 1), ch.label || 'Choice');
      if (!ch._off && g.choices.filter(c => !c._off).length === 1) { toast('Leave at least one choice on. Remove the whole question instead.'); return; }
      ch._off = !ch._off; if (focus?.t === 'ch' && focus.q === q && focus.x === x && ch._off) focus = null; changed(false); rerender();
      if (ch._off) toast(`${ch.label || 'Choice'} removed from this event`, { label: 'Undo', run: () => { ch._off = false; changed(false); rerender(); } }); });
    const acat = root.querySelector('[data-addcat]'); if (acat) acat.onclick = () => { cat.categories.push({ label: '', items: [], _new: true }); sc = cat.categories.length - 1; sp = 0; focus = null; changed(true); rerender(); editNow(`[data-catname="${sc}"]`); };
    const ap = root.querySelector('[data-addpiece]'); if (ap) ap.onclick = () => { C().items.push({ label: '', material: '', preview: 'card', groups: [], _new: true, _on: true }); sp = C().items.length - 1; focus = { t: 'piece' }; changed(true); rerender(); editNow(`[data-pname="${sp}"]`); };
    root.querySelectorAll('[data-addch]').forEach(b => b.onclick = () => { const q = +b.dataset.addch, g = P().groups[q]; g.choices.push({ label: '', _new: true, ...(colored(g) ? { color: '#cccccc' } : {}) }); focus = { t: 'ch', q, x: g.choices.length - 1 }; changed(true); rerender(); editNow(`[data-cname="${q}.${g.choices.length - 1}"]`); });
    // Event-level settings for the name box.
    const nl = root.querySelector('[data-nlabel]'); if (nl) nl.oninput = () => { const v = nl.textContent.trim(); st.nameLabel = v === 'Personalization' ? '' : v; changed(false); };
    const mc = root.querySelector('[data-maxc]'); if (mc) mc.oninput = () => { const v = Math.round(+mc.value); if (v >= 1 && v <= 30) { const id = P()?.id; if (id) st.maxBy[id] = v; else st.maxChars = v; changed(false); } };
    root.querySelectorAll('[data-fontk]').forEach(cb => cb.onchange = () => {
      const on = Object.keys(FONTS).filter(k => root.querySelector(`[data-fontk="${k}"]`).checked);
      if (!on.length) { cb.checked = true; toast('Keep at least one lettering style.'); return; }
      st.fonts = on; changed(false); rerender();
    });
    // Drag the grip to reorder the name box and the questions.
    const bl = root.querySelector('.gblocks');
    if (bl && window.Sortable) new Sortable(bl, { handle: '.ggrip', animation: 150, onEnd: () => {
      st.blockOrder = [...bl.querySelectorAll(':scope > [data-blk]')].map(e => e.dataset.blk).filter(id => !id.startsWith('q:new')); changed(false); } });
    const aq = root.querySelector('[data-addq]'); if (aq) aq.onclick = () => { P().groups.push({ label: '', swatch: false, choices: [{ label: '', _new: true }], _new: true }); const q = P().groups.length - 1; changed(true); rerender(); editNow(`[data-qtitle="${q}"]`); };
    bindPanel();
  }
  function bindPanel() {
    const s = document.querySelector('.gb .gside'); if (!s) return;
    s.querySelectorAll('[data-act]').forEach(b => b.onclick = () => act(b.dataset.act));
    const col = s.querySelector('[data-color]'); if (col) col.oninput = () => { const x = P().groups[focus.q].choices[focus.x]; x.color = col.value; changed(true); const sw = document.querySelector(`.gb [data-ch="${focus.q}.${focus.x}"] b`); if (sw) sw.style.background = col.value; else rerender(); };
    const pt = s.querySelector('[data-ptitle]'); if (pt) { pt.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); pt.blur(); } };
      pt.oninput = () => { P().label = pt.textContent.trim(); changed(true); const m = document.querySelector(`.gb [data-pname="${sp}"]`); if (m) m.textContent = pt.textContent.trim(); }; }
    const qty = s.querySelector('[data-qty]'); if (qty) {
      const it = P(), hint = () => { const lim = +it._qty || 0, n = ordered(it), h = s.querySelector('#g-qtyhint'); if (h) h.textContent = `${n} ordered so far${lim ? ` · ${Math.max(0, lim - n)} left` : ''}. Leave blank for no limit. Guests see sold out once orders reach this number.`; };
      qty.oninput = () => { const v = Math.floor(+qty.value); it._qty = v > 0 ? Math.min(v, 9999) : ''; hint(); changed(false); };
      qty.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); qty.blur(); } };
      qty.onchange = () => { const t = document.querySelector(`.gb [data-piece="${sp}"]`); if (t) { t.querySelectorAll('.gsold,.goff').forEach(e => e.remove()); t.insertAdjacentHTML('beforeend', stockTag(it)); } };
    }
    const so = s.querySelector('[data-sold]'); if (so) so.onchange = () => { P()._sold = so.checked; changed(false); rerender(); };
    s.querySelectorAll('[data-adjust]').forEach(b => b.onclick = () => adjust(b.dataset.adjust));
    s.querySelectorAll('[data-droppic]').forEach(b => b.onclick = () => dropPhoto(b.dataset.droppic));
    s.querySelectorAll('[data-pfile]').forEach(inp => inp.onchange = () => { const f = inp.files && inp.files[0]; if (f) savePhoto(inp.dataset.pfile, f); inp.value = ''; });
    const drop = s.querySelector('[data-drop]');
    if (drop) {
      ['dragenter', 'dragover'].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add('over'); }));
      ['dragleave', 'drop'].forEach(t => drop.addEventListener(t, () => drop.classList.remove('over')));
      drop.addEventListener('drop', e => { e.preventDefault(); const f = [...(e.dataTransfer?.files || [])].find(isPic); if (f) savePhoto(drop.dataset.drop, f); else toast('Drop a photo file (JPG, PNG or HEIC).'); });
    }
  }

  // Photos: from the picker, dragged in from Finder or Photos, or pasted (Cmd+V) onto the selected piece or choice.
  const isPic = f => f && (/^image\//.test(f.type) || /\.(heic|heif|jpe?g|png|webp|gif)$/i.test(f.name || ''));
  async function savePhoto(ref, f) {
    const key = keyFor(ref);
    if (!key) { toast('Give it a name first, then add the photo.'); return; }
    toast('Saving photo…');
    let data;
    try { data = await fileToJpeg(f); } catch (err) { toast(`That photo couldn't be read (${f.type || f.name || 'unknown type'}). Try a JPG or PNG.`); return; }
    const fit = { z: 1, x: 0, y: 0 }; // full width; a tall phone photo crops top and bottom only
    try { await setDoc(evPhotoRef(photoEvent, key), { data, fit, updatedAt: serverTimestamp(), by: user.email }); photoLib[key] = data; photoFits[key] = fit; photoOwn[key] = true; toast('Photo saved for this event'); rerender(); adjust(key); }
    catch (err) { toast('Could not save the photo: ' + (err.code || err.message)); }
  }
  function adjust(key) {
    if (typeof photoLib[key] !== 'string') return;
    openAdjust({ src: photoLib[key], fit: photoFits[key], aspect: 1, title: 'Frame the photo', base: { z: 1, x: 0, y: 0 }, onSave: async fit => {
      await setDoc(evPhotoRef(photoEvent, key), { data: photoLib[key], fit, updatedAt: serverTimestamp(), by: user.email }); photoFits[key] = fit; photoOwn[key] = true; rerender(); toast('Photo framed'); } });
  }
  async function dropPhoto(key) {
    const old = { data: photoLib[key], fit: photoFits[key] };
    try { await setDoc(evPhotoRef(photoEvent, key), { data: null, removed: true, updatedAt: serverTimestamp(), by: user.email }); photoLib[key] = null; photoFits[key] = null; photoOwn[key] = true; rerender();
      toast('Photo removed from this event', { label: 'Undo', run: () => setDoc(evPhotoRef(photoEvent, key), { ...old, updatedAt: serverTimestamp(), by: user.email }).then(() => { photoLib[key] = old.data; photoFits[key] = old.fit; rerender(); }) }); }
    catch (err) { toast('Could not remove: ' + (err.code || err.message)); }
  }
  const focusRef = () => { if (!focus || !P()) return null; if (focus.t === 'piece') return `p:${sc}.${sp}`; return focus.q === 0 ? `x:${sc}.${sp}.${focus.q}.${focus.x}` : null; };
  const onPaste = e => {
    if (!document.querySelector('.gb')) return;
    const armed = document.querySelector('.bslot2.armed');
    if (armed) { const f = [...(e.clipboardData?.files || [])].find(isPic); if (f) { e.preventDefault(); armed.dispatchEvent(new CustomEvent('brandpaste', { detail: f })); } return; }
    const f = [...(e.clipboardData?.files || [])].find(isPic); if (!f) return;
    const ref = focusRef(); if (!ref) { toast('Tap a piece (or a choice in the first question) first, then paste.'); return; }
    e.preventDefault(); savePhoto(ref, f);
  };
  addEventListener('paste', onPaste); unsubs.push(() => removeEventListener('paste', onPaste));
  // First thing wrong with the menu, or ''.
  function problem() {
    for (const c of cat.categories) {
      if (!c.label.trim()) return 'A category needs a name.';
      for (const it of c.items) {
        const nm = it.label.trim(); if (!nm) return 'An item needs a name.';
        for (const g of it.groups.filter(g => !g._hid)) {
          if (!g.label.trim()) return `${nm}: a question needs a name.`;
          if (!g.choices.length) return `${nm}: ${g.label} needs at least one choice.`;
          if (g.choices.some(x => !x.label.trim())) return `${nm}: a choice under ${g.label} has no name.`;
          if (it._on && g.choices.every(x => x._off)) return `${nm}: leave at least one ${g.label} choice on.`;
        }
      }
    }
    if (!cat.categories.some(c => c.items.some(it => it._on))) return 'Turn on at least one item.';
    return '';
  }
  // Gives new things their ids, then returns the shared catalog plus this event's on/off maps.
  function finalize() {
    const catIds = new Set(cat.categories.filter(c => !c._new).map(c => c.id)), pIds = pieceIds();
    const items = {}, hidden = {}, qty = {}, soldOut = {};
    const clean = cat.categories.map(c => {
      if (c._new) { c.id = uniq(c.label, catIds, 'category'); delete c._new; }
      return { id: c.id, label: c.label.trim(), items: c.items.map(it => {
        if (it._new) { it.id = uniq(it.label, pIds, 'piece'); delete it._new; }
        items[it.id] = !!it._on;
        if (+it._qty > 0) qty[it.id] = +it._qty;
        if (it._sold) soldOut[it.id] = true;
        const gIds = new Set(it.groups.filter(g => !g._new).map(g => g.id));
        return { id: it.id, label: it.label.trim(), material: (it.material || '').trim(), preview: it.preview || 'card', groups: it.groups.map(g => {
          if (g._new) { g.id = uniq(g.label, gIds, 'option'); delete g._new; }
          if (g._hid) hidden[`${it.id}/${g.id}`] = true;
          const xIds = new Set(g.choices.filter(x => !x._new).map(x => x.id)), sw = colored(g);
          return { id: g.id, label: g.label.trim(), swatch: sw, choices: g.choices.map(x => {
            if (x._new) { x.id = uniq(x.label, xIds, 'choice'); delete x._new; }
            if (x._off) hidden[`${it.id}/${g.id}/${x.id}`] = true;
            return { id: x.id, label: x.label.trim(), ...(sw ? { color: x.color || '#cccccc' } : {}) }; }) }; }) }; }) };
    });
    return { clean, items, hidden, qty, soldOut };
  }
  // Counts changed on the server: refresh the item tags and the open item's numbers without a redraw.
  function stockChanged() {
    const c = C(); if (!c || !document.querySelector('.gb')) return;
    c.items.forEach((p, i) => { const t = document.querySelector(`.gb [data-piece="${i}"]`); if (t && p._on) { t.querySelectorAll('.gsold,.goff').forEach(e => e.remove()); t.insertAdjacentHTML('beforeend', stockTag(p)); } });
    const h = document.querySelector('#g-qtyhint'), it = P(); if (h && it) { const lim = +it._qty || 0, n = ordered(it); h.textContent = `${n} ordered so far${lim ? ` · ${Math.max(0, lim - n)} left` : ''}. Leave blank for no limit. Guests see sold out once orders reach this number.`; }
  }
  return { html, bind, problem, finalize, stockChanged };
}

async function setupPage(eventId) {
  setPhotoEvent(eventId);
  $app.innerHTML = staffLoading('Loading event…');
  await loadCatalog(true);
  let ev = null, brand = {};
  try { const s = await getDoc(doc(db, 'events', eventId)); ev = s.exists() ? s.data() : null; } catch (e) {}
  if (!ev) { $app.innerHTML = `${staffHead('event setup', 'setup', 'Not found')}<main class="wrap"><h1>event not <em>found</em></h1></main>`; bindStaffHead(); return; }
  try { const b = await getDoc(brandRef(eventId)); brand = b.exists() ? b.data() : {}; } catch (e) {}
  let savedPin = ''; try { savedPin = await loadPin(eventId); } catch (e) {}
  let followImg = null, followOrig = null, followFit = null, lastLink = '';
  const readFollow = async (a, b) => { const f = await getDoc(a); if (!f.exists()) return false; followOrig = f.data().orig || f.data().img || null; followFit = f.data().fit || null; const g = await getDoc(b); followImg = g.exists() ? (g.data().img || null) : followOrig; return true; };
  try { const l = await getDoc(lastFollowRef()); lastLink = l.exists() ? (l.data().link || '') : ''; } catch (e) {}
  try { if (!(await readFollow(followRef(eventId), followImgRef(eventId)))) await readFollow(lastFollowRef(), lastFollowImgRef()); } catch (e) {}
  const st = { theme: themeOf(ev), thanksOn: ev.thanksOn !== false, textPlacedOn: ev.textPlacedOn !== false, textReadyOn: ev.textReadyOn !== false, followLink: reviewLink(ev.followLink || lastLink), preview: ev.preview !== false, name: ev.name || '', date: ev.date || '', open: ev.open !== false, engravers: [...(ev.engravers || [])], pickupNote: ev.pickupNote || 'at the engraving table', pin: savedPin,
    maxChars: maxChars(ev), maxBy: { ...(ev.maxBy || {}) }, nameLabel: ev.nameLabel || '', fonts: fontKeys(ev), blockOrder: [...(ev.blockOrder || [])] };
  // Working copy of the menu, carrying this event's on/off switches.
  const cat = JSON.parse(JSON.stringify(CAT));
  let embAdded = false;
  cat.categories.forEach(c => c.items.forEach(it => {
    let g = it.groups.find(x => x.id === 'addon');
    if (!g) { g = DETAIL(); it.groups.push(g); embAdded = true; }
    DETAIL().choices.forEach(d => { if (!g.choices.some(x => x.id === d.id)) { g.choices.push({ ...d }); embAdded = true; } });
    g.choices.forEach(x => { if (x.id === 'none' && x.label === 'Name only') { x.label = 'None'; embAdded = true; } });
  }));
  cat.categories.forEach(c => { c._open = true; c.items.forEach(it => { it._on = offered(ev, it.id); it._qty = limitOf(ev, it.id) || ''; it._sold = !!(ev.soldOut || {})[it.id]; it.groups.forEach(g => { g._hid = (ev.hidden || {})[`${it.id}/${g.id}`] === true; }); it.groups.forEach(g => g.choices.forEach(x => { x._off = (ev.hidden || {})[`${it.id}/${g.id}/${x.id}`] === true; })); }); });
  const keys = cat.categories.flatMap(c => c.items.flatMap(it => [it.id, ...(it.groups[0]?.choices || []).map(x => `${it.id}_${x.id}`)]));
  await Promise.all(keys.filter(k => photoLib[k] === undefined).map(k => fetchPhoto(k).then(s => takePhoto(k, s)).catch(() => { photoLib[k] = null; })));
  photoRerender = null; setPov(null);
  let savedEngravers = [...st.engravers], dirty = false, catDirty = embAdded, saving = false, savedName = st.name, savedOpen = st.open, reuseOpen = false;
  const legacy = Object.keys(ev.photos || {}).length;
  // Leaving with changes that can be saved saves them on the way out; only changes that can't be saved ask first.
  leaveGuard = () => { if (!dirty) return false; if (!blocker()) { save(true); return false; } return true; };
  // Changes save on their own about a second after you stop typing; the Save button still works too.
  let editSeq = 0, autoTimer = null;
  const status = t => { const d = document.getElementById('dirty'); if (d) d.textContent = t; };
  const markDirty = () => { dirty = true; editSeq++; status('Saving soon…'); const s = document.getElementById('save'); if (s) s.disabled = false;
    clearTimeout(autoTimer); autoTimer = setTimeout(() => save(true), 1200); };
  unsubs.push(() => clearTimeout(autoTimer));
  let stockNow = {};
  const tree = menuTree(cat, { changed: shared => { if (shared) catDirty = true; markDirty(); }, rerender: id => render(id), st, stockNow: () => stockNow });
  unsubs.push(onSnapshot(stockRef(eventId), s => { stockNow = s.exists() ? s.data() : {}; tree.stockChanged(); }, () => {}));

  const chipsHTML = () => st.engravers.map((e, i) => `<span>${esc(e)}<button type="button" data-rm="${i}" aria-label="Remove ${esc(e)}">×</button></span>`).join('') || '<em class="note">No staff yet.</em>';
  const brandPreview = () => `<div class="phonebox" aria-label="Preview of a guest page" style="--band:${st.theme.band};--onband:${onBand(st.theme.band)};--ink:${st.theme.ink}"><div class="pb-band">${['tl', 'tr'].map(k => brand[k] ? `<button type="button" class="bbox ${k}" data-pbk="${k}" aria-label="Adjust ${k === 'tl' ? 'top left' : 'top right'} image">${brandImg(brand, k)}</button>` : `<span class="bbox ${k} bempty" aria-hidden="true"></span>`).join('')}<button type="button" class="bbox tc${tcCls(brand)}" data-pbk="tc" aria-label="Top center logo">${brand.tc ? brandImg(brand, 'tc') : `<img class="bcontain" src="${STEPH_LOGO}" alt="">`}</button><div class="ev">${esc(savedName)}</div></div>
    <div class="pb-body"><div class="pb-line"></div><div class="pb-line short"></div><div class="pb-field"></div><div class="pb-line short"></div>
      ${brand.bc ? `<div class="bbottom"><button type="button" class="bbox bc" data-pbk="bc" aria-label="Adjust bottom center image">${brandImg(brand, 'bc')}</button></div>` : '<div class="bbottom"><span class="bbox bc bempty" aria-hidden="true"></span></div>'}<div class="pb-btn"></div></div></div>
    <p class="hint" style="text-align:center;margin:6px 0 0">Tap an image to move or resize it.</p>`;
  // Each slot takes a click (file picker), a file dragged from Finder or Photos, or ⌘V after tapping it.
  const brandSlots = () => BRAND_SLOTS.map(([k, l]) => `<div class="bslot2" data-bdrop="${k}" tabindex="0" aria-label="${l} image">
    <div class="bthumb">${brand[k] ? `<span class="bbox ${k} bprev">${brandImg(brand, k)}</span>` : k === 'tc' ? `<span class="bbox tc bprev"><img class="bcontain" src="${STEPH_LOGO}" alt=""></span>` : '<span>none</span>'}</div>
    <div class="btext"><b>${l}</b><small>${k === 'bc' ? 'Shows under the text-me box on the last step and on the order status page.' : k === 'tc' ? 'The main logo in the header. Ivelisse Designs unless you upload one.' : 'Shows in the header on every guest page.'} Click to choose, drag an image here, or click then paste with ⌘V.</small></div>
    <label class="btn out bup">${brand[k] ? 'Replace' : 'Choose'}<input type="file" accept="image/*,.heic,.heif" data-up="${k}" class="vhfile"></label>
    ${brand[k] ? `<button type="button" class="btn out" data-badj="${k}">Adjust</button>${(k === 'tl' || k === 'tr') && brand[k === 'tl' ? 'tr' : 'tl'] ? `<button type="button" class="btn out" data-match="${k}">Match ${k === 'tl' ? 'top right' : 'top left'}</button>` : ''}<button type="button" class="linkbtn" data-rmb="${k}">${k === 'tc' ? 'Use Ivelisse logo' : 'Remove'}</button>` : ''}
    ${brand[k] ? `<small class="bpos">${posText(brand.fit?.[k])}</small>` : ''}</div>`).join('');
  const posText = f => f ? `Zoom ${Math.round(f.z * 100)}% · left/right ${Math.round(f.x)}% · up/down ${Math.round(f.y)}%` : 'Fit to box';
  const themeRow = (k, label, help) => `<div class="throw"><div class="thhead"><b>${label}</b><small>${help}</small></div>
    <div class="thgrid" role="radiogroup" aria-label="${label}">${THEME_SWATCHES.map(h => `<button type="button" class="thsw ${st.theme[k].toLowerCase() === h ? 'on' : ''}" data-th="${k}" data-hex="${h}" style="background:${h}" aria-label="${h}" aria-checked="${st.theme[k].toLowerCase() === h}" role="radio"></button>`).join('')}</div>
    <div class="thhex"><span class="thnow" style="background:${st.theme[k]}"></span><input data-thhex="${k}" value="${esc(st.theme[k])}" maxlength="7" spellcheck="false" aria-label="${label} hex code">
      <label class="thpick">Custom<input type="color" data-thcol="${k}" value="${esc(st.theme[k])}"></label>
      ${st.theme[k].toLowerCase() !== THEME_DEFAULT[k] ? `<button type="button" class="linkbtn" data-threset="${k}">Default</button>` : ''}</div>
    ${tooLight(st.theme[k]) ? `<small class="thwarn">${k === 'band' ? 'This color is light, so header text and icons switch to dark. Use a logo made for a light background.' : 'This color is light. White text on it may be hard to read.'}</small>` : ''}</div>`;
  const themePicker = () => `<div class="thbox"><h3>colors</h3>${themeRow('band', 'Header color', 'The band at the top of every guest page.')}${themeRow('ink', 'Button color', 'Buttons, selected choices and highlights.')}</div>`;
  const brandAdjust = k => { if (!brand[k]) return; const l = BRAND_SLOTS.find(x => x[0] === k)[1];
    const top = k === 'tl' || k === 'tr' || k === 'tc';
    let fit = brand.fit?.[k], aspect = BRAND_ASPECT[k];
    if (k === 'tc') { const w = tcRoom(brand), r = tcW(brand) / w; aspect = w / 20; if (fit) fit = { z: +(fit.z * r).toFixed(3), x: +(fit.x * r).toFixed(2), y: fit.y }; }
    openAdjust({ src: brand[k], fit, aspect, ctx: top ? headerCtx(brand, k, st.name, st.theme.band) : ADJ_CTX[k], title: top ? `${l} · in the header` : `${l} · zoomed in`, onSave: fit => setBrand(k, brand[k], fit) }); };
  const brandFile = async (k, f) => { if (!f) return; toast('Saving image…'); let data; try { data = await fileToLogo(f, k === 'tc' ? 1400 : 900); } catch (err) { toast(`That image couldn't be read (${f.type || f.name || 'unknown type'}). Try a PNG or JPG.`); return; }
    if (await setBrand(k, data, await containFit(data, k === 'tc' ? tcRoom(brand) / 20 : BRAND_ASPECT[k]))) brandAdjust(k); };

  // Test tools (TEST EVENT only): dummy orders that never text, and a clear-all.
  const testToolsHTML = () => `<section class="card step testtools"><h2><span class="n">★</span>test tools</h2>
      <p class="hint">Dummy orders land in the queue with made-up names and no phone number, so they never send texts. They count toward item quantities, so you can push an item to Almost gone or Sold out. Turn the event on and off in step 6.</p>
      <div class="ttrow"><label class="lbl" for="t-item">Item</label><select id="t-item"><option value="">Any item on the menu</option>${allPieces().filter(({ it }) => offered(ev, it.id)).map(({ it }) => `<option value="${esc(it.id)}">${esc(it.label)}</option>`).join('')}</select>
        <label class="lbl" for="t-n">How many</label><input id="t-n" type="number" min="1" max="20" value="5" inputmode="numeric"></div>
      <div class="btnrow three"><button class="btn" id="t-add" type="button">Add dummy orders</button><a class="btn out" href="#/board/${encodeURIComponent(eventId)}">Open the board</a><button class="btn out danger" id="t-clear" type="button">Clear all orders</button></div></section>`;
  function bindTestTools() {
    const add = document.getElementById('t-add'); if (!add) return;
    add.onclick = async () => {
      const n = Math.max(1, Math.min(20, Math.floor(+document.getElementById('t-n').value) || 5)), item = document.getElementById('t-item').value;
      add.disabled = true; add.textContent = 'Adding…';
      try {
        if (dirty) await save(true);
        const fresh = (await getDoc(doc(db, 'events', eventId))).data() || {};
        if (fresh.open === false) { toast('Turn TEST EVENT on first (step 6), then add orders.'); return; }
        await addTestOrders(eventId, fresh, n, item); toast(`${n} dummy order${n === 1 ? '' : 's'} added`);
      } catch (err) { toast('Could not add: ' + (err.code || err.message)); }
      finally { add.disabled = false; add.textContent = 'Add dummy orders'; }
    };
    document.getElementById('t-clear').onclick = async () => {
      if (!(await confirmBox('Delete every order in TEST EVENT, including any you placed from your phone? Order numbers and item counts start over.', 'Clear all'))) return;
      try { const k = await clearTestOrders(eventId); toast(`Cleared ${k} order${k === 1 ? '' : 's'}`); } catch (err) { toast('Could not clear: ' + (err.code || err.message)); }
    };
  }
  function render(focusId) {
    const y = scrollY;
    $app.innerHTML = `${staffHead('event setup', 'setup', savedName)}<main class="wrap setup">
      <div class="evhead"><h1>${esc(savedName) || 'new event'}</h1><span class="chip ${savedOpen ? 'live' : ''}">${savedOpen ? 'Live now' : 'Closed'}</span></div>
      ${linkBox(eventId)}
      <div class="btnrow three"><button class="btn" id="povtop" type="button">Open Client's POV</button><button class="btn out" id="reuse" type="button" >Reuse this event setup</button></div>
      <p class="hint" style="margin:6px 0 0">Reuse makes a copy of this setup (staff, PIN, menu, photos, branding, pickup spot, texts) with a blank name and date to fill in.</p>
      ${ev.test ? testToolsHTML() : ''}

      <section class="card step"><h2><span class="n">1</span>details</h2>
        <div class="two"><div class="field"><label class="lbl" for="s-name">Event name</label><input id="s-name" value="${esc(st.name)}"></div>
          <div class="field"><label class="lbl" for="s-date">Date</label><input id="s-date" type="date" value="${esc(st.date)}"></div></div>
        <div class="field"><label class="lbl" for="s-pick">Pickup spot</label><input id="s-pick" value="${esc(st.pickupNote)}" placeholder="at the engraving table"></div></section>

      <section class="card step"><h2><span class="n">2</span>staff &amp; PIN</h2>
        <div class="chips" id="chips">${chipsHTML()}</div>
        <div class="addrow"><label class="vh" for="s-eng">Add a staff name</label><input id="s-eng" placeholder="First name" autocapitalize="words"><button class="btn out" id="addeng" type="button">Add</button></div>
        <div class="pinrow"><label class="lbl" for="s-pin">Staff PIN for this event</label><input id="s-pin" class="pinfield" inputmode="numeric" pattern="[0-9]*" maxlength="4" value="${esc(st.pin)}"></div></section>

      <section class="card step"><h2><span class="n">3</span>menu</h2>
        <p class="hint">This is the guest form. Tap a word to rename it, tap an item or choice for options, tap × to delete. "Off" is for this event only.</p>
        <label class="pvtog"><span class="sw2"><input type="checkbox" id="s-preview" ${st.preview ? 'checked' : ''}><i></i></span><span><b>Preview picture</b><small>${st.preview ? 'On: the picture changes as guests pick options.' : 'Off: guests only see the item photos on the first screen.'}</small></span></label>
        ${tree.html()}</section>

      <section class="card step"><h2><span class="n">4</span>branding</h2>
        <div class="brandgrid"><div class="bslots">${brandSlots()}${themePicker()}</div>${brandPreview()}</div></section>

      <section class="card step"><h2><span class="n">5</span>guest QR</h2>
        <div class="share"><div class="qr" aria-label="QR code guests scan to order at this event">${qrSvg(guestUrl(eventId))}</div>
          <div class="shareinfo"><button class="btn out" id="dlqr" type="button">Download QR</button><button class="btn out" id="copy" type="button">Copy link</button></div></div></section>

      <section class="card step"><h2><span class="n">6</span>open or close</h2>
        <div class="openseg" role="radiogroup" aria-label="Event status">
          <button type="button" role="radio" aria-checked="${st.open}" data-open="1"><b>Open (live)</b><small>Shows on Events and the client link. Guests order. PIN works.</small></button>
          <button type="button" role="radio" aria-checked="${!st.open}" data-open="0"><b>Closed</b><small>Hidden everywhere. PIN stops working. New events start here.</small></button></div></section>

      <section class="card step"><h2><span class="n">7</span>texts</h2>
        <p class="hint">Guests who leave a phone number get the texts switched on here. Turn all three off and the form stops asking for a number.</p>
        <label class="pvtog"><span class="sw2"><input type="checkbox" id="s-tplaced" ${st.textPlacedOn ? 'checked' : ''}><i></i></span><span><b>1. Order placed</b><small>${st.textPlacedOn ? 'On: right after they order, with their order number.' : 'Off: no text when they order.'}</small></span></label>
        <label class="pvtog"><span class="sw2"><input type="checkbox" id="s-tready" ${st.textReadyOn ? 'checked' : ''}><i></i></span><span><b>2. Ready for pickup</b><small>${st.textReadyOn ? 'On: when staff move it to Ready, with the pickup spot.' : 'Off: no text when it\'s ready.'}</small></span></label>
        <label class="pvtog"><span class="sw2"><input type="checkbox" id="s-thanks" ${st.thanksOn ? 'checked' : ''}><i></i></span><span><b>3. Thank-you</b><small>${st.thanksOn ? 'On: 9 AM the morning after the event, with the link and picture below.' : 'Off: no thank-you text.'}</small></span></label>
        <div class="fwrap ${st.thanksOn ? '' : 'off'}">
        <div class="field"><label class="lbl" for="s-follow">Link in the text</label><input id="s-follow" type="url" value="${esc(st.followLink)}" placeholder="${FOLLOW_URL}"></div>
        <div class="bslot2 fslot"><div class="bthumb fthumb"><img src="${esc(followImg || FOLLOW_IMG)}" alt=""></div>
          <div class="btext"><b>Picture sent with it</b><small>${followImg ? 'This event\'s picture.' : 'Using the default Ivelisse Designs picture.'} Click Choose, or drag one here, to use a different one for this event.</small></div>
          <label class="btn out bup">${followImg ? 'Replace' : 'Choose'}<input type="file" accept="image/*,.heic,.heif" id="s-fimg" class="vhfile"></label>
          ${followOrig ? '<button type="button" class="btn out" id="s-fadj">Adjust</button>' : ''}${followImg ? '<button type="button" class="linkbtn" id="s-frm">Use default picture</button>' : ''}</div>
        <div class="smsprev" aria-label="Preview of the thank-you text">
          <div class="smshead"><span class="smsav">ID</span>Ivelisse Designs</div>
          <div class="smsbody"><small>Morning after the event · 9:00 AM</small>
            <img class="smsimg" src="${esc(followImg || FOLLOW_IMG)}" alt="">
            <p class="smsbub">Ivelisse Designs: Hi Ava, the @ivelissedesigns team hopes you're enjoying your leather bag tag! We'd be so grateful if you left us a quick review. It keeps us doing what we love. Thank you!<br><u id="s-flinkprev">${esc((st.followLink || FOLLOW_URL).replace(/^https?:\/\//, ''))}</u><br><br>Reply STOP to opt out.</p></div></div></div></section>

      <section class="card step"><h2><span class="n">8</span>after the event</h2>
        <button class="btn out" id="export" type="button">Export orders</button>
        ${legacy ? `<button class="linkbtn" id="clearlegacy" type="button" style="margin-left:12px">Remove ${legacy} old photo link${legacy === 1 ? '' : 's'}</button>` : ''}
        <div class="delev">${delevHTML()}</div></section>
    </main>
    <div class="savebar"><span id="dirty">${dirty ? 'Unsaved changes' : 'All changes saved'}</span><button class="btn out" id="pov" type="button">Preview from Client's POV</button><button class="btn" id="save" type="button" ${dirty ? '' : 'disabled'}>Save</button></div>`;
    bind(); scrollTo(0, y);
    if (focusId) { const el = document.getElementById(focusId); if (el) { el.focus(); if (el.setSelectionRange && el.value) el.setSelectionRange(el.value.length, el.value.length); } }
  }
  async function setBrand(k, val, fit) {
    const next = { ...brand, fit: { ...(brand.fit || {}) } };
    if (val) { next[k] = val; if (fit) next.fit[k] = k === 'tc' ? { z: fit.z, x: fit.x, y: fit.y, w: tcRoom(next) } : fit; } else { delete next[k]; delete next.fit[k]; }
    delete next.updatedAt;
    try { await setDoc(brandRef(eventId), { ...next, updatedAt: serverTimestamp() }); brand = next; render(); toast(val ? (fit ? 'Image placed' : 'Image saved') : 'Image removed'); return true; }
    catch (err) { toast('Could not save the image: ' + (err.code || err.message)); return false; }
  }
  function bind() {
    bindStaffHead(); tree.bind(); bindTestTools();
    const bindChips = () => document.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { st.engravers.splice(+b.dataset.rm, 1); document.getElementById('chips').innerHTML = chipsHTML(); bindChips(); markDirty(); });
    bindChips();
    const engIn = document.getElementById('s-eng');
    const addEng = () => {
      const n = engIn.value.trim(); if (!n) return;
      if (st.engravers.some(e => e.toLowerCase() === n.toLowerCase())) { toast(`${n} is already on the list`); return; }
      st.engravers.push(n); engIn.value = ''; document.getElementById('chips').innerHTML = chipsHTML(); bindChips(); markDirty(); engIn.focus();
    };
    document.getElementById('addeng').onclick = addEng;
    engIn.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); addEng(); } };
    const saveFollow = async (orig, fit) => {
      const img = orig ? await bakeFit(orig, fit) : null;
      await setDoc(followRef(eventId), { orig: orig || null, fit: fit || null, updatedAt: serverTimestamp() });
      let url = null;
      if (img) { try { url = await uploadFollow(eventId, img); } catch (e) { console.warn('Storage upload failed', e); toast('Saved, but the picture could not be uploaded for texting yet (Firebase Storage).'); } }
      await setDoc(followImgRef(eventId), { img, url, updatedAt: serverTimestamp() });
      await setDoc(lastFollowRef(), { orig: orig || null, fit: fit || null, link: st.followLink.trim() || FOLLOW_URL, updatedAt: serverTimestamp() }, { merge: true });
      await setDoc(lastFollowImgRef(), { img, url, updatedAt: serverTimestamp() });
      followOrig = orig || null; followFit = fit || null; followImg = img; render();
    };
    const adjustFollow = () => followOrig && openAdjust({ src: followOrig, fit: followFit, aspect: 1, title: 'Frame the text picture', base: { z: 1, x: 0, y: 0 },
      onSave: async fit => { await saveFollow(followOrig, fit); toast('Picture framed'); } });
    const setFollowImg = async v => { try { await saveFollow(v, v ? { z: 1, x: 0, y: 0 } : null); toast(v ? 'Picture saved' : 'Picture removed'); if (v) adjustFollow(); } catch (err) { toast('Could not save: ' + (err.code || err.message)); } };
    const th = document.getElementById('s-thanks'); if (th) th.onchange = () => { st.thanksOn = th.checked; markDirty(); render(); };
    [['s-tplaced', 'textPlacedOn'], ['s-tready', 'textReadyOn']].forEach(([id, k]) => { const t = document.getElementById(id); if (t) t.onchange = () => { st[k] = t.checked; markDirty(); render(); }; });
    const fadj = document.getElementById('s-fadj'); if (fadj) fadj.onclick = adjustFollow;
    const fi = document.getElementById('s-fimg'); if (fi) fi.onchange = async () => { const f = fi.files[0]; fi.value = ''; if (!f) return; toast('Saving picture…'); try { setFollowImg(await fileToJpeg(f)); } catch (e) { toast("That picture couldn't be read. Try a JPG or PNG."); } };
    const fz = document.querySelector('.fslot'); if (fz) { ['dragenter', 'dragover'].forEach(t => fz.addEventListener(t, e => { e.preventDefault(); fz.classList.add('over'); })); ['dragleave', 'drop'].forEach(t => fz.addEventListener(t, () => fz.classList.remove('over')));
      fz.addEventListener('drop', async e => { e.preventDefault(); const f = [...(e.dataTransfer?.files || [])][0]; if (f) { try { setFollowImg(await fileToJpeg(f)); } catch (x) { toast("That picture couldn't be read."); } } }); }
    const frm = document.getElementById('s-frm'); if (frm) frm.onclick = () => setFollowImg(null);
    [['s-name', 'name'], ['s-date', 'date'], ['s-pick', 'pickupNote'], ['s-follow', 'followLink']].forEach(([id, k]) => document.getElementById(id).oninput = e => { st[k] = e.target.value; markDirty();
      if (k === 'followLink') { const pv = document.getElementById('s-flinkprev'); if (pv) pv.textContent = (e.target.value || FOLLOW_URL).replace(/^https?:\/\//, ''); } });
    const pvt = document.getElementById('s-preview'); pvt.onchange = () => { st.preview = pvt.checked; pvt.closest('.pvtog').querySelector('small').textContent = st.preview ? 'On: the picture changes as guests pick options.' : 'Off: guests only see the item photos on the first screen.'; markDirty(); };
    const pinIn = document.getElementById('s-pin'); pinIn.oninput = () => { pinIn.value = pinIn.value.replace(/\D/g, '').slice(0, 4); st.pin = pinIn.value; markDirty(); };
    document.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { st.open = b.dataset.open === '1'; document.querySelectorAll('[data-open]').forEach(x => x.setAttribute('aria-checked', String((x.dataset.open === '1') === st.open))); markDirty(); });
    document.querySelectorAll('[data-up][type=file]').forEach(inp => inp.onchange = () => { brandFile(inp.dataset.up, inp.files[0]); inp.value = ''; });
    document.querySelectorAll('[data-bdrop]').forEach(z => {
      ['dragenter', 'dragover'].forEach(t => z.addEventListener(t, e => { e.preventDefault(); z.classList.add('over'); }));
      ['dragleave', 'drop'].forEach(t => z.addEventListener(t, () => z.classList.remove('over')));
      z.addEventListener('drop', e => { e.preventDefault(); const f = [...(e.dataTransfer?.files || [])].find(x => /^image\//.test(x.type) || /\.(heic|heif|jpe?g|png|webp|gif)$/i.test(x.name)); f ? brandFile(z.dataset.bdrop, f) : toast('Drop an image file (PNG, JPG or HEIC).'); });
      z.addEventListener('brandpaste', e => brandFile(z.dataset.bdrop, e.detail));
      z.addEventListener('click', e => { if (e.target.closest('label,button')) return; document.querySelectorAll('.bslot2.armed').forEach(x => x.classList.remove('armed')); z.classList.add('armed'); z.focus(); });
    });
    document.querySelectorAll('[data-rmb]').forEach(b => b.onclick = () => setBrand(b.dataset.rmb, null));
    const setTheme = (k, v) => { if (!hexOk(v)) return false; st.theme[k] = v.toLowerCase(); markDirty(); render(); return true; };
    document.querySelectorAll('[data-th]').forEach(b => b.onclick = () => setTheme(b.dataset.th, b.dataset.hex));
    document.querySelectorAll('[data-thcol]').forEach(i => i.onchange = () => setTheme(i.dataset.thcol, i.value));
    document.querySelectorAll('[data-thhex]').forEach(i => { i.onchange = () => { let v = i.value.trim(); if (!v.startsWith('#')) v = '#' + v; if (!setTheme(i.dataset.thhex, v)) { toast('Use a 6-digit hex code like #b85c3a.'); i.value = st.theme[i.dataset.thhex]; } }; i.onkeydown = e => { if (e.key === 'Enter') i.blur(); }; });
    document.querySelectorAll('[data-threset]').forEach(b => b.onclick = () => setTheme(b.dataset.threset, THEME_DEFAULT[b.dataset.threset]));
    document.querySelectorAll('[data-badj]').forEach(b => b.onclick = () => brandAdjust(b.dataset.badj));
    // Same zoom and height as the other corner, mirrored left/right, so both line up.
    document.querySelectorAll('[data-match]').forEach(b => b.onclick = () => { const k = b.dataset.match, o = k === 'tl' ? 'tr' : 'tl', of = brand.fit?.[o] || { z: 1, x: 0, y: 0 };
      setBrand(k, brand[k], { z: of.z, x: -of.x, y: of.y }); });
    document.querySelectorAll('.phonebox [data-pbk]').forEach(b => b.onclick = () => brand[b.dataset.pbk] ? brandAdjust(b.dataset.pbk) : document.querySelector(`[data-up="${b.dataset.pbk}"]`)?.click());
    document.getElementById('dlqr').onclick = () => downloadQr(guestUrl(eventId), eventId);
    document.getElementById('copy').onclick = () => (navigator.clipboard?.writeText(guestUrl(eventId)) || Promise.reject()).then(() => toast('Order link copied')).catch(() => toast(guestUrl(eventId)));
    document.getElementById('reuse').onclick = async e => { const b = e.currentTarget;
      if (dirty) { await save(false); if (dirty) return; }
      b.disabled = true; b.textContent = 'Copying…';
      try { const s = await getDoc(doc(db, 'events', eventId)); const id = await createEvent('', '', { id: eventId, ...s.data() }); dirty = false; sessionStorage.setItem('eb-fresh', id); location.hash = `#/admin/${encodeURIComponent(id)}`; }
      catch (err) { b.disabled = false; b.textContent = 'Reuse this event setup'; toast('Could not copy: ' + (err.code || err.message)); } };
    document.getElementById('export').onclick = async () => { try { await exportOrders(eventId, ev); } catch (err) { toast('Export failed: ' + (err.code || err.message)); } };
    bindDelev();
    const cl = document.getElementById('clearlegacy');
    if (cl) cl.onclick = async () => { try { await updateDoc(doc(db, 'events', eventId), { photos: {} }); ev.photos = {}; toast('Old photo links removed'); render(); } catch (err) { toast('Could not remove: ' + (err.code || err.message)); } };
    document.getElementById('save').onclick = () => save(false);
    // Previewing counts as a save.
    document.getElementById('povtop').onclick = () => document.getElementById('pov').click();
    document.getElementById('pov').onclick = async () => { if (dirty) { await save(false); if (dirty) return; } setPov(eventId); location.hash = `#/e/${encodeURIComponent(eventId)}`; };
  }
  const blocker = () => {
    if (!st.name.trim() || !st.date) return 'The event needs a name and a date.';
    if (!st.engravers.length) return 'Add at least one staff name.';
    if (!/^\d{4}$/.test(st.pin)) return 'The staff PIN needs 4 digits.';
    return tree.problem();
  };
  // Delete a closed event and everything under it (orders, line, counter, branding, photos, PIN, staff sign-ins).
  // The button shows once the event is saved as closed.
  function delevHTML() {
    return savedOpen ? '<p class="note">To delete this event, close it first (step 6).</p>'
      : '<button class="btn out danger" id="delev" type="button">Delete this event</button><p class="note">Removes the event, its orders, staff sign-ins and photos for good. Export the orders first if you want a record.</p>';
  }
  function bindDelev() { const del = document.getElementById('delev'); if (del) del.onclick = () => deleteEvent(); }
  function refreshDelev() { const box = document.querySelector('.delev'); if (box) { box.innerHTML = delevHTML(); bindDelev(); } }
  let deleting = false;
  async function deleteEvent() {
    if (savedOpen || st.open) return toast('Close the event first (step 6).');
    let snaps;
    try { snaps = await Promise.all(['orders', 'public', 'private', 'staffSessions'].map(c => getDocs(collection(db, 'events', eventId, c)))); }
    catch (err) { return toast("Couldn't reach the server. Try again when you're online."); }
    const n = snaps[0].size, label = savedName || 'this event';
    if (!(await confirmBox(`Delete "${label}" and its ${n} order${n === 1 ? '' : 's'}? This can't be undone.`, 'Delete event'))) return;
    deleting = true; clearTimeout(autoTimer); dirty = false; status('Deleting…');
    try {
      const refs = snaps.flatMap(s => s.docs.map(d => d.ref));
      for (let i = 0; i < refs.length; i += 400) { const b = writeBatch(db); refs.slice(i, i + 400).forEach(r => b.delete(r)); await b.commit(); }
      await deleteDoc(doc(db, 'events', eventId));
      try { localStorage.removeItem('eb-staff-' + eventId); } catch (e) {}
      location.hash = '#/admin'; toast(`Deleted "${label}"`);
    } catch (err) { deleting = false; status(''); toast('Could not delete: ' + (err.code || err.message)); }
  }
  async function save(quiet) {
    if (quiet === true) {} else quiet = false;
    if (deleting || !dirty) return;
    if (saving) { if (quiet) { clearTimeout(autoTimer); autoTimer = setTimeout(() => save(true), 800); } return; }
    clearTimeout(autoTimer);
    const stop = m => { if (quiet) status('Not saved yet: ' + m); else toast(m); };
    const prob = blocker(); if (prob) return stop(prob);
    const seq = editSeq;
    saving = true; const b = document.getElementById('save'); if (b) { b.disabled = true; b.textContent = 'Saving…'; } status('Saving…');
    try {
      // Removing a staff name hides their column, so don't allow it while they hold a piece.
      const removed = savedEngravers.filter(e => !st.engravers.includes(e));
      if (removed.length) {
        const busy = (await getDocs(collection(db, 'events', eventId, 'orders'))).docs.map(d => d.data()).find(o => o.status === 'progress' && removed.includes(o.engraver));
        if (busy) { stop(`${busy.engraver} has ${busy.name}'s piece. Move it before removing them.`); return; }
      }
      if (st.pin !== savedPin) { await setDoc(pinRef(eventId), { pin: st.pin, updatedAt: serverTimestamp() }); savedPin = st.pin; }
      const { clean, items, hidden, qty, soldOut } = tree.finalize();
      if (catDirty) { await setDoc(doc(db, 'config', 'catalog'), { categories: clean, updatedAt: serverTimestamp(), by: user.email }); CAT = { categories: clean }; catLoading = Promise.resolve(); catDirty = false; }
      await updateDoc(doc(db, 'events', eventId), { name: st.name.trim(), date: st.date, pickupNote: st.pickupNote.trim() || 'at the engraving table', open: st.open, preview: st.preview,
        engravers: st.engravers, items, hidden, qty, soldOut, maxChars: st.maxChars, maxBy: { ...st.maxBy }, nameLabel: st.nameLabel.trim(), thanksOn: st.thanksOn, textPlacedOn: st.textPlacedOn, textReadyOn: st.textReadyOn, theme: { ...st.theme }, followLink: st.followLink.trim() || FOLLOW_URL, fonts: st.fonts, blockOrder: st.blockOrder, updatedAt: serverTimestamp() });
      if ((st.followLink.trim() || FOLLOW_URL) !== lastLink) { try { await setDoc(lastFollowRef(), { link: st.followLink.trim() || FOLLOW_URL, updatedAt: serverTimestamp() }, { merge: true }); lastLink = st.followLink.trim() || FOLLOW_URL; } catch (e) {} }
      const headChanged = savedName !== st.name.trim() || savedOpen !== st.open;
      savedEngravers = [...st.engravers]; savedName = st.name.trim(); savedOpen = st.open;
      dirty = editSeq !== seq;
      if (quiet) { // don't redraw while someone may be typing
        const h = document.querySelector('.evhead h1'); if (h && headChanged) h.textContent = savedName;
        const c = document.querySelector('.evhead .chip'); if (c && headChanged) { c.textContent = savedOpen ? 'Live now' : 'Closed'; c.classList.toggle('live', savedOpen); }
        if (headChanged) refreshDelev();
      } else { render(); toast('Saved'); }
      status(dirty ? 'Saving soon…' : 'All changes saved');
    } catch (err) { stop('Could not save: ' + (err.code || err.message)); }
    finally { saving = false; const s = document.getElementById('save'); if (s) { s.textContent = 'Save'; s.disabled = !dirty; } }
  }
  const leave = e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } };
  addEventListener('beforeunload', leave); unsubs.push(() => removeEventListener('beforeunload', leave));
  const fresh = sessionStorage.getItem('eb-fresh') === eventId; if (fresh) sessionStorage.removeItem('eb-fresh');
  render(fresh ? 's-name' : undefined); if (fresh) toast('Copied. Give this event a name and a date, then Save.');
}

addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
addEventListener('drop', e => { if (e.dataTransfer?.types?.includes('Files') && !e.defaultPrevented) { e.preventDefault(); toast('Drop the image right on a photo box.'); } });

// ---------- photo library ----------
// Phone photos shrink to a small JPEG stored in Firestore (the free plan has no file storage).
// iPhone photos on a Mac are often HEIC, which Chrome (and the Claude app's browser) can't open.
// Those get converted to JPEG first, with a converter loaded only when needed.
let heicLib = null;
async function heicToJpeg(file) {
  if (!heicLib) heicLib = import('https://cdn.jsdelivr.net/npm/heic2any@0.0.4/+esm').then(m => m.default || m);
  const conv = await heicLib;
  const out = await conv({ blob: file, toType: 'image/jpeg', quality: 0.9 });
  return Array.isArray(out) ? out[0] : out;
}
async function decode(blob) {
  if (window.createImageBitmap) { try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) {} }
  const src = URL.createObjectURL(blob);
  try { return await new Promise((res, rej) => { const img = new Image(); img.onload = () => res(img); img.onerror = () => rej(new Error('unreadable image')); img.src = src; }); }
  finally { setTimeout(() => URL.revokeObjectURL(src), 60000); }
}
async function loadPicture(file) {
  const heic = /\.(heic|heif)$/i.test(file.name || '') || /hei[cf]/i.test(file.type || '');
  try { return await decode(file); }
  catch (e) {
    if (!heic && file.type && !/octet-stream/.test(file.type)) throw e;
    toast('Converting iPhone photo…');
    return decode(await heicToJpeg(file));
  }
}
async function fileToJpeg(file, max = 1400) {
  const img = await loadPicture(file), w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  let size = max, out = '';
  for (let i = 0; i < 6; i++) {
    const s = Math.min(1, size / Math.max(w, h));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
    // JPEG has no see-through parts: a PNG with a clear background would turn black, so lay it on white first.
    const g = c.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0, c.width, c.height);
    out = c.toDataURL('image/jpeg', 0.84);
    if (out.length < 850000) return out;
    size = Math.round(size * 0.82);
  }
  return out;
}
function photoSlots(it) {
  const [g1, g2] = it.groups;
  if (!g1) return [{ key: it.id, opts: {}, label: 'Any' }];
  return g1.choices.flatMap(c1 => {
    if (!g2) return [{ key: `${it.id}_${c1.id}`, opts: { [g1.id]: c1.id }, label: c1.label }];
    const none = g2.choices.find(c => c.id === 'none');
    return [{ key: `${it.id}_${c1.id}`, opts: { [g1.id]: c1.id, [g2.id]: 'none' }, label: `${c1.label} · ${none ? none.label.toLowerCase() : 'any ' + g2.label.toLowerCase()}` },
      ...g2.choices.filter(c => c.id !== 'none').map(c2 => ({ key: `${it.id}_${c1.id}_${c2.id}`, opts: { [g1.id]: c1.id, [g2.id]: c2.id }, label: `${c1.label} · ${c2.label.toLowerCase()}` }))];
  });
}
async function photosPage() {
  setPhotoEvent(null);
  $app.innerHTML = staffLoading('Loading photos…');
  await loadCatalog(true);
  const pieces = allPieces().map(p => ({ ...p, slots: photoSlots(p.it).map(s => ({ ...s, item: p.it.id })) }));
  const slots = pieces.flatMap(p => p.slots);
  await Promise.all(slots.map(s => getDoc(doc(db, 'photos', s.key)).then(d => takePhoto(s.key, d)).catch(() => {})));
  const busy = new Set();
  const drawn = s => { const p = pieceDef(s.item), sg = p.it.groups.find(g => g.swatch), ch = sg && sg.choices.find(c => c.id === s.opts[sg.id]);
    return window.EngravePreview.renderPreview({ item: p.it.preview || 'card', color: sg ? s.opts[sg.id] : undefined, hex: ch?.color, addon: Object.values(s.opts).find(v => v === 'stars' || v === 'heart') || 'none', name: '', font: 'script' }); };
  const tile = s => {
    const has = typeof photoLib[s.key] === 'string', up = busy.has(s.key);
    return `<figure class="ptile" data-key="${esc(s.key)}"><div class="pimg ${has ? '' : 'none'}">${has ? `<img src="${esc(photoLib[s.key])}" alt="">` : drawn(s)}${has ? '' : '<span class="tag">no photo yet</span>'}</div>
      <figcaption>${esc(s.label)}</figcaption><div class="acts"><label class="up ${up ? 'busy' : ''}">${up ? 'Uploading…' : has ? 'Replace' : 'Add photo'}<input type="file" accept="image/*,.heic,.heif" data-upload="${esc(s.key)}" ${up ? 'disabled' : ''}></label>
      ${has && !up ? `<button class="rm" type="button" data-remove="${esc(s.key)}" aria-label="Remove photo">×</button>` : ''}</div></figure>`;
  };
  function render() {
    const y = scrollY, n = slots.filter(s => typeof photoLib[s.key] === 'string').length;
    $app.innerHTML = `${staffHead('photos', 'photos')}<main class="wrap"><h1>example <em>photos</em></h1>
      <p class="hint">${n} of ${slots.length} added. Guests see these as they choose; without one they see a drawn preview. These are the default photos, used by any event that hasn't set its own in event setup. Changing one here doesn't change events that have their own. Shoot in portrait with the piece centered.</p>
      ${pieces.map(p => `<h2 class="sec">${esc(p.it.label.toLowerCase())} <small>${esc(p.cat.label)}</small></h2><div class="pgrid">${p.slots.map(tile).join('')}</div>`).join('') || '<p class="note">The catalog has no pieces yet.</p>'}</main>`;
    bindStaffHead(); scrollTo(0, y);
    document.querySelectorAll('[data-upload]').forEach(inp => inp.onchange = async () => {
      const f = inp.files && inp.files[0]; if (!f) return; const key = inp.dataset.upload;
      busy.add(key); render();
      try {
        const data = await fileToJpeg(f);
        await setDoc(doc(db, 'photos', key), { data, updatedAt: serverTimestamp(), by: user.email });
        photoLib[key] = data; photoFits[key] = null; toast('Photo saved');
      } catch (err) { toast('Could not save that photo: ' + (err.code || err.message || 'unreadable image')); }
      finally { busy.delete(key); render(); }
    });
    document.querySelectorAll('[data-remove]').forEach(b => b.onclick = async () => {
      const key = b.dataset.remove, old = photoLib[key];
      try {
        await deleteDoc(doc(db, 'photos', key)); photoLib[key] = null; render();
        toast('Photo removed', { label: 'Undo', run: () => setDoc(doc(db, 'photos', key), { data: old, updatedAt: serverTimestamp(), by: user.email }).then(() => { photoLib[key] = old; render(); }) });
      } catch (err) { toast('Could not remove: ' + (err.code || err.message)); }
    });
  }
  render();
}


// ---------- new version ready ----------
// The home-screen app opens from its saved copy and downloads a new version in the background. When a new version has
// downloaded (and the app already had an older one), staff and setup screens show an "Update Available" pop-up to load it. Guest pages
// never show it: a guest mid-order keeps their page, and their next visit gets the new version anyway.
// The app checks for a new version on opening, when it comes back on screen, and every 5 minutes while open.
let updateReady = false;
const guestScreen = () => /^#\/(e|o)\//.test(location.hash);
// The board of an event that's taking orders waits: no pop-up mid-rush. It shows once the event is closed, or on any
// other staff or setup screen.
let boardLive = null; // the event id whose open board is on screen
const holdUpdate = () => boardLive && location.hash.startsWith('#/board/' + encodeURIComponent(boardLive));
function showUpdate() {
  if (!updateReady || guestScreen() || holdUpdate() || document.querySelector('dialog.update')) return;
  const d = document.createElement('dialog'); d.className = 'confirm update';
  d.innerHTML = `<p>Update Available</p><div class="crow"><button type="button" class="btn out" data-later>Later</button><button type="button" class="btn" data-go>Update</button></div>`;
  document.body.appendChild(d);
  const close = () => { try { d.close(); } catch (e) {} d.remove(); };
  d.querySelector('[data-go]').onclick = () => { close(); location.reload(); };
  // Later: asks again the next time the app comes back on screen.
  d.querySelector('[data-later]').onclick = close;
  d.addEventListener('cancel', e => { e.preventDefault(); close(); });
  d.showModal(); d.querySelector('[data-go]').focus();
}
if ('serviceWorker' in navigator) {
  const hadOld = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadOld) { updateReady = true; showUpdate(); } });
  const check = () => navigator.serviceWorker.getRegistration().then(r => r && r.update()).catch(() => {});
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { check(); showUpdate(); } });
  addEventListener('hashchange', showUpdate);
  setInterval(check, 5 * 60 * 1000);
}

route();
