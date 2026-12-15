// Order texts for Ivelisse Orders, sent through Twilio.
//   1. Order placed  - when a guest submits an order with a phone number
//   2. Ready         - when staff mark the order ready on the board
//   3. Thank-you     - 9 AM (Central) the morning after the event
// Each text can be switched off per event in event setup (textPlacedOn, textReadyOn, thanksOn).
// Also numbers each order (01, 02, …) as soon as it arrives, and keeps the per-item order counts the guest form uses for "sold out" (events/<id>/public/stock).
// Twilio credentials live in Firebase secrets: TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM (+1XXXXXXXXXX).
const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { defineSecret } = require('firebase-functions/params');
const { logger } = require('firebase-functions');
const admin = require('firebase-admin');

admin.initializeApp();
const db = admin.firestore();
const TWILIO_SID = defineSecret('TWILIO_SID');
const TWILIO_TOKEN = defineSecret('TWILIO_TOKEN');
const TWILIO_FROM = defineSecret('TWILIO_FROM');
const SECRETS = [TWILIO_SID, TWILIO_TOKEN, TWILIO_FROM];
const TZ = 'America/Chicago';
// The review link in the thank-you text. The Google short link ended in a character some phones left out of the
// tappable link, so the text carries this clean address instead; that page forwards to the Google review page.
const DEFAULT_LINK = 'https://orders.ivelissedesigns.com/review';
const OLD_GOOGLE_LINK = 'https://maps.app.goo.gl/zyrToGerBpppPteV8';
const reviewLink = l => (!l || l === OLD_GOOGLE_LINK) ? DEFAULT_LINK : l;
const DEFAULT_PIC = 'https://orders.ivelissedesigns.com/followup.jpg';

const itemName = o => String(o.labels?.piece || o.item || 'item').toLowerCase();
const usPhone = p => /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(p || ''); // Twilio number only sends to US

const sec = p => String(p.value() || '').trim(); // pasted secrets can carry stray spaces or line breaks
async function sendText(to, body, mediaUrl) {
  const form = new URLSearchParams({ To: to, From: sec(TWILIO_FROM), Body: body });
  if (mediaUrl) form.append('MediaUrl', mediaUrl);
  const auth = Buffer.from(`${sec(TWILIO_SID)}:${sec(TWILIO_TOKEN)}`).toString('base64');
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sec(TWILIO_SID)}/Messages.json`, {
    method: 'POST', headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: form
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Twilio ${res.status}: ${out.message || 'send failed'}`);
  return out.sid;
}

// 1. Order placed
exports.textOrderPlaced = onDocumentCreated({ document: 'events/{eventId}/orders/{orderId}', secrets: SECRETS }, async e => {
  const o = e.data?.data(); if (!o || !o.phone || !o.textOptIn || !usPhone(o.phone) || o.demo) return;
  const { eventId, orderId } = e.params;
  const ev = (await db.doc(`events/${eventId}`).get()).data() || {};
  if (ev.textPlacedOn === false) return;
  // numberOrder runs at the same moment, so give it a few seconds to stamp the order number.
  let num = o.num;
  for (let i = 0; !num && i < 8; i++) { await new Promise(r => setTimeout(r, 750)); num = (await e.data.ref.get()).data()?.num; }
  const no = num ? `#${String(num).padStart(2, '0')}` : '';
  // Says plainly it isn't ready yet, so guests wait for the second text (only promised when the ready text is on).
  const what = no ? `Order ${no} (${itemName(o)})` : `Your ${itemName(o)}`;
  const next = ev.textReadyOn === false ? 'Enjoy the event!' : "Enjoy the event and we'll text when it's ready.";
  const body = `Ivelisse Designs: You're in line, ${o.name}! ${what} is being made. ${next} Reply STOP to opt out, HELP for help.`;
  try { const sid = await sendText(o.phone, body); await e.data.ref.update({ textPlacedSid: sid }); }
  catch (err) { logger.error('order text failed', eventId, orderId, err.message); }
});

// 2. Ready for pickup
exports.textOrderReady = onDocumentUpdated({ document: 'events/{eventId}/orders/{orderId}', secrets: SECRETS }, async e => {
  const before = e.data.before.data(), o = e.data.after.data();
  if (!o || before.status === 'done' || o.status !== 'done' || o.textReadySid) return;
  if (!o.phone || !o.textOptIn || !usPhone(o.phone) || o.demo) return;
  const ev = (await db.doc(`events/${e.params.eventId}`).get()).data() || {};
  if (ev.textReadyOn === false) return;
  const what = o.num ? `Order #${String(o.num).padStart(2, '0')} (${itemName(o)})` : `Your ${itemName(o)}`;
  const body = `Ivelisse Designs: Your order is READY! ${what} is waiting for you ${ev.pickupNote || 'at the engraving table'}. Reply STOP to opt out.`;
  try { const sid = await sendText(o.phone, body); await e.data.after.ref.update({ textReadySid: sid }); }
  catch (err) { logger.error('ready text failed', e.params.eventId, e.params.orderId, err.message); }
});

// 3. Thank-you: every morning at 9 AM Central, for events dated yesterday.
exports.textThanks = onSchedule({ schedule: '0 9 * * *', timeZone: TZ, secrets: SECRETS }, async () => {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });
  const yesterday = fmt.format(new Date(Date.now() - 864e5));
  const evs = await db.collection('events').where('date', '==', yesterday).get();
  for (const evDoc of evs.docs) {
    const ev = evDoc.data();
    if (ev.thanksOn === false || ev.thanksSentAt || ev.demo) continue;
    const pic = await db.doc(`events/${evDoc.id}/public/followupImg`).get();
    const media = (pic.exists && pic.data().url) || DEFAULT_PIC, link = reviewLink(ev.followLink);
    const orders = await evDoc.ref.collection('orders').get(), done = new Set();
    for (const d of orders.docs) {
      const o = d.data();
      // Only guests whose piece was actually made: not orders cleared or removed from the board, or never finished.
      if (o.status !== 'done' && o.status !== 'picked') continue;
      if (!o.phone || !o.textOptIn || !usPhone(o.phone) || o.demo || o.textThanksSid || done.has(o.phone)) continue;
      done.add(o.phone);
      const body = `Ivelisse Designs: Hi ${o.name}, the @ivelissedesigns team hopes you're enjoying your ${itemName(o)}! We'd be so grateful if you left us a quick review. It keeps us doing what we love. Thank you!\n${link}\n\nReply STOP to opt out.`;
      try { const sid = await sendText(o.phone, body, media); await d.ref.update({ textThanksSid: sid }); }
      catch (err) { logger.error('thank-you text failed', evDoc.id, d.id, err.message); }
    }
    await evDoc.ref.update({ thanksSentAt: admin.firestore.FieldValue.serverTimestamp() });
  }
});

// 4. Item counts for sold out. Every order counts against its item's limit, except one taken off the
// board before anyone started it (a cancel or a duplicate), which frees its spot again.
const countsToward = o => !!o && !(o.status === 'removed' && o.from === 'queue');
exports.countStock = onDocumentWritten({ document: 'events/{eventId}/orders/{orderId}' }, async e => {
  const b = e.data.before.exists ? e.data.before.data() : null, a = e.data.after.exists ? e.data.after.data() : null;
  if (b && a && b.item === a.item && countsToward(b) === countsToward(a)) return; // a move that doesn't change any count
  const { eventId } = e.params, counts = {};
  for (const item of new Set([b?.item, a?.item].filter(Boolean))) {
    const snap = await db.collection(`events/${eventId}/orders`).where('item', '==', item).select('status', 'from').get();
    counts[item] = snap.docs.filter(d => countsToward(d.data())).length;
  }
  if (!Object.keys(counts).length) return;
  await db.doc(`events/${eventId}/public/stock`).set({ counts, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
});

// 5. Order number, the moment the order arrives (before, it waited for a staff board to be open).
// Same counter the board uses (events/<id>/public/counter), taken in a transaction, so the two never hand out the same number.
exports.numberOrder = onDocumentCreated({ document: 'events/{eventId}/orders/{orderId}' }, async e => {
  const { eventId, orderId } = e.params;
  const ref = db.doc(`events/${eventId}/orders/${orderId}`), counter = db.doc(`events/${eventId}/public/counter`);
  try {
    await db.runTransaction(async tx => {
      const [os, cs] = await Promise.all([tx.get(ref), tx.get(counter)]);
      if (!os.exists || os.data().num || os.data().status === 'removed') return;
      let base = cs.exists ? (cs.data().n || 0) : null;
      if (base == null) { // no counter yet: start after the highest number already on the board
        const nums = await tx.get(db.collection(`events/${eventId}/orders`).where('num', '>', 0).select('num', 'status'));
        base = Math.max(0, ...nums.docs.filter(d => d.data().status !== 'removed').map(d => d.data().num || 0));
      }
      tx.set(counter, { n: base + 1, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      tx.update(ref, { num: base + 1 });
    });
  } catch (err) { logger.error('numbering failed', eventId, orderId, err.message); }
});
