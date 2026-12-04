// Makes (or refreshes) TEST EVENT in the live database and fills it with fake orders at every stage.
// Run from GitHub: Actions > "seed test event" > Run workflow. Uses the FIREBASE_SERVICE_ACCOUNT key.
// Fake orders are marked demo, so they never send texts. They count toward item quantities.
//   COUNT  how many fake orders (default 12)   RESET  "true" clears the old test orders first (default)
const path = require('path');
const admin = require(require.resolve('firebase-admin', { paths: [path.join(__dirname, '../functions'), path.join(__dirname, '../tests')] }));
admin.initializeApp({ projectId: 'ivelisse-board' });
const db = admin.firestore(), TS = admin.firestore.Timestamp, ID = 'test-event';
const COUNT = Math.max(1, Math.min(40, parseInt(process.env.COUNT || '12', 10) || 12)), RESET = process.env.RESET !== 'false';
const NAMES = ['Ava', 'Liam', 'Sofia', 'Noah', 'Maya', 'Ethan', 'Camila', 'Jordan', 'Priya', 'Zoe', 'Harper', 'Mateo', 'Isla', 'Leo', 'Nia', 'Kai', 'Ruby', 'Omar', 'Elena', 'Jude'];
const pick = a => a[Math.floor(Math.random() * a.length)];
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const COPY = ['engravers', 'pickupNote', 'items', 'hidden', 'maxChars', 'followLink', 'thanksOn', 'textPlacedOn', 'textReadyOn', 'qty', 'theme', 'nameLabel', 'fonts', 'blockOrder', 'preview'];

(async () => {
  const ref = db.doc('events/' + ID);
  let ev = (await ref.get()).data();
  if (!ev) {
    const all = (await db.collection('events').get()).docs.map(d => ({ id: d.id, ...d.data() })).filter(e => e.id !== ID && e.id !== 'demo' && !e.test);
    const src = all.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')))[0];
    const setup = {}; if (src) COPY.forEach(k => { if (src[k] !== undefined) setup[k] = src[k]; });
    if (!setup.engravers?.length) setup.engravers = ['Steph'];
    await ref.set({ ...setup, name: 'TEST EVENT', date: today, test: true, open: true, photos: {}, createdAt: admin.firestore.FieldValue.serverTimestamp(), ...(src ? { copiedFrom: src.id } : {}) });
    if (src) {
      const pin = (await db.doc(`events/${src.id}/private/access`).get()).data()?.pin;
      await db.doc(`events/${ID}/private/access`).set({ pin: pin || String(1000 + Math.floor(Math.random() * 9000)), updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      for (const d of (await db.collection(`events/${src.id}/public`).get()).docs)
        if (d.id === 'branding' || d.id === 'followup' || d.id === 'followupImg' || d.id.startsWith('photo_')) await db.doc(`events/${ID}/public/${d.id}`).set(d.data());
    }
    console.log(`Made TEST EVENT from ${src ? src.name + ' (' + src.date + ')' : 'scratch'}`);
  } else {
    await ref.update({ open: true, date: today, test: true });
    console.log('TEST EVENT already there: turned on, dated today');
  }
  ev = (await ref.get()).data();

  if (RESET) {
    const old = (await db.collection(`events/${ID}/orders`).get()).docs;
    for (let i = 0; i < old.length; i += 400) { const b = db.batch(); old.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); }
    console.log(`Cleared ${old.length} old orders`);
  }
  const existing = (await db.collection(`events/${ID}/orders`).get()).docs.map(d => d.data());
  let num = Math.max(0, ...existing.map(o => o.num || 0));

  const cats = (await db.doc('config/catalog').get()).data()?.categories || [];
  const hid = ev.hidden || {};
  const pieces = cats.flatMap(c => (c.items || []).map(it => ({ c, it })))
    .filter(({ it }) => !ev.items || ev.items[it.id] === true)
    .map(p => ({ ...p, groups: (p.it.groups || []).filter(g => !hid[`${p.it.id}/${g.id}`]).map(g => ({ ...g, choices: g.choices.filter(x => !hid[`${p.it.id}/${g.id}/${x.id}`]) })) }))
    .filter(p => p.groups.every(g => g.choices.length));
  if (!pieces.length) throw new Error('No items are on at TEST EVENT. Turn some on in Event setup.');
  const fonts = Array.isArray(ev.fonts) && ev.fonts.length ? ev.fonts : ['script', 'serif'];
  const staff = ev.engravers?.length ? ev.engravers : ['Steph'];

  // A mix like mid-event: picked up, ready, being engraved, and a line waiting.
  const plan = Array.from({ length: COUNT }, (_, i) => { const f = i / COUNT; return f < 0.1 ? 'picked' : f < 0.25 ? 'done' : f < 0.45 ? 'progress' : 'queue'; });
  const now = Date.now(), min = m => TS.fromMillis(now - m * 60000), b = db.batch(), queue = [];
  plan.forEach((status, i) => {
    const { c, it, groups } = pick(pieces), opts = {};
    groups.forEach(g => { opts[g.id] = pick(g.choices).id; });
    const age = (COUNT - i) * 4 + 2; // older orders are further along
    const o = { uid: 'test-seed', service: c.id, item: it.id, opts, font: pick(fonts), name: pick(NAMES), status, engraver: null, demo: true, num: ++num,
      labels: { piece: it.label, opts: groups.map(g => ({ g: g.label, c: g.choices.find(x => x.id === opts[g.id])?.label || opts[g.id], id: opts[g.id] })) },
      createdAt: min(age), clientAt: now - age * 60000 };
    if (status !== 'queue') { o.engraver = pick(staff); o.startedAt = min(age - 2); }
    if (status === 'done' || status === 'picked') o.doneAt = min(age - 9);
    if (status === 'picked') o.pickedAt = min(age - 12);
    const r = db.collection(`events/${ID}/orders`).doc(); b.set(r, o); if (status === 'queue') queue.push(r.id);
  });
  b.set(db.doc(`events/${ID}/public/queue`), { ids: RESET ? queue : admin.firestore.FieldValue.arrayUnion(...queue), updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: !RESET });
  b.set(db.doc(`events/${ID}/public/counter`), { n: num, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
  await b.commit();
  const tally = plan.reduce((a, s) => (a[s] = (a[s] || 0) + 1, a), {});
  console.log(`Added ${COUNT} fake orders: ${Object.entries(tally).map(([k, v]) => `${v} ${k}`).join(', ')}`);
  console.log(`PIN: ${(await db.doc(`events/${ID}/private/access`).get()).data()?.pin}   Staff: ${staff.join(', ')}`);
  console.log('Order link: https://orders.ivelissedesigns.com/#/e/' + ID);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
