// Salog escrow server (Node 18+, Express, firebase-admin). Deploy on Render: `npm start` in /functions.
//
// Env (Render dashboard):  PAYSTACK_SECRET_KEY  (sk_live_... , NEVER put it in the app or in git)
//                          FIREBASE_SERVICE_ACCOUNT  (full service-account JSON as one env var)
//                          or GOOGLE_APPLICATION_CREDENTIALS (path to the JSON file)
//
// The Android app expects these shapes (see Order.kt / CommerceModels.kt):
//   * all timestamps are milliseconds (Number), NOT Firestore Timestamps
//   * orders carry productTitle, productImage, buyerName, sellerName, deliveryAddress, ...

const express = require('express');
const crypto = require('crypto');
// firebase-admin v13+ removed the old namespaced API (admin.credential, admin.auth(), admin.firestore()),
// so we use the modular entry points (these also work on v11-v12).
const { initializeApp, cert } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue, FieldPath } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
const rateLimit = require('express-rate-limit');
const { r2Config, r2PrivateConfig, presign } = require('./r2');
const legal = require('./legal');
const countries = require('./countries');
const safeInput = require('./safeInput');   // what arrives made safe to read (see where it is used)
const gigl = require('./gigl');
const phoneCheck = require('./phoneCheck');   // a number proven one's own through WhatsApp, with no SMS (see that file)
const { makeCatalog, keepFilled, interestWords, SAME_WORDS, ALSO_FINDS, fold: searchFold } = require('./catalog');

if (!process.env.PAYSTACK_SECRET_KEY) {
  console.error('FATAL: PAYSTACK_SECRET_KEY is not set');
  process.exit(1);
}

// Load the service account from: env JSON, env path, GOOGLE_APPLICATION_CREDENTIALS, or any
// /etc/secrets/*.json secret file on Render. Logs only the project id (never the key).
function loadServiceAccount() {
  const fs = require('fs');
  const tryParse = (txt) => { try { return JSON.parse(txt); } catch { return null; } };
  const fromEnv = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  if (fromEnv) {
    if (fromEnv.startsWith('{')) { const j = tryParse(fromEnv); if (j) return j; }
    else if (fs.existsSync(fromEnv)) { const j = tryParse(fs.readFileSync(fromEnv, 'utf8')); if (j) return j; }
  }
  const gac = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (gac && fs.existsSync(gac)) { const j = tryParse(fs.readFileSync(gac, 'utf8')); if (j) return j; }
  for (const dir of ['/etc/secrets', process.cwd(), __dirname]) {
    try {
      for (const f of fs.readdirSync(dir)) {
        if (!f.toLowerCase().endsWith('.json') || !/fireb|service|account/i.test(f)) continue;
        const j = tryParse(fs.readFileSync(`${dir}/${f}`, 'utf8'));
        if (j && j.private_key && j.client_email) return j;
      }
    } catch { /* dir missing */ }
  }
  return null;
}
const SA = loadServiceAccount();
if (!SA) console.error('WARNING: no Firebase service account found; token verification will fail');
initializeApp(SA ? { credential: cert(SA) } : undefined);
console.log('Firebase admin project:', SA ? SA.project_id : '(none)');
const db = getFirestore();
// The env var is only the day-one fallback now. Once the admin page saves keys to app_settings/paystack,
// those win (see getPaystackKeys below) - switching test/live mode never needs a new deploy again.
console.log(`Paystack: environment key is ${String(process.env.PAYSTACK_SECRET_KEY || '').startsWith('sk_test_') ? 'TEST' : 'LIVE'} by default; the admin panel's saved keys override this if present.`);

// ---------------------------------------------------------------
// LIVE SETTINGS: the admin page edits app_settings/fees, so fees and limits change WITHOUT a new
// deploy or a new app version. Every value is clamped to a safe range, whatever is stored.
// ---------------------------------------------------------------
//
// WHAT SALOG EARNS IS NOT IN THIS LIST. The Buyer Protection fee, the fee kept from a withdrawal and
// the price of the blue tick have no value anywhere in this file - see ADMIN_ONLY_SETTINGS below.
const DEFAULT_SETTINGS = {
  minOrderNgn: 0,              // smallest order (product total) we accept; 0 = no minimum
  maxOrderNgn: 50_000_000,     // biggest order (product total) we accept
  minPayoutNgn: 100,           // smallest withdrawal
  maxPayoutNgn: 5_000_000,     // biggest single withdrawal
  maxPayoutsPerDay: 5,         // withdrawals per seller per day
  newPayoutAccountHoldHours: 24, // a bank account used for the first time can receive money only after this many hours (stops a stolen login from emptying the wallet at once; 0 = off)
  maxPayoutNgnPerDay: 2_000_000,
  acceptWindowHours: 48,       // seller must accept within this time or the buyer is refunded
  reviewWindowDays: 7,         // after shipping, buyer silence for this long -> admin review
  shipWindowDays: 5,           // seller accepted but did not ship within this time -> order cancelled, buyer refunded
  videoMaxMb: 40,              // biggest video file a user may upload (MB)
  videoMaxSeconds: 60,         // longest video clip (seconds); the app trims/rejects longer clips
  videoDailyLimit: 10,         // videos one user may upload per day
  videoQualityKbps: 1800,      // picture data per second of video when a phone shrinks a new video (lower = smaller file, plays on weaker networks)
  disputePollSec: 10,          // how often an open dispute chat asks for new messages (seconds; lower = faster but uses more data)
  supportPollSec: 30,          // how often the Help and support screen asks for new replies (seconds)
  videoMaxHeight: 540,         // the short side of a new video is shrunk to at most this many pixels (540 = good on phones, 720 = sharper)
  feedCacheSeconds: 300,       // how long the shared list of recent posts is reused (more seconds = fewer database reads, slower new posts)
  feedWindowPosts: 400,        // how many of the newest posts the server considers for feeds (more = more reads)
  videoRecencyWeight: 35,      // how much a brand-new video is favoured (0 = age does not matter)
  videoRandomness: 15,         // how much chance shuffles the video order (higher = more mixed)
  videoPoolSeconds: 600,       // how long the list of older videos is reused
  dealOfferDays: 7,            // an agreed (accepted) price in chat can be paid for only this many days
  verifyDays: 30,              // how many days one payment keeps the tick
  checkoutHoldHours: 6,        // after the buyer opens payment, the price is held this long; money arriving later is given back
};
// ---------------------------------------------------------------
// WHAT SALOG EARNS: set in the admin panel (Fees and limits), and nowhere else.
//   escrowPercent        % of the product subtotal charged to the buyer as the Buyer Protection fee
//   escrowFlatNgn        fixed amount added to that fee on every order (₦)
//   payoutFeeSmallNgn    fee kept from a withdrawal of ₦5,000 or less
//   payoutFeeMediumNgn   fee kept from a withdrawal above ₦5,000 up to ₦50,000
//   payoutFeeLargeNgn    fee kept from a withdrawal above ₦50,000
//   verifyPriceUserNgn   price of the blue tick for a person (₦; 0 = free)
//   verifyPricePageNgn   price of the blue tick for a business page (₦; 0 = free)
// These used to sit in DEFAULT_SETTINGS above with numbers of this file's own choosing, and those
// numbers were what was charged whenever the admin had not saved one. Now there is no number here to
// fall back on: each is exactly what is saved in app_settings/fees, or it is "not set" (null) - and
// while one is not set, the thing it prices does not go ahead (a checkout, a withdrawal, a blue-tick
// payment answers 503) rather than being charged some amount nobody chose. A fee of 0 is a choice
// like any other and has to be saved to count.
// ---------------------------------------------------------------
const ADMIN_ONLY_SETTINGS = ['escrowPercent', 'escrowFlatNgn', 'payoutFeeSmallNgn', 'payoutFeeMediumNgn', 'payoutFeeLargeNgn', 'verifyPriceUserNgn', 'verifyPricePageNgn'];
const SETTING_KEYS = [...ADMIN_ONLY_SETTINGS, ...Object.keys(DEFAULT_SETTINGS)];
const SETTING_LIMITS = {
  escrowPercent: [0, 10], escrowFlatNgn: [0, 5000], minOrderNgn: [0, 1_000_000], maxOrderNgn: [1000, 50_000_000], minPayoutNgn: [100, 100000], maxPayoutNgn: [1000, 10_000_000],
  maxPayoutsPerDay: [1, 50], newPayoutAccountHoldHours: [0, 168], maxPayoutNgnPerDay: [1000, 20_000_000], acceptWindowHours: [1, 168], reviewWindowDays: [1, 30], shipWindowDays: [1, 30],
  videoMaxMb: [5, 200], videoMaxSeconds: [10, 600], videoDailyLimit: [1, 100], videoQualityKbps: [500, 6000], videoMaxHeight: [360, 1080], disputePollSec: [3, 60], supportPollSec: [10, 120],
  feedCacheSeconds: [30, 3600], feedWindowPosts: [10, 10000], videoPoolSeconds: [30, 7200], videoRecencyWeight: [0, 100], videoRandomness: [0, 100],
  dealOfferDays: [1, 30], checkoutHoldHours: [1, 24], payoutFeeSmallNgn: [0, 500], payoutFeeMediumNgn: [0, 500], payoutFeeLargeNgn: [0, 500],
  verifyPriceUserNgn: [0, 100000], verifyPricePageNgn: [0, 200000], verifyDays: [7, 365],
};
// Is this stored value a usable one for setting k: a real number (or a string that is one), inside the
// allowed range? null, '', true and the like are not - Number() would read them as 0 or 1.
function settingInRange(k, raw) {
  if (!(typeof raw === 'number' || (typeof raw === 'string' && raw.trim() !== ''))) return false;
  const v = Number(raw), [lo, hi] = SETTING_LIMITS[k];
  return Number.isFinite(v) && v >= lo && v <= hi;
}
function cleanSettings(raw) {
  const out = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    const v = raw ? Number(raw[k]) : NaN, [lo, hi] = SETTING_LIMITS[k];
    out[k] = Number.isFinite(v) && v >= lo && v <= hi ? v : DEFAULT_SETTINGS[k];
  }
  // No fallback for what Salog earns: the saved value, or null ("not set").
  for (const k of ADMIN_ONLY_SETTINGS) out[k] = raw && settingInRange(k, raw[k]) ? Number(raw[k]) : null;
  if (out.minOrderNgn > out.maxOrderNgn) { out.minOrderNgn = DEFAULT_SETTINGS.minOrderNgn; out.maxOrderNgn = DEFAULT_SETTINGS.maxOrderNgn; }
  if (out.minPayoutNgn > out.maxPayoutNgn) { out.minPayoutNgn = DEFAULT_SETTINGS.minPayoutNgn; out.maxPayoutNgn = DEFAULT_SETTINGS.maxPayoutNgn; }
  return out;
}
// Which of the admin-only settings are not set, by name ([] when all are). A route that prices
// something asks about just the ones it needs and stops if any is missing (feesNotSet()).
const settingsNotSet = (cfg, keys) => (keys || ADMIN_ONLY_SETTINGS).filter((k) => cfg[k] === null || cfg[k] === undefined);
// Stops a route that cannot price what it was asked to: answers 503 and returns true when one of
// `keys` is not set. Loud in the log on purpose - this is the admin's to fix, in the admin panel.
function feesNotSet(res, cfg, keys, what) {
  const missing = settingsNotSet(cfg, keys);
  if (!missing.length) return false;
  console.error(`${what} refused: not set in the admin panel (Fees and limits): ${missing.join(', ')}`);
  // Same shape as fail() further down (the app shows `error`), plus a code for anything that wants one.
  const msg = `${what} is not available right now. Please try again a little later.`;
  res.status(503).json({ error: msg, message: msg, code: 'fees_not_set' });
  return true;
}

// ---------------------------------------------------------------
// ONE-TIME CARRY-OVER, for the day this server stopped having fee numbers of its own.
// Until then, a fee the admin had never saved was charged at the number that used to be written in
// DEFAULT_SETTINGS. Had that number simply disappeared, every installation where the admin had never
// pressed Save on the fees page would have stopped taking orders the moment this version started.
// So, once, the fees that were in force are written into app_settings/fees - only the ones that are
// not already saved there - and the document is stamped feesCarriedOverAt. From that stamp on this
// table is never read again: the saved values are the only source, the admin panel shows and changes
// them like any other, and a fee that goes missing afterwards stays "not set" until the admin sets
// it. This is a record of what WAS charged, not a default; nothing is ever priced from it.
// ---------------------------------------------------------------
const FEES_IN_FORCE_BEFORE_ADMIN_ONLY = { escrowPercent: 1.5, escrowFlatNgn: 0, payoutFeeSmallNgn: 0, payoutFeeMediumNgn: 0, payoutFeeLargeNgn: 0, verifyPriceUserNgn: 1500, verifyPricePageNgn: 3000 };
// The fee this server was actually charging for k, given what was stored for it - the old rule, word
// for word: Number(stored) when that is a number inside the allowed range, otherwise the number that
// used to be written in DEFAULT_SETTINGS. The point of copying the rule rather than just the numbers:
// Number(null), Number('') and Number(false) are 0 and Number(true) is 1, so a field that somebody
// had blanked by hand in the database was being charged as 0, not as 1.5. Writing 1.5 there would have
// CHANGED what an installation charges on the day this arrives - the one thing the carry-over exists
// to prevent. (The admin page itself can only ever have saved a number in range, which is left alone.)
function feeInForceBefore(k, stored) {
  const v = Number(stored), [lo, hi] = SETTING_LIMITS[k];
  return Number.isFinite(v) && v >= lo && v <= hi ? v : FEES_IN_FORCE_BEFORE_ADMIN_ONLY[k];
}
async function carryOverFeesOnce() {
  const ref = db.doc('app_settings/fees');
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const d = snap.exists ? (snap.data() || {}) : {};
    if (d.feesCarriedOverAt) return d;                       // done, by this server or another one a moment ago
    const add = {};
    for (const k of ADMIN_ONLY_SETTINGS) if (!settingInRange(k, d[k])) add[k] = feeInForceBefore(k, d[k]);
    const stamp = { feesCarriedOverAt: Date.now(), feesCarriedOver: Object.keys(add) };
    tx.set(ref, Object.assign({}, add, stamp), { merge: true });
    console.log(`fees carry-over: ${Object.keys(add).length ? 'saved the fees that were in force for ' + Object.keys(add).join(', ') : 'every fee was already saved by the admin - nothing to carry over'}`);
    return Object.assign({}, d, add, stamp);
  });
}

let settingsCache = { at: 0, v: cleanSettings(null) };
async function getSettings(force = false) {
  if (!force && Date.now() - settingsCache.at < 30_000) return settingsCache.v;
  try {
    const snap = await db.doc('app_settings/fees').get();
    let raw = snap.exists ? snap.data() : null;
    if (!(raw && raw.feesCarriedOverAt)) raw = await carryOverFeesOnce();   // once per installation - see above
    settingsCache = { at: Date.now(), v: cleanSettings(raw) };
  } catch (e) { console.warn('settings read failed, using last known values:', e.message); settingsCache.at = Date.now() - 20_000; }
  return settingsCache.v;
}

// ---------------------------------------------------------------
// PAYSTACK KEYS: the SECRET key lives ONLY in the Render environment variable PAYSTACK_SECRET_KEY -
// it is never read from, written to, or shown by the admin panel, and never touches Firestore. The
// admin page (Settings -> Paystack keys) can only change the PUBLIC key, saved to app_settings/paystack;
// a saved public key wins over the built-in default, so switching which Paystack account the app's
// payment popup opens against is a one-field save in the admin panel, no code change or redeploy -
// but going from Test to Live still additionally requires pasting a new sk_live_ secret key into Render
// by hand, which the admin panel deliberately cannot do.
// ---------------------------------------------------------------
const DEFAULT_PAYSTACK_PUBLIC_KEY = 'pk_test_fa93482e4a851d177c8d1fd8f47b549c2aa65d5d';
let paystackCache = { at: 0, v: null };
async function getPaystackKeys(force = false) {
  if (!force && paystackCache.v && Date.now() - paystackCache.at < 30_000) return paystackCache.v;
  const secretKey = process.env.PAYSTACK_SECRET_KEY || '';
  let publicKey = DEFAULT_PAYSTACK_PUBLIC_KEY;
  try {
    const snap = await db.doc('app_settings/paystack').get();
    const d = snap.exists ? snap.data() : null;
    if (d && /^pk_(test|live)_\w+$/.test(d.publicKey || '')) publicKey = d.publicKey;
  } catch (e) { console.warn('paystack key settings read failed, using last known public key:', e.message); paystackCache.at = paystackCache.v ? Date.now() - 20_000 : 0; if (paystackCache.v) return paystackCache.v; }
  paystackCache = { at: Date.now(), v: { secretKey, publicKey } };
  return paystackCache.v;
}

const nowMs = () => Date.now();
// text kept, cut to n letters: only text is text (as safeInput.asText) - true, an object, a list are no text (''),
// never the words "true" or "[object Object]" (a page's name, a note to a seller, a support message were)
const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);

// How long one Paystack request may take. Without a limit a request that Paystack never answers
// holds its caller for as long as Node's own default allows (about five minutes): a buyer's checkout,
// a seller's withdrawal, or the whole ten-minute safety sweep. Running out of time is reported exactly
// like any other network failure (networkError), which every caller already treats as "we do not know
// what Paystack did" - never as a refusal and never as success.
const PAYSTACK_TIMEOUT_MS = 30 * 1000;
async function paystack(method, path, body) {
  let secretKey = '';
  try { secretKey = (await getPaystackKeys()).secretKey; } catch (e) { console.error('paystack network error', path, e.message); return { ok: false, httpStatus: 0, json: {}, networkError: true }; }
  return paystackWithKey(secretKey, method, path, body);
}
// The same call, for a Paystack account named by its secret key. The marketplace's account is the
// one paystack() above always uses; the company's own shop may have an account of its own (see
// STORE_PAYSTACK_SECRET_KEY, where the shop is made at the bottom of this file).
async function paystackWithKey(secretKey, method, path, body) {
  try {
    const res = await fetch('https://api.paystack.co' + path, {
      method,
      headers: { Authorization: `Bearer ${secretKey}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(PAYSTACK_TIMEOUT_MS),
    });
    const json = await res.json().catch(() => ({}));
    if (!(res.ok && json.status === true)) console.error('paystack', method, path, res.status, json && json.message);
    return { ok: res.ok && json.status === true, httpStatus: res.status, json };
  } catch (e) {
    console.error('paystack network error', path, e.message);
    return { ok: false, httpStatus: 0, json: {}, networkError: true };
  }
}

// Paystack's own documented refund object has FIVE possible `status` values - pending, processing,
// needs-attention, failed, processed (https://paystack.com/docs/payments/refunds/) - and a 200 OK from
// POST /refund means only that the REQUEST was accepted, not that the refund itself is done: Paystack's
// own example response for a successful call still carries status "pending" ("Refund has been queued
// for processing"). A second AI's security review found every refund call site in this file treating a
// bare HTTP 200 (`r.ok`) as a completed refund - found true by inspection. Every refund call site below
// now goes through this instead: ONLY "processed" ever counts as a real, completed refund; pending,
// processing, needs-attention, and even another plain 200 are all left exactly as not-yet-done, so nothing
// settles REFUNDED (or clears a pending amount) before Paystack's own processor has actually finished.
const refundProcessed = (r) => !!(r && r.ok && r.json && r.json.data && r.json.data.status === 'processed');
// true only once a status is CONFIRMED (not merely assumed) as the OTHER terminal outcome, "failed" -
// Paystack's own docs: "the refund can't be processed, and the amount is credited back to your account."
// Unlike pending/processing/needs-attention (still genuinely in flight), a failed reference can never
// become processed no matter how many more times it is retried - Paystack returns the SAME dead record
// for that exact reference forever. claimRefundReferenceAttempt() below uses this to mint a fresh
// reference instead of reusing a dead one - the one case where reusing the existing reference would be
// wrong, and the only way a confirmed-failed refund is ever "eligible for appropriate recovery" rather
// than a silent, permanent dead end.
const refundConfirmedFailed = (r) => !!(r && r.ok && r.json && r.json.data && r.json.data.status === 'failed');
// The third kind of answer, between "done" and "dead": Paystack HAS the refund and is working on it.
// Paystack's own page on refund statuses (support.paystack.com, "Understanding refund statuses") says
// "processed" means the refund has reached the customer - for a card that takes days - so this is
// where nearly every refund sits for most of its life. Nothing is wrong while it does, and nothing
// must be sent again: the retry loops further down only LOOK at such a refund
// (verifyRefundByReference) until Paystack says it finished or failed. They used to count every one of
// those looks as a failed attempt, so a healthy refund was abandoned after ten of them (about 100
// minutes): an order then depended on one webhook ever arriving, and a payment that never became an
// order was marked "gave up" and its buyer told the refund "needs a closer look" while it was simply
// on its way.
const REFUND_STATES_IN_FLIGHT = ['pending', 'processing', 'needs-attention'];
// Paystack's own word for a refund, out of a POST /refund answer ('' when the answer carries none).
const refundStateOf = (r) => (r && r.ok && r.json && r.json.data && typeof r.json.data.status === 'string' ? r.json.data.status : '');
// The same, out of the record verifyRefundByReference() returns (null when Paystack could not say).
const refundRowState = (row) => (row && typeof row.status === 'string' ? row.status : '');
// How long to leave a refund Paystack is working on before looking at it again: every half hour for
// the first day, every three hours after that. The refund.processed webhook normally gets there first.
const refundRecheckGapMs = (sinceLastSentMs) => (sinceLastSentMs < 24 * 3600 * 1000 ? 30 : 180) * 60 * 1000;
// A refund Paystack has had this long without finishing it is shown to the admin as needing a person.
const REFUND_TOO_LONG_MS = 21 * 24 * 3600 * 1000;

// ---------------------------------------------------------------
// BANK LIST: lets the admin panel offer a searchable bank-NAME dropdown instead of making an admin
// type a numeric bank code from memory - Paystack is the source of truth for which codes are real, and
// an admin typing the wrong code for the right-sounding bank would silently look up (or release) the
// wrong account. Nigerian bank codes essentially never change, so this is cached for a full day.
// ---------------------------------------------------------------
let banksCache = { at: 0, list: [] };
async function getBanksList(force = false) {
  if (!force && banksCache.list.length && Date.now() - banksCache.at < 24 * 60 * 60_000) return banksCache.list;
  try {
    const all = [];
    let next = null;
    for (let page = 0; page < 10; page++) {   // safety cap - Paystack's Nigeria list has never needed more than 2-3 pages
      const qs = `country=nigeria&use_cursor=true&perPage=100` + (next ? `&next=${encodeURIComponent(next)}` : '');
      const r = await paystack('GET', `/bank?${qs}`);
      if (!r.ok) break;
      const data = Array.isArray(r.json.data) ? r.json.data : [];
      all.push(...data);
      next = (r.json.meta && r.json.meta.next) || null;
      if (!next) break;
    }
    if (all.length) {
      const seen = new Set();
      const list = [];
      for (const b of all) {
        if (!b || !b.code || !b.name || b.active === false || seen.has(b.code)) continue;
        seen.add(b.code);
        list.push({ name: b.name, code: b.code });
      }
      list.sort((a, b) => a.name.localeCompare(b.name));
      if (list.length) banksCache = { at: Date.now(), list };
    }
  } catch (e) { console.warn('bank list fetch failed, using last known list:', e.message); }
  return banksCache.list;
}

// Order timeline entry (read by FirestoreSyncHelper.fetchOrderTimelineDirectlyFromFirestore).
function timelineEntry(tx, orderId, o) {
  const id = crypto.randomUUID();
  tx.set(db.doc(`orders/${orderId}/timeline/${id}`), {
    id, orderId,
    status: o.status, escrowStatus: o.escrowStatus,
    title: o.title, description: o.description || '',
    timestamp: nowMs(),
    actorName: o.actorName || 'Salog Buyer Protection',
    actorRole: o.actorRole || 'ESCROW_VAULT',
    txHash: o.txHash || null, trackingNumber: null, carrier: null, note: null,
    isVerifiedCloud: true,
  });
}

// Builds one row for vendor_wallets/{sellerId}/ledger/{entryId} - the append-only, server-only record
// of every operation that has ever credited or debited a seller's wallet balance (escrow release,
// dispute release, a withdrawal's own debit, and a failed/reversed withdrawal's balance restoration -
// see firestore.rules, which denies this subcollection to every client, read or write, the same way it
// denies payout_secrets). Found incomplete - only escrow/dispute release ever wrote one - by a full
// financial-ledger audit; payout debits and restorations below now write one too.
// previousBalanceNgn must come from a tx.get() done BEFORE this same transaction's first write
// (Firestore requires every read before every write in one transaction) - every call site below already
// reads the wallet early enough for that; pass null only where no wallet was read at all, never a
// guess. amountNgn/previousBalanceNgn are this codebase's existing Naira-float fields (already always a
// whole number of kobo underneath - the escrow/delivery-fee math elsewhere in this file is already done
// in kobo; Ngn is just kobo/100 for display and for every other collection) - amountKobo/
// previousBalanceKobo/resultingBalanceKobo below are the one place this ledger itself stores a plain
// integer, per the ledger audit's own requirement to never use floating-point arithmetic for a
// financial amount. The entry's own Firestore document ID (not stored as a field here - the caller
// passes it to .doc(...) directly) is chosen per call site so a retried write is naturally idempotent:
// an order ID for escrow/dispute release (at most one of those two ever happens per order), or
// `${payoutId}_debit` / `${payoutId}_restore_failed` / `${payoutId}_restore_reversed` for a payout.
function walletLedgerEntry({ sellerId, type, direction, amountNgn, previousBalanceNgn = null, orderId = null, payoutId = null, providerReference = null, status = 'COMPLETED' }) {
  const toKobo = (n) => (n == null ? null : Math.round(n * 100));
  const amountKobo = toKobo(amountNgn);
  const previousBalanceKobo = toKobo(previousBalanceNgn);
  const resultingBalanceKobo = previousBalanceKobo == null ? null
    : (direction === 'CREDIT' ? previousBalanceKobo + amountKobo : previousBalanceKobo - amountKobo);
  return {
    sellerId, type, direction, amountKobo, previousBalanceKobo, resultingBalanceKobo,
    orderId, payoutId, providerReference, status, createdAt: nowMs(),
  };
}

// ---------------------------------------------------------------
// PUSH NOTIFICATIONS (Firebase Cloud Messaging). Best effort: a failed push must NEVER break an order or a payout.
// Data-only messages, so the app always builds the notification itself (foreground and background alike).
// ---------------------------------------------------------------
const tokenDocId = (token) => crypto.createHash('sha256').update(String(token)).digest('hex').slice(0, 40);
// Status -> the client's NotificationType string, used only for the history row written below (see
// GET /api/notifications/sync). Mirrors OrderRealtimeManager.kt's own when-block, kept here too so a
// synced history row gets the same bucket/icon a live push would have, without the client re-deriving
// it from a bare status string.
const ORDER_NOTIF_TYPE = { PAID_PENDING_ACCEPTANCE: 'ORDER_NEW', ACCEPTED: 'ORDER_ACCEPTED', SHIPPED: 'ORDER_SHIPPED', COMPLETED: 'ORDER_COMPLETED', CANCELLED: 'ORDER_CANCELLED', DISPUTED: 'ORDER_DISPUTED' };
async function notifyUser(uid, { title, body, orderId = '', status = '', orderNumber = '', productTitle = '', escrowStatus = '', extra = {} }) {
  try {
    if (!uid) return;
    // A copy for the in-app Notification Center, kept even when no device ends up getting the push below
    // (push paused, no token on file, token dead...). Without this the whole notification history lived
    // only in the phone's own local database, nothing kept on the server, so it was gone for good after a
    // reinstall, an app-data clear, or a new phone. GET /api/notifications/sync hands this back.
    const notifId = `n_${nowMs()}_${crypto.randomUUID().slice(0, 8)}`;
    const histType = (extra && extra.type === 'social') ? String(extra.kind || 'COMMENT') : (ORDER_NOTIF_TYPE[status] || 'ORDER_NEW');
    db.doc(`users/${uid}/notifications/${notifId}`).set({
      title: clip(title, 120), body: clip(body, 300), type: histType,
      // (a listing's notifications - WISHLIST, LISTING_REVIEW - point at the listing)
      relatedId: String(orderId || (extra && (extra.post_id || extra.productId)) || ''), ts: nowMs(),
    }).catch((e) => console.warn('notif history', e.message));
    if (await isPushPaused()) return;
    const snap = await db.collection('device_tokens').where('uid', '==', uid).limit(5).get();
    for (const d of snap.docs) {
      const token = d.data().token;
      try {
        await getMessaging().send({
          token,
          data: { notif_id: notifId, title: clip(title, 120), body: clip(body, 300), order_id: String(orderId), order_number: String(orderNumber || orderId),
            product_title: clip(productTitle, 120), status: String(status), escrow_status: String(escrowStatus), ...extra },
          android: { priority: 'high' },
        });
      } catch (e) {
        const code = (e && e.code) || '';
        if (code.includes('registration-token-not-registered') || code.includes('invalid-argument') || code.includes('invalid-registration-token')) {
          await d.ref.delete().catch(() => {});                       // dead device: forget it
        } else console.warn('push failed:', code || e.message);
      }
    }
  } catch (e) { console.warn('notifyUser', e.message); }
}
// A plain message for the notification list (not an order event): the app shows it and keeps it in Notifications.
const notifySocial = (uid, title, body, postId = '') => notifyUser(uid, { title, body, extra: { type: 'social', kind: 'INFO', post_id: String(postId || '') } });
const naira0 = (n) => '₦' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });

const app = express();
// A route that fails must still ANSWER. This Express (4) does not wait for an async handler: when
// something awaited in one throws outside a try block, Express never hears of it - nothing is sent,
// and the phone waits until its own timeout gives up. 45 routes had awaited calls outside any try
// (3 December 2026: among them both checkouts, accepting and shipping an order, the seller's payout,
// the chat notifications, the GIGL quotes). From here on every handler registered on `app` passes
// what it throws - at once or later - to routeErrorHandler at the bottom of this file, which answers
// 500 in the JSON the app reads. A handler that had already answered is left alone by it.
function answersWhenItFails(handler) {
  if (typeof handler !== 'function' || handler.length >= 4) return handler;   // not a handler, or an error handler: as it is
  return function (req, res, next) {
    try {
      const out = handler(req, res, next);
      if (out && typeof out.catch === 'function') out.catch(next);
    } catch (e) { next(e); }
  };
}
for (const method of ['get', 'post', 'put', 'delete', 'patch']) {
  const register = app[method].bind(app);
  // (app.get('trust proxy') with one argument reads a setting: nothing to wrap, and it must return the value)
  app[method] = (path, ...handlers) => (handlers.length ? register(path, ...handlers.map(answersWhenItFails)) : register(path));
}
app.set('trust proxy', 1);                   // Render sits behind a proxy
// THE ADDRESS IS READ THE PLAIN WAY: ?a=1&b=2 gives words (a list of words for a name given twice), never objects.
// Express 4's default way reads ?q[toString]=x as an object holding its own toString, which threw the moment a
// route turned it into words - a search, a username check, a list of orders answered 500 (23 December 2026).
// Nothing the apps or the admin pages send uses brackets in an address. (Must be set before the first app.use.)
app.set('query parser', 'simple');
app.use(blockBlockedIps);                     // admin-managed IP blocklist, refused before anything else runs (see definition below)
// Shrinks JSON replies over 1 KB (brotli, else gzip) when the app asks for it, so users spend less mobile data.
// Uses Node's built-in zlib (no extra package). Clients that do not send Accept-Encoding get the plain reply.
{
  const zlib = require('zlib');
  app.use((req, res, next) => {
    const ae = String(req.headers['accept-encoding'] || '');
    const enc = /\bbr\b/.test(ae) ? 'br' : /\bgzip\b/.test(ae) ? 'gzip' : null;
    if (!enc) return next();
    const origJson = res.json.bind(res);
    res.json = (obj) => {
      try {
        const body = Buffer.from(JSON.stringify(obj));
        if (body.length < 1024 || res.headersSent || res.getHeader('Content-Encoding')) return origJson(obj);
        const out = enc === 'br' ? zlib.brotliCompressSync(body, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }) : zlib.gzipSync(body, { level: 6 });
        res.setHeader('Content-Encoding', enc);
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return res.status(res.statusCode || 200).end(out);
      } catch (e) { return origJson(obj); }
    };
    next();
  });
}
app.disable('x-powered-by');
// Basic safety headers on every reply (the /admin page sets its own stricter set).
app.use((req, res, next) => {
  res.set({ 'X-Content-Type-Options': 'nosniff', 'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
    'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY', 'Cross-Origin-Resource-Policy': 'same-site' });
  next();
});

// Express 4 does not catch errors thrown inside async handlers: one Firestore hiccup used to crash
// the whole server (and could strand a payout half-way). Wrap every async handler automatically.
for (const m of ['get', 'post']) {
  const orig = app[m].bind(app);
  app[m] = (route, ...handlers) => handlers.length === 0 ? orig(route) : orig(route, ...handlers.map((h) =>
    (typeof h === 'function' && h.constructor.name === 'AsyncFunction')
      ? (req, res, next) => h(req, res, next).catch(next) : h));
}
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e && e.message));

app.get('/health', (req, res) => res.json({ ok: true }));

// ---------------------------------------------------------------
// What the webhook hands to the company's own shop. Filled in at the bottom of this file, where the
// shop is made (createStore); until then, and for anything that is not the shop's, both answer false.
// accountBlock / accountErase: what the shop has to say when an account is being deleted (the
// account is the same one in Salog and in Salog Store) - see POST /api/account/delete.
// knowsPayment / moneyBack: the shop's payments arrive in the SAME Paystack account as the
// marketplace's, so the marketplace's money pages (the reconciliation report, "money owed") ask the
// shop which of what they see is its own - see those two places.
const storeHooks = { shopPaths: async () => [], paid: async () => false, refund: async () => false, dispute: async () => false, accountBlock: async () => '', accountErase: async () => {}, accountKeep: async () => false, accountGone: async () => {},
  knowsPayment: async () => null, moneyBack: async () => ({ kobo: 0, count: 0 }),
  // webhook: set only when the shop has a Paystack account of its own (STORE_PAYSTACK_SECRET_KEY, at
  // the bottom of this file). Until then the address below answers 404, as if it were not there.
  webhook: null };

// WHATSAPP: THE MESSAGES PEOPLE SEND SALOG'S NUMBER TO PROVE THEIR OWN (25 December 2026; functions/phoneCheck.js).
// Off until the owner sets, on Render: WHATSAPP_NUMBER (Salog's WhatsApp number, the one people write to),
// WHATSAPP_APP_SECRET (the Meta app's secret, which signs every notice) and WHATSAPP_VERIFY_TOKEN (any long word of
// their own, typed into Meta's webhook settings as well); WHATSAPP_PHONE_NUMBER_ID too, to take only what is sent to
// that number. Salog never sends a WhatsApp message, so it needs no access token and pays for no message.
const WHATSAPP_NUMBER = String(process.env.WHATSAPP_NUMBER || '').replace(/\D/g, '');
const WHATSAPP_APP_SECRET = String(process.env.WHATSAPP_APP_SECRET || '').trim();
const WHATSAPP_VERIFY_TOKEN = String(process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
const WHATSAPP_PHONE_NUMBER_ID = String(process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
const whatsappOn = () => WHATSAPP_NUMBER.length >= 8 && WHATSAPP_APP_SECRET.length > 0;
const PHONE_CHECK_MS = 10 * 60 * 1000;                 // a code waits ten minutes for its message
const PHONE_LOGIN_FRESH_MS = 180 * 24 * 3600 * 1000;   // a number signs in only if proven within the last 180 days
app.post('/api/whatsapp/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  if (!whatsappOn()) return res.sendStatus(404);
  if (!phoneCheck.signedByMeta(req.body, req.get('x-hub-signature-256'), WHATSAPP_APP_SECRET)) return res.sendStatus(401);
  let payload;
  try { payload = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
  // answered at once whatever comes of it: Meta sends a notice again when it is not answered quickly, and a message
  // that proves nothing (no code, an old one, another number's) is simply passed over
  res.sendStatus(200);
  for (const m of phoneCheck.textsIn(payload)) {
    if (WHATSAPP_PHONE_NUMBER_ID && m.to && m.to !== WHATSAPP_PHONE_NUMBER_ID) continue;
    const code = phoneCheck.codeIn(m.text);
    if (!code || !m.from) continue;
    try { await onPhoneProofMessage(code, m.from); } catch (e) { console.error('whatsapp proof', e.message); }
  }
});

// A code arrived from WhatsApp number `from` (its digits). What it proves depends on what the code was made for.
async function onPhoneProofMessage(code, from) {
  const ref = db.doc(`phone_checks/${code}`);
  const c = (await ref.get()).data();
  if (!c || !(c.exp > nowMs()) || c.state !== 'waiting') return;
  // sent from another number than the one it was made for: proves nothing, and the app says so
  if (c.wa !== from) { await ref.update({ state: 'other_number', at: nowMs() }).catch(() => {}); return; }
  const e164 = '+' + from;
  if (c.kind === 'verify') {
    let lostBy = '';
    await db.runTransaction(async (tx) => {
      const cs = await tx.get(ref), check = cs.data();
      if (!check || check.state !== 'waiting') return;
      const pRef = db.doc(`users/${check.uid}/private/profile`), oRef = db.doc(`phone_owners/${e164}`);
      const [ps, os] = await Promise.all([tx.get(pRef), tx.get(oRef)]);
      // the number changed since the code was made: it is not the one on the account now
      if (phoneCheck.e164Of(mobileNumber((ps.data() || {}).phone)) !== e164) { tx.update(ref, { state: 'changed', at: nowMs() }); return; }
      const before = (os.data() || {}).uid || '';
      // ONE NUMBER, ONE ACCOUNT, as the big apps: proven here, it is no longer proven on the account that had it
      if (before && before !== check.uid) {
        lostBy = before;
        tx.set(db.doc(`users/${before}/private/profile`), { phoneVerified: false, phoneVerifiedAt: 0, phoneLostAt: nowMs() }, { merge: true });
      }
      tx.set(pRef, { phoneVerified: true, phoneVerifiedAt: nowMs(), phoneVerifiedBy: 'whatsapp' }, { merge: true });
      tx.set(oRef, { uid: check.uid, provenAt: nowMs(), at: nowMs() });
      tx.update(ref, { state: 'done', at: nowMs() });
    });
    if (lostBy) notifySocial(lostBy, 'Your phone number was confirmed on another account',
      'Another Salog account confirmed your phone number, so it is no longer confirmed on yours. If the number is still yours, confirm it again from Settings.');
    return;
  }
  if (c.kind === 'login') {
    const owner = (await db.doc(`phone_owners/${e164}`).get()).data() || {};
    let state = 'approved', uid = String(owner.uid || '');
    if (!uid) state = 'no_account';
    else if (!(owner.provenAt > nowMs() - PHONE_LOGIN_FRESH_MS)) state = 'stale';
    else {
      const u = await getAuth().getUser(uid).catch(() => null);
      if (!u) state = 'no_account';
      else if (u.disabled) state = 'blocked';
      else if (!u.emailVerified) state = 'email_unverified';
    }
    await ref.update(Object.assign({ state, at: nowMs() }, state === 'approved' ? { uid } : {}));
  }
}

// THE SHOP'S OWN PAYSTACK ACCOUNT'S NOTICES. Registered HERE, before express.json, for the same reason
// as the marketplace's just below: the signature is of the bytes exactly as they arrived, so the body
// must reach the check unparsed. The shop itself (store.webhook) checks the signature against the
// shop's own key and acts only on what is the shop's.
app.post('/api/paystack/store-webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  if (!storeHooks.webhook) return res.sendStatus(404);
  try { res.sendStatus(await storeHooks.webhook(req.body, req.get('x-paystack-signature') || '')); }
  catch (e) { console.error('store webhook', e.message); res.sendStatus(500); }
});

// 1. PAYSTACK WEBHOOK (RAW body, registered BEFORE express.json, NOT rate limited)
// ---------------------------------------------------------------
app.post('/api/paystack/webhook', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const sig = req.get('x-paystack-signature') || '';
  const { secretKey } = await getPaystackKeys();
  // The signature below proves an event came from Paystack only because nobody else knows the secret
  // key. With an empty key it would be an HMAC keyed with the empty string - which anyone can work
  // out, so anyone could "confirm" a payment, a transfer or a refund. This server does not start at
  // all without PAYSTACK_SECRET_KEY (see the top of this file), so that cannot happen today; this
  // line is a second lock on the same door, so that the check never depends on that one alone.
  if (!secretKey) { console.error('paystack webhook refused: PAYSTACK_SECRET_KEY is not set on this server'); return res.sendStatus(503); }
  // An empty request has no bytes (Express leaves {} in their place): nothing to check, and nothing to act on.
  // It used to reach the signature check below as an object, which threw - answered 500, as if this server had failed.
  if (!Buffer.isBuffer(req.body)) return res.sendStatus(400);
  const expected = crypto.createHmac('sha512', secretKey).update(req.body).digest('hex');
  const a = Buffer.from(sig, 'utf8'), b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.sendStatus(401);

  let event;
  try { event = JSON.parse(req.body.toString('utf8')); } catch { return res.sendStatus(400); }
  try {
    // A payment or a refund of the company's own shop (reference "STO-...", functions/store.js) is the
    // shop's to deal with; storeHooks answers false for anything that is not one, which then goes on
    // to the marketplace's handlers exactly as before.
    if (event.event === 'charge.success') { if (!(await storeHooks.paid(event.data))) await onChargeSuccess(event.data); }
    else if (event.event === 'transfer.success') await onTransferDone(event.data, true);
    else if (['transfer.failed', 'transfer.reversed'].includes(event.event)) await onTransferDone(event.data, false, event.event);
    else if (event.event === 'refund.processed') { if (!(await storeHooks.refund(event.data))) await onRefund(event.data, true); }
    else if (event.event === 'refund.failed') { if (!(await storeHooks.refund(event.data))) await onRefund(event.data, false); }
    // a bank's dispute of a payment to the shop ("STO-...") is the shop's too: it marks the order, keeps money from going
    // back while it is open, and lists it (until 17 December 2026 it was filed with the marketplace's as "no order of ours")
    else if (String(event.event).indexOf('charge.dispute.') === 0) { if (!(await storeHooks.dispute(event.event, event.data))) await onPaystackDispute(event.event, event.data); }
    res.sendStatus(200);
  } catch (e) {
    console.error('webhook error', event.event, e);
    res.sendStatus(500);                     // Paystack retries on non-200; handlers are idempotent
  }
});

// A buyer has gone to their own bank about a payment (a chargeback) and Paystack is telling us:
// charge.dispute.create when it is opened, .remind while it waits for an answer, .resolve when it is
// closed. These events used to be dropped unread, so the only place a chargeback could be seen was
// the Paystack dashboard - and one that is not answered there in time is lost by default, after the
// seller may already have been paid for that order.
// Nothing is decided here and no money moves: the dispute is written down (paystack_disputes/{id},
// which no app can read), counted on the admin's home page, and the order it belongs to - if it is
// one of ours - is marked, so whoever looks at that order sees it. The answer itself (accept, or send
// evidence) is given in the Paystack dashboard, by a person.
// Paystack's page listing these events gives no sample of their contents, so every field is read
// defensively and a missing one is simply left empty.
async function onPaystackDispute(eventName, data) {
  const d = data || {};
  const plain = (s) => typeof s === 'string' && /^[A-Za-z0-9_\-:.]{1,200}$/.test(s);
  const id = d.id === undefined || d.id === null ? '' : String(d.id);
  const txRef = String((d.transaction && d.transaction.reference) || d.transaction_reference || '');
  const docId = plain(id) ? `d_${id}` : plain(txRef) ? `tx_${txRef}` : '';
  if (!docId) { console.error('paystack dispute event with nothing to file it under:', eventName); return; }
  const open = eventName !== 'charge.dispute.resolve';
  const oRef = plain(txRef) ? db.doc(`orders/${txRef}`) : null;
  const oSnap = oRef ? await oRef.get() : null;
  const o = oSnap && oSnap.exists ? oSnap.data() : null;
  const dRef = db.doc(`paystack_disputes/${docId}`);
  const seen = await dRef.get();
  const t = nowMs();
  await dRef.set({
    disputeId: id, transactionReference: txRef, lastEvent: clip(eventName, 60), open,
    status: clip(d.status, 60), category: clip(d.category, 60), resolution: clip(d.resolution, 80),
    amountKobo: Number(d.refund_amount) || Number(d.transaction && d.transaction.amount) || 0,
    currency: clip(d.currency || (d.transaction && d.transaction.currency), 8),
    dueAt: clip(d.dueAt || d.due_at, 40),
    orderId: o ? txRef : '', sellerId: o ? (o.sellerId || '') : '', buyerId: o ? (o.buyerId || '') : '',
    orderStatusThen: o ? (o.status || '') : '', escrowStatusThen: o ? (o.escrowStatus || '') : '',
    firstSeenAt: seen.exists && seen.data().firstSeenAt ? seen.data().firstSeenAt : t, updatedAt: t,
  }, { merge: true });
  if (o) await oRef.update({ paystackDisputeOpen: open, paystackDisputeAt: t });
  console.error(`PAYSTACK DISPUTE ${eventName}: transaction ${txRef || '(unknown)'}${o ? ', order ' + txRef + ' (' + o.status + '/' + o.escrowStatus + ')' : ', no order of ours'} - answer it in the Paystack dashboard${d.dueAt || d.due_at ? ' before ' + (d.dueAt || d.due_at) : ''}`);
}

// Human-readable reason a checkout was refunded instead of becoming an order, and the item/order name to
// show for it - shared by the immediate refund attempt (onChargeSuccess) and the reconciler's delayed
// retry (reconcileCheckouts), so the buyer sees identical wording regardless of which one actually
// completes the refund with Paystack.
const REFUND_REASON_TEXT = {
  product_unavailable: 'the item is no longer available',
  offer_already_used: 'that agreed price was already used for another order',
  amount_mismatch: 'the amount received did not match',
  checkout_too_old: 'the checkout session took too long and expired',
  out_of_stock: 'the item sold out just before your payment was confirmed',
};
const refundReasonText = (reason) => REFUND_REASON_TEXT[reason] || 'it could not be completed';
const checkoutTitleFor = (c) => c.isCart
  ? (Array.isArray(c.items) && c.items.length === 1 ? (c.items[0].productTitle || 'your order') : (Array.isArray(c.items) ? c.items.length + ' items' : 'your order'))
  : (c.productTitle || 'your order');

async function onChargeSuccess(data) {
  if (String(data.reference || '').startsWith('VER-')) return onVerificationPaid(data);   // a blue-tick payment, not an order
  const holdMs = (await getSettings()).checkoutHoldHours * 3600 * 1000;
  const ref = data.reference;
  const checkoutRef = db.doc(`pending_checkouts/${ref}`);
  let refundNeeded = false, paidInfo = null, refundReference = '';
  // The name this payment's refund will go by at Paystack, should it turn out to need one. Decided
  // here, before the transaction, and stored BY the transaction in the same write that marks the
  // checkout REFUND_NEEDED (needRefund() below) - so the name is on record before Paystack is ever
  // asked, and whatever happens to this server next, reconcileCheckouts() asks again under the SAME
  // name. Paystack creates one refund per name and answers 409 to a second request for it.
  const newRefundReference = `ckoutrefund_${ref}_${crypto.randomBytes(8).toString('hex')}`;

  await db.runTransaction(async (tx) => {
    // Firestore can run this function more than once if it retries on contention (two buyers hitting the
    // same product's stock at once, exactly what the stock check below guards against) before one attempt
    // finally commits - every closure variable it sets must be reset here, or a flag set by an earlier,
    // abandoned attempt could leak into the attempt that actually commits.
    paidInfo = null; refundNeeded = false; refundReference = '';
    const cSnap = await tx.get(checkoutRef);
    if (!cSnap.exists) return;                       // not our checkout
    const c = cSnap.data();
    // Every branch below that gives the money back instead of making an order goes through here.
    const needRefund = (reason, extra) => {
      refundReference = c.refundReference || newRefundReference;
      tx.update(checkoutRef, Object.assign({ status: 'REFUND_NEEDED', refundTriedAt: nowMs(), reason, refundReference, refundAttempts: 1 }, extra || {}));
      refundNeeded = true;
    };
    // Paid after we had stopped waiting for it (reconcileCheckouts() marks a checkout EXPIRED after 48
    // hours unpaid). There is no order to make any more, and the money is not ours to keep: give it back.
    // This used to fall into the "already processed" line just below, which did nothing at all.
    if (c.status === 'EXPIRED') { needRefund('checkout_too_old', { paidKobo: data.amount || 0 }); return; }
    if (c.status !== 'INITIATED') return;            // idempotent: already processed

    // Amount + currency MUST match what the SERVER computed at initialize
    // (this cannot normally happen: the amount is locked at initialize). If it does, give the money back.
    if (data.currency !== 'NGN' || data.amount !== c.totalKobo) {
      needRefund('amount_mismatch', { paidKobo: data.amount || 0 });
      return;
    }
    // A checkout is a price promise for a short time only: money arriving much later (an old payment link) is given back,
    // so an old list price or an old agreed price can never be used for a new purchase.
    const paidAtMs = (data.paid_at && Date.parse(data.paid_at)) || nowMs();
    if (paidAtMs - (c.createdAt || 0) > holdMs) {
      needRefund('checkout_too_old');
      return;
    }
    if (c.isCart) {
      // --- A page-shop cart: several products from the SAME seller, paid for in one Paystack charge, become
      // ONE order (so the seller sees and accepts the whole purchase at once, exactly like a real shop till). ---
      const items = Array.isArray(c.items) ? c.items : [];
      // Two DIFFERENT variants of the SAME product are legitimately two separate lines (see
      // cart-initialize's dedup key), so this reads/updates each product doc ONCE no matter how
      // many of its variant-lines are in the cart - a plain per-line tx.update would have the last
      // line's write silently overwrite the earlier one's, losing that stock decrement.
      const productIds = [...new Set(items.map((l) => l.productId))];
      const pRefs = {}; productIds.forEach((id) => { pRefs[id] = db.doc(`products/${id}`); });
      const pSnaps = {};
      await Promise.all(productIds.map(async (id) => { pSnaps[id] = await tx.get(pRefs[id]); }));
      const offerRefs = items.map((l) => (l.offerPath ? db.doc(l.offerPath) : null));
      const offerSnaps = await Promise.all(offerRefs.map((r) => (r ? tx.get(r) : null)));
      const offerOnce = new Set();
      for (let i = 0; i < items.length; i++) {
        const l = items[i], pSnap = pSnaps[l.productId];
        if (!pSnap.exists || listingOffSale(pSnap.data())) { needRefund('product_unavailable'); return; }
        if (offerSnaps[i] && offerSnaps[i].exists && offerSnaps[i].data().offerUsed === true) { needRefund('offer_already_used'); return; }
        // one agreed price on two lines of one checkout (see cart-initialize): it is for one item only
        if (l.offerPath && offerOnce.has(l.offerPath)) { needRefund('offer_already_used'); return; }
        if (l.offerPath) offerOnce.add(l.offerPath);
        const avail = stockFor(pSnap.data(), l.variant || '');
        if (avail !== null && avail < l.quantity) { needRefund('out_of_stock'); return; }
      }
      const t = nowMs();
      const channel = String(data.channel || 'card').toLowerCase();
      const itemsOut = [];
      // Working copies, mutated line-by-line so a product with several variant-lines accumulates
      // ALL of its decrements before the single tx.update at the end.
      const working = {}; productIds.forEach((id) => { working[id] = { ...pSnaps[id].data() }; });
      const soldDelta = {};
      items.forEach((l, i) => {
        const upd = stockDeltaUpdate(working[l.productId], l.variant || '', -l.quantity);
        Object.assign(working[l.productId], upd);
        soldDelta[l.productId] = (soldDelta[l.productId] || 0) + l.quantity;
        if (offerRefs[i]) tx.update(offerRefs[i], { offerUsed: true, usedByOrder: ref });
        itemsOut.push({
          productId: l.productId, productTitle: l.productTitle, productImage: l.productImage, quantity: l.quantity, variant: l.variant || '',
          unitPriceNgn: l.unitPriceKobo / 100, subtotalNgn: l.subtotalKobo / 100,
          deliveryFeeNgn: l.deliveryKobo / 100, escrowFeeNgn: l.escrowKobo / 100, totalNgn: l.totalKobo / 100,
          offerPath: l.offerPath || null,
          // (a cart that pays one delivery: this line's own fee - see cart-initialize)
          ...(typeof l.ownDeliveryKobo === 'number' ? { ownDeliveryFeeNgn: l.ownDeliveryKobo / 100 } : {}),
        });
      });
      productIds.forEach((id) => {
        const orig = pSnaps[id].data(), upd = {};
        if (working[id].stock !== orig.stock) upd.stock = working[id].stock;
        if (working[id].variantsJson !== orig.variantsJson) upd.variantsJson = working[id].variantsJson;
        // activeOrderCount: see firestore.rules' /products delete rule - raised the moment an order
        // is created, lowered by restoreOrderStock/releaseActiveOrderCount once it stops being active.
        tx.update(pRefs[id], { ...upd, soldCount: FieldValue.increment(soldDelta[id]), activeOrderCount: FieldValue.increment(soldDelta[id]) });
      });
      const first = items[0];
      const multiTitle = items.length === 1 ? first.productTitle
        : `${items.length} items from ${first.isPageShop ? (first.pageName || first.sellerName) : first.sellerName}`;
      tx.set(db.doc(`orders/${ref}`), {
        id: ref, orderNumber: ref,
        buyerId: c.buyerId, buyerName: c.buyerName, buyerEmail: c.buyerEmail, buyerPhone: c.buyerPhone,
        sellerId: first.sellerId, sellerName: first.sellerName,
        isPageShop: first.isPageShop, pageId: first.pageId, pageName: first.pageName,
        productId: first.productId, productTitle: multiTitle, productImage: first.productImage,
        quantity: items.reduce((s, l) => s + l.quantity, 0),
        unitPriceNgn: first.unitPriceKobo / 100,
        subtotalNgn: c.subtotalKobo / 100,
        deliveryFeeNgn: c.deliveryKobo / 100,
        escrowFeeNgn: c.escrowKobo / 100,
        totalNgn: c.totalKobo / 100,
        itemsJson: JSON.stringify(itemsOut),
        deliveryAddress: c.deliveryAddress, deliveryState: c.deliveryState || '',
        // Snapshotted from pending_checkouts (set at cart-initialize, see quoteGiglDelivery's own
        // comment there) so the real shipment-creation call (Task D, sellerShipOrder's new server
        // endpoint) can read everything it needs straight off the order itself later - by then
        // pending_checkouts is long marked PROCESSED and is not meant to be read again. Must
        // replay the exact same giglVehicleType/giglPickUpOptions this quote used, or GIGL's real
        // capture price will not match (see giglQuoteDeliveryPrice's own comment in gigl.js).
        shipViaGigLogistics: c.shipViaGigLogistics === true,
        buyerGiglStationId: c.buyerGiglStationId || '', buyerGiglStationName: c.buyerGiglStationName || '', buyerGiglStateName: c.buyerGiglStateName || '',
        buyerGiglPickupMode: c.buyerGiglPickupMode || 'BRANCH',
        sellerGiglPickupMode: c.sellerGiglPickupMode || 'BRANCH', sellerGiglStationId: c.sellerGiglStationId || '', sellerGiglStationName: c.sellerGiglStationName || '', sellerGiglStateName: c.sellerGiglStateName || '',
        sellerGiglHomeAddressJson: c.sellerGiglHomeAddressJson || '',
        giglVehicleType: c.giglVehicleType ?? null, giglPickUpOptions: c.giglPickUpOptions ?? null,
        giglTotalWeightKg: c.giglTotalWeightKg || 0,
        // Same snapshot-and-replay reasoning, for a seller's optional chosen box size (see
        // useBoxDims in cart-initialize) - null for every order that didn't use one, exactly like
        // every GIGL field above when its mode doesn't apply.
        giglPackageLengthCm: c.giglPackageLengthCm ?? null, giglPackageHeightCm: c.giglPackageHeightCm ?? null, giglPackageWidthCm: c.giglPackageWidthCm ?? null,
        paystackReference: ref,
        paymentMethod: channel === 'card' ? 'CARD' : 'BANK_TRANSFER',
        status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED',
        trackingNumber: '', carrier: '', createdAt: t, updatedAt: t,
      });
      timelineEntry(tx, ref, {
        status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED',
        title: 'Payment received',
        description: `Funds for ${items.length} item${items.length === 1 ? '' : 's'} are protected by Salog Buyer Protection until delivery is confirmed.`,
        actorName: 'Paystack', actorRole: 'PAYMENT_GATEWAY', txHash: ref,
      });
      tx.update(checkoutRef, { status: 'PROCESSED', processedAt: t });
      paidInfo = { isCart: true, sellerId: first.sellerId, buyerId: c.buyerId, title: multiTitle, total: c.totalKobo / 100, items: itemsOut, deliveryState: c.deliveryState || '' };
      return;
    }

    const pRef = db.doc(`products/${c.productId}`);
    const pSnap = await tx.get(pRef);
    // Product deleted or switched off between "initialize" and "paid": nothing to sell, so refund at once.
    if (!pSnap.exists || listingOffSale(pSnap.data())) {
      needRefund('product_unavailable');
      return;
    }
    let offerRef = null;
    if (c.offerPath) {
      offerRef = db.doc(c.offerPath);
      const oSnap = await tx.get(offerRef);
      if (oSnap.exists && oSnap.data().offerUsed === true) {   // the same offer was already used for another order
        needRefund('offer_already_used');
        return;
      }
    }
    const avail = stockFor(pSnap.data(), c.variant || '');
    if (avail !== null && avail < c.quantity) {
      needRefund('out_of_stock');
      return;
    }
    const stockUpd = stockDeltaUpdate(pSnap.data(), c.variant || '', -c.quantity);
    if (Object.keys(stockUpd).length) tx.update(pRef, { ...stockUpd, soldCount: FieldValue.increment(c.quantity) });
    // activeOrderCount: see firestore.rules' /products delete rule - unconditional (unlike soldCount
    // just above), since an order is just as active whether or not this product tracks stock.
    tx.update(pRef, { activeOrderCount: FieldValue.increment(c.quantity) });

    const t = nowMs();
    const channel = String(data.channel || 'card').toLowerCase();
    tx.set(db.doc(`orders/${ref}`), {
      id: ref, orderNumber: ref,
      buyerId: c.buyerId, buyerName: c.buyerName, buyerEmail: c.buyerEmail, buyerPhone: c.buyerPhone,
      sellerId: c.sellerId, sellerName: c.sellerName,
      isPageShop: c.isPageShop, pageId: c.pageId, pageName: c.pageName,
      productId: c.productId, productTitle: c.productTitle, productImage: c.productImage,
      quantity: c.quantity, variant: c.variant || '',
      unitPriceNgn: c.unitPriceKobo / 100,
      subtotalNgn: c.subtotalKobo / 100,
      deliveryFeeNgn: c.deliveryKobo / 100,
      escrowFeeNgn: c.escrowKobo / 100,
      totalNgn: c.totalKobo / 100,
      deliveryAddress: c.deliveryAddress,
      deliveryState: c.deliveryState || '',
      // Same snapshot, same reason, as the cart branch above (see its comment) - Task D's real
      // shipment-creation endpoint reads these straight off the order, not pending_checkouts.
      shipViaGigLogistics: c.shipViaGigLogistics === true,
      buyerGiglStationId: c.buyerGiglStationId || '', buyerGiglStationName: c.buyerGiglStationName || '', buyerGiglStateName: c.buyerGiglStateName || '',
      buyerGiglPickupMode: c.buyerGiglPickupMode || 'BRANCH',
      sellerGiglPickupMode: c.sellerGiglPickupMode || 'BRANCH', sellerGiglStationId: c.sellerGiglStationId || '', sellerGiglStationName: c.sellerGiglStationName || '', sellerGiglStateName: c.sellerGiglStateName || '',
      sellerGiglHomeAddressJson: c.sellerGiglHomeAddressJson || '',
      giglVehicleType: c.giglVehicleType ?? null, giglPickUpOptions: c.giglPickUpOptions ?? null,
      giglTotalWeightKg: c.giglTotalWeightKg || 0,
      // Same snapshot-and-replay reasoning, for a seller's optional chosen box size (see
      // useBoxDims in /api/orders/initialize) - null for every order that didn't use one, exactly
      // like every GIGL field above when its mode doesn't apply.
      giglPackageLengthCm: c.giglPackageLengthCm ?? null, giglPackageHeightCm: c.giglPackageHeightCm ?? null, giglPackageWidthCm: c.giglPackageWidthCm ?? null,
      paystackReference: ref,
      paymentMethod: channel === 'card' ? 'CARD' : 'BANK_TRANSFER',
      status: 'PAID_PENDING_ACCEPTANCE',
      escrowStatus: 'LOCKED',
      trackingNumber: '', carrier: '',
      createdAt: t, updatedAt: t,
    });
    timelineEntry(tx, ref, {
      status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED',
      title: 'Payment received', description: 'Funds are protected by Salog Buyer Protection until delivery is confirmed.',
      actorName: 'Paystack', actorRole: 'PAYMENT_GATEWAY', txHash: ref,
    });
    if (offerRef) tx.update(offerRef, { offerUsed: true, usedByOrder: ref });
    tx.update(checkoutRef, { status: 'PROCESSED', processedAt: t });
    paidInfo = { sellerId: c.sellerId, buyerId: c.buyerId, title: c.productTitle, total: c.totalKobo / 100, productId: c.productId, offerPath: c.offerPath || null, deliveryState: c.deliveryState || '' };
  });

  const closeDealChat = async (buyerId, sellerId, productId, offerPath) => {
    try {
      const pair = [buyerId, sellerId].sort();
      const dealId = `deal_${pair[0]}_${pair[1]}_${productId}`;
      const convIds = new Set([dealId]);
      if (offerPath) convIds.add(String(offerPath).split('/')[1]);
      for (const cid of convIds) {
        if (!cid) continue;
        const accepted = await db.collection(`conversations/${cid}/messages`).where('offerStatus', '==', 'ACCEPTED').limit(100).get();
        const batch = db.batch(); let n = 0;
        accepted.forEach((d) => { if (d.data().offerUsed !== true) { batch.update(d.ref, { offerUsed: true, usedByOrder: offerPath ? 'purchase' : 'purchase_list_price' }); n++; } });
        if (n) await batch.commit();
      }
      // Only the per-product chat is closed (the shared chat between two people must stay a normal chat)
      await db.doc(`conversations/${dealId}`).update({ negotiationStatus: 'CLOSED', negotiatedPricePi: null, closedReason: 'purchased', closedAt: nowMs() });
    } catch (_) { /* no deal chat for this purchase */ }
  };
  const purchaseSignal = async (buyerId, sellerId, productId, deliveryState) => {
    try { const known = productFacts(productId), p = known || (await db.doc(`products/${productId}`).get()).data() || {};
      const before = await applySignals(buyerId, [{ type: 'PURCHASE', targetType: 'PRODUCT', targetId: productId, category: p.category || '', authorId: sellerId, tags: [], valueMs: 0, state: deliveryState || '' }]);
      await noteBoughtTogether(productId, before); } catch (_) {}
  };

  if (paidInfo && paidInfo.isCart) {
    for (const it of paidInfo.items) {
      closeDealChat(paidInfo.buyerId, paidInfo.sellerId, it.productId, it.offerPath);
      purchaseSignal(paidInfo.buyerId, it.sellerId || paidInfo.sellerId, it.productId, paidInfo.deliveryState);
    }
    const n = paidInfo.items.length;
    const sellerBody = n === 1
      ? `${paidInfo.title} was paid (${naira0(paidInfo.total)}). Accept it within the time limit or the buyer is refunded.`
      : `${n} items were paid (${naira0(paidInfo.total)}). Review them and accept within the time limit, or the buyer is refunded.`;
    notifyUser(paidInfo.sellerId, { title: 'New paid order', body: sellerBody, orderId: ref, status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED', productTitle: paidInfo.title });
    notifyUser(paidInfo.buyerId, { title: 'Payment received', body: `Your payment for ${n} item${n === 1 ? '' : 's'} is protected by Salog Buyer Protection until you confirm delivery.`, orderId: ref, status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED', productTitle: paidInfo.title });
  } else if (paidInfo) {
    closeDealChat(paidInfo.buyerId, paidInfo.sellerId, paidInfo.productId, paidInfo.offerPath);
    purchaseSignal(paidInfo.buyerId, paidInfo.sellerId, paidInfo.productId, paidInfo.deliveryState);
    notifyUser(paidInfo.sellerId, { title: 'New paid order', body: `${paidInfo.title} was paid (${naira0(paidInfo.total)}). Accept it within the time limit or the buyer is refunded.`, orderId: ref, status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED', productTitle: paidInfo.title });
    notifyUser(paidInfo.buyerId, { title: 'Payment received', body: `Your payment for ${paidInfo.title} is protected by Salog Buyer Protection until you confirm delivery.`, orderId: ref, status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED', productTitle: paidInfo.title });
  }

  if (refundNeeded) {
    // The buyer paid but no order will ever appear for this reference (see the branches above): ask
    // Paystack to send the money back now, under the name the transaction above just put on record.
    // This block used to read that name off `c`, a variable that exists only INSIDE the transaction
    // callback - so it threw ("c is not defined") before Paystack was ever asked, on every payment
    // that needed a refund: no request, no word to the buyer, a 500 to Paystack, and the refund left
    // to reconcileCheckouts() ten or more minutes later. No test had ever run this block.
    // settleCheckoutRefund() records what Paystack answered and tells the buyer, once, as soon as
    // Paystack has the refund - checkout-status (GET /api/orders/checkout-status) is the other half
    // of that, for an app still sitting on the checkout screen.
    const state = await askForRefund({ transaction: ref, reference: refundReference });
    await settleCheckoutRefund(ref, refundReference, state);
  }
}

// Asks Paystack for one refund under one reference and returns what became of it, in Paystack's own
// word - 'processed', 'failed', 'pending', 'processing' or 'needs-attention' - or '' when there is no
// answer about this reference at all (the request was refused outright, or never got through). A 409
// means the reference is already in use at Paystack, so the refund it names is looked up rather than
// guessed at: 409 only ever says that THIS call created nothing new.
// `call` is which Paystack account is asked: the marketplace's unless the caller says otherwise (the
// company's own shop, when it has an account of its own, passes its own - see the bottom of this file).
async function askForRefund(body, call = paystack) {
  const r = await call('POST', '/refund', body);
  if (!r.ok && r.httpStatus === 409) return refundRowState(await verifyRefundByReference(body.reference, call));
  return refundStateOf(r);
}

// Writes down what Paystack said about the refund of a payment that never became an order
// (pending_checkouts/{id}), and tells the buyer - once, the first time Paystack actually has the
// refund, whether it is still on its way or already complete. `state` is askForRefund()'s answer, or
// the status verifyRefundByReference() found. In a transaction, and only if the checkout is still
// waiting on THIS reference: the answer took a network call to get, and by now the checkout may have
// been settled by someone else or moved on to a fresh reference after this one failed.
//   processed       -> REFUNDED
//   failed          -> this reference is dead; the next attempt asks again under a new one
//   pending / processing / needs-attention -> Paystack has it: from here on it is only looked at
//   ''              -> no answer; left as it is and tried again later
// The status stays REFUND_FAILED while a refund is on its way: that is the name the apps already in
// people's hands understand as "your money is being refunded".
async function settleCheckoutRefund(checkoutId, reference, state) {
  const cRef = db.doc(`pending_checkouts/${checkoutId}`);
  let tell = null;
  await db.runTransaction(async (tx) => {
    tell = null;
    const snap = await tx.get(cRef);
    const c = snap.exists ? snap.data() : null;
    if (!c || !['REFUND_NEEDED', 'REFUND_FAILED', 'REFUND_GAVE_UP'].includes(c.status) || c.refundReference !== reference) return;
    const t = nowMs();
    const inFlight = REFUND_STATES_IN_FLIGHT.includes(state);
    const upd = { refundCheckedAt: t };
    if (state === 'processed') Object.assign(upd, { status: 'REFUNDED', refundedAt: t, refundState: state, refundInFlight: false, refundReferenceFailed: false, refundNeedsAttention: false });
    else if (state === 'failed') Object.assign(upd, { status: c.status === 'REFUND_GAVE_UP' ? 'REFUND_GAVE_UP' : 'REFUND_FAILED', refundState: state, refundInFlight: false, refundReferenceFailed: true });
    else if (inFlight) {
      const since = c.refundInFlightSince || t;
      Object.assign(upd, { status: 'REFUND_FAILED', refundState: state, refundInFlight: true, refundInFlightSince: since, refundReferenceFailed: false,
        // Paystack is waiting for a person (it needs the customer's bank details), or has had this far too long.
        refundNeedsAttention: state === 'needs-attention' || t - since > REFUND_TOO_LONG_MS });
    } else if (c.status === 'REFUND_NEEDED') upd.status = 'REFUND_FAILED';   // asked, no answer yet
    if ((state === 'processed' || inFlight) && c.refundNotified !== true && c.buyerId) {
      upd.refundNotified = true;
      tell = { buyerId: c.buyerId, title: checkoutTitleFor(c), kobo: c.paidKobo > 0 ? c.paidKobo : (c.totalKobo || 0), reason: c.reason };
    }
    tx.update(cRef, upd);
  });
  if (tell) {
    notifyUser(tell.buyerId, { title: 'Order could not be placed - your money is being returned', body: `Your payment for ${tell.title} (${naira0(tell.kobo / 100)}) is being refunded because ${refundReasonText(tell.reason)}. Do not pay again for this order; the money returns to your card/account within a few days.` });
  }
}

// One withdrawal INTENT (same seller, same bank destination, same amount - see payout_intents in
// /api/payouts/instant-transfer below) must only ever tie up one Paystack transfer. The lock is
// released the instant the real outcome is known - in the SAME transaction that settles it, never on
// a timer - so a genuinely new withdrawal with the same bank+amount is free to proceed the moment the
// previous one is actually done, while one that is still truly in flight stays locked for exactly as
// long as that takes, however long that is. Both call sites below (this function, which reads a STORED
// payout_requests doc, and the instant-transfer route, which reads the live request body) must derive
// the exact same key from the same four facts, so this is the one shared place that defines it.
const payoutIntentKey = (uid, bankCode, accountNumber, amountNgn) => `${uid}_${bankCode}_${accountNumber}_${Math.round(amountNgn * 100)}`;

// Paystack transfer-verify statuses that mean "this transfer will never succeed" - confirmed against
// Paystack's own docs (https://paystack.com/docs/transfers/how-transfers-work/): abandoned (the OTP was
// never entered within 30 minutes), blocked and rejected (Paystack's own Transfer Approval feature, when
// an account has it turned on, timed out or declined the transfer before it was ever sent) sit alongside
// the already-handled failed/reversed as the full set of conclusive failures. None of the three new ones
// has a documented webhook event, so they can only ever be discovered here, by asking the verify
// endpoint - never by a webhook. pending/otp/received (and anything else Paystack might add later) are
// deliberately left out of this list: they are still in progress, so onTransferDone must never be called
// for them - the payout simply stays PROCESSING until a later poll finds a conclusive answer.
const TERMINAL_TRANSFER_FAILURES = ['failed', 'reversed', 'abandoned', 'blocked', 'rejected'];

// A human-readable reason for each terminal failure, kept in the payout's own adminNote - without this,
// onTransferDone's generic text below ("Transfer failed; balance restored") was the ONLY explanation
// ever on file, so an admin looking at a stuck payout afterwards had no way to tell "the bank rejected
// it" apart from "the OTP was never entered" apart from "Paystack's own approval gate blocked it". Keyed
// by the exact eventName onTransferDone already receives from every caller below.
const FAILURE_NOTES = {
  'transfer.abandoned': 'Transfer abandoned - the OTP was never entered within 30 minutes; balance restored',
  'transfer.blocked': 'Transfer blocked by Paystack before it was sent; balance restored',
  'transfer.rejected': 'Transfer rejected by Paystack before it was sent; balance restored',
};

async function onTransferDone(data, success, eventName = '') {
  const payoutRef = db.doc(`payout_requests/${data.reference}`);
  // Reset on every attempt - runTransaction can retry its callback on contention, and only the
  // attempt that actually commits should ever lead to a notification below.
  let outcome = null;
  await db.runTransaction(async (tx) => {
    outcome = null;
    const snap = await tx.get(payoutRef);
    if (!snap.exists) return;
    const p = snap.data();
    const intentRef = db.doc(`payout_intents/${payoutIntentKey(p.vendorId, p.bankCode, p.accountNumber, p.amountNgn)}`);
    // The OTP transfer_code, if this payout ever needed one, lives only in payout_secrets/{reference}
    // (see the otp branch of /api/payouts/instant-transfer and the finalize-otp route) - once a payout
    // leaves PROCESSING for good, in any of the three ways below, that code can never be needed again,
    // so it is deleted right alongside the other per-attempt state (payout_intents). A payout that never
    // needed an OTP simply has no such document, and tx.delete() on one that doesn't exist is a no-op.
    const secretRef = db.doc(`payout_secrets/${data.reference}`);
    // Bank sent the money back AFTER we showed "PAID": Paystack returns it to our balance, so the seller gets it back once.
    if (!success && p.status === 'PAID' && eventName === 'transfer.reversed') {
      // Wallet read added here, before this branch's own balance write below, so the ledger entry can
      // record previousBalanceNgn - a full financial-ledger audit found this branch changed the wallet
      // with no ledger record at all. onTransferDone had no read before any of its branches previously;
      // this is the first one, and it is safe because only one of this function's branches ever runs per
      // transaction attempt (no write in any OTHER branch happens first).
      const wRef = db.doc(`vendor_wallets/${p.vendorId}`);
      const wSnap = await tx.get(wRef);
      const previousBalanceNgn = (wSnap.exists && wSnap.data().availableBalance) || 0;
      tx.update(payoutRef, { status: 'REVERSED', processedAt: nowMs(), adminNote: 'Transfer reversed by the bank; balance restored' });
      tx.set(wRef,
        { availableBalance: FieldValue.increment(p.amountNgn), updatedAt: nowMs() }, { merge: true });
      // `${reference}_restore_reversed` as the doc ID: this exact transaction attempt can retry on
      // contention (mockFirestore.js's/Firestore's own documented behaviour) and re-run this whole
      // callback, but can never log the restore twice under two different IDs.
      tx.set(db.doc(`vendor_wallets/${p.vendorId}/ledger/${data.reference}_restore_reversed`), walletLedgerEntry({
        sellerId: p.vendorId, type: 'PAYOUT_RESTORE', direction: 'CREDIT', amountNgn: p.amountNgn,
        previousBalanceNgn, payoutId: data.reference, providerReference: data.reference,
      }));
      tx.delete(intentRef);
      tx.delete(secretRef);
      outcome = { kind: 'reversed', vendorId: p.vendorId, amountNgn: p.amountNgn };
      return;
    }
    if (p.status !== 'PROCESSING') return;           // idempotent: reverse only once
    if (success) {
      tx.update(payoutRef, { status: 'PAID', processedAt: nowMs(), adminNote: 'Paid automatically via Paystack' });
      tx.delete(intentRef);
      tx.delete(secretRef);
      outcome = { kind: 'paid', vendorId: p.vendorId, amountNgn: p.amountNgn, netNgn: p.netNgn };
    } else {
      // Same restructuring and same reasoning as the reversed branch above.
      const wRef = db.doc(`vendor_wallets/${p.vendorId}`);
      const wSnap = await tx.get(wRef);
      const previousBalanceNgn = (wSnap.exists && wSnap.data().availableBalance) || 0;
      tx.update(payoutRef, { status: 'FAILED', processedAt: nowMs(), adminNote: FAILURE_NOTES[eventName] || 'Transfer failed; balance restored' });
      // The daily amount limit is about money that was sent. This withdrawal never arrived, so if it
      // was counted towards today's total it is taken off again - otherwise a seller whose large
      // withdrawal failed (Paystack's own balance was short, say) is told "Daily withdrawal amount
      // limit reached" on trying again, having withdrawn nothing. The count of tries stays as it is.
      const w = wSnap.exists ? wSnap.data() : {};
      const countedToday = typeof p.requestedAt === 'number' && w.payoutDay === new Date(p.requestedAt).toISOString().slice(0, 10);
      tx.set(wRef, Object.assign({ availableBalance: FieldValue.increment(p.amountNgn), updatedAt: nowMs() },
        countedToday ? { payoutTotal: Math.max(0, Math.round(((w.payoutTotal || 0) - p.amountNgn) * 100) / 100) } : {}), { merge: true });
      tx.set(db.doc(`vendor_wallets/${p.vendorId}/ledger/${data.reference}_restore_failed`), walletLedgerEntry({
        sellerId: p.vendorId, type: 'PAYOUT_RESTORE', direction: 'CREDIT', amountNgn: p.amountNgn,
        previousBalanceNgn, payoutId: data.reference, providerReference: data.reference,
      }));
      tx.delete(intentRef);
      tx.delete(secretRef);
      outcome = { kind: 'failed', vendorId: p.vendorId, amountNgn: p.amountNgn };
    }
  });
  // Outside the transaction (so a retried attempt can never double-send this): the Seller Dashboard
  // only shows the new status live if the seller happens to have it open right now, so a failed or
  // reversed transfer - exactly the kind of silent background change someone needs to be told about -
  // must also reach them as a push notification, the same way a buyer is already told about a refund.
  if (outcome && outcome.kind === 'paid') {
    notifyUser(outcome.vendorId, { title: 'Withdrawal sent', body: `${naira0(outcome.netNgn || outcome.amountNgn)} has been sent to your bank account.`, extra: { type: 'payout' } });
  } else if (outcome && (outcome.kind === 'failed' || outcome.kind === 'reversed')) {
    notifyUser(outcome.vendorId, { title: 'Withdrawal did not go through', body: `${naira0(outcome.amountNgn)} could not be sent to your bank. It has been returned to your Salog wallet balance.`, extra: { type: 'payout' } });
  }
}

// A retry of a withdrawal already claimed by an existing payout_requests record (see payout_intents in
// /api/payouts/instant-transfer) never gets to create a second transfer - it only ever asks Paystack
// what has really happened so far, and settles through this SAME onTransferDone() used by the webhook
// and the reconciler, so a retry can resolve a little earlier than the background jobs would have, but
// can never itself send a transfer. An unclear answer from Paystack (network error, not found yet,
// 5xx) is left exactly as it is - never a reason to send another one; the webhook and reconcilePayouts()
// remain the only two places that ever settle a PROCESSING payout besides this one read-only check.
async function reuseExistingPayout(existingPayoutId) {
  const ref = db.doc(`payout_requests/${existingPayoutId}`);
  const snap = await ref.get();
  let p = snap.exists ? snap.data() : null;
  if (p && p.status === 'PROCESSING') {
    try {
      const v = await paystack('GET', `/transfer/verify/${encodeURIComponent(existingPayoutId)}`);
      if (v.ok && v.json && v.json.data) {
        const st = v.json.data.status;
        if (st === 'success') await onTransferDone({ reference: existingPayoutId }, true);
        else if (TERMINAL_TRANSFER_FAILURES.includes(st)) await onTransferDone({ reference: existingPayoutId }, false, 'transfer.' + st);
        // any other status (pending/otp/received, or anything else still in progress at Paystack) - nothing to settle yet
      }
    } catch (e) { console.warn('reuseExistingPayout verify', existingPayoutId, e.message); }
    const fresh = await ref.get();
    if (fresh.exists) p = fresh.data();
  }
  return p || { status: 'PROCESSING' };
}

async function refundOneOrder(oRef, success, orderId) {
  // Wrapped in a transaction (it wasn't, before a full financial-ledger audit found this) - read and
  // write used to be two separate calls, so a late/stale refund.failed retry for an OLD, already-
  // superseded reference (claimRefundAttempt() can mint a fresh reference after a confirmed failure,
  // and Paystack's webhook payload carries no reference of its own to say which attempt it's about -
  // see the comment below) could in principle read escrowStatus === 'REFUND_PENDING' in the gap right
  // before a genuinely fresh refund.processed event's own write landed, then write its OWN (wrong,
  // stale) answer second and silently revert an order that had just become REFUNDED back to
  // REFUND_PENDING. One Firestore transaction closes that gap the same way every other settlement path
  // in this file already works: whichever call commits first wins, and the other's own guard below -
  // unchanged - then correctly sees the real, already-committed state and no-ops instead of overwriting it.
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(oRef);
    if (!snap.exists) return;
    const o = snap.data();
    const cur = o.escrowStatus;
    // Once genuinely REFUNDED, terminal - full stop, regardless of `success`. An earlier version of this
    // function let a "failed" signal reopen the order even from REFUNDED, back when REFUNDED could be set
    // on a bare HTTP 200 before Paystack's own status was actually checked (the exact bug this round
    // fixes) - reopening was the only way to correct THAT mistake. Now that REFUNDED is only ever set
    // after a genuinely confirmed "processed" status (direct response, verify-by-reference, or this same
    // webhook), a LATER "failed" event can only be stale or out of order - claimRefundAttempt()'s own
    // mint-a-fresh-reference-after-confirmed-failure means an order can legitimately move on to a NEW
    // reference after an OLD one failed, and Paystack's real webhook payload carries no reference/id to
    // tell which attempt a late event is even about - so once a real success is confirmed, nothing is
    // ever allowed to undo it again. Likewise this webhook only ever CONFIRMS a whole-order refund
    // obligation we already know is outstanding - it never spontaneously creates one on its own, so a
    // SUCCESS signal is just as strictly gated as a failure one: without this, a stale/out-of-order event
    // whose amount happens to match an OLDER, already-resolved PARTIAL item refund (onRefund()'s own
    // branch above falls through to this function once pendingItemRefundKobo reaches 0 and so no longer
    // matches) could otherwise flip an order that was never awaiting a whole-order refund at all - found
    // while writing this fix's own out-of-order-webhook tests.
    if (cur === 'REFUNDED') return;
    if (cur !== 'REFUND_PENDING') return;
    // refundReferenceFailed: this webhook IS Paystack's own authoritative word on whether the reference
    // this order is tracking is now confirmed dead (refund.failed) or resolved (refund.processed) - same
    // confidence as a direct verify-by-reference call, so claimRefundAttempt() reads it the same way.
    const t = nowMs();
    // Either way Paystack is no longer working on the reference this order was tracking: it finished,
    // or it is dead and the next claim mints a new one (refundInFlight - see REFUND_STATES_IN_FLIGHT).
    tx.update(oRef, Object.assign({ escrowStatus: success ? 'REFUNDED' : 'REFUND_PENDING', updatedAt: t, refundReferenceFailed: !success, refundInFlight: false },
      success ? { refundState: 'processed', refundNeedsAttention: false } : { refundState: 'failed' }));
    // Refund INITIATION already gets a timeline entry (cancelOrder()/resolve-dispute, above) - until a
    // full financial-ledger audit found the gap, COMPLETION never did, leaving no immutable record of
    // the one fact that actually matters financially: that the money really went back. Buyer and seller
    // can already both read this order's own timeline (see firestore.rules), so this is also the first
    // time either of them can see a refund actually finish, not just that one was requested.
    if (success) {
      timelineEntry(tx, orderId, {
        status: o.status, escrowStatus: 'REFUNDED', title: 'Refund completed',
        description: `Paystack confirmed the refund of ${naira0(o.totalNgn)} to the buyer's original payment method.`,
      });
    }
  });
}
async function onRefund(data, success) {
  const ref = data.transaction_reference || (data.transaction && data.transaction.reference);
  if (!ref) return;
  const oRef = db.doc(`orders/${ref}`);
  const snap = await oRef.get();
  if (!snap.exists) {
    // No order under this reference: a payment that never became one (pending_checkouts/{ref} - sold
    // out, late, wrong amount) and is being given back. This used to stop here, so nothing ever
    // marked such a refund complete except a retry that happened to look while it was "processed".
    // As everywhere else, the event is only the cue to go and ask Paystack about the reference this
    // checkout is tracking; what Paystack says about THAT is what gets written down.
    const cSnap = await db.doc(`pending_checkouts/${ref}`).get();
    const c = cSnap.exists ? cSnap.data() : null;
    if (c && c.refundReference && ['REFUND_NEEDED', 'REFUND_FAILED', 'REFUND_GAVE_UP'].includes(c.status)) {
      const state = refundRowState(await verifyRefundByReference(c.refundReference));
      if (state) await settleCheckoutRefund(ref, c.refundReference, state);
    }
    return;
  }
  const o = snap.data();
  // A PARTIAL refund (the seller removed one item from a multi-item order before accepting it) is its
  // OWN separate obligation (pendingItemRefundKobo), independent of the whole order's escrowStatus -
  // this webhook must resolve THAT, not the whole order, when it is about the partial amount. Paystack's
  // real refund.processed/refund.failed payload carries only a flat transaction_reference and the
  // refunded amount - no refund-level reference and no nested original-transaction object (confirmed
  // against Paystack's own documented webhook payload: an EARLIER version of this check looked for
  // data.transaction.amount, which does not exist in the real payload, so it silently never fired and
  // every partial-refund webhook fell through to the whole-order branch below - found while fixing that).
  //
  // amount-matching against pendingItemRefundKobo is only ever a TRIGGER to go look, never itself the
  // answer, and `success` (which event type fired) is never trusted for this branch either - a second
  // AI's security review caught why: item-refund amounts are often round numbers, so an OLDER, already-
  // resolved partial refund's stale/duplicate webhook can share the exact same amount as a BRAND NEW
  // partial refund created afterwards on the same order, and this function has no data of its own to
  // tell those two events apart - the earlier amount-only check could let a stale "success" wrongly
  // clear a brand-new, still-outstanding obligation, or a stale "failed" wrongly mark a brand-new
  // reference dead. The durable reference this order is CURRENTLY tracking (pendingItemRefundReference)
  // is the one piece of state that always names the right obligation, so once triggered, this goes
  // straight to Paystack to ask what THAT reference has actually done - verifyRefundByReference() is
  // the exact same authoritative, side-effect-free check refundOrder()/retryPendingItemRefunds() already
  // use after a 409. That answer is correct by construction regardless of which stale or duplicate event
  // happened to trigger the check, which is what makes this safe under duplicate and out-of-order
  // delivery: every arrival just re-confirms the same ground truth instead of trusting data carried by
  // the event itself. An uncertain/null verify result (or no reference recorded yet) leaves the
  // obligation exactly as it is - retryPendingItemRefunds() keeps working it until Paystack gives a
  // terminal answer.
  //
  // One more gap a later review caught: verifyRefundByReference() is itself a real network call, so
  // real time passes between reading o (above) and writing the answer below - long enough for THIS
  // exact obligation to already have been resolved and replaced by a brand-new one in between.
  // settlePartialItemRefundIfStillCurrent() closes that - see its own comment above.
  const refundedKobo = Number(data.amount) || 0;
  if (o.pendingItemRefundKobo > 0 && refundedKobo === o.pendingItemRefundKobo) {
    if (o.pendingItemRefundReference) {
      const row = await verifyRefundByReference(o.pendingItemRefundReference);
      if (row && row.status === 'processed') await settlePartialItemRefundIfStillCurrent(oRef, o.pendingItemRefundReference, o.pendingItemRefundKobo, 'processed');
      else if (row && row.status === 'failed') await settlePartialItemRefundIfStillCurrent(oRef, o.pendingItemRefundReference, o.pendingItemRefundKobo, 'failed');
    }
    // The same amount can also be the whole order's own refund (two equal items, one removed, the
    // other cancelled later). That refund has a reference of its own, so it is checked as well, the
    // same safe way - by asking Paystack about it, never on this event's word. An order with no
    // reference of its own to ask about is left alone here, as before.
    if (o.escrowStatus === 'REFUND_PENDING' && o.refundReference && !o.refundReferenceFailed) {
      const state = refundRowState(await verifyRefundByReference(o.refundReference));
      if (state === 'processed') await refundOneOrder(oRef, true, ref);
      else if (state === 'failed') await refundOneOrder(oRef, false, ref);
    }
    return;
  }
  // The whole order's refund. The event does not say WHICH refund of this payment it is about (see
  // above), and one payment can have two: a removed item's, and later the whole order's. A late or
  // repeated event for the first must not be read as the second finishing or failing - a wrong
  // "finished" would hide a refund that then failed, for good (REFUNDED is never reopened). So when
  // this order is waiting on a reference of its own, Paystack is asked about THAT reference and its
  // answer is what counts; only when Paystack cannot be asked right now (null) does the event's own
  // word stand, exactly as before.
  let outcome = success;
  if (o.escrowStatus === 'REFUND_PENDING' && o.refundReference && !o.refundReferenceFailed) {
    const state = refundRowState(await verifyRefundByReference(o.refundReference));
    if (state === 'processed') outcome = true;
    else if (state === 'failed') outcome = false;
    else if (state) return;   // Paystack is still working on this order's own refund: the event was about another one
  }
  await refundOneOrder(oRef, outcome, ref);
}

// ---------------------------------------------------------------
// Everything below: JSON body, rate limit, Firebase ID token
// ---------------------------------------------------------------
app.use(express.json({ limit: '50kb' }));
// what the JSON body holds made safe to read before any route sees it: no key of its own named toString,
// valueOf, __proto__ ... at any depth, and no deeper than anything sent here (functions/safeInput.js)
app.use(safeInput.safeBody);
// A NAME IN THE ADDRESS (:id, :uid, ...) IS ONLY EVER ONE DOCUMENT'S OWN NAME. Express turns %2F in an address
// into "/", so /api/orders/a%2Fb%2Fc/cancel reached its route with the id "a/b/c" - and orders/${id} named a
// document INSIDE another one. Twenty routes used such a name without looking at it first (the others did);
// nothing came of it only because every document such a path could reach is the server's own. Now no route is
// reached with a name that is not one (okId: letters, digits, _ - : . and at most 200 of them) or that Firestore
// itself refuses as a document's name ("." and "..", and __anything__, which it keeps for itself).
for (const name of ['id', 'uid', 'pageId', 'groupId', 'postId', 'commentId', 'key', 'mid', 'n', 'ref', 'code']) {
  app.param(name, (req, res, next, v) => {
    if (okId(v) && v !== '.' && v !== '..' && !/^__.*__$/.test(v)) return next();
    if (req.path.startsWith('/api/')) return fail(res, 400, 'bad id');
    res.status(404).type('text/plain').send('Not found');
  });
}
// Many phone users share ONE public address (mobile networks), so a per-address limit alone would block honest people.
// The wide limit below is per address (stops floods); every named limiter after it counts per signed-in person, else per address.
// Pulls the Firebase UID straight out of a JWT's own payload, WITHOUT verifying its signature - used
// only to pick a stable per-person rate-limit bucket in userKey below, never to authorize anything.
// The real identity check is still auth()'s own getAuth().verifyIdToken(token, true) a few lines down,
// which every route goes through regardless of what key the limiter below picked, so nothing here is
// ever trusted on its own. Before this, userKey hashed the whole raw Authorization header, which
// changes completely on every token refresh (hourly, or on demand) - so a real signed-in person's own
// rate-limit budget quietly reset itself far more often than the limiter's name implied. A forged or
// garbage Authorization value could already get a fresh, unlimited rate-limit bucket on every single
// request before this fix (a different garbage string in, a different hash out) and still can after it
// (a different garbage "JWT" in, nothing parses out, same fallback as before) - that was and remains
// bounded only by the wide per-address limiter just below; what changes here is solely that a GENUINE,
// still-valid token for the same person now keys to the same bucket every time instead of a new one
// per refresh. Found by a security audit.
function uidFromToken(token) {
  try {
    const payload = String(token).split('.')[1];
    const claims = JSON.parse(Buffer.from(payload.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
    const uid = claims.user_id || claims.sub;
    return typeof uid === 'string' && uid ? uid : null;
  } catch (e) { return null; }
}
const userKey = (req) => {
  const a = req.get('authorization');
  if (!a) return 'ip:' + req.ip;
  const uid = uidFromToken(a.replace(/^Bearer\s+/i, ''));
  return 'u:' + crypto.createHash('sha1').update(uid || a).digest('hex').slice(0, 24);
};
// The general limit on /api: 300 requests a minute for each PERSON (by the token they send; by their
// network address when they send none), and a wider one for each network address behind it.
// Until 28 November 2026 the 300 were counted by network address alone. Mobile networks put a great
// many phones behind one address, and opening the app makes about ten requests - so some thirty people
// of one network using Salog in the same minute were enough for the rest of them to be refused. The
// limit by address stays, ten times wider, as the bound on what one address can ask for whatever
// tokens it sends (see uidFromToken above on forged ones).
app.use('/api', rateLimit({ windowMs: 60_000, limit: dynLimit(300), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey }));
app.use('/api', rateLimit({ windowMs: 60_000, limit: dynLimit(3000), standardHeaders: true, legacyHeaders: false }));
const strictLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(10), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });

async function auth(req, res, next) {
  try {
    const token = (req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const decoded = await getAuth().verifyIdToken(token, true);
    if (decoded.email_verified !== true) {
      return res.status(403).json({ error: 'email_not_verified', message: 'Please verify your email address first.' });
    }
    req.uid = decoded.uid;
    req.claims = decoded;
    req.email = decoded.email || `${decoded.uid}@users.salog.ng`;   // Paystack needs an email
    // Admin = custom claim AND (if ADMIN_EMAILS is set on Render) a verified email on the allowlist.
    const allow = (process.env.ADMIN_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    req.isAdmin = decoded.admin === true &&
      (allow.length === 0 || (decoded.email_verified === true && allow.includes(String(decoded.email || '').toLowerCase())));
    // THE WHOLE APP CLOSED (app controls: app_closed). Everyone but an admin is refused here, so a phone with an
    // old app, or a direct call, cannot use Salog while it is closed either - the phones themselves show a closing
    // screen. Left open: deleting one's account, forgetting a phone's push token, and asking how a payment that was
    // already under way ended (money already taken must still be settled). The Salog Store has its own switch
    // (its "open"), and its routes do not pass through here; nor do Paystack's webhooks.
    if (!req.isAdmin && !OPEN_WHILE_CLOSED.has(req.route ? req.route.path : '') && await isAppClosed()) {
      const msg = (await appClosedMessage()) || 'Salog is closed for a while. Please try again later.';
      return res.status(503).json({ error: 'app_closed', message: msg });
    }
    // Reason is only revealed to someone who really holds the admin claim.
    if (decoded.admin === true && !req.isAdmin) {
      req.adminReason = decoded.email_verified !== true ? 'email_not_verified'
        : 'email_not_in_allowlist(' + allow.length + ' listed)';
      console.warn('admin denied:', req.adminReason, decoded.uid);
    }
    next();
  } catch (e) {
    console.error('auth failed:', e.code || '', e.message);
    res.status(401).json({ error: 'unauthorized', message: 'unauthorized' });
  }
}
const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });

// ---- Push: the phone registers / forgets its FCM token ----
const pushLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(20), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/push/register', pushLimit, auth, async (req, res) => {
  const token = String(req.body.token || '').trim();
  if (token.length < 80 || token.length > 4096 || /\s/.test(token) || token.startsWith('fcm_salog_')) return fail(res, 400, 'bad token');
  // store: true - this Salog app shows the notices of the company's shop too (Salog Store inside Salog); an older one
  // does not, and is never sent them (it would show them as a marketplace order's)
  await db.doc(`device_tokens/${tokenDocId(token)}`).set({ uid: req.uid, token, updatedAt: nowMs(), storeNotices: req.body.store === true });   // a phone belongs to the last account that signed in
  res.json({ ok: true });
});
// ---- Push for chat: after a message is sent, the phone asks the server to alert the other person ----
// The server reads the message itself (the text is never taken from the request), so nobody can push made-up words.
const chatPushLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(90), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
// What a message with no words is called in its alert. A group message names no kind, so its address says it.
const chatMediaWord = (type, url) => (type === 'VOICE' ? '🎤 Voice message'
  : (type === 'VIDEO' || /\/videos\/|\.mp4(\?|$)/i.test(String(url || ''))) ? '🎬 Video' : '📷 Photo');
// The message a "notify" call may announce: the caller's own newest one, if it has not been announced
// yet and was written in the last two minutes. Both used to be judged by the time the PHONE wrote into
// the message (28 November 2026):
//  - "newest" was whatever message of the chat carried the latest time, so one message from a phone
//    whose clock runs ahead stayed "the newest" - and for as long as it did, nothing the other person
//    wrote in that chat was announced to anyone;
//  - "in the last two minutes" was that same time against this server's clock, so nothing sent from a
//    phone whose clock runs two minutes slow was ever announced.
// Now: the caller's newest among the ten latest, and the time Firestore itself recorded for the write.
async function messageToAnnounce(col, timeField, uid) {
  const snap = await col.orderBy(timeField, 'desc').limit(10).get();
  const d = snap.docs.find((x) => (x.data() || {}).senderId === uid);
  if (!d) return null;
  const m = d.data();
  if (m.deleted === true || m.pushed === true) return null;
  const writtenAt = d.createTime && typeof d.createTime.toMillis === 'function' ? d.createTime.toMillis() : Number(m[timeField] || 0);
  return nowMs() - writtenAt > 120000 ? null : d;
}
app.post('/api/chat/notify', chatPushLimit, auth, async (req, res) => {
  const convId = clip(req.body.conversationId, 200);
  if (!convId || convId.includes('/')) return fail(res, 400, 'bad conversation');
  const cs = await db.doc(`conversations/${convId}`).get();
  if (!cs.exists) return fail(res, 404, 'not found');
  const parts = Array.isArray(cs.data().participantIds) ? cs.data().participantIds : [];
  if (!parts.includes(req.uid)) return fail(res, 403, 'forbidden');
  const toUid = parts.find((u) => u !== req.uid);
  if (!toUid) return res.json({ ok: true });
  const mine = await messageToAnnounce(db.collection(`conversations/${convId}/messages`), 'timestamp', req.uid);
  if (!mine) return res.json({ ok: true });
  const m = mine.data();
  await mine.ref.update({ pushed: true }).catch(() => {});      // one alert per message, however often this is called
  const me = await db.doc(`users/${req.uid}`).get();
  const md = me.exists ? (me.data() || {}) : {};
  const name = shownName([md.displayName], req.isAdmin || md.isVerified === true) || clip(md.username, 60) || 'Salog member';
  let body;
  if (m.messageType === 'PRICE_OFFER') body = '💰 Price offer ' + naira0(m.offerPricePi);
  // (a voice message and a video are sent with no words and an address, as a photo is: until
  // 28 November 2026 all three were announced as "Photo")
  else if (m.messageType === 'IMAGE' || m.messageType === 'VOICE' || m.messageType === 'VIDEO' || (m.mediaUrl && !m.messageText)) body = chatMediaWord(m.messageType, m.mediaUrl);
  else body = clip(m.messageText, 140) || 'New message';
  await notifyUser(toUid, { title: name, body, extra: { type: 'chat', conversation_id: convId, sender_id: req.uid } });
  res.json({ ok: true });
});
// ---- Push for GROUP chat: after a group message is sent, alert the other members ----
// Like direct chat, the words come from the stored message (never from the request) and only a member can trigger it.
const groupPushLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(60), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/group/notify', groupPushLimit, auth, async (req, res) => {
  const gid = clip(req.body.groupId, 200);
  if (!gid || gid.includes('/')) return fail(res, 400, 'bad group');
  // Membership comes from groups/{id}/private/roster (see groupRosterRef/groupLists below), never
  // from the public group document - reading it off the public document, as this used to, answered
  // "forbidden" to every real member of every group once the roster moved. Security audit 2026-11-25.
  const [gs, rosterSnap] = await Promise.all([db.doc(`groups/${gid}`).get(), groupRosterRef(gid).get()]);
  if (!gs.exists) return fail(res, 404, 'not found');
  const g = gs.data();
  const members = groupLists(rosterSnap.exists ? rosterSnap.data() : null).memberIds;
  if (!members.includes(req.uid)) return fail(res, 403, 'forbidden');
  const mine = await messageToAnnounce(db.collection(`groups/${gid}/messages`), 'createdAt', req.uid);
  if (!mine) return res.json({ ok: true });
  const m = mine.data();
  await mine.ref.update({ pushed: true }).catch(() => {});      // one alert per message
  // The sender's name comes from their own profile, like /api/chat/notify above - never from the
  // message's senderName, which the phone writes itself and nothing checks beyond its length, so it
  // could say "Salog Support" in a push to every member. Security audit 2026-11-25.
  const meSnap = await db.doc(`users/${req.uid}`).get();
  const me = meSnap.exists ? (meSnap.data() || {}) : {};
  const sender = clip(shownName([me.displayName, me.fullName], req.isAdmin || me.isVerified === true) || me.username, 40) || 'Someone';
  const what = m.text ? clip(m.text, 120) : (m.mediaUrl ? chatMediaWord('', m.mediaUrl) : 'New message');
  // Cap the fan-out so one message can never cost more than a bounded number of reads.
  const targets = members.filter((u) => u !== req.uid).slice(0, 150);
  for (let i = 0; i < targets.length; i += 10) {
    await Promise.all(targets.slice(i, i + 10).map((uid) => notifyUser(uid, {
      title: clip(g.name, 60) || 'Group', body: `${sender}: ${what}`,
      extra: { type: 'chat', conversation_id: `grp_${gid}`, sender_id: req.uid },
    })));
  }
  res.json({ ok: true, sent: targets.length });
});
// ---- Push for a Page's own DM thread: after a message is sent, alert whichever side didn't send it ----
// Mirrors /api/chat/notify and /api/group/notify above - same "server reads the message itself,
// one alert per message" shape. The one real difference: "the other side" here is either a single
// fixed visitorId, or the page's whole team (owner+admins+editors), depending on who just sent.
const pageChatPushLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(90), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/pageconversation/notify', pageChatPushLimit, auth, async (req, res) => {
  const pgConvId = clip(req.body.pgConvId, 200);
  if (!pgConvId || pgConvId.includes('/')) return fail(res, 400, 'bad conversation');
  const cs = await db.doc(`pageConversations/${pgConvId}`).get();
  if (!cs.exists) return fail(res, 404, 'not found');
  const c = cs.data();
  const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${c.pageId}`).get(), pageTeamRef(c.pageId).get()]);
  if (!pgSnap.exists) return res.json({ ok: true });
  const pg = pgSnap.data(), team = teamSnap.exists ? teamSnap.data() : {};
  const teamIds = [pg.ownerId, ...(Array.isArray(team.adminIds) ? team.adminIds : []), ...(Array.isArray(team.editorIds) ? team.editorIds : [])].filter(Boolean);
  if (!teamIds.includes(req.uid) && c.visitorId !== req.uid) return fail(res, 403, 'forbidden');
  const mine = await messageToAnnounce(db.collection(`pageConversations/${pgConvId}/messages`), 'timestamp', req.uid);
  if (!mine) return res.json({ ok: true });
  const m = mine.data();
  await mine.ref.update({ pushed: true }).catch(() => {});   // one alert per message, however often this is called
  const body = (m.mediaUrl && !m.messageText) ? chatMediaWord(m.messageType, m.mediaUrl) : (clip(m.messageText, 140) || 'New message');
  if (m.senderIsPage) {
    // the page's team just wrote - alert the visitor, titled with the PAGE's name (that is the point of acting as it)
    if (c.visitorId) await notifyUser(c.visitorId, { title: clip(c.pageName, 60) || 'Page', body, extra: { type: 'chat', conversation_id: pgConvId, sender_id: req.uid } });
  } else {
    // the visitor just wrote - alert the team. Title is the visitor's CURRENT name (never the
    // conversation's cached visitorName, which can go stale if they change it later).
    const visitorDoc = await db.doc(`users/${req.uid}`).get();
    const vd = visitorDoc.exists ? (visitorDoc.data() || {}) : {};
    const vTrusted = req.isAdmin || vd.isVerified === true;
    // c.visitorName is written by the visitor's own phone when the thread is opened (firestore.rules
    // only limits its length), so it goes through the same reserved-name check as the profile's own.
    const title = shownName([vd.displayName], vTrusted) || clip(vd.username, 60) || shownName([c.visitorName], vTrusted) || 'Someone';
    const targets = teamIds.filter((u) => u !== req.uid).slice(0, 150);
    for (let i = 0; i < targets.length; i += 10) {
      await Promise.all(targets.slice(i, i + 10).map((uid) => notifyUser(uid, { title, body, extra: { type: 'chat', conversation_id: pgConvId, sender_id: req.uid } })));
    }
  }
  res.json({ ok: true });
});
app.post('/api/push/unregister', pushLimit, auth, async (req, res) => {
  const token = String(req.body.token || '').trim();
  if (token) {
    const ref = db.doc(`device_tokens/${tokenDocId(token)}`);
    const d = await ref.get();
    if (d.exists && d.data().uid === req.uid) await ref.delete();
  }
  res.json({ ok: true });
});

// The seller accepted / shipped (written by the phone straight to Firestore): tell the buyer. Sent once per status.
app.post('/api/orders/:id/notify-status', pushLimit, auth, async (req, res) => {
  const oRef = db.doc(`orders/${req.params.id}`);
  const snap = await oRef.get();
  const o = snap.exists ? snap.data() : null;
  // The seller, or an ADMIN of the Page the order belongs to - the same people /accept and /ship
  // let through. Only the seller used to be allowed here, so when a Page admin shipped an order the
  // app's follow-up call was refused and the buyer was never told it had shipped.
  let allowed = !!o && o.sellerId === req.uid;
  if (o && !allowed && o.isPageShop && o.pageId) {
    const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${o.pageId}`).get(), pageTeamRef(o.pageId).get()]);
    allowed = pgSnap.exists && pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid) === 'ADMIN';
  }
  if (!allowed) return fail(res, 403, 'forbidden');
  const flag = o.status === 'SHIPPED' ? 'pushShipped' : o.status === 'ACCEPTED' ? 'pushAccepted' : null;
  if (!flag) return res.json({ ok: true, sent: false });
  if (o[flag] === true) return res.json({ ok: true, sent: false });
  await oRef.update({ [flag]: true });
  const shipped = o.status === 'SHIPPED';
  await notifyUser(o.buyerId, {
    title: shipped ? 'Your order has shipped' : 'Seller accepted your order',
    body: shipped ? `${o.productTitle} is on its way${o.carrier ? ' via ' + o.carrier : ''}${o.trackingNumber ? ' (' + o.trackingNumber + ')' : ''}. Confirm delivery when it arrives.`
                  : `${o.productTitle} was accepted and will be shipped soon.`,
    orderId: req.params.id, orderNumber: o.orderNumber, status: o.status, escrowStatus: o.escrowStatus, productTitle: o.productTitle });
  res.json({ ok: true, sent: true });
});


// ---------------------------------------------------------------
// Blocking: neither side of a block may buy from the other
// ---------------------------------------------------------------
// Blocks live at users/{uid}/private/blocks as {ids: [...]} (see BlockList.kt) and firestore.rules
// restricts that path to its own owner - but this runs with the Admin SDK, which reads straight
// past rules, so it can check both sides directly. Checked both ways (either party blocking the
// other is enough to stop it) because blocking is normally a one-sided safety decision: the person
// who got blocked should not still be able to buy from, or sell to, the one who blocked them just
// because they themselves never blocked back. Found by a security audit.
async function isBlockedPair(uidA, uidB) {
  if (!uidA || !uidB || uidA === uidB) return false;
  const [aSnap, bSnap] = await Promise.all([
    db.doc(`users/${uidA}/private/blocks`).get(),
    db.doc(`users/${uidB}/private/blocks`).get(),
  ]);
  const aBlocks = aSnap.exists && Array.isArray(aSnap.data().ids) ? aSnap.data().ids : [];
  const bBlocks = bSnap.exists && Array.isArray(bSnap.data().ids) ? bSnap.data().ids : [];
  return aBlocks.includes(uidB) || bBlocks.includes(uidA);
}
// Batch version of isBlockedPair for a whole page of candidate authors at once (For You / tab /
// videos feeds) - fetches the viewer's OWN block list only ONCE, then each distinct candidate
// author's block list once each, instead of the 2 reads per author calling isBlockedPair() in a loop
// would cost (it always re-fetches the viewer's own doc on every call). A security audit found that
// /api/posts/search filters blocked authors out but the three main Feed endpoints never did, so a
// blocked person's posts kept showing up everywhere except search. Callers pass a bounded, already-
// sliced-to-page-size list of candidates (never the full, possibly-hundreds-long feed window) so this
// never costs more reads than one page of results actually needs.
async function blockedAuthorsAgainst(uid, authorIds) {
  const others = [...new Set(authorIds.filter((id) => id && id !== uid))];
  if (!others.length) return new Set();
  const [mySnap, ...otherSnaps] = await Promise.all([
    db.doc(`users/${uid}/private/blocks`).get(),
    ...others.map((id) => db.doc(`users/${id}/private/blocks`).get()),
  ]);
  const myBlocks = new Set(mySnap.exists && Array.isArray(mySnap.data().ids) ? mySnap.data().ids : []);
  const blocked = new Set();
  otherSnaps.forEach((snap, i) => {
    const id = others[i];
    const theirBlocks = snap.exists && Array.isArray(snap.data().ids) ? snap.data().ids : [];
    if (myBlocks.has(id) || theirBlocks.includes(uid)) blocked.add(id);
  });
  return blocked;
}

// ---------------------------------------------------------------
// Negotiated prices
// ---------------------------------------------------------------
async function findAcceptedOffer(buyerId, productId, p) {
  const OFFER_MAX_AGE_MS = (await getSettings()).dealOfferDays * 24 * 3600 * 1000;   // the admin sets the number of days
  // Only the deal chat of THIS product counts: its id contains the product, and the rules stop anyone changing it.
  const pair = [buyerId, p.sellerId].sort();
  const dealDoc = await db.doc(`conversations/deal_${pair[0]}_${pair[1]}_${productId}`).get();
  const candidates = dealDoc.exists ? [dealDoc] : [];
  // ONLY the newest agreement can ever be used. If it is already used (or no longer valid) there is NO price at all:
  // older agreements are never looked at, so an old price can never come back.
  let newest = null;
  for (const c of candidates) {
    const d = c.data() || {};
    if (!Array.isArray(d.participantIds) || !d.participantIds.includes(p.sellerId) || !d.participantIds.includes(buyerId)) continue;
    if (d.relatedProductId !== productId) continue;
    const ms = await db.collection(`conversations/${c.id}/messages`).where('offerStatus', '==', 'ACCEPTED').limit(100).get();
    for (const m of ms.docs) {
      const x = m.data() || {};
      if (x.messageType !== 'PRICE_OFFER') continue;
      if (![buyerId, p.sellerId].includes(x.senderId)) continue;
      if (typeof x.timestamp !== 'number') continue;
      if (!newest || x.timestamp > newest.x.timestamp) newest = { x, path: `conversations/${c.id}/messages/${m.id}` };
    }
  }
  if (!newest) return null;
  const x = newest.x;
  if (x.offerUsed === true) return null;
  const price = x.offerPricePi, orig = x.originalPricePi, ts = x.timestamp;
  if (typeof price !== 'number' || !(price > 0) || price > p.priceNgn) return null;
  if (typeof orig !== 'number' || Math.abs(orig - p.priceNgn) > 0.01) return null;   // offer was for THIS price
  if (nowMs() - ts > OFFER_MAX_AGE_MS || ts > nowMs() + 86_400_000) return null;
  return { price, ts, path: newest.path };
}

// ---------------------------------------------------------------
// 2. INITIALIZE CHECKOUT: the SERVER computes the price, never the client
// ---------------------------------------------------------------
// ---- Delivery prices per state (the seller chooses them; the app can never set the price) ----
const NG_STATES = ['Abia','Adamawa','Akwa Ibom','Anambra','Bauchi','Bayelsa','Benue','Borno','Cross River','Delta','Ebonyi','Edo','Ekiti','Enugu','Gombe','Imo','Jigawa','Kaduna','Kano','Katsina','Kebbi','Kogi','Kwara','Lagos','Nasarawa','Niger','Ogun','Ondo','Osun','Oyo','Plateau','Rivers','Sokoto','Taraba','Yobe','Zamfara','Abuja (FCT)'];
// product.deliveryZonesJson = {"Kano":1500,"*":4000}. "*" = all other states. Empty/invalid = old single fee for everywhere.
function parseDeliveryZones(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 4000) return null;
  try {
    const o = JSON.parse(raw);
    if (!o || typeof o !== 'object' || Array.isArray(o)) return null;
    const out = {};
    for (const [k, v] of Object.entries(o)) {
      if ((k === '*' || NG_STATES.includes(k)) && typeof v === 'number' && isFinite(v) && v >= 0) out[k] = v;
    }
    return Object.keys(out).length ? out : null;
  } catch (e) { return null; }
}

// ---- GIG Logistics delivery pricing: ONE live quote, shared by both checkout routes below ----
// When a product has shipViaGigLogistics on, GIGL fully REPLACES the seller's flat/zone delivery
// fee for that order - the buyer pays GIGL's real live cost directly (no Salog markup, Salog never
// loses money), so deliveryFeeNgn/deliveryZonesJson on the product are simply unused in this case,
// not blended with the GIGL price.
//
// Reads the seller's own chosen GIGL branch from users/{sellerId}/private/profile - the FIRST time
// this backend reads that subcollection (until now only the owning client read it; bank-withdrawal
// fields already live there the same way). sellerId/weightKg/valueNgn/itemName all come from data
// already trusted server-side (the product doc, computed subtotal) - never from the client - so
// only the buyer's already-validated station (buyerGiglStationId/Name/StateName, checked by the
// caller before this is called) crosses the trust boundary, exactly like every other buyer input
// here.
//
// Returns {ok:false, message} on ANY failure - no seller station set, GIGL unreachable, no price
// found in the response. Callers MUST treat that as a hard stop (fail the whole checkout, no
// order, no payment) and must NEVER fall back to a manual/flat fee or a price of 0: silently
// charging the wrong delivery price is real money for a real buyer, or a real loss for Salog if
// Salog ever has to cover the gap. This mirrors giglQuoteDeliveryPrice()'s own fail-loudly
// discipline in gigl.js.
async function quoteGiglDelivery({ sellerId, buyerGiglStationId, buyerGiglStationName, buyerGiglStateName, buyerGiglPickupMode, buyerHomeAddress, totalWeightKg, totalValueNgn, itemName, packageLengthCm, packageHeightCm, packageWidthCm }) {
  const privSnap = await db.doc(`users/${sellerId}/private/profile`).get();
  const priv = privSnap.exists ? privSnap.data() : {};
  const sellerGiglStationId = clip(priv.giglStationId, 40);
  const sellerGiglStationName = clip(priv.giglStationName, 100);
  const sellerGiglStateName = clip(priv.giglStateName, 60);

  // Seller's pickup mode - "HOME" (GIGL collects from their own address, see GiglHomeAddress in the
  // Android app) is the new alternative to today's only mode, dropping packages off at their own
  // chosen branch. Snapshotted from their profile right now, at quote time - same reasoning as
  // giglVehicleType/giglPickUpOptions below: task D's real shipment-creation later must replay
  // exactly what was quoted here, not whatever the seller's profile says by the time they ship
  // (they could edit it in between - the same risk the station fields already guarded against).
  // A malformed or incomplete address (contactName/phone/street/city/state all required, mirroring
  // GiglHomeAddress.isComplete on the Kotlin side) is treated as not-yet-usable, same as a blank
  // station below, rather than trusted half-finished.
  let sellerHome = null;
  if (String(priv.giglPickupMode || '') === 'HOME') {
    try {
      const parsed = JSON.parse(String(priv.giglHomeAddressJson || '')) || {};
      if (parsed.contactName && parsed.phone && parsed.street && parsed.city && parsed.state) sellerHome = parsed;
    } catch (e) { /* malformed - falls through to the BRANCH/blank-station check below */ }
  }

  if (!sellerHome && !sellerGiglStationId) {
    // The seller's own misconfiguration (see the known gap noted on Product.shipViaGigLogistics) -
    // a 400, not a 502: retrying this exact request will never succeed, only the seller fixing
    // their profile would.
    return { ok: false, status: 400, message: 'This seller has not set up a GIG Logistics pickup branch or address yet, so this item cannot be bought right now.' };
  }

  // Buyer's pickup mode - "HOME" (deliver to the buyer's own address) is the new alternative to
  // the buyer picking their own nearest branch. Deliberately reuses whatever address string the
  // caller already has on hand (buyerHomeAddress) instead of a separate new address object: every
  // checkout route already collects and validates a real delivery address for EVERY order (GIGL or
  // not, see deliveryAddress on /api/orders/initialize) before this is ever called, so there is no
  // new data to collect here - just a mode flag and the address Salog already has. A caller with no
  // real address on hand yet (the standalone preview endpoints, before this existed) passes '' and
  // correctly falls through to requiring a branch instead, same as blank buyerGiglStationId already
  // did.
  const buyerHome = String(buyerGiglPickupMode || '') === 'HOME' && String(buyerHomeAddress || '').trim().length >= 10
    ? String(buyerHomeAddress).trim()
    : null;

  if (!buyerHome && !buyerGiglStationId) {
    return { ok: false, status: 400, message: 'Please choose your GIG Logistics delivery branch or address.' };
  }

  const q = await gigl.giglQuoteDeliveryPrice({
    senderStationId: sellerHome ? null : sellerGiglStationId,
    receiverStationId: buyerHome ? null : buyerGiglStationId,
    senderAddress: sellerHome
      ? `${sellerHome.contactName}, ${sellerHome.street}, ${sellerHome.city}, ${sellerHome.state}, Nigeria`
      : `${sellerGiglStationName}, ${sellerGiglStateName}, Nigeria`,
    receiverAddress: buyerHome ? buyerHome : `${buyerGiglStationName}, ${buyerGiglStateName}, Nigeria`,
    weightKg: totalWeightKg, valueNgn: totalValueNgn, description: itemName,
    packageLengthCm, packageHeightCm, packageWidthCm,
  });
  if (!q.ok) {
    // An upstream GIGL/network problem - 502, same convention as the Paystack-init failure below -
    // worth a retry shortly.
    return { ok: false, status: 502, message: 'Could not get a GIG Logistics delivery price right now (' + q.message + '). Please try again shortly.' };
  }
  return {
    ok: true, deliveryFeeNgn: q.priceNgn,
    sellerGiglPickupMode: sellerHome ? 'HOME' : 'BRANCH',
    sellerGiglStationId: sellerHome ? '' : sellerGiglStationId,
    sellerGiglStationName: sellerHome ? '' : sellerGiglStationName,
    sellerGiglStateName: sellerHome ? '' : sellerGiglStateName,
    sellerGiglHomeAddressJson: sellerHome ? clip(JSON.stringify(sellerHome), 600) : '',
    buyerGiglPickupMode: buyerHome ? 'HOME' : 'BRANCH',
    giglVehicleType: q.vehicleType, giglPickUpOptions: q.pickUpOptions,
  };
}

// ---------------------------------------------------------------
// VARIANTS (Size, Color, etc). product.variantsJson = {"attrs":[{"name":"Size","values":["S","M"]},
// {"name":"Color","values":["Ja","Blue"]}],"stock":{"Size: S, Color: Ja":5,...}}. The stock map's
// keys ARE the human-readable line shown to buyer and seller ("Size: S, Color: Ja"), built by
// joining each attribute's chosen value in the order "attrs" lists them - so it never depends on
// JSON object key order. A product with no variants (blank/invalid variantsJson, or an empty
// "attrs" list) is untouched by any of this: every function below falls back to the plain
// top-level `stock` number exactly as before.
function parseVariants(raw) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 20000) return null;
  try {
    const v = JSON.parse(raw);
    if (!v || typeof v !== 'object' || !Array.isArray(v.attrs) || !v.attrs.length) return null;
    if (!v.stock || typeof v.stock !== 'object' || Array.isArray(v.stock)) return null;
    return v;
  } catch (e) { return null; }
}
// How many are available for ONE chosen variant line (by its exact "Size: S, Color: Ja" key), or
// for a plain non-variant product. null = stock isn't tracked at all for this product (unlimited).
function stockFor(productData, variantKey) {
  const v = parseVariants(productData.variantsJson);
  if (v) {
    if (!variantKey || !Object.prototype.hasOwnProperty.call(v.stock, variantKey)) return 0;   // unrecognized/missing variant = nothing to sell
    const n = Number(v.stock[variantKey]);
    return isFinite(n) ? n : 0;
  }
  return typeof productData.stock === 'number' ? productData.stock : null;
}
// A listing that is not for sale: switched off by its shop, or - a new seller's first listings - still
// waiting for the admin, or turned down. Checkout refuses it, and a payment for it is refunded.
// (Until 26 November 2026 only isActive was checked here: a listing the admin had not approved, or
// had turned down, could still be bought by anyone who had its link.)
const listingOffSale = (p) => !p || p.isActive === false || p.reviewState === 'pending' || p.reviewState === 'rejected';
// The Firestore field update to apply for a +delta (restore) or -delta (sell) change to ONE
// variant's count, keeping the top-level `stock` as the live sum so every existing stock>0 filter
// and listing elsewhere in this file keeps working unmodified. Returns {} when stock isn't tracked.
function stockDeltaUpdate(productData, variantKey, delta) {
  const v = parseVariants(productData.variantsJson);
  if (v) {
    if (variantKey && Object.prototype.hasOwnProperty.call(v.stock, variantKey)) {
      const cur = Number(v.stock[variantKey]); v.stock[variantKey] = Math.max(0, (isFinite(cur) ? cur : 0) + delta);
    }
    // else: the order's variant key no longer matches this product's current variant list (the
    // seller edited it since) - still fix up the total below so it stays accurate, just can't
    // know which specific line to credit/debit.
    const total = Object.values(v.stock).reduce((s, n) => s + (isFinite(Number(n)) ? Number(n) : 0), 0);
    return { stock: Math.max(0, total), variantsJson: JSON.stringify(v) };
  }
  if (typeof productData.stock === 'number') return { stock: Math.max(0, productData.stock + delta) };
  return {};
}
// Same colour-attribute detection as the Kotlin app's VariantsEditor.kt (isColorAttr/COLOR_ATTR_ROOTS) -
// kept in sync by hand since this server has no way to share code with the Android client.
const COLOR_ATTR_ROOTS = ['color', 'colour', 'laun', 'kala', 'kalol'];
function isColorAttr(name) {
  return COLOR_ATTR_ROOTS.some((root) => String(name || '').toLowerCase().includes(root));
}
// The photo the seller tagged for the EXACT colour this buyer picked (variantsJson's `images` map,
// value -> one of the listing's own photo URLs - see VariantPicker/ColorSwatchChip, which already
// shows the buyer this same photo while they choose). '' when the product has no colour attribute,
// the chosen colour has no tagged photo, or variantKey doesn't parse - callers fall back to the
// product's default photo either way, so this never blocks an order over a cosmetic lookup.
// variantKey is built by keyFor() as "Attr1: value1, Attr2: value2, ..." in `attrs` order; this finds
// the colour attribute's own value by looking for the NEXT attribute's "Name: " marker as the
// stop point, rather than a blind split on ", " (which a value containing ", " would desync).
function imageForVariant(productData, variantKey) {
  const v = parseVariants(productData.variantsJson);
  if (!v || !variantKey || !v.images || typeof v.images !== 'object') return '';
  const attrs = Array.isArray(v.attrs) ? v.attrs : [];
  const colorAttr = attrs.find((a) => a && isColorAttr(a.name));
  if (!colorAttr) return '';
  const marker = `${colorAttr.name}: `;
  const start = variantKey.indexOf(marker);
  if (start < 0) return '';
  let value = variantKey.slice(start + marker.length);
  const otherNames = attrs.filter((a) => a !== colorAttr).map((a) => String(a.name || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).filter(Boolean);
  if (otherNames.length) {
    const stop = new RegExp(`, (?:${otherNames.join('|')}): `).exec(value);
    if (stop) value = value.slice(0, stop.index);
  }
  const url = v.images[value];
  return (typeof url === 'string' && /^https?:\/\//i.test(url)) ? url : '';
}
// Give back the stock an order (or one seller-removed line of a cart order) held. Walks itemsJson
// when present (each line restored by ITS OWN productId/quantity/variant - a multi-item cart order
// used to only restore its single top-level productId here, silently never crediting the other
// items back), falling back to the order's own top-level fields for a legacy single-item order.
// How many of a listing are left in all (every option together); null = not counted.
function totalStock(p) {
  const v = parseVariants(p && p.variantsJson);
  if (v) return Object.values(v.stock).reduce((s, n) => s + (Number(n) > 0 ? Number(n) : 0), 0);
  return p && typeof p.stock === 'number' ? p.stock : null;
}
// Told (after the transaction) about each listing an order's cancelled stock brought back from sold
// out - so the people who keep it hear "back in stock" (set by LISTING WRITES: tellWishlisters).
let listingBackInStock = () => {};
// cameBack (optional, a Set): the listings that were sold out and are not any more, for the caller to
// pass to listingBackInStock once its transaction has gone through.
async function restoreOrderStock(tx, o, cameBack) {
  let lines = null;
  try { const parsed = JSON.parse(o.itemsJson || '[]'); if (Array.isArray(parsed) && parsed.length) lines = parsed; } catch (_) {}
  if (!lines) lines = [{ productId: o.productId, quantity: o.quantity, variant: o.variant || '' }];
  // Two lines can share the same productId (different variants of one product), so this reads/
  // updates each product doc ONCE and accumulates every line's delta first - calling tx.update
  // twice on the same ref would let the second call's plain stock/variantsJson value silently
  // overwrite the first's restore (soldCount would still add up fine, since FieldValue.increment
  // composes across repeated calls, but stock itself would not).
  const productIds = [...new Set(lines.map((l) => l.productId))];
  const pRefs = {}; productIds.forEach((id) => { pRefs[id] = db.doc(`products/${id}`); });
  const pSnaps = {};
  await Promise.all(productIds.map(async (id) => { pSnaps[id] = await tx.get(pRefs[id]); }));
  const working = {}; productIds.forEach((id) => { if (pSnaps[id].exists) working[id] = { ...pSnaps[id].data() }; });
  const qtyDelta = {};
  lines.forEach((l) => {
    if (!working[l.productId]) return;
    const upd = stockDeltaUpdate(working[l.productId], l.variant || '', l.quantity);
    Object.assign(working[l.productId], upd);
    qtyDelta[l.productId] = (qtyDelta[l.productId] || 0) + l.quantity;
  });
  productIds.forEach((id) => {
    if (!pSnaps[id].exists || !qtyDelta[id]) return;
    const orig = pSnaps[id].data(), upd = {};
    if (working[id].stock !== orig.stock) upd.stock = working[id].stock;
    if (working[id].variantsJson !== orig.variantsJson) upd.variantsJson = working[id].variantsJson;
    upd.soldCount = FieldValue.increment(-qtyDelta[id]);
    // Lower activeOrderCount too (see firestore.rules' /products delete rule), the same amount
    // soldCount just gave back - clamped at 0 via an absolute value, not FieldValue.increment,
    // because an order created before this field existed contributed nothing to the count going
    // IN, so letting it freely go negative coming OUT would silently under-protect a later,
    // perfectly real order on the same product once enough of these old orders cycle through.
    upd.activeOrderCount = Math.max(0, (orig.activeOrderCount || 0) - qtyDelta[id]);
    tx.update(pRefs[id], upd);
    if (cameBack && !(totalStock(orig) > 0) && totalStock(working[id]) > 0) cameBack.add(id);
  });
}

// Lower a product's activeOrderCount (see firestore.rules' /products delete rule) by an order's
// own per-line quantities, the moment it is no longer "still possibly needing this product" -
// SHIPPED -> COMPLETED (confirm-delivery, or a dispute resolved in the seller's favour). The
// cancel/remove-item side of this same bookkeeping lives inside restoreOrderStock just above,
// right next to the soldCount reversal it already does - this is that function's counterpart for
// the OTHER way an order stops being active. Does its reads before any write so a caller's
// transaction can call this first and write afterwards (Firestore requires every read before any
// write in one transaction).
async function releaseActiveOrderCount(tx, o) {
  let lines = null;
  try { const parsed = JSON.parse(o.itemsJson || '[]'); if (Array.isArray(parsed) && parsed.length) lines = parsed; } catch (_) {}
  if (!lines) lines = [{ productId: o.productId, quantity: o.quantity }];
  const qty = {};
  lines.forEach((l) => { qty[l.productId] = (qty[l.productId] || 0) + (l.quantity || 0); });
  const ids = Object.keys(qty).filter((id) => qty[id]);
  if (!ids.length) return;
  const refs = ids.map((id) => db.doc(`products/${id}`));
  const snaps = await Promise.all(refs.map((r) => tx.get(r)));
  snaps.forEach((snap, i) => {
    if (!snap.exists) return;
    const current = snap.data().activeOrderCount || 0;
    tx.update(refs[i], { activeOrderCount: Math.max(0, current - qty[ids[i]]) });
  });
}

app.post('/api/orders/initialize', strictLimit, blockDuringMaintenance, auth, async (req, res) => {
  const { productId } = req.body;
  const qty = Number(req.body.quantity);
  // okId: the id goes straight into a document path below, so it must be one plain id - never
  // something with a "/" in it, which would point this at some other document entirely (a review
  // under a product, say) and read that as if it were the listing. Security audit 2026-11-25.
  if (!okId(productId) || !Number.isInteger(qty) || qty < 1 || qty > 100)
    return fail(res, 400, 'bad input');
  let variant = clip(req.body.variant, 300);

  const deliveryAddress = clip(req.body.deliveryAddress, 500);
  if (deliveryAddress.length < 10) return fail(res, 400, 'delivery address required');
  const buyerPhone = clip(req.body.buyerPhone, 30);
  const deliveryState = clip(req.body.deliveryState, 40);

  const pSnap = await db.doc(`products/${productId}`).get();
  if (!pSnap.exists) return fail(res, 404, 'product not found');
  const p = pSnap.data();
  if (listingOffSale(p)) return fail(res, 400, 'product unavailable');
  if (p.sellerId === req.uid) return fail(res, 400, 'cannot buy own product');
  // sellerId is always the page's OWNER (see the Kotlin "Sell as" dialogs), so the check above
  // alone misses an admin/editor buying from their own page's shop - block that too, mainly so a
  // team member can't farm a verifiedPurchase review (/api/reviews requires o.buyerId === the
  // reviewer) for their own page's product.
  if (p.isPageShop && p.pageId) {
    const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${p.pageId}`).get(), pageTeamRef(p.pageId).get()]);
    if (pgSnap.exists && pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid)) return fail(res, 400, "You help run this page, so you can't buy its own product.");
    // ownerBanned mirrors the sellingDisabled check below, but for a Page whose owner has been
    // fully banned (setBan -> syncPageOwnerBan) rather than just selling-disabled - without this,
    // the page's listing stayed buyable forever even though its owner can never sign back in to
    // accept/ship it, leaving every such order stuck until the accept-window sweep auto-cancels
    // and refunds it. Found by a security audit.
    if (pgSnap.exists && pgSnap.data().ownerBanned === true) return fail(res, 400, 'This page is not accepting new orders right now.');
  }
  const sellerSnap = await db.doc(`users/${p.sellerId}`).get();
  if (sellerSnap.exists && sellerSnap.data().sellingDisabled === true) return fail(res, 400, 'This seller is not accepting new orders right now.');
  // A fully banned seller (not just selling-disabled) can never sign back in to accept/ship an
  // order either - same reasoning as ownerBanned above, for a personal (non-page) listing.
  // Found by a security audit.
  if (sellerSnap.exists && sellerSnap.data().banned === true) return fail(res, 400, 'This seller is not accepting new orders right now.');
  // Same message as the checks just above on purpose - it must not be able to tell a buyer WHY a
  // seller is unavailable to them (banned, paused, or a block in either direction all look
  // identical from here). Found by a security audit.
  if (await isBlockedPair(req.uid, p.sellerId)) return fail(res, 400, 'This seller is not accepting new orders right now.');
  // A product with variants (Size/Color/...) must have ONE of them chosen before it can be bought
  // at all - "out of stock" otherwise would be misleading (the PRODUCT may have stock; this
  // specific, unselected line doesn't mean anything).
  // And a listing WITHOUT variants has no option to choose: whatever text arrived under that name is
  // dropped here rather than copied onto the order for the seller to read as if it meant something
  // (see cart-initialize below for what such text could also be used for there).
  if (!parseVariants(p.variantsJson)) variant = '';
  if (parseVariants(p.variantsJson) && !variant) return fail(res, 400, 'Please choose an option (e.g. size/color) first.');
  const avail = stockFor(p, variant);
  if (avail !== null && avail < qty) return fail(res, 400, 'out of stock');
  if (typeof p.priceNgn !== 'number' || !(p.priceNgn > 0) || p.priceNgn > 50_000_000) return fail(res, 400, 'product has no valid price');

  // The seller turned on real GIG Logistics courier delivery for this listing (see shipViaGigLogistics
  // on Product) - so the buyer must have chosen their own nearest GIGL branch for it to ship to. The
  // Kotlin checkout UI always shows that picker first when this is true; this check only catches a
  // client bug or a stale app build, never a normal path.
  const needsGigl = p.shipViaGigLogistics === true;
  const buyerGiglStationId = clip(req.body.buyerGiglStationId, 40);
  const buyerGiglStationName = clip(req.body.buyerGiglStationName, 100);
  const buyerGiglStateName = clip(req.body.buyerGiglStateName, 60);
  // "HOME" (deliver to the deliveryAddress already required above, for every order) is the new
  // alternative to the buyer picking a branch - see quoteGiglDelivery()'s own comment.
  const buyerGiglPickupMode = clip(req.body.buyerGiglPickupMode, 10) === 'HOME' ? 'HOME' : 'BRANCH';
  if (needsGigl && !buyerGiglStationId && buyerGiglPickupMode !== 'HOME') return fail(res, 400, 'Please choose your GIG Logistics delivery branch or address.');

  const uSnap = await db.doc(`users/${req.uid}`).get();
  const buyerName = clip((uSnap.exists && (uSnap.data().displayName || uSnap.data().username)) || 'Buyer', 100);

  // A price the SELLER agreed to in chat (message accepted by the other party; Firestore rules make that
  // impossible to fake) replaces the list price. Never trust a price sent by the app.
  let unitPriceKobo = Math.round(p.priceNgn * 100);
  let offerPath = null;
  // A negotiated price was agreed for ONE item: it never applies to a bigger quantity.
  const offer = qty === 1 ? await findAcceptedOffer(req.uid, productId, p) : null;
  if (offer) { unitPriceKobo = Math.round(offer.price * 100); offerPath = offer.path; }
  const subtotalKobo = unitPriceKobo * qty;
  let deliveryFeeNgn = Number(p.deliveryFeeNgn) || 0;
  // GIGL fully replaces the flat/zone fee for this listing - see quoteGiglDelivery()'s own comment.
  let sellerGiglStationId = '', sellerGiglStationName = '', sellerGiglStateName = '';
  let sellerGiglPickupMode = 'BRANCH', sellerGiglHomeAddressJson = '';
  let giglVehicleType = null, giglPickUpOptions = null;
  // Captured into its own const (not just inlined below) so it can ALSO be snapshotted onto
  // pending_checkouts/the order, same reasoning as every other GIGL field there - Task D's real
  // shipment-creation call must send GIGL the exact same weight this quote used, not whatever the
  // product's current weightKg happens to be by ship time (which could since have changed, or the
  // product could even be deleted by then).
  const totalWeightKg = (Number(p.weightKg) || 1) * qty;
  // A seller MAY describe a listing by a real box size instead of plain weight (see
  // giglGetPackageTypes/ giglBoxLengthCm etc. on Product) - but its exact Length/Height/Width only
  // describes ONE unit of ONE product. The instant two or more of that box end up in the same
  // parcel (qty>1 here, or several different products combined - see cart-initialize below), "the
  // shipment's dimensions" has no honest single answer (stacking boxes isn't a simple sum), so
  // this only ever applies at qty===1 - any other quantity quietly falls back to plain weight,
  // exactly like every listing that never set a box size at all.
  const useBoxDims = qty === 1 && Number(p.giglBoxLengthCm) > 0 && Number(p.giglBoxHeightCm) > 0 && Number(p.giglBoxWidthCm) > 0;
  const packageLengthCm = useBoxDims ? Number(p.giglBoxLengthCm) : null;
  const packageHeightCm = useBoxDims ? Number(p.giglBoxHeightCm) : null;
  const packageWidthCm = useBoxDims ? Number(p.giglBoxWidthCm) : null;
  if (needsGigl) {
    const gq = await quoteGiglDelivery({
      sellerId: p.sellerId, buyerGiglStationId, buyerGiglStationName, buyerGiglStateName,
      buyerGiglPickupMode, buyerHomeAddress: deliveryAddress,
      totalWeightKg, totalValueNgn: subtotalKobo / 100, itemName: p.title,
      packageLengthCm, packageHeightCm, packageWidthCm,
    });
    if (!gq.ok) return fail(res, gq.status, gq.message);
    deliveryFeeNgn = gq.deliveryFeeNgn;
    sellerGiglStationId = gq.sellerGiglStationId; sellerGiglStationName = gq.sellerGiglStationName; sellerGiglStateName = gq.sellerGiglStateName;
    sellerGiglPickupMode = gq.sellerGiglPickupMode; sellerGiglHomeAddressJson = gq.sellerGiglHomeAddressJson;
    giglVehicleType = gq.giglVehicleType; giglPickUpOptions = gq.giglPickUpOptions;
  } else {
    const zones = parseDeliveryZones(p.deliveryZonesJson);
    if (zones) {
      if (!NG_STATES.includes(deliveryState)) return fail(res, 400, 'Please choose a delivery address in a Nigerian state.');
      const zoneFee = zones[deliveryState] !== undefined ? zones[deliveryState] : zones['*'];
      if (zoneFee === undefined) return fail(res, 400, 'The seller does not deliver to ' + deliveryState + '.');
      deliveryFeeNgn = zoneFee;
    }
  }
  const deliveryKobo = Math.min(Math.max(0, Math.round(deliveryFeeNgn * 100)), 500_000_00);
  const cfg = await getSettings();
  // The Buyer Protection fee comes from the admin panel and from nowhere else: with no saved fee
  // there is no price to charge, so no payment is opened (see ADMIN_ONLY_SETTINGS).
  if (feesNotSet(res, cfg, ['escrowPercent', 'escrowFlatNgn'], 'Checkout')) return;
  if (subtotalKobo < Math.round(cfg.minOrderNgn * 100)) return fail(res, 400, 'Order too small: the minimum order is ₦' + cfg.minOrderNgn.toLocaleString('en-NG'));
  if (subtotalKobo > Math.round(cfg.maxOrderNgn * 100)) return fail(res, 400, 'Order too big: the maximum order is ₦' + cfg.maxOrderNgn.toLocaleString('en-NG'));
  const escrowKobo = Math.round(subtotalKobo * cfg.escrowPercent / 100) + Math.round(cfg.escrowFlatNgn * 100);
  const totalKobo = subtotalKobo + deliveryKobo + escrowKobo;
  const reference = `ORD-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  // Only a short http(s) thumbnail is copied into the order (never base64 blobs: 1 MiB doc limit).
  // Prefer the exact photo the seller tagged for this colour (so the seller doesn't glance at the
  // order later and ship the wrong one) and fall back to the product's default photo otherwise.
  // firstMediaUrl (not a plain split(',')) also copes with imageUrlsJson stored as a JSON array
  // (["url1","url2"]) rather than a comma-separated string - see its own comment below.
  const defaultImage = firstMediaUrl(p.imageUrlsJson);
  const productImage = clip(imageForVariant(p, variant) || defaultImage, 2000);

  const init = await paystack('POST', '/transaction/initialize', {
    email: req.email, amount: totalKobo, currency: 'NGN', reference,
    metadata: { buyerId: req.uid, productId },
  });
  if (!init.ok) return fail(res, 502, 'Payment provider: ' + clip((init.json && init.json.message) || (init.networkError ? 'network error' : 'rejected'), 120));

  await db.doc(`pending_checkouts/${reference}`).set({
    buyerId: req.uid, buyerName, buyerEmail: req.email, buyerPhone,
    sellerId: p.sellerId, sellerName: clip(p.isPageShop ? (p.pageName || p.sellerName) : p.sellerName, 100),
    isPageShop: p.isPageShop === true, pageId: p.pageId || null, pageName: p.pageName || null,
    productId, productTitle: clip(p.title, 200), productImage, variant,
    quantity: qty, deliveryAddress, deliveryState, offerPath,
    unitPriceKobo, subtotalKobo, deliveryKobo, escrowKobo, totalKobo,
    shipViaGigLogistics: needsGigl, buyerGiglStationId, buyerGiglStationName, buyerGiglStateName, buyerGiglPickupMode,
    // Seller's pickup mode/station (or home address) + the EXACT vehicleType/pickUpOptions this
    // quote used - task D (real shipment creation) must replay these same values at capture time
    // or GIGL's price will not match this quote (see giglQuoteDeliveryPrice's own comment in gigl.js).
    sellerGiglPickupMode, sellerGiglStationId, sellerGiglStationName, sellerGiglStateName, sellerGiglHomeAddressJson,
    giglVehicleType, giglPickUpOptions, giglTotalWeightKg: totalWeightKg,
    giglPackageLengthCm: packageLengthCm, giglPackageHeightCm: packageHeightCm, giglPackageWidthCm: packageWidthCm,
    status: 'INITIATED', createdAt: nowMs(),
  });
  // Client opens Paystack Inline with access_code ONLY (the amount is locked server-side)
  res.json({ reference, accessCode: init.json.data.access_code, totalKobo, offerApplied: !!offerPath, unitPriceNgn: unitPriceKobo / 100 });
});

// A page-shop cart: several products from ONE seller, paid for in ONE payment, become ONE order (see
// onChargeSuccess) — so the seller sees and accepts the whole purchase at once, exactly like a real shop till.
const MAX_CART_ITEMS = 20;
app.post('/api/orders/cart-initialize', strictLimit, blockDuringMaintenance, auth, async (req, res) => {
  const raw = Array.isArray(req.body.items) ? req.body.items.slice(0, MAX_CART_ITEMS) : [];
  if (!raw.length) return fail(res, 400, 'Your cart is empty.');
  const deliveryAddress = clip(req.body.deliveryAddress, 500);
  if (deliveryAddress.length < 10) return fail(res, 400, 'delivery address required');
  const buyerPhone = clip(req.body.buyerPhone, 30);
  const deliveryState = clip(req.body.deliveryState, 40);

  const uSnap = await db.doc(`users/${req.uid}`).get();
  const buyerName = clip((uSnap.exists && (uSnap.data().displayName || uSnap.data().username)) || 'Buyer', 100);

  const seen = new Set(), lines = [], offersUsed = new Set();
  for (const it of raw) {
    const productId = it && it.productId;
    const qty = Number(it && it.quantity);
    let variant = clip(it && it.variant, 300);
    if (!okId(productId) || !Number.isInteger(qty) || qty < 1 || qty > 100) return fail(res, 400, 'bad item in cart');   // okId: see /api/orders/initialize above
    const pSnap = await db.doc(`products/${productId}`).get();
    if (!pSnap.exists) return fail(res, 404, 'An item in your cart is no longer available.');
    const p = pSnap.data();
    // A listing with no variants is ONE thing with ONE stock number, whatever "variant" text a request
    // puts beside it. The duplicate check below used to run on the raw text, before the listing was
    // even read: the same plain product sent twice with two made-up variant names looked like two
    // different items, each line then passed the stock check on its own, and an order for more than
    // the seller has could be paid for (with the made-up text copied onto it). The text is dropped
    // first, so the second line is seen for what it is.
    if (!parseVariants(p.variantsJson)) variant = '';
    // Keyed by product+variant, not just product: "Blue, M" and "Red, L" of the SAME product are
    // two legitimate separate lines, only the exact same product+variant twice is a real duplicate.
    const dedupKey = productId + '|' + variant;
    if (seen.has(dedupKey)) return fail(res, 400, 'The same item is in your cart twice.');
    seen.add(dedupKey);
    const name = clip(p.title, 60) || 'An item';
    if (listingOffSale(p)) return fail(res, 400, `${name} is no longer available.`);
    if (p.sellerId === req.uid) return fail(res, 400, 'You cannot buy your own product.');
    if (p.isPageShop && p.pageId) {
      const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${p.pageId}`).get(), pageTeamRef(p.pageId).get()]);
      if (pgSnap.exists && pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid)) return fail(res, 400, `You help run the page selling ${name}, so you can't buy it.`);
      // Same reasoning as the matching check in /api/orders/initialize above - found by a security audit.
      if (pgSnap.exists && pgSnap.data().ownerBanned === true) return fail(res, 400, `${name} is not available for purchase right now.`);
    }
    if (parseVariants(p.variantsJson) && !variant) return fail(res, 400, `Please choose an option (e.g. size/color) for ${name}.`);
    const avail = stockFor(p, variant);
    if (avail !== null && avail < qty) return fail(res, 400, `${name} does not have ${qty} in stock.`);
    if (typeof p.priceNgn !== 'number' || !(p.priceNgn > 0) || p.priceNgn > 50_000_000) return fail(res, 400, `${name} has no valid price.`);
    let unitPriceKobo = Math.round(p.priceNgn * 100), offerPath = null;
    const offer = qty === 1 ? await findAcceptedOffer(req.uid, productId, p) : null;
    // One agreed price is for ONE item: two options of the same listing (say Size S and Size M, one
    // of each) are two lines, and the second pays the list price. Until 27 November 2026 both lines
    // found the same agreement and both got its price - and paying marked it used only once.
    if (offer && !offersUsed.has(offer.path)) { unitPriceKobo = Math.round(offer.price * 100); offerPath = offer.path; offersUsed.add(offer.path); }
    const subtotalKobo = unitPriceKobo * qty;
    // Delivery pricing happens in a second pass below, once we know whether the WHOLE cart ships
    // as one GIGL parcel (see needsGigl below) - a line's own deliveryFeeNgn/deliveryZonesJson
    // only matter when it doesn't, and computing them here (before we know that) risks wrongly
    // rejecting the checkout over a non-GIGL line's zones when the order is about to travel by
    // GIGL anyway. _raw*/name are only needed for that second pass, then stripped before the order
    // is written - see the pending_checkouts write below.
    // Same colour-specific photo preference as single-item checkout above - see imageForVariant.
    const defaultImage = firstMediaUrl(p.imageUrlsJson);
    const productImage = clip(imageForVariant(p, variant) || defaultImage, 2000);
    lines.push({
      productId, productTitle: clip(p.title, 200), productImage, quantity: qty, variant,
      sellerId: p.sellerId, sellerName: clip(p.isPageShop ? (p.pageName || p.sellerName) : p.sellerName, 100),
      isPageShop: p.isPageShop === true, pageId: p.pageId || null, pageName: p.pageName || null,
      unitPriceKobo, subtotalKobo, deliveryKobo: 0, offerPath,
      shipViaGigLogistics: p.shipViaGigLogistics === true,
      weightKg: Number(p.weightKg) || 1,
      // Only ever actually used when this ends up the cart's ONE line at qty 1 - see useBoxDims
      // below for why (same reasoning as initialize's own useBoxDims, just re-checked here for
      // the cart shape: several lines, or several of one line, can't share one box's dimensions).
      giglBoxLengthCm: Number(p.giglBoxLengthCm) || null, giglBoxHeightCm: Number(p.giglBoxHeightCm) || null, giglBoxWidthCm: Number(p.giglBoxWidthCm) || null,
      _rawDeliveryFeeNgn: Number(p.deliveryFeeNgn) || 0, _rawDeliveryZonesJson: p.deliveryZonesJson, _rawName: name,
    });
  }
  if (new Set(lines.map((l) => l.sellerId)).size > 1)
    return fail(res, 400, 'All items in one order must be from the same seller.');
  // Everything in this cart ships together in one trip to one address, so if ANY line is GIGL-enabled
  // the whole order travels by GIGL and needs the buyer's chosen branch - see the matching check in
  // /api/orders/initialize above.
  const needsGigl = lines.some((l) => l.shipViaGigLogistics);
  const buyerGiglStationId = clip(req.body.buyerGiglStationId, 40);
  const buyerGiglStationName = clip(req.body.buyerGiglStationName, 100);
  const buyerGiglStateName = clip(req.body.buyerGiglStateName, 60);
  // "HOME" (deliver to the deliveryAddress already required above, for every order) is the new
  // alternative to the buyer picking a branch - see quoteGiglDelivery()'s own comment.
  const buyerGiglPickupMode = clip(req.body.buyerGiglPickupMode, 10) === 'HOME' ? 'HOME' : 'BRANCH';
  if (needsGigl && !buyerGiglStationId && buyerGiglPickupMode !== 'HOME') return fail(res, 400, 'Please choose your GIG Logistics delivery branch or address.');
  const sellerSnap = await db.doc(`users/${lines[0].sellerId}`).get();
  if (sellerSnap.exists && sellerSnap.data().sellingDisabled === true) return fail(res, 400, 'This seller is not accepting new orders right now.');
  // Same reasoning as the matching check in /api/orders/initialize above - found by a security audit.
  if (sellerSnap.exists && sellerSnap.data().banned === true) return fail(res, 400, 'This seller is not accepting new orders right now.');
  // Same reasoning as the matching check in /api/orders/initialize above - every line is already
  // confirmed to share this one seller (the single-seller check just above), so one lookup covers
  // the whole cart. Found by a security audit.
  if (await isBlockedPair(req.uid, lines[0].sellerId)) return fail(res, 400, 'This seller is not accepting new orders right now.');
  const subtotalKobo = lines.reduce((s, l) => s + l.subtotalKobo, 0);

  // Delivery pricing, second pass - either ONE combined GIGL quote for the whole parcel (GIGL fully
  // replaces every line's own flat/zone fee - see quoteGiglDelivery()'s comment, even for a line
  // that individually has shipViaGigLogistics off, since the whole cart ships together), or each
  // line's own flat/zone fee exactly as before. The combined GIGL fee is split across lines
  // proportional to subtotal share, same idiom as the escrow split below, purely so each line still
  // carries a sensible deliveryKobo for display and for a later partial refund if the seller can't
  // fulfil every item (see the existing per-line refund math elsewhere in this file) - GIGL itself
  // only ever sees ONE shipment, this split is Salog's own bookkeeping.
  let sellerGiglStationId = '', sellerGiglStationName = '', sellerGiglStateName = '';
  let sellerGiglPickupMode = 'BRANCH', sellerGiglHomeAddressJson = '';
  let giglVehicleType = null, giglPickUpOptions = null;
  // Declared out here (not with its own const inside the if-block below) because the
  // pending_checkouts write further down, after this if/else closes, needs to read it too - a
  // bug fixed 2026-11-13: it was previously a `const` scoped INSIDE the if(needsGigl) block only,
  // so that later read threw "totalWeightKg is not defined" and crashed EVERY GIGL-enabled cart
  // checkout with a 500, right after Paystack's own initialize call and before the buyer ever saw
  // the payment sheet (no card was ever charged - just a broken checkout for any cart with a GIGL
  // item in it).
  let totalWeightKg = 0;
  // A chosen box size only ever describes ONE unit of ONE product - see /api/orders/initialize's
  // own useBoxDims comment. A cart can combine several lines, or several of one line, into ONE
  // GIGL shipment (see "everything ships together" above), so this only applies when the WHOLE
  // cart amounts to exactly one unit of one box-sized product - any other shape (more lines, or
  // more than 1 of this one) falls back to plain summed weight, exactly as before this feature.
  const singleLine = lines.length === 1 ? lines[0] : null;
  const useBoxDims = !!singleLine && singleLine.quantity === 1 && singleLine.giglBoxLengthCm > 0 && singleLine.giglBoxHeightCm > 0 && singleLine.giglBoxWidthCm > 0;
  const packageLengthCm = useBoxDims ? singleLine.giglBoxLengthCm : null;
  const packageHeightCm = useBoxDims ? singleLine.giglBoxHeightCm : null;
  const packageWidthCm = useBoxDims ? singleLine.giglBoxWidthCm : null;
  if (needsGigl) {
    totalWeightKg = lines.reduce((s, l) => s + l.weightKg * l.quantity, 0);
    const itemName = lines.map((l) => l.productTitle).join(', ').slice(0, 100);
    const gq = await quoteGiglDelivery({
      sellerId: lines[0].sellerId, buyerGiglStationId, buyerGiglStationName, buyerGiglStateName,
      buyerGiglPickupMode, buyerHomeAddress: deliveryAddress,
      totalWeightKg, totalValueNgn: subtotalKobo / 100, itemName,
      packageLengthCm, packageHeightCm, packageWidthCm,
    });
    if (!gq.ok) return fail(res, gq.status, gq.message);
    sellerGiglStationId = gq.sellerGiglStationId; sellerGiglStationName = gq.sellerGiglStationName; sellerGiglStateName = gq.sellerGiglStateName;
    sellerGiglPickupMode = gq.sellerGiglPickupMode; sellerGiglHomeAddressJson = gq.sellerGiglHomeAddressJson;
    giglVehicleType = gq.giglVehicleType; giglPickUpOptions = gq.giglPickUpOptions;
    const combinedDeliveryKobo = Math.min(Math.max(0, Math.round(gq.deliveryFeeNgn * 100)), 500_000_00);
    let left = combinedDeliveryKobo;
    lines.forEach((l, i) => {
      l.deliveryKobo = i === lines.length - 1 ? left : (subtotalKobo > 0 ? Math.round(combinedDeliveryKobo * l.subtotalKobo / subtotalKobo) : 0);
      left -= l.deliveryKobo;
    });
  } else {
    // ONE delivery for the whole cart: it is one seller sending one parcel to one address, so the buyer
    // pays the dearest of the lines' delivery fees once - the same as buying several of one listing
    // (one fee, whatever the quantity). Until 27 November 2026 every line paid its own fee: three
    // items from one shop at N1,500 delivery each cost N4,500 to deliver one parcel. Split across
    // the lines like the GIGL fee above (bookkeeping, for a partial refund).
    let dearestKobo = 0;
    for (const l of lines) {
      let deliveryFeeNgn = l._rawDeliveryFeeNgn;
      const zones = parseDeliveryZones(l._rawDeliveryZonesJson);
      if (zones) {
        if (!NG_STATES.includes(deliveryState)) return fail(res, 400, 'Please choose a delivery address in a Nigerian state.');
        const zoneFee = zones[deliveryState] !== undefined ? zones[deliveryState] : zones['*'];
        if (zoneFee === undefined) return fail(res, 400, `${l._rawName} does not deliver to ${deliveryState}.`);
        deliveryFeeNgn = zoneFee;
      }
      // the line's own fee is kept with it: if the seller later removes the dearest line, the parcel
      // that is left costs what ITS dearest line says (see /api/orders/:id/accept)
      l.ownDeliveryKobo = Math.min(Math.max(0, Math.round(deliveryFeeNgn * 100)), 500_000_00);
      dearestKobo = Math.max(dearestKobo, l.ownDeliveryKobo);
    }
    let left = dearestKobo;
    lines.forEach((l, i) => {
      l.deliveryKobo = i === lines.length - 1 ? left : (subtotalKobo > 0 ? Math.round(dearestKobo * l.subtotalKobo / subtotalKobo) : 0);
      left -= l.deliveryKobo;
    });
  }
  // giglBoxLengthCm/HeightCm/WidthCm were only ever scratch state to compute useBoxDims above -
  // the three top-level packageLengthCm/HeightCm/WidthCm constants already carry whatever matters
  // from here on, so these per-line copies are stripped same as the _raw* fields.
  lines.forEach((l) => { delete l._rawDeliveryFeeNgn; delete l._rawDeliveryZonesJson; delete l._rawName; delete l.giglBoxLengthCm; delete l.giglBoxHeightCm; delete l.giglBoxWidthCm; });
  const deliveryKobo = lines.reduce((s, l) => s + l.deliveryKobo, 0);
  const cfg = await getSettings();
  // The Buyer Protection fee comes from the admin panel and from nowhere else: with no saved fee
  // there is no price to charge, so no payment is opened (see ADMIN_ONLY_SETTINGS).
  if (feesNotSet(res, cfg, ['escrowPercent', 'escrowFlatNgn'], 'Checkout')) return;
  if (subtotalKobo < Math.round(cfg.minOrderNgn * 100)) return fail(res, 400, 'Order too small: the minimum order is ₦' + cfg.minOrderNgn.toLocaleString('en-NG'));
  if (subtotalKobo > Math.round(cfg.maxOrderNgn * 100)) return fail(res, 400, 'Order too big: the maximum order is ₦' + cfg.maxOrderNgn.toLocaleString('en-NG'));
  const escrowKobo = Math.round(subtotalKobo * cfg.escrowPercent / 100) + Math.round(cfg.escrowFlatNgn * 100);
  const totalKobo = subtotalKobo + deliveryKobo + escrowKobo;
  const reference = `ORD-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

  // Split the one escrow fee across the lines (proportional to each item's share of the subtotal) so every
  // order keeps its own escrowFeeNgn, and the existing per-order payout math needs no change.
  let escrowLeft = escrowKobo;
  lines.forEach((l, i) => {
    l.escrowKobo = i === lines.length - 1 ? escrowLeft : (subtotalKobo > 0 ? Math.round(escrowKobo * l.subtotalKobo / subtotalKobo) : 0);
    escrowLeft -= l.escrowKobo;
    l.totalKobo = l.subtotalKobo + l.deliveryKobo + l.escrowKobo;
  });

  const init = await paystack('POST', '/transaction/initialize', {
    email: req.email, amount: totalKobo, currency: 'NGN', reference,
    metadata: { buyerId: req.uid, cart: true, items: lines.length },
  });
  if (!init.ok) return fail(res, 502, 'Payment provider: ' + clip((init.json && init.json.message) || (init.networkError ? 'network error' : 'rejected'), 120));

  await db.doc(`pending_checkouts/${reference}`).set({
    buyerId: req.uid, buyerName, buyerEmail: req.email, buyerPhone,
    deliveryAddress, deliveryState, isCart: true, items: lines,
    subtotalKobo, deliveryKobo, escrowKobo, totalKobo,
    shipViaGigLogistics: needsGigl, buyerGiglStationId, buyerGiglStationName, buyerGiglStateName, buyerGiglPickupMode,
    sellerGiglPickupMode, sellerGiglStationId, sellerGiglStationName, sellerGiglStateName, sellerGiglHomeAddressJson,
    giglVehicleType, giglPickUpOptions, giglTotalWeightKg: totalWeightKg,
    giglPackageLengthCm: packageLengthCm, giglPackageHeightCm: packageHeightCm, giglPackageWidthCm: packageWidthCm,
    status: 'INITIATED', createdAt: nowMs(),
  });
  res.json({ reference, accessCode: init.json.data.access_code, totalKobo });
});

// The client polls Firestore directly for the order doc after paying; if that times out, it calls this
// ONCE to find out WHY instead of retrying forever against a reference that will never get an order -
// onChargeSuccess() below has several branches (stock ran out between payment and webhook, product
// unavailable, a negotiated price already used, the checkout session expired) that refund the buyer and
// deliberately never create an order doc at all, which otherwise looks identical to "just still confirming".
app.get('/api/orders/checkout-status', strictLimit, auth, async (req, res) => {
  const reference = String(req.query.reference || '').trim();
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(reference)) return fail(res, 400, 'bad reference');
  let snap = await db.doc(`pending_checkouts/${reference}`).get();
  if (!snap.exists) return fail(res, 404, 'not found');
  let c = snap.data();
  if (c.buyerId !== req.uid) return fail(res, 403, 'forbidden');
  // By the time the client calls this, it has already waited ~65s for the webhook and heard nothing -
  // normally that means the webhook is simply late (e.g. the server had to wake up from an idle sleep to
  // even receive it), and the background sweep catches it within 10 minutes regardless. But that sweep
  // runs on a setInterval timer, which only ticks while the server process is alive - on an idle-sleeping
  // server it does NOT fire on a wall-clock schedule, only whenever something next wakes the process. So
  // rather than ask the buyer to sit through however long that takes, ask Paystack directly, right now,
  // and finish the job ourselves if it already succeeded - the exact same idempotent path the webhook and
  // the sweep both use, just triggered on demand instead of waited for.
  if (c.status === 'INITIATED') {
    try {
      const v = await paystack('GET', `/transaction/verify/${encodeURIComponent(reference)}`);
      if (v.ok && v.json.data && v.json.data.status === 'success') {
        await onChargeSuccess(v.json.data);
        snap = await db.doc(`pending_checkouts/${reference}`).get();
        c = snap.data() || c;
      }
    } catch (e) { console.warn('checkout-status on-demand verify', reference, e.message); }
  }
  res.json({ status: c.status || '', reason: c.reason || '' });
});

// ---------------------------------------------------------------
// 3. CONFIRM DELIVERY: release escrow to seller wallet (atomic, idempotent)
// ---------------------------------------------------------------
// Payout = subtotal + delivery fee, EXCEPT for a GIGL-shipped order: there, Salog itself owes
// GIG Logistics for the real delivery (see gigl.js's header comment on the signed SLA/Ecommerce
// Agreement - that billing happens outside this app entirely) using the SAME deliveryFeeNgn the
// buyer was charged here, so that part is retained by the platform rather than handed to the
// seller too. Before 2026-11-13 this always paid subtotal+delivery to the seller regardless of
// shipping method - found by a full money-flow audit and confirmed with the user that Salog,
// not the seller, should keep the GIGL delivery fee on a GIGL-shipped order. Shared by
// releaseOrder() and resolve-dispute's release branch below so the two can never drift apart.
function sellerPayoutNgn(o) {
  const payoutBeforeDelivery = o.shipViaGigLogistics === true ? o.subtotalNgn : o.totalNgn - o.escrowFeeNgn;
  return Math.round(payoutBeforeDelivery * 100) / 100;
}

// How the money of ONE order divides, in kobo - for the admin's reports only; nothing is ever paid
// from this. The seller's part is exactly what sellerPayoutNgn() above would credit (the one rule,
// never a second copy of it). For an order shipped by GIG Logistics the delivery fee is not the
// seller's: it is what Salog owes GIG. What is left is Salog's own Buyer Protection fee. The three
// parts always add up to the order's total.
// An order written before `subtotalNgn` existed has no recorded price of the goods, so for a GIG order
// like that the seller's part is worked out as total - fee - delivery instead.
// addsUp is false when the order's own numbers do not agree with each other (goods + delivery + fee
// is not its total, or a part comes out below zero): such an order is still counted, and named.
function orderMoneySplit(o) {
  const k = (ngn) => Math.round((Number(ngn) || 0) * 100);
  const totalKobo = k(o.totalNgn), feeKobo = k(o.escrowFeeNgn), deliveryKobo = k(o.deliveryFeeNgn);
  const gig = o.shipViaGigLogistics === true;
  const pay = sellerPayoutNgn(o);
  const sellerKobo = Number.isFinite(pay) ? k(pay) : totalKobo - feeKobo - (gig ? deliveryKobo : 0);
  const gigKobo = gig ? totalKobo - feeKobo - sellerKobo : 0;
  const addsUp = sellerKobo >= 0 && gigKobo >= 0 && feeKobo >= 0 && sellerKobo + gigKobo + feeKobo === totalKobo
    && (typeof o.subtotalNgn !== 'number' || k(o.subtotalNgn) + deliveryKobo + feeKobo === totalKobo);
  return { totalKobo, sellerKobo, gigKobo, feeKobo, gig, addsUp };
}

async function releaseOrder(orderId, { buyerId = null } = {}) {
  const oRef = db.doc(`orders/${orderId}`);
  let rel = null;
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(oRef);
    if (!snap.exists) throw new Error('not found');
    const o = snap.data();
    if (buyerId && o.buyerId !== buyerId) throw new Error('forbidden');
    if (o.status !== 'SHIPPED' || o.escrowStatus !== 'LOCKED') throw new Error('invalid state');
    // Wallet read moved here, BEFORE releaseActiveOrderCount(tx, o)'s own reads+writes below - a full
    // financial-ledger audit added this so the ledger entry further down can record previousBalanceNgn.
    // Firestore requires every read in a transaction before any write in that SAME transaction (the real
    // Admin SDK throws synchronously if you get() after an earlier set()/update(); the state guard above
    // already made this release's OWN order-level idempotency, so this read adds nothing to that - it
    // only feeds the ledger entry).
    const wRef = db.doc(`vendor_wallets/${o.sellerId}`);
    const wSnap = await tx.get(wRef);
    const previousBalanceNgn = (wSnap.exists && wSnap.data().availableBalance) || 0;
    await releaseActiveOrderCount(tx, o);   // reads first - Firestore requires this before any write below

    const payout = sellerPayoutNgn(o);
    const t = nowMs();
    rel = { sellerId: o.sellerId, payout, title: o.productTitle };
    tx.update(oRef, { status: 'COMPLETED', escrowStatus: 'RELEASED', completedAt: t, releasedAt: t, updatedAt: t });
    tx.set(wRef,
      { sellerId: o.sellerId, availableBalance: FieldValue.increment(payout),
        totalEarned: FieldValue.increment(payout), updatedAt: t }, { merge: true });
    tx.set(db.doc(`vendor_wallets/${o.sellerId}/ledger/${orderId}`), walletLedgerEntry({
      sellerId: o.sellerId, type: 'ESCROW_RELEASE', direction: 'CREDIT', amountNgn: payout, previousBalanceNgn, orderId,
    }));
    timelineEntry(tx, orderId, {
      status: 'COMPLETED', escrowStatus: 'RELEASED', title: 'Delivery confirmed',
      description: 'Buyer confirmed delivery. Payment released to the seller.', actorName: 'Buyer', actorRole: 'BUYER',
    });
  });
  if (rel) notifyUser(rel.sellerId, { title: 'Payment released', body: `${naira0(rel.payout)} for ${rel.title} is now in your Salog wallet.`, orderId, status: 'COMPLETED', escrowStatus: 'RELEASED', productTitle: rel.title });
}

app.post('/api/orders/:id/confirm-delivery', strictLimit, auth, async (req, res) => {
  try {
    await releaseOrder(req.params.id, { buyerId: req.uid });
    res.json({ ok: true });
  } catch (e) { fail(res, 400, e.message); }
});

// ---------------------------------------------------------------
// 4. DISPUTE (buyer; only while SHIPPED)
// ---------------------------------------------------------------
// Photos a person attaches as proof must be files THEY uploaded to our own storage (images/<their uid>/...).
function cleanEvidenceUrls(list, uid) {
  const cfg = r2Config();
  if (!cfg || !Array.isArray(list)) return [];
  const prefix = cfg.publicUrl + '/images/' + uid + '/';
  return list.filter((u) => typeof u === 'string' && u.length < 600 && u.startsWith(prefix) && !/\s/.test(u)).slice(0, 4);
}

app.post('/api/orders/:id/dispute', strictLimit, auth, async (req, res) => {
  const reason = clip(req.body.reason, 1000);
  if (reason.length < 5) return fail(res, 400, 'please describe the problem');
  const oRef = db.doc(`orders/${req.params.id}`);
  try {
    await db.runTransaction(async (tx) => {
      const o = (await tx.get(oRef)).data();
      if (!o || o.buyerId !== req.uid) throw new Error('forbidden');
      if (o.status !== 'SHIPPED' || o.escrowStatus !== 'LOCKED') throw new Error('invalid state');
      const t = nowMs();
      tx.update(oRef, { status: 'DISPUTED', escrowStatus: 'DISPUTED',
        disputeReason: reason, disputeTimestamp: t, disputedAt: t, updatedAt: t });
      tx.set(db.doc(`disputes/${req.params.id}`), {
        id: req.params.id, orderId: req.params.id, orderNumber: o.orderNumber || req.params.id,
        productTitle: o.productTitle || '', productImage: o.productImage || '', buyerId: o.buyerId, buyerName: o.buyerName || '', buyerPhone: o.buyerPhone || '',
        sellerId: o.sellerId, sellerName: o.sellerName || '', amountNgn: o.totalNgn,
        trackingNumber: o.trackingNumber || '', carrier: o.carrier || '',
        variant: o.variant || '', deliveryAddress: o.deliveryAddress || '', deliveryState: o.deliveryState || '',
        paymentMethod: o.paymentMethod || '', itemsJson: o.itemsJson || '',
        reason, evidenceText: clip(req.body.evidenceText, 2000), evidenceUrls: cleanEvidenceUrls(req.body.evidenceUrls, req.uid), status: 'OPEN', createdAt: t });
      timelineEntry(tx, req.params.id, {
        status: 'DISPUTED', escrowStatus: 'DISPUTED', title: 'Dispute opened',
        description: 'Funds are frozen until Salog support resolves the dispute.', actorName: 'Buyer', actorRole: 'BUYER',
      });
    });
    const od = (await oRef.get()).data() || {};
    notifyUser(od.sellerId, { title: 'Order disputed', body: `The buyer reported a problem with ${od.productTitle || 'an order'}. Funds are frozen until Salog support decides.`, orderId: req.params.id, status: 'DISPUTED', escrowStatus: 'DISPUTED', productTitle: od.productTitle });
    res.json({ ok: true });
  } catch (e) { fail(res, 400, e.message); }
});

// Dispute chat: buyer, seller and Salog support write in one thread (disputes/{id}/messages) until support decides.
const DISPUTE_ADMIN_SENDER = 'salog_support';
async function addDisputeMessage(orderId, { uid, role, name, text, urls }) {
  const dRef = db.doc(`disputes/${orderId}`);
  const d = (await dRef.get()).data();
  if (!d || d.status !== 'OPEN') throw new Error('invalid state');
  if (role === 'BUYER' && d.buyerId !== uid) throw new Error('forbidden');
  if (role === 'SELLER' && d.sellerId !== uid) throw new Error('forbidden');
  const id = crypto.randomUUID();
  const t = nowMs();
  // An admin's message is stored under a fixed label, never the admin's own uid: the buyer and the
  // seller can both read this document, and nothing they are shown ever used that uid (the app goes
  // by senderRole/senderName) - it only told them which account holds admin power. Who really wrote
  // it is in admin_logs. Security audit 2026-11-25.
  await dRef.collection('messages').doc(id).set({ id, senderId: role === 'ADMIN' ? DISPUTE_ADMIN_SENDER : uid, senderRole: role, senderName: clip(name, 80), text, urls, at: t });
  await dRef.set({ lastMessageAt: t, lastMessageRole: role, lastMessageText: clip(text, 140) }, { merge: true });
  const others = role === 'ADMIN' ? [d.buyerId, d.sellerId] : [role === 'BUYER' ? d.sellerId : d.buyerId];
  const who = role === 'ADMIN' ? 'Salog support' : (role === 'BUYER' ? 'The buyer' : 'The seller');
  for (const u of others) notifyUser(u, { title: 'New message about your dispute', body: `${who}: ${clip(text, 120)}`, orderId, status: 'DISPUTED', escrowStatus: 'DISPUTED', productTitle: d.productTitle });
  return id;
}

// ---------------------------------------------------------------
// INTEREST PROFILE: what each person likes, learned from what they do. Feed ranking reads it.
// users/{uid}/interest_profile/profile = { scores (categories), tags, authors, productCats,
//   productWords, productPrices, recent, bought, state, hidden }; older habits fade (half-life 14 days).
// What the marketplace learns (26 November 2026) - so that the order feels like it knows the person:
//   productWords   the words of the titles they look at, save and buy, and the words they search for
//   productPrices  { category: { m: log10 of the naira price they usually look at there, w: how sure } }
//   recent         the listings they showed interest in lately, newest first (for "bought together")
//   bought         what they bought lately, newest first; state: where their last order was delivered
//   hidden         listings they said "not for me" about (POST /api/market/not-interested)
// ---------------------------------------------------------------
const SIGNAL_WEIGHTS = { LIKE: 5, DWELL: 2, SKIP: -2, MEDIA_EXPAND: 3, COMMENT: 6, SHARE: 8, FOLLOW: 10, PRODUCT_VIEW: 2, PV_BUY: 8, NOT_INTERESTED: -15, REPORT: -30, INTEREST_PICK: 15, SEARCH: 1 };
// ...and the ones only the server gives, never taken from a phone (POST /api/signals refuses them): a
// purchase, a listing saved, "not for me" about one listing, what a search found.
// (PURCHASE used to be in the list above, so a phone could send itself "purchases".)
const SERVER_SIGNAL_WEIGHTS = { PURCHASE: 14, SAVE: 6, NOT_FOR_ME: -8, SEARCH_HIT: 4 };
function signalWeight(e) {
  if (e.type === 'VIDEO_WATCH') {
    const s = (Number(e.valueMs) || 0) / 1000, d = (Number(e.durationMs) || 0) / 1000;
    if (s < 1.5) return -3;                                       // a quick swipe away is a "no"
    if (d >= 3) { const r = s / d; return r >= 1.8 ? 8 : r >= 0.9 ? 6 : r >= 0.5 ? 3 : r >= 0.2 ? 1 : -1; }   // watched to the end (or again) is a strong "yes"
    return s < 5 ? 0.5 : s < 15 ? 2 : 4;                          // length unknown: judge by seconds
  }
  return SIGNAL_WEIGHTS[e.type] !== undefined ? SIGNAL_WEIGHTS[e.type] : SERVER_SIGNAL_WEIGHTS[e.type];
}
const interestKey = (k) => String(k || '').toLowerCase().replace(/^#/, '').replace(/[.\/\\*\[\]~`]/g, '').trim().slice(0, 40);
// What the marketplace index knows of one listing: { category, priceNgn, sellerId, title }, or null.
// Set by MARKETPLACE CATALOG below (from memory - no read); until then, and for a listing it does not
// hold, null, and a signal counts only by the category the phone sent.
let productFacts = () => null;
const RECENT_MOST = 20, BOUGHT_MOST = 10, HIDDEN_MOST = 300;
// Returns what the person had bought before these signals (newest first) - for "bought together".
async function applySignals(uid, events) {
  if (!uid || !events.length) return [];
  const ref = db.doc(`users/${uid}/interest_profile/profile`);
  let boughtBefore = [];
  await db.runTransaction(async (tx) => {
    const cur = (await tx.get(ref)).data() || {};
    const t = nowMs();
    const f = Math.pow(0.5, Math.max(0, (t - (cur.decayedAt || t)) / 86400000) / 14);
    const decay = (m) => { const o = {}; for (const k in (m || {})) { const v = Number(m[k]) * f; if (v >= 0.3) o[k] = Math.round(v * 100) / 100; } return o; };
    const scores = decay(cur.scores), tags = decay(cur.tags), authors = decay(cur.authors), productCats = decay(cur.productCats), productWords = decay(cur.productWords);
    const productPrices = {};
    for (const k in (cur.productPrices || {})) {
      const r = cur.productPrices[k], m = Number(r && r.m), w = Number(r && r.w) * f;
      if (Number.isFinite(m) && w >= 0.3) productPrices[k] = { m, w: Math.round(w * 100) / 100 };
    }
    const ids = (a, most) => (Array.isArray(a) ? a.filter((x) => okId(x)) : []).slice(0, most);
    let recent = ids(cur.recent, RECENT_MOST), bought = ids(cur.bought, BOUGHT_MOST), state = typeof cur.state === 'string' ? cur.state : '';
    boughtBefore = bought.slice();
    const bump = (m, k, w) => { if (!k) return; const v = Math.max(0, Math.min(200, (m[k] || 0) + w)); if (v < 0.3) delete m[k]; else m[k] = Math.round(v * 100) / 100; };
    const first = (list, id, most) => [id].concat(list.filter((x) => x !== id)).slice(0, most);
    for (const e of events) {
      const w = signalWeight(e); if (!w) continue;
      if (e.targetType === 'PRODUCT') {
        // what the index knows of the listing comes before what the phone said of it
        const facts = okId(e.targetId) ? productFacts(e.targetId) : null;
        const sellerId = facts ? facts.sellerId : e.authorId;
        const author = sellerId && sellerId !== uid ? interestKey(sellerId) : '';
        const cat = interestKey(facts ? facts.category : e.category);
        bump(productCats, cat, w); bump(authors, author, w * 0.6);
        const said = facts ? interestWords(facts.title) : Array.isArray(e.words) ? e.words.filter((x) => typeof x === 'string').slice(0, 8) : [];
        for (const word of said) bump(productWords, interestKey(word), w * 0.5);
        const price = facts ? Number(facts.priceNgn) : 0;
        if (w > 0 && cat && price > 0) {
          const r = productPrices[cat] || { m: Math.log10(price), w: 0 }, nw = r.w + w;
          productPrices[cat] = { m: Math.round(((r.m * r.w + Math.log10(price) * w) / nw) * 1000) / 1000, w: Math.min(100, Math.round(nw * 100) / 100) };
        }
        if (w > 0 && facts) recent = first(recent, e.targetId, RECENT_MOST);
        if (e.type === 'PURCHASE' && okId(e.targetId)) bought = first(bought, e.targetId, BOUGHT_MOST);
        if (e.type === 'PURCHASE' && NG_STATES.includes(e.state)) state = e.state;
      } else {
        const author = e.authorId && e.authorId !== uid ? interestKey(e.authorId) : '';
        bump(scores, interestKey(e.category), w); for (const tg of (e.tags || []).slice(0, 8)) bump(tags, interestKey(tg), w * 0.5); bump(authors, author, w * 0.6);
      }
    }
    const top = (m, n) => Object.fromEntries(Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, n));
    const topPrices = Object.fromEntries(Object.entries(productPrices).sort((a, b) => b[1].w - a[1].w).slice(0, 20));
    // Everything else on the profile is kept as it was (hidden, written by another route; picked).
    // picked = this person already chose their interests (remembered on the server, so reinstalling the app does not ask again)
    tx.set(ref, Object.assign({}, cur, { scores: top(scores, 40), tags: top(tags, 80), authors: top(authors, 80), productCats: top(productCats, 40),
      productWords: top(productWords, 60), productPrices: topPrices, recent, bought, state,
      decayedAt: t, updatedAt: t, picked: cur.picked === true || events.some((e) => e.type === 'INTEREST_PICK') }));
  });
  return boughtBefore;
}
// "Bought together": co_buys/{productId} = { with: { otherProductId: how many buyers bought both } }.
// One purchase counts against the buyer's last five purchases before it, both ways. Written only
// by the server (no rule lets a phone near it); read for a listing's "similar" and for the
// marketplace's own order (MARKETPLACE CATALOG).
const CO_BUYS_WITH_MOST = 5;
async function noteBoughtTogether(productId, boughtBefore) {
  if (!okId(productId)) return;
  const others = (Array.isArray(boughtBefore) ? boughtBefore : []).filter((x) => okId(x) && x !== productId).slice(0, CO_BUYS_WITH_MOST);
  if (!others.length) return;
  const b = db.batch(), t = nowMs();
  b.set(db.doc(`co_buys/${productId}`), { with: Object.fromEntries(others.map((x) => [x, FieldValue.increment(1)])), updatedAt: t }, { merge: true });
  for (const x of others) b.set(db.doc(`co_buys/${x}`), { with: { [productId]: FieldValue.increment(1) }, updatedAt: t }, { merge: true });
  await b.commit();
}
// The listings most often bought together with these ones ({ id: weight }), the first counting most.
async function boughtTogetherWith(ids) {
  const list = [...new Set((ids || []).filter((x) => okId(x)))].slice(0, 6);
  if (!list.length) return {};
  const snaps = await db.getAll(...list.map((x) => db.doc(`co_buys/${x}`)));
  const out = {};
  snaps.forEach((s, i) => {
    const w = s.exists && s.data().with && typeof s.data().with === 'object' ? s.data().with : {};
    const near = 1 / (1 + i * 0.5);   // what was looked at or bought last counts most
    for (const [id, n] of Object.entries(w)) if (okId(id) && !list.includes(id)) out[id] = (out[id] || 0) + Math.min(Number(n) || 0, 20) * 3 * near;
  });
  return out;
}
const signalLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(20), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/signals', signalLimit, auth, async (req, res) => {
  const list = Array.isArray(req.body.events) ? req.body.events.slice(0, 50) : [];
  const events = list.map((e) => ({
    type: String((e && e.type) || '').slice(0, 20), targetType: e && e.targetType === 'PRODUCT' ? 'PRODUCT' : 'POST',
    category: clip(e && e.category, 40), tags: Array.isArray(e && e.tags) ? e.tags.slice(0, 8).map((x) => clip(x, 40)) : [],
    authorId: clip(e && e.authorId, 80), productId: clip(e && e.productId, 80), targetId: clip(e && e.targetId, 80), valueMs: Math.min(Number(e && e.valueMs) || 0, 600000), durationMs: Math.min(Number(e && e.durationMs) || 0, 3600000),
  })).filter((e) => e.type === 'VIDEO_WATCH' || SIGNAL_WEIGHTS[e.type] != null);
  if (events.length) {
    await applySignals(req.uid, events);
    const m = { signalBatches: 1 };
    for (const e of events) { const k = `sig_${e.type}`; m[k] = (m[k] || 0) + 1; if (e.type === 'VIDEO_WATCH' && signalWeight(e) >= 6) m.sig_VIDEO_FINISHED = (m.sig_VIDEO_FINISHED || 0) + 1; }
    countMetric(m);
    // Results for sellers' product videos: viewers, people who watched to the end, taps on Buy. The seller's own views are not counted.
    const stat = {};
    for (const e of events) {
      if (!e.productId || !okId(e.productId) || e.authorId === req.uid) continue;
      const o = (stat[e.productId] = stat[e.productId] || {});
      if (e.type === 'VIDEO_WATCH') { if (e.valueMs >= 1500) o.views = (o.views || 0) + 1; if (signalWeight(e) >= 6) o.finishes = (o.finishes || 0) + 1; }
      else if (e.type === 'PV_BUY') o.buyTaps = (o.buyTaps || 0) + 1;
    }
    for (const id of Object.keys(stat)) {
      const inc = {}; for (const k in stat[id]) inc[k] = FieldValue.increment(stat[id][k]);
      if (Object.keys(inc).length) db.doc(`product_stats/${id}`).set({ ...inc, updatedAt: nowMs() }, { merge: true }).catch(() => {});
    }
  }
  res.json({ ok: true });
});

// ---------------------------------------------------------------
// USERNAMES: one @name belongs to one person. usernames/{name} = { uid }.
// ---------------------------------------------------------------
// This used to be checked with an EXACT match only (Set.has(u)), so "salog_support",
// "salogofficial1", "the_real_admin" etc. all slipped straight through untouched - and
// fullName/displayName at signup had no check at all, so anyone could register with the display
// name "Salog Support" outright (a ready-made phishing vector in chat/DMs against buyers and
// sellers). Found by a security audit. hasReservedWord() below checks these words as SUBSTRINGS
// after stripping separators/digits, closing both gaps - it only substring-matches words
// distinctive enough that a real person's own name is very unlikely to contain them; a short or
// common word (mod, root, help, team) is matched EXACTLY only, so someone genuinely named e.g.
// "Modupe" is never wrongly blocked from using their own name.
const RESERVED_WORDS = ['admin', 'administrator', 'salog', 'support', 'official', 'moderator', 'system', 'security', 'billing', 'payments', 'staff'];
const RESERVED_EXACT = new Set(['help', 'mod', 'root', 'team', 'null', 'undefined']);
// Letters that are NOT a-z but look like one on a phone screen: Cyrillic and Greek twins ("Sаlog"
// with a Cyrillic а), the small capitals that "fancy text" keyboards produce ("ꜱᴀʟᴏɢ ꜱᴜᴘᴘᴏʀᴛ"), and
// a few hooked/stroked Latin letters. Everything non-Latin used to be simply dropped before the
// check, so swapping in a single look-alike letter was enough to get any reserved word through.
// Styled letters that Unicode itself defines as a form of a plain one (fullwidth, bold, circled,
// accented) need no entry here - normalize('NFKD') below already unfolds those. Security audit
// 2026-11-25. Best effort by nature (there are thousands of look-alikes); it raises the cost of the
// trick, it cannot end it - reports and the admin's own rename/ban tools remain the real backstop.
const LOOKALIKE = {
  'а': 'a', 'ɑ': 'a', 'α': 'a', 'ᴀ': 'a', 'в': 'b', 'β': 'b', 'ʙ': 'b', 'ɓ': 'b', 'с': 'c', 'ϲ': 'c', 'ᴄ': 'c',
  'ԁ': 'd', 'ɗ': 'd', 'đ': 'd', 'ᴅ': 'd', 'е': 'e', 'є': 'e', 'ε': 'e', 'ᴇ': 'e', 'ꜰ': 'f', 'ɡ': 'g', 'ɢ': 'g',
  'һ': 'h', 'н': 'h', 'ʜ': 'h', 'і': 'i', 'ı': 'i', 'ɩ': 'i', 'ι': 'i', 'ɪ': 'i', 'ј': 'j', 'ϳ': 'j', 'ᴊ': 'j',
  'к': 'k', 'κ': 'k', 'ƙ': 'k', 'ᴋ': 'k', 'ӏ': 'l', 'ł': 'l', 'ʟ': 'l', 'м': 'm', 'ᴍ': 'm', 'η': 'n', 'ɴ': 'n',
  'о': 'o', 'ο': 'o', 'ø': 'o', 'ᴏ': 'o', 'р': 'p', 'ρ': 'p', 'ᴘ': 'p', 'ԛ': 'q', 'ʀ': 'r', 'ѕ': 's', 'ς': 's', 'ꜱ': 's',
  'т': 't', 'τ': 't', 'ᴛ': 't', 'υ': 'u', 'ᴜ': 'u', 'ν': 'v', 'ᴠ': 'v', 'ԝ': 'w', 'ω': 'w', 'ᴡ': 'w',
  'х': 'x', 'χ': 'x', 'у': 'y', 'γ': 'y', 'ƴ': 'y', 'ʏ': 'y', 'ᴢ': 'z',
  // Greek CAPITALS whose twin is a different letter from their own small form's (capital Η is an H,
  // small η an n; capital Ν an N, small ν a v) - so these are matched before anything is lower-cased.
  'Η': 'h', 'Μ': 'm', 'Ν': 'n', 'Υ': 'y', 'Ζ': 'z',
};
const foldLookalikes = (str) => { let out = ''; for (const ch of str) out += LOOKALIKE[ch] || ch; return out; };
// The WORDS of [s]: each run of letters, read as the a-z they are or look like. Anything that is not
// a letter (a space, a dot, a digit, an emoji) only marks where one word ends and the next begins -
// except an apostrophe or an accent, which belongs to the word it is in ("Sa'ad", "Hauwa'u").
// One more step: three or more SINGLE letters in a row are read as one word, so that "S a l o g"
// and "A.D.M.I.N" are still seen for what they spell, while the initials in "A. D. Minjibir" or
// "S. A. Logistics" are left as the initials they are.
const IN_WORD_MARKS = /['’ʼ`\p{M}]+/gu;
const foldedWords = (s) => {
  // Folded three times, on purpose: on the raw text (for the capitals above), again once it is
  // lower-cased, and again after normalize() - a few look-alikes are themselves rewritten by NFKD
  // into a different letter (the "c"-shaped Greek lunate sigma becomes an ordinary sigma), and others
  // only appear once NFKD has unfolded them (an accented Cyrillic or Greek letter).
  const lowered = foldLookalikes(foldLookalikes(String(s || '')).toLowerCase());
  const raw = foldLookalikes(lowered.normalize('NFKD').toLowerCase()).replace(IN_WORD_MARKS, '').split(/[^a-z]+/).filter(Boolean);
  const words = [];
  for (let i = 0; i < raw.length;) {
    let j = i;
    while (j < raw.length && raw[j].length === 1) j++;
    if (j - i >= 3) { words.push(raw.slice(i, j).join('')); i = j; } else { words.push(raw[i]); i++; }
  }
  return words;
};
// A name is reserved when one of its words CONTAINS a reserved word ("SalogSupport", "the_real_admin"),
// when two or more of its words that stand next to each other, joined, ARE one ("Sa Log Help",
// "ad_min_ng", "Kano Sup Port"), or when all of its letters together are one of the short words
// ("help", "M. O. D.").
// It used to be judged with every separator stripped out first - one long run of letters - so a
// reserved word was also "found" across two perfectly ordinary words: "Muhammad Minjibir" (..ad
// min..), "Isa Logistics" (..sa log..), "Sa'ad Minna". Real people with those names were refused at
// sign-up, and - once the server started checking the names it shows (shownName below) - would
// have been shown by their @username instead of their name. Reading the name word by word keeps
// every real impersonation spelling refused without refusing them. Security audit 2026-11-25.
// The joined-words rule only counts WHOLE words: "Sa" + "Log" is "salog", but "Isa" + "Logistics" is
// not, and neither is "A." + "D." + "Minjibir" - the reserved word has to begin where one word
// begins and end where another ends. (For a name typed in plain a-z, anything this rule refuses the
// old stripped check refused too - so it cannot turn away a plain name that was accepted before.)
const RESERVED_MAX_LEN = Math.max(...RESERVED_WORDS.map((w) => w.length));
// Every run of two or more words standing next to each other in [words], joined together - as long
// as the result is no longer than [maxLen] letters (a longer one cannot be a reserved word).
const joinedRuns = (words, maxLen) => {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    let joined = words[i];
    for (let j = i + 1; j < words.length; j++) {
      joined += words[j];
      if (joined.length > maxLen) break;
      out.push(joined);
    }
  }
  return out;
};
const hasReservedWord = (s) => {
  const words = foldedWords(s);
  const all = words.join('');
  return RESERVED_EXACT.has(all) || RESERVED_WORDS.includes(all)
    || words.some((t) => RESERVED_WORDS.some((w) => t.includes(w)))
    || joinedRuns(words, RESERVED_MAX_LEN).some((r) => RESERVED_WORDS.includes(r));
};
const cleanUsername = (u) => (typeof u === 'string' ? u : typeof u === 'number' && Number.isFinite(u) ? String(u) : '').trim().replace(/^@/, '').toLowerCase();
const usernameOk = (u) => /^[a-z0-9_.]{3,20}$/.test(u) && !hasReservedWord(u) && !/^[._]|[._]$/.test(u);
// The name the SERVER stamps on anything one person does that other people then see - the author of
// a comment, who liked something, the title of a push, a search result, a review. firestore.rules
// only ever checked displayName and username against the reserved words above when a profile is
// saved; fullName was never checked at all, and most places below preferred fullName - so
// fullName: "Salog Support", written straight to Firestore, came back out as the author of a
// server-written comment and as the title of the push it sent to the post's owner (security audit
// 2026-11-25). [candidates] are that person's stored names in the order the caller prefers them; the
// first one that is not a reserved name wins, and '' means none was usable - every caller then falls
// back to the person's @username (only ever claimed through usernameOk above, which already refuses
// reserved words). [trusted] is true for an admin and for anyone Salog itself verified (the blue tick
// is set by the server only, never by the person): those names were already looked at by a human,
// and a real verified business may well be called "... Security" or "... Systems".
function shownName(candidates, trusted) {
  for (const v of candidates) {
    const s = clip(v, 60);
    if (s && (trusted || !hasReservedWord(s))) return s;
  }
  return '';
}
const usernameCheckLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(20), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.get('/api/username/available', usernameCheckLimit, async (req, res) => {
  const u = cleanUsername(req.query.u);
  if (!usernameOk(u)) return res.json({ valid: false, available: false });
  try { res.json({ valid: true, available: !(await db.doc(`usernames/${u}`).get()).exists }); }
  catch (e) { console.error('username check', e.message); fail(res, 500, 'failed'); }
});
// auto=true (new account): if the name was taken in the meantime, add digits instead of failing.
// auto=false (changing or confirming an existing name): fail with "taken", never change it silently.
app.post('/api/username/claim', strictLimit, auth, async (req, res) => {
  const want = cleanUsername(req.body.username), auto = req.body.auto === true;
  if (!usernameOk(want)) return fail(res, 400, 'Username must be 3 to 20 letters, numbers, _ or . (no spaces)');
  try {
    let final = '';
    for (let i = 0; i < 6 && !final; i++) {
      const name = i === 0 ? want : (want.slice(0, 16) + String(Math.floor(100 + Math.random() * 9000)));
      if (i > 0 && !auto) break;
      await db.runTransaction(async (tx) => {
        const cRef = db.doc(`usernames/${name}`), uRef = db.doc(`users/${req.uid}`);
        const [c, u] = await Promise.all([tx.get(cRef), tx.get(uRef)]);
        if (c.exists && c.data().uid !== req.uid) return;                 // taken: try the next candidate (auto) or give up
        const old = String((u.data() || {}).username || '').toLowerCase();
        const oRef = old && old !== name && usernameOk(old) ? db.doc(`usernames/${old}`) : null;
        const o = oRef ? await tx.get(oRef) : null;                       // all reads happen before any write
        tx.set(cRef, { uid: req.uid, at: nowMs() });
        if (o && o.exists && o.data().uid === req.uid) tx.delete(oRef);
        tx.set(uRef, { username: name }, { merge: true });
        final = name;
      });
    }
    if (!final) return fail(res, 409, 'That username is already taken. Please choose another.');
    res.json({ ok: true, username: final });
  } catch (e) { console.error('username claim', e.message); fail(res, 500, 'Could not save the username. Please try again.'); }
});

// The only place a Firebase Auth account can be created from the app. No session exists yet at
// signup, so - like /api/username/available above - this cannot require auth; a tight per-IP limit
// takes the place of that. The server decides whether new signups are paused BEFORE anything is
// created (see isNewSignupsPaused() near the other emergency brakes), then creates the real account
// itself via the Admin SDK. The client then simply signs in with the same email/password it just
// submitted - everything after that (verification email, saving the chosen name/username) is
// unchanged. This is the fix for new_signups_paused only ever having stopped the PROFILE document
// from saving, not the Auth account itself, which used to get created regardless of the pause.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// A MOBILE NUMBER OF ANY COUNTRY (22 December 2026; until then Nigeria's alone), in one form: a Nigerian one as 0 and ten
// digits ("08031234567"), however it was typed; another country's as + and its country code ("+447700900123"), typed
// with that code. '' when it is not one. The same rule and form as the shop's (phones.js), so the two can be matched.
// (written out here, as index.js's helpers are, and held equal to phones.js by phones.test.js - PH-4)
function mobileNumber(v) {
  const raw = String(v == null ? '' : v).trim();
  let d = raw.replace(/\D/g, '');
  const plus = /^(\+|00)/.test(raw);
  if (raw.startsWith('00')) d = d.slice(2);
  if (plus && !d.startsWith('234')) return /^[1-9]\d{6,14}$/.test(d) ? '+' + d : '';
  if (d.length === 14 && d.startsWith('2340')) d = d.slice(4);
  else if (d.length === 13 && d.startsWith('234')) d = d.slice(3);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[789][01]\d{8}$/.test(d) ? '0' + d : '';
}
const signupLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(5), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
// A new account's uid is made up HERE rather than left to Firebase Auth, so that it is known before
// the account exists - see "WRITTEN FIRST" in the route below. Same shape as the ones Firebase makes
// up itself: 28 characters, A-Z a-z 0-9.
const UID_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const newAccountUid = () => {
  let out = '';
  while (out.length < 28) {
    // 248 = 4 x 62: a byte of 248 or more is thrown away, so that every character is equally likely.
    for (const b of crypto.randomBytes(48)) if (b < 248 && out.length < 28) out += UID_ALPHABET[b % 62];
  }
  return out;
};
// For when createUser() failed in a way that does not say whether the account was made (a timeout,
// a dropped connection - the request may have gone through and only the answer been lost):
// true = an account with this uid and this e-mail exists, so it WAS made; false = there is certainly
// none; null = that could not be found out either.
async function signupAccountExists(uid, email) {
  try {
    const u = await getAuth().getUser(uid);
    return String((u && u.email) || '').toLowerCase() === email;
  } catch (e) { return (e && e.code) === 'auth/user-not-found' ? false : null; }
}
app.post('/api/auth/signup', signupLimit, async (req, res) => {
  try {
    if (await isNewSignupsPaused()) return fail(res, 503, 'New accounts are briefly paused. Please try again later.');
    const fullName = clip(req.body.fullName, 100).trim();
    // app: 'store' - an account made from the Salog Store app, which asks for no @username (the person's first sign-in to
    // Salog itself, if ever, gives them one from their e-mail address, as before)
    const fromStore = req.body.app === 'store';
    const username = fromStore && !req.body.username ? '' : cleanUsername(req.body.username);
    const email = clip(req.body.email, 200).trim().toLowerCase();
    const password = String(req.body.password || '');
    // A PHONE NUMBER, required of every new account (from 17 December 2026): kept with the person's private details
    // (users/{uid}/private/profile.phone - only they and the server can read it), never on the public profile.
    const phone = mobileNumber(req.body.phone);
    // THE COUNTRY the person lives in (from 22 December 2026), chosen from a list as the world's apps ask it: kept with the
    // private details beside the number. An app from before sends none: it is then the number's (Nigeria's for 0...).
    const askedCountry = req.body.country != null && String(req.body.country).trim() !== '';
    const country = countries.countryCode(req.body.country) || (askedCountry ? '' : countries.countryOfPhone(phone));
    if (!fullName) return fail(res, 400, 'Please enter your full name.');
    if (hasReservedWord(fullName)) return fail(res, 400, 'Please use your own real name - that name is reserved.');
    if (username !== '' || !fromStore) { if (!usernameOk(username)) return fail(res, 400, 'Username must be 3 to 20 letters, numbers, _ or . (no spaces)'); }
    if (!EMAIL_RE.test(email)) return fail(res, 400, 'Please enter a valid email address.');
    if (!phone) return fail(res, 400, 'Please enter your phone number (a mobile number), e.g. 0803 123 4567 - or, outside Nigeria, with your country code, e.g. +44 7700 900123.');
    if (askedCountry && !country) return fail(res, 400, 'Please choose your country.');
    if (password.length < 8) return fail(res, 400, 'Password must be at least 8 characters long.');
    if (username && (await db.doc(`usernames/${username}`).get()).exists) return fail(res, 409, 'The username @' + username + ' is already taken. Please choose another.');
    // Keep the name and @username the person just chose where their FIRST verified login can find
    // them from any phone (pending_profiles/{uid} - AuthViewModel.writePendingProfileIfAny reads it,
    // claims the username, then deletes it). The app has always tried to save this itself straight
    // after signing up, but firestore.rules only lets a VERIFIED account write there (isUser ->
    // isSignedIn requires email_verified), and nobody is verified yet at that moment - so that write
    // was refused every time, silently, and the only copy that ever existed was the one inside the
    // phone that signed up. Verifying and logging in on a different phone (or after a reinstall)
    // then lost the chosen username and fell back to one made from the e-mail address. Written here
    // instead, with the Admin SDK, it does not depend on the rules or on the app at all.
    // Security audit 2026-11-25.
    //
    // WRITTEN FIRST - before the account exists. For a few hours of that same audit it was written
    // straight AFTER createUser(), and a failure there was logged and ignored: the account existed,
    // sign-up answered "ok", and the chosen @username was gone for anyone who then verified on
    // another phone - the very loss this document is here to prevent, only rarer. Now the order is
    // the other way round and nothing is ignored:
    //   1. the uid is chosen here, and pending_profiles/{uid} is created under it. If that fails,
    //      nothing else has happened yet: the person is asked to try again, and no account exists.
    //   2. only then is the account made, under that same uid.
    //   3. if making the account fails, the document is removed again - but ONLY when it is certain
    //      that no account was made. When that cannot be established it is left where it is:
    //      harmless if there is no account (nobody but that uid can read it), and exactly what is
    //      needed if there is one.
    // So whenever an account exists, its pending profile was safely stored before it did.
    // create(), not set(): it can never write over a document that is already there.
    const uid = newAccountUid();
    const pendingRef = db.doc(`pending_profiles/${uid}`), privateRef = db.doc(`users/${uid}/private/profile`);
    try {
      await pendingRef.create({ fullName: clip(fullName, 80), username, createdAt: nowMs() });
      // the number goes where the account's own private details live, before the account exists, like the name above
      await privateRef.set(Object.assign({ phone, phoneAt: nowMs() }, country ? { country } : {}), { merge: true });
    } catch (e) {
      console.error('signup: the chosen name/username could not be stored, so no account was created:', e && e.message);
      return fail(res, 503, 'We could not create your account just now. Please try again in a moment.');
    }
    try {
      const user = await getAuth().createUser({ uid, email, password, displayName: fullName });
      res.json({ ok: true, uid: user.uid });
    } catch (e) {
      const code = e && e.code;
      // These four mean Firebase looked at the request and turned it down: no account was made.
      // Anything else leaves that open, so it is looked up.
      const refusedOutright = code === 'auth/email-already-exists' || code === 'auth/invalid-password' || code === 'auth/invalid-email' || code === 'auth/uid-already-exists';
      const made = refusedOutright ? false : await signupAccountExists(uid, email);
      if (made === true) return res.json({ ok: true, uid });
      if (made === false) {
        await pendingRef.delete().catch((e2) => console.warn('signup: could not remove a pending profile that is not needed after all:', e2 && e2.message));
        await privateRef.delete().catch((e2) => console.warn('signup: could not remove a phone number that is not needed after all:', e2 && e2.message));
      }
      else console.error('signup: createUser failed and it could not be established whether the account exists - pending profile', uid, 'left in place');
      // Deliberately does NOT say "this email already has an account" - that confirms to anyone
      // scripting signup attempts (not just the real owner) that a given email is a registered Salog
      // user, which is exactly the reconnaissance step a credential-stuffing attack needs before it
      // tries leaked passwords against it. The password-reset flow already phrases this the same
      // conditional way for the same reason. Found by an account-takeover audit.
      if (code === 'auth/email-already-exists') return fail(res, 409, 'Could not create an account with those details. If you already have a Salog account, log in instead, or use Forgot password.');
      if (code === 'auth/invalid-password') return fail(res, 400, 'That password is too easy to guess. Use at least 8 characters with letters and numbers.');
      if (code === 'auth/invalid-email') return fail(res, 400, 'Please enter a valid email address.');
      throw e;
    }
  } catch (e) { console.error('signup', e.message); fail(res, 500, 'Registration failed. Please try again.'); }
});

// ONE'S OWN PHONE NUMBER, added or changed later: { phone }. For an account made before numbers were asked for at
// sign-up, or a new number. Kept with the private details, like the one given at sign-up; answers it as kept.
// A NEW number is not proven yet (25 December 2026): the proof of the one before, and its place in phone_owners, go.
app.post('/api/account/phone', signupLimit, auth, async (req, res) => {
  try {
    const phone = mobileNumber(req.body.phone);
    if (!phone) return fail(res, 400, 'Please enter your phone number (a mobile number), e.g. 0803 123 4567 - or, outside Nigeria, with your country code, e.g. +44 7700 900123.');
    // { country } too, when the app asks it with the number (one from before does not: the country kept is left as it is)
    const askedCountry = req.body.country != null && String(req.body.country).trim() !== '';
    const country = countries.countryCode(req.body.country);
    if (askedCountry && !country) return fail(res, 400, 'Please choose your country.');
    const pRef = db.doc(`users/${req.uid}/private/profile`);
    await db.runTransaction(async (tx) => {
      const before = mobileNumber(((await tx.get(pRef)).data() || {}).phone);
      const was = phoneCheck.e164Of(before), now = phoneCheck.e164Of(phone);
      const oRef = was ? db.doc(`phone_owners/${was}`) : null;
      const owner = oRef ? (await tx.get(oRef)).data() : null;
      const put = Object.assign({ phone, phoneAt: nowMs() }, country ? { country } : {});
      if (was !== now) {
        Object.assign(put, { phoneVerified: false, phoneVerifiedAt: 0 });
        if (owner && owner.uid === req.uid) tx.delete(oRef);
      }
      tx.set(pRef, put, { merge: true });
    });
    res.json(Object.assign({ ok: true, phone }, country ? { country } : {}));
  } catch (e) { console.error('account phone', e.message); fail(res, 500, 'Could not save your number. Please try again.'); }
});

// What the phone settings show: the number, its country, whether it is proven, and whether WhatsApp proofs are open.
app.get('/api/account/phone', auth, async (req, res) => {
  try {
    const p = (await db.doc(`users/${req.uid}/private/profile`).get()).data() || {};
    const phone = mobileNumber(p.phone);
    let verified = p.phoneVerified === true && !!phone;
    // proven, and still this account's in phone_owners (another account may have proven it since)
    if (verified) verified = ((await db.doc(`phone_owners/${phoneCheck.e164Of(phone)}`).get()).data() || {}).uid === req.uid;
    res.json({ phone, country: String(p.country || ''), verified, whatsapp: whatsappOn(), number: whatsappOn() ? WHATSAPP_NUMBER : '' });
  } catch (e) { console.error('account phone get', e.message); fail(res, 500, 'Could not load your number. Please try again.'); }
});

// Meta's one-time check that this address is ours: it echoes the challenge only to the one who knows the verify token
app.get('/api/whatsapp/webhook', (req, res) => {
  const mode = String(req.query['hub.mode'] || ''), token = String(req.query['hub.verify_token'] || ''), challenge = String(req.query['hub.challenge'] || '');
  if (!WHATSAPP_VERIFY_TOKEN || mode !== 'subscribe') return res.sendStatus(403);
  const a = Buffer.from(token, 'utf8'), b = Buffer.from(WHATSAPP_VERIFY_TOKEN, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.sendStatus(403);
  res.type('text/plain').send(challenge.slice(0, 200));
});
const phoneCheckLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(6), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
const phoneWaitLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(60), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
// A code of its own for one check, kept ten minutes (codes are the documents' names, so two are never alike at once).
// Old checks are cleared away as new ones are made.
async function newPhoneCheck(fields) {
  db.collection('phone_checks').where('exp', '<', nowMs() - PHONE_CHECK_MS).limit(50).get()
    .then((old) => Promise.all(old.docs.map((d) => d.ref.delete()))).catch(() => {});
  for (let i = 0; i < 6; i++) {
    const code = phoneCheck.newCode();
    try { await db.doc(`phone_checks/${code}`).create(Object.assign({ state: 'waiting', at: nowMs(), exp: nowMs() + PHONE_CHECK_MS }, fields)); return code; }
    catch (e) { if (e && (e.code === 6 || /already exists/i.test(e.message || ''))) continue; throw e; }
  }
  throw new Error('no free code');
}

// PROVE ONE'S NUMBER: a code for the number on the account, to send from that number's WhatsApp to Salog's.
app.post('/api/account/phone/verify', phoneCheckLimit, auth, async (req, res) => {
  try {
    if (!whatsappOn()) return fail(res, 503, 'Confirming numbers with WhatsApp is not open yet.');
    const phone = mobileNumber(((await db.doc(`users/${req.uid}/private/profile`).get()).data() || {}).phone);
    const e164 = phoneCheck.e164Of(phone);
    if (!e164) return fail(res, 400, 'Add your phone number first.');
    const code = await newPhoneCheck({ kind: 'verify', uid: req.uid, wa: phoneCheck.waIdOf(e164) });
    res.json({ code, number: WHATSAPP_NUMBER, expiresInSec: PHONE_CHECK_MS / 1000 });
  } catch (e) { console.error('phone verify', e.message); fail(res, 500, 'Could not start. Please try again.'); }
});
// how that check stands, asked every few seconds while the app waits: waiting, done, other_number, changed or expired
app.get('/api/account/phone/verify/:code', phoneWaitLimit, auth, async (req, res) => {
  try {
    const code = String(req.params.code || '');
    if (!/^\d{6}$/.test(code)) return fail(res, 400, 'bad code');
    const c = (await db.doc(`phone_checks/${code}`).get()).data();
    if (!c || c.uid !== req.uid || c.kind !== 'verify') return res.json({ state: 'expired' });
    res.json({ state: c.state === 'waiting' && !(c.exp > nowMs()) ? 'expired' : c.state });
  } catch (e) { console.error('phone verify state', e.message); fail(res, 500, 'Could not check. Please try again.'); }
});

// SIGNING IN WITH WHATSAPP, no password (25 December 2026): for a number proven on an account (within 180 days), as
// the big apps sign in with a code. It is also the way back in for someone who has forgotten their password. The app
// keeps a ticket only it knows; once the code arrives from that number's WhatsApp, the ticket is exchanged for a
// sign-in (a Firebase custom token). Nothing tells anyone whether a number has an account before it is proven theirs.
app.post('/api/auth/whatsapp/start', signupLimit, async (req, res) => {
  try {
    if (!whatsappOn()) return fail(res, 503, 'Signing in with WhatsApp is not open yet. Log in with your email and password.');
    const e164 = phoneCheck.e164Of(mobileNumber(req.body.phone));
    if (!e164) return fail(res, 400, 'Please enter your phone number (a mobile number), e.g. 0803 123 4567 - or, outside Nigeria, with your country code, e.g. +44 7700 900123.');
    const ticket = phoneCheck.newTicket();
    const code = await newPhoneCheck({ kind: 'login', wa: phoneCheck.waIdOf(e164), ticket: phoneCheck.hashOf(ticket) });
    res.json({ code, ticket, number: WHATSAPP_NUMBER, expiresInSec: PHONE_CHECK_MS / 1000 });
  } catch (e) { console.error('whatsapp start', e.message); fail(res, 500, 'Could not start. Please try again.'); }
});
app.post('/api/auth/whatsapp/finish', phoneWaitLimit, async (req, res) => {
  try {
    const code = String(req.body.code || ''), ticket = String(req.body.ticket || '');
    if (!/^\d{6}$/.test(code) || ticket.length < 20) return fail(res, 400, 'bad request');
    const ref = db.doc(`phone_checks/${code}`);
    const c = (await ref.get()).data();
    if (!c || c.kind !== 'login' || c.ticket !== phoneCheck.hashOf(ticket)) return res.json({ state: 'expired' });
    if (c.state === 'waiting') return res.json({ state: c.exp > nowMs() ? 'waiting' : 'expired' });
    if (c.state !== 'approved') return res.json({ state: c.state });
    // used once: whoever asks with the ticket first is signed in, and the check is gone
    const used = await db.runTransaction(async (tx) => {
      const d = (await tx.get(ref)).data();
      if (!d || d.state !== 'approved' || d.ticket !== phoneCheck.hashOf(ticket)) return '';
      tx.delete(ref);
      tx.set(db.doc(`phone_owners/+${d.wa}`), { provenAt: nowMs() }, { merge: true });   // used, so fresh for 180 more days
      return String(d.uid || '');
    });
    if (!used) return res.json({ state: 'expired' });
    const token = await getAuth().createCustomToken(used, { wa: true });
    notifySocial(used, 'New sign-in with WhatsApp',
      'Your Salog account was opened with WhatsApp on a phone. If this was not you, change your password and write to Salog Support.');
    res.json({ state: 'approved', token });
  } catch (e) { console.error('whatsapp finish', e.message); fail(res, 500, 'Could not sign you in. Please try again.'); }
});

// ---------------------------------------------------------------
// PERSONAL FEED: the server looks at recent posts/products and returns the ids that fit THIS person best.
// The phone only holds a few posts; the server sees many more, so people get matches they would otherwise never load.
// ---------------------------------------------------------------
const FEED_KEYWORDS = {
  marketplace: 'sayarwa kaya farashi kudi naira price cost buy sell shago discount order deal',
  technology: 'phone waya iphone android laptop software code app tech gadget device computer',
  fashion: 'fashion style ankara shadda lace atamfa dinki tela outfit sneakers shoes takalmi hula gown kaya riga abaya jalabiya',
  food: 'food abinci girki recipe restaurant jollof tuwo miya suya kitchen cook snacks drinks kunun fura shinkafa',
  business: 'business kasuwanci entrepreneur startup investment profit riba sales customers marketing brand capital jari',
  sports: 'football match wasa goal league arsenal chelsea barca madrid premier fifa basketball gym training kwallo player',
  entertainment: 'movie film kannywood nollywood comedy barkwanci show celebrity series drama viral meme nishadi',
  music: 'music waka song album artist dj beat lyrics afrobeat hiphop mawaki',
  education: 'school makaranta karatu student university jami exam jamb waec scholarship lesson ilimi learn course malami',
  faith: 'allah islam quran jummah sallah ramadan church jesus bible prayer addua sunnah hadith masallaci annabi',
  beauty: 'beauty makeup kwalliya skincare hair gashi turare perfume lalle nails',
  cars: 'car mota motoci toyota honda driver engine mechanic keke babur bike',
  property: 'house gida gidaje plot land filaye rent estate apartment property',
  farming: 'farm noma manoma crops masara dabbobi livestock fertilizer harvest taki',
  health: 'health lafiya doctor likita hospital asibiti fitness medicine magani diet',
  news: 'news labarai breaking government gwamnati election zabe president police',
};
const FEED_WORDS = Object.entries(FEED_KEYWORDS).map(([cat, w]) => [cat, new Set(w.split(' '))]);
function feedCategory(p) {
  const c = interestKey(p.category);
  if (c && c !== 'general_community') return c;
  const toks = new Set(String(p.content || '').toLowerCase().split(/[^\p{L}0-9#_]+/u).map((x) => x.replace(/^#/, '')).filter(Boolean));
  let best = '', n = 0;
  for (const [cat, set] of FEED_WORDS) { let k = 0; for (const t of toks) if (set.has(t)) k++; if (k > n) { n = k; best = cat; } }
  return best || 'general_community';
}
// Quality check: hide posts many people reported, and push down shouting, link-stuffed or empty posts.
function feedQuality(p, reports) {
  if (reports >= 3) return { drop: true, penalty: 0 };
  const text = String(p.content || '').trim();
  let penalty = reports * 25;
  const links = (text.match(/https?:\/\/|www\./gi) || []).length;
  if (links >= 3) return { drop: true, penalty: 0 };
  if (links === 2) penalty += 20;
  const letters = text.replace(/[^\p{L}]/gu, '');
  if (letters.length > 20 && letters.replace(/[^\p{Lu}]/gu, '').length / letters.length > 0.7) penalty += 15;
  if (/(.)\1{7,}/u.test(text)) penalty += 15;
  if (!text && !(p.mediaType === 'IMAGE' || p.mediaType === 'VIDEO' || p.mediaType === 'COLLAGE')) penalty += 30;
  return { drop: false, penalty };
}
const feedMeta = { reported: {}, banned: new Set() };
const videoPoolCache = { at: 0, list: [] };
// When a post was written, for ranking. It is the time the phone put into it - unless that time is in
// the future (more than an hour ahead of this server): a phone's clock can be set wrong, and such a
// post used to rank as the newest of all, in every feed, until the real date caught up with it
// (28 November 2026). Then it is the moment the post actually arrived, which Firestore recorded.
const postTime = (d, p) => {
  const ts = Number(p.timestamp) || 0;
  if (ts <= nowMs() + 3600000) return ts;
  return d.createTime && typeof d.createTime.toMillis === 'function' ? d.createTime.toMillis() : nowMs() - 3600000;
};
// Videos: the newest ones from the shared list PLUS older videos found directly (so the Videos tab does not run dry
// when the videos are older than the latest 400 posts). Older ones are kept for 10 minutes to save reads.
async function videoPool() {
  const recent = (await feedCandidates('recent')).filter((p) => p.isVideo);
  const t = nowMs();
  const poolMs = (await getSettings()).videoPoolSeconds * 1000;
  if (t - videoPoolCache.at > poolMs || !videoPoolCache.list.length) {
    try {
      // The videos alone, newest first: where('mediaType','==','VIDEO') with an orderBy on another field
      // needs its own index (posts: mediaType, timestamp - firestore.indexes.json, created in the project
      // on 28 November 2026). Until then this read the newest 1500 posts of every kind and kept the
      // videos among them: up to 1500 documents read to find what is now at most 400, and no video
      // older than the 1500th newest post was ever found.
      // If that query fails (the index gone, or still being built in a new project), the old way is
      // used, so the Videos tab does not depend on the index being there.
      const fields = ['content', 'authorId', 'timestamp', 'likesCount', 'commentsCount', 'category', 'tags', 'mediaType', 'pageId', 'isPagePost'];
      let snap;
      try {
        snap = await db.collection('posts').where('mediaType', '==', 'VIDEO').orderBy('timestamp', 'desc').select(...fields).limit(400).get();
      } catch (e) {
        console.error('video pool: the videos-only query failed, reading the newest posts instead -', e.message);
        snap = await db.collection('posts').orderBy('timestamp', 'desc').select(...fields).limit(1500).get();
      }
      const list = [];
      for (const d of snap.docs) {
        const p = d.data();
        if (p.mediaType !== 'VIDEO') continue;
        if (feedMeta.banned.has(p.authorId)) continue;
        const q = feedQuality(p, feedMeta.reported[d.id] || 0);
        if (q.drop) continue;
        list.push({ id: d.id, authorId: p.authorId || '', ts: postTime(d, p), likes: p.likesCount || 0, comments: p.commentsCount || 0, cat: feedCategory(p), tags: (Array.isArray(p.tags) ? p.tags : []).slice(0, 8).map(interestKey), penalty: q.penalty, hashtags: [], isVideo: true, isPage: p.isPagePost === true, pageId: p.pageId || '' });
        if (list.length >= 300) break;
      }
      // These older videos' authors are not all among the recent posts' authors looked up above:
      // they are looked up here, each by their own record. If that fails, no older video is offered
      // (the list from before is dropped too) until it can be checked.
      const offAuthors = await authorsBanned(list.map((p) => p.authorId));
      videoPoolCache.at = t; videoPoolCache.list = list.filter((p) => okId(p.authorId) && !offAuthors.has(p.authorId));
    } catch (e) { console.error('video pool', e.message); videoPoolCache.at = t - poolMs + 60_000; videoPoolCache.list = []; }   // try again in a minute
  }
  const have = new Set(recent.map((p) => p.id));
  return recent.concat(videoPoolCache.list.filter((p) => !have.has(p.id)));
}
const feedCache = { recent: { at: 0, list: [] }, products: { at: 0, list: [] } };
// One shared list of the latest 400 posts (kept for 5 minutes to save database reads); the For You, Videos and tab feeds are all cut from it.
async function recentPosts() { return feedCandidates('recent'); }
async function feedCandidates(kind) {
  if (kind === 'posts') return (await feedCandidates('recent')).slice(0, 300);
  if (kind === 'videos') return videoPool();
  const c = feedCache[kind]; const t = nowMs();
  const cfg = await getSettings();
  if (t - c.at < cfg.feedCacheSeconds * 1000 && c.list.length) return c.list;
  let list;
  if (kind === 'recent') {
    // never select the media columns: old posts can hold large inline photos
    const snap = await db.collection('posts').orderBy('timestamp', 'desc').select('content', 'authorId', 'authorName', 'authorUsername', 'authorAvatar', 'timestamp', 'likesCount', 'commentsCount', 'category', 'tags', 'mediaType', 'pageId', 'isPagePost').limit(cfg.feedWindowPosts).get();
    // Whose posts are not shown: every author among these posts is looked up by their own record -
    // as the marketplace does for sellers (restrictedAmong). This used to read "the banned people"
    // as one list of at most 300 and take a list it could not read to be empty: past 300 banned
    // accounts the rest were shown like anyone else, and a failed read showed everyone. Now a failed
    // look-up fails the request (the phone keeps what it has), and is not tried again for
    // PRODUCT_CHECK_RETRY_MS. (Reports only lower a post's place, so a failed read of those is
    // still taken as none.)
    if (t < (c.failedUntil || 0)) throw new Error('who is banned could not be checked a moment ago - not asked again yet');
    const [rep, ban] = await Promise.all([
      db.collection('reports').orderBy('createdAt', 'desc').select('postId').limit(500).get().catch(() => ({ docs: [] })),
      authorsBanned(snap.docs.map((d) => d.data().authorId)).catch((e) => { c.failedUntil = t + PRODUCT_CHECK_RETRY_MS; throw new Error('who is banned could not be checked - ' + e.message); }),
    ]);
    const reported = feedMeta.reported = {}; for (const r of rep.docs) { const k = r.data().postId; if (k) reported[k] = (reported[k] || 0) + 1; }
    const banned = feedMeta.banned = ban;
    const seenText = new Set();
    list = [];
    for (const d of snap.docs) {   // newest first, so only the newest copy of repeated text survives
      const p = d.data();
      if (!okId(p.authorId) || banned.has(p.authorId)) continue;   // no usable author: nobody whose standing could be checked
      const q = feedQuality(p, reported[d.id] || 0);
      if (q.drop) continue;
      const key = `${p.authorId}|${String(p.content || '').trim().toLowerCase().slice(0, 120)}`;
      if (String(p.content || '').trim().length > 10) { if (seenText.has(key)) continue; seenText.add(key); }
      list.push({ id: d.id, authorId: p.authorId || '', ts: postTime(d, p), likes: p.likesCount || 0, comments: p.commentsCount || 0, cat: feedCategory(p), tags: (Array.isArray(p.tags) ? p.tags : []).slice(0, 8).map(interestKey), penalty: q.penalty, hashtags: [...new Set((String(p.content || '').match(/#[\p{L}0-9_]{2,30}/gu) || []).slice(0, 5).map(interestKey))], isVideo: p.mediaType === 'VIDEO', isPage: p.isPagePost === true, pageId: p.pageId || '', content: String(p.content || ''), authorName: p.authorName || '', authorUsername: p.authorUsername || '', authorAvatar: p.authorAvatar || '' });
    }
  } else {
    // The NEWEST listings, by the time they were made. This used to be a bare limit(300) with no
    // order - and with no order Firestore returns documents by their id ("in ascending order by
    // document ID", Firebase's "Order and limit data"). A listing's id is prod_<the time it was
    // made>, so that was the OLDEST 300: past 300 listings, nothing newer was ever picked for anyone
    // or offered as a similar item, while every phone holds the newest ones (it listens to the same
    // order as this, up to PRODUCT_FEED_WINDOW of them).
    //
    // Who may sell could not be checked a moment ago (see the catch below): this request fails as
    // well, at once - the listings are not read all over again for every request while Firestore is
    // struggling.
    if (t < (c.failedUntil || 0)) throw new Error('who may sell could not be checked a moment ago - not asked again yet');
    const snap = await db.collection('products').orderBy('createdAt', 'desc').select('category', 'priceNgn', 'stock', 'sellerId', 'rating', 'soldCount', 'createdAt', 'isActive', 'isPageShop', 'pageId').limit(PRODUCT_FEED_WINDOW).get();
    const rows = snap.docs.map((d) => ({ id: d.id, p: d.data() }));
    const ofPage = (p) => !!(p.isPageShop && p.pageId);   // what checkout takes to be a Page's listing
    let offSellers, offPages;
    try {
      [offSellers, offPages] = await Promise.all([
        sellersNotSelling(rows.map((r) => r.p.sellerId)),
        pagesNotSelling(rows.filter((r) => ofPage(r.p)).map((r) => r.p.pageId)),
      ]);
    } catch (e) {
      // Who may sell could not be read. These listings are NOT offered unchecked - that could put a
      // banned seller's in front of people - and the list from before is not brought back either: its
      // time is up, and someone restricted since it was made would still be in it. The request fails.
      // (The phone carries on with what it already has, as it does whenever it cannot reach this
      // server: the marketplace keeps its own list, and "More like this" is simply not shown.)
      // It is tried again after PRODUCT_CHECK_RETRY_MS, not on every request.
      c.failedUntil = t + PRODUCT_CHECK_RETRY_MS;
      throw new Error('who may sell could not be checked - ' + e.message);
    }
    list = [];
    for (const { id, p } of rows) {
      // Not offered to anyone - the listings checkout refuses to open an order for because of who is
      // selling: the seller is banned or has selling switched off by the admin, or it is a Page's
      // listing and the Page's owner is banned. And a listing with no usable seller (or Page) on it:
      // there is nobody whose standing could be checked.
      if (!okId(p.sellerId) || offSellers.has(p.sellerId)) continue;
      if (ofPage(p) && (!okId(p.pageId) || offPages.has(p.pageId))) continue;
      list.push({ id, cat: interestKey(p.category), price: Number(p.priceNgn) || 0, stock: p.stock == null ? 1 : Number(p.stock), sellerId: p.sellerId || '', rating: Number(p.rating) || 0, sold: Number(p.soldCount) || 0, ts: p.createdAt || 0, isActive: p.isActive !== false });
    }
  }
  c.at = t; c.list = list; return list;
}
// As many listings as a phone can hold (the admin's "Products kept live on each phone", 20 to 500).
const PRODUCT_FEED_WINDOW = 500;
// After a check of who may sell has failed, how long until it is tried again (see feedCandidates).
const PRODUCT_CHECK_RETRY_MS = 15000;
// Which of THESE sellers are not to be offered to anyone: banned, or with selling switched off by the
// admin (the rules already stop a seller whose selling is off from listing or restocking, and
// checkout refuses to open an order with one)...
async function sellersNotSelling(sellerIds) {
  return restrictedAmong('users', sellerIds, ['banned', 'sellingDisabled'], (u) => u.banned === true || u.sellingDisabled === true);
}
// ...and which of these Pages: the ones whose owner is banned. setBan() marks every Page a banned
// person owns (syncPageOwnerBan), and checkout refuses to open an order with such a Page. For most
// Pages the seller check above already catches this, since a Page's listing carries its owner as
// the seller - but a Page that changed hands keeps the earlier owner on its older listings.
// Which of these people are banned - for the posts feeds and the video pool.
async function authorsBanned(authorIds) {
  return restrictedAmong('users', authorIds, ['banned'], (u) => u.banned === true);
}
async function pagesNotSelling(pageIds) {
  return restrictedAmong('pages', pageIds, ['ownerBanned'], (p) => p.ownerBanned === true);
}
// Looks up each of `ids` by its own record in `collection` and returns the ones `isRestricted` says
// yes to.
//
// The first version of this read "the people who are banned" and "the people whose selling is off"
// as two lists of at most 300 and took whoever was not on them to be in good standing: with more
// than 300 of either, the rest were offered like anyone else - and when a list could not be read at
// all it was taken to be empty, so nobody was filtered (both found in review, 26 November 2026).
// Asked this way round there is no list to run out: however many restricted people there are, every
// one asked about is checked, and what it costs depends on how many are asked about (at most the
// PRODUCT_FEED_WINDOW listings' sellers), not on how many restricted people the years add up to.
// And a failure is a failure: it is thrown, never read as "nobody is restricted" - and so is an
// answer that leaves out anyone who was asked about.
// (A seller or Page with no record at all is not restricted - the reading checkout makes, and for a
// seller the rules too.)
async function restrictedAmong(collection, ids, fields, isRestricted) {
  const asked = [...new Set((ids || []).filter((id) => okId(id)))];
  const off = new Set();
  for (let i = 0; i < asked.length; i += 100) {
    const part = asked.slice(i, i + 100);
    const snaps = await db.getAll(...part.map((id) => db.doc(`${collection}/${id}`)), { fieldMask: fields });
    const answered = new Set(snaps.map((s) => s.id));
    if (snaps.length !== part.length || part.some((id) => !answered.has(id))) throw new Error(`${collection}: ${part.length} asked about, ${part.filter((id) => answered.has(id)).length} of them answered`);
    for (const s of snaps) if (s.exists && isRestricted(s.data() || {})) off.add(s.id);
  }
  return off;
}
// Simple daily counters (metrics/YYYY-MM-DD) so the owner can see whether the feed is working.
const dayKey = (t = nowMs()) => new Date(t).toISOString().slice(0, 10);
function countMetric(obj) {
  const inc = {}; for (const k in obj) inc[k] = FieldValue.increment(obj[k]);
  db.doc(`metrics/${dayKey()}`).set(inc, { merge: true }).catch(() => {});   // never slows or breaks a request
}
const feedLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(30), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
const parseExclude = (q) => new Set(String(q || '').split(',').map((x) => x.trim()).filter((x) => okId(x)).slice(0, 400));
// Who I follow (people and pages), kept in memory for 5 minutes so the feed does not read the follow list on every request.
const followCache = new Map();
async function followedSet(uid) {
  const t = nowMs(), c = followCache.get(uid);
  if (c && t - c.at < 300000) return c.set;
  let set = new Set();
  try { set = new Set((await db.collection(`users/${uid}/following`).select().limit(500).get()).docs.map((d) => d.id)); } catch (e) { /* the feed still works without it */ }
  if (followCache.size > 5000) followCache.clear();
  followCache.set(uid, { at: t, set });
  return set;
}
const loadProfile = async (uid) => (await db.doc(`users/${uid}/interest_profile/profile`).get()).data() || {};
// Take the best-scoring items but never more than `per` from the same author, so one person cannot fill the page.
function pickDiverse(scored, n, per, keyOf) {
  scored.sort((a, b) => b.score - a.score);
  const out = [], count = {};
  for (const s of scored) { const k = keyOf(s); if ((count[k] = (count[k] || 0) + 1) > per) continue; out.push(s); if (out.length >= n) break; }
  return out;
}
// The price the seller agreed to in chat for THIS buyer and product (so checkout can show the real amount).
app.get('/api/deals/agreed-price', feedLimit, auth, async (req, res) => {
  try {
    const productId = clip(req.query.productId, 200);
    if (!productId || productId.includes('/')) return fail(res, 400, 'bad product');
    const pSnap = await db.doc(`products/${productId}`).get();
    if (!pSnap.exists) return res.json({ agreed: false });
    const p = pSnap.data();
    if (typeof p.priceNgn !== 'number' || p.sellerId === req.uid) return res.json({ agreed: false });
    const offer = await findAcceptedOffer(req.uid, productId, p);
    res.json(offer ? { agreed: true, unitPriceNgn: offer.price } : { agreed: false });
  } catch (e) { fail(res, 500, 'could not check the agreed price'); }
});
// Either person can take back an agreed price. The price stops applying at once (the server never looks at it again).
app.post('/api/deals/withdraw', strictLimit, auth, async (req, res) => {
  try {
    const cid = clip(req.body && req.body.conversationId, 300);
    if (!cid.startsWith('deal_') || cid.includes('/')) return fail(res, 400, 'bad chat');
    const cRef = db.doc(`conversations/${cid}`);
    const cSnap = await cRef.get();
    if (!cSnap.exists) return fail(res, 404, 'chat not found');
    const c = cSnap.data() || {};
    if (!Array.isArray(c.participantIds) || !c.participantIds.includes(req.uid)) return fail(res, 403, 'not your chat');
    const acc = await db.collection(`conversations/${cid}/messages`).where('offerStatus', '==', 'ACCEPTED').limit(100).get();
    const batch = db.batch(); let n = 0;
    acc.forEach((d) => { if (d.data().offerUsed !== true) { batch.update(d.ref, { offerStatus: 'WITHDRAWN', withdrawnBy: req.uid, withdrawnAt: nowMs() }); n++; } });
    batch.update(cRef, { negotiationStatus: 'NONE', negotiatedPricePi: null });
    await batch.commit();
    if (n) {
      const other = c.participantIds.find((x) => x !== req.uid);
      notifyUser(other, { title: 'Agreed price cancelled', body: 'The agreed price for ' + clip(c.productTitle || 'the item', 80) + ' was cancelled. Make a new offer if you still want a deal.', extra: { type: 'chat', conversation_id: cid, sender_id: req.uid } });
    }
    res.json({ ok: true, withdrawn: n });
  } catch (e) { console.error('deal withdraw', e.message); fail(res, 500, 'could not cancel the price'); }
});
// The seller's own product videos with their results (viewers, finished, Buy taps, units sold).
// likes/comments used to be read from posts/pv_${id} too, but nothing in this app ever creates
// that post for a product video, so they always read as 0 - removed rather than keep showing fake
// data as if it were measured.
app.get('/api/seller/ad-results', feedLimit, auth, async (req, res) => {
  try {
    // the seller's 60 newest listings (it was any 60 of them)
    const ps = { docs: await listInOrder('products', 'sellerId', req.uid, 'createdAt', 'desc', 60) };
    const withVideo = ps.docs.filter((d) => String(d.data().videoUrl || '').trim());
    const refs = withVideo.map((d) => db.doc(`product_stats/${d.id}`));
    const docs = refs.length ? await db.getAll(...refs) : [];
    const items = withVideo.map((d, i) => {
      const st = docs[i].data() || {}, p = d.data();
      return { productId: d.id, title: String(p.title || '').slice(0, 80), views: st.views || 0, finishes: st.finishes || 0, buyTaps: st.buyTaps || 0,
        sold: p.soldCount || 0, createdAt: Number(p.createdAt) || 0 };
    }).sort((a, b) => b.views - a.views);
    res.json({ items });
  } catch (e) { console.error('ad results', e.message); fail(res, 500, 'Could not load your video results'); }
});

// Which of these posts no longer exist? (a phone asks this to remove copies of posts that were deleted while it was closed)
app.post('/api/posts/missing', feedLimit, auth, async (req, res) => {
  try {
    const ids = (Array.isArray(req.body && req.body.ids) ? req.body.ids : []).filter(okId).slice(0, 300);
    if (!ids.length) return res.json({ missing: [] });
    const docs = await db.getAll(...ids.map((id) => db.doc(`posts/${id}`)), { fieldMask: ['timestamp'] });
    res.json({ missing: docs.filter((d) => !d.exists).map((d) => d.id) });
  } catch (e) { console.error('posts missing', e.message); fail(res, 500, 'failed'); }
});

// Saved posts (the bookmark on a post): kept per person on the server, newest save first.
app.get('/api/saved/posts', feedLimit, auth, async (req, res) => {
  try {
    const snap = await db.collection(`users/${req.uid}/saved_posts`).orderBy('savedAt', 'desc').limit(200).get();
    res.json({ items: snap.docs.map((d) => ({ id: d.id, score: 0 })) });
  } catch (e) { console.error('saved list', e.message); fail(res, 500, 'Could not load saved posts'); }
});
app.post('/api/saved/posts', feedLimit, auth, async (req, res) => {
  try {
    const postId = req.body && req.body.postId;
    if (!okId(postId)) return fail(res, 400, 'Invalid post');
    const ref = db.doc(`users/${req.uid}/saved_posts/${postId}`);
    if (req.body.saved === false) await ref.delete();
    else {
      const p = await db.doc(`posts/${postId}`).get();
      if (!p.exists) return fail(res, 404, 'Post not found');
      await ref.set({ savedAt: nowMs() });
    }
    res.json({ ok: true });
  } catch (e) { console.error('saved toggle', e.message); fail(res, 500, 'Could not update saved posts'); }
});

app.get('/api/feed/for-you', feedLimit, auth, async (req, res) => {
  try {
    const [cands, prof, followed] = await Promise.all([feedCandidates('posts'), loadProfile(req.uid), followedSet(req.uid)]);
    const skip = parseExclude(req.query.exclude); const t = nowMs();
    const cats = prof.scores || {}, tags = prof.tags || {}, authors = prof.authors || {};
    const scored = cands.filter((p) => !skip.has(p.id) && p.authorId !== req.uid).map((p) => {
      const ageH = Math.max(0, (t - p.ts) / 3600000);
      const rel = Math.min(cats[p.cat] || 0, 80) + Math.min(p.tags.reduce((s, k) => s + (tags[k] || 0), 0), 40) * 0.8 + Math.min(authors[interestKey(p.authorId)] || 0, 100) * 0.4;
      const vel = Math.min(((p.likes * 1.5 + p.comments * 2) / Math.pow(ageH + 2, 1.5)) * 20, 40);
      const rec = 40 * Math.exp(-ageH / 48);
      const fol = followed.has(p.authorId) || (p.pageId && followed.has(p.pageId)) ? 22 : 0;   // people and pages I follow come first
      return { id: p.id, authorId: p.authorId, score: Math.round((rel + vel + rec + fol - p.penalty + Math.random() * 8) * 10) / 10 };
    });
    const picked = pickDiverse(scored, 30, 2, (s) => s.authorId);
    // Blocking is checked LAST, on just this final small page (never the whole candidate pool) - see
    // blockedAuthorsAgainst's own comment. A rare request whose top picks include a blocked author's
    // post simply comes back with slightly fewer than 30 items, same as any other lightly-filtered page.
    const blocked = await blockedAuthorsAgainst(req.uid, picked.map((s) => s.authorId));
    countMetric({ feedLoads: 1 });
    res.json({ items: picked.filter((s) => !blocked.has(s.authorId)).map((s) => ({ id: s.id, score: s.score })) });
  } catch (e) { console.error('feed', e.message); fail(res, 500, 'failed'); }
});
// Home tabs other than For You, cut from the latest 400 posts so the phone does not need to have loaded them first.
//  following = newest posts from the people/pages I follow (?authors=), popular = most liked and commented lately, pages = newest page posts.
app.get('/api/feed/tab', feedLimit, auth, async (req, res) => {
  try {
    const tab = String(req.query.tab || ''); const t = nowMs();
    const all = await recentPosts();
    let list;
    if (tab === 'following') {
      const who = new Set(String(req.query.authors || '').split(',').map((x) => x.trim()).filter((x) => okId(x)).slice(0, 150));
      list = all.filter((p) => who.has(p.authorId) || (p.pageId && who.has(p.pageId))).sort((a, b) => b.ts - a.ts).slice(0, 40);
    } else if (tab === 'popular') {
      const pop = (p) => (p.likes * 1.5 + p.comments * 2) / Math.pow(Math.max(0, (t - p.ts) / 3600000) + 12, 1.2);
      list = all.filter((p) => t - p.ts < 14 * 86400000 && p.likes + p.comments > 0).sort((a, b) => pop(b) - pop(a)).slice(0, 30);
    } else if (tab === 'pages') {
      list = all.filter((p) => p.isPage).sort((a, b) => b.ts - a.ts).slice(0, 40);
    } else if (tab === 'topic') {
      const k = interestKey(req.query.t), kind = req.query.kind === 'tag' ? 'tag' : 'topic';
      if (!k) return fail(res, 400, 'bad topic');
      const sc = (p) => (1 + p.likes * 1.5 + p.comments * 2) / Math.pow(Math.max(0, (t - p.ts) / 3600000) + 6, 1.2);
      list = all.filter((p) => (kind === 'tag' ? p.hashtags.includes(k) : p.cat === k)).sort((a, b) => sc(b) - sc(a)).slice(0, 40);
    } else return fail(res, 400, 'bad tab');
    // See blockedAuthorsAgainst's own comment: checked last, on just this already-sliced-to-page-size
    // list, never the full up-to-feedWindowPosts candidate pool.
    const blocked = await blockedAuthorsAgainst(req.uid, list.map((p) => p.authorId));
    list = list.filter((p) => !blocked.has(p.authorId));
    countMetric({ tabFeedLoads: 1 });
    res.json({ items: list.map((p) => ({ id: p.id, score: p.ts })) });
  } catch (e) { console.error('feed tab', e.message); fail(res, 500, 'failed'); }
});
// Trending now: hashtags and topics that several different people posted about in the last 3 days, weighted by likes and comments.
app.get('/api/trending', feedLimit, auth, async (req, res) => {
  try {
    const all = await recentPosts(); const t = nowMs(); const agg = {};
    for (const p of all) {
      const ageD = (t - p.ts) / 86400000; if (ageD > 3) continue;
      const w = (1 + p.likes * 1.5 + p.comments * 2) / (ageD + 1);
      const keys = p.hashtags.map((h) => ['tag', h]);
      if (p.cat && !['general_community', 'marketplace'].includes(p.cat)) keys.push(['topic', p.cat]);
      for (const [kind, key] of keys) {
        const a = agg[`${kind}:${key}`] || (agg[`${kind}:${key}`] = { kind, key, score: 0, posts: 0, authors: new Set() });
        a.score += w; a.posts++; a.authors.add(p.authorId);
      }
    }
    // two or more different people, so one person repeating a tag cannot make it "trend"
    const items = Object.values(agg).filter((a) => a.posts >= 2 && a.authors.size >= 2)
      .sort((a, b) => b.score * (b.kind === 'tag' ? 1.3 : 1) - a.score * (a.kind === 'tag' ? 1.3 : 1)).slice(0, 10)
      .map((a) => ({ kind: a.kind, key: a.key, posts: a.posts }));
    res.json({ items });
  } catch (e) { console.error('trending', e.message); fail(res, 500, 'failed'); }
});
// The real person behind a post: its author, or - for a Page's post, whose authorId is the PAGE's id
// and never a uid (see createPost) - that Page's owner, the same anchor firestore.rules already uses
// for a Page's inbox (blockedBy(...ownerId)). '' when there is nobody to check a block against.
async function postOwnerUid(post) {
  if (!post) return '';
  if (post.isPagePost && post.pageId && okId(String(post.pageId))) {
    const pg = await db.doc(`pages/${post.pageId}`).get();
    return pg.exists ? String(pg.data().ownerId || '') : '';
  }
  return String(post.authorId || '');
}
// ---------------------------------------------------------------
// COMMENTS and REPLIES: written by the server, so they are checked, counted once, and the people being answered are told.
// posts/{postId}/comments/{id}: { authorId, authorName, authorAvatar, content, timestamp, parentId (the top comment of the thread, '' for a top
// comment), replyToId / replyToName (the person answered), likesCount, repliesCount }. Likes live in comments/{id}/likes/{uid}.
// ---------------------------------------------------------------
const commentLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(20), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
const commentLikeLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(60), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/comments', commentLimit, auth, blockDuringCommentsPaused, async (req, res) => {
  try {
    const b = req.body || {};
    const postId = String(b.postId || ''), text = clip(b.text, 1000), parentId = b.parentId ? String(b.parentId) : '';
    let id = String(b.id || ''); if (!/^comment_[A-Za-z0-9_\-]{6,80}$/.test(id)) id = `comment_${nowMs()}_${crypto.randomUUID().slice(0, 8)}`;
    if (!okId(postId) || !text) return fail(res, 400, 'write something first');
    if (parentId && !okId(parentId)) return fail(res, 400, 'that reply is not valid');
    if ((text.match(/https?:\/\//gi) || []).length > 2) return fail(res, 400, 'too many links in one comment');
    const meSnap = await db.doc(`users/${req.uid}`).get(); const me = meSnap.data() || {};
    if (me.banned === true) return fail(res, 403, 'this account cannot comment');
    const name = shownName([me.fullName, me.displayName], req.isAdmin || me.isVerified === true) || clip(me.username, 60) || 'Salog Member';
    const av = String(me.profilePicUrl || me.avatarUrl || ''), avatar = av.length > 2000 || av.startsWith('data:') ? '' : av;

    // Commenting "as" a Page: only trusted once we confirm the real signed-in person (req.uid) is on
    // that page's team - never the client's say-so. Mirrors isPageTeamMember in firestore.rules and
    // the pageRole() helper used for page management below.
    let pageAttr = { authorPageId: '', authorPageName: '', authorPageAvatar: '' };
    const pageId = b.pageId ? String(b.pageId) : '';
    if (pageId) {
      if (!okId(pageId)) return fail(res, 400, 'bad page');
      const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${pageId}`).get(), pageTeamRef(pageId).get()]);
      if (!pgSnap.exists || !pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid)) return fail(res, 403, 'you do not run that page');
      const pg = pgSnap.data();
      pageAttr = { authorPageId: pageId, authorPageName: clip(pg.name || '', 80), authorPageAvatar: String(pg.avatarUrl || '') };
    }
    const displayName = pageAttr.authorPageName || name;

    const postRef = db.doc(`posts/${postId}`), cRef = postRef.collection('comments').doc(id);
    // A block counts here too, in either direction, exactly as it already does for chat and for
    // buying (isBlockedPair). Before this, someone a post's owner had blocked could still comment on
    // that post, and the words of the comment were pushed straight to the owner's phone - a social
    // push carries no sender id, so the app's own "hide what blocked people send" check had nothing
    // to go on. Security audit 2026-11-25.
    const preSnap = await postRef.get();
    if (!preSnap.exists) return fail(res, 404, 'this post is no longer there');
    const ownerUid = await postOwnerUid(preSnap.data());
    if (ownerUid && ownerUid !== req.uid && await isBlockedPair(req.uid, ownerUid)) return fail(res, 403, 'You cannot comment on this post.');
    const out = await db.runTransaction(async (tx) => {
      const pRef = parentId ? postRef.collection('comments').doc(parentId) : null;
      const [post, existing, parent] = await Promise.all([tx.get(postRef), tx.get(cRef), pRef ? tx.get(pRef) : null]);   // all reads first
      if (!post.exists) return { err: 'this post is no longer there' };
      if (existing.exists) return { comment: existing.data(), dup: true };      // the same comment sent twice
      let rootId = '', replyToId = '', replyToName = '', rootRef = null;
      if (parent) {
        if (!parent.exists) return { err: 'the comment you answered is no longer there' };
        const pd = parent.data();
        rootId = pd.parentId || parentId; replyToId = pd.authorId || ''; replyToName = pd.authorPageName || pd.authorName || '';
        rootRef = pd.parentId ? postRef.collection('comments').doc(rootId) : pRef;
        if (pd.parentId && !(await tx.get(rootRef)).exists) { rootRef = null; }
      }
      const comment = { id, postId, authorId: req.uid, authorName: name, authorAvatar: avatar, ...pageAttr, content: text, timestamp: nowMs(), parentId: rootId, replyToId, replyToName, likesCount: 0, repliesCount: 0 };
      tx.set(cRef, comment);
      tx.update(postRef, { commentsCount: FieldValue.increment(1) });
      if (rootRef) tx.update(rootRef, { repliesCount: FieldValue.increment(1) });
      return { comment, postAuthor: String(post.data().authorId || ''), replyToId };
    });
    if (out.err) return fail(res, 404, out.err);
    if (!out.dup) {
      countMetric({ commentsCreated: 1, repliesCreated: out.comment.parentId ? 1 : 0 });
      const body = clip(text, 120);
      // The person being answered may be someone else in the thread, not the post's owner checked above.
      if (out.replyToId && out.replyToId !== req.uid && !(await isBlockedPair(req.uid, out.replyToId))) notifyUser(out.replyToId, { title: `${displayName} replied to you`, body, extra: { type: 'social', kind: 'REPLY', post_id: postId } });
      if (out.postAuthor && out.postAuthor !== req.uid && out.postAuthor !== out.replyToId) notifyUser(out.postAuthor, { title: `${displayName} commented on your post`, body, extra: { type: 'social', kind: 'COMMENT', post_id: postId } });
    }
    res.json({ ok: true, comment: out.comment });
  } catch (e) { console.error('comment', e.message); fail(res, 500, 'could not send the comment'); }
});

// Delete one of my own comments, or (if I own the post) anyone's comment on it. A top comment's
// replies go with it, and the post's commentsCount (and a reply's parent's own repliesCount) are
// kept accurate here too: firestore.rules lets the comment document itself be deleted straight from
// the phone, but a bare commentsCount-only update on the post has no rule letting it through (unlike
// likes, which have likeBumpOk) - without this endpoint the count on every post that ever had a
// comment removed stayed stuck too high forever, since nothing server-side ever lowered it back.
app.post('/api/comments/delete', commentLimit, auth, async (req, res) => {
  try {
    const b = req.body || {};
    const postId = String(b.postId || ''), commentId = String(b.commentId || '');
    if (!okId(postId) || !okId(commentId)) return fail(res, 400, 'bad request');
    const postRef = db.doc(`posts/${postId}`);
    const cRef = postRef.collection('comments').doc(commentId);
    // A top comment's replies are found with a query, and a transaction can only re-read a specific
    // document, not re-run one - looked up once here, then deleted inside the transaction below
    // along with the comment itself and both counters, so nothing is left half-done.
    const outerSnap = await cRef.get();
    if (!outerSnap.exists) return res.json({ ok: true });
    const replyRefs = outerSnap.data().parentId
      ? []
      : (await postRef.collection('comments').where('parentId', '==', commentId).limit(500).get()).docs.map((d) => d.ref);
    const out = await db.runTransaction(async (tx) => {
      const [post, comment] = await Promise.all([tx.get(postRef), tx.get(cRef)]);
      if (!comment.exists) return { already: true };
      const c = comment.data();
      const pd = post.exists ? post.data() : null;
      // "Owns the post" has to mean the same thing here as it does for the post itself
      // (isPostOwnerData in firestore.rules): for a Page's post, authorId is the PAGE's id, never
      // a real uid (see createPost), so comparing it straight to req.uid can never match - without
      // this, a Page's own owner/admin/editor could not moderate comments left on the Page's own
      // posts at all, even though they can already delete the post itself.
      let allowed = c.authorId === req.uid || !!(pd && pd.authorId === req.uid);
      if (!allowed && pd && pd.isPagePost && pd.pageId) {
        const [pgSnap, teamSnap] = await Promise.all([tx.get(db.doc(`pages/${pd.pageId}`)), tx.get(pageTeamRef(pd.pageId))]);
        allowed = pgSnap.exists && !!pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid);
      }
      if (!allowed) return { err: 'you cannot delete this comment' };
      const rootRef = c.parentId ? postRef.collection('comments').doc(c.parentId) : null;
      const rootExists = rootRef ? (await tx.get(rootRef)).exists : false;
      tx.delete(cRef);
      replyRefs.forEach((ref) => tx.delete(ref));
      if (post.exists) tx.update(postRef, { commentsCount: FieldValue.increment(-(1 + replyRefs.length)) });
      if (rootRef && rootExists) tx.update(rootRef, { repliesCount: FieldValue.increment(-1) });
      return { ok: true };
    });
    if (out.err) return fail(res, 403, out.err);
    res.json({ ok: true });
  } catch (e) { console.error('comment delete', e.message); fail(res, 500, 'could not delete the comment'); }
});

// Like or unlike one comment (one like per person; the count is kept by the server).
app.post('/api/comments/like', commentLikeLimit, auth, async (req, res) => {
  try {
    const b = req.body || {};
    const postId = String(b.postId || ''), commentId = String(b.commentId || ''), like = b.like !== false;
    if (!okId(postId) || !okId(commentId)) return fail(res, 400, 'bad comment');
    const cRef = db.doc(`posts/${postId}/comments/${commentId}`), lRef = cRef.collection('likes').doc(req.uid);

    // Same "as a Page" overlay as the comment's own author fields (see /api/comments above): the
    // like doc stays keyed by req.uid, only the displayed name/avatar on it changes, and only once
    // pageRole() confirms the real signed-in person actually runs that page.
    let name = '', avatar = '', isPage = false, pageId = '';
    if (like) {
      const pid = b.pageId ? String(b.pageId) : '';
      if (pid) {
        if (!okId(pid)) return fail(res, 400, 'bad page');
        const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${pid}`).get(), pageTeamRef(pid).get()]);
        if (!pgSnap.exists || !pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid)) return fail(res, 403, 'you do not run that page');
        const pg = pgSnap.data();
        isPage = true; pageId = pid; name = clip(pg.name || '', 80); avatar = String(pg.avatarUrl || '');
      } else {
        const meSnap = await db.doc(`users/${req.uid}`).get(); const me = meSnap.data() || {};
        name = shownName([me.fullName, me.displayName], req.isAdmin || me.isVerified === true) || clip(me.username, 60) || 'Salog Member';
        const av = String(me.profilePicUrl || me.avatarUrl || ''); avatar = av.length > 2000 || av.startsWith('data:') ? '' : av;
      }
    }

    const count = await db.runTransaction(async (tx) => {
      const [c, l] = await Promise.all([tx.get(cRef), tx.get(lRef)]);
      if (!c.exists) return null;
      const cur = Math.max(0, Number(c.data().likesCount) || 0);
      if (l.exists === like) return cur;
      const next = Math.max(0, cur + (like ? 1 : -1));
      if (like) tx.set(lRef, { at: nowMs(), isPage, pageId, name, avatar }); else tx.delete(lRef);
      tx.update(cRef, { likesCount: next });
      return next;
    });
    if (count === null) return fail(res, 404, 'comment not found');
    res.json({ ok: true, likesCount: count });
  } catch (e) { console.error('comment like', e.message); fail(res, 500, 'failed'); }
});

// The like/unlike write itself goes straight from the phone to Firestore (see toggleLikePost in
// SalogRepository.kt) - this route only does the notification side-effect, the same split
// /api/chat/notify and /api/group/notify use for messages the client also writes directly. Best
// effort: a post's like should never fail just because this call fails, so the client never awaits it
// inline. The server re-checks that a like document for this post/user really exists before saying
// anything, rather than trusting the client's word that it just liked something.
const postLikeNotifyLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(60), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/posts/like-notify', postLikeNotifyLimit, auth, async (req, res) => {
  try {
    const b = req.body || {};
    const postId = String(b.postId || '');
    if (!okId(postId)) return fail(res, 400, 'bad post');
    const [postSnap, likeSnap] = await Promise.all([
      db.doc(`posts/${postId}`).get(),
      db.doc(`posts/${postId}/likes/${req.uid}`).get(),
    ]);
    if (!postSnap.exists || !likeSnap.exists) return res.json({ ok: true });   // post gone, or this isn't actually a like
    const post = postSnap.data();
    const authorId = String(post.authorId || '');
    if (!authorId || authorId === req.uid) return res.json({ ok: true });     // no self-notify
    if (await isBlockedPair(req.uid, authorId)) return res.json({ ok: true });   // never a push across a block, in either direction

    const pid = b.pageId ? String(b.pageId) : '';
    let displayName = '';
    if (pid) {
      if (!okId(pid)) return fail(res, 400, 'bad page');
      const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${pid}`).get(), pageTeamRef(pid).get()]);
      if (!pgSnap.exists || !pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid)) return fail(res, 403, 'you do not run that page');
      displayName = clip(pgSnap.data().name || '', 80) || 'A Salog Page';
    } else {
      const meSnap = await db.doc(`users/${req.uid}`).get(); const me = meSnap.data() || {};
      displayName = shownName([me.fullName, me.displayName], req.isAdmin || me.isVerified === true) || clip(me.username, 60) || 'Salog Member';
    }
    notifyUser(authorId, {
      title: `${displayName} liked your post`,
      body: clip(post.content || '', 80) || 'Tap to see your post.',
      extra: { type: 'social', kind: 'LIKE', post_id: postId },
    });
    res.json({ ok: true });
  } catch (e) { console.error('post like notify', e.message); fail(res, 500, 'failed'); }
});

// ---------------------------------------------------------------
// GROUP POST COMMENTS: the same "server keeps the real counter" rule as /api/comments above.
// firestore.rules used to let a comment be created/deleted straight from the phone, with a separate
// rule letting any group member nudge the post's commentsCount by one in its own, unrelated write -
// nothing tied that nudge to an actual comment being created or removed in the same request, so a
// member could inflate or deflate the count with no real comment behind it, and a client bug could
// just as easily leave it stuck too high or too low forever. Both now happen only here, atomically
// with the real comment write, and the sender's name/avatar come from their own profile (never the
// client's say-so) exactly like /api/comments does for the main feed.
// Who is actually in a group (memberIds / adminIds / bannedIds) lives in groups/{id}/private/roster,
// NOT on the public groups/{id} document - firestore.rules refuses those three fields on the public
// document for every group the app creates, and migrateGroupRostersOnce() (bottom of this file) moved
// them off every older one. Every server check of "is this person in this group" must therefore read
// the roster. A security audit (2026-11-25) found three places still reading the public document
// instead - this function, /api/group/notify and the admin's "remove member" - so each one saw an
// empty member list for every group: nobody could comment on or like a group post, no group message
// ever sent a push, and the admin's removal did nothing (and, worse, set up the roster to be emptied
// at the next restart - see migrateGroupRostersOnce's own comment).
function groupRosterRef(groupId) { return db.doc(`groups/${groupId}`).collection('private').doc('roster'); }
// [roster] is the roster document's data, or null when that document does not exist - and then
// nobody is in the group, exactly as firestore.rules' own isGroupMember() answers. The lists are
// NEVER read off the public group document, not even as a fallback for a group with no roster: its
// creator can add any field to that document with an ordinary update, so believing a memberIds
// found there would let them name anyone at all a "member" - enough, through /api/group/notify, to
// push a message of their choosing to people who never joined anything.
function groupLists(roster) {
  const src = roster || {};
  const list = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  return { memberIds: list(src.memberIds), adminIds: list(src.adminIds), bannedIds: list(src.bannedIds) };
}
// [g] is the public group document's data (only its creatorId is used), [roster] as above.
function groupMemberRole(g, roster, uid) {
  if (!g) return '';
  const { memberIds, adminIds } = groupLists(roster);
  if (!memberIds.includes(uid)) return '';
  return (g.creatorId === uid || adminIds.includes(uid)) ? 'ADMIN' : 'MEMBER';
}

app.post('/api/groups/:groupId/posts/:postId/comments', commentLimit, auth, blockDuringCommentsPaused, async (req, res) => {
  try {
    const groupId = String(req.params.groupId || ''), postId = String(req.params.postId || '');
    const text = clip((req.body || {}).text, 1000);
    const parentId = (req.body || {}).parentId ? String(req.body.parentId) : '';
    if (!okId(groupId) || !okId(postId) || !text) return fail(res, 400, 'write something first');
    if (parentId && !okId(parentId)) return fail(res, 400, 'that reply is not valid');

    const [gSnap, rosterSnap] = await Promise.all([db.doc(`groups/${groupId}`).get(), groupRosterRef(groupId).get()]);
    if (!gSnap.exists) return fail(res, 404, 'this group is no longer there');
    if (!groupMemberRole(gSnap.data(), rosterSnap.exists ? rosterSnap.data() : null, req.uid)) return fail(res, 403, 'you are not a member of this group');

    const meSnap = await db.doc(`users/${req.uid}`).get(); const me = meSnap.data() || {};
    const name = shownName([me.fullName, me.displayName], req.isAdmin || me.isVerified === true) || clip(me.username, 60) || 'Salog Member';
    const av = String(me.profilePicUrl || me.avatarUrl || ''), avatar = av.length > 2000 || av.startsWith('data:') ? '' : av;

    // Commenting "as" a Page: only trusted once pageRole() confirms req.uid really runs it (mirrors /api/comments).
    let pageAttr = { senderPageId: '', senderPageName: '', senderPageAvatar: '' };
    const pageId = (req.body || {}).pageId ? String(req.body.pageId) : '';
    if (pageId) {
      if (!okId(pageId)) return fail(res, 400, 'bad page');
      const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${pageId}`).get(), pageTeamRef(pageId).get()]);
      if (!pgSnap.exists || !pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid)) return fail(res, 403, 'you do not run that page');
      const pg = pgSnap.data();
      pageAttr = { senderPageId: pageId, senderPageName: clip(pg.name || '', 80), senderPageAvatar: String(pg.avatarUrl || '') };
    }

    const postRef = db.doc(`groups/${groupId}/posts/${postId}`);
    const cRef = postRef.collection('comments').doc();
    const out = await db.runTransaction(async (tx) => {
      const pRef = parentId ? postRef.collection('comments').doc(parentId) : null;
      const [post, parent] = await Promise.all([tx.get(postRef), pRef ? tx.get(pRef) : Promise.resolve(null)]);
      if (!post.exists) return { err: 'this post is no longer there' };
      // Flatten a reply-to-a-reply to the true root, exactly like /api/comments does on the main
      // feed - so the thread never grows a third level this app's two-level (root + replies) comment
      // UI has no way to show.
      let rootId = '', replyToId = '', replyToName = '', rootRef = null;
      if (pRef) {
        if (!parent.exists) return { err: 'the comment you answered is no longer there' };
        const pd = parent.data();
        rootId = pd.parentId || parentId; replyToId = pd.senderId || ''; replyToName = pd.senderPageName || pd.senderName || '';
        rootRef = pd.parentId ? postRef.collection('comments').doc(rootId) : pRef;
        if (pd.parentId && !(await tx.get(rootRef)).exists) rootRef = null;
      }
      const comment = { senderId: req.uid, senderName: name, senderAvatar: avatar, text, createdAt: nowMs(), ...pageAttr, parentId: rootId, replyToId, replyToName, likesCount: 0, repliesCount: 0 };
      tx.set(cRef, comment);
      tx.update(postRef, { commentsCount: FieldValue.increment(1) });
      if (rootRef) tx.update(rootRef, { repliesCount: FieldValue.increment(1) });
      return { ok: true, comment };
    });
    if (out.err) return fail(res, 404, out.err);
    res.json({ ok: true, id: cRef.id, comment: out.comment });
  } catch (e) { console.error('group comment', e.message); fail(res, 500, 'could not send the comment'); }
});

// A top comment's own replies go with it, and both counters (the post's commentsCount and, when
// deleting a reply, its root's repliesCount) are kept accurate here too - same cascade as
// /api/comments/delete on the main feed, and for the same reason: without it, deleting a group
// comment that had replies left them behind with no parent, and commentsCount stuck too high by
// however many replies were orphaned.
app.post('/api/groups/:groupId/posts/:postId/comments/:commentId/delete', commentLimit, auth, async (req, res) => {
  try {
    const groupId = String(req.params.groupId || ''), postId = String(req.params.postId || ''), commentId = String(req.params.commentId || '');
    if (!okId(groupId) || !okId(postId) || !okId(commentId)) return fail(res, 400, 'bad request');
    const postRef = db.doc(`groups/${groupId}/posts/${postId}`);
    const cRef = postRef.collection('comments').doc(commentId);

    // A transaction can only re-read a known document, not run a query, so the replies (if this is
    // a root comment) are looked up once here, then deleted inside the transaction below alongside
    // the comment itself and both counters, so nothing is left half-done.
    const outerSnap = await cRef.get();
    if (!outerSnap.exists) return res.json({ ok: true });
    const replyRefs = outerSnap.data().parentId
      ? []
      : (await postRef.collection('comments').where('parentId', '==', commentId).limit(500).get()).docs.map((d) => d.ref);

    const out = await db.runTransaction(async (tx) => {
      const [g, roster, post, comment] = await Promise.all([tx.get(db.doc(`groups/${groupId}`)), tx.get(groupRosterRef(groupId)), tx.get(postRef), tx.get(cRef)]);
      if (!comment.exists) return { already: true };
      const c = comment.data();
      const allowed = c.senderId === req.uid || groupMemberRole(g.exists ? g.data() : null, roster.exists ? roster.data() : null, req.uid) === 'ADMIN';
      if (!allowed) return { err: 'you cannot delete this comment' };
      const rootRef = c.parentId ? postRef.collection('comments').doc(c.parentId) : null;
      const rootExists = rootRef ? (await tx.get(rootRef)).exists : false;
      tx.delete(cRef);
      replyRefs.forEach((ref) => tx.delete(ref));
      if (post.exists) tx.update(postRef, { commentsCount: FieldValue.increment(-(1 + replyRefs.length)) });
      if (rootRef && rootExists) tx.update(rootRef, { repliesCount: FieldValue.increment(-1) });
      return { ok: true };
    });
    if (out.err) return fail(res, 403, out.err);
    res.json({ ok: true });
  } catch (e) { console.error('group comment delete', e.message); fail(res, 500, 'could not delete the comment'); }
});

// Like or unlike one group comment (one like per member; the count is kept by the server) -
// exactly the same shape as /api/comments/like on the main feed, gated by group membership like
// every other group comment action here.
app.post('/api/groups/:groupId/posts/:postId/comments/:commentId/like', commentLikeLimit, auth, async (req, res) => {
  try {
    const groupId = String(req.params.groupId || ''), postId = String(req.params.postId || ''), commentId = String(req.params.commentId || '');
    const like = (req.body || {}).like !== false;
    if (!okId(groupId) || !okId(postId) || !okId(commentId)) return fail(res, 400, 'bad comment');

    const [gSnap, rosterSnap] = await Promise.all([db.doc(`groups/${groupId}`).get(), groupRosterRef(groupId).get()]);
    if (!gSnap.exists) return fail(res, 404, 'this group is no longer there');
    if (!groupMemberRole(gSnap.data(), rosterSnap.exists ? rosterSnap.data() : null, req.uid)) return fail(res, 403, 'you are not a member of this group');

    const cRef = db.doc(`groups/${groupId}/posts/${postId}/comments/${commentId}`), lRef = cRef.collection('likes').doc(req.uid);

    // Same "as a Page" overlay as the comment's own author fields above: the like doc stays keyed
    // by req.uid, only the displayed name/avatar changes, and only once pageRole() confirms the
    // real signed-in person actually runs that page.
    let name = '', avatar = '', isPage = false, pageId = '';
    if (like) {
      const pid = (req.body || {}).pageId ? String(req.body.pageId) : '';
      if (pid) {
        if (!okId(pid)) return fail(res, 400, 'bad page');
        const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${pid}`).get(), pageTeamRef(pid).get()]);
        if (!pgSnap.exists || !pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid)) return fail(res, 403, 'you do not run that page');
        const pg = pgSnap.data();
        isPage = true; pageId = pid; name = clip(pg.name || '', 80); avatar = String(pg.avatarUrl || '');
      } else {
        const meSnap = await db.doc(`users/${req.uid}`).get(); const me = meSnap.data() || {};
        name = shownName([me.fullName, me.displayName], req.isAdmin || me.isVerified === true) || clip(me.username, 60) || 'Salog Member';
        const av = String(me.profilePicUrl || me.avatarUrl || ''); avatar = av.length > 2000 || av.startsWith('data:') ? '' : av;
      }
    }

    const count = await db.runTransaction(async (tx) => {
      const [c, l] = await Promise.all([tx.get(cRef), tx.get(lRef)]);
      if (!c.exists) return null;
      const cur = Math.max(0, Number(c.data().likesCount) || 0);
      if (l.exists === like) return cur;
      const next = Math.max(0, cur + (like ? 1 : -1));
      if (like) tx.set(lRef, { at: nowMs(), isPage, pageId, name, avatar }); else tx.delete(lRef);
      tx.update(cRef, { likesCount: next });
      return next;
    });
    if (count === null) return fail(res, 404, 'comment not found');
    res.json({ ok: true, likesCount: count });
  } catch (e) { console.error('group comment like', e.message); fail(res, 500, 'failed'); }
});

// ---------------------------------------------------------------
// FOLLOWS: the server keeps who follows whom (users/{me}/following/{target} and users/{target}/followers/{me}), so follows survive a
// reinstall or a new phone and followers counts are real. Works for people and for pages.
// ---------------------------------------------------------------
const followSyncLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(30), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
async function applyFollow(uid, target, follow) {
  if (!okId(target) || target === uid) return false;
  let coll = 'users';
  if (!(await db.doc(`users/${target}`).get()).exists) {
    if (!(await db.doc(`pages/${target}`).get()).exists) return false;
    coll = 'pages';
  }
  // No NEW follow across a block, in either direction (unfollowing is always allowed): the follow
  // itself would put this person back in the other's followers list, and "X started following you"
  // is pushed with no sender id for the app to hide it by. Security audit 2026-11-25.
  if (follow && coll === 'users' && await isBlockedPair(uid, target)) return false;
  const fRef = db.doc(`users/${uid}/following/${target}`), tRef = db.doc(`${coll}/${target}`), meRef = db.doc(`users/${uid}`);
  const fwRef = coll === 'users' ? db.doc(`users/${target}/followers/${uid}`) : null;
  let changed = false, me = null;
  await db.runTransaction(async (tx) => {
    const [cur, t, meSnap] = await Promise.all([tx.get(fRef), tx.get(tRef), tx.get(meRef)]);   // all reads before any write
    if (cur.exists === follow) return;
    changed = true; me = meSnap.data() || null;
    const d = follow ? 1 : -1;
    if (follow) { tx.set(fRef, { at: nowMs(), kind: coll === 'users' ? 'user' : 'page' }); if (fwRef) tx.set(fwRef, { at: nowMs() }); }
    else { tx.delete(fRef); if (fwRef) tx.delete(fwRef); }
    tx.set(tRef, { followersCount: Math.max(0, (Number(t.data() && t.data().followersCount) || 0) + d) }, { merge: true });
    if (meSnap.exists) tx.set(meRef, { followingCount: Math.max(0, (Number(meSnap.data().followingCount) || 0) + d) }, { merge: true });
  });
  // Only a real person has a device to push to (a page is run by its team, not signed into itself), and
  // only a genuine new follow should say anything - never on unfollow, never when already following.
  if (changed && follow && coll === 'users') {
    const name = shownName(me ? [me.fullName, me.displayName] : [], !!(me && me.isVerified === true)) || clip(me && me.username, 60) || 'Someone';
    notifyUser(target, { title: `${name} started following you`, body: 'Tap to see their profile.', extra: { type: 'social', kind: 'FOLLOW', post_id: uid } });
  }
  return true;
}
// Body: { add: [ids], remove: [ids] } (up to 200 each). Returns everything this person follows (so a new phone gets it back).
app.post('/api/follows/sync', followSyncLimit, auth, async (req, res) => {
  try {
    const clean = (a) => [...new Set((Array.isArray(a) ? a : []).map(String).filter(okId))].slice(0, 200);
    const add = clean(req.body && req.body.add), remove = clean(req.body && req.body.remove);
    for (let i = 0; i < remove.length; i += 10) await Promise.all(remove.slice(i, i + 10).map((id) => applyFollow(req.uid, id, false).catch(() => false)));
    for (let i = 0; i < add.length; i += 10) await Promise.all(add.slice(i, i + 10).map((id) => applyFollow(req.uid, id, true).catch(() => false)));
    const snap = await db.collection(`users/${req.uid}/following`).select().limit(3000).get();
    res.json({ ids: snap.docs.map((d) => d.id) });
  } catch (e) { console.error('follows sync', e.message); fail(res, 500, 'failed'); }
});
// So a reinstall or a new phone gets its notification history back too, the same reason
// /api/follows/sync exists - the in-app Notifications list used to live only in the phone's own local
// database. Each row here is written by notifyUser as it sends (or tries to send) a push; this just
// hands the most recent ones back.
const notifSyncLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(20), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.get('/api/notifications/sync', notifSyncLimit, auth, async (req, res) => {
  try {
    const snap = await db.collection(`users/${req.uid}/notifications`).orderBy('ts', 'desc').limit(200).get();
    res.json({
      items: snap.docs.map((d) => {
        const v = d.data() || {};
        return { id: d.id, title: String(v.title || ''), body: String(v.body || ''), type: String(v.type || ''), relatedId: String(v.relatedId || ''), ts: Number(v.ts) || 0 };
      }),
    });
  } catch (e) { console.error('notif sync', e.message); fail(res, 500, 'failed'); }
});
// Finds a registered person to start a chat with or follow. A username is already stored lowercase
// everywhere (see cleanUsername above), so a prefix-range query finds the exact account by @handle no
// matter how many people have signed up. The client used to just fetch a flat batch of 50 users and
// filter on the phone, with no query ever reaching Firestore - on any app with more than 50 people
// that routinely found nobody for a perfectly real name, since the person searched for was simply not
// in that same arbitrary batch. The second pass below keeps that same best-effort name/bio matching,
// now only as a smaller supplement to the reliable username search, never worse than before it existed.
const userSearchLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(30), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.get('/api/users/search', userSearchLimit, auth, async (req, res) => {
  try {
    const qRaw = String(req.query.q || '').trim();
    const q = qRaw.replace(/^@/, '').toLowerCase().slice(0, 40);
    const out = new Map();
    if (q) {
      const snap = await db.collection('users').where('username', '>=', q).where('username', '<', q + '').limit(20).get();
      for (const d of snap.docs) if (d.id !== req.uid) out.set(d.id, d.data() || {});
      // By NAME too, among everybody: names that begin with what was typed - as typed, and with each
      // word's first letter made a capital, which is how nearly every name is written ("musa ib" finds
      // "Musa Ibrahim"). Until 28 November 2026 a name was looked for only among the 60 accounts read
      // below, whoever those happened to be, so most real people could not be found by their name.
      const typed = qRaw.replace(/^@/, '').slice(0, 40);
      const forms = [...new Set([typed, typed.toLowerCase().replace(/(^|\s)\p{L}/gu, (m) => m.toUpperCase())])];
      const END = String.fromCharCode(0xf8ff);
      const byName = await Promise.all(forms.map((f) => db.collection('users').where('displayName', '>=', f).where('displayName', '<', f + END).limit(15).get()));
      for (const sn of byName) for (const d of sn.docs) if (d.id !== req.uid && !out.has(d.id)) out.set(d.id, d.data() || {});
    }
    if (out.size < 20) {
      const snap2 = await db.collection('users').limit(60).get();
      for (const d of snap2.docs) {
        if (d.id === req.uid || out.has(d.id)) continue;
        const v = d.data() || {};
        if (!q || String(v.displayName || v.fullName || '').toLowerCase().includes(q) || String(v.bio || '').toLowerCase().includes(q)) {
          out.set(d.id, v);
        }
        if (out.size >= 50) break;
      }
    }
    // Not found here: an account Salog banned, and anyone on either side of a block with the person
    // searching (until 28 November 2026 both were, and could be followed or written to from the list).
    const found = [...out.entries()].filter(([, v]) => v.banned !== true).slice(0, 40);
    const blockedIds = await blockedAuthorsAgainst(req.uid, found.map(([uid]) => uid));
    const users = found.filter(([uid]) => !blockedIds.has(uid)).map(([uid, v]) => ({
      id: uid,
      displayName: shownName([v.displayName, v.fullName], v.isVerified === true) || 'Salog Member',
      username: v.username || '',
      avatarUrl: v.avatarUrl || v.profilePicUrl || '',
      bio: clip(v.bio, 300),   // a line under a name in a list, whatever the profile itself holds
      // (a cover saved inside the profile itself, as old ones were, can be half a megabyte; the list
      // shows no cover, and a profile that is opened loads its own)
      coverUrl: String(v.coverUrl || '').startsWith('data:') ? '' : (v.coverUrl || ''),
      isVerified: v.isVerified === true,
    }));
    res.json({ users });
  } catch (e) { console.error('user search', e.message); fail(res, 500, 'search failed'); }
});
// The posts of ONE person, newest first: what their profile shows (28 November 2026). The profile used
// to show whichever of their posts the phone happened to hold - and a phone keeps only the newest 60
// posts of everybody together - so most profiles, the person's own included, showed a few posts or
// none, and "Posts: 2" for someone who had written two hundred.
// Only ids and times are read here (never a post's pictures: old posts hold theirs inline); the phone
// then fetches the posts it does not hold. A Page's posts carry the Page's id as authorId, so this is
// the person's own posts only. Nothing for a banned account, nor across a block.
const userPostsLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(30), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.get('/api/users/:id/posts', userPostsLimit, auth, async (req, res) => {
  try {
    const id = String(req.params.id || '');
    if (!okId(id)) return fail(res, 400, 'bad user');
    if (id !== req.uid) {
      const [who, blocked] = await Promise.all([db.doc(`users/${id}`).get(), isBlockedPair(req.uid, id)]);
      if (blocked || (who.exists && (who.data() || {}).banned === true)) return res.json({ items: [], total: 0 });
    }
    res.json(await newestPostIds('authorId', id));
  } catch (e) { console.error('user posts', e.message); fail(res, 500, 'failed'); }
});
// The newest 60 are asked for as such, and the total is counted by Firestore (indexes posts: authorId /
// pageId, timestamp - firestore.indexes.json). Until 29 November 2026 up to 1000 posts were read to
// find the newest 60, and past 1000 the ones read were not the newest but those whose ids sort first.
// The old way is still what happens if the ordered query fails, or if it misses posts that the count
// says are there (a post with no timestamp is in no ordered answer).
async function newestPostIds(field, id) {
  const base = () => db.collection('posts').where(field, '==', id);
  try {
    const [snap, count] = await Promise.all([base().orderBy('timestamp', 'desc').select('timestamp').limit(60).get(), base().count().get()]);
    const total = count.data().count;
    if (snap.size >= Math.min(60, total)) return { items: snap.docs.map((d) => ({ id: d.id, score: Number((d.data() || {}).timestamp) || 0 })), total };
    console.error(`posts by ${field}: ${total} counted but ${snap.size} came back in order - reading without order`);
  } catch (e) { console.error(`posts by ${field}: the ordered query failed, reading without order -`, e.message); }
  const snap = await base().select('timestamp').limit(1000).get();
  const all = snap.docs.map((d) => ({ id: d.id, score: Number((d.data() || {}).timestamp) || 0 })).sort((a, b) => b.score - a.score);
  return { items: all.slice(0, 60), total: all.length };
}
// The documents of `col` whose `field` is `value` (one of them, when `value` is a list), in order of
// the number in `by` - at most `limit` of them. This is what "the newest 50" or "the 100 waiting
// longest" means; asking Firestore for it needs an index of the two fields together (see
// firestore.indexes.json), and before the project could create one (29 November 2026) these lists
// took any `limit` documents - those whose ids sort first - and put only those in order.
// Two things send it back to that old way, with at most `unordered` documents, so that a list is
// never emptier for the change: the ordered query failing (no index), and the ordered query bringing
// fewer documents than Firestore counts (one with no `by` at all is in no ordered answer).
async function listInOrder(col, field, value, by, dir, limit, unordered) {
  const base = () => db.collection(col).where(field, Array.isArray(value) ? 'in' : '==', value);
  try {
    const snap = await base().orderBy(by, dir).limit(limit).get();
    if (snap.size >= limit) return snap.docs;
    const total = (await base().count().get()).data().count;
    if (total <= snap.size) return snap.docs;
    console.error(`${col} by ${field}: ${total} counted but ${snap.size} came back in order of ${by} - reading without order`);
  } catch (e) { console.error(`${col} by ${field}: the ordered query failed, reading without order -`, e.message); }
  const num = (d) => Number((d.data() || {})[by]) || 0;
  return (await base().limit(unordered || limit).get()).docs.slice().sort((a, b) => (dir === 'desc' ? num(b) - num(a) : num(a) - num(b))).slice(0, limit);
}
// The same for a Page: its newest posts, and how many it has. The page's screen asked Firestore for
// "40 posts of this page" with no order, which gives the 40 whose ids sort first - not the newest - so
// a page with more than 40 posts did not show its latest ones, and counted 40 (28 November 2026).
// Nothing for a paused page or one whose owner is banned (except to its own team), nor across a block
// with its owner.
app.get('/api/pages/:id/posts', userPostsLimit, auth, async (req, res) => {
  try {
    const id = String(req.params.id || '');
    if (!okId(id)) return fail(res, 400, 'bad page');
    const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${id}`).get(), pageTeamRef(id).get()]);
    if (!pgSnap.exists) return res.json({ items: [], total: 0 });
    const pg = pgSnap.data() || {};
    if (!pageRole(pg, teamSnap.exists ? teamSnap.data() : {}, req.uid)) {
      if (pg.isHidden === true || pg.ownerBanned === true || (pg.ownerId && await isBlockedPair(req.uid, pg.ownerId))) return res.json({ items: [], total: 0 });
    }
    res.json(await newestPostIds('pageId', id));
  } catch (e) { console.error('page posts', e.message); fail(res, 500, 'failed'); }
});
// Searches posts by their text, author name/username, hashtags, category or tags - built on the
// same shared "recent posts" cache the For You/tab feeds already use (feedCandidates('recent')),
// so it is instant and already excludes banned authors and duplicate/dropped posts for free.
// Scoped to the newest feedWindowPosts posts rather than the whole collection on purpose: that is
// what keeps a search endpoint cheap enough to call on every keystroke, and it needs no backfill
// for older posts since nothing new is ever written to them by this change. A post from long ago
// that nobody has engaged with recently may not surface - a disclosed trade-off, not a bug.
const postSearchLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(30), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.get('/api/posts/search', postSearchLimit, auth, async (req, res) => {
  try {
    // Every word typed has to be found, anywhere in the post (its text, who wrote it, its tags) and in
    // any order - and letters are compared the way the marketplace compares them: "dan" finds "ɗan",
    // "cafe" finds "café". Until 28 November 2026 the whole line typed had to appear as one unbroken
    // piece, so "shoes red" did not find "red shoes", and a hooked letter had to be typed exactly.
    const terms = [...new Set(searchFold(String(req.query.q || '').slice(0, 60)).split(/\s+/).map((w) => w.replace(/^[#@]+/, '')).filter(Boolean))].slice(0, 6);
    if (!terms.length) return res.json({ posts: [] });
    const cands = await feedCandidates('recent');
    // (kept on the candidate, which lives as long as the feed's own cache: folded once, not once a search)
    const hay = (p) => p._hay || (p._hay = searchFold(`${p.content || ''}\n${p.authorName || ''}\n${p.authorUsername || ''}\n${(p.hashtags || []).join(' ')}\n${(p.tags || []).join(' ')}\n${p.cat || ''}`));
    let matched = cands.filter((p) => { const h = hay(p); return terms.every((w) => h.includes(w)); });
    matched.sort((a, b) => b.ts - a.ts);
    matched = matched.slice(0, 60);   // bound how many block-pair checks run below
    const authorIds = [...new Set(matched.map((p) => p.authorId))];
    const checks = await Promise.all(authorIds.map((id) => isBlockedPair(req.uid, id)));
    const blocked = new Set(authorIds.filter((_, i) => checks[i]));
    const posts = matched.filter((p) => !blocked.has(p.authorId)).slice(0, 30).map((p) => ({
      id: p.id, authorId: p.authorId, authorName: p.authorName, authorUsername: p.authorUsername,
      authorAvatar: p.authorAvatar, content: p.content, category: p.cat, tags: p.tags,
      likesCount: p.likes, commentsCount: p.comments, timestamp: p.ts,
      // Always 'TEXT': this endpoint never reads a post's media (see feedCandidates's own comment -
      // old posts can hold large inline photos), so there is no real media URL to back a VIDEO/IMAGE
      // card here. Saying TEXT keeps the result card to a safe, honest text preview; the real media
      // shows correctly once the person opens the actual post.
      mediaType: 'TEXT', isPagePost: p.isPage, pageId: p.pageId,
    }));
    res.json({ posts });
  } catch (e) { console.error('post search', e.message); fail(res, 500, 'search failed'); }
});
// Suggested people: active writers ranked for this person (shared interests, people whose posts they already engage with,
// popularity this fortnight, freshness). People already followed (?exclude=) and the person themselves are left out.
app.get('/api/feed/people', feedLimit, auth, async (req, res) => {
  try {
    const [cands, prof] = await Promise.all([feedCandidates('recent'), loadProfile(req.uid)]);
    const skip = parseExclude(req.query.exclude); const t = nowMs();
    const cats = prof.scores || {}, tags = prof.tags || {}, authors = prof.authors || {};
    const agg = {};
    for (const p of cands) {
      if (!p.authorId || p.authorId === req.uid || skip.has(p.authorId) || p.isPage) continue;
      const ageD = (t - p.ts) / 86400000; if (ageD > 14) continue;
      const a = agg[p.authorId] || (agg[p.authorId] = { id: p.authorId, posts: 0, rel: 0, eng: 0, lastAge: 99, pen: 0, topCat: '', topRel: 0 });
      const catRel = Math.min(cats[p.cat] || 0, 80);
      a.posts++; a.rel += catRel + Math.min(p.tags.reduce((x, k) => x + (tags[k] || 0), 0), 40) * 0.8;
      a.eng += p.likes * 1.5 + p.comments * 2; a.pen += p.penalty; a.lastAge = Math.min(a.lastAge, ageD);
      if (catRel > a.topRel) { a.topRel = catRel; a.topCat = p.cat; }
    }
    const ranked = Object.values(agg).filter((a) => a.pen / a.posts < 25).map((a) => {
      const relAvg = Math.min(a.rel / a.posts, 100);
      const score = relAvg * 0.6 + Math.min(Math.log2(1 + a.eng) * 6, 30) + Math.min(a.posts, 5) * 3 + 20 * Math.exp(-a.lastAge / 5)
        + Math.min(authors[interestKey(a.id)] || 0, 100) * 0.5 - a.pen / a.posts + Math.random() * 5;
      return { ...a, score };
    }).sort((x, y) => y.score - x.score).slice(0, 30);
    const snaps = ranked.length ? await db.getAll(...ranked.map((a) => db.doc(`users/${a.id}`)), { fieldMask: ['fullName', 'displayName', 'username', 'profilePicUrl', 'avatarUrl', 'bio', 'isVerified', 'banned', 'followersCount'] }) : [];
    const byId = {}; for (const d of snaps) if (d.exists) byId[d.id] = d.data();
    const items = [];
    for (const a of ranked) {
      const u = byId[a.id]; if (!u || u.banned === true) continue;
      const avatar = String(u.profilePicUrl || u.avatarUrl || '');
      const why = a.topRel >= 10 ? `Posts about ${String(a.topCat).replace(/_/g, ' ')}` : (a.eng >= 10 ? 'Popular this week' : 'Active this week');
      items.push({ id: a.id, name: shownName([u.fullName, u.displayName], u.isVerified === true) || 'Salog Member', username: clip(u.username || '', 30), avatar: avatar.length > 2000 || avatar.startsWith('data:') ? '' : avatar,
        bio: clip(u.bio, 160), verified: u.isVerified === true, followers: Math.max(0, Number(u.followersCount) || 0), why, score: Math.round(a.score * 10) / 10 });
      if (items.length >= 20) break;
    }
    countMetric({ peopleFeedLoads: 1 });
    res.json({ items });
  } catch (e) { console.error('feed people', e.message); fail(res, 500, 'failed'); }
});
// Videos tab: ranked for this person from the latest 400 posts, so the phone does not need to have loaded them first.
// ?exclude = videos already watched; ?authors = only these people (the "Following" tab).
app.get('/api/feed/videos', feedLimit, auth, async (req, res) => {
  try {
    const [cands, prof] = await Promise.all([feedCandidates('videos'), loadProfile(req.uid)]);
    const skip = parseExclude(req.query.exclude); const t = nowMs();
    const only = new Set(String(req.query.authors || '').split(',').map((x) => x.trim()).filter((x) => okId(x)).slice(0, 100));
    const following = req.query.authors !== undefined;   // the Following tab: only these people (an empty list means no videos, never everyone's)
    const cats = prof.scores || {}, tags = prof.tags || {}, authors = prof.authors || {};
    const vcfg = await getSettings();
    const score = (p) => {
      const ageH = Math.max(0, (t - p.ts) / 3600000);
      const rel = Math.min(cats[p.cat] || 0, 80) + Math.min(p.tags.reduce((s, k) => s + (tags[k] || 0), 0), 40) * 0.8 + Math.min(authors[interestKey(p.authorId)] || 0, 100) * 0.4;
      const vel = Math.min(((p.likes * 1.5 + p.comments * 2) / Math.pow(ageH + 2, 1.5)) * 20, 40);
      const rec = vcfg.videoRecencyWeight * Math.exp(-ageH / 72);
      // my own videos are not hidden (a small app would have nothing left to show), they just rank lower
      return following ? p.ts : Math.round((rel + vel + rec - p.penalty - (p.authorId === req.uid ? 25 : 0) + Math.random() * vcfg.videoRandomness) * 10) / 10;
    };
    const base = cands.filter((p) => !following || only.has(p.authorId) || (p.pageId && only.has(p.pageId)));
    const fresh = base.filter((p) => !skip.has(p.id)).map((p) => ({ id: p.id, authorId: p.authorId, score: score(p) }));
    let items = pickDiverse(fresh, 20, following ? 20 : 2, (s) => s.authorId);
    if (!following && items.length < 12) {   // few writers: fill up by score instead of leaving the phone to show them in time order
      const used = new Set(items.map((i) => i.id));
      items = items.concat(fresh.filter((f) => !used.has(f.id)).sort((a, b) => b.score - a.score).slice(0, 12 - items.length));
    }
    let recycled = false;
    if (items.length < 8 && skip.size) {     // watched everything new: show favourites again instead of an empty screen
      const used = new Set(items.map((i) => i.id));
      const again = base.filter((p) => skip.has(p.id) && !used.has(p.id)).map((p) => ({ id: p.id, authorId: p.authorId, score: score(p) }));
      items = items.concat(pickDiverse(again, 12, following ? 12 : 2, (s) => s.authorId));
      recycled = true;
    }
    // See blockedAuthorsAgainst's own comment: checked last, on just this already-sliced-to-page-size
    // list, never the full candidate pool.
    const blocked = await blockedAuthorsAgainst(req.uid, items.map((s) => s.authorId));
    items = items.filter((s) => !blocked.has(s.authorId));
    countMetric({ videoFeedLoads: 1 });
    res.json({ items: items.map((s) => ({ id: s.id, score: s.score })), recycled });
  } catch (e) { console.error('feed videos', e.message); fail(res, 500, 'failed'); }
});
app.get('/api/feed/products', feedLimit, auth, async (req, res) => {
  try {
    const [cands, prof] = await Promise.all([feedCandidates('products'), loadProfile(req.uid)]);
    const skip = parseExclude(req.query.exclude); const t = nowMs();
    const cats = prof.productCats || {}, authors = prof.authors || {};
    const scored = cands.filter((p) => p.stock > 0 && p.isActive && !skip.has(p.id) && p.sellerId !== req.uid).map((p) => {
      const ageD = Math.max(0, (t - p.ts) / 86400000);
      const rel = Math.min(cats[p.cat] || 0, 80) + Math.min(authors[interestKey(p.sellerId)] || 0, 100) * 0.3;
      const quality = Math.min(p.rating, 5) * 4 + Math.min(Math.log2(1 + p.sold) * 4, 20);
      return { id: p.id, sellerId: p.sellerId, score: Math.round((rel + quality + 20 * Math.exp(-ageD / 14) + Math.random() * 6) * 10) / 10 };
    });
    countMetric({ productFeedLoads: 1 });
    res.json({ items: pickDiverse(scored, 40, 3, (s) => s.sellerId).map((s) => ({ id: s.id, score: s.score })) });
  } catch (e) { console.error('feed products', e.message); fail(res, 500, 'failed'); }
});
// "Similar items": same category and a near price, best rated and best selling first.
app.get('/api/products/:id/similar', feedLimit, auth, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  try {
    // The marketplace index, when it can answer: what other buyers bought together with this
    // listing first, then the most alike (catalog.similar) - none this person said "not for me" about.
    if (typeof marketFeed !== 'undefined') {
      marketFeed.start();
      if (marketFeed.usable().ok) {
        const [blocked, prof, together] = await Promise.all([myBlockList(req.uid), loadProfile(req.uid), boughtTogetherWith([req.params.id]).catch(() => ({}))]);
        const found = await withoutBlocked(req.uid, marketIndex.similar(req.params.id, { blocked, hidden: hiddenOf(prof), together, limit: 12 }));
        return res.json({ items: found.map((it, i) => ({ id: it.id, score: 100 - i })) });
      }
    }
    const cands = await feedCandidates('products');
    const me = cands.find((p) => p.id === req.params.id);
    if (!me) return res.json({ items: [] });
    const items = cands.filter((p) => p.id !== me.id && p.stock > 0 && p.isActive && p.cat === me.cat)
      .map((p) => {
        const ratio = me.price > 0 && p.price > 0 ? Math.max(p.price, me.price) / Math.min(p.price, me.price) : 3;
        const sameSeller = p.sellerId === me.sellerId ? 6 : 0;
        return { id: p.id, score: Math.round((30 - Math.min(ratio, 6) * 5 + Math.min(p.rating, 5) * 3 + Math.min(Math.log2(1 + p.sold) * 3, 12) + sameSeller) * 10) / 10 };
      }).sort((a, b) => b.score - a.score).slice(0, 12);
    res.json({ items });
  } catch (e) { console.error('similar', e.message); fail(res, 500, 'failed'); }
});

// ---------------------------------------------------------------
// MARKETPLACE CATALOG: one index of listings kept by this server (functions/catalog.js - read its
// opening comment), and the routes that hand it out a page at a time. design/marketplace-catalog.md,
// Phase B. Nothing here changes what phones do today: they keep reading listings themselves until an
// app build that uses these routes is out.
//
// What the index needs from Firestore, and nothing else:
//   - the listings: ONE live query, the newest CATALOG_MOST by the time they were made;
//   - who may sell: each seller's and each Page's own record (sellersNotSelling / pagesNotSelling,
//     the same per-record look-ups the ranked feed uses), for the ones that have listings;
//   - market_state/standing: a number the admin's ban / unban / selling switch raise, read once a
//     minute, so that a change made on another server is seen within about a minute;
//   - market_state/fills_<day>: how many times today every listing was read afresh. Each full read
//     costs one read per listing (Firestore charges a listener that reconnects as a new query), and a
//     server that keeps restarting would otherwise do it again and again: past CATALOG_FILLS_PER_DAY
//     no new one is started and these routes answer 503 until the next day. The count lives in the
//     database because one kept in memory starts from nothing on every restart.
// market_state is not readable or writable by any phone (it falls under firestore.rules' final
// "deny everything else").
//
// Nothing is read until the first request for the marketplace. Whenever the index cannot answer -
// still filling, who-may-sell not known, the day's limit reached - the answer is 503 with
// Retry-After, never a list nobody checked.
// ---------------------------------------------------------------
const CATALOG_MOST = 5000;            // listings held in the index: the newest this many
const CATALOG_FILLS_PER_DAY = 48;     // full reads of the listings in one day, across restarts
const MARKET_WAIT_MS = 8000;          // how long a request waits for the index to become usable
const marketStandingRef = () => db.doc('market_state/standing');
// deliveryZones: checkout's own reading of a listing's fees, so "delivered to my state" agrees with it
const marketIndex = makeCatalog({ thumbOf: productThumb, deliveryZones: parseDeliveryZones });
// what a signal about a listing learns from it (INTEREST PROFILE): from memory, no read
productFacts = (id) => { const it = okId(id) ? marketIndex.get(id) : null; return it ? { category: it.category, priceNgn: it.priceNgn, sellerId: it.sellerId, title: it.title } : null; };
const marketFeed = keepFilled(marketIndex, {
  listen: (onNext, onError) => db.collection('products').orderBy('createdAt', 'desc').limit(CATALOG_MOST).onSnapshot(onNext, onError),
  lookup: async ({ sellers, pages }) => {
    const [offSellers, offPages] = await Promise.all([sellersNotSelling(sellers), pagesNotSelling(pages)]);
    return { sellers: new Map(sellers.map((id) => [id, offSellers.has(id)])), pages: new Map(pages.map((id) => [id, offPages.has(id)])) };
  },
  version: async () => { const s = await marketStandingRef().get(); return s.exists ? Number(s.data().v) || 0 : 0; },
  mayFill: () => db.runTransaction(async (tx) => {
    const day = dayKey(), ref = db.doc(`market_state/fills_${day}`), s = await tx.get(ref);
    const n = s.exists ? Number(s.data().fills) || 0 : 0;
    if (n >= CATALOG_FILLS_PER_DAY) return false;
    tx.set(ref, { day, fills: n + 1, lastAt: nowMs() }, { merge: true });
    return true;
  }),
  counted: (w) => {
    const m = { catalogFills: w.fills, catalogDocsRead: w.docs, catalogLookups: w.lookups, catalogRecordsRead: w.records }, inc = {};
    for (const k in m) if (m[k] > 0) inc[k] = m[k];
    if (Object.keys(inc).length) countMetric(inc);
  },
});
// The admin has just banned, restored or switched someone's selling - the record is already written.
// Raise the number the other servers watch, then tell this server's index at once: a restriction
// takes the seller (or Page) out of every list now; a restoring has their record read again first,
// since what else it says decides (a ban lifted does not undo "selling switched off").
async function marketStandingChanged(changes) {
  try { await marketStandingRef().set({ v: FieldValue.increment(1), at: nowMs() }, { merge: true }); }
  catch (e) { console.error('market: could not mark who-may-sell as changed - other servers see it within six hours -', e.message); }
  for (const { kind, id, restricted } of changes) {
    if (restricted) marketFeed.noteStanding(kind, id, true); else marketFeed.recheck(kind, id);
  }
}
// Every route below starts with this: the index is started on the first request, and a request waits
// at most MARKET_WAIT_MS for it to become usable.
async function marketReady(res) {
  marketFeed.start();
  if (await marketFeed.whenReady(MARKET_WAIT_MS)) return true;
  console.warn('market: not answering -', marketFeed.usable().why);
  res.set('Retry-After', '15');
  fail(res, 503, 'The marketplace list is not available right now. Please try again shortly.');
  return false;
}
// The people I have blocked (one read). The index leaves their listings out for me...
async function myBlockList(uid) {
  const s = await db.doc(`users/${uid}/private/blocks`).get();
  return new Set(s.exists && Array.isArray(s.data().ids) ? s.data().ids.filter((id) => okId(id)) : []);
}
// ...and, on the page that comes out, the sellers who have blocked ME are taken off too (each one's
// list is read once - only for the sellers on this page). The page can then hold fewer than asked;
// its cursor still carries on from where it got to.
async function withoutBlocked(uid, items) {
  const blocked = await blockedAuthorsAgainst(uid, items.map((it) => it.sellerId));
  return blocked.size ? items.filter((it) => !blocked.has(it.sellerId)) : items;
}
const marketCursor = (v) => (typeof v === 'string' ? v : '');
// the listings this person said "not for me" about (their interest profile's `hidden`)
const hiddenOf = (prof) => new Set(prof && Array.isArray(prof.hidden) ? prof.hidden.filter((id) => okId(id)) : []);
const marketShop = (v) => (v === 'personal' || v === 'pages' ? v : '');
// The filters a marketplace list can be narrowed by (functions/catalog.js filterOf reads them).
const marketFilter = (b) => ({ category: clip(b.category, 60), shop: marketShop(b.shop), priceMin: b.priceMin, priceMax: b.priceMax, state: clip(b.state, 40) });
function marketPage(res, r, extra) {
  if (r.error === 'bad cursor') return fail(res, 400, 'This list has changed. Please start again from the top.');
  if (r.error) return fail(res, 400, r.error);
  res.json(Object.assign({ items: r.items, next: r.next }, extra || {}));
}
// The marketplace's own order for the person asking. POST, because the cursor carries what the order
// was built from and can be longer than an address should be.
//   body: { cursor?, category?, shop?: 'personal' | 'pages', priceMin?, priceMax?, state? (delivered there),
//           sort?: 'best' | 'newest' | 'price_asc' | 'price_desc' | 'rating', seed?, limit? (at most 30) }
app.post('/api/market/browse', feedLimit, auth, async (req, res) => {
  try {
    if (!(await marketReady(res))) return;
    const b = req.body || {}, cursor = marketCursor(b.cursor), sort = clip(b.sort, 20);
    // What the person is after counts on the first page only: later pages carry it in their cursor.
    // The listings they said "not for me" about are left out of every page (read each time: one read).
    const [blocked, prof] = await Promise.all([myBlockList(req.uid), loadProfile(req.uid)]);
    let interests;
    if (!cursor) {
      // bought together with what they looked at or bought lately (other buyers'): only for the
      // marketplace's own order, and if it cannot be read the order simply goes without it
      const co = sort && sort !== 'best' ? {} : await boughtTogetherWith([].concat((prof.recent || []).slice(0, 4), (prof.bought || []).slice(0, 2))).catch(() => ({}));
      for (const id of prof.bought || []) delete co[id];   // not what they have already bought
      interests = { cats: prof.productCats, sellers: prof.authors, words: prof.productWords, prices: prof.productPrices, state: prof.state, co };
    }
    const r = marketIndex.browse({ now: nowMs(), seed: clip(b.seed, 40), interests,
      filter: marketFilter(b), sort, blocked, hidden: hiddenOf(prof), viewer: req.uid, cursor, limit: b.limit });
    if (!r.error) r.items = await withoutBlocked(req.uid, r.items);
    countMetric({ marketBrowse: 1 });
    marketPage(res, r);
  } catch (e) { console.error('market browse', e.message); fail(res, 500, 'failed'); }
});
// SEARCH WORDS: the admin's own lines of words that mean the same - on top of the ones built into
// catalog.js (SAME_WORDS, ALSO_FINDS) - so that a word people use can be added without a new
// version of the server. admin_private/search_words { lines: ['kunu, drink', ...] }: no phone reads
// it (firestore.rules lets no client near admin_private). Read on the first search, again at most
// every 5 minutes, and at once when the admin saves. (27 November 2026)
const SEARCH_LINES_MOST = 300, SEARCH_LINE_WORDS_MOST = 12;
const searchWordsRef = () => db.doc('admin_private/search_words');
const searchWordsCache = { at: 0, busy: null, savedAt: 0 };
function searchWordsFresh() {
  if (nowMs() - searchWordsCache.at < 5 * 60 * 1000) return Promise.resolve();
  if (!searchWordsCache.busy) {
    const started = nowMs();
    searchWordsCache.busy = searchWordsRef().get()
      .then((s) => {
        if (searchWordsCache.savedAt >= started) return;   // the admin saved while this was being read: theirs are in already
        const d = s.exists ? s.data() || {} : {};
        marketIndex.setSynonyms(Array.isArray(d.lines) ? d.lines.filter((l) => typeof l === 'string') : []);
        searchWordsCache.at = nowMs();
      })
      // could not be read: the built-in words still work; asked again in a minute, not on every search
      .catch((e) => { console.warn('search words', e.message); searchWordsCache.at = nowMs() - 4 * 60 * 1000; })
      .finally(() => { searchWordsCache.busy = null; });
  }
  return searchWordsCache.busy;
}
// The admin's text -> { lines } (each line tidied: lower case, its words and phrases separated by
// ", ") or { error } saying which line is wrong and why.
function searchLinesOf(text) {
  if (typeof text !== 'string') return { error: 'Write the words, one line for each meaning.' };
  if (text.length > 40000) return { error: 'That is too long.' };
  const raw = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (raw.length > SEARCH_LINES_MOST) return { error: `At most ${SEARCH_LINES_MOST} lines.` };
  const lines = [];
  for (let i = 0; i < raw.length; i++) {
    const parts = [...new Set(raw[i].split(',').map((p) => p.trim().replace(/\s+/g, ' ').toLowerCase()).filter(Boolean))];
    if (parts.length < 2) return { error: `Line ${i + 1}: write at least two words that mean the same, with a comma between them.` };
    if (parts.length > SEARCH_LINE_WORDS_MOST) return { error: `Line ${i + 1}: at most ${SEARCH_LINE_WORDS_MOST} words on one line.` };
    for (const p of parts) {
      if (p.length > 40) return { error: `Line ${i + 1}: "${clip(p, 40)}..." is longer than 40 letters.` };
      if (p.split(' ').length > 4) return { error: `Line ${i + 1}: "${p}" - at most 4 words in one phrase.` };
      if (!/[\p{L}\p{N}]/u.test(p)) return { error: `Line ${i + 1}: "${p}" has no letters in it.` };
    }
    lines.push(parts.join(', '));
  }
  return { lines };
}
// (The admin's routes for them - GET / POST /api/admin/search-words - are with the admin's other
// marketplace routes, further down: the admin's request limits are made there.)
//   body: { q, cursor?, the same filters and sort as browse, limit? }
app.post('/api/market/search', feedLimit, auth, async (req, res) => {
  try {
    if (!(await marketReady(res))) return;
    const b = req.body || {}, cursor = marketCursor(b.cursor);
    const [blocked, prof] = await Promise.all([myBlockList(req.uid), loadProfile(req.uid), searchWordsFresh()]);
    // what of the person counts in a search's own order (their usual prices, their state): the first
    // page only - later pages carry it in their cursor (catalog.js search)
    const interests = cursor ? undefined : { prices: prof.productPrices, state: prof.state };
    const r = marketIndex.search({ q: clip(b.q, 120), now: nowMs(), interests, filter: marketFilter(b), sort: clip(b.sort, 20), blocked, hidden: hiddenOf(prof), cursor, limit: b.limit });
    if (!r.error) r.items = await withoutBlocked(req.uid, r.items);
    countMetric({ marketSearch: 1 });
    // What a person searches for is what they are after: the words, and the categories of what it
    // found, count with their interests - once per search (its first page), in the background. The
    // words as the listings found have them (r.learn): a word that was mistyped counts as the word it
    // was taken to mean, never as typed, and "takalmi" as the "shoes" it found.
    if (!r.error && !cursor && r.words && r.words.length) {
      const cats = [...new Set(r.items.slice(0, 10).map((it) => it.category).filter(Boolean))].slice(0, 3);
      const said = [...new Set((r.learn || r.words).flatMap((t) => String(t).split(' ')))].filter((w) => w.length >= 3 && !/^\d+$/.test(w));
      const events = (cats.length ? cats : ['']).map((category, i) => ({ type: 'SEARCH_HIT', targetType: 'PRODUCT', category, words: i === 0 ? said : [] }));
      applySignals(req.uid, events).catch((e) => console.warn('search signal', e.message));
    }
    // near/meant: nothing matched the words as typed; these are listings one typing slip away (see catalog.js)
    marketPage(res, r, r.error ? undefined : Object.assign({ words: r.words }, r.near ? { near: true, meant: r.meant } : {}));
  } catch (e) { console.error('market search', e.message); fail(res, 500, 'failed'); }
});
app.get('/api/market/categories', feedLimit, auth, async (req, res) => {
  try {
    if (!(await marketReady(res))) return;
    res.json({ categories: marketIndex.categories({ blocked: await myBlockList(req.uid) }) });
  } catch (e) { console.error('market categories', e.message); fail(res, 500, 'failed'); }
});
// A shop as visitors see it: a person's own listings, or a Page's. ?cursor&limit
async function marketShopRoute(req, res, which) {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  try {
    if (!(await marketReady(res))) return;
    const blocked = await myBlockList(req.uid);
    const r = marketIndex.shop({ [which]: req.params.id, blocked, cursor: marketCursor(req.query.cursor), limit: req.query.limit });
    if (!r.error) r.items = await withoutBlocked(req.uid, r.items);
    marketPage(res, r, r.error ? undefined : { total: r.total });
  } catch (e) { console.error('market shop', e.message); fail(res, 500, 'failed'); }
}
// One listing: may buyers see it now? { state: 'shown' | 'hidden' | 'unknown', sellerTrusted } -
// see catalog.status. The product page asks, so a listing opened from a link or an old notification
// says "not available" instead of offering what checkout would refuse.
app.get('/api/market/listing/:id', feedLimit, auth, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  try {
    if (!(await marketReady(res))) return;
    const r = marketIndex.status(req.params.id, await myBlockList(req.uid));
    // ...and hidden from me if its seller has blocked me
    const it = r.state === 'shown' ? marketIndex.get(req.params.id) : null;
    if (it && !(await withoutBlocked(req.uid, [it])).length) { r.state = 'hidden'; r.sellerTrusted = false; }
    res.json(r);
  } catch (e) { console.error('market listing', e.message); fail(res, 500, 'failed'); }
});
app.get('/api/market/seller/:id', feedLimit, auth, (req, res) => marketShopRoute(req, res, 'sellerId'));
app.get('/api/market/page/:id', feedLimit, auth, (req, res) => marketShopRoute(req, res, 'pageId'));
// Everything of the person's own - paused and sold out too - or, with ?page=<id>, of a Page they own
// or are an admin of (the people who may manage its listings). The seller is ALWAYS the person signed
// in: nothing in the request can name someone else. ?page&cursor&limit
app.get('/api/market/mine', feedLimit, auth, async (req, res) => {
  const pageId = req.query.page == null || req.query.page === '' ? '' : String(req.query.page);
  if (pageId && !okId(pageId)) return fail(res, 400, 'bad page id');
  try {
    if (pageId) {
      const [pg, team] = await Promise.all([db.doc(`pages/${pageId}`).get(), pageTeamRef(pageId).get()]);
      const role = pg.exists ? pageRole(pg.data(), team.exists ? team.data() : {}, req.uid) : '';
      if (role !== 'OWNER' && role !== 'ADMIN') return fail(res, 403, 'Only the owner and the admins of this Page can see all of its listings.');
    }
    if (!(await marketReady(res))) return;
    const r = marketIndex.mine(Object.assign(pageId ? { pageId } : { sellerId: req.uid }, { cursor: marketCursor(req.query.cursor), limit: req.query.limit }));
    marketPage(res, r, r.error ? undefined : { total: r.total });
  } catch (e) { console.error('market mine', e.message); fail(res, 500, 'failed'); }
});

// ---------------------------------------------------------------
// LISTING WRITES: a listing is created or changed through the server, which checks everything in
// it and decides what the phone must not (design/marketplace-catalog.md, Phase B3). Before this the
// phone wrote the document itself, and firestore.rules checked only who was writing: the time it was
// made came from the phone's clock (a phone set to next year stays on top for everyone), nothing
// limited sizes or kinds of values, and the seller's name, picture and photo addresses were whatever
// the phone sent.
//
// Here: every field has a kind and a size; the price, stock and delivery are in range; photos and a
// video must be files THIS person uploaded to our own storage (a listing's photos that are already
// on it may stay); the time it was made, the seller, the seller's name and picture and the Page's
// name are the server's; a person may list at most LISTINGS_PER_DAY new listings a day. Who may
// write is what firestore.rules allows: the person themselves, or the owner or an admin of the
// Page, and nobody whose selling - or whose Page's owner - is restricted.
//
// Phones that do not use this yet keep writing directly, as firestore.rules still allows. Deleting
// a listing is unchanged.
// ---------------------------------------------------------------
const LISTING_ID_RE = /^prod_\d{13}(_[a-z0-9]{8})?$/;
const LISTINGS_PER_DAY = 50;
// The categories a listing can be in - the app offers exactly these (com.example.util.MarketCategories).
// A listing saved before this list existed keeps its own until its category is changed.
const MARKET_CATEGORIES = ['Electronics', 'Tech Gadgets', 'Phones & Tablets', 'Fashion & Apparel', 'Beauty & Health', 'Home & Living', 'Food & Groceries',
  'Handmade & Crafts', 'Audio & Sound', 'Gaming', 'Books & Stationery', 'Baby & Kids', 'Sports & Outdoors', 'Vehicles & Parts', 'Digital Goods', 'Other'];
// A new seller's first listings wait for the admin before anyone sees them: until a seller has this
// many approved listings, each new one is 'pending'.
const LISTINGS_REVIEWED_FIRST = 3;
// A listing as the phone sends it -> { value } with the fields it may set, or { error }. `before`:
// the listing as it is stored (null for a new one). `uid`: who is writing. `storage`: r2Config().
function listingFromBody(b, before, uid, storage) {
  const err = (m) => ({ error: m });
  const str = (k, most, { need = false } = {}) => {
    const v = b[k] == null ? '' : b[k];
    if (typeof v !== 'string') return { bad: `${k} must be text` };
    const t = v.trim();
    if (need && !t) return { bad: `${k} is needed` };
    if (t.length > most) return { bad: `${k} is longer than ${most} characters` };
    return { v: t };
  };
  const numIn = (k, lo, hi, { int = false, nullable = false } = {}) => {
    const v = b[k];
    if (nullable && (v === null || v === undefined || v === '')) return { v: null };
    const n = typeof v === 'number' ? v : NaN;
    if (!Number.isFinite(n) || n < lo || n > hi || (int && !Number.isInteger(n))) return { bad: `${k} must be ${int ? 'a whole number' : 'a number'} from ${lo} to ${hi}` };
    return { v: n };
  };
  const bool = (k, d) => (b[k] === undefined ? { v: d } : typeof b[k] === 'boolean' ? { v: b[k] } : { bad: `${k} must be true or false` });
  const f = {
    title: str('title', 140, { need: true }), description: str('description', 5000), category: str('category', 60, { need: true }),
    priceNgn: numIn('priceNgn', 1, 50_000_000), stock: numIn('stock', 0, 1_000_000, { int: true }),
    variantsJson: str('variantsJson', 20000), isActive: bool('isActive', true), imageUrlsJson: str('imageUrlsJson', 20000),
    deliveryFeeNgn: numIn('deliveryFeeNgn', 0, 1_000_000), deliveryDays: str('deliveryDays', 60), deliveryZonesJson: str('deliveryZonesJson', 4000),
    shipViaGigLogistics: bool('shipViaGigLogistics', false), weightKg: numIn('weightKg', 0.01, 1000),
    giglBoxDescription: b.giglBoxDescription == null ? { v: null } : str('giglBoxDescription', 120),
    giglBoxLengthCm: numIn('giglBoxLengthCm', 0.1, 1000, { nullable: true }), giglBoxHeightCm: numIn('giglBoxHeightCm', 0.1, 1000, { nullable: true }), giglBoxWidthCm: numIn('giglBoxWidthCm', 0.1, 1000, { nullable: true }),
    videoUrl: str('videoUrl', 600), thumbUrl: str('thumbUrl', 600),
  };
  const value = {};
  for (const k of Object.keys(f)) { if (f[k].bad) return err(f[k].bad); value[k] = f[k].v; }
  // options (Size / Color / ...): the stock is the sum of the options' stock, as checkout reads it
  if (value.variantsJson) {
    const v = parseVariants(value.variantsJson);
    if (!v) return err('variantsJson is not a list of options');
    let sum = 0;
    for (const n of Object.values(v.stock)) { if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > 1_000_000) return err('every option\'s stock must be a whole number from 0 to 1000000'); sum += n; }
    value.stock = sum;
  }
  if (value.deliveryZonesJson) {
    let z; try { z = JSON.parse(value.deliveryZonesJson); } catch (_) { return err('deliveryZonesJson is not a list of delivery fees'); }
    if (!z || typeof z !== 'object' || Array.isArray(z) || Object.keys(z).length > 60
      || Object.entries(z).some(([k, n]) => !k || k.length > 40 || typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 1_000_000)) return err('deliveryZonesJson is not a list of delivery fees');
    // ...and every name one checkout knows (a state, as NG_STATES spells it, or "*" for the rest):
    // checkout leaves out a name it does not know, so a fee written for "Kano State" was never charged
    // and the listing went everywhere at its one fee - while the seller thought it went to Kano only.
    const unknown = Object.keys(z).find((k) => k !== '*' && !NG_STATES.includes(k));
    if (unknown) return err(`"${clip(unknown, 40)}" is not a Nigerian state as the app lists them`);
  }
  // Photos and the video: every address that was not already on this listing must be a file this
  // person uploaded to our own storage. Anything that is not an address (a photo written into the
  // listing itself, as very old app builds did) may only stay, never be added.
  const had = new Set(before ? allMediaUrls(before.imageUrlsJson).concat(allMediaUrls(before.variantsJson), before.videoUrl ? [before.videoUrl] : []) : []);
  const photos = allMediaUrls(value.imageUrlsJson).concat(allMediaUrls(value.variantsJson));
  if (photos.length > 40) return err('too many photos');
  const mine = (url, folder) => !!storage && url.startsWith(`${storage.publicUrl}/${folder}/${uid}/`);
  for (const u of photos) if (!had.has(u) && !mine(u, 'images')) return err('a photo must be one you uploaded to Salog');
  if (value.videoUrl && !had.has(value.videoUrl) && !mine(value.videoUrl, 'videos')) return err('the video must be one you uploaded to Salog');
  if (value.thumbUrl && !(before && before.thumbUrl === value.thumbUrl) && !mine(value.thumbUrl, 'images')) return err('the small photo must be one you uploaded to Salog');
  // No small photo sent (an app build that does not make them, or an edit that left the photos
  // alone): the listing keeps the one it has - unless its first photo changed, which it was of.
  if (b.thumbUrl === undefined && before && before.thumbUrl) {
    const first = (j) => allMediaUrls(j)[0] || '';
    value.thumbUrl = first(value.imageUrlsJson) === first(before.imageUrlsJson) ? before.thumbUrl : '';
  }
  // the category: one of the list - or, on a listing saved before the list, the one it already has
  const listed = MARKET_CATEGORIES.find((c) => c.toLowerCase() === value.category.toLowerCase());
  if (listed) value.category = listed;
  else if (!(before && before.category === value.category)) return err('category must be one of: ' + MARKET_CATEGORIES.join(', '));
  const leftover = (s) => s.replace(MEDIA_URL_RE, '').replace(/[\s"[\],|\\/]/g, '');
  if (leftover(unescapeJsonSlashes(value.imageUrlsJson)) && !(before && value.imageUrlsJson === before.imageUrlsJson)) return err('imageUrlsJson must hold photo addresses only');
  return { value };
}
// Who the listing is written as, if `uid` may write it: { sellerId, sellerName, sellerAvatar,
// pageName } or { status, message }. The same tests firestore.rules makes.
async function listingWriter(uid, pageId) {
  const no = (status, message) => ({ status, message });
  const meSnap = await db.doc(`users/${uid}`).get();
  const me = meSnap.exists ? meSnap.data() : {};
  if (me.banned === true || me.sellingDisabled === true) return no(403, 'Selling is switched off for this account.');
  const nameOf = (u) => clip(u.displayName || u.fullName || u.username || '', 80);
  const pictureOf = (u) => String(u.profilePicUrl || u.avatarUrl || '').slice(0, 600);
  if (!pageId) return { sellerId: uid, sellerName: nameOf(me), sellerAvatar: pictureOf(me), pageName: '' };
  const [pg, team] = await Promise.all([db.doc(`pages/${pageId}`).get(), pageTeamRef(pageId).get()]);
  if (!pg.exists) return no(404, 'This Page no longer exists.');
  const page = pg.data(), role = pageRole(page, team.exists ? team.data() : {}, uid);
  if (role !== 'OWNER' && role !== 'ADMIN') return no(403, 'Only the owner and the admins of this Page can list for it.');
  if (page.ownerBanned === true) return no(403, 'This Page cannot sell right now.');
  const ownerSnap = role === 'OWNER' ? meSnap : await db.doc(`users/${page.ownerId}`).get();
  const owner = ownerSnap.exists ? ownerSnap.data() : {};
  if (owner.banned === true || owner.sellingDisabled === true) return no(403, 'This Page cannot sell right now.');
  return { sellerId: page.ownerId, sellerName: nameOf(owner), sellerAvatar: pictureOf(owner), pageName: clip(page.name || '', 100) };
}
// Create or change one listing. body: the listing's fields, with its id (prod_<ms>[_<8 random>])
// and, for a new listing of a Page, pageId. Answers { ok, id, createdAt }.
app.post('/api/products/save', strictLimit, blockDuringMaintenance, auth, async (req, res) => {
  const b = req.body && typeof req.body === 'object' ? req.body : {};
  const id = String(b.id || '');
  if (!LISTING_ID_RE.test(id)) return fail(res, 400, 'bad listing id');
  try {
    const ref = db.doc(`products/${id}`);
    const beforeSnap = await ref.get();
    const before = beforeSnap.exists ? beforeSnap.data() : null;
    const askedPage = b.pageId == null ? '' : String(b.pageId);
    const pageId = before ? (before.isPageShop && before.pageId ? String(before.pageId) : '') : askedPage;
    if (before && askedPage !== String(before.pageId || '')) return fail(res, 400, 'A listing cannot move to another shop.');
    if (pageId && !okId(pageId)) return fail(res, 400, 'bad page id');
    if (!before) {
      const hc = await db.doc('app_settings/home_config').get();
      if (hc.exists && hc.data().products_creation_paused === true) return fail(res, 403, 'New listings are paused right now. Please try again later.');
    }
    const who = await listingWriter(req.uid, pageId);
    if (who.status) return fail(res, who.status, who.message);
    // A person's own listing: theirs only. A Page's: whoever may manage the Page (checked above) - and
    // its seller never changes, also when the Page has changed hands since (as firestore.rules has it:
    // the listing keeps the owner it was made under).
    if (before && !pageId && before.sellerId !== req.uid) return fail(res, 403, 'This listing is not yours to change.');
    const v = listingFromBody(b, before, req.uid, r2Config());
    if (v.error) return fail(res, 400, v.error);
    const t = nowMs();
    const keepSeller = before && pageId && before.sellerId !== who.sellerId;
    const doc = Object.assign(v.value, { pricePi: v.value.priceNgn, deliveryFeePi: v.value.deliveryFeeNgn,
      sellerId: keepSeller ? before.sellerId : who.sellerId, sellerName: keepSeller ? clip(before.sellerName, 80) : who.sellerName, sellerAvatar: keepSeller ? String(before.sellerAvatar || '').slice(0, 600) : who.sellerAvatar,
      isPageShop: !!pageId, pageId, pageName: who.pageName, updatedAt: t, updatedBy: req.uid });
    if (before) {
      // a listing the admin turned down goes back to wait for the admin once it has been changed
      if (before.reviewState === 'rejected') doc.reviewState = 'pending';
      await ref.set(doc, { merge: true });
      tellWishlisters(id, before, Object.assign({}, before, doc));
      return res.json({ ok: true, id, createdAt: before.createdAt || 0, reviewState: doc.reviewState || before.reviewState || 'approved' });
    }
    // new: a seller's first LISTINGS_REVIEWED_FIRST listings wait for the admin
    // Counted over ALL their listings (two counts, a read per thousand): the ones that are not waiting
    // and not turned down are approved (a listing from before reviews has no reviewState). Until 27
    // November 2026 this looked at any 12 of them only, so a seller with many listings waiting could
    // be asked to wait again though they had approved ones beyond those 12.
    const theirs = db.collection('products').where('sellerId', '==', who.sellerId);
    const [all, waiting] = await Promise.all([theirs.count().get(), theirs.where('reviewState', 'in', ['pending', 'rejected']).count().get()]);
    const approved = all.data().count - waiting.data().count;
    doc.reviewState = approved >= LISTINGS_REVIEWED_FIRST ? 'approved' : 'pending';
    // the time it was made is the server's; at most LISTINGS_PER_DAY a day for one writer
    const countRef = db.doc(`listing_counts/${req.uid}_${dayKey(t)}`);
    const made = await db.runTransaction(async (tx) => {
      const [c, again] = await Promise.all([tx.get(countRef), tx.get(ref)]);
      if (again.exists) return 'exists';
      const n = c.exists ? Number(c.data().n) || 0 : 0;
      if (n >= LISTINGS_PER_DAY) return 'limit';
      tx.set(ref, Object.assign({ id, createdAt: t, rating: 0, reviewsCount: 0, soldCount: 0, activeOrderCount: 0 }, doc));
      tx.set(countRef, { uid: req.uid, day: dayKey(t), n: n + 1 }, { merge: true });
      return 'made';
    });
    if (made === 'exists') return fail(res, 409, 'A listing with this id already exists.');
    if (made === 'limit') return fail(res, 429, `You can add at most ${LISTINGS_PER_DAY} new listings a day.`);
    res.json({ ok: true, id, createdAt: t, reviewState: doc.reviewState });
  } catch (e) { console.error('products save', e.message); fail(res, 500, 'failed'); }
});

// A person's own name and picture, onto their listings, after they changed them (the app asks right
// after saving their profile, which it writes to Firestore itself). A listing carries the name and
// picture it was saved with (sellerName, sellerAvatar), and orders, their notifications and the
// marketplace's search take the seller's name from the listing - so until 27 November 2026 a seller
// who changed their name kept the old one on all of those. The name is what saving a listing would
// write (listingWriter). One write per listing whose name or picture is not the person's now.
app.post('/api/products/restamp-seller', strictLimit, auth, async (req, res) => {
  try {
    const who = await listingWriter(req.uid, '');
    if (who.status) return res.json({ ok: true, changed: 0 });   // may not sell: nobody is shown their listings anyway
    const docs = await allDocs(db.collection('products').where('sellerId', '==', req.uid), 5000);
    const stale = docs.filter((d) => { const p = d.data(); return p.sellerName !== who.sellerName || String(p.sellerAvatar || '') !== who.sellerAvatar; });
    for (let i = 0; i < stale.length; i += 400) {
      const batch = db.batch();
      stale.slice(i, i + 400).forEach((d) => batch.update(d.ref, { sellerName: who.sellerName, sellerAvatar: who.sellerAvatar }));
      await batch.commit();
    }
    res.json({ ok: true, changed: stale.length });
  } catch (e) { console.error('restamp seller', e.message); fail(res, 500, 'failed'); }
});

// Delete one listing - by the person who may change it (as for saving), never while buyers have paid
// for it and not received it. Its reviews go with it, the wish-lists that hold it, and the photos
// and video it carries in our storage (each a file its seller uploaded; one that cannot be removed
// is left, and noted in the log).
app.post('/api/products/:id/delete', strictLimit, auth, async (req, res) => {
  const id = req.params.id;
  if (!LISTING_ID_RE.test(id) && !okId(id)) return fail(res, 400, 'bad listing id');
  try {
    const ref = db.doc(`products/${id}`), snap = await ref.get();
    if (!snap.exists) return res.json({ ok: true, gone: true });
    const p = snap.data(), pageId = p.isPageShop && p.pageId ? String(p.pageId) : '';
    if (pageId) {
      const [pg, team] = await Promise.all([db.doc(`pages/${pageId}`).get(), pageTeamRef(pageId).get()]);
      const role = pg.exists ? pageRole(pg.data(), team.exists ? team.data() : {}, req.uid) : '';
      if (role !== 'OWNER' && role !== 'ADMIN') return fail(res, 403, 'Only the owner and the admins of this Page can delete its listings.');
    } else if (p.sellerId !== req.uid) return fail(res, 403, 'This listing is not yours to delete.');
    if ((Number(p.activeOrderCount) || 0) > 0) return fail(res, 400, 'Buyers have paid for this and not received it yet. It can be deleted once those orders are finished.');
    await db.recursiveDelete(ref);
    await deleteWishlistsOf(id);
    removeListingFiles(p);
    res.json({ ok: true });
  } catch (e) { console.error('products delete', e.message); fail(res, 500, 'failed'); }
});
// The listing's photos and video in our storage, removed in the background (never slows or fails the request).
function removeListingFiles(p) {
  const cfg = r2Config();
  if (!cfg) return;
  const urls = [...new Set(allMediaUrls(p.imageUrlsJson).concat(allMediaUrls(p.variantsJson), p.videoUrl ? [p.videoUrl] : [], p.thumbUrl ? [p.thumbUrl] : []))];
  for (const u of urls) {
    if (!u.startsWith(cfg.publicUrl + '/')) continue;
    const k = u.split('?')[0].slice(cfg.publicUrl.length + 1);
    if (!/^(videos\/[A-Za-z0-9]{1,128}\/\d{6}\/[a-f0-9]{32}\.(mp4|mov|webm|3gp)|images\/[A-Za-z0-9]{1,128}\/\d{6}\/[a-f0-9]{32}\.jpg)$/.test(k)) continue;
    fetch(presign(cfg, { method: 'DELETE', key: k, expires: 60 }), { method: 'DELETE' })
      .then((r) => { if (!r.ok && r.status !== 404) console.warn('listing file not removed', k, r.status); })
      .catch((e) => console.warn('listing file not removed', k, e.message));
  }
}

// ---------------------------------------------------------------
// WISH-LISTS: a person keeps listings they want; they are told when one gets cheaper or is back in
// stock. wishlists/{productId}_{uid} - written by this server only (firestore.rules lets no phone
// near it), so it can be looked up by listing without a collection-group index.
// ---------------------------------------------------------------
const WISHLIST_MOST = 300;
// body: { productId, on: true | false }. Answers { ok, on }.
app.post('/api/wishlist', feedLimit, auth, async (req, res) => {
  const productId = req.body && typeof req.body.productId === 'string' ? req.body.productId : '';   // (true was kept as the listing "true")
  if (!okId(productId)) return fail(res, 400, 'bad listing id');
  const on = !(req.body && req.body.on === false);
  try {
    const ref = db.doc(`wishlists/${productId}_${req.uid}`);
    if (!on) { await ref.delete(); return res.json({ ok: true, on: false }); }
    const [p, had] = await Promise.all([db.doc(`products/${productId}`).get(), ref.get()]);
    if (!p.exists) return fail(res, 404, 'This listing is no longer there.');
    // Kept already: nothing to count, nothing to learn - and when it was first kept stays as it was.
    if (had.exists) return res.json({ ok: true, on: true });
    // How many this person keeps: a count (one read per thousand), not the documents themselves -
    // until 27 November 2026 every heart tapped read all of them, up to 300 reads.
    if ((await db.collection('wishlists').where('uid', '==', req.uid).count().get()).data().count >= WISHLIST_MOST) return fail(res, 400, `You can keep at most ${WISHLIST_MOST} listings.`);
    const d = p.data();
    await ref.set({ uid: req.uid, productId, at: nowMs(), priceAtSave: Number(d.priceNgn) || 0 }, { merge: true });
    // keeping a listing says a lot about what they are after (in the background; never fails the save)
    applySignals(req.uid, [{ type: 'SAVE', targetType: 'PRODUCT', targetId: productId, category: d.category || '', authorId: d.sellerId || '' }]).catch((e) => console.warn('save signal', e.message));
    res.json({ ok: true, on: true });
  } catch (e) { console.error('wishlist', e.message); fail(res, 500, 'failed'); }
});
// The ids of the listings I keep, newest first.
app.get('/api/wishlist', feedLimit, auth, async (req, res) => {
  try {
    const s = await db.collection('wishlists').where('uid', '==', req.uid).limit(WISHLIST_MOST).get();
    const items = s.docs.map((d) => d.data()).sort((a, b) => (b.at || 0) - (a.at || 0)).map((w) => w.productId);
    res.json({ items });
  } catch (e) { console.error('wishlist list', e.message); fail(res, 500, 'failed'); }
});
// "Not for me": this listing is left out of all of this person's lists from now on, and what it is -
// its category, its seller, its title's words - counts a little against it in their order (a
// little: one phone case they do not want is not "no more phones"). { productId, undo?: true } -
// undo shows it again (what it counted against stays, and fades like everything else).
app.post('/api/market/not-interested', feedLimit, auth, async (req, res) => {
  const productId = req.body && typeof req.body.productId === 'string' ? req.body.productId : '';   // (true was kept as the listing "true")
  if (!okId(productId)) return fail(res, 400, 'bad listing id');
  const undo = !!(req.body && req.body.undo === true);
  try {
    const ref = db.doc(`users/${req.uid}/interest_profile/profile`);
    await db.runTransaction(async (tx) => {
      const cur = (await tx.get(ref)).data() || {};
      const was = Array.isArray(cur.hidden) ? cur.hidden.filter((id) => okId(id) && id !== productId) : [];
      tx.set(ref, { hidden: (undo ? was : [productId].concat(was)).slice(0, HIDDEN_MOST), updatedAt: nowMs() }, { merge: true });
    });
    if (!undo) {
      const facts = productFacts(productId);
      await applySignals(req.uid, [{ type: 'NOT_FOR_ME', targetType: 'PRODUCT', targetId: productId, category: facts ? facts.category : '', authorId: facts ? facts.sellerId : '' }]);
    }
    countMetric({ marketNotForMe: undo ? 0 : 1 });
    res.json({ ok: true, hidden: !undo });
  } catch (e) { console.error('not interested', e.message); fail(res, 500, 'failed'); }
});
// A listing was changed: tell the people who keep it if it got cheaper, or came back in stock.
// In the background; never slows or fails the save.
// "Cheaper" means at least WISH_CHEAPER_BY cheaper (a price taken down by N1 again and again must not
// become a stream of notifications), and one person hears each kind of news about one listing at most
// once in WISH_TELL_EVERY_MS (toldCheaperAt / toldBackAt on their wishlist document).
const WISH_CHEAPER_BY = 0.03, WISH_TELL_EVERY_MS = 24 * 3600000;
// EVERY wish-list entry of a listing, 500 at a time in the order of their names, until there are no more (a bound far
// above any listing stays). Until 17 December 2026 each use read the first 500 in no set order: of a listing kept by
// more people, the rest were never told of its new price, and were left holding it once it was deleted.
async function wishlistsOf(productId, fields) {
  const out = []; let last = null;
  for (let i = 0; i < 40; i++) {
    let q = db.collection('wishlists').where('productId', '==', productId);
    if (fields) q = q.select(...fields);
    q = q.orderBy('__name__').limit(500);
    if (last) q = q.startAfter(last);
    const docs = (await q.get()).docs;
    out.push(...docs);
    if (docs.length < 500) break;
    last = docs[docs.length - 1];
  }
  return out;
}
// ...and deletes them, 400 to a batch
async function deleteWishlistsOf(productId) {
  const docs = await wishlistsOf(productId, []).catch(() => []);
  for (let i = 0; i < docs.length; i += 400) { const batch = db.batch(); docs.slice(i, i + 400).forEach((d) => batch.delete(d.ref)); await batch.commit().catch(() => {}); }
}
function tellWishlisters(productId, before, after) {
  const cheaper = Number(after.priceNgn) > 0 && Number(after.priceNgn) <= Number(before.priceNgn) * (1 - WISH_CHEAPER_BY);
  const back = !(Number(before.stock) > 0) && Number(after.stock) > 0;
  // (not for a listing nobody may buy: switched off, waiting for the admin, turned down)
  if ((!cheaper && !back) || listingOffSale(after)) return;
  const title = clip(after.title, 60), t = nowMs(), field = cheaper ? 'toldCheaperAt' : 'toldBackAt';
  wishlistsOf(productId).then((docs) => {
    for (const d of docs) {
      const w = d.data();
      if (!okId(w.uid) || w.uid === after.sellerId) continue;
      if (t - (Number(w[field]) || 0) < WISH_TELL_EVERY_MS) continue;
      d.ref.set({ [field]: t }, { merge: true }).catch(() => {});
      notifyUser(w.uid, cheaper
        ? { title: 'Price dropped', body: `${title} is now ₦${Number(after.priceNgn).toLocaleString('en-NG')}`, extra: { type: 'social', kind: 'WISHLIST', productId } }
        : { title: 'Back in stock', body: `${title} is available again`, extra: { type: 'social', kind: 'WISHLIST', productId } }).catch(() => {});
    }
  }).catch((e) => console.warn('wishlist notify', e.message));
}
// A cancelled order gave a sold-out listing its stock back (restoreOrderStock): the people who keep
// it hear "back in stock" too, not only when its seller restocks it by hand. In the background.
listingBackInStock = (productId) => {
  if (!okId(productId)) return;
  db.doc(`products/${productId}`).get().then((s) => { if (s.exists) tellWishlisters(productId, Object.assign({}, s.data(), { stock: 0 }), s.data()); })
    .catch((e) => console.warn('back in stock', e.message));
};

// ---------------------------------------------------------------
// CUSTOMER SUPPORT: a person writes to Salog; Salog support answers from the admin page. All access goes through the server.
// support_tickets/{id} + support_tickets/{id}/messages/{id}
// ---------------------------------------------------------------
const SUPPORT_TOPICS = ['Order problem', 'Payment or refund', 'My account', 'Report a bug', 'Other'];
const supportReadLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(40), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
const ticketView = (t) => ({
  id: t.id, topic: t.topic || '', status: t.status, orderId: t.orderId || '', createdAt: t.createdAt || 0,
  lastMessageAt: t.lastMessageAt || 0, lastMessageRole: t.lastMessageRole || '', lastMessageText: t.lastMessageText || '',
  userId: t.userId || '', userName: t.userName || '',
});
const ticketMessages = async (id, limit = 300) => (await db.collection(`support_tickets/${id}/messages`).orderBy('at').limit(limit).get())
  .docs.map((x) => { const m = x.data(); return { id: m.id, role: m.senderRole, text: m.text || '', urls: m.urls || [], at: m.at || 0 }; });
async function addTicketMessage(ticketId, { uid, role, text, urls }) {
  const id = crypto.randomUUID(); const t = nowMs();
  await db.doc(`support_tickets/${ticketId}/messages/${id}`).set({ id, senderId: uid, senderRole: role, text, urls, at: t });
  await db.doc(`support_tickets/${ticketId}`).set({ lastMessageAt: t, lastMessageRole: role, lastMessageText: clip(text, 140), updatedAt: t, status: 'OPEN' }, { merge: true });
}

app.post('/api/support/tickets', strictLimit, auth, async (req, res) => {
  const text = clip(req.body.text, 2000);
  if (text.length < 5) return fail(res, 400, 'please describe the problem');
  const topic = SUPPORT_TOPICS.includes(req.body.topic) ? req.body.topic : 'Other';
  try {
    const open = await db.collection('support_tickets').where('userId', '==', req.uid).where('status', '==', 'OPEN').limit(6).get();
    if (open.size >= 5) throw new Error('You already have 5 open requests. Wait for a reply before sending more.');
    let orderId = clip(req.body.orderId, 80);
    if (orderId) {                                                    // only link an order the person is part of
      const o = (await db.doc(`orders/${orderId}`).get()).data();
      if (!o || (o.buyerId !== req.uid && o.sellerId !== req.uid)) orderId = '';
    }
    const u = (await db.doc(`users/${req.uid}`).get()).data() || {};
    const id = crypto.randomUUID(); const t = nowMs();
    await db.doc(`support_tickets/${id}`).set({ id, userId: req.uid, userName: clip(u.name || u.username || '', 80), topic, orderId, status: 'OPEN', createdAt: t, updatedAt: t, lastMessageAt: t, lastMessageRole: 'USER', lastMessageText: clip(text, 140) });
    const mid = crypto.randomUUID();
    await db.doc(`support_tickets/${id}/messages/${mid}`).set({ id: mid, senderId: req.uid, senderRole: 'USER', text, urls: cleanEvidenceUrls(req.body.evidenceUrls, req.uid), at: t });
    res.json({ ok: true, id });
  } catch (e) { fail(res, 400, e.message); }
});

app.get('/api/support/tickets', supportReadLimit, auth, async (req, res) => {
  // my 50 most recently active tickets (it was any 50 of mine, put in order)
  try {
    const docs = await listInOrder('support_tickets', 'userId', req.uid, 'lastMessageAt', 'desc', 50);
    res.json({ tickets: docs.map((x) => ticketView(x.data())).sort((a, b) => b.lastMessageAt - a.lastMessageAt) });
  } catch (e) { console.error('support tickets', e.message); fail(res, 500, 'failed'); }
});

app.get('/api/support/tickets/:id', supportReadLimit, auth, async (req, res) => {
  const t = (await db.doc(`support_tickets/${req.params.id}`).get()).data();
  if (!t || t.userId !== req.uid) return fail(res, 404, 'not found');
  res.json({ ticket: ticketView(t), messages: await ticketMessages(req.params.id) });
});

app.post('/api/support/tickets/:id/message', strictLimit, auth, async (req, res) => {
  const text = clip(req.body.text, 2000);
  if (text.length < 2) return fail(res, 400, 'write a message first');
  try {
    const t = (await db.doc(`support_tickets/${req.params.id}`).get()).data();
    if (!t || t.userId !== req.uid) throw new Error('forbidden');
    await addTicketMessage(req.params.id, { uid: req.uid, role: 'USER', text, urls: cleanEvidenceUrls(req.body.evidenceUrls, req.uid) });
    res.json({ ok: true });
  } catch (e) { fail(res, 400, e.message); }
});

// The buyer / seller read the dispute thread through the server (no dependence on database read rules).
const disputeReadLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(40), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.get('/api/orders/:id/dispute', disputeReadLimit, auth, async (req, res) => {
  const dRef = db.doc(`disputes/${req.params.id}`);
  const d = (await dRef.get()).data();
  if (!d || (d.buyerId !== req.uid && d.sellerId !== req.uid)) return fail(res, 404, 'not found');
  const ms = await dRef.collection('messages').orderBy('at').limit(200).get();
  res.json({
    status: d.status, reason: d.reason || '', evidenceUrls: d.evidenceUrls || [], resolutionNote: d.resolutionNote || '',
    messages: ms.docs.map((x) => { const m = x.data(); return { id: m.id, role: m.senderRole, text: m.text || '', urls: m.urls || [], at: m.at || 0 }; }),
  });
});

app.post('/api/orders/:id/dispute/message', strictLimit, auth, async (req, res) => {
  const text = clip(req.body.text, 2000);
  if (text.length < 2) return fail(res, 400, 'write a message first');
  try {
    const o = (await db.doc(`orders/${req.params.id}`).get()).data();
    if (!o) throw new Error('forbidden');
    let role = o.buyerId === req.uid ? 'BUYER' : o.sellerId === req.uid ? 'SELLER' : null;
    // Not the buyer and not the literal seller - still fine if req.uid is an ADMIN of the order's
    // Page (same allowance as /accept and /cancel above: an admin can now run Sell/Orders for a
    // Page too, see canManagePageBusiness in MainApp.kt). Without this, a Page's admin could never
    // reply in a dispute over the Page's own order.
    if (!role && o.isPageShop && o.pageId) {
      const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${o.pageId}`).get(), pageTeamRef(o.pageId).get()]);
      if (pgSnap.exists && pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid) === 'ADMIN') role = 'SELLER';
    }
    if (!role) throw new Error('forbidden');
    await addDisputeMessage(req.params.id, { uid: req.uid, role, name: role === 'BUYER' ? o.buyerName : o.sellerName, text, urls: cleanEvidenceUrls(req.body.evidenceUrls, req.uid) });
    res.json({ ok: true });
  } catch (e) { fail(res, 400, e.message); }
});

// ---------------------------------------------------------------
// 5. CANCEL / DECLINE before acceptance (buyer or seller) + Paystack refund
// ---------------------------------------------------------------
// `reference` is this refund OBLIGATION's own durable Paystack idempotency key - minted once, the
// moment escrowStatus first becomes REFUND_PENDING (see cancelOrder(), resolve-dispute's refund
// branch, and accept-with-removal's whole-cancellation branch, each of which mints-or-reuses it in
// the SAME transaction as that transition), and reused on every later attempt for as long as this
// exact obligation stays unresolved (claimRefundAttempt() below never mints a different one).
// REQUIRED, not optional: a second AI's security review found this function previously called
// Paystack with no reference at all, so a crash between sending that request and recording its
// outcome could cost a second, real refund on retry - Paystack's own /refund endpoint rejects a
// reused reference with 409 and creates no new refund, which only works if every caller, including
// the very first one, actually sends one.
// What to ask Paystack to send back when a WHOLE order is refunded. Normally nothing is named and
// Paystack returns the full payment. But an order the seller accepted after removing an item has
// already had that item's share refunded on its own (pendingItemRefundReference is what shows it;
// totalNgn was lowered to what is left at the same moment - see /api/orders/:id/accept), so what is
// owed back now is only what is left. Paystack's own page says a request with no amount is "a full
// refund" and that a refund may not exceed the payment; it does not say what a "full refund" does once
// part of the payment has already gone back. Naming the amount is right whichever way that goes, and
// leaves the removed item's own refund (which may not have reached Paystack yet) to finish by itself.
const wholeRefundAmountKobo = (o) => (o && o.pendingItemRefundReference && o.totalNgn > 0 ? Math.round(o.totalNgn * 100) : 0);

// amountKobo: see wholeRefundAmountKobo() just above - 0/undefined means "the full payment".
async function refundOrder(orderId, paystackReference, reference, amountKobo) {
  if (!reference) { console.error('refundOrder: refusing to call Paystack with no durable reference', orderId); return false; }
  const body = { transaction: paystackReference, reference };
  if (amountKobo > 0) body.amount = amountKobo;
  // A 409 here means this reference already exists at Paystack - an earlier attempt (ours, right before
  // a crash, or one that simply won a concurrent claim first) already created the refund; askForRefund()
  // then looks that refund up instead of guessing at it or sending a fresh reference. An uncertain
  // answer ('') is never treated as success.
  const state = await askForRefund(body);
  return settleOrderRefund(orderId, reference, state);
}

// Writes down what Paystack said about an order's whole refund (`state` as askForRefund() returns it).
//   processed -> REFUNDED, with the same timeline entry the refund.processed webhook writes
//   anything else -> escrowStatus stays REFUND_PENDING, a state the retry loop keeps working on, never
//   a separate "failed" dead end:
//     failed  - refundReferenceFailed, so the next claim mints a fresh reference instead of retrying
//               one that can never succeed;
//     pending / processing / needs-attention - refundInFlight: Paystack has it, and from here on the
//               retry loop only looks at it (see REFUND_STATES_IN_FLIGHT).
// Guarded, in a transaction: the answer took a network call to get, and meanwhile the webhook may have
// settled this order (it used to be possible for this function's plain write to put a REFUNDED order
// back to REFUND_PENDING), or the order may have moved on to a newer reference.
async function settleOrderRefund(orderId, reference, state) {
  const oRef = db.doc(`orders/${orderId}`);
  if (state === 'processed') {
    await refundOneOrder(oRef, true, orderId);
    return true;
  }
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(oRef);
    const o = snap.exists ? snap.data() : null;
    if (!o || o.escrowStatus !== 'REFUND_PENDING' || o.refundReference !== reference) return;
    const t = nowMs();
    const inFlight = REFUND_STATES_IN_FLIGHT.includes(state);
    const upd = { refundReferenceFailed: state === 'failed', refundCheckedAt: t };
    if (state) Object.assign(upd, { refundState: state, refundInFlight: inFlight });
    if (inFlight) {
      const since = o.refundInFlightSince || t;
      upd.refundInFlightSince = since;
      // Paystack is waiting for a person (it needs the buyer's bank details), or has had this far too long.
      if (state === 'needs-attention' || t - since > REFUND_TOO_LONG_MS) upd.refundNeedsAttention = true;
    }
    tx.update(oRef, upd);
  });
  return false;
}

// retryPendingRefunds() (the automatic job) and the admin's manual /api/admin/jobs/retry-refunds BOTH
// scan for already-REFUND_PENDING orders and could race each other on the SAME stale order, each
// passing a wall-clock cooldown check independently and both firing a concurrent /refund call for the
// same Paystack reference - found by a security audit. This claims one attempt atomically (cooldown +
// 10-attempt cap, same limits as before) so only one caller's transaction can win for a given order;
// the other sees the freshly-bumped updatedAt and backs off. Shared by both retry callers so they can
// never drift apart. Built on the SAME claimRefundReferenceAttempt() helper claimItemRefundAttempt()/
// claimCheckoutRefundAttempt() use below, so a retry here reuses the exact same durable reference
// cancelOrder()/resolve-dispute/accept-with-removal minted when they first created this obligation,
// rather than risking a fresh, undeduplicated one on every retry.
async function claimRefundAttempt(orderId, { ignoreCap = false } = {}) {
  return claimRefundReferenceAttempt(db.doc(`orders/${orderId}`), orderId, {
    isEligible: (o) => o.escrowStatus === 'REFUND_PENDING',
    attemptsField: 'refundAttempts', triedAtField: 'updatedAt',
    referenceField: 'refundReference', referenceDeadField: 'refundReferenceFailed', referencePrefix: 'refund',
    inFlightField: 'refundInFlight', checkedAtField: 'refundCheckedAt', ignoreCap,
  });
}

// GET /refund?reference=... - the one way to learn what a refund `reference` actually did after a
// reused reference comes back 409 (see claimItemRefundAttempt/claimCheckoutRefundAttempt below):
// 409 only ever means "no NEW refund was created by THIS call", never what the earlier call that
// first used this reference actually achieved. Returns that refund's own record (Paystack's own
// refund.status is 'pending', 'processed' or 'failed') or null when that cannot be determined right
// now - every caller must treat null exactly like an uncertain outcome, never as either answer.
//
// The answer is only trusted when it can be THE refund that was asked about. Paystack's guide to
// refunds documents this lookup (List Refunds with a `reference` filter); its API reference page for
// the same endpoint does not list that filter at all. If the filter were ever ignored, the answer would
// be the account's latest refunds - some OTHER refund's status - and this function used to take the
// first of them as its answer: one buyer's refund marked finished, or dead, on another's word. So:
//   - a record that names its own reference is accepted only if that reference is the one asked for;
//   - a single record that names none is accepted, as before (there is nothing to check it against);
//   - several records of which none can be tied to this reference are no answer at all (null).
async function verifyRefundByReference(reference, call = paystack) {
  const a = await lookUpRefund(reference, call);
  return a.answer === 'found' ? a.row : null;
}
// The same lookup, saying WHY when there is no record to return - the admin's refund check (see
// buildRefundCheck) must tell "Paystack has no such refund" from "Paystack could not be asked":
//   found       - `row` is this refund's record
//   none        - Paystack answered, and has no refund under this reference
//   unclear     - Paystack answered with record(s) that cannot be tied to this reference
//   unreachable - no usable answer (the request failed, or carried no data)
async function lookUpRefund(reference, call = paystack) {
  try {
    const v = await call('GET', `/refund?reference=${encodeURIComponent(reference)}`);
    if (!v.ok || !v.json || !v.json.data) return { answer: 'unreachable' };
    const given = Array.isArray(v.json.data) ? v.json.data : [v.json.data];
    const rows = given.filter((r) => r && typeof r === 'object');
    const mine = rows.filter((r) => refundRowIsFor(r, reference) === true);
    if (mine.length === 1) return { answer: 'found', row: mine[0] };
    if (!mine.length && rows.length === 1 && refundRowIsFor(rows[0], reference) === null) return { answer: 'found', row: rows[0] };
    if (!rows.length) return { answer: given.length ? 'unclear' : 'none' };   // an empty list is "none"; a list of things that are not records is no answer
    console.error('refund lookup: Paystack answered with', rows.length, 'record(s) that cannot be tied to the reference asked for - treated as no answer:', reference);
    return { answer: 'unclear' };
  } catch (e) { return { answer: 'unreachable' }; }
}
// Is this refund record (from Paystack) the refund known to Salog as `reference`? true / false when the
// record names a refund reference of its own (Paystack treats references as case-insensitive), null
// when it names none and so cannot say. Every reference Salog mints is <kind>_<payment reference>_<16
// hex>; a record whose `reference` is just that payment's own reference is naming the payment, not a
// refund, and counts as naming none.
function refundRowIsFor(row, reference) {
  const ours = String(reference).toLowerCase();
  const shape = /^[a-z]+_(.+)_[0-9a-f]{16}$/.exec(ours);
  const payment = shape ? shape[1] : null;
  const named = [row.reference, row.refund_reference].filter((x) => typeof x === 'string' && x !== '').map((x) => x.toLowerCase()).filter((x) => x !== payment);
  if (!named.length) return null;
  return named.includes(ours);
}

// Every caller below learns a partial-item-refund's outcome ('processed' or 'failed') only after a real
// Paystack network call (the POST /refund itself, or a GET verify-by-reference after a 409) - and real
// wall-clock time passes during that call. A security review caught the gap this leaves: the order was
// read (or claimed) BEFORE that call started, so by the time the caller is ready to write the answer
// back, THIS EXACT obligation may already have been resolved and REPLACED by a brand-new one (same or
// different amount) - a time-of-check/time-of-use race. Writing the old answer unconditionally would
// silently clear or kill the NEW obligation instead of the one Paystack actually just answered about -
// the same stale-webhook mistake onRefund() already closed once, just moved earlier, into the gap
// between learning the answer and writing it rather than between a webhook arriving and reading.
// checkedReference/checkedKobo are exactly what was true of the order at the moment THIS Paystack call
// was launched (the reference asked about, and the amount that obligation was for) - this re-reads the
// order fresh, inside a transaction, and writes only if BOTH still match right now. If either changed,
// the order has moved on to a different obligation and this stale answer is simply dropped - never
// overwriting or clearing whatever is current. outcome must be 'processed' or 'failed'; any other
// result (still in flight, or an uncertain verify) must never reach this function at all.
async function settlePartialItemRefundIfStillCurrent(oRef, checkedReference, checkedKobo, outcome) {
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(oRef);
    if (!snap.exists) return;
    const o = snap.data();
    if (o.pendingItemRefundReference !== checkedReference || o.pendingItemRefundKobo !== checkedKobo) return;
    // itemRefundedKobo/At: what was given back for the removed item(s), kept on the order once the
    // obligation itself is cleared. Until now the amount simply vanished with pendingItemRefundKobo,
    // so nothing could later be compared with what Paystack says it refunded (the refund check).
    if (outcome === 'processed') tx.update(oRef, { pendingItemRefundKobo: 0, pendingItemRefundReferenceFailed: false, pendingItemRefundInFlight: false, itemRefundedKobo: checkedKobo, itemRefundedAt: nowMs() });
    else if (outcome === 'failed') tx.update(oRef, { pendingItemRefundReferenceFailed: true, pendingItemRefundInFlight: false });
    // A third outcome since the rule above was written: Paystack has this refund and is working on it
    // (see REFUND_STATES_IN_FLIGHT). Nothing is cleared and nothing is marked dead - the obligation is
    // only noted as being in Paystack's hands, so retryPendingItemRefunds() looks at it from now on
    // instead of sending it again and counting that as a failure. Anything else is still ignored.
    else if (REFUND_STATES_IN_FLIGHT.includes(outcome)) tx.update(oRef, { pendingItemRefundInFlight: true });
  });
}

// retryPendingItemRefunds() and reconcileCheckouts()'s refund branch (both below) used to check
// their own cooldown and bump their attempt counter with a plain, non-transactional update before
// ever calling Paystack - exactly the race claimRefundAttempt() above already closed once for full
// order refunds ("found by a security audit"), just never carried over to these two other refund
// code paths. Two server instances racing the SAME order/checkout could both read the same stale
// "last tried at", both pass the cooldown check, and both fire a real duplicate /refund call.
// Shared by both: claims one attempt atomically on whichever doc [ref]/[fields] describe, and
// returns the durable Paystack `reference` to send with it (generated once, persisted, and reused
// on every later attempt for as long as this exact obligation stays unresolved) rather than a bare
// boolean - Paystack's own /refund endpoint rejects a reused reference with a 409 and creates no new
// refund, so even a crash between sending a request and recording its outcome can never cost a
// second, real refund once that attempt's reference is reused. Returns null when nothing may be
// claimed right now.
//
// Two later additions, both optional:
// - [inFlightField]/[checkedAtField]: once Paystack HAS a refund and is working on it (see
//   REFUND_STATES_IN_FLIGHT), the claim that comes back is `lookOnly` - the caller must only ask
//   Paystack what the reference has done (verifyRefundByReference), never send it again. A look is not
//   an attempt: it is not counted towards the cap of ten, it is spaced by refundRecheckGapMs() rather
//   than ten minutes, and the time it happened goes in [checkedAtField], leaving [triedAtField] to
//   mean "when this was last SENT".
// - [ignoreCap]: for the admin's own "Retry pending refunds" button only. Ten failed tries stop the
//   automatic loop; a person deciding to try once more is not that loop. The cooldown still applies.
async function claimRefundReferenceAttempt(ref, id, { isEligible, attemptsField, triedAtField, referenceField, referenceDeadField, referencePrefix, inFlightField, checkedAtField, ignoreCap }) {
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const o = snap.exists ? snap.data() : null;
    if (!o || !isEligible(o)) return null;
    if (inFlightField && o[inFlightField] === true && o[referenceField] && !o[referenceDeadField]) {
      const t = nowMs(), sent = o[triedAtField] || 0;
      if (t - Math.max(sent, o[checkedAtField] || 0) < refundRecheckGapMs(t - sent)) return null;
      tx.update(ref, { [checkedAtField]: t });
      return { reference: o[referenceField], data: o, lookOnly: true };
    }
    if (!ignoreCap && (o[attemptsField] || 0) >= 10) return null;
    if (nowMs() - (o[triedAtField] || 0) < 10 * MIN) return null;
    // Reuse the existing reference UNLESS it was already confirmed "failed" (see refundConfirmedFailed()
    // above) - that one is dead and can never become processed, so this is the one case where minting a
    // fresh reference is correct instead of reusing. [referenceDeadField] is cleared the moment a fresh
    // one is minted, so it only ever means "the reference CURRENTLY on this field is the dead one".
    const reusable = o[referenceField] && !o[referenceDeadField];
    const reference = reusable ? o[referenceField] : `${referencePrefix}_${id}_${crypto.randomBytes(8).toString('hex')}`;
    tx.update(ref, { [attemptsField]: FieldValue.increment(1), [triedAtField]: nowMs(), [referenceField]: reference, [referenceDeadField]: false });
    return { reference, data: o };
  });
}

// orders/{id} where pendingItemRefundKobo > 0: accept-with-removal's own immediate attempt
// (POST /api/orders/:id/accept) failed or crashed before it ever ran, see that route's comment for
// where pendingItemRefundReference first comes from.
async function claimItemRefundAttempt(orderId) {
  return claimRefundReferenceAttempt(db.doc(`orders/${orderId}`), orderId, {
    isEligible: (o) => o.pendingItemRefundKobo > 0 && !!o.paystackReference,
    attemptsField: 'pendingItemRefundAttempts', triedAtField: 'pendingItemRefundAt',
    referenceField: 'pendingItemRefundReference', referenceDeadField: 'pendingItemRefundReferenceFailed', referencePrefix: 'itemrefund',
    inFlightField: 'pendingItemRefundInFlight', checkedAtField: 'pendingItemRefundCheckedAt',
  });
}

// pending_checkouts/{id} already in REFUND_NEEDED/REFUND_FAILED: onChargeSuccess()'s own immediate
// attempt failed or crashed before it ever ran, see that function's comment for where
// refundReference first comes from.
// ignoreCap (the admin's own retry button, never the automatic loop) also reopens a checkout the loop
// had given up on.
async function claimCheckoutRefundAttempt(checkoutId, { ignoreCap = false } = {}) {
  return claimRefundReferenceAttempt(db.doc(`pending_checkouts/${checkoutId}`), checkoutId, {
    isEligible: (c) => c.status === 'REFUND_NEEDED' || c.status === 'REFUND_FAILED' || (ignoreCap && c.status === 'REFUND_GAVE_UP'),
    attemptsField: 'refundAttempts', triedAtField: 'refundTriedAt',
    referenceField: 'refundReference', referenceDeadField: 'refundReferenceFailed', referencePrefix: 'ckoutrefund',
    inFlightField: 'refundInFlight', checkedAtField: 'refundCheckedAt', ignoreCap,
  });
}

// uid = the buyer/seller asking; uid === null means the system (auto-cancel after the seller stays silent).
async function cancelOrder(orderId, uid, { unshipped = false } = {}) {
  const oRef = db.doc(`orders/${orderId}`);
  let order;
  const cameBack = new Set();
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(oRef);
    const o = snap.data();
    if (!o) throw new Error('forbidden');
    if (uid !== null && o.buyerId !== uid && o.sellerId !== uid) {
      // Not the buyer and not the literal seller - still fine if uid is an ADMIN of the order's
      // Page (same check as /accept above: an admin can now run Sell/Orders for a Page too, see
      // canManagePageBusiness in MainApp.kt). o.sellerId is always the Page's own OWNER (see the
      // /products create rule in firestore.rules), so the owner already passed above.
      let authorized = false;
      if (o.isPageShop && o.pageId) {
        const [pgSnap, teamSnap] = await Promise.all([tx.get(db.doc(`pages/${o.pageId}`)), tx.get(pageTeamRef(o.pageId))]);
        if (pgSnap.exists && pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, uid) === 'ADMIN') authorized = true;
      }
      if (!authorized) throw new Error('forbidden');
    }
    const okStatus = o.status === 'PAID_PENDING_ACCEPTANCE' || (unshipped && o.status === 'ACCEPTED');
    if (!okStatus || o.escrowStatus !== 'LOCKED') throw new Error('invalid state');
    await restoreOrderStock(tx, o, cameBack);
    const t = nowMs();
    // This refund obligation's own durable Paystack idempotency key (see claimRefundAttempt() above)
    // - minted here, the one time this obligation is ever newly created (o.refundReference can only
    // already be set if some earlier, abandoned transaction attempt got this far before a conflict
    // forced a retry - escrowStatus was just confirmed LOCKED above, and a locked order can never
    // already have a full-refund obligation, so o.refundReference || mint-fresh is the same
    // never-reuse-a-different-obligation's-reference rule every claim below also follows). So that
    // even this very FIRST Paystack call (made right after this transaction commits, below) is
    // already covered: if the server crashes after sending it but before recording the outcome,
    // claimRefundAttempt()/retryPendingRefunds() reuse this exact SAME reference on the next attempt
    // instead of risking a second, real refund under a fresh one.
    const refundReference = o.refundReference || `refund_${orderId}_${crypto.randomBytes(8).toString('hex')}`;
    tx.update(oRef, { status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', cancelledAt: t, updatedAt: t, refundAttempts: 1, refundReference });
    const byBuyer = uid !== null && o.buyerId === uid;
    timelineEntry(tx, orderId, {
      status: 'CANCELLED', escrowStatus: 'REFUND_PENDING',
      title: uid === null ? (unshipped ? 'Order cancelled: the seller did not ship in time' : 'Order cancelled: the seller did not respond in 48 hours')
        : byBuyer ? 'Order cancelled by buyer' : 'Order declined by seller',
      description: 'A full refund has been requested.',
      actorName: uid === null ? 'Salog Buyer Protection' : byBuyer ? 'Buyer' : 'Seller',
      actorRole: uid === null ? 'ESCROW_VAULT' : byBuyer ? 'BUYER' : 'SELLER',
    });
    order = o; order.refundReference = refundReference;
  });
  cameBack.forEach((id) => listingBackInStock(id));
  const cancelBody = (who) => who === order.buyerId
    ? `Your order for ${order.productTitle} was cancelled. A full refund has been requested.`
    : `The order for ${order.productTitle} was cancelled.`;
  for (const who of new Set([order.buyerId, order.sellerId])) {
    if (uid !== null && who === uid) continue;                       // the person who pressed the button already knows
    notifyUser(who, { title: 'Order cancelled', body: cancelBody(who), orderId, status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', productTitle: order.productTitle });
  }
  return refundOrder(orderId, order.paystackReference, order.refundReference, wholeRefundAmountKobo(order));
}

app.post('/api/orders/:id/cancel', strictLimit, auth, async (req, res) => {
  try {
    const refunded = await cancelOrder(req.params.id, req.uid);
    res.json({ ok: true, refunded });
  } catch (e) { fail(res, 400, e.message); }
});

// Seller accepts a (possibly multi-item) order. For a cart order (itemsJson not empty) the seller may first
// remove items they can no longer fulfil (removeProductIds): that item's share is refunded to the buyer at
// once, its stock is restored, and the order continues with whatever remains — never partially accepted
// without the buyer being made whole for what was removed. A legacy single-item order has nothing to review,
// so it is accepted exactly as before. If every item is removed, the whole order is cancelled and refunded.
app.post('/api/orders/:id/accept', strictLimit, auth, async (req, res) => {
  const removeIds = Array.isArray(req.body.removeProductIds)
    ? req.body.removeProductIds.filter((x) => typeof x === 'string').slice(0, MAX_CART_ITEMS) : [];
  const oRef = db.doc(`orders/${req.params.id}`);
  let result, payRef;
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(oRef);
      if (!snap.exists) throw new Error('order not found');
      const o = snap.data();
      if (o.sellerId !== req.uid) {
        // Not the literal seller - still fine if req.uid is an ADMIN of the Page this order
        // belongs to (an admin can now run Sell/Orders for a Page too, see
        // canManagePageBusiness in MainApp.kt). o.sellerId is always the Page's own OWNER (see
        // the /products create rule in firestore.rules), so the owner already passed above and
        // never reaches this branch - only a team member needs it.
        let authorized = false;
        if (o.isPageShop && o.pageId) {
          const [pgSnap, teamSnap] = await Promise.all([tx.get(db.doc(`pages/${o.pageId}`)), tx.get(pageTeamRef(o.pageId))]);
          if (pgSnap.exists && pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid) === 'ADMIN') authorized = true;
        }
        if (!authorized) throw new Error('forbidden');
      }
      payRef = o.paystackReference || req.params.id;
      // A retry (lost connection, double tap) must not look like a failure: if this order is already
      // accepted, confirm success instead of rejecting a second, harmless call.
      if (o.status === 'ACCEPTED') {
        result = { ok: true, cancelled: false, removedCount: 0, refundKobo: 0, title: o.productTitle, alreadyAccepted: true };
        return;
      }
      if (o.status !== 'PAID_PENDING_ACCEPTANCE' || o.escrowStatus !== 'LOCKED') throw new Error('this order can no longer be accepted');
      let items = null;
      try { const parsed = JSON.parse(o.itemsJson || '[]'); if (Array.isArray(parsed) && parsed.length) items = parsed; } catch (_) { /* legacy order */ }

      const t = nowMs();
      if (!items || !removeIds.length) {
        tx.update(oRef, { status: 'ACCEPTED', acceptedAt: t, updatedAt: t });
        timelineEntry(tx, req.params.id, { status: 'ACCEPTED', escrowStatus: 'LOCKED', title: 'Seller accepted the order', actorName: 'Seller', actorRole: 'SELLER' });
        result = { ok: true, cancelled: false, removedCount: 0, refundKobo: 0, title: o.productTitle };
        return;
      }

      // A removeId may be a plain productId (removes every line of that product, old behaviour -
      // what today's client sends) or "productId|variant" (removes just that one variant's line,
      // for when the client is updated to target a specific Size/Color line precisely).
      const isRemoved = (it) => removeIds.includes(it.productId) || removeIds.includes(`${it.productId}|${it.variant || ''}`);
      const removed = items.filter(isRemoved);
      const keep = items.filter((it) => !isRemoved(it));
      if (!removed.length) {
        tx.update(oRef, { status: 'ACCEPTED', acceptedAt: t, updatedAt: t });
        timelineEntry(tx, req.params.id, { status: 'ACCEPTED', escrowStatus: 'LOCKED', title: 'Seller accepted the order', actorName: 'Seller', actorRole: 'SELLER' });
        result = { ok: true, cancelled: false, removedCount: 0, refundKobo: 0, title: o.productTitle };
        return;
      }

      // Give back the removed items' stock (each by its own productId/quantity/variant).
      await restoreOrderStock(tx, { itemsJson: JSON.stringify(removed) });
      // A cart that pays ONE delivery (each line knows its own fee - ownDeliveryFeeNgn, see
      // cart-initialize): the parcel that is left costs the dearest fee of the lines kept, so that
      // is what the order keeps of the delivery it was paid, and the rest goes back with the removed
      // items. (Shared out on the kept lines by their price, as cart-initialize does.) An older cart,
      // whose every line paid its own delivery, gives back exactly the removed lines' fees.
      const ko = (n) => Math.round((Number(n) || 0) * 100);
      let deliveryBackKobo = removed.reduce((s, it) => s + ko(it.deliveryFeeNgn), 0);
      if (keep.length && items.every((it) => typeof it.ownDeliveryFeeNgn === 'number')) {
        const paidKobo = items.reduce((s, it) => s + ko(it.deliveryFeeNgn), 0);
        const keepKobo = Math.min(paidKobo, Math.max(...keep.map((it) => ko(it.ownDeliveryFeeNgn))));
        const keepSubtotal = keep.reduce((s, it) => s + ko(it.subtotalNgn), 0);
        let left = keepKobo;
        keep.forEach((it, i) => {
          const share = i === keep.length - 1 ? left : (keepSubtotal > 0 ? Math.round(keepKobo * ko(it.subtotalNgn) / keepSubtotal) : 0);
          left -= share;
          it.deliveryFeeNgn = share / 100;
          it.totalNgn = (ko(it.subtotalNgn) + share + ko(it.escrowFeeNgn)) / 100;
        });
        deliveryBackKobo = paidKobo - keepKobo;
      }
      const refundKobo = removed.reduce((s, it) => s + ko(it.subtotalNgn) + ko(it.escrowFeeNgn), 0) + deliveryBackKobo;
      // This partial refund's own durable Paystack idempotency key (see claimItemRefundAttempt()
      // below) - minted here, the one time this obligation is ever newly created, so that even the
      // very FIRST Paystack call for it (made right after this transaction commits, below) is
      // already covered: if the server crashes after sending that request but before recording its
      // outcome, retryPendingItemRefunds() reuses this exact SAME reference on its next attempt
      // instead of risking a second, real refund under a fresh one. Paystack's own /refund endpoint
      // rejects a reused reference with a 409 and creates no new refund.
      const itemRefundReference = `itemrefund_${req.params.id}_${crypto.randomBytes(8).toString('hex')}`;

      if (!keep.length) {
        // Nothing left to sell: the whole order is cancelled, not "accepted with zero items" - this
        // is a WHOLE-order refund obligation (the same one claimRefundAttempt()/retryPendingRefunds()
        // watch via escrowStatus: REFUND_PENDING), not a partial one, so it must mint-or-reuse the
        // SAME kind of durable reference cancelOrder()/resolve-dispute use (see refundOrder()'s own
        // comment) - never itemRefundReference above, which is for the still-active partial-keep
        // branch below. This call used to send Paystack no reference at all for this branch - found
        // while closing the identical gap in cancelOrder()/resolve-dispute/retryPendingRefunds().
        const refundReference = o.refundReference || `refund_${req.params.id}_${crypto.randomBytes(8).toString('hex')}`;
        tx.update(oRef, { status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', cancelledAt: t, updatedAt: t, itemsJson: '[]', refundAttempts: 1, refundReference });
        timelineEntry(tx, req.params.id, {
          status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', title: 'Seller could not fulfil this order',
          description: 'None of the items were available. A full refund has been requested.',
          actorName: 'Seller', actorRole: 'SELLER',
        });
        result = { ok: true, cancelled: true, removedCount: removed.length, refundKobo, title: o.productTitle, refundReference };
        return;
      }

      const first = keep[0];
      const newSubtotal = keep.reduce((s, it) => s + it.subtotalNgn, 0);
      const newDelivery = keep.reduce((s, it) => s + it.deliveryFeeNgn, 0);
      const newEscrow = keep.reduce((s, it) => s + it.escrowFeeNgn, 0);
      const newTitle = keep.length === 1 ? first.productTitle
        : `${keep.length} items from ${o.isPageShop ? (o.pageName || o.sellerName) : o.sellerName}`;
      tx.update(oRef, {
        status: 'ACCEPTED', acceptedAt: t, updatedAt: t,
        itemsJson: JSON.stringify(keep),
        productId: first.productId, productTitle: newTitle, productImage: first.productImage,
        quantity: keep.reduce((s, it) => s + it.quantity, 0),
        subtotalNgn: newSubtotal, deliveryFeeNgn: newDelivery, escrowFeeNgn: newEscrow,
        totalNgn: newSubtotal + newDelivery + newEscrow,
        // Durable the moment this transaction commits, before the Paystack call below ever runs:
        // unlike a full cancel (escrowStatus -> REFUND_PENDING, already retried by
        // retryPendingRefunds), this order carries on for its kept items, so there is no other
        // record anywhere that this smaller amount is still owed back. Cleared once actually paid
        // out; retryPendingItemRefunds() keeps trying for as long as it isn't.
        pendingItemRefundKobo: refundKobo, pendingItemRefundAt: t, pendingItemRefundReference: itemRefundReference,
      });
      timelineEntry(tx, req.params.id, {
        status: 'ACCEPTED', escrowStatus: 'LOCKED', title: 'Seller accepted the order',
        description: `${removed.length} item${removed.length === 1 ? '' : 's'} removed (not available) and refunded: ${removed.map((r) => r.productTitle).join(', ')}.`,
        actorName: 'Seller', actorRole: 'SELLER',
      });
      result = { ok: true, cancelled: false, removedCount: removed.length, refundKobo, title: newTitle, itemRefundReference };
    });
  } catch (e) { return fail(res, 400, e.message); }

  if (result.cancelled) {
    // Whole-order refund: goes through refundOrder() itself (same mechanism as cancelOrder()/
    // resolve-dispute), not the item-refund inline call below.
    if (result.refundKobo > 0) result.refunded = await refundOrder(req.params.id, payRef, result.refundReference);
  } else if (result.refundKobo > 0) {
    const r = await paystack('POST', '/refund', { transaction: payRef, amount: result.refundKobo, reference: result.itemRefundReference });
    result.refunded = refundProcessed(r);
    // settlePartialItemRefundIfStillCurrent() (see its own comment right after verifyRefundByReference(),
    // far above) re-checks that this order is STILL tracking result.itemRefundReference/
    // result.refundKobo before writing anything - this POST /refund call is itself a real network
    // round-trip, so by the time it returns, this very obligation could in principle already have
    // moved on (resolved, or replaced by a brand-new one).
    if (result.refunded) {
      try { await settlePartialItemRefundIfStillCurrent(oRef, result.itemRefundReference, result.refundKobo, 'processed'); } catch (_) {}
    } else if (r.httpStatus === 409) {
      // This reference was already used - essentially never on this very first attempt (it was just
      // minted above), but handled the same defensive way as every later retry: ask Paystack what
      // the reference's refund actually did instead of guessing, and never clear pendingItemRefundKobo
      // on anything less than a confirmed answer.
      const row = await verifyRefundByReference(result.itemRefundReference);
      if (row && row.status === 'processed') {
        result.refunded = true;
        try { await settlePartialItemRefundIfStillCurrent(oRef, result.itemRefundReference, result.refundKobo, 'processed'); } catch (_) {}
      } else {
        // 'failed' marks the reference dead; pending/processing/needs-attention notes that Paystack has
        // the refund, so the retry loop only looks at it from here on (see REFUND_STATES_IN_FLIGHT).
        if (refundRowState(row)) try { await settlePartialItemRefundIfStillCurrent(oRef, result.itemRefundReference, result.refundKobo, refundRowState(row)); } catch (_) {}
        console.error('order accept: refund reference already existed but is not yet confirmed processed - will retry', req.params.id);
      }
    } else if (refundConfirmedFailed(r)) {
      // Confirmed dead on the very first try - never reuse this reference again; retryPendingItemRefunds()
      // mints a fresh one next time, per claimRefundReferenceAttempt()'s own referenceDeadField logic.
      try { await settlePartialItemRefundIfStillCurrent(oRef, result.itemRefundReference, result.refundKobo, 'failed'); } catch (_) {}
      console.error('order accept: refund for removed item(s) was confirmed failed by Paystack - will retry with a fresh reference', req.params.id, result.refundKobo);
    } else {
      // Not lost: for the partial-keep branch, pendingItemRefundKobo was already written inside the
      // transaction above (before this call ever ran), and retryPendingItemRefunds() - in the same
      // 10-minute sweep as every other money safety-net job - keeps trying, with this exact SAME
      // reference, until it is paid out. Covers both a plain HTTP failure and an HTTP-200-but-still-
      // queued (pending/processing/needs-attention) response - neither is a completed refund yet.
      // The queued kind is the normal one (Paystack has the refund; the bank takes days): it is noted
      // as such, so the retry loop looks at it rather than sending it again and counting a failure.
      if (REFUND_STATES_IN_FLIGHT.includes(refundStateOf(r))) try { await settlePartialItemRefundIfStillCurrent(oRef, result.itemRefundReference, result.refundKobo, refundStateOf(r)); } catch (_) {}
      console.error('order accept: refund for removed item(s) not yet processed (status=' + (r.json && r.json.data && r.json.data.status) + ') - will retry', req.params.id, result.refundKobo);
    }
  }

  if (result.alreadyAccepted) return res.json(result);   // a harmless retry: no new notification to send

  const oSnap = await oRef.get();
  const o = oSnap.data() || {};
  if (result.cancelled) {
    notifyUser(o.buyerId, { title: 'Order cancelled', body: `${result.title || 'Your order'} could not be fulfilled. A full refund has been requested.`, orderId: req.params.id, status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', productTitle: result.title });
  } else {
    // "have been refunded" only once that is actually true (result.refunded) - same principle as
    // the checkout-stage refund above: never tell the buyer money is back before it really is.
    notifyUser(o.buyerId, {
      title: 'Order accepted',
      body: result.removedCount
        ? `${result.title} was accepted. ${result.removedCount} item${result.removedCount === 1 ? '' : 's'} were not available - ${result.refunded ? 'that part of your payment has been refunded.' : 'a refund for that part of your payment is being processed.'}`
        : `${result.title} was accepted and will be shipped soon.`,
      orderId: req.params.id, status: 'ACCEPTED', escrowStatus: 'LOCKED', productTitle: result.title,
    });
  }
  res.json(result);
});

// Seller marks an ACCEPTED order as shipped. For a GIGL-shipped order (shipViaGigLogistics), this
// is also the ONLY place a real GIGL shipment is ever created - by design, never at payment or at
// acceptance, only here. cancelOrder()'s own status guard allows a plain cancel only while status
// is PAID_PENDING_ACCEPTANCE, or ACCEPTED-and-unshipped; the moment THIS route flips status away
// from that (to SHIPPING, then SHIPPED), cancelOrder() refuses - so GIGL is never asked to collect
// a parcel for an order either side could still plainly back out of. A problem after this point
// goes through /dispute (admin-mediated), not a plain cancel.
//
// Idempotent like /accept: a retry/double-tap on an already-SHIPPED order returns success instead
// of trying (and paying for) a second GIGL shipment. Unlike /accept, a real GIGL booking is an
// external, billable, non-instant call, so a third status - 'SHIPPING' - briefly reserves the
// right to make that call (set inside its own transaction, before any network request), so two
// concurrent calls can never both reach GIGL for the same order:
//   - a fresh 'SHIPPING' claim (started less than SHIPPING_STALE_MS ago) makes a racing second
//     call fail with a "please wait" message instead of proceeding too;
//   - if the GIGL call itself fails outright, status reverts to ACCEPTED so a retry is simply a
//     normal, fresh attempt;
//   - if GIGL successfully creates a shipment but THIS SERVER then fails before finishing (saving
//     the waybill, flipping to SHIPPED), the waybill is stashed on the order first, separately,
//     specifically so a retry finds it and finishes cleanly WITHOUT ever calling GIGL again - the
//     one gap that would otherwise double-book a real shipment;
//   - if the server crashes before even stashing that waybill (the one case nothing here can fully
//     protect against), a 'SHIPPING' marker older than SHIPPING_STALE_MS is treated as abandoned
//     and a fresh attempt is allowed, same as every other stale-claim case.
// Was a fixed two minutes "far longer than any real GIGL call should take" - but nothing limited how
// long a GIGL call COULD take, so a slow one outlived its own claim and a second /ship request could
// book the same order again. Each request to GIGL now gives up after gigl.GIGL_TIMEOUT_MS and one
// call is at most four requests (see gigl.js), so this is set past the longest a call can possibly
// run: while a claim is still fresh, the request that made it may still be at work, and after it,
// it cannot be.
const SHIPPING_STALE_MS = 4 * gigl.GIGL_TIMEOUT_MS + 40 * 1000;
app.post('/api/orders/:id/ship', strictLimit, auth, async (req, res) => {
  const oRef = db.doc(`orders/${req.params.id}`);
  let claim;
  try {
    claim = await db.runTransaction(async (tx) => {
      const snap = await tx.get(oRef);
      if (!snap.exists) throw new Error('order not found');
      const o = snap.data();
      if (o.sellerId !== req.uid) {
        let authorized = false;
        if (o.isPageShop && o.pageId) {
          const [pgSnap, teamSnap] = await Promise.all([tx.get(db.doc(`pages/${o.pageId}`)), tx.get(pageTeamRef(o.pageId))]);
          if (pgSnap.exists && pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid) === 'ADMIN') authorized = true;
        }
        if (!authorized) throw new Error('forbidden');
      }
      if (o.status === 'SHIPPED') return { finished: true, o };
      // Known, accepted trade-off: this fires even when o.giglWaybillPending is already set (the
      // GIGL call itself succeeded and only the follow-up save failed - see finishShipped's own
      // caller below) - a retry in that exact narrow case has to wait out SHIPPING_STALE_MS too,
      // instead of finishing immediately. Safe either way (nothing is ever double-booked - see this
      // route's own top comment), just slower than it has to be for that one already-rare case; not
      // worth the extra branching to special-case it here.
      const stillClaimed = o.status === 'SHIPPING' && (nowMs() - (o.shippingStartedAt || 0)) < SHIPPING_STALE_MS;
      if (stillClaimed) throw new Error('This order is already being marked as shipped - please wait a moment and try again.');
      if (o.status !== 'ACCEPTED' && o.status !== 'SHIPPING') throw new Error('This order cannot be marked as shipped right now.');

      if (o.shipViaGigLogistics !== true) {
        // No external call: the seller's own tracking number/carrier is the whole story, same as
        // before Task D - finish in this one transaction, exactly like /accept does.
        const trackingNumber = clip(req.body.trackingNumber, 60);
        if (!trackingNumber) throw new Error('Please enter a tracking number.');
        const carrier = clip(req.body.carrier, 60) || 'Other';
        const t = nowMs();
        tx.update(oRef, { status: 'SHIPPED', shippedAt: t, updatedAt: t, trackingNumber, carrier });
        timelineEntry(tx, req.params.id, { status: 'SHIPPED', escrowStatus: o.escrowStatus, title: 'Seller shipped the order', description: `Tracking: ${trackingNumber} (${carrier})`, actorName: 'Seller', actorRole: 'SELLER' });
        return { finished: true, o: { ...o, trackingNumber, carrier } };
      }

      // A real GIGL shipment: claim the right to call GIGL before any network call is made (see
      // this route's own top comment). giglWaybillPending, if already set from an earlier partial
      // attempt, is deliberately left untouched here - the fast path just below this transaction
      // checks it before ever calling GIGL again.
      const t = nowMs();
      tx.update(oRef, { status: 'SHIPPING', shippingStartedAt: t, updatedAt: t });
      return { finished: false, o };
    });
  } catch (e) { return fail(res, 400, e.message); }

  if (claim.finished) return res.json({ ok: true, trackingNumber: claim.o.trackingNumber || '', carrier: claim.o.carrier || '' });

  // --- From here on, this is a GIGL order claimed as 'SHIPPING'. Everything below runs OUTSIDE
  // any Firestore transaction on purpose - an external network call must never run inside one
  // (transactions can retry, which would risk calling GIGL more than once for one attempt). ---
  const o = claim.o;

  const finishShipped = async (waybill) => {
    const t = nowMs();
    await db.runTransaction(async (tx) => {
      tx.update(oRef, { status: 'SHIPPED', shippedAt: t, updatedAt: t, trackingNumber: waybill, carrier: 'GIG Logistics', giglWaybillPending: FieldValue.delete() });
      timelineEntry(tx, req.params.id, {
        status: 'SHIPPED', escrowStatus: o.escrowStatus,
        title: 'Seller shipped the order', description: `GIG Logistics waybill: ${waybill}`,
        actorName: 'Seller', actorRole: 'SELLER',
      });
    });
    // No notifyUser() call here on purpose: the client calls the existing, already-deduplicated
    // /api/orders/:id/notify-status right after a successful /ship (see sellerShipOrder in
    // SalogRepository.kt), exactly as it already does for the manual-tracking branch above and for
    // /accept. That endpoint reads carrier/trackingNumber fresh off the order, so it picks up
    // "GIG Logistics" / the real waybill correctly with no GIGL-specific message needed here.
    res.json({ ok: true, trackingNumber: waybill, carrier: 'GIG Logistics' });
  };

  // A real shipment may already exist from an earlier attempt whose GIGL call succeeded but whose
  // own "finish" write then failed (see this route's own top comment) - if so, skip straight to
  // finishing with that SAME waybill and never call GIGL again for this order.
  if (o.giglWaybillPending) {
    try { await finishShipped(o.giglWaybillPending); }
    catch (e) {
      console.error('ship: retry-finish failed for an already-created waybill', o.giglWaybillPending, 'order', req.params.id, e.message);
      fail(res, 500, 'The shipment already exists (waybill ' + o.giglWaybillPending + ') but saving it failed again. Please contact Salog support with this waybill number.');
    }
    return;
  }

  const revertToAccepted = () => oRef.update({ status: 'ACCEPTED', updatedAt: nowMs() })
    .catch((e) => console.error('ship: failed to revert SHIPPING->ACCEPTED after a failed attempt - order', req.params.id, 'may need a manual fix', e.message));

  // Read fresh (not from the order's own snapshot) so a seller who updates their contact phone
  // after this order was placed is reached at the number they have on file NOW, not a stale one.
  let sellerPriv = {};
  try {
    const sellerPrivSnap = await db.doc(`users/${o.sellerId}/private/profile`).get();
    sellerPriv = sellerPrivSnap.exists ? sellerPrivSnap.data() : {};
  } catch (e) { /* sellerPriv stays {} - the phone check just below fails clearly either way */ }

  let senderName = o.sellerName, senderPhone = clip(sellerPriv.giglContactPhone, 20);
  let senderStationId = '', senderAddress = '', senderLocality = '';
  if (o.sellerGiglPickupMode === 'HOME' && o.sellerGiglHomeAddressJson) {
    let home = {};
    try { home = JSON.parse(o.sellerGiglHomeAddressJson) || {}; } catch (e) { /* home stays {} */ }
    senderName = home.contactName || senderName;
    // A HOME-mode seller's own saved address already carries a phone (collected when they set it
    // up - see EditGiglHomeAddressDialog in SellerDashboardScreen.kt) - used automatically unless
    // a separate giglContactPhone was set since (e.g. after switching back to BRANCH at some
    // point). See giglCaptureShipment's own comment in gigl.js for why this field exists at all.
    if (!senderPhone) senderPhone = clip(home.phone, 20);
    senderAddress = `${home.contactName || ''}, ${home.street || ''}, ${home.city || ''}, ${home.state || ''}, Nigeria`;
    senderLocality = home.city || '';
  } else {
    senderStationId = o.sellerGiglStationId || '';
    senderAddress = `${o.sellerGiglStationName || ''}, ${o.sellerGiglStateName || ''}, Nigeria`;
    senderLocality = o.sellerGiglStateName || '';
  }
  if (!senderPhone) {
    await revertToAccepted();
    return fail(res, 400, 'Please add a GIG Logistics contact phone number in your seller settings first, then try again.');
  }

  // buyerPhone is already collected on every order (see DeliveryAddress) but, unlike
  // deliveryAddress itself, was never required to be non-blank - checked here, not assumed.
  const receiverPhone = clip(o.buyerPhone, 20);
  if (!receiverPhone) {
    await revertToAccepted();
    return fail(res, 400, 'This order has no buyer phone number on file, so a GIG Logistics shipment cannot be created. Please contact Salog support.');
  }
  let receiverStationId = '', receiverAddress = '';
  if (o.buyerGiglPickupMode === 'HOME') {
    receiverAddress = o.deliveryAddress || '';
  } else {
    receiverStationId = o.buyerGiglStationId || '';
    receiverAddress = `${o.buyerGiglStationName || ''}, ${o.buyerGiglStateName || ''}, Nigeria`;
  }

  const create = await gigl.giglCaptureShipment({
    senderStationId, senderName, senderPhone, senderAddress, senderLocality,
    receiverStationId, receiverName: o.buyerName, receiverPhone, receiverAddress,
    weightKg: o.giglTotalWeightKg || 1, valueNgn: o.subtotalNgn || 0, description: o.productTitle,
    vehicleType: o.giglVehicleType ?? gigl.GIGL_VEHICLE_TYPE.BIKE,
    // Replays whatever box size (if any) was quoted for this order at checkout time - see
    // giglPackageLengthCm's own comment on the order doc. null/undefined for every order that
    // didn't use one, which giglCaptureShipment's volumetricFields() already treats as "plain
    // weight", exactly as before this feature existed.
    packageLengthCm: o.giglPackageLengthCm, packageHeightCm: o.giglPackageHeightCm, packageWidthCm: o.giglPackageWidthCm,
  });
  if (!create.ok) {
    await revertToAccepted();
    // Two separate limits stack here, and both bit a real seller in production on 2026-11-10: the
    // Android client's friendlyError() swaps the WHOLE message for its own generic fallback once
    // it passes 140 chars (see FriendlyError.kt) - but the plain system Toast this surfaces
    // through (see sellerShipOrder's Toast.makeText call sites) clips its own text MUCH earlier
    // than that, well under 100 visible characters, independent of friendlyError entirely. So the
    // wrapper text here is kept to almost nothing, and the reason itself (GIGL's own real error
    // text, or, in the rarer "no Waybill in response" case, a shape dump - see
    // giglCaptureShipment's own comment in gigl.js) is capped hard, so the one thing actually worth
    // reading survives both limits instead of being silently cut off mid-word or swapped away
    // entirely.
    const rawReason = String(create.message || '');
    // "No answer" and "an answer with no waybill in it" are not refusals: GIGL may have booked the
    // parcel all the same, and the seller's next try would then book a second one. Nothing here can
    // find that out (GIGL gives no way to look a booking up by our own order), so it is put where the
    // admin will see it - the Logs page - with what to check and the tool to undo a duplicate.
    if (rawReason === 'network error' || rawReason.indexOf('no Waybill') === 0) {
      db.collection('admin_logs').add({ uid: req.uid, method: 'GIGL_SHIPMENT_UNCERTAIN', path: '/api/orders/:id/ship', orderId: req.params.id, target: o.sellerId || null,
        note: clip(`GIG Logistics did not confirm whether a shipment was created for this order (${rawReason}). If the seller ships it again and GIG shows two shipments, cancel the extra one (Fees and limits > Cancel a GIG Logistics shipment).`, 300),
        at: nowMs(), ip: req.ip || null }).catch((e) => console.warn('admin_logs gigl-uncertain', e.message));
    }
    const reason = rawReason.length > 55 ? rawReason.slice(0, 55) + '...' : rawReason;
    return fail(res, 502, 'GIGL: ' + reason);
  }

  // The shipment is now REAL and booked with GIGL - stash the waybill right away, separately from
  // the full "finish" transition below, so even if THAT write fails, a retry finds it above and
  // finishes cleanly without ever calling GIGL a second time (see this route's own top comment).
  try { await oRef.update({ giglWaybillPending: create.waybill, updatedAt: nowMs() }); }
  catch (e) {
    console.error('ship: GIGL shipment created (waybill ' + create.waybill + ') but could not even stash it - order', req.params.id, 'needs a MANUAL fix', e.message);
    // Kept under ~140 chars on purpose: the Android client's friendlyError() swaps any longer
    // message for a generic fallback, which would silently drop the one piece of this message that
    // actually matters here - the waybill number support needs since a retry could double-book it.
    return fail(res, 500, 'GIG Logistics shipment created (waybill ' + create.waybill + ') but saving it failed. Contact Salog support with this waybill - do not retry.');
  }

  try { await finishShipped(create.waybill); }
  catch (e) {
    console.error('ship: finish-transition failed right after creating waybill', create.waybill, 'order', req.params.id, e.message);
    fail(res, 500, 'The shipment was created (waybill ' + create.waybill + ') but finishing the order failed. Please try again - it will not be booked twice.');
  }
});

// GIGL (E): on-demand tracking refresh for a GIGL-shipped order - called when the buyer or seller
// opens the order and taps to see where the parcel is. Deliberately NOT polled automatically in
// the background (no cron, no stored cache): GIGL scans are hours apart in practice, and a plain
// read-on-demand call is simplest and cheapest for a first version. Either side of the order (or
// a Page admin) may read this - same authorization shape as /ship above.
const trackReadLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(40), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.get('/api/orders/:id/track', trackReadLimit, auth, async (req, res) => {
  const oSnap = await db.doc(`orders/${req.params.id}`).get();
  const o = oSnap.exists ? oSnap.data() : null;
  if (!o) return fail(res, 404, 'order not found');
  let authorized = o.buyerId === req.uid || o.sellerId === req.uid;
  if (!authorized && o.isPageShop && o.pageId) {
    const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${o.pageId}`).get(), pageTeamRef(o.pageId).get()]);
    if (pgSnap.exists && pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid) === 'ADMIN') authorized = true;
  }
  if (!authorized) return fail(res, 403, 'forbidden');
  if (o.shipViaGigLogistics !== true) return fail(res, 400, 'This order does not use GIG Logistics tracking.');
  if (!o.trackingNumber) return fail(res, 400, 'This order has not been shipped yet.');

  const r = await gigl.giglTrackShipment(o.trackingNumber);
  if (!r.ok) {
    console.error('track: giglTrackShipment failed for order', req.params.id, 'waybill', o.trackingNumber, r.message);
    return fail(res, 502, 'Could not reach GIG Logistics for tracking right now. Please try again shortly.');
  }
  const raw = r.shipment.scans; // oldest-first, same order GIGL gives them
  // GIGL (their test/staging environment especially - confirmed 2026-11-11 that Salog is still on
  // staging, not live, per their own onboarding email) can hand back the exact same scan (same
  // label, same timestamp) twice in a row. Showing that twice in the timeline looks like a glitch
  // to a buyer/seller, so only a true BACK-TO-BACK duplicate is collapsed here - a status that
  // genuinely repeats later at a DIFFERENT time (e.g. "In Transit" pinged twice in one day) still
  // shows every time, since that is real information, not a repeat of the same event.
  const scans = raw.filter((s, i) => i === 0 || s.label !== raw[i - 1].label || s.dateTimeMs !== raw[i - 1].dateTimeMs);
  res.json({
    ok: true,
    waybill: r.shipment.waybill,
    currentStatus: scans.length ? scans[scans.length - 1].label : 'No tracking updates yet.',
    scans: scans.map((s) => ({ label: s.label, dateTimeMs: s.dateTimeMs })),
  });
});

// ---------------------------------------------------------------
// 5b. AUTOMATIC ESCROW CLOCK
//   - seller does not accept within 48h   -> order cancelled + full refund
//   - buyer silent for 7 days after SHIPPED -> frozen for ADMIN review (no automatic payout)
//   The 7-day clock is stamped by the SERVER the first time it sees the order SHIPPED
//   (clients cannot write autoReleaseAt, so a seller cannot shorten it).
// ---------------------------------------------------------------

// 7 days after shipping with no word from the buyer: NO money moves automatically.
// The order is frozen as a dispute so an admin decides (release to seller / refund buyer) in the admin page.
async function holdForAdminReview(orderId) {
  const oRef = db.doc(`orders/${orderId}`);
  let held = null;
  await db.runTransaction(async (tx) => {
    const o = (await tx.get(oRef)).data();
    if (!o || o.status !== 'SHIPPED' || o.escrowStatus !== 'LOCKED') return;
    const t = nowMs();
    const reason = 'Automatic review: the buyer did not confirm delivery or report a problem within 7 days of shipping.';
    tx.update(oRef, { status: 'DISPUTED', escrowStatus: 'DISPUTED', disputeReason: reason,
      disputeTimestamp: t, disputedAt: t, autoReview: true, updatedAt: t });
    tx.set(db.doc(`disputes/${orderId}`), {
      id: orderId, orderId, orderNumber: o.orderNumber || orderId, productTitle: o.productTitle || '', productImage: o.productImage || '',
      buyerId: o.buyerId, buyerName: o.buyerName || '', buyerPhone: o.buyerPhone || '', sellerId: o.sellerId, sellerName: o.sellerName || '',
      trackingNumber: o.trackingNumber || '', carrier: o.carrier || '',
      variant: o.variant || '', deliveryAddress: o.deliveryAddress || '', deliveryState: o.deliveryState || '',
      paymentMethod: o.paymentMethod || '', itemsJson: o.itemsJson || '',
      amountNgn: o.totalNgn, reason, evidenceText: '', status: 'OPEN', autoReview: true, createdAt: t });
    timelineEntry(tx, orderId, {
      status: 'DISPUTED', escrowStatus: 'DISPUTED', title: 'Held for Salog review',
      description: 'No delivery confirmation after 7 days. Funds stay locked until Salog support decides who receives them.',
      actorName: 'Salog Buyer Protection', actorRole: 'ESCROW_VAULT',
    });
    held = o;
  });
  if (held) for (const who of new Set([held.buyerId, held.sellerId]))
    notifyUser(who, { title: 'Order under review', body: `${held.productTitle || 'An order'} is being reviewed by Salog support. Funds stay locked until they decide.`, orderId, status: 'DISPUTED', escrowStatus: 'DISPUTED', productTitle: held.productTitle });
}

// ---- Safety nets: money must never be stuck because a webhook was lost or the server restarted ----
const MIN = 60 * 1000;

// (a) Buyer paid but the webhook never arrived (or we crashed half-way): ask Paystack and finish the job.
// (b) A refund that failed or was interrupted: try again.
//
// (b) is done first, and each kind is read with a query of its own, page by page (allDocs). This used
// to be ONE query for all three statuses with a limit of 30. Checkout ids start with the time they
// were made (ORD-<ms>-...), so those 30 were always the 30 OLDEST - and a checkout nobody paid for
// stays INITIATED for 48 hours. Thirty abandoned checkouts in any two days therefore pushed every
// newer one out of sight: a payment waiting to be given back, or a paid order whose webhook was lost,
// was not looked at until the abandoned ones ahead of it expired.
async function reconcileCheckouts() {
  for (const status of ['REFUND_NEEDED', 'REFUND_FAILED']) {
    for (const d of await allDocs(db.collection('pending_checkouts').where('status', '==', status), 500)) {
      try { await workCheckoutRefund(d.id, d.data()); } catch (e) { console.warn('reconcile checkout', d.id, e.message); }
    }
  }
  // Every unpaid checkout is now reached, so they are not all asked about on every run: one that is
  // less than two hours old is checked each time (that is when a lost webhook matters most), an older
  // one once for every further hour of its age - on the first run after it passes that hour. A fresh
  // server start checks them all once.
  const t0 = nowMs(), sinceLastRun = lastUnpaidCheckoutRunAt ? t0 - lastUnpaidCheckoutRunAt : Infinity;
  lastUnpaidCheckoutRunAt = t0;
  const HOUR = 60 * MIN;
  for (const d of await allDocs(db.collection('pending_checkouts').where('status', '==', 'INITIATED'))) {
    const c = d.data(), age = nowMs() - (c.createdAt || 0);
    if (age < 10 * MIN) continue;
    if (age >= 2 * HOUR && Math.floor(age / HOUR) === Math.floor((age - sinceLastRun) / HOUR)) continue;
    try {
      const v = await paystack('GET', `/transaction/verify/${encodeURIComponent(d.id)}`);
      if (v.ok && v.json.data && v.json.data.status === 'success') await onChargeSuccess(v.json.data);
      else if (age > 48 * 3600 * 1000 && !v.networkError) await d.ref.update({ status: 'EXPIRED' });   // never paid
    } catch (e) { console.warn('reconcile checkout', d.id, e.message); }
  }
}
let lastUnpaidCheckoutRunAt = 0;   // when reconcileCheckouts() last went through the unpaid checkouts (this server instance)

// One turn of work on one payment that is being given back (pending_checkouts/{id}, REFUND_NEEDED or
// REFUND_FAILED; also REFUND_GAVE_UP when the admin asks - ignoreCap). Returns what it did:
// 'refunded', 'waiting' (asked or looked, not finished), or 'skipped' (nothing was due).
async function workCheckoutRefund(checkoutId, c, { ignoreCap = false } = {}) {
  const cRef = db.doc(`pending_checkouts/${checkoutId}`);
  const inFlight = c.refundInFlight === true && c.refundReference && !c.refundReferenceFailed;
  if (!inFlight && !ignoreCap && (c.refundAttempts || 0) >= 10) {
    // Ten requests that Paystack never accepted - not ten looks at a refund it is working on, which no
    // longer count (see REFUND_STATES_IN_FLIGHT). This now needs a person, but the buyer should not be
    // left wondering in total silence while that happens.
    await cRef.update({ status: 'REFUND_GAVE_UP', refundNeedsAttention: true });
    console.error('checkout refund gave up, needs a human:', checkoutId);
    if (c.buyerId) notifyUser(c.buyerId, { title: 'Your refund needs a closer look', body: `We are still working on refunding your payment for ${checkoutTitleFor(c)}. Our team has been alerted - contact Salog support if you do not hear back soon.` });
    return 'waiting';
  }
  const claim = await claimCheckoutRefundAttempt(checkoutId, { ignoreCap });
  if (!claim) return 'skipped';   // already capped, still cooling down, or another worker just claimed it
  // lookOnly: Paystack already has this refund - ask what it has done, never send it again. Otherwise
  // send it under the claimed reference; askForRefund() looks the refund up itself if Paystack answers
  // 409 (an earlier attempt of ours, right before a crash, already created it).
  const state = claim.lookOnly
    ? refundRowState(await verifyRefundByReference(claim.reference))
    : await askForRefund({ transaction: checkoutId, reference: claim.reference });
  // settleCheckoutRefund() also tells the buyer, the first time Paystack actually has the refund.
  await settleCheckoutRefund(checkoutId, claim.reference, state);
  return state === 'processed' ? 'refunded' : 'waiting';
}

// A payout is debited BEFORE the transfer is sent. If we crashed or the webhook was lost it would stay
// PROCESSING forever. Ask Paystack what really happened and settle it exactly once.
async function reconcilePayouts() {
  const snap = await db.collection('payout_requests').where('status', '==', 'PROCESSING').limit(25).get();
  for (const d of snap.docs) {
    const p = d.data(), age = nowMs() - (p.requestedAt || 0);
    if (age < 10 * MIN) continue;
    try {
      const v = await paystack('GET', `/transfer/verify/${encodeURIComponent(d.id)}`);
      if (v.ok && v.json.data) {
        const st = v.json.data.status;
        if (st === 'success') await onTransferDone({ reference: d.id }, true);
        else if (TERMINAL_TRANSFER_FAILURES.includes(st)) await onTransferDone({ reference: d.id }, false, 'transfer.' + st);
        // any other status (pending/otp/received) - still in progress at Paystack, nothing to settle yet
      } else if (v.httpStatus === 404 && age > 30 * MIN) {
        await onTransferDone({ reference: d.id }, false);         // Paystack never received it: give the balance back
      }
    } catch (e) { console.warn('reconcile payout', d.id, e.message); }
  }
}

// Orders whose refund is not finished: a request Paystack did not accept is sent again (max 10 tries,
// then it waits for an admin); one Paystack is working on is only looked at until it finishes.
// Read page by page (allDocs), not the first 20: a refund takes days to finish, so on any busy week
// more than 20 orders sit here at once, and the ones past the 20th were never reached at all.
async function retryPendingRefunds() {
  for (const d of await allDocs(db.collection('orders').where('escrowStatus', '==', 'REFUND_PENDING'))) {
    try { await workOrderRefund(d.id, d.data()); } catch (e) { console.warn('auto refund', d.id, e.message); }
  }
}

// One turn of work on one order's whole refund. Returns 'refunded', 'waiting' (asked or looked, not
// finished) or 'skipped' (nothing was due, or the order has no payment to refund).
async function workOrderRefund(orderId, o, { ignoreCap = false } = {}) {
  if (!o.paystackReference) return 'skipped';
  const inFlight = o.refundInFlight === true && o.refundReference && !o.refundReferenceFailed;
  if (!inFlight && !ignoreCap && (o.refundAttempts || 0) >= 10) {
    // The automatic tries are used up and Paystack never accepted one: only a person can move this
    // now. Say so where the admin page counts it (once - the flag is what the count reads).
    if (o.refundNeedsAttention !== true) await db.doc(`orders/${orderId}`).update({ refundNeedsAttention: true });
    return 'skipped';
  }
  const claim = await claimRefundAttempt(orderId, { ignoreCap });
  if (!claim) return 'skipped';   // still cooling down, or another worker just claimed it
  if (claim.lookOnly) {
    // Paystack already has this refund: ask what it has done, never send it again.
    const state = refundRowState(await verifyRefundByReference(claim.reference));
    return (await settleOrderRefund(orderId, claim.reference, state)) ? 'refunded' : 'waiting';
  }
  return (await refundOrder(orderId, o.paystackReference, claim.reference, wholeRefundAmountKobo(claim.data))) ? 'refunded' : 'waiting';
}

// Orders where accept-with-removal's own immediate Paystack call (POST /api/orders/:id/accept)
// failed: unlike a full cancel (escrowStatus -> REFUND_PENDING, handled above), this order is still
// ACCEPTED and going ahead for whatever was kept, so this is the only record anywhere that a
// smaller, partial amount is still owed back for the item(s) that were not available.
async function retryPendingItemRefunds() {
  // 200, not the 20 this used to stop at: a refund sits here for days while the bank finishes it, so
  // more than 20 can be waiting at once (a range query like this one cannot be paged by allDocs).
  const snap = await db.collection('orders').where('pendingItemRefundKobo', '>', 0).limit(200).get();
  for (const d of snap.docs) {
    try {
      const claim = await claimItemRefundAttempt(d.id);
      if (!claim) continue;   // ineligible, already capped, still cooling down, or another worker just claimed it
      // lookOnly: Paystack already has this refund and is working on it - ask what it has done and
      // never send it again. Otherwise send it under the claimed reference; if Paystack answers 409
      // (an earlier attempt of ours, right before a crash, or one that simply won this claim first,
      // already created the refund) askForRefund() looks that refund up instead of guessing at it or
      // sending a fresh reference while this one might still be the real, pending refund.
      const state = claim.lookOnly
        ? refundRowState(await verifyRefundByReference(claim.reference))
        : await askForRefund({ transaction: claim.data.paystackReference, amount: claim.data.pendingItemRefundKobo, reference: claim.reference });
      // claim.reference/claim.data.pendingItemRefundKobo are exactly what this order was tracking at
      // the moment Paystack was asked - settlePartialItemRefundIfStillCurrent() (see its own comment
      // right after verifyRefundByReference(), above) re-checks both are STILL current before writing
      // anything, since the call itself is a real network round-trip and this very obligation could
      // in principle already have moved on by the time it returns.
      //   processed -> the obligation is cleared;
      //   failed    -> the reference is confirmed dead: the next claim mints a fresh one instead of
      //                reusing something that can never succeed;
      //   pending / processing / needs-attention -> noted as in Paystack's hands, looked at from now on;
      //   no answer (network error, a refused request, an uncertain look) -> nothing is written:
      //                pendingItemRefundKobo is never cleared on anything less than "processed", and
      //                the SAME stored reference is used again next time, never a fresh one.
      if (state) await settlePartialItemRefundIfStillCurrent(d.ref, claim.reference, claim.data.pendingItemRefundKobo, state);
    } catch (e) { console.warn('auto item-refund', d.id, e.message); }
  }
}

// Read a whole (equality-filtered) query in pages of 100, up to 1000 docs, so no order is starved by a fixed limit.
async function allDocs(q, max = 1000) {
  const out = [];
  let last = null;
  while (out.length < max) {
    const snap = await (last ? q.orderBy('__name__').startAfter(last).limit(100) : q.orderBy('__name__').limit(100)).get();
    out.push(...snap.docs);
    if (snap.size < 100) break;
    last = snap.docs[snap.docs.length - 1];
  }
  return out;
}

// POST /api/orders/:id/ship puts a courier order into the status SHIPPING just before it books the
// courier, and takes it out again straight after: on to SHIPPED, or back to ACCEPTED if the booking
// failed. If the server stopped in between - or the write that puts it back failed, which that route
// can only log - the order stayed in SHIPPING, and nothing looked at SHIPPING: it could not be
// cancelled (only an ACCEPTED order can), could not be confirmed or disputed (only a SHIPPED one can),
// and the ship deadline never ran out for it. The buyer's money was held with no way forward unless
// the seller happened to press Ship again. Long after any /ship request could still be running:
//   - a courier booking that was made and stashed (giglWaybillPending) is completed exactly as /ship
//     itself would have completed it - the parcel is real, so the order is SHIPPED;
//   - otherwise the order goes back to ACCEPTED, where the ordinary ship deadline applies again.
const SHIPPING_ABANDONED_MS = 15 * 60 * 1000;   // well past SHIPPING_STALE_MS, the point after which no /ship request can still be running
async function recoverAbandonedShipping(orderId) {
  const oRef = db.doc(`orders/${orderId}`);
  let shipped = null;
  await db.runTransaction(async (tx) => {
    shipped = null;
    const snap = await tx.get(oRef);
    const o = snap.exists ? snap.data() : null;
    const t = nowMs();
    if (!o || o.status !== 'SHIPPING' || t - (o.shippingStartedAt || 0) < SHIPPING_ABANDONED_MS) return;
    if (o.giglWaybillPending) {
      tx.update(oRef, { status: 'SHIPPED', shippedAt: t, updatedAt: t, trackingNumber: o.giglWaybillPending, carrier: 'GIG Logistics', giglWaybillPending: FieldValue.delete(), pushShipped: true });
      timelineEntry(tx, orderId, {
        status: 'SHIPPED', escrowStatus: o.escrowStatus,
        title: 'Seller shipped the order', description: `GIG Logistics waybill: ${o.giglWaybillPending}`,
        actorName: 'Seller', actorRole: 'SELLER',
      });
      shipped = o;
    } else {
      tx.update(oRef, { status: 'ACCEPTED', updatedAt: t });
    }
  });
  // The app tells the buyer after a normal /ship (POST /api/orders/:id/notify-status); here nobody is
  // at the app, so the buyer is told from here. pushShipped (set above) keeps that route from repeating it.
  if (shipped) {
    notifyUser(shipped.buyerId, { title: 'Your order has shipped', body: `${shipped.productTitle} is on its way via GIG Logistics (${shipped.giglWaybillPending}). Confirm delivery when it arrives.`,
      orderId, orderNumber: shipped.orderNumber, status: 'SHIPPED', escrowStatus: shipped.escrowStatus, productTitle: shipped.productTitle });
  }
}

let sweeping = false, lastSweep = 0;
async function sweepEscrow() {
  if (sweeping) return;
  sweeping = true;
  try {
    const t = nowMs();
    const cfg = await getSettings();
    const ACCEPT_WINDOW_MS = cfg.acceptWindowHours * 3600 * 1000, RELEASE_WINDOW_MS = cfg.reviewWindowDays * 24 * 3600 * 1000;
    const pend = { docs: await allDocs(db.collection('orders').where('status', '==', 'PAID_PENDING_ACCEPTANCE')) };
    for (const d of pend.docs) {
      const o = d.data();
      if (o.escrowStatus === 'LOCKED' && t - (o.createdAt || t) > ACCEPT_WINDOW_MS) {
        try { await cancelOrder(d.id, null); } catch (e) { console.warn('auto-cancel', d.id, e.message); }
      }
    }
    // Left in SHIPPING by a /ship request that never finished (see recoverAbandonedShipping()).
    for (const d of await allDocs(db.collection('orders').where('status', '==', 'SHIPPING'))) {
      try { await recoverAbandonedShipping(d.id); } catch (e) { console.warn('recover shipping', d.id, e.message); }
    }
    // Accepted but never shipped: the server stamps the deadline the first time it sees the order (the seller cannot move it).
    const SHIP_WINDOW_MS = cfg.shipWindowDays * 24 * 3600 * 1000;
    const accepted = { docs: await allDocs(db.collection('orders').where('status', '==', 'ACCEPTED')) };
    for (const d of accepted.docs) {
      const o = d.data();
      if (o.escrowStatus !== 'LOCKED') continue;
      if (typeof o.shipByAt !== 'number') { await d.ref.update({ shipByAt: t + SHIP_WINDOW_MS }); continue; }
      if (t >= o.shipByAt) {
        try { await cancelOrder(d.id, null, { unshipped: true }); } catch (e) { console.warn('auto-cancel unshipped', d.id, e.message); }
      }
    }
    const shipped = { docs: await allDocs(db.collection('orders').where('status', '==', 'SHIPPED')) };
    for (const d of shipped.docs) {
      const o = d.data();
      if (o.escrowStatus !== 'LOCKED') continue;
      if (typeof o.autoReleaseAt !== 'number') { await d.ref.update({ autoReleaseAt: t + RELEASE_WINDOW_MS }); continue; }
      if (t >= o.autoReleaseAt) {
        try { await holdForAdminReview(d.id); } catch (e) { console.warn('review-hold', d.id, e.message); }
      }
    }
    for (const job of [reconcileCheckouts, reconcilePayouts, retryPendingRefunds, retryPendingItemRefunds, reconcileVerifications]) {
      try { await job(); } catch (e) { console.warn('safety job', job.name, e.message); }
    }
  } finally { sweeping = false; lastSweep = nowMs(); }
}
setInterval(() => sweepEscrow().catch((e) => console.error('sweep', e.message)), 10 * 60 * 1000).unref();
// Free Render instances sleep, so also run the sweep (at most every 5 min) when any API call wakes the server.
// The shop's own sweep (debt reminders, unpaid orders running out, the day's line at 8 in the evening) the same way:
// set below, once the shop is made. (Until 17 December 2026 it ran only on its ten-minute timer, which a sleeping
// server does not keep: a server woken at 9 in the evening sent the day's line only up to ten minutes later, or not
// at all if it fell asleep again first.)
let wakeStoreSweep = null;
app.use('/api', (req, res, next) => {
  if (nowMs() - lastSweep > 5 * 60 * 1000) sweepEscrow().catch((e) => console.error('sweep', e.message));
  if (wakeStoreSweep) wakeStoreSweep();
  next();
});
// ---------------------------------------------------------------
// SHARE LINKS: a product or page shared outside the app (WhatsApp, SMS) opens a real web page
// (so WhatsApp shows a photo and title) which then tries to open the Salog app straight to that item.
// ---------------------------------------------------------------
const APP_PACKAGE = 'com.salog.app';   // the Android app's permanent identity (see app/build.gradle.kts)
const linksDocPath = 'app_settings/links';
let linksCache = { at: 0, v: { playStoreUrl: '' } };
async function getLinks(force = false) {
  if (!force && Date.now() - linksCache.at < 60_000) return linksCache.v;
  try {
    const snap = await db.doc(linksDocPath).get();
    const d = snap.exists ? snap.data() : {};
    linksCache = { at: Date.now(), v: { playStoreUrl: typeof d.playStoreUrl === 'string' ? d.playStoreUrl : '' } };
  } catch (e) { linksCache.at = Date.now() - 50_000; }
  return linksCache.v;
}
const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// THE PUBLIC PAGES' OWN RULES (a shared product, post, page or video; the list of listings; the legal pages): what the
// browser may load and run on them. Only the pictures and videos (https, or a photo written into the page), the page's
// own styles and - where it has one - its own script, stamped with a number made for this one answer (the nonce).
// These pages show what sellers and writers wrote, under the same address as the admin pages and their sign-in: were
// anything they wrote ever to come out as a script (escHtml above is what keeps it words), the browser would not run
// it. Until 23 December 2026 they had no such rules. Answers the nonce ('' for a page with no script of its own).
function publicPageRules(res, withScript) {
  const nonce = withScript ? crypto.randomBytes(16).toString('base64') : '';
  res.set('Content-Security-Policy', `default-src 'none'; img-src https: data:; media-src https:; style-src 'unsafe-inline'; script-src ${nonce ? `'nonce-${nonce}'` : "'none'"}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
  return nonce;
}
const fmtNgn = (n) => '\u20a6' + Math.round(Number(n) || 0).toLocaleString('en-NG');

// Embedding JSON inside an HTML <script> tag needs one extra escape beyond JSON.stringify: a
// seller-controlled string (e.g. a product title) containing "</script>" would otherwise close the
// tag early and let the rest of the string run as HTML. The \u003c escape still reads back as "<"
// to any JSON parser, so this only changes how it's written, never what it means.
const jsonLdScript = (obj) => `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, '\\u003c')}</script>`;
// A small inline SVG so a product/page with no photo still shows a clean placeholder instead of an
// empty box - it's drawn, never fetched, so it can never itself end up broken.
const SHARE_IMG_PLACEHOLDER = `<svg viewBox="0 0 24 24" width="40" height="40" fill="none" stroke="#B7AEDE" stroke-width="1.5"><rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M21 15l-5-5-7 7"/></svg>`;
// When a listing has 2+ photos, Base64ImageHelper.formatMediaUrls (the Kotlin app) saves them as
// a real JSON array via org.json - which writes every "/" in each URL as "\/". A single photo is
// stored bare with no JSON wrapping at all (same file, formatMediaUrls' size==1 branch), so this
// never touches it - which is exactly why this only ever broke multi-photo listings. Confirmed
// directly against a real 3-photo product's stored data: "https:\/\/pub-....r2.dev\/images\/...".
// "\/" and "/" mean exactly the same character in JSON, so undoing this escaping first is always
// safe and never changes a well-formed value's meaning.
function unescapeJsonSlashes(raw) { return String(raw || '').replace(/\\\//g, '/'); }

// Every real https:// URL stored in a product/page's media field, in order, de-duplicated - a
// blind scan for the URL pattern works correctly no matter how multiple entries are wrapped (a
// JSON array, "|||"-joined, plain comma-separated, or even malformed/truncated JSON), since a URL
// never needs an internal comma, quote or bracket of its own.
const MEDIA_URL_RE = /https?:\/\/[^\s",\[\]]+/g;
function allMediaUrls(raw) { return Array.from(new Set(unescapeJsonSlashes(raw).match(MEDIA_URL_RE) || [])); }
// First real URL inside a JSON/plain string of media links - good enough for a single moderation
// preview (admin) or a single representative photo (checkout).
function firstMediaUrl(raw) { return allMediaUrls(raw)[0] || ''; }

// A product/page saved before this app's R2-upload migration (see Base64ImageHelper.kt) may still
// have some or all of its photos stored as inline base64 JPEG data rather than real links.
// og:image/twitter:image and the JSON-LD below all need a URL a crawler can actually fetch, so a
// data: photo never counts for those (allMediaUrls above already correctly skips them) - but it
// renders directly in this page's own <img>, with no network fetch at all, so it's still worth
// showing to a person who opens the link even though WhatsApp/Twitter's own preview card can't
// thumbnail it.
//
// Unlike a URL, a base64 entry can't be found with the same blind delimiter-scan: the
// "data:image/jpeg;base64," prefix itself contains a comma as part of its own syntax, so a scan
// that stops at "any delimiter including comma" would cut the match off right there, before any
// of the actual payload. This has to read the whole value structurally instead, in the exact same
// priority order Base64ImageHelper.parseMediaUrls() (the Kotlin app's own client-side parser)
// already uses: JSON array first, then the "|||" multi-photo delimiter, then a single bare data:
// URL - so a legacy photo here is split exactly the way the app itself already splits it.
function allStoredDataPhotos(raw) {
  const s = unescapeJsonSlashes(raw).trim();
  if (!s) return [];
  if (s.startsWith('[') && s.endsWith(']')) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) {
        return arr.filter((x) => typeof x === 'string' && /^data:image/i.test(x.trim())).map((x) => x.trim());
      }
    } catch (e) { /* not valid JSON - fall through to the other shapes below */ }
  }
  if (s.includes('|||')) return s.split('|||').map((x) => x.trim()).filter((x) => /^data:image/i.test(x));
  if (/^data:image/i.test(s)) return [s];
  return [];
}
function firstStoredDataPhoto(raw) { return allStoredDataPhotos(raw)[0] || ''; }

function shareLandingPage({ title, description, images, displayImages, intentPath, storeUrl, pageUrl, jsonLd, video, nonce }) {
  const t = escHtml(title), d = escHtml(description), url = escHtml(pageUrl);
  // "images": real https:// URLs only - what a crawler can fetch for og:image/twitter:image/JSON-LD.
  // "displayImages": whatever this page's own <img> tags can show (same real URLs, or - only when
  // there is no real URL at all - a legacy inline base64 photo). The two are often the same list;
  // they differ only for an old, pre-R2-migration listing.
  const realImgs = (images || []).filter(Boolean);
  const shown = ((displayImages && displayImages.length) ? displayImages : realImgs).filter(Boolean).map(escHtml);
  const multi = shown.length > 1;
  const intentUrl = `intent://${intentPath}#Intent;scheme=salog;package=${APP_PACKAGE};S.browser_fallback_url=${encodeURIComponent(pageUrl)};end`;
  const storeBtn = storeUrl
    ? `<a class="btn btn2" href="${escHtml(storeUrl)}">Download Salog</a>`
    : `<p class="hint">Don't have Salog yet? Ask whoever sent you this link to share the app with you.</p>`;
  const ogImageTags = realImgs.map((u) => `<meta property="og:image" content="${escHtml(u)}">`).join('\n');
  const twitterImageTags = realImgs.map((u) => `<meta name="twitter:image" content="${escHtml(u)}">`).join('\n');
  // One photo (the common case): the original single big image, unchanged. Several: a swipeable
  // full-width strip showing every photo, with a small "1 / N" badge so it's clear there's more to
  // see. None: the placeholder icon.
  // A shared video (see /v/:id): the video itself, played here, in its own shape - never cropped square.
  const videoUrl = video ? escHtml(video) : '';
  const mediaHtml = videoUrl
    ? `<video class="vid" src="${videoUrl}"${realImgs[0] ? ` poster="${escHtml(realImgs[0])}"` : ''} controls playsinline preload="metadata"></video>`
    : shown.length === 0
    ? `<div class="img">${SHARE_IMG_PLACEHOLDER}</div>`
    : !multi
      ? `<img class="img" src="${shown[0]}" alt="${t}">`
      : `<div class="imgwrap"><div class="gallery" id="g">${shown.map((u) => `<img class="slide" src="${u}" alt="${t}">`).join('')}</div><div class="count" id="c">1 / ${shown.length}</div></div>`;
  // A plain HTML comment naming the exact commit this server is running - not shown to anyone,
  // but lets "View Page Source" (or a fresh fetch) settle, with certainty, whether a change has
  // actually reached this live page yet or Render's own deploy is still catching up - rather than
  // guessing from how the page looks.
  const buildTag = process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 8) : 'dev';
  return `<!doctype html><!-- salog-share-build:${buildTag} --><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#6C4EF2">
<title>${t} · Salog</title>
<link rel="canonical" href="${url}">
<meta property="og:type" content="${videoUrl ? 'video.other' : 'website'}">
${videoUrl ? `<meta property="og:video" content="${videoUrl}">\n<meta property="og:video:secure_url" content="${videoUrl}">\n<meta property="og:video:type" content="video/mp4">` : ''}
<meta property="og:site_name" content="Salog">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${t}">
${d ? `<meta property="og:description" content="${d}">` : ''}
${ogImageTags}
<meta name="twitter:card" content="${realImgs.length ? 'summary_large_image' : 'summary'}">
<meta name="twitter:title" content="${t}">
${d ? `<meta name="twitter:description" content="${d}">` : ''}
${twitterImageTags}
${jsonLd ? jsonLdScript(jsonLd) : ''}
<style>
body{margin:0;background:#F6F5FB;font-family:-apple-system,Roboto,Segoe UI,sans-serif;color:#17132B}
.wrap{max-width:420px;margin:0 auto;min-height:100vh;background:#fff}
.img{width:100%;aspect-ratio:1/1;object-fit:cover;background:#EDEAF8;display:flex;align-items:center;justify-content:center}
.vid{display:block;width:100%;max-height:72vh;background:#000}
.imgwrap{position:relative}
.gallery{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;-webkit-overflow-scrolling:touch;scrollbar-width:none}
.gallery::-webkit-scrollbar{display:none}
.slide{flex:0 0 100%;scroll-snap-align:start;width:100%;aspect-ratio:1/1;object-fit:cover;background:#EDEAF8}
.count{position:absolute;top:10px;right:10px;background:rgba(23,19,43,.55);color:#fff;font-size:12px;font-weight:600;padding:3px 9px;border-radius:999px}
.body{padding:18px}
h1{font-size:18px;margin:0 0 6px}
p{font-size:14px;color:#6B6480;margin:0 0 16px;line-height:1.5}
.btn{display:block;text-align:center;padding:14px;border-radius:12px;font-weight:700;text-decoration:none;margin-bottom:10px}
.btn1{background:#6C4EF2;color:#fff}
.btn2{background:#EDEAF8;color:#6C4EF2}
.hint{font-size:12px;color:#9892AC}
.brand{display:flex;align-items:center;gap:8px;padding:14px 18px;border-bottom:1px solid #EFEDF7;font-weight:800;color:#6C4EF2}
</style></head><body>
<div class="wrap">
<div class="brand">Salog</div>
${mediaHtml}
<div class="body">
<h1>${t}</h1>
${d ? `<p>${d}</p>` : ''}
<a class="btn btn1" href="${intentUrl}">Open in Salog</a>
${storeBtn}
</div>
</div>
<script${nonce ? ` nonce="${nonce}"` : ''}>
  try {
    if (/Android/i.test(navigator.userAgent)) { setTimeout(function(){ window.location.href = ${JSON.stringify(intentUrl)}; }, 600); }
  } catch (e) {}
  try {
    var g = document.getElementById('g'), c = document.getElementById('c');
    if (g && c) {
      var n = g.children.length;
      g.addEventListener('scroll', function () {
        var i = Math.min(n, Math.max(1, Math.round(g.scrollLeft / g.clientWidth) + 1));
        c.textContent = i + ' / ' + n;
      }, { passive: true });
    }
  } catch (e) {}
</script>
</body></html>`;
}

// Same card shell for a dead/removed link, so a shared product or page that's gone (or a server
// error) still looks like part of Salog instead of a bare, unstyled error string.
function shareMissingPage(message) {
  const m = escHtml(message);
  // A plain HTML comment naming the exact commit this server is running - not shown to anyone,
  // but lets "View Page Source" (or a fresh fetch) settle, with certainty, whether a change has
  // actually reached this live page yet or Render's own deploy is still catching up - rather than
  // guessing from how the page looks.
  const buildTag = process.env.RENDER_GIT_COMMIT ? process.env.RENDER_GIT_COMMIT.slice(0, 8) : 'dev';
  return `<!doctype html><!-- salog-share-build:${buildTag} --><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#6C4EF2">
<title>Not available · Salog</title>
<style>
body{margin:0;background:#F6F5FB;font-family:-apple-system,Roboto,Segoe UI,sans-serif;color:#17132B}
.wrap{max-width:420px;margin:0 auto;min-height:100vh;background:#fff;display:flex;flex-direction:column}
.brand{display:flex;align-items:center;gap:8px;padding:14px 18px;border-bottom:1px solid #EFEDF7;font-weight:800;color:#6C4EF2}
.body{padding:40px 24px;text-align:center;margin:auto}
h1{font-size:16px;margin:0 0 8px}
p{font-size:14px;color:#6B6480;margin:0;line-height:1.5}
</style></head><body>
<div class="wrap">
<div class="brand">Salog</div>
<div class="body">
<h1>This link isn't available anymore</h1>
<p>${m}</p>
</div>
</div>
</body></html>`;
}

const shareLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(60), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });

// A product shared outside the app: real preview + opens straight to it inside Salog.
app.get('/p/:id', shareLimit, async (req, res) => {
  const nonce = publicPageRules(res, true);
  try {
    if (!okId(req.params.id)) return res.status(404).send('Not found');
    const snap = await db.doc(`products/${req.params.id}`).get();
    const p = snap.exists ? snap.data() : null;
    // Deleted products already 404 via !snap.exists; a seller-deactivated one (isActive === false)
    // should read the same way instead of inviting a tap on an item nobody can actually buy.
    // (likewise a listing still waiting for the admin, or turned down - see listingOffSale)
    if (listingOffSale(p)) return res.status(404).send(shareMissingPage('This item is no longer available on Salog.'));
    const links = await getLinks();
    const pageUrl = `${req.protocol}://${req.get('host')}/p/${req.params.id}`;
    const title = clip(p.title, 80) || 'A product on Salog';
    // Every real photo (R2), in the order the seller added them - not just the first - so a
    // multi-photo listing shows the whole set here, the same way a buyer sees it inside the app.
    const images = allMediaUrls(p.imageUrlsJson);
    const displayImages = images.length ? images : allStoredDataPhotos(p.imageUrlsJson);
    const priceNgn = Number(p.priceNgn) || 0;
    // This page reflects live data (price, stock, every current photo) - never let a shared cache
    // (a CDN in front of this domain, or the visitor's own browser) serve an old copy of it to
    // anyone after a photo or price changes.
    res.set('Cache-Control', 'no-store');
    res.send(shareLandingPage({
      title,
      description: `${fmtNgn(priceNgn)} · ${clip(p.category, 40) || 'Salog'}`,
      images, displayImages,
      intentPath: `product/${req.params.id}`,
      storeUrl: links.playStoreUrl, pageUrl, nonce,
      // Lets WhatsApp/Google show a rich product card (with price) instead of a plain link -
      // availability is deliberately left out rather than guessed, since stock here is per-variant.
      // schema.org's "image" takes either one URL or an array - send an array only when there's
      // genuinely more than one photo, so a single-photo listing's JSON-LD stays the simpler shape.
      jsonLd: {
        '@context': 'https://schema.org', '@type': 'Product', name: title,
        ...(images.length === 1 ? { image: images[0] } : images.length > 1 ? { image: images } : {}),
        ...(p.category ? { category: clip(p.category, 40) } : {}),
        offers: { '@type': 'Offer', url: pageUrl, priceCurrency: 'NGN', price: String(priceNgn) },
      },
    }));
  } catch (e) { console.error('share product', e.message); res.status(500).send(shareMissingPage('Something went wrong loading this page. Please try again.')); }
});

// A video shared outside the app (the Share button on a video): the video itself, playable in the
// browser, and a button that opens it inside Salog (salog://video/<id>). Only a video post of the
// public feed (posts/{id}) - a group's videos are not in that collection and have no such page - and
// only while the feed itself would show it: not one whose author is banned, nor one the feed drops
// (feedQuality). If who is banned cannot be read, the page is not shown. (28 November 2026: until
// then "Share" on a video copied its caption and nothing else - there was nothing to open.)
const VIDEO_FILE_RE = /\.(mp4|webm|mov|m3u8|3gp|mkv)$/i;
const firstVideoUrl = (raw) => allMediaUrls(raw).find((u) => VIDEO_FILE_RE.test(u.split(/[?#]/)[0])) || '';
// A video's poster, from the tag its address carries ("...mp4?r=0.5625&p=202611-<name>"): the uploader's
// own picture, in their own folder of the same storage - worked out from the video's own address, so it
// can be nothing else (the app's com.example.util.VideoPoster, and firestore.rules videoUrlOk). '' if none.
const VIDEO_POSTER_RE = /^(https:\/\/[^/?#]+)\/videos\/([A-Za-z0-9_-]+)\/[0-9]{6}\/[a-f0-9]{32}\.[a-z0-9]{2,4}\?(?:[^#]*&)?p=([0-9]{6})-([a-f0-9]{32})(?:&|#|$)/;
const videoPosterUrl = (videoUrl) => { const m = VIDEO_POSTER_RE.exec(String(videoUrl || '')); return m ? `${m[1]}/images/${m[2]}/${m[3]}/${m[4]}.jpg` : ''; };
// GET /post/:id is the same for a post of words or photos (the Share button on a post in Home; 28
// November 2026 - until then it sent the post's words and "Shared from Salog", with nothing to open):
// its words, its photos, and a button that opens it inside Salog (salog://post/<id>). A post that is
// a video is shown as /v/:id shows it, whichever of the two addresses was asked for.
const IMAGE_FILE_RE = /\.(jpe?g|png|webp|gif)$/i;
async function sharedPostPage(req, res) {
  const nonce = publicPageRules(res, true);
  try {
    if (!okId(req.params.id)) return res.status(404).send('Not found');
    const gone = () => res.status(404).send(shareMissingPage('This post is no longer available on Salog.'));
    const snap = await db.doc(`posts/${req.params.id}`).get();
    const p = snap.exists ? snap.data() : null;
    if (!p || !okId(p.authorId)) return gone();
    const video = firstVideoUrl(p.mediaUrlsJson);
    const photos = video ? [] : allMediaUrls(p.mediaUrlsJson).filter((u) => IMAGE_FILE_RE.test(u.split(/[?#]/)[0])).slice(0, 10);
    if (!video && !photos.length && !clip(p.content, 10).trim()) return gone();   // nothing to show
    // as the feed counts them: 3 reports and it is shown to nobody until the admin has looked
    const reports = (await db.collection('reports').where('postId', '==', req.params.id).count().get()).data().count;
    if (feedQuality(p, reports).drop) return gone();
    // a Page's post carries the Page's id as its author: it is the Page's owner who may be banned
    const off = p.isPagePost === true ? await pagesNotSelling([p.pageId || p.authorId]) : await authorsBanned([p.authorId]);
    if (off.size) return gone();
    const links = await getLinks();
    const kind = video ? 'v' : 'post';
    const pageUrl = `${req.protocol}://${req.get('host')}/${kind}/${req.params.id}`;
    const who = clip(p.authorName, 60) || (p.authorUsername ? '@' + clip(p.authorUsername, 30) : '');
    res.set('Cache-Control', 'no-store');
    res.send(shareLandingPage({
      title: who ? `${who} on Salog` : (video ? 'A video on Salog' : 'A post on Salog'),
      description: clip(p.content, video ? 200 : 600),
      // a video's poster, if it has one: the picture a chat app shows for the link, and what the page shows until the video plays
      images: video ? [videoPosterUrl(video)].filter(Boolean) : photos, displayImages: [], video,
      intentPath: video ? `video/${req.params.id}` : `post/${req.params.id}`,
      storeUrl: links.playStoreUrl, pageUrl, nonce,
    }));
  } catch (e) { console.error('share post', e.message); res.status(500).send(shareMissingPage('Something went wrong loading this page. Please try again.')); }
}
app.get('/v/:id', shareLimit, sharedPostPage);
app.get('/post/:id', shareLimit, sharedPostPage);

// A page shared outside the app: real preview + opens straight to it inside Salog.
app.get('/pg/:id', shareLimit, async (req, res) => {
  const nonce = publicPageRules(res, true);
  try {
    if (!okId(req.params.id)) return res.status(404).send('Not found');
    const snap = await db.doc(`pages/${req.params.id}`).get();
    const pg = snap.exists ? snap.data() : null;
    // (nor the page of someone Salog banned: the app shows none of its posts or listings, and its
    // public web page went on showing its name, its words and its picture)
    if (!pg || pg.isHidden === true || pg.ownerBanned === true) return res.status(404).send(shareMissingPage('This page is no longer available on Salog.'));
    const links = await getLinks();
    const pageUrl = `${req.protocol}://${req.get('host')}/pg/${req.params.id}`;
    // This page reflects live data (price, stock, every current photo) - never let a shared cache
    // (a CDN in front of this domain, or the visitor's own browser) serve an old copy of it to
    // anyone after a photo or price changes.
    res.set('Cache-Control', 'no-store');
    // A page has one cover photo, not a multi-photo gallery - single-element arrays here just
    // adapt to shareLandingPage's shared shape, with no gallery/swipe behaviour for pages.
    const pgImage = firstMediaUrl(pg.coverUrl || pg.avatarUrl);
    const pgDisplayImage = pgImage || firstStoredDataPhoto(pg.coverUrl || pg.avatarUrl);
    res.send(shareLandingPage({
      title: clip(pg.name, 80) || 'A page on Salog',
      description: clip(pg.bio, 160) || clip(pg.category, 40) || 'A business page on Salog',
      images: pgImage ? [pgImage] : [],
      displayImages: pgDisplayImage ? [pgDisplayImage] : [],
      intentPath: `page/${req.params.id}`,
      storeUrl: links.playStoreUrl, pageUrl, nonce,
    }));
  } catch (e) { console.error('share page', e.message); res.status(500).send(shareMissingPage('Something went wrong loading this page. Please try again.')); }
});

// A public, crawlable catalog of active products - the one thing a sitemap alone can't give a
// search engine: ordinary links a crawler (or a person in a plain browser, not the app) can just
// follow on its own. Each card links to that product's own /p/:id share page, which already has
// the real preview and the "open in app" step - this page's only job is to be a legible, linkable
// front door to all of them, so Google has a path to every listing, not just the ones someone
// happens to share directly.
const BROWSE_PAGE_SIZE = 24;
// Pure HTML builder (no req/res/db) so this is as directly testable as shareLandingPage above -
// everything it needs (which products, what page, whether there's a next one) is passed in.
function browsePageHtml({ items, page, hasNext, pageUrl, storeUrl }) {
  const cardsHtml = items.map((p) => {
    const img = firstMediaUrl(p.imageUrlsJson) || firstStoredDataPhoto(p.imageUrlsJson);
    const thumb = img ? `<img src="${escHtml(img)}" alt="${escHtml(clip(p.title, 80) || 'Product')}" loading="lazy">` : `<div class="ph">${SHARE_IMG_PLACEHOLDER}</div>`;
    return `<a class="card" href="/p/${encodeURIComponent(p.id)}">${thumb}<div class="ci"><p class="ct">${escHtml(clip(p.title, 80) || 'Salog product')}</p><p class="cp">${escHtml(fmtNgn(Number(p.priceNgn) || 0))}</p></div></a>`;
  }).join('');
  const pagerHtml = `<div class="pager">${page > 1 ? `<a href="/browse${page - 1 > 1 ? `?page=${page - 1}` : ''}">&larr; Newer</a>` : ''}${hasNext ? `<a href="/browse?page=${page + 1}">Older &rarr;</a>` : ''}</div>`;
  const storeBtn = storeUrl ? `<a class="appbtn" href="${escHtml(storeUrl)}">Get the Salog app</a>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#6C4EF2">
<title>Shop on Salog</title>
<meta name="description" content="Browse products for sale on Salog right now.">
<link rel="canonical" href="${escHtml(pageUrl)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="Salog">
<meta property="og:title" content="Shop on Salog"><meta property="og:url" content="${escHtml(pageUrl)}">
<style>
body{margin:0;background:#F6F5FB;font-family:-apple-system,Roboto,'Segoe UI',sans-serif;color:#17132B}
.brand{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:14px 18px;font-weight:800;color:#6C4EF2;background:#fff;border-bottom:1px solid #EFEDF7;position:sticky;top:0}
.appbtn{font-size:13px;font-weight:700;color:#fff;background:#6C4EF2;padding:8px 14px;border-radius:999px;text-decoration:none;white-space:nowrap}
.wrap{max-width:980px;margin:0 auto;padding-bottom:32px}
.hd{padding:20px 18px 4px}
.hd h1{font-size:20px;margin:0 0 4px}
.hd p{margin:0;color:#6B6480;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;padding:14px 18px}
.card{display:block;background:#fff;border-radius:14px;overflow:hidden;text-decoration:none;color:inherit;border:1px solid #EFEDF7}
.card img{width:100%;aspect-ratio:1/1;object-fit:cover;display:block;background:#F0EEFA}
.ph{width:100%;aspect-ratio:1/1;display:flex;align-items:center;justify-content:center;background:#F0EEFA}
.ci{padding:10px 12px}
.ct{font-size:13px;font-weight:600;margin:0 0 4px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cp{font-size:14px;font-weight:800;color:#6C4EF2;margin:0}
.pager{display:flex;justify-content:center;gap:10px;padding:18px}
.pager a{padding:8px 16px;border-radius:999px;background:#fff;border:1px solid #E3DFF5;color:#6C4EF2;text-decoration:none;font-weight:700;font-size:14px}
.empty{padding:60px 20px;text-align:center;color:#6B6480}
</style></head><body>
<div class="brand"><span>Salog</span>${storeBtn}</div>
<div class="wrap">
<div class="hd"><h1>Shop on Salog</h1><p>Products for sale right now, straight from the app.</p></div>
${items.length ? `<div class="grid">${cardsHtml}</div>` : `<div class="empty">No products to show right now.</div>`}
${pagerHtml}
</div>
</body></html>`;
}

app.get('/browse', shareLimit, async (req, res) => {
  publicPageRules(res, false);
  try {
    const page = Math.max(1, Math.min(400, parseInt(req.query.page, 10) || 1));
    const links = await getLinks();
    const base = `${req.protocol}://${req.get('host')}`;
    const pageUrl = `${base}/browse${page > 1 ? `?page=${page}` : ''}`;
    // Firestore has no clean way to query "isActive is not exactly false, including documents
    // where the field is simply absent" in one where() clause, so this reads a little past one
    // page and filters in memory with the exact same rule the /p/:id route itself already uses -
    // a product that shows up here is always one that will actually open correctly.
    // From the marketplace index (memory, no read): only what buyers may see - not a banned seller's
    // listings, nor ones waiting for the admin. It used to read Firestore with offset(), which bills
    // every listing skipped: page 400 cost ~9,600 reads, for anyone (or any crawler) who asked.
    let items, hasNext;
    marketFeed.start();
    if (await marketFeed.whenReady(MARKET_WAIT_MS)) {
      const r = marketIndex.newest({ offset: (page - 1) * BROWSE_PAGE_SIZE, limit: BROWSE_PAGE_SIZE });
      items = r.items.map((it) => ({ id: it.id, title: it.title, priceNgn: it.priceNgn, imageUrlsJson: it.thumb }));
      hasNext = page * BROWSE_PAGE_SIZE < r.total;
    } else {
      // the index cannot answer: the first pages only, from Firestore, with the same tests
      if (page > 5) return res.status(503).set('Retry-After', '60').type('text/plain').send('Please try again in a minute.');
      const snap = await db.collection('products').orderBy('createdAt', 'desc').limit(page * BROWSE_PAGE_SIZE + 25).get();
      const rows = snap.docs.map((d) => ({ ...d.data(), id: d.id })).filter((p) => !listingOffSale(p));
      const [offSellers, offPages] = await Promise.all([sellersNotSelling(rows.map((p) => p.sellerId)), pagesNotSelling(rows.filter((p) => p.isPageShop && p.pageId).map((p) => p.pageId))]);
      const shown = rows.filter((p) => !offSellers.has(p.sellerId) && !(p.isPageShop && p.pageId && offPages.has(p.pageId)));
      items = shown.slice((page - 1) * BROWSE_PAGE_SIZE, page * BROWSE_PAGE_SIZE);
      hasNext = shown.length > page * BROWSE_PAGE_SIZE;
    }
    res.set('Cache-Control', 'public, max-age=120');
    res.type('html').send(browsePageHtml({ items, page, hasNext, pageUrl, storeUrl: links.playStoreUrl }));
  } catch (e) { console.error('browse', e.message); res.status(500).type('text/plain').send('Something went wrong loading this page. Please try again.'); }
});

// Tells a search engine (Google etc.) which pages on this domain it may crawl, and where to find
// the full list of them (sitemap.xml below). Everything under /api/ is either login-gated or a
// machine-to-machine endpoint (webhooks, uploads), never a page meant to be indexed; /admin is the
// store's own private dashboard - both are explicitly kept out, same as a "no public entrance"
// sign, even though nothing short of the real admin login would let a crawler do anything there.
// ANDROID APP LINKS: which apps may open this server's links themselves. The Salog Store app opens a product's web
// page (/shop/p/<id>) on that product once Android has checked this file. STORE_ANDROID_CERT_SHA256 = the SHA-256
// fingerprint(s) of the Salog Store app's signing certificate, as Google Play Console shows them under "App integrity"
// (comma-separated; colons as Play shows them). Unset: no file (404), and links simply open in the browser. Public by
// design - a fingerprint is not a secret.
function assetLinks(env) {
  const prints = String(env.STORE_ANDROID_CERT_SHA256 || '').split(',').map((x) => x.trim().toUpperCase())
    .filter((x) => /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(x));
  if (!prints.length) return null;
  return [{ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: 'com.salog.store', sha256_cert_fingerprints: prints } }];
}
app.get('/.well-known/assetlinks.json', shareLimit, (req, res) => {
  const links = assetLinks(process.env);
  if (!links) return res.status(404).json([]);
  res.set('Cache-Control', 'public, max-age=3600');
  res.json(links);
});

app.get('/robots.txt', shareLimit, (req, res) => {
  const base = `${req.protocol}://${req.get('host')}`;
  res.set('Cache-Control', 'public, max-age=3600');
  res.type('text/plain').send(`User-agent: *\nAllow: /p/\nAllow: /pg/\nAllow: /browse\nAllow: /shop\nAllow: /privacy\nAllow: /delete-account\nDisallow: /api/\nDisallow: /admin\n\nSitemap: ${base}/sitemap.xml\n`);
});

// The map handed to search engines so they can find every current listing on their own, with no
// need for anyone to have shared a link first. /browse (page 1) is enough as a standalone entry -
// a crawler reaches every later page just by following that page's own "Older" link, the same way
// a person would.
// Pure XML builder (no req/res/db), same reasoning as browsePageHtml above.
function sitemapXml(urls) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map((u) => `  <url>\n    <loc>${escHtml(u.loc)}</loc>\n${u.lastmod ? `    <lastmod>${u.lastmod}</lastmod>\n` : ''}    <changefreq>${u.changefreq}</changefreq>\n    <priority>${u.priority}</priority>\n  </url>`).join('\n')}\n</urlset>\n`;
}

const sitemapCache = { xml: '', base: '', at: 0 };
app.get('/sitemap.xml', shareLimit, async (req, res) => {
  try {
    const base = `${req.protocol}://${req.get('host')}`;
    const iso = (ms) => (ms ? new Date(ms).toISOString() : undefined);
    const urls = [
      { loc: `${base}/browse`, changefreq: 'hourly', priority: '0.8' },
      { loc: `${base}/privacy`, changefreq: 'monthly', priority: '0.3' },
      { loc: `${base}/delete-account`, changefreq: 'monthly', priority: '0.3' },
    ];
    // Capped well under the sitemap protocol's own 50,000-URL limit, newest first, so a growing
    // catalog degrades gracefully (freshest listings stay included) rather than the file simply
    // failing once the store outgrows this number.
    // Built at most once an hour (sitemapCache): it used to read up to 7,000 documents every time any
    // crawler asked. The listings come from the marketplace index (memory) - only what buyers may see.
    if (sitemapCache.xml && sitemapCache.base === base && nowMs() - sitemapCache.at < 3600000) {
      res.set('Cache-Control', 'public, max-age=3600');
      return res.type('application/xml').send(sitemapCache.xml);
    }
    marketFeed.start();
    if (!(await marketFeed.whenReady(MARKET_WAIT_MS))) return res.status(503).set('Retry-After', '120').type('text/plain').send('Please try again shortly.');
    const pagesSnap = await db.collection('pages').orderBy('createdAt', 'desc').limit(2000).get();
    for (const p of marketIndex.newest({ limit: 5000 }).items) urls.push({ loc: `${base}/p/${p.id}`, lastmod: iso(p.createdAt), changefreq: 'daily', priority: '0.6' });
    pagesSnap.docs.forEach((d) => {
      const pg = d.data();
      if (pg.isHidden === true) return;
      urls.push({ loc: `${base}/pg/${d.id}`, lastmod: iso(pg.createdAt), changefreq: 'weekly', priority: '0.5' });
    });
    // the Salog Store's goods on the web (store.js, "the shop on the web"); a failure there leaves the rest of the map
    try { for (const u of await storeHooks.shopPaths()) urls.push({ loc: `${base}${u.path}`, lastmod: iso(u.at), changefreq: 'daily', priority: u.path === '/shop' ? '0.8' : '0.6' }); }
    catch (e) { console.warn('sitemap: shop', e.message); }
    const xml = sitemapXml(urls);
    sitemapCache.xml = xml; sitemapCache.base = base; sitemapCache.at = nowMs();
    res.set('Cache-Control', 'public, max-age=3600');
    res.type('application/xml').send(xml);
  } catch (e) { console.error('sitemap', e.message); res.status(500).type('text/plain').send('Could not build the sitemap right now.'); }
});

// Public (no login): the app reads the current fee so it can show the buyer the exact total.
app.get('/api/config', async (req, res) => {
  try {
    const c = await getSettings();
    const { publicKey } = await getPaystackKeys();
    res.set('Cache-Control', 'public, max-age=30');
    // The seven fees below are whatever the admin saved; one that is not set goes out as null (never
    // as a number made up here), and feesSet tells the app in one word whether it has prices to show.
    res.json({ feesSet: settingsNotSet(c).length === 0,
      escrowPercent: c.escrowPercent, escrowFlatNgn: c.escrowFlatNgn, minPayoutNgn: c.minPayoutNgn, payoutFeeSmallNgn: c.payoutFeeSmallNgn, payoutFeeMediumNgn: c.payoutFeeMediumNgn, payoutFeeLargeNgn: c.payoutFeeLargeNgn, verifyPriceUserNgn: c.verifyPriceUserNgn, verifyPricePageNgn: c.verifyPricePageNgn, verifyDays: c.verifyDays, minOrderNgn: c.minOrderNgn, maxOrderNgn: c.maxOrderNgn,
      videoEnabled: !!r2Config(), videoMaxMb: c.videoMaxMb, videoMaxSeconds: c.videoMaxSeconds, videoQualityKbps: c.videoQualityKbps, videoMaxHeight: c.videoMaxHeight, disputePollSec: c.disputePollSec, supportPollSec: c.supportPollSec,
      paystackPublicKey: publicKey, paystackMode: publicKey.startsWith('pk_test_') ? 'test' : 'live' });
  } catch (e) { console.error('config failed', e.message); fail(res, 500, 'server_error'); }
});


// ---------------------------------------------------------------
// VIDEO UPLOAD (Cloudflare R2). The phone never sees our R2 keys: it asks us for a one-object, 10-minute upload URL.
// ---------------------------------------------------------------
const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/3gpp': '3gp' };
const videoLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(8), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/video/upload-url', videoLimit, blockDuringUploadsPaused, auth, async (req, res) => {
  try {
    const cfg = r2Config();
    if (!cfg) return fail(res, 503, 'Video upload is not available right now');
    const set = await getSettings();
    const type = String(req.body.contentType || '').toLowerCase().split(';')[0].trim();
    const ext = VIDEO_TYPES[type];
    if (!ext) return fail(res, 400, 'This video format is not supported (use MP4)');
    const size = Math.floor(Number(req.body.sizeBytes));
    if (!Number.isFinite(size) || size <= 0) return fail(res, 400, 'bad video size');
    if (size > set.videoMaxMb * 1024 * 1024) return fail(res, 400, `Video is too big (maximum ${set.videoMaxMb} MB)`);
    const day = new Date().toISOString().slice(0, 10);
    const qRef = db.doc(`video_uploads/${req.uid}_${day}`);
    const allowed = await db.runTransaction(async (tx) => {
      const s = await tx.get(qRef);
      const n = s.exists ? Number(s.data().count) || 0 : 0;
      if (n >= set.videoDailyLimit) return false;
      tx.set(qRef, { uid: req.uid, day, count: n + 1, updatedAt: nowMs() }, { merge: true });
      return true;
    });
    if (!allowed) return fail(res, 429, `You reached today's limit of ${set.videoDailyLimit} videos. Try again tomorrow.`);
    const key = `videos/${req.uid}/${day.slice(0, 7).replace('-', '')}/${crypto.randomBytes(16).toString('hex')}.${ext}`;
    const uploadUrl = presign(cfg, { method: 'PUT', key, expires: 600, headers: { 'content-type': type, 'content-length': String(size) } });
    res.json({ uploadUrl, publicUrl: `${cfg.publicUrl}/${key}`, contentType: type, sizeBytes: size });
  } catch (e) { console.error('video upload-url', e.message); fail(res, 500, 'Could not start the upload'); }
});

// Counts one view of a video (once per person - the server is the only thing that can move this
// number, see touchesPostCounters() in firestore.rules). The phone calls this once per video, right
// after VideosScreen decides someone actually watched it (its own existing "watched" threshold, not a
// new one invented here) - a marker under posts/{postId}/views/{uid} stops the SAME person from
// inflating it by rewatching, retrying on a bad connection, or opening the same video on a second phone.
const viewLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(60), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/video/:postId/watched', viewLimit, auth, async (req, res) => {
  try {
    const postId = String(req.params.postId || '');
    if (!okId(postId)) return fail(res, 400, 'bad post id');
    const postRef = db.doc(`posts/${postId}`);
    const viewRef = db.doc(`posts/${postId}/views/${req.uid}`);
    const counted = await db.runTransaction(async (tx) => {
      const [postSnap, viewSnap] = await Promise.all([tx.get(postRef), tx.get(viewRef)]);
      if (!postSnap.exists || viewSnap.exists) return false;
      tx.set(viewRef, { at: nowMs() });
      tx.update(postRef, { viewsCount: FieldValue.increment(1) });
      return true;
    });
    res.json({ ok: true, counted });
  } catch (e) { console.error('video watched', e.message); fail(res, 500, 'failed'); }
});

// PHOTO UPLOAD: photos go to R2 too (not inside the post), so they stay sharp and posts stay small.
const imageLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(40), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/image/upload-url', imageLimit, blockDuringUploadsPaused, auth, async (req, res) => {
  try {
    const cfg = r2Config();
    if (!cfg) return fail(res, 503, 'Photo upload is not available right now');
    const type = String(req.body.contentType || '').toLowerCase().split(';')[0].trim();
    if (type !== 'image/jpeg') return fail(res, 400, 'Only JPEG photos are accepted');
    const size = Math.floor(Number(req.body.sizeBytes));
    if (!Number.isFinite(size) || size <= 0) return fail(res, 400, 'bad photo size');
    if (size > 6 * 1024 * 1024) return fail(res, 400, 'Photo is too big (maximum 6 MB)');
    const day = new Date().toISOString().slice(0, 10);
    const qRef = db.doc(`image_uploads/${req.uid}_${day}`);
    const allowed = await db.runTransaction(async (tx) => {
      const s = await tx.get(qRef);
      const n = s.exists ? Number(s.data().count) || 0 : 0;
      if (n >= 400) return false;
      tx.set(qRef, { uid: req.uid, day, count: n + 1, updatedAt: nowMs() }, { merge: true });
      return true;
    });
    if (!allowed) return fail(res, 429, "You reached today's photo limit. Try again tomorrow.");
    const key = `images/${req.uid}/${day.slice(0, 7).replace('-', '')}/${crypto.randomBytes(16).toString('hex')}.jpg`;
    const uploadUrl = presign(cfg, { method: 'PUT', key, expires: 600, headers: { 'content-type': type, 'content-length': String(size) } });
    res.json({ uploadUrl, publicUrl: `${cfg.publicUrl}/${key}`, contentType: type, sizeBytes: size });
  } catch (e) { console.error('image upload-url', e.message); fail(res, 500, 'Could not start the upload'); }
});

// VOICE MESSAGES: short AAC recordings (.m4a) for chat. Small, so a tight size limit and a daily cap per person.
//
// A security audit found this handed back a PUBLIC R2 address (cfg.publicUrl) - the same unguarded
// pattern used for photos/videos - with no check that the listener was ever part of the
// conversation; once sent, that address stayed fetchable by anyone who ever saw it, forever. A
// public bucket cannot be fixed by "signing" the URL we hand out - R2 serves every object under a
// public bucket directly, bypassing this server entirely, regardless of what we do here. The real
// fix needs a SECOND bucket that is never given public access (see r2PrivateConfig() in r2.js) and
// a new authenticated endpoint that only ever hands out a short-lived presigned GET to someone who
// is actually in that chat (/api/audio/playback-url, below) - so the key itself, not a fetchable
// address, is what we hand the phone and what it stores as the message's mediaUrl (prefixed
// 'r2key:' so the phone - and /api/media/confirm-upload below - can tell old messages' real public
// URLs apart from new ones' bare keys). Until R2_PRIVATE_BUCKET is configured (a manual step on the
// Cloudflare/Render side, outside what this server can do for itself) r2PrivateConfig() returns
// null and this falls straight back to exactly today's public-bucket behaviour - so landing this
// code is not itself a behaviour change, and voice messages keep working either way.
const audioLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(20), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/audio/upload-url', audioLimit, blockDuringUploadsPaused, auth, async (req, res) => {
  try {
    const privateCfg = r2PrivateConfig();
    const cfg = privateCfg || r2Config();
    if (!cfg) return fail(res, 503, 'Voice upload is not available right now');
    const type = String(req.body.contentType || '').toLowerCase().split(';')[0].trim();
    if (type !== 'audio/mp4') return fail(res, 400, 'Unsupported voice format');
    const size = Math.floor(Number(req.body.sizeBytes));
    if (!Number.isFinite(size) || size <= 0) return fail(res, 400, 'bad voice size');
    if (size > 4 * 1024 * 1024) return fail(res, 400, 'Voice message is too long');
    const day = new Date().toISOString().slice(0, 10);
    const qRef = db.doc(`audio_uploads/${req.uid}_${day}`);
    const allowed = await db.runTransaction(async (tx) => {
      const s = await tx.get(qRef);
      const n = s.exists ? Number(s.data().count) || 0 : 0;
      if (n >= 300) return false;
      tx.set(qRef, { uid: req.uid, day, count: n + 1, updatedAt: nowMs() }, { merge: true });
      return true;
    });
    if (!allowed) return fail(res, 429, "You reached today's voice message limit. Try again tomorrow.");
    const key = `audio/${req.uid}/${day.slice(0, 7).replace('-', '')}/${crypto.randomBytes(16).toString('hex')}.m4a`;
    const uploadUrl = presign(cfg, { method: 'PUT', key, expires: 600, headers: { 'content-type': type, 'content-length': String(size) } });
    const publicUrl = privateCfg ? `r2key:${key}` : `${cfg.publicUrl}/${key}`;
    res.json({ uploadUrl, publicUrl, private: !!privateCfg, contentType: type, sizeBytes: size });
  } catch (e) { console.error('audio upload-url', e.message); fail(res, 500, 'Could not start the upload'); }
});

// Remove a video you uploaded (called when a post is deleted or an upload is abandoned).
app.post('/api/video/delete', videoLimit, auth, async (req, res) => {
  try {
    // A voice message of mine too (28 November 2026): one taken back in a chat, or uploaded and then
    // not sent, had no way to be removed, so the recording stayed in storage for good. A newer one is
    // named by its key in the private bucket ('r2key:audio/<me>/...'), an older one by a public address.
    const rawUrl = String(req.body.url || '');
    if (rawUrl.startsWith('r2key:')) {
      const akey = rawUrl.slice(6);
      if (!/^audio\/[A-Za-z0-9]{1,128}\/\d{6}\/[a-f0-9]{32}\.m4a$/.test(akey)) return fail(res, 400, 'bad file address');
      if (akey.split('/')[1] !== req.uid) return fail(res, 403, 'You can only delete your own files');
      const pcfg = r2PrivateConfig();
      if (!pcfg) return fail(res, 503, 'Voice storage is not available');
      const ar = await fetch(presign(pcfg, { method: 'DELETE', key: akey, expires: 60 }), { method: 'DELETE' });
      if (!ar.ok && ar.status !== 404) { console.error('r2 delete', ar.status); return fail(res, 502, 'Could not delete the voice message'); }
      return res.json({ ok: true });
    }
    const cfg = r2Config();
    if (!cfg) return fail(res, 503, 'Video storage is not available');
    const url = rawUrl.split('?')[0];
    const prefix = `${cfg.publicUrl}/videos/${req.uid}/`;
    const iprefix = `${cfg.publicUrl}/images/${req.uid}/`;
    const aprefix = `${cfg.publicUrl}/audio/${req.uid}/`;
    if (!url.startsWith(prefix) && !url.startsWith(iprefix) && !url.startsWith(aprefix)) return fail(res, 403, 'You can only delete your own files');
    const key = url.slice(cfg.publicUrl.length + 1);
    if (!/^(videos\/[A-Za-z0-9]{1,128}\/\d{6}\/[a-f0-9]{32}\.(mp4|mov|webm|3gp)|images\/[A-Za-z0-9]{1,128}\/\d{6}\/[a-f0-9]{32}\.jpg|audio\/[A-Za-z0-9]{1,128}\/\d{6}\/[a-f0-9]{32}\.m4a)$/.test(key)) return fail(res, 400, 'bad file address');
    const r = await fetch(presign(cfg, { method: 'DELETE', key, expires: 60 }), { method: 'DELETE' });
    if (!r.ok && r.status !== 404) { console.error('r2 delete', r.status); return fail(res, 502, 'Could not delete the video'); }
    res.json({ ok: true });
  } catch (e) { console.error('video delete', e.message); fail(res, 500, 'Could not delete the video'); }
});

// CONFIRM UPLOAD: the three upload-url endpoints above only make R2 enforce the content-type/length
// the PHONE *declares* when it asks for the address - nothing ever looked at the real bytes once they
// landed, so a renamed/disguised file got hosted on our own domain as if it really were a photo, video
// or voice note. The app calls this right after its PUT succeeds; a mismatch deletes the object at once
// and this fails, so a bad file is never kept and never reaches a post, message or comment.
const mp4Family = (b) => b.length >= 8 && b.slice(4, 8).toString('latin1') === 'ftyp';
const MEDIA_MAGIC = {
  jpg: (b) => b.length >= 3 && b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF,
  mp4: mp4Family, mov: mp4Family, '3gp': mp4Family, m4a: mp4Family,
  webm: (b) => b.length >= 4 && b[0] === 0x1A && b[1] === 0x45 && b[2] === 0xDF && b[3] === 0xA3,
};
const confirmUploadLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(60), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/media/confirm-upload', confirmUploadLimit, auth, async (req, res) => {
  try {
    // A 'r2key:' address (see /api/audio/upload-url above) is a bare key on the PRIVATE bucket,
    // already scoped to this uid by the key itself (audio/{uid}/...) - never the public bucket, so
    // cfg here must be r2PrivateConfig(), not r2Config(). Anything else is the legacy public-bucket
    // address, unchanged from before.
    const rawUrl = String((req.body || {}).url || '').split('?')[0];
    const isPrivateKey = rawUrl.startsWith('r2key:');
    const cfg = isPrivateKey ? r2PrivateConfig() : r2Config();
    if (!cfg) return fail(res, 503, 'Upload check is not available right now');
    let kind, key;
    if (isPrivateKey) {
      key = rawUrl.slice('r2key:'.length);
      kind = key.startsWith(`audio/${req.uid}/`) ? 'audio' : null;
    } else {
      kind = ['videos', 'images', 'audio'].find((k) => rawUrl.startsWith(`${cfg.publicUrl}/${k}/${req.uid}/`));
      key = kind ? rawUrl.slice(cfg.publicUrl.length + 1) : '';
    }
    if (!kind) return fail(res, 403, 'You can only confirm your own upload');
    const m = key.match(/^(?:videos|images|audio)\/[A-Za-z0-9]{1,128}\/\d{6}\/[a-f0-9]{32}\.([a-z0-9]+)$/);
    const check = m && MEDIA_MAGIC[m[1]];
    if (!check) return fail(res, 400, 'bad file address');

    const r = await fetch(presign(cfg, { method: 'GET', key, expires: 60 }), { headers: { Range: 'bytes=0-31' } });
    if (r.status === 404) return fail(res, 404, 'Upload not found. Try sending it again.');
    if (!r.ok && r.status !== 206) { console.error('confirm-upload fetch', r.status); return fail(res, 502, 'Could not check the upload. Try again.'); }
    const bytes = Buffer.from(await r.arrayBuffer());
    if (!check(bytes)) {
      await fetch(presign(cfg, { method: 'DELETE', key, expires: 60 }), { method: 'DELETE' }).catch(() => {});
      const noun = kind === 'images' ? 'photo' : kind === 'audio' ? 'voice message' : 'video';
      return fail(res, 400, `This does not look like a real ${noun}, so it was removed. Please try a different file.`);
    }
    res.json({ ok: true });
  } catch (e) { console.error('confirm-upload', e.message); fail(res, 500, 'Could not check the upload'); }
});

// Is uid really in this DM? (mirrors firestore.rules' isConversationMember - see conversations/{conversationId} there)
async function isDmMember(chatId, uid) {
  const snap = await db.doc(`conversations/${chatId}`).get();
  if (!snap.exists) return false;
  const ids = snap.data().participantIds;
  return Array.isArray(ids) && ids.includes(uid);
}
// Is uid really allowed into this Page's inbox thread? (mirrors firestore.rules' isPageConvMember/isPageTeamMember)
async function isPageChatMember(chatId, uid) {
  const snap = await db.doc(`pageConversations/${chatId}`).get();
  if (!snap.exists) return false;
  const d = snap.data();
  if (d.visitorId === uid) return true;
  const [page, teamSnap] = await Promise.all([db.doc(`pages/${d.pageId}`).get(), pageTeamRef(d.pageId).get()]);
  if (!page.exists) return false;
  const p = page.data(), team = teamSnap.exists ? teamSnap.data() : {};
  return p.ownerId === uid || (Array.isArray(team.editorIds) && team.editorIds.includes(uid)) || (Array.isArray(team.adminIds) && team.adminIds.includes(uid));
}

// VOICE PLAYBACK: a voice message's mediaUrl is either a legacy public R2 address (unchanged, kept
// working exactly as before) or a bare 'r2key:' key on the private bucket (see /api/audio/upload-url
// above) - for the latter, this is the ONLY way to ever get something playable out of it, and it
// only hands one out to someone who is genuinely in the specific chat that message belongs to,
// re-checked here on every call against the real conversation/pageConversation document (never
// trusting the phone's own say-so about which chat a message came from). The signed URL it returns
// is good for 5 minutes - plenty to start playback - and useless after that.
const audioPlaybackLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(120), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.get('/api/audio/playback-url', audioPlaybackLimit, auth, async (req, res) => {
  try {
    const chatId = String(req.query.chatId || '');
    const messageId = String(req.query.messageId || '');
    const kind = String(req.query.kind || '');
    if (!okId(chatId) || !okId(messageId)) return fail(res, 400, 'bad chat or message id');
    if (kind !== 'dm' && kind !== 'pgchat') return fail(res, 400, 'bad kind');
    const member = kind === 'dm' ? await isDmMember(chatId, req.uid) : await isPageChatMember(chatId, req.uid);
    if (!member) return fail(res, 403, 'You are not part of this conversation');
    const collection = kind === 'dm' ? 'conversations' : 'pageConversations';
    const msgSnap = await db.doc(`${collection}/${chatId}/messages/${messageId}`).get();
    if (!msgSnap.exists) return fail(res, 404, 'Voice message not found');
    const msg = msgSnap.data();
    if (msg.messageType !== 'VOICE' || msg.deleted === true || !msg.mediaUrl) return fail(res, 404, 'Voice message not found');
    const mediaUrl = String(msg.mediaUrl);
    if (!mediaUrl.startsWith('r2key:')) {
      // Legacy address, sent before this fix: still just a plain public URL, nothing new to sign -
      // see the comment on /api/audio/upload-url above for why that cannot be retrofitted here.
      return res.json({ playbackUrl: mediaUrl });
    }
    const cfg = r2PrivateConfig();
    if (!cfg) return fail(res, 503, 'Voice playback is not available right now');
    const key = mediaUrl.slice('r2key:'.length);
    // Sign ONLY a voice note that this message's own sender uploaded: audio/{senderId}/{yyyymm}/{id}.m4a,
    // the exact key /api/audio/upload-url hands out. mediaUrl is written by the sender's phone and
    // firestore.rules does not check it, so without this anyone could post a VOICE message in a chat
    // of their own pointing at any other key and be handed a signed download link for it - whatever
    // else is, or is ever later, kept in the private bucket. Security audit 2026-11-25.
    const km = /^audio\/([A-Za-z0-9_\-:.]{1,128})\/\d{6}\/[a-f0-9]{32}\.m4a$/.exec(key);
    if (!km || km[1] !== String(msg.senderId || '')) return fail(res, 404, 'Voice message not found');
    const playbackUrl = presign(cfg, { method: 'GET', key, expires: 300 });
    res.json({ playbackUrl, expiresInSec: 300 });
  } catch (e) { console.error('audio playback-url', e.message); fail(res, 500, 'Could not get the voice message'); }
});

// ---------------------------------------------------------------
// 6. BANK RESOLVE (accepts both account_number/bank_code and accountNumber/bankCode)
// ---------------------------------------------------------------
app.get('/api/banks/resolve', strictLimit, auth, async (req, res) => {
  const accountNumber = req.query.account_number || req.query.accountNumber;
  const bankCode = req.query.bank_code || req.query.bankCode;
  if (!/^\d{10}$/.test(accountNumber || '') || !/^\d{3,6}$/.test(bankCode || ''))
    return fail(res, 400, 'bad input');
  const r = await paystack('GET', `/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`);
  if (!r.ok) return fail(res, 400, 'Could not verify this account' + (r.json && r.json.message ? ': ' + r.json.message : ''));
  res.json({ success: true, accountName: r.json.data.account_name });
});

// ---------------------------------------------------------------
// 7. INSTANT PAYOUT: debit first (transaction), then transfer
// ---------------------------------------------------------------
const payoutFeeFor = (cfg, amount) => amount <= 5000 ? cfg.payoutFeeSmallNgn : amount <= 50000 ? cfg.payoutFeeMediumNgn : cfg.payoutFeeLargeNgn;
app.post('/api/payouts/instant-transfer', strictLimit, blockDuringMaintenance, auth, async (req, res) => {
  // Withdrawing is the one action that actually moves real money out to a bank account the seller
  // controls, so - same reasoning as /api/account/delete and the private/profile bank-detail rule in
  // firestore.rules - it requires a RECENT sign-in, not just any still-valid token. The 24h hold on a
  // brand-new destination (below) already stops a stolen session from receiving money INSTANTLY, but
  // that hold does nothing once it expires if the real owner never noticed the "new account added"
  // notification in time. Requiring a fresh password re-entry at the moment of withdrawal itself closes
  // that window completely: a stolen-but-still-valid token can never even START a withdrawal, from the
  // very first attempt, no matter how much time has passed. auth_time is in SECONDS (JWT convention) -
  // everything else here is milliseconds. Found by a security audit.
  const authTimeMs = Number(req.claims && req.claims.auth_time) * 1000;
  if (!Number.isFinite(authTimeMs) || nowMs() - authTimeMs > 10 * MIN)
    return fail(res, 401, 'For your safety, please re-enter your password before withdrawing, then try again.');

  const amount = Math.round(Number(req.body.amountNgn) * 100) / 100;
  const accountNumber = String(req.body.accountNumber || '').trim();
  const bankCode = String(req.body.bankCode || '').trim();
  const bankName = clip(req.body.bankName, 80);
  const cfg = await getSettings();
  // The fee kept from a withdrawal is the admin's to set. With none saved there is nothing to charge
  // by, and a withdrawal is not sent at a fee nobody chose - "no fee" included (see ADMIN_ONLY_SETTINGS;
  // an unset fee is null, and null would otherwise have been quietly worked out below as 0).
  if (feesNotSet(res, cfg, ['payoutFeeSmallNgn', 'payoutFeeMediumNgn', 'payoutFeeLargeNgn'], 'Withdrawal')) return;
  if (!Number.isFinite(amount) || amount < cfg.minPayoutNgn || amount > cfg.maxPayoutNgn)
    return fail(res, 400, 'amount must be between ₦' + cfg.minPayoutNgn + ' and ₦' + cfg.maxPayoutNgn);
  if (!/^\d{10}$/.test(accountNumber) || !/^\d{3,6}$/.test(bankCode)) return fail(res, 400, 'bad bank details');
  // The transfer fee (set by the admin) is kept from the withdrawal: the seller's wallet is debited the full amount, the bank receives the rest.
  const feeNgn = Math.round(payoutFeeFor(cfg, amount) * 100) / 100;
  const netNgn = Math.round((amount - feeNgn) * 100) / 100;
  if (!(netNgn > 0)) return fail(res, 400, 'amount is too small after the transfer fee');

  // Resolve the account name on the SERVER (never trust a name from the client)
  const rs = await paystack('GET', `/bank/resolve?account_number=${accountNumber}&bank_code=${bankCode}`);
  if (!rs.ok) return fail(res, 400, 'Could not verify this bank account' + (rs.json && rs.json.message ? ': ' + rs.json.message : ''));
  const accountName = rs.json.data.account_name;

  // A fraud ring can create a SECOND Salog account and withdraw to the exact same real bank account as
  // an existing seller - each uid gets its own 24h-new-account clock and its own daily caps above, so N
  // accounts sharing one destination multiply the effective daily ceiling by N with nothing noticing the
  // money converges on one real account. Found by a security audit. This is one document lookup (no
  // query, no index needed) keyed on the bank account itself: the first uid ever to withdraw to a given
  // (bankCode, accountNumber) owns it; a different uid trying that same pair later is held rather than
  // silently allowed. Two people genuinely sharing one family/joint account is a real possibility, so
  // this asks them to go through support once rather than quietly letting payouts stack up unnoticed.
  // The check-and-claim itself happens INSIDE the balance-debit transaction below, not here - claiming a
  // destination used to be its own separate, free-standing transaction with no balance check anywhere
  // near it, so anyone could permanently "claim" a stranger's real bank account from a brand-new, always-
  // empty wallet: the claim went through long before the later, separate transaction ever discovered
  // there was no money to withdraw, and nothing ever undid it afterwards. Bundling the claim into the
  // same atomic transaction as the balance check means a request that was never going to be paid can
  // never walk away owning someone else's account. Found evaluating a second AI's security review.
  const ownerRef = db.doc(`payout_destination_owners/${bankCode}_${accountNumber}`);

  // A bank account never used before must wait a while before it can receive money. Accounts this seller already
  // withdrew to (before this rule existed) are known and not held.
  if (cfg.newPayoutAccountHoldHours > 0) {
    const dRef = db.doc(`payout_destinations/${req.uid}_${bankCode}_${accountNumber}`);
    const dSnap = await dRef.get();
    const t0 = nowMs();
    let firstSeen = dSnap.exists ? Number(dSnap.data().firstSeenAt) || t0 : null;
    if (firstSeen === null) {
      // Must match the SAME (bankCode, accountNumber) pair this payout_destinations doc itself is
      // keyed on, not accountNumber alone: Nigerian NUBAN account numbers are only unique WITHIN a
      // bank, not across banks, so the same 10 digits can be a completely different, never-paid-to
      // destination at a different bank. Checking accountNumber alone let that case skip the
      // new-destination hold entirely - any past payout_requests row with a matching account number,
      // however wrong its own bank code, made firstSeen look like "seen long ago" (0) for a
      // genuinely brand-new (bankCode, accountNumber) destination. Found by a security audit.
      const old = await db.collection('payout_requests').where('vendorId', '==', req.uid).where('accountNumber', '==', accountNumber).where('bankCode', '==', bankCode).limit(1).get();
      firstSeen = old.empty ? t0 : 0;
      await dRef.set({ uid: req.uid, bankCode, accountNumber, accountName, firstSeenAt: firstSeen });
      if (old.empty) notifyUser(req.uid, { title: 'New withdrawal account added', body: 'If this was not you, change your password now and contact Salog support.', extra: { type: 'security' } });
    }
    const waitMs = firstSeen + cfg.newPayoutAccountHoldHours * 3600_000 - t0;
    if (waitMs > 0) return fail(res, 403, `For your safety, a new bank account can receive money ${cfg.newPayoutAccountHoldHours} hours after you add it. Please try again in about ${Math.ceil(waitMs / 3600_000)} hour(s).`);
  }

  const uSnap = await db.doc(`users/${req.uid}`).get();
  const sellerName = clip((uSnap.exists && (uSnap.data().displayName || uSnap.data().username)) || 'Seller', 100);

  const payoutId = 'po_' + crypto.randomBytes(12).toString('hex');     // lowercase, valid Paystack reference
  const payoutRef = db.doc(`payout_requests/${payoutId}`);
  // Persistent, durable idempotency: this exact withdrawal INTENT (this seller, this bank destination,
  // this amount) gets ONE lock document, claimed atomically inside the very same transaction as the
  // balance debit below. The Paystack transfer calls happen AFTER this transaction, outside it, so if
  // the CLIENT's own connection drops/times out waiting for those (slow network, backgrounded app,
  // app/server restart) and it retries, this transaction sees the lock already held and reuses the
  // EXISTING payout record and Paystack reference instead of minting a new payoutId and sending a
  // second real transfer. Unlike the old wallet-level fingerprint this replaces, the lock has no time
  // limit and is not kept in server memory at all (it lives in Firestore, alongside everything else
  // here) - it is released exactly once, by onTransferDone, the instant the real outcome is known,
  // never by a clock running out while the original attempt could still genuinely be in flight.
  // Found by a security review of the previous 2-minute fingerprint check.
  const intentRef = db.doc(`payout_intents/${payoutIntentKey(req.uid, bankCode, accountNumber, amount)}`);
  let reuseExistingPayoutId = null;
  try {
    await db.runTransaction(async (tx) => {
      const intentSnap = await tx.get(intentRef);
      if (intentSnap.exists) { reuseExistingPayoutId = intentSnap.data().payoutId; return; }   // handled after the transaction, below
      const wRef = db.doc(`vendor_wallets/${req.uid}`);
      // Whether this destination already belongs to someone else is settled first, before any balance
      // check - see the comment above this function for why the claim itself waits until the very end
      // of this same transaction, once every check below has actually passed.
      const ownerSnap = await tx.get(ownerRef);
      if (ownerSnap.exists && ownerSnap.data().uid !== req.uid) {
        const sharedErr = new Error('SHARED_ACCOUNT'); sharedErr.conflictUid = ownerSnap.data().uid; throw sharedErr;
      }
      const w = (await tx.get(wRef)).data();
      if (!w || Math.round((w.availableBalance || 0) * 100) < Math.round(amount * 100)) throw new Error('insufficient balance');
      // Daily limits are checked INSIDE the transaction, so parallel requests cannot bypass them.
      const day = new Date().toISOString().slice(0, 10);
      if (w.lastPayoutAt && nowMs() - w.lastPayoutAt < 15_000) throw new Error('Please wait a few seconds before another withdrawal.');   // a double tap cannot send twice
      const sameDay = w.payoutDay === day;
      const cnt = sameDay ? (w.payoutCount || 0) : 0;
      const tot = sameDay ? (w.payoutTotal || 0) : 0;
      if (cnt >= cfg.maxPayoutsPerDay) throw new Error('Daily withdrawal limit reached');
      if (tot + amount > cfg.maxPayoutNgnPerDay) throw new Error('Daily withdrawal amount limit reached');
      tx.update(wRef, { availableBalance: FieldValue.increment(-amount), payoutDay: day,
        payoutCount: cnt + 1, payoutTotal: Math.round((tot + amount) * 100) / 100, lastPayoutAt: nowMs(), updatedAt: nowMs() });
      // Ledger entry for the debit itself - a full financial-ledger audit found this route changed the
      // wallet balance with no ledger record at all. `w` (above) was read before this transaction's first
      // write, so previousBalanceNgn is the real pre-debit balance. The debit is recorded as COMPLETED
      // here regardless of what the Paystack transfer below ends up doing - a failed/reversed transfer
      // gets its OWN separate PAYOUT_RESTORE entry later (onTransferDone), never a rewrite of this one:
      // an immutable ledger corrects itself with a new entry, not an edit to an old one. `${payoutId}_debit`
      // as the doc ID means a retried transaction (the whole callback re-runs on contention, per
      // mockFirestore.js's/Firestore's own documented retry behaviour) can never log this debit twice.
      tx.set(db.doc(`vendor_wallets/${req.uid}/ledger/${payoutId}_debit`), walletLedgerEntry({
        sellerId: req.uid, type: 'PAYOUT_DEBIT', direction: 'DEBIT', amountNgn: amount,
        previousBalanceNgn: w.availableBalance || 0, payoutId, providerReference: payoutId,
      }));
      tx.set(payoutRef, { id: payoutId, vendorId: req.uid, sellerId: req.uid, sellerName, amountNgn: amount, feeNgn, netNgn,
        status: 'PROCESSING', bankName, bankCode, accountNumber, accountName, requestedAt: nowMs() });
      tx.set(intentRef, { payoutId, vendorId: req.uid, createdAt: nowMs() });
      // Claimed last, only once every check above has actually passed.
      if (!ownerSnap.exists) tx.set(ownerRef, { uid: req.uid, bankCode, accountNumber, firstSeenAt: nowMs() });
    });
  } catch (e) {
    if (e.message === 'SHARED_ACCOUNT' && e.conflictUid) {
      db.collection('admin_logs').add({ uid: req.uid, method: 'SHARED_PAYOUT_ACCOUNT', path: '/api/payouts/instant-transfer', orderId: null,
        target: e.conflictUid, note: clip(`blocked: this account already withdraws to ${bankName || bankCode} ${accountNumber}, already owned by ${e.conflictUid}`, 300), at: nowMs(), ip: req.ip || null })
        .catch((err) => console.warn('admin_logs shared-payout-account', err.message));
      return fail(res, 403, 'This bank account is already registered to another Salog seller. For your safety, please contact Salog support to withdraw to it.');
    }
    return fail(res, 400, e.message);
  }

  // This exact withdrawal was already claimed by an earlier attempt (a retry after a timeout, a lost
  // response, or an app/server restart) - never send a second transfer for it. Ask Paystack what has
  // really happened so far and report the honest current state of the ORIGINAL record; only the first
  // attempt that ever wins the lock above gets to call Paystack's transfer endpoint at all.
  if (reuseExistingPayoutId) {
    const p = await reuseExistingPayout(reuseExistingPayoutId);
    return res.json({ ok: true, payoutId: reuseExistingPayoutId, status: p.status || 'PROCESSING', feeNgn: p.feeNgn, netNgn: p.netNgn, reused: true });
  }

  const rec = await paystack('POST', '/transferrecipient', {
    type: 'nuban', name: accountName, account_number: accountNumber, bank_code: bankCode, currency: 'NGN' });
  const t = rec.ok ? await paystack('POST', '/transfer', {
    source: 'balance', amount: Math.round(netNgn * 100), recipient: rec.json.data.recipient_code,
    reference: payoutId, reason: 'Salog payout' }) : null;

  // Clear API rejection (4xx): reverse right away. Unknown outcome (timeout/5xx): stay PROCESSING;
  // the transfer.* webhook settles it exactly once.
  // If the bank recipient could not even be created (any reason), no transfer was sent: give the money back at once.
  const rejected = !rec.ok ||
                   (t && !t.ok && !t.networkError && t.httpStatus >= 400 && t.httpStatus < 500);
  if (rejected) {
    await onTransferDone({ reference: payoutId }, false);
    // What Paystack itself said, kept for the admin's Payouts page: "balance is not enough" is the
    // admin's to fix (top up Paystack), "invalid account" is the seller's - and until now both were
    // recorded only as "Transfer failed". The seller sees the same plain message as before.
    const said = clip((t && t.json && t.json.message) || (rec.json && rec.json.message) || '', 200);
    if (said) await payoutRef.update({ providerMessage: said }).catch((e) => console.warn('payout providerMessage', payoutId, e.message));
    return fail(res, 400, 'Transfer rejected, balance restored');
  }
  if (t && t.ok && t.json && t.json.data && t.json.data.status === 'otp') {
    // transfer_code is what /transfer/finalize_transfer (the admin-only route further below) needs to
    // answer this OTP later. It never goes on payout_requests itself - that document is readable by the
    // seller who owns it (see firestore.rules), and a security rule cannot hide one field from someone
    // allowed to read the rest of the document. So the code lives only in payout_secrets/{payoutId},
    // which firestore.rules denies to every client, read or write, with no exception for the owning
    // seller or even an admin: the only thing that ever reads it is this server's own Admin SDK, in the
    // finalize-otp route below, which itself never returns the raw code to anyone either.
    if (t.json.data.transfer_code) {
      await db.doc('payout_secrets/' + payoutId).set({ transferCode: t.json.data.transfer_code });
    }
    await payoutRef.update({
      adminNote: 'Paystack is waiting for an OTP. Turn OFF "Confirm transfers before sending" in the Paystack dashboard (Settings > Preferences), or finalize this one transfer from the admin Payouts panel.',
    });
    console.error('payout', payoutId, 'needs OTP: disable transfer OTP in Paystack settings, or finalize it from the admin panel');
  }
  res.json({ ok: true, payoutId, status: 'PROCESSING', feeNgn, netNgn });
});

// ---------------------------------------------------------------
// 8. ADMIN (requires Firebase custom claim admin:true)
//    Grant ONCE from a trusted machine:
//      node -e "require('firebase-admin').initializeApp(); require('firebase-admin').auth().setCustomUserClaims('ADMIN_UID',{admin:true})"
//    The admin must sign out and in again to receive the new claim.
// ---------------------------------------------------------------
// Admin web page (served by this server so no cross-origin access is needed)
const path = require('path');
// the company shop's own admin page (functions/store.js): the same page rules as the one below
app.get('/admin/store', (req, res) => sendAdminPage(res, 'store-admin.html'));
// THE TWO ADMIN PAGES, each load stamped with a number made for that one answer (the nonce): the browser runs the
// page's own scripts (which this server stamped) and Firebase's from gstatic - and no script that found its way into
// the page any other way. Until 23 December 2026 the rule let any script written into the page run ('unsafe-inline').
// The pages are this server's own files (read once): nothing anyone sends is ever part of them.
const adminPageFiles = {};
function sendAdminPage(res, file) {
  const nonce = crypto.randomBytes(16).toString('base64');
  if (!adminPageFiles[file]) adminPageFiles[file] = require('fs').readFileSync(path.join(__dirname, file), 'utf8');
  res.set(adminPageHeaders(nonce));
  res.type('html').send(adminPageFiles[file].replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`));
}
function adminPageHeaders(nonce) {
  const r2 = r2Config();
  let imgSrc = "'self' data:";
  try { if (r2 && r2.publicUrl) imgSrc += ' ' + new URL(r2.publicUrl).origin; } catch (_) {}   // evidence photos live on the public storage address
  // ...and, once there is a bucket with no public address, evidence is shown from addresses this server signs for it
  try { const hidden = r2PrivateConfig(); if (hidden) imgSrc += ' ' + new URL(presign(hidden, { method: 'GET', key: 'x', expires: 60, headers: {} })).origin; } catch (_) {}
  return {
    'Content-Security-Policy': "default-src 'self'; script-src 'self' 'nonce-" + nonce + "' https://www.gstatic.com; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com wss://*.firebaseio.com; style-src 'self' 'unsafe-inline'; img-src " + imgSrc + "; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store',
  };
}
app.get('/admin', (req, res) => sendAdminPage(res, 'admin.html'));

// Stricter rate limit + audit log for every admin call. `message` is an object (not the library's default
// plain-text body) on purpose: admin.html's call() does `j.error||'HTTP '+r.status` on every response, so a
// limit hit without this used to surface to the admin as a bare, unexplained "HTTP 429" instead of a real
// sentence.
const ADMIN_RATE_MSG = { error: 'Too many admin actions at once - please wait a moment and try again.' };
// 20 a minute is for DOING something (money moves behind most of these). Looking (GET) is counted with the other
// admin reads (adminReadLimit, below): opening pages must not use up what there is for acting.
const adminActLimit = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false, keyGenerator: userKey, message: ADMIN_RATE_MSG });
const adminLimit = (req, res, next) => (req.method === 'GET' ? adminReadLimit : adminActLimit)(req, res, next);
// The old-posts clean-up calls itself in a tight loop, one page of 25 at a time, by design (see bulk-delete below) -
// sharing the normal 20/min admin budget meant cleaning a few hundred posts in one sitting ran straight into the
// limit it was never meant to be measured against, and failed with a confusing, unlabelled "HTTP 429".
const bulkAdminLimit = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false, keyGenerator: userKey, message: ADMIN_RATE_MSG });
// The line says what was asked - and, for money, how much: every whole-number "...Kobo" the request carried (an amount
// paid, a credit limit, a discount), so that the owner reading a member of staff's activity sees the sums, not only
// the address. When the answer has gone out, the line is given its status: whether it was done or refused.
async function adminAudit(req, res, next) {
  try {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}, sums = {};
    for (const k of Object.keys(body)) if (/^[a-zA-Z]{1,40}Kobo$/.test(k) && Number.isSafeInteger(body[k]) && Object.keys(sums).length < 6) sums[k] = body[k];
    const ref = await db.collection('admin_logs').add(Object.assign({ uid: req.uid, method: req.method, path: req.originalUrl.split('?')[0],
      orderId: req.params.id || null, target: req.params.id || req.params.uid || null, note: clip(req.body && req.body.note, 300), at: nowMs(), ip: req.ip || null },
      Object.keys(sums).length ? { sums } : {}));
    if (ref && typeof ref.update === 'function') res.on('finish', () => { ref.update({ status: res.statusCode }).catch((e) => console.warn('admin_log status', e.message)); });
  } catch (e) { console.error('admin_log failed', e.message); }
  next();
}

// THE SECOND STEP FOR THE ADMIN PAGE (Render environment: ADMIN_REQUIRE_2FA=1). When it is set, nothing an
// administrator asks of this server's admin routes - looking or changing - is done unless this very sign-in passed a
// second step (an authenticator app's code: Firebase writes that into the sign-in's token, where nobody can put it
// themselves). A stolen password alone then opens nothing: not the disputes, the payouts, the fees, nor anyone's
// details. It lives in the Render environment, like ADMIN_EMAILS, so that nobody signed in to the admin page - even
// with an administrator's own password - can switch it off. Set it once every administrator has an authenticator
// (Salog Store's admin page: "Set up my second step"); the admin page asks for the code at sign-in. Off until set.
// (The shop's own admin routes have their owner's switch for the same, "require2fa" - see store.js.)
const ADMIN_REQUIRE_2FA = /^(1|true|yes|on)$/i.test(String(process.env.ADMIN_REQUIRE_2FA || '').trim());
console.log(`Salog admin: second step ${ADMIN_REQUIRE_2FA ? 'required (ADMIN_REQUIRE_2FA)' : 'not required (ADMIN_REQUIRE_2FA not set)'}`);
async function adminAuth(req, res, next) {
  await auth(req, res, () => {
    // req.adminReason (set only when the caller already holds a stale admin:true claim) is logged
    // by auth() above already - it must stay out of THIS response: returning it would tell that
    // caller exactly why they were denied, including the admin allowlist's size. Found by a
    // security audit.
    if (!req.isAdmin) return fail(res, 403, 'forbidden');
    if (ADMIN_REQUIRE_2FA && !(req.claims && req.claims.firebase && req.claims.firebase.sign_in_second_factor)) {
      return fail(res, 403, 'This needs your second step: sign out, then sign in again with the code from your authenticator app.');
    }
    next();
  });
}

// WHO MAY USE THE SHOP'S ADMIN ROUTES (Salog Store; store.js). An administrator of Salog, as for
// every other admin route - and, for the shop's routes ONLY, a member of the company's staff: an
// account the owner has put on the shop's staff list, with a verified e-mail address, and not
// suspended. Such a person is NOT an administrator (req.isAdmin stays false, and no other admin
// route of this server lets them in); they carry a role, and store.js checks on each of the shop's
// routes that the role may use it. Anyone else is refused, with no word of why.
// App Check in front of the shop's buyers' routes (appCheckGate.js: not set / report / enforce - the owner's
// setting on Render, STORE_APP_CHECK). The standalone app and the shop inside Salog both come through it.
const storeBuyerAuth = require('./appCheckGate').makeGate({ mode: process.env.STORE_APP_CHECK, auth, fail, log: (line) => console.error(line),
  verify: (token) => require('firebase-admin/app-check').getAppCheck().verifyToken(token) });
// WHO OWNS THE SHOP. Every admin of Salog is, in the shop, its owner - all its money, its books, its settings - unless
// the Render environment variable STORE_OWNER_EMAILS names the shop's owners (comma-separated e-mail addresses, each
// verified): then an admin of Salog who is not one of them is, in the shop, only what the shop's staff list makes them
// (nothing, if they are not on it). Like ADMIN_EMAILS, it lives only in the Render environment. (Until 17 December 2026
// there was no such list: whoever was made an admin of the marketplace - to look after its posts, say - held the shop's
// money too.)
const STORE_OWNER_EMAILS = String(process.env.STORE_OWNER_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
const isStoreOwner = (req) => req.isAdmin === true && (STORE_OWNER_EMAILS.length === 0
  || (!!req.claims && req.claims.email_verified === true && STORE_OWNER_EMAILS.includes(String(req.claims.email || '').toLowerCase())));
console.log(`Salog Store: owners - ${STORE_OWNER_EMAILS.length ? STORE_OWNER_EMAILS.length + ' named (STORE_OWNER_EMAILS)' : 'every admin of Salog (STORE_OWNER_EMAILS not set)'}`);
async function storeStaffAuth(req, res, next) {
  await auth(req, res, async () => {
    if (isStoreOwner(req)) { req.storeRole = 'OWNER'; return next(); }
    // an admin of Salog who is not one of the shop's owners: in the shop, only what its staff list says
    if (req.isAdmin) req.isAdmin = false;
    let role = '';
    try { role = req.claims && req.claims.email_verified === true ? await store.staffRole(req.uid) : ''; } catch (e) { role = ''; }
    if (!role) return fail(res, 403, 'forbidden');
    req.storeRole = role;
    next();
  });
}

app.post('/api/admin/disputes/:id/message', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const text = clip(req.body.text, 2000);
  if (text.length < 2) return fail(res, 400, 'write a message first');
  try {
    await addDisputeMessage(req.params.id, { uid: req.uid, role: 'ADMIN', name: 'Salog Support', text, urls: [] });
    res.json({ ok: true });
  } catch (e) { fail(res, 400, e.message); }
});

app.post('/api/admin/orders/:id/resolve-dispute', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const release = req.body.releaseToSeller === true;
  const note = clip(req.body.note, 1000);
  const oRef = db.doc(`orders/${req.params.id}`);
  const dRef = db.doc(`disputes/${req.params.id}`);
  let order;
  try {
    await db.runTransaction(async (tx) => {
      const oSnap = await tx.get(oRef);                       // all reads first
      const o = oSnap.data();
      if (!o || o.status !== 'DISPUTED' || o.escrowStatus !== 'DISPUTED') throw new Error('invalid state');
      const t = nowMs();

      if (release) {
        const payout = sellerPayoutNgn(o);
        // Wallet read moved here, first, before releaseActiveOrderCount(tx, o)'s own reads+writes below -
        // same reason and same pattern as releaseOrder()'s identical restructuring (a full financial-
        // ledger audit): every read in a transaction must happen before every write in that SAME
        // transaction, and this is the only read the ledger entry further down needs.
        const wRef = db.doc(`vendor_wallets/${o.sellerId}`);
        const wSnap = await tx.get(wRef);
        const previousBalanceNgn = (wSnap.exists && wSnap.data().availableBalance) || 0;
        await releaseActiveOrderCount(tx, o);   // reads first - Firestore requires this before any write below
        tx.update(oRef, { status: 'COMPLETED', escrowStatus: 'RELEASED', completedAt: t, releasedAt: t, updatedAt: t });
        tx.set(wRef,
          { sellerId: o.sellerId, availableBalance: FieldValue.increment(payout),
            totalEarned: FieldValue.increment(payout), updatedAt: t }, { merge: true });
        tx.set(db.doc(`vendor_wallets/${o.sellerId}/ledger/${req.params.id}`), walletLedgerEntry({
          sellerId: o.sellerId, type: 'DISPUTE_RELEASE', direction: 'CREDIT', amountNgn: payout, previousBalanceNgn, orderId: req.params.id,
        }));
      } else {
        await restoreOrderStock(tx, o);
        // See cancelOrder()'s own comment on this same pattern (refundOrder() above) - minted here,
        // the one time this obligation is ever newly created, so even this very first Paystack call
        // is already covered by the same reused-reference protection as every later retry.
        const refundReference = o.refundReference || `refund_${req.params.id}_${crypto.randomBytes(8).toString('hex')}`;
        tx.update(oRef, { status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', cancelledAt: t, updatedAt: t, refundAttempts: 1, refundReference });
        o.refundReference = refundReference;
      }
      // No resolvedBy: the buyer and the seller can read this document, and it used to hand them the
      // deciding admin's own uid. adminAudit (on this route) already records who resolved which order.
      tx.set(dRef, { status: release ? 'RESOLVED_RELEASED' : 'RESOLVED_REFUNDED',
        resolutionNote: note, resolvedBy: FieldValue.delete(), resolvedAt: t }, { merge: true });
      timelineEntry(tx, req.params.id, {
        status: release ? 'COMPLETED' : 'CANCELLED', escrowStatus: release ? 'RELEASED' : 'REFUND_PENDING',
        title: release ? 'Dispute resolved: released to seller' : 'Dispute resolved: refunded to buyer',
        description: note, actorName: 'Salog Support', actorRole: 'ADMIN',
      });
      order = o;
    });
  } catch (e) { return fail(res, 400, e.message); }

  if (!release) await refundOrder(req.params.id, order.paystackReference, order.refundReference, wholeRefundAmountKobo(order));
  for (const who of new Set([order.buyerId, order.sellerId]))
    notifyUser(who, { title: release ? 'Dispute resolved: paid to seller' : 'Dispute resolved: refunded to buyer', body: `${order.productTitle || 'The order'}: ${release ? 'the money was released to the seller.' : 'the buyer is being refunded.'}`, orderId: req.params.id, status: release ? 'COMPLETED' : 'CANCELLED', escrowStatus: release ? 'RELEASED' : 'REFUND_PENDING', productTitle: order.productTitle });
  res.json({ ok: true });
});

// Retry refunds that failed earlier (call from the admin app, or from a Render cron job with an admin token)
app.post('/api/admin/jobs/sweep-escrow', adminLimit, adminAuth, adminAudit, async (req, res) => {
  await sweepEscrow();
  res.json({ ok: true });
});

app.post('/api/admin/jobs/retry-refunds', adminLimit, adminAuth, adminAudit, async (req, res) => {
  // Everything that is still owed back, of both kinds: orders (REFUND_PENDING) and payments that never
  // became an order (pending_checkouts) - this button used to see only the first 25 orders and none of
  // the payments. ignoreCap: the automatic loop stops after ten tries Paystack did not accept, and a
  // payment it gave up on stays given up; a person pressing this button is a decision to try once
  // more. A refund Paystack is already working on is only looked at, never sent again, here too.
  const docs = await allDocs(db.collection('orders').where('escrowStatus', '==', 'REFUND_PENDING'), 300);
  const counts = { refunded: 0, waiting: 0, skipped: 0 };
  // Each order stands on its own (same pattern as the automatic retryPendingRefunds() above): one order's
  // refund throwing used to blow up the whole request with no response at all, leaving the admin staring at
  // a spinner forever and every order later in the batch untried. claimRefundAttempt() (shared with that
  // same automatic job) is what actually stops this button and the job from double-firing a /refund call
  // if they ever land on the same stale order at the same moment - see its own comment above.
  for (const d of docs) {
    try { counts[await workOrderRefund(d.id, d.data(), { ignoreCap: true })]++; } catch (e) { console.warn('admin retry refund', d.id, e.message); }
  }
  let checkouts = 0;
  for (const status of ['REFUND_NEEDED', 'REFUND_FAILED', 'REFUND_GAVE_UP']) {
    for (const d of await allDocs(db.collection('pending_checkouts').where('status', '==', status), 200)) {
      checkouts++;
      try { counts[await workCheckoutRefund(d.id, d.data(), { ignoreCap: true })]++; } catch (e) { console.warn('admin retry checkout refund', d.id, e.message); }
    }
  }
  res.json({ ok: true, tried: docs.length + checkouts, refunded: counts.refunded, waiting: counts.waiting, skipped: counts.skipped });
});

// ---------------------------------------------------------------
// PAYSTACK RECONCILIATION REPORT (read-only; admin-triggered). A full financial-ledger audit asked
// specifically for this: compare Salog's own financial records against Paystack's authoritative ones
// and against the wallet ledger's own internal consistency, and report discrepancies rather than ever
// fixing them automatically - the audit's own explicit instruction ("Do not automatically modify
// balances merely because a mismatch is detected... require safe, traceable resolution") is followed
// to the letter: this function only ever returns/stores a REPORT. Nothing here writes to an order, a
// payout, or a wallet balance.
//
// Three independent checks:
// (A) COLLECTIONS: every transaction Paystack itself calls "success" in the window (GET /transaction -
// its real documented response DOES carry `reference`, confirmed against Paystack's own docs while
// writing this) must have a matching pending_checkouts/{reference} doc that actually advanced past
// INITIATED. A transaction Paystack confirms but Salog has no record of, or never processed, means a
// webhook was silently lost - exactly the "payments received by Paystack but not reflected in Salog"
// case asked for.
// (B) PAYOUTS: GET /transfer's own LIST response does NOT include `reference` at all (confirmed against
// Paystack's own docs while writing this - only transfer_code/id/status/amount/createdAt) and Salog's
// own records drop the Paystack transfer_code once a payout resolves (payout_secrets is deleted by
// onTransferDone - see its own comment), so matching Paystack's list against Salog's records by
// reference is not possible. Instead, for every payout_requests doc Salog ITSELF created in the window,
// GET /transfer/verify/:reference (reference = the payoutId Salog minted and sent as Paystack's own
// `reference` field - see /api/payouts/instant-transfer's POST /transfer call) asks Paystack directly
// about that one specific payout - the same endpoint reconcilePayouts()/reuseExistingPayout() already
// use, never a new, untested call shape. This can only ever find a payout Salog already has a record
// of; it cannot discover a transfer sent with Salog's own secret key through some OTHER path (the
// Paystack dashboard, a different integration), since every real call site that ever calls POST
// /transfer creates its payout_requests doc in the SAME transaction, before Paystack is ever called -
// a transfer with no matching internal record would mean the secret key itself was used outside this
// app, a credential-compromise question, not a bookkeeping one.
// (C) LEDGER SELF-CONSISTENCY: for every seller wallet, the full ordered ledger
// (vendor_wallets/{id}/ledger) is replayed from zero and compared against the wallet's own live
// availableBalance. This needs no Paystack call at all, so it is the one check genuinely exercised
// end-to-end by this sandbox's own tests (test/mocked/reconciliation-report.test.js) - sections A and B
// need a live, reachable Paystack account to ever actually run; see the final report for what that
// means and what still needs real integration testing. (C) catches a wallet changed by anything OTHER
// than the five real, now-ledgered call sites - a direct Firestore edit bypassing the API, or a future
// regression that reintroduces an unlogged write.
//
// NOT covered by this report (explicitly out of scope - each would need its own implementation plan
// and its own tests before being added, rather than growing this function ad hoc):
// - Payment amount vs order amount reconciliation: does the amount Paystack actually collected match
//   what the order itself was priced at, independent of whether the payment was merely "reflected" (A
//   only checks that a matching, advanced checkout record exists, never that the amounts agree).
// - Refund reconciliation: does a refund Paystack's own records show as paid out match a refund Salog
//   believes it issued, the way (B) already does for payouts - refunds are a distinct Paystack call
//   shape (see onRefund()/refundOneOrder()) and are not touched by this function at all. It now has a
//   check of its own: buildRefundCheck(), section 8b below.
// - Escrow liability reconciliation: does the sum of every order currently held in escrow match
//   whatever Salog's books claim is escrowed platform-wide - this report checks seller WALLETS (C),
//   never escrow balances. Orders against sellers' ledgers are now buildEscrowCheck(), section 8b.
// - Paystack's own account balance vs Salog's total financial liabilities (wallets + pending payouts +
//   escrow combined): a platform-wide solvency check, not a per-record comparison like A/B/C above.
//   Still not done, and it cannot be done from here: GET /api/admin/money-owed lists what is owed,
//   class by class, beside Paystack's balance - and says in so many words that this is not a check
//   of whether Salog has enough money (the bank account Paystack settles into is out of its sight).
//
// summary.state - CLEAN / INCOMPLETE / MISMATCH / ERROR, in that precedence order (an ERROR outranks a
// MISMATCH because a lookup that itself failed can make an unrelated "mismatch" found elsewhere
// untrustworthy too; a confirmed MISMATCH outranks merely-INCOMPLETE coverage because it is a specific,
// actionable finding; INCOMPLETE means nothing wrong was found but not everything was actually checked).
// An earlier version of this function looked only at the three mismatch arrays, so a Paystack/Firestore
// lookup that failed outright, a dataset that silently hit its page/doc cap, or a wallet whose ledger
// could not be replayed at all (legacy-shaped entries, or itself over the cap) could still be reported
// "clean" - confusing "nothing bad observed" with "everything was actually checked" (a real bug, caught
// by independent review and fixed here). summary.clean is kept as a plain boolean (true iff
// state === 'CLEAN') only so existing callers that check it keep working; it is no longer computed from
// the three mismatch arrays alone.
//
// report.coverage - how much of each capped dataset was actually looked at this run, so a partial check
// is always visible rather than silently indistinguishable from a complete one. Each Firestore query
// capped at N now fetches N+1 and, if all N+1 come back, treats the dataset as truncated and processes
// only the first N (the cap on work done per run is unchanged - only the former blindness to overflow
// is fixed); the Paystack transaction pager instead checks whether its LAST page (20) was itself still
// full. A wallet can be unverifiable in three independent ways - legacyLedgerWallets (has old-shaped
// entries), ledgerTruncatedWallets (has over 1000 entries), or noLedgerWallets (a non-zero balance with
// NO ledger entries at all, below) - one wallet can be none, one, or more than one of these, and any one
// alone is enough to keep it out of ledgerBalanceMismatches (a comparison against a replay that is
// missing data, for whatever reason, proves nothing).
async function buildReconciliationReport({ fromMs, toMs }) {
  const fromIso = new Date(fromMs).toISOString();
  const toIso = new Date(toMs).toISOString();
  const report = {
    generatedAt: nowMs(), fromMs, toMs,
    paystackUnreflected: [],      // (A)
    payoutMismatches: [],         // (B)
    ledgerBalanceMismatches: [],  // (C)
    legacyLedgerWallets: [],      // (C) - has a pre-audit-shaped ledger entry; not verifiable by replay, never a mismatch
    noLedgerWallets: [],          // (C) - a NON-ZERO balance with no ledger entries at all; not verifiable, never a mismatch
    errors: [],                   // any single lookup that itself failed (network, bad response) - never silently dropped
    coverage: {                   // how much of each dataset was actually checked this run - see header comment above
      transactions: { pages: 0, count: 0, truncated: false },
      payouts: { count: 0, truncated: false },
      wallets: { count: 0, truncated: false },
      ledgerTruncatedWallets: [],   // sellerIds with >1000 ledger entries - only the first 1000 were replayed
    },
  };

  // (A) Collections.
  for (let page = 1; page <= 20; page++) {   // 20 pages (<=1000 txns) per run - a deliberate cap, never an unbounded crawl
    let r;
    try { r = await paystack('GET', `/transaction?status=success&from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&perPage=50&page=${page}`); }
    catch (e) { report.errors.push({ stage: 'list-transactions', page, message: e.message }); report.coverage.transactions.truncated = true; break; }
    if (!r.ok || !r.json || !Array.isArray(r.json.data)) { report.errors.push({ stage: 'list-transactions', page, message: (r.json && r.json.message) || 'request failed' }); report.coverage.transactions.truncated = true; break; }
    report.coverage.transactions.pages = page;
    report.coverage.transactions.count += r.json.data.length;
    for (const txn of r.json.data) {
      const ref = txn.reference;
      if (!ref) continue;
      // A payment of the company's own shop (Salog Store, functions/store.js) arrives in this same
      // Paystack account and is on record THERE, not among the marketplace's checkouts. Without this,
      // every sale the shop made would be listed below as money that arrived and was never counted.
      // One the shop does not know either is exactly that, and is listed - marked as the shop's.
      let shopKnows = null;
      try { shopKnows = await storeHooks.knowsPayment(ref); }
      catch (e) { report.errors.push({ stage: 'lookup-shop-payment', reference: ref, message: e.message }); continue; }
      if (shopKnows === true) continue;
      if (shopKnows === false) { report.paystackUnreflected.push({ reference: ref, amountKobo: txn.amount, paidAt: txn.paid_at || txn.paidAt || null, salogStatus: 'SHOP_NO_RECORD' }); continue; }
      let checkout = null;
      try { const snap = await db.doc(`pending_checkouts/${ref}`).get(); checkout = snap.exists ? snap.data() : null; }
      catch (e) { report.errors.push({ stage: 'lookup-checkout', reference: ref, message: e.message }); continue; }
      const advanced = checkout && !['INITIATED', 'EXPIRED'].includes(checkout.status);
      if (!advanced) {
        report.paystackUnreflected.push({
          reference: ref, amountKobo: txn.amount, paidAt: txn.paid_at || txn.paidAt || null,
          salogStatus: checkout ? checkout.status : 'NO_RECORD',
        });
      }
    }
    if (r.json.data.length === 0) break;                             // genuinely exhausted - not truncated
    if (page === 20) report.coverage.transactions.truncated = true;   // page 20 itself was still full - more may exist beyond the cap
  }

  // (B) Payouts. Fetches one MORE than the stated 200-payout cap so a 201st doc reveals truncation;
  // only the first 200 are ever compared against Paystack, so the Paystack-call budget per run is unchanged.
  let payoutSnap;
  try { payoutSnap = await db.collection('payout_requests').where('requestedAt', '>=', fromMs).where('requestedAt', '<=', toMs).limit(201).get(); }
  catch (e) { report.errors.push({ stage: 'list-payouts', message: e.message }); payoutSnap = { docs: [] }; }
  if (payoutSnap.docs.length > 200) { report.coverage.payouts.truncated = true; payoutSnap = { docs: payoutSnap.docs.slice(0, 200) }; }
  report.coverage.payouts.count = payoutSnap.docs.length;
  for (const d of payoutSnap.docs) {
    const p = d.data();
    let v;
    try { v = await paystack('GET', `/transfer/verify/${encodeURIComponent(d.id)}`); }
    catch (e) { report.errors.push({ stage: 'verify-transfer', payoutId: d.id, message: e.message }); continue; }
    if (!v.ok || !v.json || !v.json.data) { report.errors.push({ stage: 'verify-transfer', payoutId: d.id, message: (v.json && v.json.message) || 'verify failed' }); continue; }
    const paystackStatus = v.json.data.status;
    const salogSaysPaid = p.status === 'PAID';
    const salogSaysDead = p.status === 'FAILED' || p.status === 'REVERSED';
    const paystackSaysSuccess = paystackStatus === 'success';
    const paystackSaysDead = TERMINAL_TRANSFER_FAILURES.includes(paystackStatus);
    const mismatch = (salogSaysPaid && !paystackSaysSuccess) || (salogSaysDead && paystackSaysSuccess) ||
                      (!salogSaysPaid && !salogSaysDead && (paystackSaysSuccess || paystackSaysDead));
    if (mismatch) {
      report.payoutMismatches.push({
        payoutId: d.id, vendorId: p.vendorId, amountNgn: p.amountNgn,
        salogStatus: p.status, paystackStatus,
        // The one direction that would mean money actually LEFT the platform while Salog's own books
        // think it came back (a dead payout Paystack says actually succeeded) is the dangerous one.
        severity: (salogSaysDead && paystackSaysSuccess) ? 'HIGH' : 'MEDIUM',
      });
    }
  }

  // (C) Ledger self-consistency - no Paystack call needed. Same N+1-fetch truncation technique as (B).
  let walletSnap;
  try { walletSnap = await db.collection('vendor_wallets').limit(501).get(); }
  catch (e) { report.errors.push({ stage: 'list-wallets', message: e.message }); walletSnap = { docs: [] }; }
  if (walletSnap.docs.length > 500) { report.coverage.wallets.truncated = true; walletSnap = { docs: walletSnap.docs.slice(0, 500) }; }
  report.coverage.wallets.count = walletSnap.docs.length;
  for (const d of walletSnap.docs) {
    const sellerId = d.id;
    const liveBalanceKobo = Math.round((d.data().availableBalance || 0) * 100);
    let ledgerSnap;
    try { ledgerSnap = await db.collection(`vendor_wallets/${sellerId}/ledger`).limit(1001).get(); }
    catch (e) { report.errors.push({ stage: 'list-ledger', sellerId, message: e.message }); continue; }
    if (ledgerSnap.docs.length === 0) {
      // Every real balance-changing call site writes a ledger entry (see walletLedgerEntry()'s own
      // comment) - so a wallet with NOTHING in its ledger at all should only ever mean one thing: a
      // genuinely new wallet that has never been touched, which also has a zero live balance. A
      // NON-ZERO balance with no ledger trail at all is exactly what check (C) exists to catch - it
      // means a write reached this wallet through something other than the five ledgered call sites
      // (a direct Firestore edit, a regression, or history old enough that even a legacy-shaped entry
      // was never written). Caught independently by review: the old code silently `continue`d here
      // regardless of balance, so a wallet in this state contributed to none of the three arrays below
      // and could still let the overall report claim CLEAN. Recorded as unverifiable instead - never
      // assumed clean, and never a fabricated mismatch against an invented history.
      if (liveBalanceKobo !== 0) report.noLedgerWallets.push({ sellerId, liveBalanceKobo });
      continue;
    }
    let ledgerDocs = ledgerSnap.docs, ledgerTruncated = false;
    if (ledgerDocs.length > 1000) { ledgerTruncated = true; report.coverage.ledgerTruncatedWallets.push(sellerId); ledgerDocs = ledgerDocs.slice(0, 1000); }
    // A seller active before this audit has ledger entries in the OLD shape it found incomplete
    // ({type, amountNgn, orderId, createdAt} - no amountKobo, no direction: see walletLedgerEntry()'s
    // own comment). Silently skipping those rows (as an earlier version of this function did) would
    // replay only the NEW-shape entries and then wrongly report every such wallet as a balance
    // mismatch, purely because its older history is missing from the replay, never because anything is
    // actually wrong - a false alarm on what would otherwise be most existing sellers. Any wallet with
    // even one legacy-shaped entry is reported separately instead, as genuinely not verifiable by a
    // ledger replay alone, never folded into ledgerBalanceMismatches. A backfill migration (not yet
    // built - see the final report) giving old entries the new fields would let these wallets be
    // checked too.
    let replayed = 0, hasLegacyEntry = false;
    for (const entryDoc of ledgerDocs) {
      const row = entryDoc.data();
      if (typeof row.amountKobo !== 'number' || (row.direction !== 'CREDIT' && row.direction !== 'DEBIT')) { hasLegacyEntry = true; continue; }
      replayed += row.direction === 'CREDIT' ? row.amountKobo : -row.amountKobo;
    }
    if (hasLegacyEntry) {
      report.legacyLedgerWallets.push({ sellerId, liveBalanceKobo });
    } else if (ledgerTruncated) {
      // A replay over only PART of the ledger (the >1000 case) is just as unreliable as the legacy
      // case above - comparing it to the live balance could manufacture a false mismatch purely from
      // missing data, so this wallet is left out of ledgerBalanceMismatches too. It is already recorded
      // in coverage.ledgerTruncatedWallets above.
    } else if (replayed !== liveBalanceKobo) {
      report.ledgerBalanceMismatches.push({ sellerId, liveBalanceKobo, replayedFromLedgerKobo: replayed, differenceKobo: liveBalanceKobo - replayed });
    }
  }

  const anyError = report.errors.length > 0;
  const anyMismatch = report.paystackUnreflected.length > 0 || report.payoutMismatches.length > 0 || report.ledgerBalanceMismatches.length > 0;
  const anyIncomplete = report.coverage.transactions.truncated || report.coverage.payouts.truncated ||
                         report.coverage.wallets.truncated || report.coverage.ledgerTruncatedWallets.length > 0 ||
                         report.legacyLedgerWallets.length > 0 || report.noLedgerWallets.length > 0;
  const state = anyError ? 'ERROR' : anyMismatch ? 'MISMATCH' : anyIncomplete ? 'INCOMPLETE' : 'CLEAN';

  report.summary = {
    paystackUnreflectedCount: report.paystackUnreflected.length,
    payoutMismatchCount: report.payoutMismatches.length,
    ledgerBalanceMismatchCount: report.ledgerBalanceMismatches.length,
    legacyLedgerWalletCount: report.legacyLedgerWallets.length,
    noLedgerWalletCount: report.noLedgerWallets.length,
    errorCount: report.errors.length,
    state,            // CLEAN / INCOMPLETE / MISMATCH / ERROR - see header comment for the precedence order
    clean: state === 'CLEAN',   // derived, kept only for callers that still check a plain boolean
  };
  return report;
}

app.post('/api/admin/jobs/reconciliation-report', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const toMs = Number(req.body.toMs) || nowMs();
  const fromMs = Number(req.body.fromMs) || (toMs - 24 * 3600_000);   // defaults to the last 24h
  if (!(fromMs < toMs) || toMs - fromMs > 31 * 24 * 3600_000) return fail(res, 400, 'bad range (max 31 days)');
  // times that are moments at all: from 2020 to a day from now (a time past the year 275,760 cannot be written as a
  // date, and the report then failed half-way with "Invalid time value")
  if (!(fromMs >= Date.UTC(2020, 0, 1)) || !(toMs <= nowMs() + 24 * 3600_000)) return fail(res, 400, 'bad range (from 2020 to today)');
  const report = await buildReconciliationReport({ fromMs, toMs });
  const id = 'recon_' + nowMs();
  await db.doc(`reconciliation_reports/${id}`).set(Object.assign({ id }, report));
  res.json({ ok: true, id, report });
});

// ---------------------------------------------------------------
// 8b. REFUND CHECK and ESCROW CHECK - two more reports for the admin's "Money check" page. The
//     reconciliation report above names both as things it does not cover.
//
// Both only READ - Firestore, and for the refund check Paystack's own refund records - and answer.
// Neither writes anything, anywhere: no balance, no order and no refund is changed because of what
// they find, and no report is stored. A difference is shown to a person, who decides what to do.
// Like the report above, each ends in a state - CLEAN / INCOMPLETE / MISMATCH / ERROR, the same
// meanings and the same precedence - and is never CLEAN unless everything it set out to check was
// in fact checked: every list is asked for one more than its cap, and whatever could not be compared
// is counted and named (`unverifiable`), never passed over.
// ---------------------------------------------------------------
const MONEY_CHECK_LIST = 2000;       // of each of Salog's own lists, per run
const MONEY_CHECK_NAMED = 200;       // how many of the things that could not be checked are named one by one
const REFUND_CHECK_LOOKUPS = 200;    // refunds asked about one by one at Paystack, per run (as many as the payouts above)
const REFUND_CHECK_PAGES = 5;        // pages of 100 of Paystack's own list of refunds, per run

// Reads Salog's lists for a check, noting in the report a list that is longer than the cap (one more
// than the cap is always asked for) or that cannot be read at all.
function moneyCheckReader(report, fromMs, toMs) {
  const list = async (label, get) => {
    try {
      const docs = await get();
      if (docs.length <= MONEY_CHECK_LIST) return docs;
      if (!report.coverage.truncated.includes(label)) report.coverage.truncated.push(label);
      return docs.slice(0, MONEY_CHECK_LIST);
    } catch (e) { report.errors.push({ stage: 'read ' + label, message: e.message }); return []; }
  };
  return {
    list,
    // every document the query matches, whenever it was made
    all: (label, q) => list(label, () => allDocs(q, MONEY_CHECK_LIST + 1)),
    // the documents whose `field` (a time) falls in the days asked about - a range on one field, which needs no index of its own
    inDays: (label, collection, field) => list(label, async () => (await db.collection(collection).where(field, '>=', fromMs).where(field, '<=', toMs).limit(MONEY_CHECK_LIST + 1).get()).docs),
  };
}
// Ends a check: what needs a person soonest comes first, and the state is worked out in one place.
function moneyCheckDone(report) {
  const rank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
  report.findings.sort((a, b) => rank[a.severity] - rank[b.severity]);
  const n = (severity) => report.findings.filter((f) => f.severity === severity).length;
  const state = report.errors.length ? 'ERROR' : report.findings.length ? 'MISMATCH'
    : (report.coverage.truncated.length || report.unverifiableCount) ? 'INCOMPLETE' : 'CLEAN';
  report.summary = { state, clean: state === 'CLEAN', findingCount: report.findings.length, high: n('HIGH'), medium: n('MEDIUM'), low: n('LOW'),
    errorCount: report.errors.length, unverifiableCount: report.unverifiableCount };
  return report;
}

// REFUND CHECK. Two directions, because each finds what the other cannot:
//   (1) Salog -> Paystack. Every refund Salog has on record - the ones not finished, whenever they
//       began, and the ones finished in the days asked about - is looked up at Paystack by the
//       reference Salog gave it, and Paystack's status and amount are put beside Salog's.
//   (2) Paystack -> Salog. Every refund Paystack lists for those days is traced to its payment and
//       to Salog's record of that payment: a refund Salog never asked for (made by hand in the
//       Paystack dashboard, or after a chargeback), or more going back than Salog's records say.
// What Salog holds a refund to be:
//   DONE          finished (an order REFUNDED, a removed item's refund cleared, a payment REFUNDED)
//   WITH_PAYSTACK asked for, and Paystack is working on it
//   OWED          not accepted by Paystack yet - or its reference is known dead and a new one is next
// A finding's severity says what it asks of a person: HIGH - money may have gone, or be about to go,
// the wrong way; MEDIUM - look at it; LOW - Salog has simply not caught up with Paystack yet (its
// own next look, or the "Retry pending refunds" button, records it).
// Its limits, each of them stated in the answer: the days asked about (31 at most);
// REFUND_CHECK_LOOKUPS lookups and REFUND_CHECK_PAGES pages a run; a refund with no reference on
// record (made before Salog gave every refund one) cannot be looked up, and is named as not checked.
// And it compares records with records: whether the money has reached the buyer's bank is not
// something either side's record shows.
async function buildRefundCheck({ fromMs, toMs }) {
  const report = { generatedAt: nowMs(), fromMs, toMs, findings: [], unverifiable: [], unverifiableCount: 0, errors: [],
    coverage: { truncated: [], salogRefunds: 0, askedAbout: 0, agreed: 0, notYetAtPaystack: 0, paystackPages: 0, paystackRefunds: 0, paystackPayments: 0 } };
  const kobo = (ngn) => Math.round((Number(ngn) || 0) * 100);
  const find = (severity, what, x) => report.findings.push(Object.assign({ severity, what }, x));
  const cannot = (kind, id, why) => { report.unverifiableCount++; if (report.unverifiable.length < MONEY_CHECK_NAMED) report.unverifiable.push({ kind, id, why }); };
  const read = moneyCheckReader(report, fromMs, toMs);
  const OPEN = ['REFUND_NEEDED', 'REFUND_FAILED', 'REFUND_GAVE_UP'];

  // ---- (1) Salog's own refunds. The ones not finished are gathered first, so that they are the
  // ones asked about when there are more than one run can ask about.
  const refunds = [], seen = new Set();
  const add = (x) => { const key = x.kind + ' ' + x.id; if (!seen.has(key)) { seen.add(key); refunds.push(x); } };
  const heldAs = (done, inFlight, dead) => (done ? 'DONE' : inFlight === true && dead !== true ? 'WITH_PAYSTACK' : 'OWED');
  const wholeOf = (d) => {
    const o = d.data() || {};
    if (!o.paystackReference || !['REFUND_PENDING', 'REFUNDED'].includes(o.escrowStatus)) return;
    // totalNgn is what the whole refund gives back: after an item was removed it is already only what is left (see wholeRefundAmountKobo())
    add({ kind: 'order', id: d.id, payment: o.paystackReference, reference: o.refundReference || '', expectedKobo: kobo(o.totalNgn),
      salog: heldAs(o.escrowStatus === 'REFUNDED', o.refundInFlight, o.refundReferenceFailed), dead: o.escrowStatus !== 'REFUNDED' && o.refundReferenceFailed === true });
  };
  const itemOf = (d) => {
    const o = d.data() || {}, open = o.pendingItemRefundKobo > 0;
    if (!open && !o.pendingItemRefundReference) return;
    add({ kind: 'removed item', id: d.id, payment: o.paystackReference || d.id, reference: o.pendingItemRefundReference || '', expectedKobo: open ? o.pendingItemRefundKobo : (o.itemRefundedKobo || 0),
      salog: heldAs(!open, o.pendingItemRefundInFlight, o.pendingItemRefundReferenceFailed), dead: open && o.pendingItemRefundReferenceFailed === true });
  };
  const paymentOf = (kind, paid) => (d) => {
    const c = d.data() || {};
    if (c.status !== 'REFUNDED' && !OPEN.includes(c.status)) return;
    add({ kind, id: d.id, payment: d.id, reference: c.refundReference || '', expectedKobo: paid(c),
      salog: heldAs(c.status === 'REFUNDED', c.refundInFlight, c.refundReferenceFailed), dead: c.status !== 'REFUNDED' && c.refundReferenceFailed === true });
  };
  const checkoutOf = paymentOf('payment with no order', (c) => (c.paidKobo > 0 ? c.paidKobo : (c.totalKobo || 0)));
  const tickOf = paymentOf('blue-tick payment', (p) => (p.paidKobo > 0 ? p.paidKobo : (p.amountKobo || 0)));
  (await read.all('orders being refunded', db.collection('orders').where('escrowStatus', '==', 'REFUND_PENDING'))).forEach(wholeOf);
  (await read.list('refunds for removed items', async () => (await db.collection('orders').where('pendingItemRefundKobo', '>', 0).limit(MONEY_CHECK_LIST + 1).get()).docs)).forEach(itemOf);
  for (const s of OPEN) (await read.all('payments being given back', db.collection('pending_checkouts').where('status', '==', s))).forEach(checkoutOf);
  for (const s of OPEN) (await read.all('blue-tick payments being given back', db.collection('verification_payments').where('status', '==', s))).forEach(tickOf);
  (await read.inDays('orders cancelled in these days', 'orders', 'cancelledAt')).forEach(wholeOf);
  // pendingItemRefundAt is when a removed item's refund was last sent to Paystack (see claimItemRefundAttempt())
  (await read.inDays('refunds for removed items sent in these days', 'orders', 'pendingItemRefundAt')).forEach(itemOf);
  (await read.inDays('payments given back in these days', 'pending_checkouts', 'refundedAt')).forEach(checkoutOf);
  (await read.inDays('blue-tick payments given back in these days', 'verification_payments', 'refundedAt')).forEach(tickOf);
  report.coverage.salogRefunds = refunds.length;

  for (const x of refunds) if (!x.reference) cannot(x.kind, x.id, 'NO_REFERENCE');
  const withReference = refunds.filter((x) => x.reference), toAsk = withReference.slice(0, REFUND_CHECK_LOOKUPS);
  if (toAsk.length < withReference.length) report.coverage.truncated.push(`refunds asked about at Paystack (${toAsk.length} of ${withReference.length})`);
  for (const x of toAsk) {
    const a = await lookUpRefund(x.reference);
    report.coverage.askedAbout++;
    const about = { kind: x.kind, id: x.id, payment: x.payment, reference: x.reference, salog: x.salog, expectedKobo: x.expectedKobo };
    if (a.answer === 'unreachable') { report.errors.push({ stage: 'ask Paystack about a refund', reference: x.reference, message: 'no answer from Paystack' }); continue; }
    if (a.answer === 'unclear') { cannot(x.kind, x.id, 'ANSWER_NOT_ABOUT_THIS_REFUND'); continue; }
    if (a.answer === 'none') {
      if (x.salog === 'OWED') report.coverage.notYetAtPaystack++;   // Salog knows Paystack has not taken it yet, and keeps asking
      else find('HIGH', x.salog === 'DONE' ? 'SALOG_FINISHED_PAYSTACK_HAS_NONE' : 'SALOG_WAITING_PAYSTACK_HAS_NONE', about);
      continue;
    }
    const status = refundRowState(a.row), amount = Number(a.row.amount), working = REFUND_STATES_IN_FLIGHT.includes(status);
    if (status !== 'processed' && status !== 'failed' && !working) { cannot(x.kind, x.id, 'STATUS_NOT_KNOWN'); continue; }
    const both = Object.assign({ paystackStatus: status, paystackKobo: Number.isFinite(amount) ? amount : null }, about);
    let agrees = true;
    const differs = (severity, what) => { agrees = false; find(severity, what, both); };
    if (x.salog === 'DONE') { if (status !== 'processed') differs(status === 'failed' ? 'HIGH' : 'MEDIUM', 'SALOG_FINISHED_PAYSTACK_NOT'); }
    // Salog holds this reference to be dead and will ask again under a new one - but Paystack has
    // the refund, or has finished it: the buyer could be paid back twice.
    else if (x.dead) { if (status !== 'failed') differs('HIGH', 'SALOG_WILL_ASK_AGAIN_PAYSTACK_HAS_IT'); }
    else if (status === 'processed') differs('LOW', 'PAYSTACK_FINISHED_SALOG_BEHIND');
    else if (status === 'failed') differs('LOW', 'PAYSTACK_FAILED_SALOG_BEHIND');
    else if (x.salog === 'OWED') differs('LOW', 'PAYSTACK_WORKING_SALOG_BEHIND');
    if (status !== 'failed') {   // the amount, of a refund that gave (or is giving) money back
      if (!(x.expectedKobo > 0) || !Number.isFinite(amount)) { agrees = false; cannot(x.kind, x.id, 'AMOUNT_NOT_COMPARED'); }
      else if (amount !== x.expectedKobo) differs(amount > x.expectedKobo ? 'HIGH' : 'MEDIUM', 'AMOUNT_DIFFERS');
    }
    if (agrees) report.coverage.agreed++;
  }

  // ---- (2) Paystack's own list of refunds for these days.
  const rows = [], rowIds = new Set();
  const fromIso = new Date(fromMs).toISOString(), toIso = new Date(toMs).toISOString();
  for (let page = 1; page <= REFUND_CHECK_PAGES; page++) {
    let r;
    try { r = await paystack('GET', `/refund?from=${encodeURIComponent(fromIso)}&to=${encodeURIComponent(toIso)}&perPage=100&page=${page}`); }
    catch (e) { r = { ok: false, json: { message: e.message } }; }
    if (!r.ok || !r.json || !Array.isArray(r.json.data)) { report.errors.push({ stage: 'list Paystack\'s refunds', page, message: (r.json && r.json.message) || 'request failed' }); break; }
    report.coverage.paystackPages = page;
    for (const row of r.json.data) {
      if (!row || typeof row !== 'object' || (row.id != null && rowIds.has(row.id))) continue;
      if (row.id != null) rowIds.add(row.id);
      rows.push(row);
    }
    if (r.json.data.length < 100) break;   // the last page
    if (page === REFUND_CHECK_PAGES) report.coverage.truncated.push(`Paystack's list of refunds (the first ${REFUND_CHECK_PAGES * 100} read)`);
  }
  report.coverage.paystackRefunds = rows.length;

  // Which payment a refund in that list gave money back from. The record's own word for it comes
  // first; then the reference Salog gave the refund (every one is <kind>_<payment reference>_<16
  // hex>, and Paystack does not keep the capitals of a reference: Salog's payment references are all
  // capitals); last, with only Paystack's own number for the payment to go on, Paystack is asked.
  let paymentLookups = 0;
  const paymentBehind = async (row) => {
    const t = row.transaction && typeof row.transaction === 'object' ? row.transaction : null;
    for (const said of [row.transaction_reference, t && t.reference]) if (typeof said === 'string' && said) return said;
    for (const name of [row.reference, row.refund_reference]) {
      const m = typeof name === 'string' ? /^[a-z]+_(.+)_[0-9a-f]{16}$/i.exec(name) : null;
      if (m) return /^(ord|ver)-\d+-[0-9a-f]+$/i.test(m[1]) ? m[1].toUpperCase() : m[1];
    }
    const number = t ? t.id : row.transaction;
    if (!/^\d+$/.test(String(number)) || paymentLookups >= REFUND_CHECK_LOOKUPS) return '';
    paymentLookups++;
    try { const p = await paystack('GET', `/transaction/${number}`); return p.ok && p.json && p.json.data && typeof p.json.data.reference === 'string' ? p.json.data.reference : ''; }
    catch (e) { return ''; }
  };
  const byPayment = new Map();
  for (const row of rows) {
    const payment = await paymentBehind(row);
    // (okId: the reference goes into a document path below, and it came from outside - nothing but an ordinary id is used as one)
    if (!payment || !okId(payment)) { cannot('refund in Paystack\'s list', String(row.id == null ? '' : row.id), 'PAYMENT_NOT_FOUND'); continue; }
    if (!byPayment.has(payment)) byPayment.set(payment, []);
    byPayment.get(payment).push(row);
  }
  report.coverage.paystackPayments = byPayment.size;
  for (const [payment, listed] of byPayment) {
    const gaveBack = listed.filter((r) => refundRowState(r) !== 'failed');   // a failed refund gave nothing back
    if (!gaveBack.length) continue;
    let o, c, v;
    try { [o, c, v] = (await Promise.all(['orders', 'pending_checkouts', 'verification_payments'].map((col) => db.doc(`${col}/${payment}`).get()))).map((s) => (s.exists ? (s.data() || {}) : null)); }
    catch (e) { report.errors.push({ stage: 'read Salog\'s record of a payment', payment, message: e.message }); continue; }
    // What Salog's records say should go back from this payment, in all.
    let expectedKobo = 0, earlierAmountUnknown = false;
    if (o) {
      if (['REFUND_PENDING', 'REFUNDED'].includes(o.escrowStatus)) expectedKobo += kobo(o.totalNgn);
      if (o.pendingItemRefundKobo > 0) expectedKobo += o.pendingItemRefundKobo;
      else if (o.itemRefundedKobo > 0) expectedKobo += o.itemRefundedKobo;
      else if (o.pendingItemRefundReference) earlierAmountUnknown = true;   // a removed item's refund that finished before its amount was kept on the order
    } else if (c) { if (c.status === 'REFUNDED' || OPEN.includes(c.status)) expectedKobo = c.paidKobo > 0 ? c.paidKobo : (c.totalKobo || 0); }
    else if (v) { if (v.status === 'REFUNDED' || OPEN.includes(v.status)) expectedKobo = v.paidKobo > 0 ? v.paidKobo : (v.amountKobo || 0); }
    const record = o ? 'order' : c ? 'payment with no order' : v ? 'blue-tick payment' : '';
    const amounts = gaveBack.map((r) => Number(r.amount));
    const about = { payment, record, salogStatus: String((o ? o.escrowStatus : c ? c.status : v ? v.status : '') || ''), expectedKobo,
      paystackKobo: amounts.every(Number.isFinite) ? amounts.reduce((s, a) => s + a, 0) : null, paystackRefunds: gaveBack.length, paystackStatuses: [...new Set(gaveBack.map(refundRowState))] };
    if (!record) find('MEDIUM', 'PAYSTACK_REFUND_OF_A_PAYMENT_SALOG_DOES_NOT_KNOW', about);
    // Money went back (or is going) that Salog never asked for. If Salog is still holding the order's
    // money for the seller, or has already paid the seller, the same money is owed twice.
    else if (expectedKobo === 0 && !earlierAmountUnknown) find(o && ['LOCKED', 'DISPUTED', 'RELEASED'].includes(o.escrowStatus) ? 'HIGH' : 'MEDIUM', 'PAYSTACK_REFUND_SALOG_DID_NOT_ASK_FOR', about);
    else if (about.paystackKobo === null) cannot(record, payment, 'AMOUNT_NOT_COMPARED');
    else if (about.paystackKobo > expectedKobo) { if (earlierAmountUnknown) cannot(record, payment, 'EARLIER_AMOUNT_NOT_ON_RECORD'); else find('HIGH', 'PAYSTACK_GAVE_BACK_MORE', about); }
  }
  return moneyCheckDone(report);
}

// ESCROW CHECK: Salog's own records against each other - what the ORDERS say about the money held
// for them, against what the sellers' LEDGERS say was paid out. An order's money leaves escrow one
// way only: to the seller (a ledger entry under the order's own id - releaseOrder() and the admin's
// dispute decision write it in the same transaction that marks the order RELEASED), or back to the
// buyer. So:
//   - an order still held (LOCKED / DISPUTED) must have no such entry - or its seller has been paid
//     already, and would be paid again when it is released;
//   - an order refunded, or being refunded, must have none either - or both sides have the money;
//   - an order RELEASED in the days asked about must have one, for exactly what the order's own
//     numbers give the seller (sellerPayoutNgn(), through orderMoneySplit());
//   - and each order's numbers must add up: goods + delivery + fee = its total.
// Held and being-refunded orders are all read, whenever they were made; released and refunded ones
// for the days asked about. What is held is also added up by class - to sellers, to GIG Logistics,
// Salog's own fee - the same way the "money owed" list does.
// What it does NOT do: ask Paystack anything, or say whether Salog has the money. Wallet balances
// against their own ledgers are part (C) of the reconciliation report above, not this.
// A GIG order released before 13 November 2026 was paid total - fee, delivery included (see
// sellerPayoutNgn()): a ledger entry for that amount on such an order is the rule of its day, and is
// counted (paidUnderOlderGigRule), not reported as a difference.
const GIG_RULE_SINCE_MS = Date.UTC(2026, 10, 13);
async function buildEscrowCheck({ fromMs, toMs }) {
  const report = { generatedAt: nowMs(), fromMs, toMs, findings: [], unverifiable: [], unverifiableCount: 0, errors: [],
    coverage: { truncated: [], held: 0, beingRefunded: 0, refunded: 0, released: 0, agreed: 0, paidUnderOlderGigRule: 0 },
    held: { totalKobo: 0, toSellersKobo: 0, toGigKobo: 0, salogFeeKobo: 0 } };
  const find = (severity, what, x) => report.findings.push(Object.assign({ severity, what }, x));
  const cannot = (id, why) => { report.unverifiableCount++; if (report.unverifiable.length < MONEY_CHECK_NAMED) report.unverifiable.push({ kind: 'order', id, why }); };
  const read = moneyCheckReader(report, fromMs, toMs);
  const orders = new Map();   // each order once, whichever list it came from
  const take = (docs, wanted) => docs.forEach((d) => { const o = d.data() || {}; if (wanted.includes(o.escrowStatus) && !orders.has(d.id)) orders.set(d.id, o); });
  take(await read.all('orders being held', db.collection('orders').where('escrowStatus', '==', 'LOCKED')), ['LOCKED']);
  take(await read.all('orders in dispute', db.collection('orders').where('escrowStatus', '==', 'DISPUTED')), ['DISPUTED']);
  take(await read.all('orders being refunded', db.collection('orders').where('escrowStatus', '==', 'REFUND_PENDING')), ['REFUND_PENDING']);
  take(await read.inDays('orders cancelled in these days', 'orders', 'cancelledAt'), ['REFUND_PENDING', 'REFUNDED']);
  take(await read.inDays('orders released in these days', 'orders', 'releasedAt'), ['RELEASED']);

  const checkOne = async ([id, o]) => {
    const es = o.escrowStatus, heldNow = es === 'LOCKED' || es === 'DISPUTED', split = orderMoneySplit(o);
    const about = { orderId: id, sellerId: o.sellerId || '', escrowStatus: es, totalKobo: split.totalKobo, sellerKobo: split.sellerKobo };
    report.coverage[heldNow ? 'held' : es === 'REFUND_PENDING' ? 'beingRefunded' : es === 'REFUNDED' ? 'refunded' : 'released']++;
    if (heldNow) { report.held.totalKobo += split.totalKobo; report.held.toSellersKobo += split.sellerKobo; report.held.toGigKobo += split.gigKobo; report.held.salogFeeKobo += split.feeKobo; }
    let agrees = true;
    if (!split.addsUp) { agrees = false; find('MEDIUM', 'ORDER_NUMBERS_DO_NOT_ADD_UP', about); }
    if (!okId(o.sellerId)) return cannot(id, 'NO_SELLER_ON_THE_ORDER');   // none, or not something that can name a wallet
    let entry;
    try { const s = await db.doc(`vendor_wallets/${o.sellerId}/ledger/${id}`).get(); entry = s.exists ? (s.data() || {}) : null; }
    catch (e) { report.errors.push({ stage: 'read a seller\'s ledger', orderId: id, message: e.message }); return; }
    // What the entry says was paid. One written before 22 November 2026 has only amountNgn.
    const paidKobo = !entry ? null : typeof entry.amountKobo === 'number' ? entry.amountKobo : typeof entry.amountNgn === 'number' ? Math.round(entry.amountNgn * 100) : null;
    if (es !== 'RELEASED') {
      if (entry) { agrees = false; find('HIGH', heldNow ? 'HELD_BUT_SELLER_ALREADY_PAID' : 'REFUNDED_AND_SELLER_PAID', Object.assign({ paidKobo }, about)); }
    } else if (!entry) { agrees = false; find('HIGH', 'RELEASED_BUT_NOT_IN_THE_LEDGER', about); }
    else if (paidKobo === null) return cannot(id, 'LEDGER_ENTRY_HAS_NO_AMOUNT');
    else if (paidKobo !== split.sellerKobo) {
      if (split.gig && paidKobo === split.totalKobo - split.feeKobo && (o.releasedAt || 0) < GIG_RULE_SINCE_MS) report.coverage.paidUnderOlderGigRule++;
      else { agrees = false; find('HIGH', 'SELLER_PAID_A_DIFFERENT_AMOUNT', Object.assign({ paidKobo }, about)); }
    }
    if (agrees) report.coverage.agreed++;
  };
  const all = [...orders];
  for (let i = 0; i < all.length; i += 50) await Promise.all(all.slice(i, i + 50).map(checkOne));   // fifty ledgers at a time
  return moneyCheckDone(report);
}

// The days a check is asked about: the last `daysByDefault` unless the request names its own (31 at most).
function moneyCheckDays(req, daysByDefault) {
  const body = req.body || {};
  const toMs = Number(body.toMs) || nowMs();
  const fromMs = Number(body.fromMs) || (toMs - daysByDefault * 24 * 3600_000);
  return fromMs < toMs && toMs - fromMs <= 31 * 24 * 3600_000 ? { fromMs, toMs } : null;
}
// adminAudit writes its usual line to admin_logs (who ran which check, and when); the checks
// themselves write nothing.
app.post('/api/admin/jobs/refund-check', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const days = moneyCheckDays(req, 30);
  if (!days) return fail(res, 400, 'bad range (max 31 days)');
  try { res.json({ ok: true, report: await buildRefundCheck(days) }); }
  catch (e) { console.error('refund-check', e.message); fail(res, 500, 'could not run the check'); }
});
app.post('/api/admin/jobs/escrow-check', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const days = moneyCheckDays(req, 30);
  if (!days) return fail(res, 400, 'bad range (max 31 days)');
  try { res.json({ ok: true, report: await buildEscrowCheck(days) }); }
  catch (e) { console.error('escrow-check', e.message); fail(res, 500, 'could not run the check'); }
});

// ---------------------------------------------------------------
// 9. ADMIN TOOLS: overview, reports, posts, users (ban), orders, logs
//    Every route needs the admin claim. Writes are written to admin_logs.
// ---------------------------------------------------------------
const adminReadLimit = rateLimit({ windowMs: 60_000, limit: 180, standardHeaders: true, legacyHeaders: false, keyGenerator: userKey, message: ADMIN_RATE_MSG });
const okId = (s) => typeof s === 'string' && /^[A-Za-z0-9_\-:.]{1,200}$/.test(s);
const countOf = async (q) => (await q.count().get()).data().count;
// firstMediaUrl/allMediaUrls/firstStoredDataPhoto/allStoredDataPhotos are defined earlier, next to
// the share-link page helpers that first needed them.
// Best single photo to represent a product in the admin page: its general photos first, then any ONE
// colour/variant's own photo. A seller who only ever added per-colour pictures (no general cover shot -
// see imageForVariant/v.images above) would otherwise have no thumbnail anywhere in admin at all.
function productThumb(p) {
  const general = firstMediaUrl(p && p.imageUrlsJson);
  if (general) return general;
  try {
    const v = parseVariants(p && p.variantsJson);
    if (v && v.images && typeof v.images === 'object') {
      for (const k of Object.keys(v.images)) { const u = v.images[k]; if (typeof u === 'string' && /^https?:\/\//i.test(u)) return u; }
    }
  } catch (_) {}
  return '';
}

// Fees & limits (editable from the admin page; no deploy, no app update)
app.get('/api/admin/settings', adminReadLimit, adminAuth, async (req, res) => {
  const snap = await db.doc('app_settings/fees').get();
  const d = snap.exists ? snap.data() : {};
  // adminOnly: the settings that have no value of the server's own (what Salog earns) - the page
  // shows no "default" for them. notSet: which of those are not saved yet, so the page can say, in so
  // many words, that checkout / withdrawals / blue-tick payments are stopped until they are.
  const settings = await getSettings(true);
  res.json({ settings, defaults: DEFAULT_SETTINGS, limits: SETTING_LIMITS, adminOnly: ADMIN_ONLY_SETTINGS, notSet: settingsNotSet(settings),
    updatedAt: d.updatedAt || null, updatedBy: d.updatedBy || null });
});

app.post('/api/admin/settings', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const body = req.body || {}, change = {}, cur = await getSettings(true);
  for (const k of SETTING_KEYS) {
    if (body[k] === undefined) continue;
    // The page sends every box on it. An empty box for a fee that has never been set means "still
    // not set" - it must not stop the other boxes from being saved, and it is never read as 0.
    if (ADMIN_ONLY_SETTINGS.includes(k) && cur[k] === null && (body[k] === '' || body[k] === null)) continue;
    const v = Number(body[k]), [lo, hi] = SETTING_LIMITS[k];
    if (body[k] === '' || body[k] === null || !Number.isFinite(v) || v < lo || v > hi)
      return fail(res, 400, k + ' must be a number between ' + lo + ' and ' + hi);
    change[k] = Math.round(v * 100) / 100;
  }
  if (!Object.keys(change).length) return fail(res, 400, 'nothing to change');
  const next = { ...cur, ...change };
  if (next.minPayoutNgn > next.maxPayoutNgn) return fail(res, 400, 'minimum withdrawal cannot be bigger than the maximum');
  if (next.minOrderNgn > next.maxOrderNgn) return fail(res, 400, 'minimum order cannot be bigger than the maximum order');
  // No updatedBy: app_settings/* is readable by anyone, and that field put an admin's own uid there.
  // Who changed what is in admin_logs (the next line), which only an admin can read. Security audit 2026-11-25.
  await db.doc('app_settings/fees').set({ ...change, updatedAt: nowMs(), updatedBy: FieldValue.delete() }, { merge: true });
  await db.collection('admin_logs').add({ uid: req.uid, method: 'SETTINGS', path: '/api/admin/settings', orderId: null, target: null,
    note: clip(JSON.stringify({ from: Object.fromEntries(Object.keys(change).map((k) => [k, cur[k]])), to: change }), 300), at: nowMs(), ip: req.ip || null });
  settingsCache.at = 0;
  res.json({ ok: true, settings: await getSettings(true) });
});

// Paystack PUBLIC key only (safe to show, used by the app to open the payment popup). The secret key is
// deliberately NOT handled here at all - it lives only in the Render environment variable
// PAYSTACK_SECRET_KEY and is never read from, returned by, or written through this admin route.
app.get('/api/admin/paystack-settings', adminReadLimit, adminAuth, async (req, res) => {
  const snap = await db.doc('app_settings/paystack').get();
  const d = snap.exists ? snap.data() : {};
  const savedPublic = d.publicKey || '';
  const effectivePublic = savedPublic || DEFAULT_PAYSTACK_PUBLIC_KEY;
  res.json({
    publicKey: savedPublic,
    effectivePublicKey: effectivePublic,
    mode: effectivePublic.startsWith('pk_test_') ? 'test' : 'live',
    updatedAt: d.updatedAt || null, updatedBy: d.updatedBy || null,
  });
});
app.post('/api/admin/paystack-settings', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const body = req.body || {};
  const publicKey = String(body.publicKey || '').trim();
  const change = {};
  if (publicKey) {
    if (!/^pk_(test|live)_\w{10,}$/.test(publicKey)) return fail(res, 400, 'public key must look like pk_test_... or pk_live_...');
    change.publicKey = publicKey;
  }
  if (!Object.keys(change).length) return fail(res, 400, 'nothing to change');
  await db.doc('app_settings/paystack').set({ ...change, updatedAt: nowMs(), updatedBy: FieldValue.delete() }, { merge: true });   // no updatedBy on a public document - see /api/admin/settings
  await db.collection('admin_logs').add({ uid: req.uid, method: 'PAYSTACK_KEYS', path: '/api/admin/paystack-settings', orderId: null, target: null,
    note: clip('changed: ' + Object.keys(change).join(', '), 300), at: nowMs(), ip: req.ip || null });
  paystackCache.at = 0;
  res.json({ ok: true });
});

// The app-download link (Play Store). Shown on shared product/page web pages to anyone who does not have Salog yet.
app.get('/api/admin/links', adminReadLimit, adminAuth, async (req, res) => {
  res.json({ links: await getLinks(true) });
});
app.post('/api/admin/links', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const raw = clip(req.body.playStoreUrl, 300);
  if (raw && !/^https:\/\/play\.google\.com\//i.test(raw)) return fail(res, 400, 'Rubuta ingantaccen link na Play Store (ya fara da https://play.google.com/)');
  await db.doc(linksDocPath).set({ playStoreUrl: raw, updatedAt: nowMs(), updatedBy: FieldValue.delete() }, { merge: true });   // no updatedBy on a public document - see /api/admin/settings (adminAudit records who did this)
  linksCache.at = 0;
  res.json({ ok: true, links: await getLinks(true) });
});

// App controls (app_settings/home_config): which tabs show, maintenance, banner, forced update, list sizes. Every phone follows live.
const CONTROL_BOOLS = ['nuna_kasuwa', 'nuna_videos', 'nuna_chat', 'nuna_profile', 'nuna_create_post', 'nuna_groups', 'maintenance_mode', 'uploads_paused', 'groups_creation_paused', 'pages_creation_paused', 'push_paused', 'products_creation_paused', 'new_signups_paused', 'strict_rate_limits', 'app_closed', 'chat_paused', 'comments_paused'];
const CONTROL_NUMS = { min_version_code: [0, 1_000_000], product_limit: [20, 500], group_feed_per_group: [1, 12], feed_page_size: [10, 50], groups_list_limit: [50, 400] };
const LEGACY_BOOL = { nuna_kasuwa: 'show_marketplace', nuna_videos: 'show_videos', nuna_chat: 'show_chat', nuna_profile: 'show_profile', nuna_create_post: 'show_create_post' };
// These three default to OFF (false) the first time they are ever read - same idea as maintenance_mode
// already had: a brand new Firestore field is absent on every install that predates it, and "absent"
// must mean "nothing is paused", never "everyone just lost a feature with no admin action behind it".
const CONTROL_DEFAULT_FALSE = new Set(['maintenance_mode', 'uploads_paused', 'groups_creation_paused', 'pages_creation_paused', 'push_paused', 'products_creation_paused', 'new_signups_paused', 'strict_rate_limits', 'app_closed', 'chat_paused', 'comments_paused']);
const readControls = (d) => {
  const out = {};
  for (const k of CONTROL_BOOLS) out[k] = typeof d[k] === 'boolean' ? d[k] : (LEGACY_BOOL[k] && typeof d[LEGACY_BOOL[k]] === 'boolean' ? d[LEGACY_BOOL[k]] : !CONTROL_DEFAULT_FALSE.has(k));
  const CONTROL_DEFAULTS = { min_version_code: 0, product_limit: 300, group_feed_per_group: 6, feed_page_size: 15, groups_list_limit: 150 };
  for (const k in CONTROL_NUMS) { const v = Number(d[k]); out[k] = Number.isFinite(v) ? Math.min(Math.max(Math.round(v), CONTROL_NUMS[k][0]), CONTROL_NUMS[k][1]) : CONTROL_DEFAULTS[k]; }
  out.banner_text = typeof d.banner_text === 'string' ? d.banner_text : '';
  out.update_url = typeof d.update_url === 'string' ? d.update_url : '';
  out.update_message = typeof d.update_message === 'string' ? d.update_message : '';
  out.closed_message = typeof d.closed_message === 'string' ? d.closed_message : '';
  out.blocked_ips_text = typeof d.blocked_ips_text === 'string' ? d.blocked_ips_text : '';
  return out;
};
// The blocked-IP list is the one app control that is NOT for the phones: app_settings/home_config
// is readable by anyone at all (every phone follows it live, signed in or not), so keeping the list
// there published it - which addresses Salog has blocked, each of them somebody's own IP address -
// to the whole internet, and told anyone blocked exactly which address to stop using. It lives in
// admin_private/app_controls instead, which firestore.rules gives no client any access to (the final
// "deny everything else" rule); only this server reads or writes it. The copy on the public document
// is still honoured until the startup clean-up (migratePrivateAdminDataOnce, bottom of this file)
// has moved it, so the block list is never empty in between. Security audit 2026-11-25.
const privateControlsRef = () => db.doc('admin_private/app_controls');
// The list as it stands right now: the private copy when there is one, else the old public one.
const blockedIpsTextOf = (privSnap, pub) => {
  const priv = privSnap && privSnap.exists ? (privSnap.data() || {}) : null;
  const v = priv && typeof priv.blocked_ips_text === 'string' ? priv.blocked_ips_text : (pub || {}).blocked_ips_text;
  return typeof v === 'string' ? v : '';
};
app.get('/api/admin/app-controls', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const [pubSnap, privSnap] = await Promise.all([db.doc('app_settings/home_config').get(), privateControlsRef().get()]);
    const d = pubSnap.data() || {};
    res.json({ controls: readControls({ ...d, blocked_ips_text: blockedIpsTextOf(privSnap, d) }), limits: CONTROL_NUMS, updatedAt: d.updatedAt || null });
  } catch (e) { console.error('app-controls', e.message); fail(res, 500, 'failed'); }
});
app.post('/api/admin/app-controls', adminLimit, adminAuth, adminAudit, async (req, res) => {
  try {
    const body = req.body || {}, change = {};
    for (const k of CONTROL_BOOLS) if (body[k] !== undefined) { if (typeof body[k] !== 'boolean') return fail(res, 400, k + ' must be on or off'); change[k] = body[k]; }
    for (const k in CONTROL_NUMS) if (body[k] !== undefined) {
      const v = Number(body[k]), [lo, hi] = CONTROL_NUMS[k];
      if (body[k] === '' || body[k] === null || !Number.isFinite(v) || v < lo || v > hi) return fail(res, 400, k + ' must be a number between ' + lo + ' and ' + hi);
      change[k] = Math.round(v);
    }
    if (body.banner_text !== undefined) change.banner_text = clip(body.banner_text, 200);
    if (body.update_message !== undefined) change.update_message = clip(body.update_message, 300);
    if (body.closed_message !== undefined) change.closed_message = clip(body.closed_message, 300);
    if (body.update_url !== undefined) {
      const u = clip(body.update_url, 300);
      if (u && !u.startsWith('https://')) return fail(res, 400, 'update link must start with https://');
      change.update_url = u;
    }
    if (body.blocked_ips_text !== undefined) change.blocked_ips_text = clip(body.blocked_ips_text, 4000);
    if (!Object.keys(change).length) return fail(res, 400, 'nothing to change');
    const ref = db.doc('app_settings/home_config');
    const [pubBefore, privBefore] = await Promise.all([ref.get(), privateControlsRef().get()]);
    const cur = readControls({ ...(pubBefore.data() || {}), blocked_ips_text: blockedIpsTextOf(privBefore, pubBefore.data()) });
    // What goes on the PUBLIC document: everything except the blocked-IP list (see privateControlsRef
    // above) - and never who changed it. That used to be written here as updatedBy, an admin's own
    // uid on a document anyone can read; admin_logs (below, admin-only) already records who did what.
    const pubChange = { ...change };
    delete pubChange.blocked_ips_text;
    if (change.blocked_ips_text !== undefined) await privateControlsRef().set({ blocked_ips_text: change.blocked_ips_text, updatedAt: nowMs() }, { merge: true });
    await ref.set({ ...pubChange, updatedAt: nowMs(), updatedBy: FieldValue.delete(),
      ...(change.blocked_ips_text !== undefined ? { blocked_ips_text: FieldValue.delete() } : {}) }, { merge: true });
    await db.collection('admin_logs').add({ uid: req.uid, method: 'APP_CONTROLS', path: '/api/admin/app-controls', orderId: null, target: null,
      note: clip(JSON.stringify({ from: Object.fromEntries(Object.keys(change).map((k) => [k, cur[k]])), to: change }), 300), at: nowMs(), ip: req.ip || null });
    if (change.app_closed !== undefined || change.closed_message !== undefined) appClosedCache.at = 0;   // the next request re-reads
    if (change.comments_paused !== undefined) commentsPausedCache.at = 0;
    if (change.maintenance_mode !== undefined) maintCache.at = 0;   // next checkout/payout call re-reads instead of trusting the 15s-old cache
    if (change.uploads_paused !== undefined) uploadsCache.at = 0;   // next upload-url call re-reads instead of trusting the 15s-old cache
    if (change.pages_creation_paused !== undefined) pagesCreationCache.at = 0;   // next page-create call re-reads instead of trusting the 15s-old cache
    if (change.push_paused !== undefined) pushPausedCache.at = 0;   // next notification re-reads instead of trusting the 15s-old cache
    if (change.new_signups_paused !== undefined) newSignupsPausedCache.at = 0;   // next signup re-reads instead of trusting the 15s-old cache
    if (change.strict_rate_limits !== undefined) strictLimitsCache.at = 0;   // next request re-reads instead of trusting the 15s-old cache
    if (change.blocked_ips_text !== undefined) blockedIpsCache.at = 0;   // next request re-reads instead of trusting the 15s-old cache
    const [pubAfter, privAfter] = await Promise.all([ref.get(), privateControlsRef().get()]);
    res.json({ ok: true, controls: readControls({ ...(pubAfter.data() || {}), blocked_ips_text: blockedIpsTextOf(privAfter, pubAfter.data()) }) });
  } catch (e) { console.error('app-controls save', e.message); fail(res, 500, 'failed'); }
});

// The whole app closed (app_closed, with closed_message): see auth() above. Read at most every 15 seconds.
const OPEN_WHILE_CLOSED = new Set(['/api/account/delete', '/api/push/unregister', '/api/orders/checkout-status']);
let appClosedCache = { at: 0, v: false, msg: '' };
async function readAppClosed() {
  if (Date.now() - appClosedCache.at < 15_000) return appClosedCache;
  try {
    const d = (await db.doc('app_settings/home_config').get()).data() || {};
    appClosedCache = { at: Date.now(), v: d.app_closed === true, msg: typeof d.closed_message === 'string' ? d.closed_message : '' };
  } catch (e) { console.warn('app-closed check failed, using last known value:', e.message); appClosedCache.at = Date.now() - 10_000; }
  return appClosedCache;
}
const isAppClosed = async () => (await readAppClosed()).v;
// New comments paused (comments_paused): only new comments are refused; reading, liking and deleting carry on.
let commentsPausedCache = { at: 0, v: false };
async function isCommentsPaused() {
  if (Date.now() - commentsPausedCache.at < 15_000) return commentsPausedCache.v;
  try {
    const d = (await db.doc('app_settings/home_config').get()).data() || {};
    commentsPausedCache = { at: Date.now(), v: d.comments_paused === true };
  } catch (e) { console.warn('comments-paused check failed, using last known value:', e.message); commentsPausedCache.at = Date.now() - 10_000; }
  return commentsPausedCache.v;
}
async function blockDuringCommentsPaused(req, res, next) {
  if (await isCommentsPaused()) return fail(res, 503, 'Comments are briefly paused. Please try again later.');
  next();
}
const appClosedMessage = async () => (await readAppClosed()).msg;

// maintenance_mode used to only show a banner in the app - the server itself never actually
// stopped anything, so turning it on did not stop new money from moving. This makes it a real
// switch for the four places new money starts moving (two checkout paths, one payout path, and
// verification/blue-tick payments); everything else (browsing, admin, messaging, reading) stays up
// on purpose - the point is an emergency brake on NEW transactions, not taking the whole app down.
let maintCache = { at: 0, v: false };
async function isMaintenanceMode() {
  if (Date.now() - maintCache.at < 15_000) return maintCache.v;
  try {
    const d = (await db.doc('app_settings/home_config').get()).data() || {};
    maintCache = { at: Date.now(), v: d.maintenance_mode === true };
  } catch (e) { console.warn('maintenance check failed, using last known value:', e.message); maintCache.at = Date.now() - 10_000; }
  return maintCache.v;
}
async function blockDuringMaintenance(req, res, next) {
  if (await isMaintenanceMode()) return fail(res, 503, 'Salog is briefly paused for maintenance. Please try again in a few minutes.');
  next();
}

// Emergency brake on new uploads (photo/video/voice), separate from maintenance_mode: an abuse wave
// or a content/legal concern is not the same kind of emergency as a money bug, and pausing uploads
// should not also stop checkout, nor should stopping checkout also stop uploads. Only NEW upload
// addresses are refused; anything already uploaded, and the rest of the app, keeps working.
let uploadsCache = { at: 0, v: false };
async function isUploadsPaused() {
  if (Date.now() - uploadsCache.at < 15_000) return uploadsCache.v;
  try {
    const d = (await db.doc('app_settings/home_config').get()).data() || {};
    uploadsCache = { at: Date.now(), v: d.uploads_paused === true };
  } catch (e) { console.warn('uploads-paused check failed, using last known value:', e.message); uploadsCache.at = Date.now() - 10_000; }
  return uploadsCache.v;
}
async function blockDuringUploadsPaused(req, res, next) {
  if (await isUploadsPaused()) return fail(res, 503, 'Uploads are briefly paused. Please try again in a few minutes.');
  next();
}

// Emergency brake on new Pages, mirroring groups_creation_paused above: Pages and Groups share one
// UI section (nuna_groups), but only new GROUPS had a pause lever until now - new Pages had none.
// Only new Page creation is refused; existing Pages (posting, team, chat, products) keep working.
let pagesCreationCache = { at: 0, v: false };
async function isPagesCreationPaused() {
  if (Date.now() - pagesCreationCache.at < 15_000) return pagesCreationCache.v;
  try {
    const d = (await db.doc('app_settings/home_config').get()).data() || {};
    pagesCreationCache = { at: Date.now(), v: d.pages_creation_paused === true };
  } catch (e) { console.warn('pages-creation-paused check failed, using last known value:', e.message); pagesCreationCache.at = Date.now() - 10_000; }
  return pagesCreationCache.v;
}
async function blockDuringPagesCreationPaused(req, res, next) {
  if (await isPagesCreationPaused()) return fail(res, 503, 'Creating a new Page is briefly paused. Please try again in a few minutes.');
  next();
}

// Emergency brake on push notifications: if FCM misbehaves, a bad payload is spamming devices, or
// push costs spike, this stops every outgoing notification (order updates, chat, social) without a
// deploy. Checked once inside notifyUser() below, so every call site is covered automatically.
// Orders, chat and posts themselves keep working - people just stop being pinged about it.
let pushPausedCache = { at: 0, v: false };
async function isPushPaused() {
  if (Date.now() - pushPausedCache.at < 15_000) return pushPausedCache.v;
  try {
    const d = (await db.doc('app_settings/home_config').get()).data() || {};
    pushPausedCache = { at: Date.now(), v: d.push_paused === true };
  } catch (e) { console.warn('push-paused check failed, using last known value:', e.message); pushPausedCache.at = Date.now() - 10_000; }
  return pushPausedCache.v;
}

// Emergency brake on new accounts. This is the ONLY place that actually matters for it: the Firebase
// Auth account itself is created right here (see /api/auth/signup below), via the Admin SDK, before
// anything is written to Firestore - so this check runs before any phone, old build or new, can get an
// account at all. The matching firestore.rules newSignupsPaused() still guards users/{uid} directly as
// a second layer, but that alone was never enough: the real account already existed by the time that
// rule could run, so pausing used to stop the PROFILE being saved without stopping the SIGNUP itself.
let newSignupsPausedCache = { at: 0, v: false };
async function isNewSignupsPaused() {
  if (Date.now() - newSignupsPausedCache.at < 15_000) return newSignupsPausedCache.v;
  try {
    const d = (await db.doc('app_settings/home_config').get()).data() || {};
    newSignupsPausedCache = { at: Date.now(), v: d.new_signups_paused === true };
  } catch (e) { console.warn('new-signups-paused check failed, using last known value:', e.message); newSignupsPausedCache.at = Date.now() - 10_000; }
  return newSignupsPausedCache.v;
}

// Emergency brake for an abuse wave: roughly halves every per-minute limit below marked with
// dynLimit(), with one switch, instead of waiting for a deploy to lower them one at a time. The
// three admin-panel limiters (adminLimit, bulkAdminLimit, adminReadLimit) deliberately do NOT use
// this - an admin must be able to keep using the panel at full speed during the very incident this
// is for. express-rate-limit accepts a plain function for `limit` and calls it on every request, so
// that function just reads the cache synchronously; refreshing it is fire-and-forget in the
// background, the same 15s-cache idea as every other brake above, so rate-limiting itself never
// waits on Firestore.
let strictLimitsCache = { at: 0, v: false };
async function isStrictLimits() {
  if (Date.now() - strictLimitsCache.at < 15_000) return strictLimitsCache.v;
  try {
    const d = (await db.doc('app_settings/home_config').get()).data() || {};
    strictLimitsCache = { at: Date.now(), v: d.strict_rate_limits === true };
  } catch (e) { console.warn('strict-rate-limits check failed, using last known value:', e.message); strictLimitsCache.at = Date.now() - 10_000; }
  return strictLimitsCache.v;
}
function dynLimit(base) {
  const half = Math.max(1, Math.ceil(base / 2));
  return () => { isStrictLimits().catch(() => {}); return strictLimitsCache.v ? half : base; };
}

// Admin-managed IP blocklist, wired in right after `trust proxy` above so a known-bad address is
// refused before the wide rate limiter or any route even runs. Exact match only (no CIDR) - the
// admin pastes one address per line or comma-separated; a typo or a stray word just never matches
// anything, so a mistake here can never block everyone the way a bad CIDR mask could.
let blockedIpsCache = { at: 0, v: new Set() };
async function refreshBlockedIps() {
  if (Date.now() - blockedIpsCache.at < 15_000) return;
  try {
    // admin_private/app_controls is where the list lives (see privateControlsRef); the old copy on
    // the public document only counts until the startup clean-up has moved it across.
    const [privSnap, pubSnap] = await Promise.all([privateControlsRef().get(), db.doc('app_settings/home_config').get()]);
    const text = blockedIpsTextOf(privSnap, pubSnap.data() || {});
    blockedIpsCache = { at: Date.now(), v: new Set(text.split(/[\n,]/).map((s) => s.trim()).filter(Boolean)) };
  } catch (e) { console.warn('blocked-ips check failed, using last known list:', e.message); blockedIpsCache.at = Date.now() - 10_000; }
}
async function blockBlockedIps(req, res, next) {
  await refreshBlockedIps();   // near-free when the 15s cache is fresh (the common case); this guards EVERY request, so unlike dynLimit above it waits rather than risk a blocked address slipping through on a cold cache
  if (blockedIpsCache.v.has(req.ip)) return fail(res, 403, 'blocked');
  next();
}

// Admin: one click proves R2 works end to end (upload a tiny file, read it from the public address, delete it).
app.get('/api/admin/r2-check', adminLimit, adminAuth, async (req, res) => {
  const steps = [];
  const step = (name, ok, info) => { steps.push({ name, ok, info: info || '' }); return ok; };
  try {
    const cfg = r2Config();
    if (!step('R2 settings found on the server', !!cfg, cfg ? '' : 'One of R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET, R2_PUBLIC_URL is missing or wrong')) return res.json({ ok: false, steps });
    const key = `selftest/ping-${nowMs()}.txt`, body = 'salog-r2-ok';
    const put = await fetch(presign(cfg, { method: 'PUT', key, expires: 60, headers: { 'content-type': 'text/plain', 'content-length': String(body.length) } }),
      { method: 'PUT', headers: { 'content-type': 'text/plain' }, body });
    if (!step('Upload to R2', put.ok, put.ok ? '' : 'HTTP ' + put.status + ' ' + (await put.text()).slice(0, 200))) return res.json({ ok: false, steps });
    const get = await fetch(`${cfg.publicUrl}/${key}`);
    const txt = get.ok ? await get.text() : '';
    step('Read from the public address', get.ok && txt === body, get.ok ? '' : 'HTTP ' + get.status + ' (is the Public Development URL enabled?)');
    const del = await fetch(presign(cfg, { method: 'DELETE', key, expires: 60 }), { method: 'DELETE' });
    step('Delete from R2', del.ok || del.status === 404, del.ok ? '' : 'HTTP ' + del.status);
    res.json({ ok: steps.every((s) => s.ok), steps });
  } catch (e) { step('Unexpected error', false, String(e.message).slice(0, 200)); res.json({ ok: false, steps }); }
});

// Admin: one click confirms the secret key on Render actually works (read-only - just asks Paystack
// for the account balance, never changes anything there). Same steps/step() shape as r2-check above
// so the admin panel can render both with the same code.
app.get('/api/admin/paystack-check', adminLimit, adminAuth, async (req, res) => {
  const steps = [];
  const step = (name, ok, info) => { steps.push({ name, ok, info: info || '' }); return ok; };
  try {
    const { secretKey } = await getPaystackKeys();
    if (!step('Secret key is set on Render', !!secretKey, secretKey ? '' : 'PAYSTACK_SECRET_KEY is missing')) return res.json({ ok: false, steps });
    const r = await paystack('GET', '/balance');
    if (!step('Reach Paystack with that key', r.ok, r.ok ? '' : (r.networkError ? 'Could not reach Paystack' : 'HTTP ' + r.httpStatus + ' ' + ((r.json && r.json.message) || '')))) return res.json({ ok: false, steps });
    const bal = Array.isArray(r.json.data) ? r.json.data.find((b) => b.currency === 'NGN') : null;
    step('Account balance', true, bal ? naira0(bal.balance / 100) + ' available' : 'connected, balance not shown');
    res.json({ ok: steps.every((s) => s.ok), steps });
  } catch (e) { step('Unexpected error', false, String(e.message).slice(0, 200)); res.json({ ok: false, steps }); }
});

// Admin: one click confirms GIGL's email/password on Render actually work (read-only - logs in
// and fetches the Nigeria station list, creates no real shipment). Same steps/step() shape as
// r2-check and paystack-check above so the admin panel can render all three with the same code.
app.get('/api/admin/gigl-check', adminLimit, adminAuth, async (req, res) => {
  const steps = [];
  const step = (name, ok, info) => { steps.push({ name, ok, info: info || '' }); return ok; };
  try {
    const cfg = gigl.giglConfig();
    if (!step('GIGL settings found on Render', !!cfg, cfg ? '' : 'One of GIGL_BASE_URL, GIGL_LOGIN_EMAIL, GIGL_LOGIN_PASSWORD is missing')) return res.json({ ok: false, steps });
    const token = await gigl.getGiglToken(true);
    if (!token) {
      const err = gigl.giglLastLoginError();
      step('Log in to GIGL', false, err ? `HTTP ${err.httpStatus} - ${err.message}` : 'Could not get an access token');
      return res.json({ ok: false, steps });
    }
    step('Log in to GIGL', true, '');
    const r = await gigl.giglGetStations(true);
    if (r.ok && Array.isArray(r.data) && r.data.length) {
      // Shows one real station's exact field names (and values - not sensitive, it's GIGL's own
      // public branch list) so normalizeStation()'s guessed field names can be checked against
      // the truth, the same way the login field name had to be. The "Fields:" list (just key
      // names, so it stays short enough to survive a phone screenshot) is also how we are
      // checking whether GIGL already hands us a per-station Latitude/Longitude to use for the
      // price quote's required *Location fields below, before falling back to a hardcoded table.
      step('Fetch the Nigeria station list', true,
        `${r.data.length} stations. Fields: ${Object.keys(r.data[0]).join(', ')}. Sample: ${JSON.stringify(r.data[0]).slice(0, 400)}`);
    } else if (r.ok) {
      // r.ok with no usable list only happens when GIGL genuinely returned zero stations -
      // giglGetStations() itself now fails (r.ok=false, with a shape-diagnosing message) whenever
      // it merely could not find the array, so this branch is no longer the "wrong path" case.
      step('Fetch the Nigeria station list', false, 'connected, but GIGL returned zero stations');
    } else {
      step('Fetch the Nigeria station list', false, r.message || ('HTTP ' + r.httpStatus));
    }
    // Live, NON-BINDING price quote between the first two stations on the list (never creates a
    // real shipment - see giglQuoteDeliveryPrice's own comment). Only attempted when the station
    // list above actually came back with at least two entries - otherwise there is nothing to
    // quote between. This is the only way to find out whether /price/v3's real response shape
    // matches any of the guesses in extractQuotedPrice BEFORE a real buyer's checkout depends on it
    // - the exact same reasoning that caught the station-list shape mismatch earlier.
    // Default: everything that could still have failed by this point (station list fetch) is
    // already reflected in `steps`, so this is correct even if we never enter the block below
    // (fewer than 2 stations) - that block only ever narrows coreOk further, never widens it.
    let coreOk = steps.every((s) => s.ok);
    if (r.ok && Array.isArray(r.data) && r.data.length >= 2) {
      const stationA = gigl.normalizeStation(r.data[0]);
      const stationB = gigl.normalizeStation(r.data[1]);
      if (stationA.id && stationB.id) {
        const q = await gigl.giglQuoteDeliveryPrice({
          senderStationId: stationA.id, receiverStationId: stationB.id,
          // GIGL requires a text *Address fallback whenever *Location is 0/0 (see
          // giglQuoteDeliveryPrice's comment, round 8) - the station's own name/state is the
          // only address Salog has for a GIGL branch.
          senderAddress: `${stationA.name}, ${stationA.stateName}, Nigeria`,
          receiverAddress: `${stationB.name}, ${stationB.stateName}, Nigeria`,
          weightKg: 1, valueNgn: 5000, description: 'Admin connection check - not a real order',
        });
        if (q.ok) {
          step('Get a live price quote', true, `${stationA.name} -> ${stationB.name}, 1kg: ₦${q.priceNgn.toLocaleString('en-NG')}`);
        } else {
          step('Get a live price quote', false, q.message);
        }
        // Re-captured HERE (after the real price-quote step, before the exploratory block below)
        // so a validator error from one of those deliberately-exploratory calls never flips the
        // overall pass/fail - see that block's own comment.
        coreOk = steps.every((s) => s.ok);

        // ---- One-time exploration, requested by the seller: can a buyer/seller each choose
        // "come get it from me / bring it to me" (home) instead of always a branch? Everything
        // above only ever uses PickUpOptions.SERVICE_CENTRE at both ends, because that's all the
        // real checkout flow has needed so far. These three calls are NOT used by any real
        // checkout path - purely diagnostic, to see what GIGL's own /price/v3 actually accepts
        // and requires for GIGL_PICKUP_OPTIONS.HOME_DELIVERY, and whether that field governs the
        // WHOLE shipment or can be mixed with a real StationId on the other leg. They are kept
        // OUT of the overall ok/pass-fail above (coreOk was captured before this block) because a
        // validator error here is expected, informative discovery - not a sign the real
        // integration above is broken. Uses a fixed, obviously-fake Lagos point/address as a
        // stand-in "home" location - GIGL didn't sanity-check the 0/0 placeholder earlier either,
        // so a plausible-but-fake point should be enough to see what a home leg actually demands.
        const FAKE_HOME_LOCATION = { Latitude: 6.5244, Longitude: 3.3792 }; // Ikeja, Lagos - a stand-in test point only
        const FAKE_HOME_ADDRESS = '12 Test Close, Ikeja, Lagos, Nigeria (diagnostic only, not a real order)';
        const baseItem = {
          Weight: 1, Value: 5000, ItemName: 'Admin connection check', Description: 'Admin connection check - not a real order',
          Quantity: 1, ShipmentType: gigl.GIGL_SHIPMENT_TYPE.REGULAR, IsVolumetric: false,
        };
        const tryModeQuote = async (label, payload) => {
          const result = await gigl.giglPriceQuote(payload);
          if (result.ok) {
            step(label, true, `Response: ${JSON.stringify(result.data ?? result.raw).slice(0, 400)}`);
          } else {
            step(label, false, result.message || ('HTTP ' + result.httpStatus));
          }
        };
        await tryModeQuote('Pickup/delivery mode test 1: home-to-home (HOME_DELIVERY)', {
          SenderLocation: FAKE_HOME_LOCATION, ReceiverLocation: FAKE_HOME_LOCATION,
          SenderAddress: FAKE_HOME_ADDRESS, ReceiverAddress: FAKE_HOME_ADDRESS,
          VehicleType: gigl.GIGL_VEHICLE_TYPE.BIKE, PickUpOptions: gigl.GIGL_PICKUP_OPTIONS.HOME_DELIVERY,
          ShipmentItems: [baseItem],
        });
        await tryModeQuote('Pickup/delivery mode test 2: seller branch -> buyer home (HOME_DELIVERY)', {
          SenderStationId: stationA.id, SenderLocation: { Latitude: 0, Longitude: 0 }, SenderAddress: `${stationA.name}, ${stationA.stateName}, Nigeria`,
          ReceiverLocation: FAKE_HOME_LOCATION, ReceiverAddress: FAKE_HOME_ADDRESS,
          VehicleType: gigl.GIGL_VEHICLE_TYPE.BIKE, PickUpOptions: gigl.GIGL_PICKUP_OPTIONS.HOME_DELIVERY,
          ShipmentItems: [baseItem],
        });
        await tryModeQuote('Pickup/delivery mode test 3: seller branch -> buyer home (SERVICE_CENTRE, same flag as today)', {
          SenderStationId: stationA.id, SenderLocation: { Latitude: 0, Longitude: 0 }, SenderAddress: `${stationA.name}, ${stationA.stateName}, Nigeria`,
          ReceiverLocation: FAKE_HOME_LOCATION, ReceiverAddress: FAKE_HOME_ADDRESS,
          VehicleType: gigl.GIGL_VEHICLE_TYPE.BIKE, PickUpOptions: gigl.GIGL_PICKUP_OPTIONS.SERVICE_CENTRE,
          ShipmentItems: [baseItem],
        });

        // ---- Test 4, added once the above proved GIGL itself accepts a stationless home leg:
        // giglQuoteDeliveryPrice() (the actual wrapper quoteGiglDelivery() and so the real checkout
        // path calls - NOT the raw giglPriceQuote bypass tests 1-3 used) was then extended to accept
        // a missing station id on either side and to choose HOME_DELIVERY/SERVICE_CENTRE itself
        // instead of always hardcoding SERVICE_CENTRE. This call exercises THAT function directly,
        // the same way a seller in the new "HOME" pickup mode will exercise it for real, to confirm
        // its own null-handling and PickUpOptions choice still produce a real, accepted GIGL quote
        // end-to-end - not just the hand-built payloads above. senderStationId is left out on
        // purpose (home) with receiverStationId a real branch (mirrors test 2/3's physical setup,
        // just through the production function instead of a hand-built payload).
        const wrapperQ = await gigl.giglQuoteDeliveryPrice({
          senderStationId: null, receiverStationId: stationA.id,
          senderLocation: FAKE_HOME_LOCATION, senderAddress: FAKE_HOME_ADDRESS,
          receiverAddress: `${stationA.name}, ${stationA.stateName}, Nigeria`,
          weightKg: 1, valueNgn: 5000, description: 'Admin connection check - not a real order',
        });
        if (wrapperQ.ok) {
          step('Pickup/delivery mode test 4: through the real wrapper function (home -> branch, station id omitted)', true,
            `₦${wrapperQ.priceNgn.toLocaleString('en-NG')}, PickUpOptions=${wrapperQ.pickUpOptions} (0=HOME_DELIVERY, 1=SERVICE_CENTRE)`);
        } else {
          step('Pickup/delivery mode test 4: through the real wrapper function (home -> branch, station id omitted)', false, wrapperQ.message);
        }
      }
    }

    // One more read-only exploration, same spirit as the pickup-mode tests above - needs no
    // station data, so it runs regardless of how the station-list/price-quote steps above went.
    // Does GIGL's "package types" catalog (Get Shipment Package Types) return an ARRAY of
    // standard box sizes - as "catalog of ... types", plural, suggests - or only the single
    // Small-Box object their own docs example shows? Not used by any real checkout/shipping path
    // yet - Salog still sends a plain seller-entered weight with IsVolumetric:false, which already
    // works correctly end to end (see the real completed order, waybill 1349115529), so this is
    // purely informational - a step towards a nicer "pick your box size" seller UX later, not a
    // fix for anything broken today. Kept OUT of coreOk (already captured above), same reason as
    // the pickup-mode block: a surprise here is useful information, not a sign the real
    // integration above is broken.
    const pkgTypes = await gigl.giglRequest('GET', '/shipmentPackage/get');
    if (pkgTypes.ok) {
      step('Explore: Get Shipment Package Types catalog shape', true, `top-level: ${JSON.stringify(pkgTypes.raw).slice(0, 400)}`);
    } else {
      step('Explore: Get Shipment Package Types catalog shape', false, pkgTypes.message || ('HTTP ' + pkgTypes.httpStatus));
    }
    res.json({ ok: coreOk, steps });
  } catch (e) { step('Unexpected error', false, String(e.message).slice(0, 200)); res.json({ ok: false, steps }); }
});

// Admin-only: cancel a real GIGL shipment by its waybill number alone. A booked GIGL shipment has
// no self-service "undo" anywhere else in Salog (see /api/orders/:id/ship's own comment: a
// problem after shipping goes through /dispute, never a plain cancel) - until now the only way to
// stop a mistaken or unwanted real shipment was to contact GIGL support directly. Deliberately
// does NOT look up or touch any Salog order here - if the matching order (if one even still has
// the right waybill on file - see the GIGL capture-shipment bug this was fixed alongside)
// also needs cancelling, refunding or disputing, that still goes through the existing, carefully
// state-guarded order flows above; this endpoint only ever talks to GIGL.
app.post('/api/admin/gigl/cancel-shipment', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const waybill = clip(req.body.waybill, 40);
  if (!waybill) return fail(res, 400, 'Waybill is required.');
  const note = clip(req.body.note, 300);
  try {
    const r = await gigl.giglCancelShipment(waybill, note);
    if (!r.ok) return fail(res, 502, r.message || 'GIG Logistics could not cancel this shipment.');
    res.json({ ok: true, message: r.message, returnWaybill: r.returnWaybill || null });
  } catch (e) { fail(res, 500, String(e.message || e).slice(0, 200)); }
});

// Admin-only, read-only: delivery evidence for one waybill - used by both the dispute-detail
// page (real GIGL evidence, not just the buyer's and seller's own word, before an admin decides
// to pay the seller or refund the buyer) and the plain Orders page (so admin can sanity-check
// delivery on any GIGL-shipped order, disputed or not).
//
// Tries giglGetProofOfDelivery() (signature photo + POD document) first, since that is the
// strongest evidence when it exists. Falls back to giglGetPreshipmentDetails() - a different
// GIGL endpoint that reports GIGL's own delivered/cancelled status without needing a real
// signature - whenever proofOfDelivery has nothing usable. That fallback was confirmed
// necessary live on 2026-11-13: a real, successfully-shipped STAGING order's proofOfDelivery
// call came back a bare HTTP 404 (no JSON body, not even documented by GIGL as a possible
// response for this endpoint) - almost certainly because a real signature needs an actual
// courier's handheld scanner at the doorstep, which a staging/test shipment never goes through.
// Responds {ok, pod, preshipment} - either can be null when that source had nothing; only fails
// the whole request when NEITHER source returned anything usable.
app.get('/api/admin/gigl/proof-of-delivery', adminLimit, adminAuth, async (req, res) => {
  const waybill = clip(req.query.waybill, 40);
  if (!waybill) return fail(res, 400, 'Waybill is required.');
  try {
    const r = await gigl.giglGetProofOfDelivery(waybill);
    const f = (r.ok && r.found && r.found[0]) || null;
    const pod = f ? { delivered: !!f.delivered, signatureImageUrl: f.signatureImageUrl || null, proofOfDeliveryUrl: f.proofOfDeliveryUrl || null } : null;
    // Only spend a second GIGL call when the first didn't already give us the strongest evidence
    // (a real signature/POD on file) - a fully-confirmed real delivery never pays for, or
    // depends on, a second round-trip.
    let preshipment = null;
    if (!(pod && pod.delivered)) {
      const p = await gigl.giglGetPreshipmentDetails(waybill);
      if (p.ok && p.found) {
        preshipment = { delivered: p.delivered, cancelled: p.cancelled, statusText: p.statusText, waybillImageUrl: p.waybillImageUrl };
      }
    }
    if (!pod && !preshipment) return fail(res, 502, r.message || 'Could not reach GIG Logistics.');
    res.json({ ok: true, pod, preshipment });
  } catch (e) { fail(res, 500, String(e.message || e).slice(0, 200)); }
});

// App-facing: GIGL's Nigeria station list, normalized to a stable {id, name, stateId, stateName}
// shape (see gigl.normalizeStation) so the app never depends on GIGL's own field names directly.
// Any signed-in user can call this - nothing in it is sensitive, it's GIGL's own public branch
// list - used by the seller's "pick your pickup branch" setting and the buyer's delivery-branch
// picker at checkout.
app.get('/api/gigl/stations', feedLimit, auth, async (req, res) => {
  const r = await gigl.giglGetStations();
  if (!r.ok || !Array.isArray(r.data)) return fail(res, 502, 'Could not reach GIG Logistics right now');
  const stations = r.data.map(gigl.normalizeStation).filter((s) => s.id && s.name);
  res.json({ stations });
});

// Read-only catalog of GIGL's standard box/package sizes (description + length/height/width in cm,
// weight in kg). Nothing in the app calls this yet - it exists so a future "pick a standard box
// size" seller control has real data to show, as an OPTIONAL alternative sitting alongside
// today's plain-weight entry, never replacing it. Side-effect-free: just a catalog lookup.
app.get('/api/gigl/package-types', feedLimit, auth, async (req, res) => {
  const r = await gigl.giglGetPackageTypes();
  if (!r.ok) return fail(res, 502, r.message || 'Could not reach GIG Logistics right now');
  res.json({ types: r.types });
});

// Read-only PREVIEW of the GIGL delivery price for ONE product, shown to the buyer right after
// they pick their delivery branch, BEFORE they commit to paying - uses the exact same
// quoteGiglDelivery() helper /api/orders/initialize calls moments later when they actually pay, so
// what the buyer sees here should normally match what they're charged. It can still differ if
// GIGL's own live price moves between this call and the real one - the existing "price has
// changed, please confirm again" check at checkout time is still the final authority; this is
// purely a preview. Creates nothing - no pending_checkouts doc, no other side effects.
app.post('/api/gigl/quote', feedLimit, auth, async (req, res) => {
  const productId = req.body.productId;
  const qty = Math.max(1, Math.min(100, Number(req.body.quantity) || 1));
  if (!okId(productId)) return fail(res, 400, 'bad input');   // one plain id - it is put into a document path below
  const buyerGiglStationId = clip(req.body.buyerGiglStationId, 40);
  const buyerGiglStationName = clip(req.body.buyerGiglStationName, 100);
  const buyerGiglStateName = clip(req.body.buyerGiglStateName, 60);
  // "HOME" (deliver to the buyer's own address) is the new alternative to picking a branch - this
  // PREVIEW endpoint, unlike /api/orders/initialize, never otherwise reads a delivery address at
  // all (not needed for the branch-only quote today), so it's read and length-checked here
  // explicitly instead of relying on an earlier unconditional check elsewhere in the route.
  const buyerGiglPickupMode = clip(req.body.buyerGiglPickupMode, 10) === 'HOME' ? 'HOME' : 'BRANCH';
  const buyerHomeAddress = clip(req.body.deliveryAddress, 500);
  if (buyerGiglPickupMode === 'HOME') {
    if (buyerHomeAddress.length < 10) return fail(res, 400, 'Please enter your delivery address first.');
  } else if (!buyerGiglStationId) {
    return fail(res, 400, 'Please choose your GIG Logistics delivery branch.');
  }

  const pSnap = await db.doc(`products/${productId}`).get();
  if (!pSnap.exists) return fail(res, 404, 'product not found');
  const p = pSnap.data();
  if (p.shipViaGigLogistics !== true) return fail(res, 400, 'This item does not ship via GIG Logistics.');
  if (typeof p.priceNgn !== 'number' || !(p.priceNgn > 0)) return fail(res, 400, 'product has no valid price');

  const gq = await quoteGiglDelivery({
    sellerId: p.sellerId, buyerGiglStationId, buyerGiglStationName, buyerGiglStateName,
    buyerGiglPickupMode, buyerHomeAddress,
    totalWeightKg: (Number(p.weightKg) || 1) * qty, totalValueNgn: p.priceNgn * qty, itemName: p.title,
  });
  if (!gq.ok) return fail(res, gq.status, gq.message);
  res.json({ deliveryFeeNgn: gq.deliveryFeeNgn });
});

// Same PREVIEW idea as /api/gigl/quote above, but for a whole cart - one combined GIGL shipment,
// the same "ships together" rule as /api/orders/cart-initialize (see its own comment). Creates
// nothing. Deliberately lighter-weight than cart-initialize's own item loop (no isActive/stock/
// variant/pageRole checks) - those only matter at the moment of actually committing to buy, not
// for a non-binding price preview.
app.post('/api/gigl/cart-quote', feedLimit, auth, async (req, res) => {
  const raw = Array.isArray(req.body.items) ? req.body.items.slice(0, MAX_CART_ITEMS) : [];
  if (!raw.length) return fail(res, 400, 'Your cart is empty.');
  const buyerGiglStationId = clip(req.body.buyerGiglStationId, 40);
  const buyerGiglStationName = clip(req.body.buyerGiglStationName, 100);
  const buyerGiglStateName = clip(req.body.buyerGiglStateName, 60);
  // See /api/gigl/quote's matching comment just above it - same new HOME alternative, same reason
  // this preview route needs its own explicit address read+check.
  const buyerGiglPickupMode = clip(req.body.buyerGiglPickupMode, 10) === 'HOME' ? 'HOME' : 'BRANCH';
  const buyerHomeAddress = clip(req.body.deliveryAddress, 500);
  if (buyerGiglPickupMode === 'HOME') {
    if (buyerHomeAddress.length < 10) return fail(res, 400, 'Please enter your delivery address first.');
  } else if (!buyerGiglStationId) {
    return fail(res, 400, 'Please choose your GIG Logistics delivery branch.');
  }

  let sellerId = null, totalWeightKg = 0, totalValueNgn = 0;
  const titles = [];
  for (const it of raw) {
    const productId = it && it.productId;
    const qty = Math.max(1, Math.min(100, Number(it && it.quantity) || 1));
    if (!okId(productId)) return fail(res, 400, 'bad item in cart');   // one plain id - it is put into a document path below
    const pSnap = await db.doc(`products/${productId}`).get();
    if (!pSnap.exists) return fail(res, 404, 'An item in your cart is no longer available.');
    const p = pSnap.data();
    if (typeof p.priceNgn !== 'number' || !(p.priceNgn > 0)) return fail(res, 400, `${clip(p.title, 60) || 'An item'} has no valid price.`);
    if (sellerId === null) sellerId = p.sellerId;
    else if (sellerId !== p.sellerId) return fail(res, 400, 'All items in one order must be from the same seller.');
    totalWeightKg += (Number(p.weightKg) || 1) * qty;
    totalValueNgn += p.priceNgn * qty;
    titles.push(p.title);
  }
  if (!sellerId) return fail(res, 400, 'Your cart is empty.');

  const gq = await quoteGiglDelivery({
    sellerId, buyerGiglStationId, buyerGiglStationName, buyerGiglStateName,
    buyerGiglPickupMode, buyerHomeAddress,
    totalWeightKg, totalValueNgn, itemName: titles.join(', ').slice(0, 100),
  });
  if (!gq.ok) return fail(res, gq.status, gq.message);
  res.json({ deliveryFeeNgn: gq.deliveryFeeNgn });
});

// Dispute list and one dispute with its full conversation (read through the server: no database rules needed).
const disputeView = (d) => ({
  id: d.orderId || d.id, orderId: d.orderId || d.id, orderNumber: d.orderNumber || '', productTitle: d.productTitle || '', productImage: d.productImage || '', amountNgn: d.amountNgn || 0,
  buyerId: d.buyerId, buyerName: d.buyerName || '', buyerPhone: d.buyerPhone || '', sellerId: d.sellerId, sellerName: d.sellerName || '',
  reason: d.reason || '', evidenceText: d.evidenceText || '', evidenceUrls: d.evidenceUrls || [],
  trackingNumber: d.trackingNumber || '', carrier: d.carrier || '', status: d.status, createdAt: d.createdAt || 0,
  resolutionNote: d.resolutionNote || '', resolvedAt: d.resolvedAt || 0,
  lastMessageAt: d.lastMessageAt || 0, lastMessageRole: d.lastMessageRole || '', lastMessageText: d.lastMessageText || '',
  // What exactly was bought, and where it was meant to go - needed to judge a dispute (not just chat about it).
  variant: d.variant || '', deliveryAddress: d.deliveryAddress || '', deliveryState: d.deliveryState || '',
  paymentMethod: d.paymentMethod || '', itemsJson: d.itemsJson || '',
});
app.get('/api/admin/disputes', adminReadLimit, adminAuth, async (req, res) => {
  const open = req.query.f !== 'DONE';
  // Open: the 100 that have waited longest, the oldest first. Done: the 100 most recently resolved.
  // (Both were any 100, in the order of their ids - past 100, which ones was a matter of chance.)
  try {
    const docs = open ? await listInOrder('disputes', 'status', 'OPEN', 'createdAt', 'asc', 100)
                      : await listInOrder('disputes', 'status', ['RESOLVED_RELEASED', 'RESOLVED_REFUNDED'], 'resolvedAt', 'desc', 100);
    res.json({ disputes: docs.map((x) => disputeView(x.data())) });
  } catch (e) { console.error('admin disputes', e.message); fail(res, 500, 'failed'); }
});
app.get('/api/admin/disputes/:id', adminReadLimit, adminAuth, async (req, res) => {
  const dRef = db.doc(`disputes/${req.params.id}`);
  const d = (await dRef.get()).data();
  if (!d) return fail(res, 404, 'not found');
  // Disputes opened before these fields were copied onto this doc don't have them - the order itself
  // (same id) always does, so fall back there instead of leaving the admin blind on an older dispute.
  if (!d.productImage || !d.variant || !d.deliveryAddress || !d.itemsJson || !d.paymentMethod || !d.buyerPhone) {
    try {
      const o = (await db.doc(`orders/${req.params.id}`).get()).data();
      if (o) {
        if (!d.productImage && o.productImage) d.productImage = o.productImage;
        if (!d.variant && o.variant) d.variant = o.variant;
        if (!d.deliveryAddress && o.deliveryAddress) { d.deliveryAddress = o.deliveryAddress; d.deliveryState = o.deliveryState || d.deliveryState; }
        if (!d.itemsJson && o.itemsJson) d.itemsJson = o.itemsJson;
        if (!d.paymentMethod && o.paymentMethod) d.paymentMethod = o.paymentMethod;
        if (!d.buyerPhone && o.buyerPhone) d.buyerPhone = o.buyerPhone;
      }
    } catch (_) {}
  }
  const ms = await dRef.collection('messages').orderBy('at').limit(300).get();
  res.json({ dispute: disputeView(d), messages: ms.docs.map((x) => { const m = x.data(); return { id: m.id, role: m.senderRole, name: m.senderName || '', text: m.text || '', urls: m.urls || [], at: m.at || 0 }; }) });
});

app.get('/api/admin/support', adminReadLimit, adminAuth, async (req, res) => {
  // the 100 with the most recent message (it was any 100)
  try {
    const docs = await listInOrder('support_tickets', 'status', req.query.f === 'CLOSED' ? 'CLOSED' : 'OPEN', 'lastMessageAt', 'desc', 100);
    res.json({ tickets: docs.map((x) => ticketView(x.data())) });
  } catch (e) { console.error('admin support', e.message); fail(res, 500, 'failed'); }
});
app.get('/api/admin/support/:id', adminReadLimit, adminAuth, async (req, res) => {
  const t = (await db.doc(`support_tickets/${req.params.id}`).get()).data();
  if (!t) return fail(res, 404, 'not found');
  res.json({ ticket: ticketView(t), messages: await ticketMessages(req.params.id) });
});
app.post('/api/admin/support/:id/message', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const text = clip(req.body.text, 2000);
  if (text.length < 2) return fail(res, 400, 'write a message first');
  const t = (await db.doc(`support_tickets/${req.params.id}`).get()).data();
  if (!t) return fail(res, 404, 'not found');
  await addTicketMessage(req.params.id, { uid: req.uid, role: 'ADMIN', text, urls: [] });
  notifyUser(t.userId, { title: 'Salog Support replied', body: clip(text, 120), extra: { support_ticket: req.params.id } });
  res.json({ ok: true });
});
app.post('/api/admin/support/:id/close', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const ref = db.doc(`support_tickets/${req.params.id}`);
  const t = (await ref.get()).data();
  if (!t) return fail(res, 404, 'not found');
  await ref.set({ status: 'CLOSED', closedAt: nowMs(), closedBy: req.uid }, { merge: true });
  notifyUser(t.userId, { title: 'Your request was closed', body: 'Salog Support marked your request as solved. Write again any time if you still need help.', extra: { support_ticket: req.params.id } });
  res.json({ ok: true });
});

app.get('/api/admin/feed-stats', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const days = Array.from({ length: 7 }, (_, i) => dayKey(nowMs() - i * 86400000));
    const docs = await Promise.all(days.map((d) => db.doc(`metrics/${d}`).get()));
    res.json({ days: docs.map((x, i) => ({ day: days[i], ...(x.data() || {}) })) });
  } catch (e) { console.error('feed-stats', e.message); fail(res, 500, 'failed'); }
});

app.get('/api/admin/overview', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const [users, posts, products, orders, openDisputes, reports, refundPending, escrowLocked, supportWaiting, processingPayouts] = await Promise.all([
      countOf(db.collection('users')), countOf(db.collection('posts')), countOf(db.collection('products')),
      countOf(db.collection('orders')), countOf(db.collection('disputes').where('status', '==', 'OPEN')),
      countOf(db.collection('reports')), countOf(db.collection('orders').where('escrowStatus', '==', 'REFUND_PENDING')),
      countOf(db.collection('orders').where('escrowStatus', '==', 'LOCKED')),
      countOf(db.collection('support_tickets').where('status', '==', 'OPEN').where('lastMessageRole', '==', 'USER')),
      db.collection('payout_requests').where('status', '==', 'PROCESSING').limit(100).get(),
    ]);
    // A payout sits PROCESSING for the first several minutes of every normal withdrawal, so that alone is not
    // "stuck" - reconcilePayouts() already settles anything Paystack confirms within 30 minutes. One still
    // PROCESSING past that point (most often Paystack's "Confirm transfers before sending" dashboard setting
    // silently asking for an OTP no one will ever enter) has nothing left that will ever resolve it by itself.
    const stuckPayouts = processingPayouts.docs.filter((d) => nowMs() - (d.data().requestedAt || 0) > 30 * MIN).length;
    // Money matters that used to be visible only in the server log or the Paystack dashboard. Each is
    // counted on its own and a count that fails comes back as null - it must never take the whole
    // home page down with it.
    //   refundsNeedYou   refunds only a person can move now (Paystack is waiting for something, or
    //                    never accepted the request) - orders and payments that never became an order;
    //   refundsOnTheWay  payments that never became an order and are being given back (the orders
    //                    being refunded are refundPending, above);
    //   chargebacksOpen  buyers who went to their bank - to be answered in the Paystack dashboard;
    //   feesNotSet       the fees the admin has not set (see ADMIN_ONLY_SETTINGS): what they price is stopped.
    const soft = (p) => p.catch((e) => { console.warn('overview count', e.message); return null; });
    const add = (...n) => (n.some((x) => x === null) ? null : n.reduce((s, x) => s + x, 0));
    const [orderRefundsStuck, checkoutRefundsStuck, checkoutRefundsNew, checkoutRefundsGoing, chargebacksOpen] = await Promise.all([
      soft(countOf(db.collection('orders').where('refundNeedsAttention', '==', true))),
      soft(countOf(db.collection('pending_checkouts').where('refundNeedsAttention', '==', true))),
      soft(countOf(db.collection('pending_checkouts').where('status', '==', 'REFUND_NEEDED'))),
      soft(countOf(db.collection('pending_checkouts').where('status', '==', 'REFUND_FAILED'))),
      soft(countOf(db.collection('paystack_disputes').where('open', '==', true))),
    ]);
    res.json({ users, posts, products, orders, openDisputes, reports, refundPending, escrowLocked, supportWaiting, stuckPayouts,
      refundsNeedYou: add(orderRefundsStuck, checkoutRefundsStuck), refundsOnTheWay: add(checkoutRefundsNew, checkoutRefundsGoing), chargebacksOpen,
      feesNotSet: settingsNotSet(await getSettings()) });
  } catch (e) { console.error('overview', e.message); fail(res, 500, 'overview failed'); }
});

// What needs a person, about money: refunds that are stuck, and chargebacks. Read-only.
// Each list shows at most 50. One more than that is asked for, so that when there ARE more the page
// is told (`more`) and says so - a list that stopped at 50 used to look exactly like a complete one.
app.get('/api/admin/money-attention', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const SHOWN = 50;
    const more = { orderRefunds: false, paymentRefunds: false, chargebacks: false };
    const first = (name, snap) => { if (snap.docs.length > SHOWN) more[name] = true; return { docs: snap.docs.slice(0, SHOWN) }; };
    const [oAll, cAll, dAll] = await Promise.all([
      db.collection('orders').where('refundNeedsAttention', '==', true).limit(SHOWN + 1).get(),
      db.collection('pending_checkouts').where('refundNeedsAttention', '==', true).limit(SHOWN + 1).get(),
      db.collection('paystack_disputes').where('open', '==', true).limit(SHOWN + 1).get(),
    ]);
    const oSnap = first('orderRefunds', oAll), cSnap = first('paymentRefunds', cAll), dSnap = first('chargebacks', dAll);
    const why = (x) => (x.refundState === 'needs-attention' ? 'Paystack needs the buyer\'s bank details to finish this refund (Paystack dashboard > Refunds)'
      : x.refundInFlight === true ? 'Paystack has had this refund for a long time without finishing it'
        : 'Paystack did not accept the refund request after several tries');
    res.json({
      refunds: [
        ...oSnap.docs.map((d) => { const o = d.data(); return { kind: 'order', id: d.id, title: clip(o.productTitle, 120), buyerName: clip(o.buyerName, 80),
          amountNgn: wholeRefundAmountKobo(o) ? wholeRefundAmountKobo(o) / 100 : (o.totalNgn || 0), paystackReference: o.paystackReference || d.id,
          refundReference: o.refundReference || '', state: o.refundState || '', attempts: o.refundAttempts || 0, since: o.cancelledAt || o.updatedAt || 0, why: why(o) }; }),
        ...cSnap.docs.map((d) => { const c = d.data(); return { kind: 'payment', id: d.id, title: clip(checkoutTitleFor(c), 120), buyerName: clip(c.buyerName, 80),
          amountNgn: (c.paidKobo > 0 ? c.paidKobo : (c.totalKobo || 0)) / 100, paystackReference: d.id,
          refundReference: c.refundReference || '', state: c.refundState || '', attempts: c.refundAttempts || 0, since: c.createdAt || 0, why: why(c) }; }),
      ],
      chargebacks: dSnap.docs.map((d) => { const x = d.data(); return { id: d.id, transactionReference: x.transactionReference || '', orderId: x.orderId || '',
        amountNgn: (x.amountKobo || 0) / 100, status: x.status || '', category: x.category || '', dueAt: x.dueAt || '', lastEvent: x.lastEvent || '',
        orderStatusThen: x.orderStatusThen || '', escrowStatusThen: x.escrowStatusThen || '', firstSeenAt: x.firstSeenAt || 0 }; }),
      shownAtMost: SHOWN, more,
    });
  } catch (e) { console.error('money-attention', e.message); fail(res, 500, 'failed'); }
});

// Money owed: what Salog's own records say it is holding for other people, class by class - what
// sellers can withdraw, withdrawals already being sent, what is held for orders that are not finished
// (and how that would divide: the seller's part, the part owed to GIG Logistics for delivery, Salog's
// own fee), what is on its way back to buyers - beside the ONE thing this server can see of the money
// itself: Paystack's balance.
//
// What this is NOT: a check that Salog has enough money. It cannot be one. This server cannot see the
// bank account Paystack settles into, what GIG has invoiced or been paid, what Paystack keeps as its
// own charges, or a chargeback not yet decided. So it answers no "is Salog solvent" question and its
// answer carries no such verdict: it lists what is owed (and says when that list itself is not
// complete), states Paystack's balance, and leaves it there. An earlier version put the two side by
// side and said Paystack was "holding enough to cover everything that is owed" - a complete-sounding
// answer from a partial comparison (found by an independent review).
//
// A report only: it reads, adds up and answers; it changes nothing. Every list is read to its end
// up to CAP, and one more than CAP is always asked for: a list that still has more is named in
// `incomplete` and the answer's `state` is INCOMPLETE - a total that stopped at a cap is never shown
// as the whole. (The refunds for removed items used to stop at 500 with nothing to say that it had.)
app.get('/api/admin/money-owed', adminLimit, adminAuth, async (req, res) => {
  try {
    const CAP = 5000;
    const incomplete = [];
    const cut = (label, docs) => { if (docs.length <= CAP) return docs; if (!incomplete.includes(label)) incomplete.push(label); return docs.slice(0, CAP); };
    const read = async (label, q) => cut(label, await allDocs(q, CAP + 1));
    const kobo = (ngn) => Math.round((Number(ngn) || 0) * 100);
    const sum = (docs, f) => docs.reduce((s, d) => s + f(d.data() || {}), 0);
    const wallets = await read('seller wallets', db.collection('vendor_wallets'));
    const locked = await read('orders being held', db.collection('orders').where('escrowStatus', '==', 'LOCKED'));
    const disputed = await read('orders in dispute', db.collection('orders').where('escrowStatus', '==', 'DISPUTED'));
    const refunding = await read('orders being refunded', db.collection('orders').where('escrowStatus', '==', 'REFUND_PENDING'));
    const processing = await read('withdrawals being sent', db.collection('payout_requests').where('status', '==', 'PROCESSING'));
    const checkouts = [];
    for (const s of ['REFUND_NEEDED', 'REFUND_FAILED', 'REFUND_GAVE_UP']) checkouts.push(...await read('payments being given back', db.collection('pending_checkouts').where('status', '==', s)));
    // A range query cannot be read page by page the way the lists above are, so it is asked for one
    // more than the cap in a single go: if that one comes back, there are more than are added up here.
    const itemRefunds = cut('refunds for removed items', (await db.collection('orders').where('pendingItemRefundKobo', '>', 0).limit(CAP + 1).get()).docs);
    const tickRefunds = [];
    for (const s of ['REFUND_NEEDED', 'REFUND_FAILED', 'REFUND_GAVE_UP']) tickRefunds.push(...await read('blue-tick payments being given back', db.collection('verification_payments').where('status', '==', s)));
    const gigOrders = await read('orders shipped by GIG Logistics', db.collection('orders').where('shipViaGigLogistics', '==', true));

    // --- sellers
    const walletsKobo = sum(wallets, (w) => Math.max(0, kobo(w.availableBalance)));
    const payoutsKobo = sum(processing, (p) => kobo(p.netNgn || p.amountNgn));
    const payoutFeesKobo = sum(processing, (p) => (p.netNgn ? Math.max(0, kobo(p.amountNgn) - kobo(p.netNgn)) : 0));

    // --- orders that are not finished: the whole of it is held, and this is how it would divide
    const held = [...locked, ...disputed].map((d) => orderMoneySplit(d.data() || {}));
    const part = (list, f) => list.reduce((s, x) => s + x[f], 0);
    const heldKobo = part(held, 'totalKobo');
    const gigBooked = (o) => o.shipViaGigLogistics === true && !!((o.carrier === 'GIG Logistics' && o.trackingNumber) || o.giglWaybillPending);
    const heldGigBookedKobo = [...locked, ...disputed].reduce((s, d) => { const o = d.data() || {}; return s + (gigBooked(o) ? orderMoneySplit(o).gigKobo : 0); }, 0);

    // --- buyers: every kind of refund that is not finished
    const wholeKobo = sum(refunding, (o) => wholeRefundAmountKobo(o) || kobo(o.totalNgn));
    const itemKobo = sum(itemRefunds, (o) => o.pendingItemRefundKobo || 0);
    const paymentsKobo = sum(checkouts, (c) => (c.paidKobo > 0 ? c.paidKobo : (c.totalKobo || 0)));
    // A blue-tick payment marked "to give back" before Salog kept track of such refunds (no refund
    // reference on it) was asked for once and never followed up: whether it finished is not known
    // here, so it is shown on its own and NOT added to what is owed.
    const tickPaid = (p) => (p.paidKobo > 0 ? p.paidKobo : (p.amountKobo || 0));
    const ticksTracked = tickRefunds.filter((d) => !!(d.data() || {}).refundReference);
    const ticksUntracked = tickRefunds.filter((d) => !(d.data() || {}).refundReference);
    const tickKobo = sum(ticksTracked, tickPaid);
    const refundsKobo = wholeKobo + itemKobo + paymentsKobo + tickKobo;

    // --- GIG Logistics, outside the orders still held. Salog keeps the delivery fee of a GIG order and
    // pays GIG from it; what GIG has actually invoiced or been paid is recorded nowhere in Salog. So
    // this is "collected so far, by today's rule", for comparing with GIG's own invoices - not a
    // balance owed. And a parcel GIG was booked for whose order then went back to the buyer: GIG is
    // owed for the trip, and the delivery fee that would have paid for it was refunded.
    const gigAll = gigOrders.map((d) => d.data() || {});
    const gigDone = gigAll.filter((o) => o.escrowStatus === 'RELEASED');
    const gigRefundedBooked = gigAll.filter((o) => (o.escrowStatus === 'REFUNDED' || o.escrowStatus === 'REFUND_PENDING') && gigBooked(o));

    // Paystack's own figure for what it is holding. null when it cannot be asked: never a guess.
    let paystackKobo = null;
    const bal = await paystack('GET', '/balance');
    if (bal.ok && Array.isArray(bal.json.data)) { const row = bal.json.data.find((b) => b.currency === 'NGN'); if (row && Number.isFinite(Number(row.balance))) paystackKobo = Number(row.balance); }

    // The company's own shop (Salog Store) is paid into this same Paystack account. Its sales are the
    // company's to keep, so they are no part of what is owed - but what the shop is in the middle of
    // GIVING BACK (refunds, returned payments) is in the account now and is leaving it. It is counted
    // here, or this page would call that money available for sellers' withdrawals.
    let shopBack = { kobo: 0, count: 0 };
    try { shopBack = await storeHooks.moneyBack(); } catch (e) { console.error('money-owed: shop refunds', e.message); incomplete.push('shop refunds'); }
    const owedKobo = walletsKobo + heldKobo + refundsKobo + payoutsKobo + shopBack.kobo;
    const ngn = (k) => k / 100;
    res.json({ ok: true, at: nowMs(),
      // Of the LISTS above, not of Salog's finances: COMPLETE = every list was read to its end.
      state: incomplete.length ? 'INCOMPLETE' : 'COMPLETE', incomplete, partial: incomplete, cap: CAP,
      // sellers
      walletsNgn: ngn(walletsKobo), sellersWithMoney: wallets.filter((d) => kobo((d.data() || {}).availableBalance) > 0).length,
      withdrawalsBeingSentNgn: ngn(payoutsKobo), withdrawalsCount: processing.length, withdrawalFeesKeptNgn: ngn(payoutFeesKobo),
      // orders that are not finished
      heldForOrdersNgn: ngn(heldKobo), ordersHeld: held.length,
      held: { toSellersNgn: ngn(part(held, 'sellerKobo')), toGigNgn: ngn(part(held, 'gigKobo')), salogFeeNgn: ngn(part(held, 'feeKobo')),
        gigOrders: held.filter((x) => x.gig).length, gigBookedNgn: ngn(heldGigBookedKobo), notAddingUp: held.filter((x) => !x.addsUp).length },
      // buyers
      refundsOnTheWayNgn: ngn(refundsKobo), refundsCount: refunding.length + checkouts.length + itemRefunds.length + ticksTracked.length,
      refunds: { ordersNgn: ngn(wholeKobo), orders: refunding.length, removedItemsNgn: ngn(itemKobo), removedItems: itemRefunds.length,
        paymentsNgn: ngn(paymentsKobo), payments: checkouts.length, blueTicksNgn: ngn(tickKobo), blueTicks: ticksTracked.length },
      // Salog Store: on its way back to the shop's buyers (see shopBack above)
      shopRefundsOnTheWayNgn: ngn(shopBack.kobo), shopRefundsCount: shopBack.count,
      blueTicksNotTracked: { count: ticksUntracked.length, ngn: ngn(sum(ticksUntracked, tickPaid)) },
      // GIG Logistics, on orders that are no longer held
      gig: { completedOrders: gigDone.length, collectedOnCompletedNgn: ngn(gigDone.reduce((s, o) => s + orderMoneySplit(o).gigKobo, 0)),
        refundedAfterBooking: gigRefundedBooked.length, refundedAfterBookingNgn: ngn(gigRefundedBooked.reduce((s, o) => s + kobo(o.deliveryFeeNgn), 0)) },
      // totals
      owedToSellersNgn: ngn(walletsKobo + payoutsKobo + part(held, 'sellerKobo')), owedToBuyersNgn: ngn(refundsKobo),
      owedNgn: ngn(owedKobo),
      // the one thing that can be seen of the money itself
      paystackBalanceNgn: paystackKobo === null ? null : ngn(paystackKobo),
      shortForWithdrawalsNgn: paystackKobo === null ? null : ngn(Math.max(0, walletsKobo - paystackKobo)),
      shortNgn: paystackKobo === null ? null : ngn(Math.max(0, owedKobo - paystackKobo)) });
  } catch (e) { console.error('money-owed', e.message); fail(res, 500, 'could not work it out'); }
});

// Withdrawal requests (payout_requests): read-only, so an admin can actually see one that got stuck instead of
// it being invisible outside server logs. "ALL" is the most recent 60 of any status; any other value in f=
// filters to just that status, newest first.
app.get('/api/admin/payouts', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const f = String(req.query.f || 'PROCESSING').toUpperCase();
    // One status: its 60 newest, asked for as such (index payout_requests: status, requestedAt). Until
    // 29 November 2026 the newest 200 requests of every status were read and the wanted ones picked out
    // of them - so a request still PROCESSING, once 200 newer ones existed, was no longer on this list.
    const rows = f === 'ALL'
      ? (await db.collection('payout_requests').orderBy('requestedAt', 'desc').limit(60).get()).docs.map((d) => d.data())
      : (await listInOrder('payout_requests', 'status', clip(f, 30), 'requestedAt', 'desc', 60, 200)).map((d) => d.data());
    // otpPending now comes from whether payout_secrets/{id} exists, never from a field on payout_requests
    // itself - transferCode no longer lives on this seller-readable document at all (see payout_secrets
    // in firestore.rules). Only a PROCESSING row can possibly have a pending secret; anything else has
    // already settled or never needed an OTP, and onTransferDone() always deletes the secret the moment
    // a row leaves PROCESSING, so skipping the lookup for other statuses is just an optimization.
    const otpFlags = await Promise.all(rows.map((p) =>
      p.status === 'PROCESSING' ? db.doc(`payout_secrets/${p.id}`).get().then((s) => s.exists) : Promise.resolve(false)));
    res.json({ payouts: rows.map((p, i) => ({
      id: p.id || '', sellerId: p.vendorId || p.sellerId || '', sellerName: p.sellerName || '',
      amountNgn: p.amountNgn || 0, netNgn: p.netNgn || 0, feeNgn: p.feeNgn || 0, status: p.status || '',
      bankName: p.bankName || '', accountMasked: p.accountNumber ? '••••' + String(p.accountNumber).slice(-4) : '',
      requestedAt: p.requestedAt || 0, adminNote: p.adminNote || '', providerMessage: p.providerMessage || '',
      // Never the transfer_code itself (see the instant-transfer route's otp branch above) - just enough
      // for admin.html to know whether its own finalize-with-OTP control should show for this payout.
      otpPending: otpFlags[i],
    })) });
  } catch (e) { console.error('admin payouts', e.message); fail(res, 500, 'failed'); }
});

// An admin-only way to answer Paystack's OTP prompt for ONE specific stuck transfer - for when an admin
// would rather finalize this single payout right now than either turn OFF "Confirm transfers before
// sending" in the Paystack dashboard (the usual, recommended fix - see the instant-transfer route's own
// otp branch above) or wait the 30 minutes reconcilePayouts()/reuseExistingPayout() already take before
// an abandoned OTP restores the balance on its own. The admin only ever types the OTP DIGITS Paystack
// sent them - never the transfer_code itself, which stays entirely server-side (written once, by the
// instant-transfer route's otp branch, and never returned by any response here or by GET
// /api/admin/payouts) - so it can never leak into a browser, a clipboard, or a log line. A wrong or
// expired OTP changes nothing here: this route only ever reaches PAID through the exact same
// onTransferDone() success path every other settlement route shares (so finalizing is never itself what
// marks a payout PAID - Paystack's own confirmed 'success' is), and it never marks a payout FAILED just
// because one OTP attempt was wrong - the admin can simply try again, and if the window genuinely
// expires, the existing abandoned-handling sweep still settles it either way.
app.post('/api/admin/payouts/:id/finalize-otp', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const otp = String(req.body.otp || '').trim();
  if (!otp) return fail(res, 400, 'Enter the OTP Paystack sent for this transfer.');
  const ref = db.doc(`payout_requests/${req.params.id}`);
  const snap = await ref.get();
  if (!snap.exists) return fail(res, 404, 'Payout not found.');
  const p = snap.data();
  if (p.status !== 'PROCESSING') return fail(res, 409, `This payout is already ${p.status}, there is nothing to finalize.`);
  // The transfer_code itself never lives on payout_requests - a seller can read their own payout
  // document (see firestore.rules), and a security rule cannot hide one field from someone allowed to
  // read the rest of the document. So Paystack's code lives only in the separate, fully-client-denied
  // payout_secrets/{id} instead (see the instant-transfer route's own otp branch above).
  const secretSnap = await db.doc(`payout_secrets/${req.params.id}`).get();
  const transferCode = secretSnap.exists ? secretSnap.data().transferCode : null;
  if (!transferCode) return fail(res, 400, 'Paystack is not waiting for an OTP on this payout.');
  let r;
  try { r = await paystack('POST', '/transfer/finalize_transfer', { transfer_code: transferCode, otp }); }
  catch (e) { return fail(res, 502, 'Could not reach Paystack, please try again.'); }
  const st = r.ok && r.json && r.json.data && r.json.data.status;
  db.collection('admin_logs').add({ uid: req.uid, method: 'FINALIZE_PAYOUT_OTP', path: '/api/admin/payouts/:id/finalize-otp',
    orderId: req.params.id, target: p.vendorId || null, note: clip(`otp finalize attempt, Paystack said: ${st || (r.json && r.json.message) || 'no response'}`, 300), at: nowMs(), ip: req.ip || null })
    .catch((e) => console.warn('admin_logs finalize-payout-otp', e.message));
  // Settles through the SAME shared function every other path uses - never marks PAID just because this
  // endpoint was called, only when Paystack's own response just confirmed 'success'; and the existing
  // p.status !== 'PROCESSING' guard inside it means a race with a webhook/reconciler/another admin click
  // can never double-settle, exactly like every other caller below and above.
  if (st === 'success') await onTransferDone({ reference: req.params.id }, true);
  else if (TERMINAL_TRANSFER_FAILURES.includes(st)) await onTransferDone({ reference: req.params.id }, false, 'transfer.' + st);
  const fresh = await ref.get();
  const nowStatus = fresh.exists ? fresh.data().status : p.status;
  if (nowStatus !== 'PROCESSING') {
    return res.json({ ok: true, status: nowStatus, message: nowStatus === 'PAID' ? 'Transfer confirmed and paid.' : 'Transfer could not be completed; balance restored.' });
  }
  res.json({ ok: true, status: 'PROCESSING', message: (r.json && r.json.message) || 'Paystack did not confirm the transfer yet - check the OTP and try again, or wait for it to resolve automatically.' });
});

// Feeds the admin panel's searchable bank-name dropdown for the lookup/release tool below - read-only
// reference data (no money, no PII), so like the payouts list itself this only needs adminAuth, no
// adminAudit trail.
app.get('/api/admin/banks', adminReadLimit, adminAuth, async (req, res) => {
  const list = await getBanksList();
  res.json({ ok: true, banks: list });
});

// A seller blocked from withdrawing to their own real bank account (because someone else's withdrawal
// attempt claimed that (bankCode, accountNumber) pair first - see payout_destination_owners above) is
// told to "contact Salog support" - this and the release route below are the other half of that promise:
// the tools support actually needs to check a claim and then release it, once they have confirmed who
// really owns the account (outside this tool - e.g. via the seller's own support ticket). Neither route
// moves any money; releasing only lets the NEXT withdrawal attempt to this (bankCode, accountNumber)
// claim it fresh, exactly as if no one had ever withdrawn to it before.
app.get('/api/admin/payout-destination-owners/lookup', adminReadLimit, adminAuth, async (req, res) => {
  const accountNumber = String(req.query.accountNumber || '').trim();
  const bankCode = String(req.query.bankCode || '').trim();
  if (!/^\d{10}$/.test(accountNumber) || !/^\d{3,6}$/.test(bankCode)) return fail(res, 400, 'bad bank details');
  const snap = await db.doc(`payout_destination_owners/${bankCode}_${accountNumber}`).get();
  res.json({ ok: true, held: snap.exists, uid: snap.exists ? snap.data().uid : null, firstSeenAt: snap.exists ? snap.data().firstSeenAt : null });
});

app.post('/api/admin/payout-destination-owners/release', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const accountNumber = String(req.body.accountNumber || '').trim();
  const bankCode = String(req.body.bankCode || '').trim();
  // expectedUid is the uid the admin SAW on their last lookup, not just whatever is in the box - a
  // plain get()-then-delete() here raced two admins releasing the same account at nearly the same
  // time: the first admin's delete could land AFTER a seller's new, legitimate claim had already been
  // written in between, silently wiping out that brand-new claim instead of the stale one the admin
  // actually looked at. Requiring the admin's own last-seen uid and checking it again inside the same
  // transaction that deletes closes that window - a release now only ever removes the exact claim the
  // admin confirmed, never whatever happens to be there by the time the request lands. Found evaluating
  // a second AI's review of this same release tool.
  const expectedUid = String(req.body.expectedUid || '').trim();
  if (!/^\d{10}$/.test(accountNumber) || !/^\d{3,6}$/.test(bankCode)) return fail(res, 400, 'bad bank details');
  if (!expectedUid) return fail(res, 400, 'Look up the current holder first, then release.');
  // admin.html already requires a reason before it will even send this request, but that is only a UI
  // courtesy - a direct API call skips it completely. The one real enforcement point is here, checked
  // before anything is touched. Found evaluating a second AI's review of this same release tool.
  const reason = clip(req.body.note, 200);
  if (reason.length < 4) return fail(res, 400, 'A reason or support ticket reference is required (at least 4 characters).');
  const ref = db.doc(`payout_destination_owners/${bankCode}_${accountNumber}`);
  let previousUid = null, mismatch = false;
  try {
    await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists) return;                       // nothing to release - previousUid stays null
      previousUid = snap.data().uid;
      if (previousUid !== expectedUid) { mismatch = true; return; }   // changed since the admin looked it up - do NOT delete
      tx.delete(ref);
    });
  } catch (e) { return fail(res, 500, 'Could not release this account right now, please try again.'); }
  if (mismatch) return fail(res, 409, `This account is now held by a different seller than when you looked it up. Please look it up again before releasing.`);
  if (!previousUid) return res.json({ ok: true, released: false });
  // The account number itself never sits in a log line as plain text - masked the same way the
  // Payouts list already masks it for an admin to read (bank CODE is a public routing number, not
  // sensitive, so it stays as-is).
  const masked = '••••' + accountNumber.slice(-4);
  db.collection('admin_logs').add({ uid: req.uid, method: 'RELEASE_PAYOUT_ACCOUNT', path: '/api/admin/payout-destination-owners/release',
    orderId: null, target: previousUid, note: clip(`released ${bankCode} ${masked}, was held by ${previousUid}. Reason: ${reason}`, 300), at: nowMs(), ip: req.ip || null })
    .catch((e) => console.warn('admin_logs release-payout-account', e.message));
  res.json({ ok: true, released: true, previousUid });
});

app.get('/api/admin/reports', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const snap = await db.collection('reports').orderBy('createdAt', 'desc').limit(40).get();
    const reports = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    // So a reported video/photo (especially one with no caption) doesn't look like an empty report:
    // a tiny field-selected lookup per report - cheap, and skips the heavy base64 photo some old
    // posts still carry in `content`. A post already deleted just shows no preview - nothing to fix.
    await Promise.all(reports.map(async (r) => {
      try {
        if (r.groupId && r.kind === 'GROUP_POST' && okId(r.targetId)) {
          const s = await db.collection(`groups/${r.groupId}/posts`).where(FieldPath.documentId(), '==', r.targetId).select('mediaType', 'mediaUrl').limit(1).get();
          if (!s.empty) { r.mediaType = s.docs[0].data().mediaType || ''; r.mediaUrl = s.docs[0].data().mediaUrl || ''; }
        } else if (!r.groupId && !r.pageId && !r.productId && okId(r.postId)) {
          const s = await db.collection('posts').where(FieldPath.documentId(), '==', r.postId).select('mediaType', 'mediaUrlsJson').limit(1).get();
          if (!s.empty) { r.mediaType = s.docs[0].data().mediaType || ''; r.mediaUrl = firstMediaUrl(s.docs[0].data().mediaUrlsJson); }
        } else if (r.productId && okId(r.productId)) {
          const s = await db.collection('products').where(FieldPath.documentId(), '==', r.productId).select('imageUrlsJson', 'variantsJson').limit(1).get();
          if (!s.empty) { r.mediaUrl = productThumb(s.docs[0].data()); r.mediaType = r.mediaUrl ? 'IMAGE' : ''; }
        }
      } catch (_) {}
    }));
    res.json({ reports });
  } catch (e) { console.error('reports', e.message); fail(res, 500, 'reports failed'); }
});

app.post('/api/admin/reports/:id/dismiss', adminLimit, adminAuth, adminAudit, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  await db.doc(`reports/${req.params.id}`).delete();
  res.json({ ok: true });
});

// A COMMENT UNDER A POST, REPORTED (kind POST_COMMENT - see firestore.rules and SalogRepository.reportComment), removed
// by an admin the way its writer or the post's owner removes it (/api/comments/delete): with its replies if it is a top
// comment, the post's commentsCount and a reply's parent's repliesCount kept right - and every report of it cleared. A
// comment already gone (its writer deleted it) just clears the reports. (24 Dec 2026: until then such a comment could
// not be reported at all.)
app.post('/api/admin/comments/delete', adminLimit, adminAuth, adminAudit, async (req, res) => {
  try {
    const b = req.body || {};
    const postId = String(b.postId || ''), commentId = String(b.commentId || '');
    if (!okId(postId) || !okId(commentId)) return fail(res, 400, 'bad request');
    const postRef = db.doc(`posts/${postId}`);
    const cRef = postRef.collection('comments').doc(commentId);
    const outerSnap = await cRef.get();
    let removed = 0;
    if (outerSnap.exists) {
      // (as in /api/comments/delete: a top comment's replies are found by a query, outside the transaction)
      const replyRefs = outerSnap.data().parentId
        ? []
        : (await postRef.collection('comments').where('parentId', '==', commentId).limit(500).get()).docs.map((d) => d.ref);
      removed = await db.runTransaction(async (tx) => {
        const [post, comment] = await Promise.all([tx.get(postRef), tx.get(cRef)]);
        if (!comment.exists) return 0;
        const c = comment.data();
        const rootRef = c.parentId ? postRef.collection('comments').doc(c.parentId) : null;
        const rootExists = rootRef ? (await tx.get(rootRef)).exists : false;
        tx.delete(cRef);
        replyRefs.forEach((ref) => tx.delete(ref));
        if (post.exists) tx.update(postRef, { commentsCount: FieldValue.increment(-(1 + replyRefs.length)) });
        if (rootRef && rootExists) tx.update(rootRef, { repliesCount: FieldValue.increment(-1) });
        return 1 + replyRefs.length;
      });
    }
    const rep = await db.collection('reports').where('postId', '==', `cmt_${postId}_${commentId}`).limit(200).get();
    if (!rep.empty) { const batch = db.batch(); rep.docs.forEach((d) => batch.delete(d.ref)); await batch.commit(); }
    res.json({ ok: true, removed });
  } catch (e) { console.error('admin comment delete', e.message); fail(res, 500, 'could not delete the comment'); }
});

// Best effort: remove the video AND photo files of a deleted post from R2 (only our own bucket's /videos/ and /images/ keys).
async function deleteVideoOfPost(post) {
  try {
    const cfg = r2Config();
    if (!cfg || !post) return;
    // Only files in the AUTHOR's own folder: a post can name anybody's file, so a name inside a post is never enough.
    // A Page's post has the PAGE as its author, and no folder is the Page's: its pictures sit in the folder
    // of whoever on the team posted it. So for a Page's post it is the folders of the people who run that
    // Page now. (Until 28 November 2026 the Page's id was looked for as a folder, none ever matched, and
    // no file of any Page post was ever removed - by an admin, by a clean-up, or with the Page itself.)
    const owners = new Set();
    if (post.isPagePost === true && post.pageId && okId(String(post.pageId))) {
      const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${post.pageId}`).get(), pageTeamRef(String(post.pageId)).get()]);
      const team = teamSnap.exists ? (teamSnap.data() || {}) : {};
      [pgSnap.exists ? pgSnap.data().ownerId : '', ...(Array.isArray(team.adminIds) ? team.adminIds : []), ...(Array.isArray(team.editorIds) ? team.editorIds : [])]
        .forEach((u) => { if (u) owners.add(String(u)); });
    } else if (post.authorId || post.senderId) owners.add(String(post.authorId || post.senderId));
    if (!owners.size) return;
    const urls = String(post.mediaUrlsJson || '').match(/https?:\/\/[^\s",\[\]]+/g) || [];
    const keyRe = /^(videos\/[A-Za-z0-9]{1,128}\/\d{6}\/[a-f0-9]{32}\.(mp4|mov|webm|3gp)|images\/[A-Za-z0-9]{1,128}\/\d{6}\/[a-f0-9]{32}\.jpg)$/;
    for (const raw of urls.slice(0, 20)) {
      const url = raw.split('?')[0];
      if (!url.startsWith(cfg.publicUrl + '/')) continue;
      const key = url.slice(cfg.publicUrl.length + 1);
      if (!keyRe.test(key) || !owners.has(key.split('/')[1])) continue;
      await fetch(presign(cfg, { method: 'DELETE', key, expires: 60 }), { method: 'DELETE' }).catch(() => {});
      // a video's poster goes with it: the picture named in its address, in the same person's folder
      const poster = /[?&]p=(\d{6})-([a-f0-9]{32})(?:&|$)/.exec(raw);
      if (poster && key.startsWith('videos/')) {
        await fetch(presign(cfg, { method: 'DELETE', key: `images/${key.split('/')[1]}/${poster[1]}/${poster[2]}.jpg`, expires: 60 }), { method: 'DELETE' }).catch(() => {});
      }
    }
  } catch (e) { console.warn('r2 cleanup failed:', e.message); }
}

app.post('/api/admin/posts/:id/delete', adminLimit, adminAuth, adminAudit, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  const ref = db.doc(`posts/${req.params.id}`);
  const snap = await ref.get();
  if (!snap.exists) return fail(res, 404, 'post not found');
  try {
    await deleteVideoOfPost(snap.data());                            // free the R2 file too (best effort)
    await db.recursiveDelete(ref);                                   // post + its comments/likes
    const rep = await db.collection('reports').where('postId', '==', req.params.id).limit(200).get();
    const batch = db.batch(); rep.docs.forEach((d) => batch.delete(d.ref)); await batch.commit();
    res.json({ ok: true });
  } catch (e) { console.error('delete post', e.message); fail(res, 500, 'delete failed'); }
});

// Clean-up of feed posts: deletes posts older than "before" (a time; the admin page sends "now minus N days") together with their comments and their
// video/photo files. Posts that belong to product videos ("pv_...") are kept. Works in small steps so it never times out;
// the admin page calls it again with the returned cursor until done = true.
app.post('/api/admin/posts/bulk-delete', bulkAdminLimit, adminAuth, adminAudit, async (req, res) => {
  try {
    const b = req.body || {};
    if (b.confirm !== 'DELETE POSTS') return fail(res, 400, 'confirmation missing');
    const before = Math.min(Number(b.before) || nowMs(), nowMs());
    let q = db.collection('posts').where('timestamp', '<', before).orderBy('timestamp', 'desc');
    if (Number(b.after) > 0) q = q.startAfter(Number(b.after));
    const snap = await q.limit(25).get();
    let deleted = 0, skipped = 0, failedCount = 0;
    // Each post stands on its own: one post that fails to delete (a huge comments subcollection, a transient
    // error) used to throw and abort the whole page, with the cursor below never computed - since a retry
    // restarts the query from the same place, that one post permanently jammed the clean-up tool for every
    // post older than it. Now a failure is counted and skipped, and the page still finishes and moves on.
    for (const d of snap.docs) {
      if (d.id.startsWith('pv_')) { skipped++; continue; }
      try {
        await deleteVideoOfPost(d.data());
        await db.recursiveDelete(d.ref);
        deleted++;
      } catch (e) { console.warn('bulk delete post', d.id, e.message); failedCount++; }
    }
    const last = snap.docs.length ? snap.docs[snap.docs.length - 1].data().timestamp : 0;
    res.json({ ok: true, deleted, skipped, failed: failedCount, done: snap.docs.length < 25, cursor: last || 0 });
  } catch (e) { console.error('bulk delete posts', e.message); fail(res, 500, 'bulk delete failed: ' + e.message); }
});
app.get('/api/admin/posts/count', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const before = Math.min(Number(req.query.before) || nowMs(), nowMs());
    const c = await db.collection('posts').where('timestamp', '<', before).count().get();
    res.json({ count: c.data().count });
  } catch (e) { console.error('posts count', e.message); fail(res, 500, 'failed'); }
});

// Reported GROUP content (post, message, comment, or a whole group): the admin reads the report, then removes it here.
app.post('/api/admin/group-content/delete', adminLimit, adminAuth, adminAudit, async (req, res) => {
  try {
    const b = req.body || {};
    const kind = clip(b.kind, 30);
    if (!okId(b.groupId) || !okId(b.targetId)) return fail(res, 400, 'bad id');
    const g = db.doc(`groups/${b.groupId}`);
    if (kind === 'GROUP_POST') {
      const ref = g.collection('posts').doc(b.targetId);
      const snap = await ref.get();
      if (snap.exists) { await deleteVideoOfPost({ mediaUrlsJson: String(snap.data().mediaUrl || ''), authorId: snap.data().senderId }); await db.recursiveDelete(ref); }
    } else if (kind === 'GROUP_MESSAGE') {
      await g.collection('messages').doc(b.targetId).delete();
    } else if (kind === 'GROUP_COMMENT') {
      if (!okId(b.parentId)) return fail(res, 400, 'bad id');
      const post = g.collection('posts').doc(b.parentId);
      const c = post.collection('comments').doc(b.targetId);
      if ((await c.get()).exists) { await c.delete(); await post.update({ commentsCount: FieldValue.increment(-1) }).catch(() => {}); }
    } else if (kind === 'GROUP_MEMBER') {
      // Removes AND bans in the group's real roster (groups/{id}/private/roster), in one transaction
      // with the public member count and the person's own "groups I am in" index entry - the same
      // three documents GroupService.removeMember(ban = true) changes together in the app.
      // This used to read and write memberIds/bannedIds on the PUBLIC group document, where they have
      // not lived since the roster moved: the person stayed in the group (the panel still said
      // "Removed"), the public document was left carrying an EMPTY memberIds, and the next server
      // start's migrateGroupRostersOnce() then took that empty list for an unmigrated group and
      // overwrote the real roster with it - every member gone. Security audit 2026-11-25.
      const rosterRef = groupRosterRef(b.groupId);
      const out = await db.runTransaction(async (tx) => {
        const [gs, rs] = await Promise.all([tx.get(g), tx.get(rosterRef)]);   // all reads before any write
        if (!gs.exists) return { err: [404, 'group not found'] };
        const gd = gs.data();
        if (gd.creatorId === b.targetId) return { err: [400, 'cannot remove the group creator'] };
        if (!rs.exists) return { err: [409, 'This group is still being prepared. Try again in a minute.'] };
        const lists = groupLists(rs.data());
        const memberIds = lists.memberIds.filter((x) => x !== b.targetId);
        const adminIds = lists.adminIds.filter((x) => x !== b.targetId);
        const bannedIds = Array.from(new Set([...lists.bannedIds, b.targetId]));
        tx.set(rosterRef, { memberIds, adminIds, bannedIds });
        // The public document only ever gets the count. Any of the three lists still sitting on it (left
        // there by the old version of this very branch) is taken off in the same write, so nothing is
        // ever left for the startup migration to mistake for real data.
        const pub = { membersCount: memberIds.length };
        for (const k of ['memberIds', 'adminIds', 'bannedIds']) if (k in gd) pub[k] = FieldValue.delete();
        tx.update(g, pub);
        tx.delete(db.doc(`users/${b.targetId}/groupMemberships/${b.groupId}`));
        return {};
      });
      if (out.err) return fail(res, out.err[0], out.err[1]);
    } else if (kind === 'GROUP') {
      // First take the group out of every member's own "groups I am in" list
      // (users/{uid}/groupMemberships/{groupId}), read from the roster while it is still there. Those
      // entries used to be left behind, still pointing at this group's id - and nothing stopped a
      // group being made again under the very same id, so whoever did that had their posts shown in
      // every former member's Home feed and their group in every former member's list.
      const rosterRef = groupRosterRef(b.groupId);
      const rs = await rosterRef.get();
      const members = rs.exists ? groupLists(rs.data()).memberIds.filter(okId) : [];
      for (let i = 0; i < members.length; i += 400) {
        const batch = db.batch();
        members.slice(i, i + 400).forEach((uid) => batch.delete(db.doc(`users/${uid}/groupMemberships/${b.groupId}`)));
        await batch.commit();
      }
      await db.recursiveDelete(g);
      // ...and leave an empty roster behind as a marker that this id has been used. firestore.rules
      // only lets a group be created where no roster exists yet, so a deleted group's id can never
      // be taken again (the app's own "delete group" already leaves its roster behind - a phone is
      // not allowed to delete one). Nobody can read it: every read rule needs the group to exist.
      // Security audit 2026-11-25.
      await rosterRef.set({ memberIds: [], adminIds: [], bannedIds: [] });
    } else {
      return fail(res, 400, 'bad kind');
    }
    const key = clip(b.reportKey, 300);
    if (key) {
      const rep = await db.collection('reports').where('postId', '==', key).limit(200).get();
      const batch = db.batch(); rep.docs.forEach((d) => batch.delete(d.ref)); await batch.commit();
    }
    res.json({ ok: true });
  } catch (e) { console.error('delete group content', e.message); fail(res, 500, 'delete failed'); }
});

app.get('/api/admin/groups', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const snap = await db.collection('groups').orderBy('membersCount', 'desc')
      .select('name', 'category', 'isPrivate', 'membersCount', 'creatorId', 'createdAt').limit(100).get();
    res.json({ groups: snap.docs.map((d) => { const g = d.data(); return { id: d.id, name: g.name || '',
      category: g.category || '', isPrivate: g.isPrivate === true, membersCount: g.membersCount || 0,
      creatorId: g.creatorId || '', createdAt: g.createdAt || 0 }; }) });
  } catch (e) { console.error('groups list', e.message); fail(res, 500, 'failed'); }
});

// Reported 1-to-1 (DM_MESSAGE) or Page-inbox (PAGE_CHAT_MESSAGE) chat message: the admin reads the
// report (contentPreview), then removes the message here - same shape as group-content/delete above.
app.post('/api/admin/chat/delete', adminLimit, adminAuth, adminAudit, async (req, res) => {
  try {
    const b = req.body || {};
    const kind = clip(b.kind, 30);
    if (!okId(b.chatId) || !okId(b.targetId)) return fail(res, 400, 'bad id');
    if (kind === 'DM_MESSAGE') {
      await db.doc(`conversations/${b.chatId}/messages/${b.targetId}`).delete();
    } else if (kind === 'PAGE_CHAT_MESSAGE') {
      await db.doc(`pageConversations/${b.chatId}/messages/${b.targetId}`).delete();
    } else {
      return fail(res, 400, 'bad kind');
    }
    const key = clip(b.reportKey, 300);
    if (key) {
      const rep = await db.collection('reports').where('postId', '==', key).limit(200).get();
      const batch = db.batch(); rep.docs.forEach((d) => batch.delete(d.ref)); await batch.commit();
    }
    res.json({ ok: true });
  } catch (e) { console.error('delete chat message', e.message); fail(res, 500, 'delete failed'); }
});

async function findAuthUser(q) {
  q = clip(q, 200).replace(/^@/, '');
  if (!q) return null;
  if (q.includes('@')) { try { return await getAuth().getUserByEmail(q.toLowerCase()); } catch (_) {} }
  if (okId(q)) { try { return await getAuth().getUser(q); } catch (_) {} }
  const s = await db.collection('users').where('username', '==', q).limit(1).get();
  if (!s.empty) { try { return await getAuth().getUser(s.docs[0].id); } catch (_) {} }
  return null;
}

app.get('/api/admin/users/search', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const u = await findAuthUser(req.query.q);
    if (!u) return res.json({ user: null });
    const [profSnap, modSnap] = await Promise.all([db.doc(`users/${u.uid}`).get(), moderationRef(u.uid).get()]);
    const prof = profSnap.data() || {};
    // The reasons now live in user_moderation/{uid} (see moderationRef); the public document is
    // only still looked at for an account the startup clean-up has not reached yet.
    const mod = modSnap.exists ? (modSnap.data() || {}) : {};
    const [posts, bought, sold] = await Promise.all([
      countOf(db.collection('posts').where('authorId', '==', u.uid)),
      countOf(db.collection('orders').where('buyerId', '==', u.uid)),
      countOf(db.collection('orders').where('sellerId', '==', u.uid)),
    ]);
    res.json({ user: {
      uid: u.uid, email: u.email || '', disabled: u.disabled === true, isAdmin: !!(u.customClaims && u.customClaims.admin),
      createdAt: u.metadata.creationTime, lastSignIn: u.metadata.lastSignInTime,
      name: prof.displayName || prof.name || u.displayName || '', username: prof.username || '', isVerified: prof.isVerified === true,
      banned: prof.banned === true, bannedReason: mod.bannedReason || prof.bannedReason || '',
      sellingDisabled: prof.sellingDisabled === true, sellingDisabledReason: mod.sellingDisabledReason || prof.sellingDisabledReason || '', posts, bought, sold } });
  } catch (e) { console.error('user search', e.message); fail(res, 500, 'search failed'); }
});

// Give a tick free (verified:true) or take it away (verified:false). Normal ticks are paid by the person after approval.
app.post('/api/admin/users/:uid/verify', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const uid = req.params.uid;
  if (!okId(uid)) return fail(res, 400, 'bad id');
  try {
    const u = await db.doc(`users/${uid}`).get();
    if (!u.exists) return fail(res, 404, 'user not found');
    if (req.body && req.body.verified === true) await grantFree('USER', uid, uid, u.data().displayName || u.data().username, req.uid);
    else await revokeTick('USER', uid, req.uid);
    res.json({ ok: true });
  } catch (e) { console.error('verify user', e.message); fail(res, 500, 'failed'); }
});

// A lighter tier than ban(): the person keeps the whole app (messaging, buying, browsing, their
// existing orders) but cannot list a new personal product or receive a new order while this is on
// - see POST /api/products/save (listingWriter) and the sellerId checks in /api/orders/initialize and
// /api/orders/cart-initialize. Only their own personal selling - a Page they run is unaffected
// (that goes through the Page's ownerBanned instead, which POST /api/products/save reads).
app.post('/api/admin/users/:uid/selling', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const uid = req.params.uid;
  if (!okId(uid)) return fail(res, 400, 'bad id');
  const disabled = req.body && req.body.disabled === true;
  const note = clip(req.body && req.body.note, 300);
  if (disabled && note.length < 5) return fail(res, 400, 'reason required');
  try {
    const u = await db.doc(`users/${uid}`).get();
    if (!u.exists) return fail(res, 404, 'user not found');
    // The note first (so a reason is never lost), then the switch itself. See moderationRef below
    // for why the reason and the admin's own id are kept off the public profile.
    await moderationRef(uid).set(disabled
      ? { sellingDisabledReason: note, sellingDisabledBy: req.uid, sellingDisabledAt: nowMs() }
      : { sellingDisabledReason: '', sellingEnabledBy: req.uid, sellingEnabledAt: nowMs() }, { merge: true });
    await db.doc(`users/${uid}`).set(Object.assign(disabled
      ? { sellingDisabled: true, sellingDisabledAt: nowMs() }
      : { sellingDisabled: false, sellingEnabledAt: nowMs() },
      { sellingDisabledReason: FieldValue.delete(), sellingDisabledBy: FieldValue.delete() }), { merge: true });
    await marketStandingChanged([{ kind: 'sellers', id: uid, restricted: disabled }]);
    res.json({ ok: true });
  } catch (e) { console.error('selling toggle', e.message); fail(res, 500, 'failed'); }
});

// WHY an account was banned or stopped from selling, and WHICH admin did it, are kept here -
// user_moderation/{uid}, which firestore.rules gives no client any access to at all (it falls under
// the final "deny everything else" rule; only this server, through the Admin SDK, reads or writes
// it). They used to be written onto users/{uid} itself, next to the banned/sellingDisabled switches
// - and that document is readable by anyone, signed in or not. So anyone could read an admin's
// private note about another person ("fraud - reported by ..."), and could collect the uid of every
// account that holds admin power just by looking at who had ever banned somebody. The two switches
// themselves stay on the public document, where firestore.rules and the app read them. Security
// audit 2026-11-25; migrateModerationNotesOnce() (bottom of this file) moves the old ones across.
const moderationRef = (uid) => db.doc(`user_moderation/${uid}`);

// Marks (or clears) ownerBanned on every page this person owns, so firestore.rules can refuse new/
// changed listings from that page's own (still-unbanned) team the instant the owner is banned -
// without this, banning the owner never actually stopped their Page from still doing business.
// The flag lives on the page doc itself (not a cross-collection lookup from the rule) so the rule
// reads it for free off the same page document it already fetches for ownerId/adminIds.
// Answers with the ids of the Pages it marked (none if it could not).
async function syncPageOwnerBan(ownerId, banned) {
  try {
    const snap = await db.collection('pages').where('ownerId', '==', ownerId).select('ownerId').limit(50).get();
    if (snap.empty) return [];
    const batch = db.batch();
    snap.docs.forEach((d) => batch.update(d.ref, { ownerBanned: banned }));
    await batch.commit();
    return snap.docs.map((d) => d.id);
  } catch (e) { console.warn('syncPageOwnerBan', ownerId, e.message); return []; }
}

async function setBan(req, res, ban) {
  const uid = req.params.uid;
  if (!okId(uid)) return fail(res, 400, 'bad id');
  if (uid === req.uid) return fail(res, 400, 'you cannot ban yourself');
  const note = clip(req.body.note, 300);
  if (ban && note.length < 5) return fail(res, 400, 'reason required');
  try {
    const u = await getAuth().getUser(uid);
    if (u.customClaims && u.customClaims.admin) return fail(res, 400, 'cannot ban an admin');
    await getAuth().updateUser(uid, { disabled: ban });
    if (ban) await getAuth().revokeRefreshTokens(uid);
    // The reason and the admin's id go to user_moderation/{uid}, never onto the public profile (see
    // moderationRef above); the profile only carries the switch, and loses any old copy of the two.
    await moderationRef(uid).set(ban
      ? { bannedReason: note, bannedBy: req.uid, bannedAt: nowMs() }
      : { bannedReason: '', unbannedBy: req.uid, unbannedAt: nowMs() }, { merge: true });
    await db.doc(`users/${uid}`).set(Object.assign(ban
      ? { banned: true, bannedAt: nowMs() }
      : { banned: false, unbannedAt: nowMs() },
      { bannedReason: FieldValue.delete(), bannedBy: FieldValue.delete() }), { merge: true });
    const pageIds = (await syncPageOwnerBan(uid, ban)) || [];
    await marketStandingChanged([{ kind: 'sellers', id: uid, restricted: ban }, ...pageIds.map((id) => ({ kind: 'pages', id, restricted: ban }))]);
    res.json({ ok: true });
  } catch (e) { console.error('ban', e.message); fail(res, 400, 'user not found or update failed'); }
}
app.post('/api/admin/users/:uid/ban', adminLimit, adminAuth, adminAudit, (req, res) => setBan(req, res, true));
app.post('/api/admin/users/:uid/unban', adminLimit, adminAuth, adminAudit, (req, res) => setBan(req, res, false));

// Admin: send one harmless test push to confirm notifications are actually reaching this person's
// phone right now. Goes through notifyUser() exactly like a real order/chat alert would, so it
// automatically respects push_paused and only reaches a real registered device - never bypasses either.
app.post('/api/admin/users/:uid/test-notify', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const uid = req.params.uid;
  if (!okId(uid)) return fail(res, 400, 'bad id');
  try {
    const snap = await db.collection('device_tokens').where('uid', '==', uid).limit(1).get();
    if (snap.empty) return res.json({ ok: false, info: 'This person has no device registered for notifications right now.' });
    if (await isPushPaused()) return res.json({ ok: false, info: 'Push notifications are globally paused right now (App controls). Nothing was sent.' });
    await notifyUser(uid, { title: 'Test notification', body: 'This is a one-off test message from Salog support. If you can see this, push notifications are working on your phone.', extra: { type: 'social', kind: 'INFO' } });
    res.json({ ok: true, info: 'Sent.' });
  } catch (e) { console.error('test-notify', e.message); fail(res, 500, 'failed'); }
});

app.get('/api/admin/orders', adminReadLimit, adminAuth, async (req, res) => {
  const f = clip(req.query.f, 20);
  try {
    // with a filter: the 100 newest orders in that state (it was any 100 of them)
    const snap = ['LOCKED', 'REFUND_PENDING', 'DISPUTED', 'RELEASED', 'REFUNDED'].includes(f)
      ? { docs: await listInOrder('orders', 'escrowStatus', f, 'createdAt', 'desc', 100) }
      : await db.collection('orders').orderBy('createdAt', 'desc').limit(60).get();
    const rows = snap.docs.map((d) => { const o = d.data(); return { id: d.id, productTitle: o.productTitle || '', productImage: o.productImage || '',
      buyerName: o.buyerName || '', sellerName: o.sellerName || '', totalNgn: o.totalNgn || 0,
      status: o.status || '', escrowStatus: o.escrowStatus || '', createdAt: o.createdAt || 0,
      variant: o.variant || '', paymentMethod: o.paymentMethod || '' }; })
      .sort((a, b) => b.createdAt - a.createdAt);
    res.json({ orders: rows });
  } catch (e) { console.error('orders list', e.message); fail(res, 500, 'failed'); }
});

app.get('/api/admin/posts', adminReadLimit, adminAuth, async (req, res) => {
  try {
    // select() so the heavy base64 photos are NOT downloaded
    const snap = await db.collection('posts').orderBy('timestamp', 'desc').select('content', 'authorId', 'authorName', 'timestamp', 'mediaType', 'mediaUrlsJson').limit(60).get();
    res.json({ posts: snap.docs.map((d) => { const p = d.data(); return { id: d.id, content: clip(p.content, 140),
      authorId: p.authorId || '', authorName: p.authorName || '', timestamp: p.timestamp || 0,
      mediaType: p.mediaType || '', mediaUrl: firstMediaUrl(p.mediaUrlsJson) }; }) });
  } catch (e) { console.error('posts list', e.message); fail(res, 500, 'failed'); }
});


// ---------------------------------------------------------------
// BLUE TICK (paid, monthly). Order: the person applies -> an admin checks them by hand -> they pay -> the tick lasts
// `verifyDays` days and is removed automatically when it ends. Paying never skips the check.
// verifications/{u_<uid> | p_<pageId>}: { kind, subjectId, ownerId, status, details, approvedAt, expiresAt, ... }
// status: PENDING, APPROVED (may pay), ACTIVE, EXPIRED (may pay again), REJECTED, REVOKED
// ---------------------------------------------------------------
const DAY_MS = 24 * 3600 * 1000;
const verKey = (kind, id) => (kind === 'PAGE' ? 'p_' : 'u_') + id;
const verSubjectRef = (kind, id) => db.doc(kind === 'PAGE' ? `pages/${id}` : `users/${id}`);

// Who is this tick for? Returns { kind, id, ownerId, name } or throws a plain message.
async function verSubject(uid, kindRaw, idRaw) {
  const kind = kindRaw === 'PAGE' ? 'PAGE' : 'USER';
  if (kind === 'USER') {
    const u = await db.doc(`users/${uid}`).get();
    return { kind, id: uid, ownerId: uid, name: clip(u.exists ? (u.data().displayName || u.data().username) : '', 100) };
  }
  if (!okId(idRaw)) throw new Error('bad page');
  const p = await db.doc(`pages/${idRaw}`).get();
  if (!p.exists) throw new Error('page not found');
  if (p.data().ownerId !== uid) throw new Error('only the owner of the page can do this');
  return { kind, id: idRaw, ownerId: uid, name: clip(p.data().name, 100) };
}

async function setTick(kind, id, on) {
  try { await verSubjectRef(kind, id).update({ isVerified: on }); } catch (e) { console.warn('setTick', kind, id, e.message); }
}

function verPrice(cfg, kind) { return kind === 'PAGE' ? cfg.verifyPricePageNgn : cfg.verifyPriceUserNgn; }

function verView(v, cfg, kind) {
  const status = !v ? 'NONE' : (v.status === 'ACTIVE' && v.expiresAt > 0 && v.expiresAt <= nowMs()) ? 'EXPIRED' : v.status;
  return { status, expiresAt: v ? (v.expiresAt || 0) : 0, priceNgn: verPrice(cfg, kind), days: cfg.verifyDays, reason: v && v.status === 'REJECTED' ? clip(v.rejectReason, 200) : '' };
}

app.get('/api/verification/status', supportReadLimit, auth, async (req, res) => {
  try {
    const sub = await verSubject(req.uid, req.query.kind, req.query.id);
    const v = (await db.doc(`verifications/${verKey(sub.kind, sub.id)}`).get()).data();
    res.json(verView(v, await getSettings(), sub.kind));
  } catch (e) { fail(res, 400, e.message); }
});

app.post('/api/verification/apply', strictLimit, auth, async (req, res) => {
  try {
    const sub = await verSubject(req.uid, req.body.kind, req.body.id);
    const details = clip(req.body.details, 700);
    if (details.length < 20) return fail(res, 400, 'Please tell us a little more about yourself or your business (at least 20 letters).');
    const ref = db.doc(`verifications/${verKey(sub.kind, sub.id)}`);
    await db.runTransaction(async (tx) => {
      const cur = (await tx.get(ref)).data();
      if (cur && ['PENDING', 'APPROVED'].includes(cur.status)) throw new Error('You already have a request. Please wait for Salog.');
      if (cur && cur.status === 'ACTIVE' && !(cur.expiresAt > 0 && cur.expiresAt <= nowMs())) throw new Error('You are already verified.');
      tx.set(ref, { kind: sub.kind, subjectId: sub.id, ownerId: sub.ownerId, subjectName: sub.name, status: 'PENDING', details, appliedAt: nowMs(), rejectReason: '' }, { merge: true });
    });
    res.json({ ok: true });
  } catch (e) { fail(res, 400, e.message); }
});

app.post('/api/verification/pay', strictLimit, blockDuringMaintenance, auth, async (req, res) => {
  try {
    const sub = await verSubject(req.uid, req.body.kind, req.body.id);
    const cfg = await getSettings();
    const key = verKey(sub.kind, sub.id);
    const v = (await db.doc(`verifications/${key}`).get()).data();
    const view = verView(v, cfg, sub.kind);
    const renewSoon = view.status === 'ACTIVE' && view.expiresAt > 0 && view.expiresAt - nowMs() < 7 * DAY_MS;
    if (!(view.status === 'APPROVED' || view.status === 'EXPIRED' || renewSoon)) return fail(res, 400, view.status === 'ACTIVE' ? 'Your tick is still active. You can renew in the last 7 days.' : 'Salog has not approved your request yet.');
    // The price is the admin's to set (see ADMIN_ONLY_SETTINGS). Not set is not the same as free: the
    // line below gives the tick away at a price of 0, and an unset price (null) would have passed for it.
    if (feesNotSet(res, cfg, [sub.kind === 'PAGE' ? 'verifyPricePageNgn' : 'verifyPriceUserNgn'], 'Paying for the blue tick')) return;
    const priceNgn = verPrice(cfg, sub.kind);
    if (!(priceNgn > 0)) { await activateVerification(sub.kind, sub.id, sub.ownerId, cfg, 'FREE'); return res.json({ activated: true }); }
    const amountKobo = Math.round(priceNgn * 100);
    const reference = `VER-${Date.now()}-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
    const init = await paystack('POST', '/transaction/initialize', {
      email: req.email, amount: amountKobo, currency: 'NGN', reference,
      metadata: { kind: sub.kind, subjectId: sub.id, uid: req.uid, purpose: 'verification' },
    });
    if (!init.ok) return fail(res, 502, 'Payment could not start. Please try again.');
    await db.doc(`verification_payments/${reference}`).set({ kind: sub.kind, subjectId: sub.id, ownerId: sub.ownerId, amountKobo, status: 'INITIATED', createdAt: nowMs() });
    res.json({ reference, authorizationUrl: init.json.data.authorization_url, priceNgn });
  } catch (e) { fail(res, 400, e.message); }
});

// Gives (or extends) the tick. [payDocRef], when given, is the verification_payments document this
// activation is being paid for: it is read, checked to still be INITIATED, and marked PAID inside the
// SAME transaction that extends the tick - so one payment can extend it exactly once, however many
// times and however closely together this is called for it. Returns false when that payment had
// already been used (nothing is changed then).
// Before this, onVerificationPaid() read the payment, and only afterwards - in separate, unguarded
// writes - marked it PAID and extended the tick. Paystack delivers the same charge.success more than
// once as a matter of course, and reconcileVerifications() re-checks the same payments on a timer,
// so two of those running at the same moment both saw INITIATED and both added a full period: one
// payment, two (or more) periods of blue tick. Security audit 2026-11-25.
async function activateVerification(kind, id, ownerId, cfg, how, payRef, payDocRef) {
  const ref = db.doc(`verifications/${verKey(kind, id)}`);
  let notifyTo = null, until = 0, done = false;
  await db.runTransaction(async (tx) => {
    done = false;   // a transaction can be re-run from the top; only its last run counts
    const [curSnap, paySnap] = await Promise.all([tx.get(ref), payDocRef ? tx.get(payDocRef) : null]);   // all reads before any write
    if (payDocRef && (!paySnap.exists || paySnap.data().status !== 'INITIATED')) return;                  // this payment was already used
    const cur = curSnap.data() || {};
    const base = cur.status === 'ACTIVE' && cur.expiresAt > nowMs() ? cur.expiresAt : nowMs();
    until = cur.expiresAt === 0 && cur.status === 'ACTIVE' ? 0 : base + cfg.verifyDays * DAY_MS;
    tx.set(ref, { kind, subjectId: id, ownerId, status: 'ACTIVE', expiresAt: until, lastPaymentAt: nowMs(), lastPaymentRef: payRef || how, reminded: false }, { merge: true });
    if (payDocRef) tx.update(payDocRef, { status: 'PAID', paidAt: nowMs() });
    notifyTo = ownerId; done = true;
  });
  if (!done) return false;
  await setTick(kind, id, true);
  notifySocial(notifyTo, 'You are verified', until ? `Your blue tick is active until ${new Date(until).toLocaleDateString('en-GB')}.` : 'Your blue tick is active.');
  return true;
}

async function onVerificationPaid(data) {
  const ref = data.reference;
  const pRef = db.doc(`verification_payments/${ref}`);
  const snap = await pRef.get();
  if (!snap.exists) return;
  const p = snap.data();
  // EXPIRED: nobody paid within 48 hours and reconcileVerifications() stopped waiting. If the money
  // arrives after all, it still gives no tick (as before) - but it is no longer simply kept: it is
  // sent back, the same way as a payment of the wrong amount just below.
  const late = p.status === 'EXPIRED';
  if (p.status !== 'INITIATED' && !late) return;              // already handled
  if (late || data.currency !== 'NGN' || data.amount !== p.amountKobo) {
    // Claimed in a transaction for the same reason as above: only the one delivery that actually
    // moves the payment out of the status it was found in asks Paystack for the refund.
    const mine = await db.runTransaction(async (tx) => {
      const s = await tx.get(pRef);
      if (!s.exists || s.data().status !== p.status) return false;
      tx.update(pRef, { status: 'REFUND_NEEDED', paidKobo: data.amount || 0 });
      return true;
    });
    if (mine) await paystack('POST', '/refund', { transaction: ref }).catch(() => {});
    return;
  }
  const cfg = await getSettings();
  await activateVerification(p.kind, p.subjectId, p.ownerId, cfg, 'PAID', ref, pRef);
}

// Safety net: a payment whose webhook was lost; ticks that ran out; a reminder 3 days before the end.
async function reconcileVerifications() {
  const cfg = await getSettings();
  // Page by page (allDocs), not the first 20: an unpaid one stays INITIATED for 48 hours, so twenty
  // people who opened the payment and left were enough to hide every later payment behind them.
  for (const d of await allDocs(db.collection('verification_payments').where('status', '==', 'INITIATED'))) {
    const age = nowMs() - (d.data().createdAt || 0);
    if (age < 5 * 60 * 1000) continue;
    try {
      const v = await paystack('GET', `/transaction/verify/${encodeURIComponent(d.id)}`);
      if (v.ok && v.json.data && v.json.data.status === 'success') await onVerificationPaid(v.json.data);
      else if (age > 48 * 3600 * 1000 && !v.networkError) await d.ref.update({ status: 'EXPIRED' });
    } catch (e) { console.warn('verify payment', d.id, e.message); }
  }
  // Every active tick, not the first 300: with a fixed limit and no ordering the same 300 documents
  // came back every time, so from the 301st verified account on, a tick was never ended and never
  // reminded - it simply stayed, unpaid. A tick lasts weeks, so looking once an hour is plenty, and
  // keeps reading all of them from costing anything worth noticing.
  if (nowMs() - lastTickExpiryRunAt < 60 * 60 * 1000) return;
  lastTickExpiryRunAt = nowMs();
  for (const d of await allDocs(db.collection('verifications').where('status', '==', 'ACTIVE'), 20000)) {
    const v = d.data();
    if (!(v.expiresAt > 0)) continue;                         // 0 = given free by an admin, never ends
    try {                                                     // one tick failing must not stop the ones after it
      if (v.expiresAt <= nowMs()) {
        await d.ref.update({ status: 'EXPIRED' });
        await setTick(v.kind, v.subjectId, false);
        notifySocial(v.ownerId, 'Your blue tick ended', 'Open your profile to renew it and get it back.');
      } else if (v.expiresAt - nowMs() < 3 * DAY_MS && v.reminded !== true) {
        await d.ref.update({ reminded: true });
        notifySocial(v.ownerId, 'Your blue tick ends soon', `It ends on ${new Date(v.expiresAt).toLocaleDateString('en-GB')}. Renew to keep it.`);
      }
    } catch (e) { console.warn('blue tick expiry', d.id, e.message); }
  }
}
let lastTickExpiryRunAt = 0;   // when reconcileVerifications() last went through the active ticks (this server instance)

// ----- admin -----
app.get('/api/admin/verifications', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const want = ['PENDING', 'APPROVED', 'ACTIVE', 'EXPIRED'].includes(req.query.status) ? req.query.status : 'PENDING';
    // waiting applications: the 100 that have waited longest, the oldest first (it was any 100)
    const snap = want === 'PENDING' ? { docs: await listInOrder('verifications', 'status', want, 'appliedAt', 'asc', 100) }
      : await db.collection('verifications').where('status', '==', want).limit(100).get();
    res.json({ items: snap.docs.map((d) => { const v = d.data(); return { key: d.id, kind: v.kind, subjectId: v.subjectId, ownerId: v.ownerId, name: clip(v.subjectName, 100),
      details: clip(v.details, 700), appliedAt: v.appliedAt || 0, expiresAt: v.expiresAt || 0, status: v.status }; }) });
  } catch (e) { console.error('verifications list', e.message); fail(res, 500, 'failed'); }
});

async function verAdminAction(req, res, fn) {
  const key = req.params.key;
  if (!okId(key) || !/^[up]_/.test(key)) return fail(res, 400, 'bad id');
  try {
    const ref = db.doc(`verifications/${key}`);
    const v = (await ref.get()).data();
    if (!v) return fail(res, 404, 'not found');
    await fn(ref, v);
    res.json({ ok: true });
  } catch (e) { console.error('verification action', e.message); fail(res, 500, 'failed'); }
}
app.post('/api/admin/verifications/:key/approve', adminLimit, adminAuth, adminAudit, (req, res) => verAdminAction(req, res, async (ref, v) => {
  // a page that already paid and only changed its name gets its tick (and its paid time) back, no second payment
  if (v.restoreOnApprove === true && (v.paidUntil === 0 || v.paidUntil > nowMs())) {
    await ref.update({ status: 'ACTIVE', expiresAt: v.paidUntil, approvedAt: nowMs(), approvedBy: req.uid, restoreOnApprove: false });
    await setTick(v.kind, v.subjectId, true);
    notifySocial(v.ownerId, 'Your blue tick is back', 'Salog checked the new name of your page.');
    return;
  }
  await ref.update({ status: 'APPROVED', approvedAt: nowMs(), approvedBy: req.uid });
  const price = verPrice(await getSettings(), v.kind);
  notifySocial(v.ownerId, 'Your request was approved', price > 0 ? `Open your profile and pay ${naira0(price)} to get your blue tick.` : 'Open your profile to get your blue tick.');
}));
app.post('/api/admin/verifications/:key/reject', adminLimit, adminAuth, adminAudit, (req, res) => verAdminAction(req, res, async (ref, v) => {
  await ref.update({ status: 'REJECTED', rejectReason: clip(req.body.reason, 200) || 'We could not confirm your details.', rejectedAt: nowMs() });
  notifySocial(v.ownerId, 'Blue tick request', 'We could not approve your request this time. Open your profile to see why.');
}));
// A tick given free by Salog (partners, staff). It never ends until an admin removes it.
async function grantFree(kind, id, ownerId, name, adminUid) {
  await db.doc(`verifications/${verKey(kind, id)}`).set({ kind, subjectId: id, ownerId, subjectName: name || '', status: 'ACTIVE', expiresAt: 0, approvedAt: nowMs(), approvedBy: adminUid, lastPaymentRef: 'FREE_BY_ADMIN' }, { merge: true });
  await setTick(kind, id, true);
}
async function revokeTick(kind, id, adminUid) {
  await db.doc(`verifications/${verKey(kind, id)}`).set({ kind, subjectId: id, status: 'REVOKED', revokedAt: nowMs(), revokedBy: adminUid }, { merge: true });
  await setTick(kind, id, false);
}
app.post('/api/admin/verifications/:key/revoke', adminLimit, adminAuth, adminAudit, (req, res) => verAdminAction(req, res, async (ref, v) => { await revokeTick(v.kind, v.subjectId, req.uid); }));


// ---------------------------------------------------------------
// PAGES: team (editors) and a push to followers when the page posts.
// ---------------------------------------------------------------
const pageLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(20), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });


// Creating a page goes through the server so it can enforce what the database rules cannot:
// a limit per person, reserved names (nobody poses as Salog), and a handle that is really unique.
const RESERVED_HANDLES = new Set(['salog', 'admin', 'administrator', 'support', 'help', 'official', 'moderator', 'staff', 'team', 'security', 'billing', 'payments', 'paystack', 'root', 'system']);
app.post('/api/pages/create', strictLimit, blockDuringPagesCreationPaused, auth, async (req, res) => {
  try {
    const b = req.body || {};
    const name = clip(b.name, 60), handle = clip(b.handle, 40).toLowerCase().replace(/^@/, '');
    if (name.length < 2) return fail(res, 400, 'Write the page name (at least 2 letters).');
    if (!/^[a-z0-9_.]{3,30}$/.test(handle)) return fail(res, 400, 'The handle must be 3 to 30 letters, numbers, dots or underscores, with no spaces.');
    // req.isAdmin, not the bare admin claim: the claim alone is not what makes someone an admin
    // anywhere else on this server (see auth() - the ADMIN_EMAILS allow-list also has to agree).
    const isAdminUser = req.isAdmin === true;
    if (!isAdminUser && (RESERVED_HANDLES.has(handle) || pageNameReserved(handle) || pageNameReserved(name))) return fail(res, 400, 'This name is reserved. Please choose another one.');
    const u = await db.doc(`users/${req.uid}`).get();
    const ownerData = u.exists ? (u.data() || {}) : {};
    const ownerName = shownName([ownerData.displayName], isAdminUser || ownerData.isVerified === true) || clip(ownerData.username, 80);
    const pageRef = db.collection('pages').doc();
    const hRef = db.doc(`page_handles/${handle}`);
    const myPagesQuery = db.collection('pages').where('ownerId', '==', req.uid).limit(10);
    try {
      // Re-check the cap AND write inside one transaction - same guard as the team-add/promote
      // endpoint just below. Checking "mine.size >= 3" before the transaction (as this used to)
      // left a gap: several fast create calls could all read "2 pages so far" before any of them
      // committed, and all go through, landing someone past the stated "up to 3 pages" limit.
      await db.runTransaction(async (tx) => {
        if ((await tx.get(hRef)).exists) throw new Error('taken');
        const mine = await tx.get(myPagesQuery);
        if (mine.size >= 3) throw new Error('cap');
        tx.set(hRef, { pageId: pageRef.id, ownerId: req.uid });
        tx.set(pageRef, {
          name, handle, category: clip(b.category, 40) || 'Other', bio: clip(b.bio, 500), avatarUrl: ownPageImageOrEmpty(b.avatarUrl, req.uid), coverUrl: ownPageImageOrEmpty(b.coverUrl, req.uid),
          ownerId: req.uid, ownerName, isVerified: false, createdAt: nowMs(),
          whatsapp: String(b.whatsapp || '').replace(/\D/g, '').slice(0, 15), city: clip(b.city, 60), hours: clip(b.hours, 80),
        });
      });
    } catch (e) {
      if (e && e.message === 'taken') return fail(res, 400, 'This handle is already used. Choose another one.');
      if (e && e.message === 'cap') return fail(res, 400, 'You can have up to 3 pages.');
      throw e;
    }
    res.json({ id: pageRef.id });
  } catch (e) {
    console.error('page create', e.message); fail(res, 500, 'The page could not be created. Try again.');
  }
});

// Who is actually on a Page's team (adminIds/editorIds) lives in pages/{pageId}/team/roster, not on
// the page document itself (see the big comment on it in firestore.rules - task #164). [team] is
// that roster document's data (or {} if the page has no team yet - a brand-new page has none at all,
// see /api/pages/create below).
const pageRole = (pg, team, uid) => pg.ownerId === uid ? 'OWNER' : (Array.isArray(team?.adminIds) && team.adminIds.includes(uid)) ? 'ADMIN' : (Array.isArray(team?.editorIds) && team.editorIds.includes(uid)) ? 'EDITOR' : '';
const pageTeamRef = (pageId) => db.doc(`pages/${pageId}`).collection('team').doc('roster');
// A record of who changed what on a page (written by the server only). The owner and admins can read it.
const pageAudit = (pageId, actorId, action, detail) => db.collection('page_audit').add({ pageId, actorId, action, detail: clip(detail, 300), at: nowMs() }).catch(() => {});
// A Page's name is shown wherever the Page acts - as the author of a comment, in a push, in search.
// None of its words may contain "salog" - nor may words next to each other spell it ("Sa Log
// Official", "Sa-Log Support") - read through look-alike letters and spelt-out letters the
// same way a person's name is (a plain /salog/i test was all there was: "Sаlog Support" with a
// Cyrillic а, or "S.a.l.o.g", went straight through), and it may not be NOTHING BUT one reserved
// word ("Support", "Admin", "Official"...). Deliberately not the whole person-name rule: a real
// business is very often called "... Security", "... Payments" or "... Systems". The same test is
// applied to a new Page's @handle. Security audit 2026-11-25.
const pageNameReserved = (name) => {
  const words = foldedWords(name);
  const all = words.join('');
  return words.some((t) => t.includes('salog')) || joinedRuns(words, 5).includes('salog')
    || RESERVED_EXACT.has(all) || RESERVED_WORDS.includes(all);
};
const nameOkForPage = (name, isAdminUser) => isAdminUser || !pageNameReserved(name);
// A page's photo must be a file the acting person uploaded to OUR storage, in their own folder -
// never an arbitrary external URL - same rule already applied to a group's avatar (groupMediaOk
// in firestore.rules). A mismatch is silently dropped to '' rather than failing the whole
// request, matching how this field has always behaved here.
function ownPageImageOrEmpty(v, uid) {
  const u = clip(v, 600);
  if (u === '') return '';
  const cfg = r2Config();
  const prefix = cfg ? `${cfg.publicUrl}/images/${uid}/` : null;
  return (prefix && u.length <= 400 && u.startsWith(prefix)) ? u : '';
}

async function loadPage(req, res) {
  if (!okId(req.params.id)) { fail(res, 400, 'bad id'); return null; }
  const ref = db.doc(`pages/${req.params.id}`);
  const teamRef = pageTeamRef(req.params.id);
  const [snap, teamSnap] = await Promise.all([ref.get(), teamRef.get()]);
  if (!snap.exists) { fail(res, 404, 'page not found'); return null; }
  const pg = snap.data();
  const team = teamSnap.exists ? teamSnap.data() : {};
  return { ref, teamRef, pg, team, role: pageRole(pg, team, req.uid) };
}

// Your role on this page, and (for the owner and admins) the team.
app.get('/api/pages/:id/team', pageLimit, auth, async (req, res) => {
  try {
    const p = await loadPage(req, res); if (!p) return;
    if (!p.role) return res.json({ role: '', members: [] });
    let members = [];
    if (p.role === 'OWNER' || p.role === 'ADMIN') {
      const list = [...(p.team.adminIds || []).slice(0, 10).map((uid) => ({ uid, role: 'ADMIN' })), ...(p.team.editorIds || []).slice(0, 10).map((uid) => ({ uid, role: 'EDITOR' }))];
      const snaps = list.length ? await db.getAll(...list.map((m) => db.doc(`users/${m.uid}`)), { fieldMask: ['displayName', 'fullName', 'username'] }) : [];
      members = list.map((m, i) => { const d = snaps[i].data() || {}; return { uid: m.uid, role: m.role, name: clip(d.displayName || d.fullName, 60), username: clip(d.username, 40) }; });
    }
    res.json({ role: p.role, members });
  } catch (e) { console.error('page team', e.message); fail(res, 500, 'failed'); }
});

// Owner: add / remove / change role of anyone. Admin: add and remove Editors only. Only the server
// writes the team - always via set(..., {merge:true}) rather than update(), since a page with no
// team yet (every brand-new page - see /api/pages/create) has no team/roster document at all until
// its first admin/editor is added, and update() would throw on a document that does not exist yet.
app.post('/api/pages/:id/team', pageLimit, auth, async (req, res) => {
  try {
    const p = await loadPage(req, res); if (!p) return;
    const action = req.body.action;
    // Anyone on the team may take THEMSELVES off it (28 November 2026). A person is put on a team by
    // their @username, without being asked - and until now only the owner (or, for an editor, an admin)
    // could take them off again, so somebody added to a page they wanted nothing to do with could not leave.
    const leaving = action === 'remove' && clip(req.body.uid, 128) === req.uid && (p.role === 'ADMIN' || p.role === 'EDITOR');
    if (p.role !== 'OWNER' && p.role !== 'ADMIN' && !leaving) return fail(res, 403, 'Only the owner or an admin can change the team.');
    const pg = p.pg, admins = Array.isArray(p.team.adminIds) ? p.team.adminIds : [], editors = Array.isArray(p.team.editorIds) ? p.team.editorIds : [];
    if (action === 'remove' || action === 'setrole') {
      const uid = clip(req.body.uid, 128);
      if (!okId(uid)) return fail(res, 400, 'bad person');
      const current = admins.includes(uid) ? 'ADMIN' : editors.includes(uid) ? 'EDITOR' : '';
      if (!current) return fail(res, 404, 'This person is not in the team.');
      if (p.role === 'ADMIN' && current !== 'EDITOR' && !leaving) return fail(res, 403, 'Only the owner can change an admin.');
      if (action === 'remove') {
        await p.teamRef.set({ adminIds: FieldValue.arrayRemove(uid), editorIds: FieldValue.arrayRemove(uid) }, { merge: true });
        await pageAudit(req.params.id, req.uid, leaving ? 'TEAM_LEAVE' : 'TEAM_REMOVE', uid);
        // (whoever left tells the owner; whoever was removed is told)
        if (leaving) notifySocial(pg.ownerId, 'Someone left your page team', `A member of ${clip(pg.name, 60)}'s team left it. Open the page to see who is on the team now.`);
        else notifySocial(uid, 'Removed from a page team', `${clip(pg.name, 60)} removed you from its team.`);
      } else {
        if (p.role !== 'OWNER') return fail(res, 403, 'Only the owner can change roles.');
        const role = req.body.role === 'ADMIN' ? 'ADMIN' : 'EDITOR';
        if (role === current) return res.json({ ok: true });
        // Re-check the cap AND write inside one transaction - two fast taps on "promote" (or one
        // tap each from two devices) must never both read "room for one more" and both go
        // through, landing the page one admin/editor over its stated limit.
        try {
          await db.runTransaction(async (tx) => {
            const d = (await tx.get(p.teamRef)).data() || {};
            const admins2 = Array.isArray(d.adminIds) ? d.adminIds : [], editors2 = Array.isArray(d.editorIds) ? d.editorIds : [];
            if (role === 'ADMIN' && admins2.length >= 3) throw new Error('A page can have up to 3 admins.');
            if (role === 'EDITOR' && editors2.length >= 5) throw new Error('A page can have up to 5 editors.');
            tx.set(p.teamRef, role === 'ADMIN' ? { editorIds: FieldValue.arrayRemove(uid), adminIds: FieldValue.arrayUnion(uid) } : { adminIds: FieldValue.arrayRemove(uid), editorIds: FieldValue.arrayUnion(uid) }, { merge: true });
          });
        } catch (e) { return fail(res, 400, e.message); }
        await pageAudit(req.params.id, req.uid, 'TEAM_ROLE', `${uid} -> ${role}`);
        notifySocial(uid, 'Your page role changed', `${clip(pg.name, 60)} made you ${role === 'ADMIN' ? 'an admin' : 'an editor'}.`);
      }
      return res.json({ ok: true });
    }
    // add
    const role = req.body.role === 'ADMIN' ? 'ADMIN' : 'EDITOR';
    if (role === 'ADMIN' && p.role !== 'OWNER') return fail(res, 403, 'Only the owner can add an admin.');
    const name = clip(req.body.username, 40).toLowerCase().replace(/^@/, '');
    if (!/^[a-z0-9_.]{3,30}$/.test(name)) return fail(res, 400, 'Write the @username of the person.');
    const u = await db.doc(`usernames/${name}`).get();
    if (!u.exists) return fail(res, 404, 'No one has the username @' + name);
    const uid = u.data().uid;
    if (uid === pg.ownerId) return fail(res, 400, 'This is the owner of the page.');
    // Not across a block, in either direction: someone who blocked the person adding them (or was blocked
    // by them) is not put on their team. The answer does not say which of the two it is.
    if (await isBlockedPair(req.uid, uid)) return fail(res, 400, 'This person cannot be added to the team.');
    // Same re-check-and-write-in-one-transaction guard as promoting above, so two fast taps on
    // "add" (even adding two different people at once) can't both slip in under the cap.
    try {
      await db.runTransaction(async (tx) => {
        const d = (await tx.get(p.teamRef)).data() || {};
        const admins2 = Array.isArray(d.adminIds) ? d.adminIds : [], editors2 = Array.isArray(d.editorIds) ? d.editorIds : [];
        if (admins2.includes(uid) || editors2.includes(uid)) throw new Error('@' + name + ' is already in the team.');
        if (role === 'ADMIN' && admins2.length >= 3) throw new Error('A page can have up to 3 admins.');
        if (role === 'EDITOR' && editors2.length >= 5) throw new Error('A page can have up to 5 editors.');
        tx.set(p.teamRef, role === 'ADMIN' ? { adminIds: FieldValue.arrayUnion(uid) } : { editorIds: FieldValue.arrayUnion(uid) }, { merge: true });
      });
    } catch (e) { return fail(res, 400, e.message); }
    await pageAudit(req.params.id, req.uid, 'TEAM_ADD', `@${name} as ${role}`);
    notifySocial(uid, 'You joined a page team', `${clip(pg.name, 60)} added you as ${role === 'ADMIN' ? 'an admin' : 'an editor'}.`);
    res.json({ ok: true });
  } catch (e) { console.error('page team change', e.message); fail(res, 500, 'failed'); }
});

// A Page's new name, onto every listing of it. A listing carries the name of the Page it was saved
// under (pageName), and orders, their notifications and the marketplace's search take the name from
// the listing - so until 27 November 2026 a renamed Page's listings kept its old name everywhere but
// on the phone's own cards (which look the name up). One write per listing; a rename is rare.
async function renamePageListings(pageId, name) {
  const docs = await allDocs(db.collection('products').where('pageId', '==', pageId), 5000);
  for (let i = 0; i < docs.length; i += 400) {
    const batch = db.batch();
    docs.slice(i, i + 400).forEach((d) => batch.update(d.ref, { pageName: name }));
    await batch.commit();
  }
  return docs.length;
}
// Owner or admin: change the page. Every change is recorded. A verified page that changes its name loses the tick until Salog checks it again.
app.post('/api/pages/:id/update', pageLimit, auth, async (req, res) => {
  try {
    const p = await loadPage(req, res); if (!p) return;
    if (p.role !== 'OWNER' && p.role !== 'ADMIN') return fail(res, 403, 'Only the owner or an admin can change the page.');
    const b = req.body || {}, pg = p.pg, upd = {}, changed = [];
    const isAdminUser = req.isAdmin === true;   // see /api/pages/create
    if (b.name !== undefined) {
      const name = clip(b.name, 60);
      if (name.length < 2) return fail(res, 400, 'Write the page name (at least 2 letters).');
      // Only a name that is actually being CHANGED is checked: a page keeps the name it already has
      // when it is sent back unchanged alongside some other edit.
      if (name !== pg.name && !nameOkForPage(name, isAdminUser)) return fail(res, 400, 'This name is reserved. Please choose another one.');
      if (name !== pg.name) { upd.name = name; changed.push(`name "${clip(pg.name, 40)}" -> "${clip(name, 40)}"`); }
    }
    if (b.category !== undefined) { const v = clip(b.category, 40) || 'Other'; if (v !== pg.category) { upd.category = v; changed.push('category'); } }
    if (b.bio !== undefined) { const v = clip(b.bio, 500); if (v !== (pg.bio || '')) { upd.bio = v; changed.push('bio'); } }
    // A picture sent back as it already is stays: the app sends both with every edit. Only a NEW one has
    // to be a file the person changing it put up themselves. Until 28 November 2026 the one already there
    // was tested as if it were new - against the folder of whoever was editing - so the first time an
    // admin (or a new owner, after the page changed hands) saved any change at all, the photo and the
    // cover the owner had put up were both wiped.
    const samePicture = (sent, has) => typeof sent === 'string' && sent === (has || '');
    if (b.avatarUrl !== undefined && !samePicture(b.avatarUrl, pg.avatarUrl)) { const v = ownPageImageOrEmpty(b.avatarUrl, req.uid); if (v !== (pg.avatarUrl || '')) { upd.avatarUrl = v; changed.push('photo'); } }
    if (b.coverUrl !== undefined && !samePicture(b.coverUrl, pg.coverUrl)) { const v = ownPageImageOrEmpty(b.coverUrl, req.uid); if (v !== (pg.coverUrl || '')) { upd.coverUrl = v; changed.push('cover'); } }
    if (b.whatsapp !== undefined) { const v = String(b.whatsapp || '').replace(/\D/g, '').slice(0, 15); if (v !== (pg.whatsapp || '')) { upd.whatsapp = v; changed.push('contact'); } }
    if (b.city !== undefined) { const v = clip(b.city, 60); if (v !== (pg.city || '')) { upd.city = v; changed.push('city'); } }
    if (b.hours !== undefined) { const v = clip(b.hours, 80); if (v !== (pg.hours || '')) { upd.hours = v; changed.push('hours'); } }
    if (b.isHidden !== undefined) { const v = b.isHidden === true; if (v !== (pg.isHidden === true)) { upd.isHidden = v; changed.push(v ? 'paused' : 'resumed'); } }
    if (b.pinnedPostId !== undefined) {
      const id = clip(b.pinnedPostId, 200);
      if (id) {
        const post = okId(id) ? await db.doc(`posts/${id}`).get() : null;
        if (!post || !post.exists || post.data().pageId !== req.params.id) return fail(res, 400, 'post not found');
      }
      if (id !== (pg.pinnedPostId || '')) { upd.pinnedPostId = id; changed.push(id ? 'pinned a post' : 'unpinned a post'); }
    }
    if (!changed.length) return res.json({ ok: true });
    let lostTick = false;
    if (upd.name && pg.isVerified === true) {
      upd.isVerified = false; lostTick = true;
      const vRef = db.doc(`verifications/${verKey('PAGE', req.params.id)}`);
      const v = (await vRef.get()).data();
      await vRef.set({ kind: 'PAGE', subjectId: req.params.id, ownerId: pg.ownerId, subjectName: upd.name, status: 'PENDING', appliedAt: nowMs(), rejectReason: '',
        details: `The page name changed to "${upd.name}". Please check it again. The tick comes back when you approve.`,
        restoreOnApprove: true, paidUntil: v && v.status === 'ACTIVE' ? (v.expiresAt || 0) : 0 }, { merge: true });
    }
    await p.ref.update(upd);
    // (a listing that keeps the old name for now is put right by the next rename, or by saving it)
    if (upd.name) await renamePageListings(req.params.id, clip(upd.name, 100)).catch((e) => console.warn('page rename: its listings keep the old name', req.params.id, e.message));
    await pageAudit(req.params.id, req.uid, 'UPDATE', changed.join(', ') + (lostTick ? ' (tick removed until Salog checks the new name)' : ''));
    res.json({ ok: true, lostTick });
  } catch (e) { console.error('page update', e.message); fail(res, 500, 'The change could not be saved. Try again.'); }
});

// Owner: delete the page for good. The handle is freed; products go back to being the seller's own.
app.post('/api/pages/:id/delete', pageLimit, auth, async (req, res) => {
  try {
    const p = await loadPage(req, res); if (!p) return;
    if (p.role !== 'OWNER') return fail(res, 403, 'Only the owner can delete the page.');
    if (clip(req.body.confirmHandle, 40).toLowerCase() !== String(p.pg.handle || '').toLowerCase()) return fail(res, 400, 'Write the page handle to confirm.');
    const handle = String(p.pg.handle || '').toLowerCase();
    if (/^[a-z0-9_.]{3,30}$/.test(handle)) await db.doc(`page_handles/${handle}`).delete().catch(() => {});
    await detachPageListings(req.params.id);
    // Posts and conversations only point AT this page (a pageId field), they don't sit under it
    // in Firestore, so recursiveDelete(p.ref) below would never reach them - without this, a
    // deleted page's posts kept showing in the feed forever, and a visitor could keep messaging a
    // thread nobody on the page's side could ever read or reply to again. recursiveDelete on each
    // post also correctly takes its own comments subcollection with it.
    await removePagePostsAndThreads(req.params.id);
    await db.doc(`verifications/${verKey('PAGE', req.params.id)}`).delete().catch(() => {});
    await db.recursiveDelete(p.ref);
    await pageAudit(req.params.id, req.uid, 'DELETE', clip(p.pg.name, 60));
    res.json({ ok: true });
  } catch (e) { console.error('page delete', e.message); fail(res, 500, 'The page could not be deleted. Try again.'); }
});

// What a deleted page leaves behind, for the owner's delete above and the admin's below - however much
// of it there is. Each read used to take 400 and stop (28 November 2026): of a page with more, the rest
// stayed - listings still marked as the shop of a page that no longer existed, posts still in the
// feed, threads nobody could answer. Each step now repeats until a read comes back empty (what was
// handled no longer matches the read), up to a bound.
async function detachPageListings(pageId) {
  for (let round = 0; round < 25; round++) {
    const prods = await db.collection('products').where('pageId', '==', pageId).limit(400).get();
    if (prods.empty) return;
    const batch = db.batch();
    prods.docs.forEach((d) => batch.update(d.ref, { isPageShop: false, pageId: null, pageName: null }));
    await batch.commit();
  }
}
// A page that changes hands: every listing under it that is not sold by `keepSellerId` (the new owner)
// stops being the page's - see the accept route. Unlike the delete above, some may rightly stay, so
// the listings are gone through once, in the order of their ids. Answers how many were taken off.
async function detachListingsNotOf(pageId, keepSellerId) {
  let last = null, moved = 0;
  for (let round = 0; round < 50; round++) {
    let q = db.collection('products').where('pageId', '==', pageId).orderBy('__name__').limit(400);
    if (last) q = q.startAfter(last);
    const snap = await q.get();
    if (snap.empty) break;
    const theirs = snap.docs.filter((d) => (d.data() || {}).sellerId !== keepSellerId);
    if (theirs.length) {
      const batch = db.batch();
      theirs.forEach((d) => batch.update(d.ref, { isPageShop: false, pageId: null, pageName: null }));
      await batch.commit();
      moved += theirs.length;
    }
    last = snap.docs[snap.docs.length - 1];
    if (snap.size < 400) break;
  }
  return moved;
}
async function removePagePostsAndThreads(pageId) {
  for (let round = 0; round < 25; round++) {
    const posts = await db.collection('posts').where('pageId', '==', pageId).limit(400).get();
    if (posts.empty) break;
    // (their pictures and videos too - while the page and its team can still be read: see deleteVideoOfPost)
    for (const d of posts.docs) { await deleteVideoOfPost(d.data()); await db.recursiveDelete(d.ref); }
  }
  for (let round = 0; round < 25; round++) {
    const convs = await db.collection('pageConversations').where('pageId', '==', pageId).limit(400).get();
    if (convs.empty) break;
    for (const d of convs.docs) await db.recursiveDelete(d.ref);
  }
  // A request to give the page to someone, still unanswered, goes with the page: it stayed, and showed
  // in that person's list as a page they could still accept.
  await db.doc(`page_transfers/${pageId}`).delete().catch(() => {});
}

// Owner: ASK another person (by @username) to take the page over - nothing changes until they accept
// it (see /api/page-transfers/:pageId/accept below). This used to move the page and wipe its team
// the instant it was called, with no say from the other side at all: the "new owner" could simply
// wake up owning a page (and its old team simply wake up removed from one) they never agreed to,
// with no way to undo it from their side. A second call to this (to a different @username, or the
// same one again) just replaces whatever request was still pending.
app.post('/api/pages/:id/transfer', strictLimit, auth, async (req, res) => {
  try {
    const p = await loadPage(req, res); if (!p) return;
    if (p.role !== 'OWNER') return fail(res, 403, 'Only the owner can give the page to someone else.');
    if (clip(req.body.confirmHandle, 40).toLowerCase() !== String(p.pg.handle || '').toLowerCase()) return fail(res, 400, 'Write the page handle to confirm.');
    const name = clip(req.body.username, 40).toLowerCase().replace(/^@/, '');
    if (!/^[a-z0-9_.]{3,30}$/.test(name)) return fail(res, 400, 'Write the @username of the new owner.');
    const u = await db.doc(`usernames/${name}`).get();
    if (!u.exists) return fail(res, 404, 'No one has the username @' + name);
    const newOwner = u.data().uid;
    if (newOwner === req.uid) return fail(res, 400, 'You already own this page.');
    const theirs = await db.collection('pages').where('ownerId', '==', newOwner).limit(10).get();
    if (theirs.size >= 3) return fail(res, 400, 'This person already has 3 pages.');
    const nu = await db.doc(`users/${newOwner}`).get(); const nud = nu.exists ? nu.data() : {};
    const meSnap = await db.doc(`users/${req.uid}`).get(); const me = meSnap.data() || {};
    await db.doc(`page_transfers/${req.params.id}`).set({
      pageId: req.params.id, pageName: clip(p.pg.name, 80), pageHandle: String(p.pg.handle || ''),
      fromUid: req.uid, fromName: shownName([me.fullName, me.displayName], req.isAdmin || me.isVerified === true) || clip(me.username, 60) || 'Someone',
      toUid: newOwner, toUsername: name, toName: shownName([nud.fullName, nud.displayName], nud.isVerified === true) || clip(nud.username || name, 60),
      createdAt: nowMs(),
    });
    await pageAudit(req.params.id, req.uid, 'TRANSFER_REQUEST', `to @${name}`);
    notifySocial(newOwner, 'Someone wants to give you a page', `${clip(p.pg.name, 60)} - open Pages to accept or decline.`);
    res.json({ ok: true, pending: true });
  } catch (e) { console.error('page transfer request', e.message); fail(res, 500, 'failed'); }
});

// Owner/admin: is a transfer currently waiting on someone else's answer?
app.get('/api/pages/:id/transfer', pageLimit, auth, async (req, res) => {
  try {
    const p = await loadPage(req, res); if (!p) return;
    if (p.role !== 'OWNER' && p.role !== 'ADMIN') return fail(res, 403, 'not allowed');
    const snap = await db.doc(`page_transfers/${req.params.id}`).get();
    if (!snap.exists) return res.json({ pending: false });
    const t = snap.data();
    res.json({ pending: true, toUsername: t.toUsername || '', toName: t.toName || '', createdAt: t.createdAt || 0 });
  } catch (e) { console.error('page transfer status', e.message); fail(res, 500, 'failed'); }
});

// Owner: change your mind before the other person has answered.
app.post('/api/pages/:id/transfer/cancel', pageLimit, auth, async (req, res) => {
  try {
    const p = await loadPage(req, res); if (!p) return;
    if (p.role !== 'OWNER') return fail(res, 403, 'Only the owner can cancel this.');
    const ref = db.doc(`page_transfers/${req.params.id}`);
    const snap = await ref.get();
    if (snap.exists) {
      await ref.delete();
      await pageAudit(req.params.id, req.uid, 'TRANSFER_CANCEL', `was to @${clip(snap.data().toUsername, 40)}`);
    }
    res.json({ ok: true });
  } catch (e) { console.error('page transfer cancel', e.message); fail(res, 500, 'failed'); }
});

// Recipient: every page someone currently wants to give you.
app.get('/api/page-transfers/incoming', pageLimit, auth, async (req, res) => {
  try {
    const snap = await db.collection('page_transfers').where('toUid', '==', req.uid).limit(20).get();
    const items = snap.docs.map((d) => {
      const t = d.data();
      return { pageId: t.pageId, pageName: t.pageName || '', pageHandle: t.pageHandle || '', fromName: t.fromName || 'Someone', createdAt: t.createdAt || 0 };
    }).sort((a, b) => b.createdAt - a.createdAt);
    res.json({ items });
  } catch (e) { console.error('page transfers incoming', e.message); fail(res, 500, 'failed'); }
});

// Recipient accepts: this is the only place the page's ownerId actually changes hands now. Re-checks
// the 3-page cap at THIS moment (not just when the request was sent - time has passed, and the person
// could have picked up more pages, or had another one given to them, in the meantime).
app.post('/api/page-transfers/:pageId/accept', strictLimit, auth, async (req, res) => {
  try {
    if (!okId(req.params.pageId)) return fail(res, 400, 'bad id');
    const tRef = db.doc(`page_transfers/${req.params.pageId}`);
    const tSnap = await tRef.get();
    if (!tSnap.exists) return fail(res, 404, 'This request is no longer there.');
    const t = tSnap.data();
    if (t.toUid !== req.uid) return fail(res, 403, 'This request is not addressed to you.');
    const theirs = await db.collection('pages').where('ownerId', '==', req.uid).limit(10).get();
    if (theirs.size >= 3) return fail(res, 400, 'You already have 3 pages. Give one away first, or decline this one.');
    const pRef = db.doc(`pages/${t.pageId}`);
    const pSnap = await pRef.get();
    if (!pSnap.exists) { await tRef.delete(); return fail(res, 404, 'This page no longer exists.'); }
    const pg = pSnap.data();
    // Only from the person who owns the page NOW. A request is kept until it is answered; if the page
    // has since come to belong to someone else, the one who asked has nothing left to give.
    if (pg.ownerId !== t.fromUid) { await tRef.delete(); return fail(res, 404, 'This request is no longer there.'); }
    const teamRef = pageTeamRef(t.pageId);
    const teamSnap = await teamRef.get();
    const nu = await db.doc(`users/${req.uid}`).get(); const nud = nu.exists ? nu.data() : {};
    // The team is wiped by this transfer (see the delete below) - collect who they were BEFORE that
    // happens, so each former admin/editor can be told why they just lost access, instead of just
    // finding the page gone next time they open it.
    const oldTeam = teamSnap.exists ? teamSnap.data() : {};
    const formerTeam = [...(Array.isArray(oldTeam.adminIds) ? oldTeam.adminIds : []), ...(Array.isArray(oldTeam.editorIds) ? oldTeam.editorIds : [])];
    const handle = String(pg.handle || '').toLowerCase();
    const batch = db.batch();
    batch.update(pRef, { ownerId: req.uid, ownerName: shownName([nud.fullName, nud.displayName], req.isAdmin || nud.isVerified === true) || clip(nud.username, 80) });
    batch.delete(teamRef);   // a page changes hands with a clean slate - the old team never carries over to a new owner
    if (/^[a-z0-9_.]{3,30}$/.test(handle)) batch.set(db.doc(`page_handles/${handle}`), { pageId: t.pageId, ownerId: req.uid });
    batch.delete(tRef);
    await batch.commit();
    const vRef = db.doc(`verifications/${verKey('PAGE', t.pageId)}`);
    if ((await vRef.get()).exists) await vRef.update({ ownerId: req.uid });
    // The listings stay with the person who sells them. A listing under a Page is sold by the Page's
    // owner (sellerId; the money of its orders is theirs), so every listing here is the old owner's:
    // left as it was, the new owner's Page would go on showing a shop whose goods, orders and money
    // are someone else's, under the Page's name. They become the old owner's own listings.
    // The Page has already changed hands above; if this fails it is tried once more, and then
    // recorded, rather than undoing a transfer that happened.
    let moved = -1;
    for (let attempt = 0; attempt < 2 && moved < 0; attempt++) {
      try { moved = await detachListingsNotOf(t.pageId, req.uid); } catch (e) { console.error('page transfer: listings', e.message); }
    }
    await pageAudit(t.pageId, req.uid, 'TRANSFER_ACCEPT', `from ${clip(t.fromName, 40)}` + (moved < 0 ? ' - the old owner\'s listings could not be taken off the page' : moved > 0 ? ` - ${moved} listing(s) stayed with the old owner` : ''));
    notifySocial(t.fromUid, 'Your page was accepted', `${clip(pg.name, 60)} is now with its new owner.` + (moved > 0 ? ' Your listings there are still yours: they are now in your own shop.' : ''));
    formerTeam.forEach((uid) => notifySocial(uid, 'This page changed owners', `${clip(pg.name, 60)} now has a new owner, and its old team (including you) was cleared.`));
    res.json({ ok: true });
  } catch (e) { console.error('page transfer accept', e.message); fail(res, 500, 'Could not accept the page. Try again.'); }
});

// Recipient declines: the page stays exactly as it was, with whoever already owns it.
app.post('/api/page-transfers/:pageId/decline', pageLimit, auth, async (req, res) => {
  try {
    if (!okId(req.params.pageId)) return fail(res, 400, 'bad id');
    const tRef = db.doc(`page_transfers/${req.params.pageId}`);
    const tSnap = await tRef.get();
    if (!tSnap.exists) return res.json({ ok: true });
    const t = tSnap.data();
    if (t.toUid !== req.uid) return fail(res, 403, 'This request is not addressed to you.');
    await tRef.delete();
    await pageAudit(t.pageId, req.uid, 'TRANSFER_DECLINE', `from ${clip(t.fromName, 40)}`);
    notifySocial(t.fromUid, 'Page transfer declined', `${t.toUsername ? '@' + t.toUsername : 'They'} declined ${clip(t.pageName, 60)}. It is still yours.`);
    res.json({ ok: true });
  } catch (e) { console.error('page transfer decline', e.message); fail(res, 500, 'failed'); }
});

app.get('/api/pages/:id/activity', pageLimit, auth, async (req, res) => {
  try {
    const p = await loadPage(req, res); if (!p) return;
    if (p.role !== 'OWNER' && p.role !== 'ADMIN') return fail(res, 403, 'not allowed');
    // the 30 latest things done (it was the latest 30 among any 100 - on a busy page, not the latest)
    const rows = (await listInOrder('page_audit', 'pageId', req.params.id, 'at', 'desc', 30, 100)).map((d) => d.data());
    const ids = [...new Set(rows.map((r) => r.actorId))].slice(0, 20);
    const snaps = ids.length ? await db.getAll(...ids.map((i) => db.doc(`users/${i}`)), { fieldMask: ['displayName', 'fullName', 'username'] }) : [];
    const names = {}; snaps.forEach((d) => { const x = d.data() || {}; names[d.id] = clip(x.displayName || x.fullName || x.username, 60); });
    res.json({ items: rows.map((r) => ({ who: names[r.actorId] || 'Someone', action: r.action, detail: r.detail, at: r.at })) });
  } catch (e) { console.error('page activity', e.message); fail(res, 500, 'failed'); }
});

// After a page post is saved: tell the followers (at most once every 30 minutes per page, so it never becomes spam).
app.post('/api/pages/:id/notify-post', pageLimit, auth, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  try {
    const ref = db.doc(`pages/${req.params.id}`);
    const [p, teamSnap] = await Promise.all([ref.get(), pageTeamRef(req.params.id).get()]);
    if (!p.exists) return fail(res, 404, 'page not found');
    const pg = p.data();
    if (!pageRole(pg, teamSnap.exists ? teamSnap.data() : {}, req.uid)) return fail(res, 403, 'not allowed');
    if (pg.isHidden === true) return res.json({ ok: true, skipped: 'hidden' });
    const postId = clip(req.body.postId, 200);
    const post = okId(postId) ? await db.doc(`posts/${postId}`).get() : null;
    if (!post || !post.exists || post.data().pageId !== req.params.id) return fail(res, 400, 'post not found');
    if (nowMs() - (Number(pg.lastNotifyAt) || 0) < 30 * 60 * 1000) return res.json({ ok: true, skipped: 'recent' });
    await ref.update({ lastNotifyAt: nowMs() });
    res.json({ ok: true });
    const body = clip(post.data().content, 100) || 'Shared something new';
    const followers = await ref.collection('followers').limit(1000).get();
    const ids = followers.docs.map((d) => d.id).filter((i) => i !== req.uid);
    for (let i = 0; i < ids.length; i += 20) {
      await Promise.all(ids.slice(i, i + 20).map((uid) => notifySocial(uid, clip(pg.name, 60), body, postId)));
    }
  } catch (e) { console.error('page notify', e.message); if (!res.headersSent) fail(res, 500, 'failed'); }
});

app.get('/api/admin/pages', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const snap = await db.collection('pages').orderBy('createdAt', 'desc').limit(100).get();
    res.json({ pages: snap.docs.map((d) => { const p = d.data(); return { id: d.id, name: clip(p.name, 80), handle: clip(p.handle, 40),
      category: clip(p.category, 40), ownerId: p.ownerId || '', ownerName: clip(p.ownerName, 60), isVerified: p.isVerified === true,
      ownerBanned: p.ownerBanned === true, createdAt: p.createdAt || 0, avatarUrl: clip(p.avatarUrl || '', 2000) }; }) });
  } catch (e) { console.error('pages list', e.message); fail(res, 500, 'failed'); }
});

// Give a page a tick free (verified:true) or remove it (verified:false).
app.post('/api/admin/pages/:id/verify', adminLimit, adminAuth, adminAudit, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  try {
    const p = await db.doc(`pages/${req.params.id}`).get();
    if (!p.exists) return fail(res, 404, 'page not found');
    if (req.body && req.body.verified === true) await grantFree('PAGE', req.params.id, p.data().ownerId, p.data().name, req.uid);
    else await revokeTick('PAGE', req.params.id, req.uid);
    res.json({ ok: true });
  } catch (e) { console.error('verify page', e.message); fail(res, 500, 'failed'); }
});

// Lets a platform admin see a page's admins/editors even when they are not on that team themselves -
// before this, a problem admin/editor on someone else's page was invisible to the Salog team outside
// of banning the whole owner's account.
app.get('/api/admin/pages/:id/team', adminReadLimit, adminAuth, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  try {
    const [snap, teamSnap] = await Promise.all([db.doc(`pages/${req.params.id}`).get(), pageTeamRef(req.params.id).get()]);
    if (!snap.exists) return fail(res, 404, 'page not found');
    const pg = snap.data(), team = teamSnap.exists ? teamSnap.data() : {};
    const list = [...(team.adminIds || []).slice(0, 10).map((uid) => ({ uid, role: 'ADMIN' })), ...(team.editorIds || []).slice(0, 10).map((uid) => ({ uid, role: 'EDITOR' }))];
    const snaps = list.length ? await db.getAll(...list.map((m) => db.doc(`users/${m.uid}`)), { fieldMask: ['displayName', 'fullName', 'username'] }) : [];
    const members = list.map((m, i) => { const d = snaps[i].data() || {}; return { uid: m.uid, role: m.role, name: clip(d.displayName || d.fullName, 60), username: clip(d.username, 40) }; });
    res.json({ ownerId: pg.ownerId || '', ownerName: clip(pg.ownerName, 60), name: clip(pg.name, 80), members });
  } catch (e) { console.error('admin page team', e.message); fail(res, 500, 'failed'); }
});

// Removes one admin/editor from a page's team (never the owner - banning or messaging the owner is
// the right tool for that). Reuses the same document the owner-facing team route writes, so the
// app's own team screen reflects the change at once. set(...,{merge:true}), not update() - see the
// comment on POST /api/pages/:id/team above for why.
app.post('/api/admin/pages/:id/team/remove', adminLimit, adminAuth, adminAudit, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  const uid = clip(req.body.uid, 128);
  if (!okId(uid)) return fail(res, 400, 'bad person');
  try {
    const ref = db.doc(`pages/${req.params.id}`);
    const snap = await ref.get();
    if (!snap.exists) return fail(res, 404, 'page not found');
    const pg = snap.data();
    if (pg.ownerId === uid) return fail(res, 400, 'cannot remove the owner this way - ban the account instead');
    await pageTeamRef(req.params.id).set({ adminIds: FieldValue.arrayRemove(uid), editorIds: FieldValue.arrayRemove(uid) }, { merge: true });
    await pageAudit(req.params.id, req.uid, 'ADMIN_TEAM_REMOVE', uid);
    notifySocial(uid, 'Removed from a page team', `${clip(pg.name, 60)} removed you from its team.`);
    res.json({ ok: true });
  } catch (e) { console.error('admin page team remove', e.message); fail(res, 500, 'failed'); }
});

app.post('/api/admin/pages/:id/delete', adminLimit, adminAuth, adminAudit, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  try {
    const ref = db.doc(`pages/${req.params.id}`);
    const snap = await ref.get();
    if (!snap.exists) return res.json({ ok: true });
    const handle = String(snap.data().handle || '').toLowerCase();
    if (handle && /^[a-z0-9_.]{3,30}$/.test(handle)) await db.doc(`page_handles/${handle}`).delete().catch(() => {});
    // Same cleanup as the owner-facing delete just above (products detached, posts/conversations
    // removed with them, the verification record cleared) - this admin path used to skip all of
    // it, leaving products still marked as this now-gone page's shop on top of the orphaned posts
    // and dead chat threads the owner-facing path also had.
    await detachPageListings(req.params.id);
    await removePagePostsAndThreads(req.params.id);
    await db.doc(`verifications/${verKey('PAGE', req.params.id)}`).delete().catch(() => {});
    await db.recursiveDelete(ref);
    res.json({ ok: true });
  } catch (e) { console.error('delete page', e.message); fail(res, 500, 'delete failed'); }
});

// Listings waiting for the admin (a new seller's first ones - see LISTINGS_REVIEWED_FIRST), oldest first.
app.get('/api/admin/products/pending', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const s = { docs: await listInOrder('products', 'reviewState', 'pending', 'createdAt', 'asc', 100) };
    const items = s.docs.map((d) => { const p = d.data(); return { id: d.id, title: clip(p.title, 100), sellerId: p.sellerId || '', sellerName: clip(p.sellerName, 80), pageName: clip(p.pageName, 80),
      priceNgn: Number(p.priceNgn) || 0, category: clip(p.category, 60), description: clip(p.description, 600), createdAt: p.createdAt || 0, image: productThumb(p) }; })
      .sort((a, b) => a.createdAt - b.createdAt);
    res.json({ items });
  } catch (e) { console.error('admin pending products', e.message); fail(res, 500, 'failed'); }
});
// body: { approve: true | false, note? }. The seller is told either way.
app.post('/api/admin/products/:id/review', adminLimit, adminAuth, adminAudit, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  const approve = req.body && req.body.approve === true, note = clip(req.body && req.body.note, 300);
  if (!approve && note.length < 3) return fail(res, 400, 'Say why it is turned down - the seller is told.');
  try {
    const ref = db.doc(`products/${req.params.id}`), s = await ref.get();
    if (!s.exists) return fail(res, 404, 'listing not found');
    await ref.set({ reviewState: approve ? 'approved' : 'rejected', reviewNote: approve ? '' : note, reviewedAt: nowMs(), reviewedBy: req.uid }, { merge: true });
    const p = s.data();
    if (okId(p.sellerId)) notifyUser(p.sellerId, approve
      ? { title: 'Your listing is live', body: `${clip(p.title, 60)} can now be seen in the marketplace.`, extra: { type: 'social', kind: 'LISTING_REVIEW', productId: req.params.id } }
      : { title: 'Your listing was not approved', body: `${clip(p.title, 60)}: ${note}`, extra: { type: 'social', kind: 'LISTING_REVIEW', productId: req.params.id } }).catch(() => {});
    res.json({ ok: true });
  } catch (e) { console.error('admin review product', e.message); fail(res, 500, 'failed'); }
});

// How the marketplace index is doing (see MARKETPLACE CATALOG): whether it can answer and why not,
// how many listings it holds, and what it has read - today's full reads come from the database.
// Looking does not start it.
app.get('/api/admin/market', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const st = marketFeed.state, u = marketFeed.usable();
    const today = await db.doc(`market_state/fills_${dayKey()}`).get();
    res.json({ started: st.started, usable: u.ok, why: u.why, listings: marketIndex.size, most: CATALOG_MOST, live: st.live, paused: st.paused,
      fullReadsToday: today.exists ? Number(today.data().fills) || 0 : 0, fullReadsPerDayMost: CATALOG_FILLS_PER_DAY,
      filledAt: st.filledAt, changedAt: st.changedAt, standingAt: st.standingAt, lastError: st.lastError, standingError: st.standingError,
      docsRead: st.docsSeen, recordsLookedUp: st.idsLookedUp });
  } catch (e) { console.error('admin market', e.message); fail(res, 500, 'failed'); }
});
// Search words (see SEARCH WORDS, with MARKETPLACE CATALOG): the admin's own lines of words that mean
// the same, and the built-in ones - to show; those are changed in catalog.js only.
app.get('/api/admin/search-words', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const s = await searchWordsRef().get(), d = s.exists ? s.data() || {} : {};
    res.json({ lines: Array.isArray(d.lines) ? d.lines : [], updatedAt: d.updatedAt || null, most: SEARCH_LINES_MOST, perLine: SEARCH_LINE_WORDS_MOST,
      builtIn: { same: SAME_WORDS.map((l) => l.join(', ')), alsoFinds: ALSO_FINDS.map(([a, b]) => a.join(', ') + ' -> ' + b.join(', ')) } });
  } catch (e) { console.error('search words', e.message); fail(res, 500, 'failed'); }
});
//   body: { text }: one line for each meaning, its words and phrases separated by commas
app.post('/api/admin/search-words', adminLimit, adminAuth, adminAudit, async (req, res) => {
  const r = searchLinesOf(req.body && req.body.text);
  if (r.error) return fail(res, 400, r.error);
  try {
    const before = await searchWordsRef().get();
    const had = before.exists && Array.isArray((before.data() || {}).lines) ? before.data().lines.length : 0;
    await searchWordsRef().set({ lines: r.lines, updatedAt: nowMs() });
    await db.collection('admin_logs').add({ uid: req.uid, method: 'SEARCH_WORDS', path: '/api/admin/search-words', orderId: null, target: null,
      note: clip(`lines: ${had} -> ${r.lines.length}`, 300), at: nowMs(), ip: req.ip || null });
    // searches use them from now on (on this server; another one reads them within 5 minutes)
    marketIndex.setSynonyms(r.lines);
    searchWordsCache.savedAt = searchWordsCache.at = nowMs();
    res.json({ ok: true, lines: r.lines });
  } catch (e) { console.error('search words save', e.message); fail(res, 500, 'failed'); }
});

// The admin's list of listings: the NEWEST first, a page at a time.
//   ?after=<id of the last listing already shown>  the next page (a cursor, as Firestore's best
//                                                  practices ask for, not an offset)
//   ?q=<words>                                     only listings whose title, seller name, seller id
//                                                  or own id has these words; the search reads back
//                                                  through at most ADMIN_PRODUCT_SEARCH_DEPTH listings
//                                                  and says so when it stopped there
// It used to be the first 100 with no order - by document id, which is the OLDEST 100 (see
// feedCandidates): past 100 listings the admin could not see, or remove, anything newer.
const ADMIN_PRODUCT_PAGE = 50, ADMIN_PRODUCT_SEARCH_DEPTH = 2000;
app.get('/api/admin/products', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const after = String(req.query.after || ''), words = clip(req.query.q, 80).toLowerCase().split(/\s+/).filter(Boolean);
    if (after && !okId(after)) return fail(res, 400, 'bad id');
    const view = (d) => { const p = d.data(); return { id: d.id, title: clip(p.title, 100), sellerId: p.sellerId || '', sellerName: p.sellerName || '',
      priceNgn: p.priceNgn || 0, stock: p.stock, isActive: p.isActive !== false, createdAt: p.createdAt || 0, image: productThumb(p) }; };
    const has = (d) => { const p = d.data(), text = [p.title, p.sellerName, p.sellerId, d.id].map((x) => String(x || '').toLowerCase()).join(' '); return words.every((w) => text.includes(w)); };
    let last = after ? await db.doc(`products/${after}`).get() : null;
    if (last && !last.exists) return fail(res, 400, 'that listing is no longer there - start the list again');
    const products = []; let read = 0, more = false, searchedAll = true;
    for (;;) {
      let q = db.collection('products').orderBy('createdAt', 'desc').select('title', 'sellerId', 'sellerName', 'priceNgn', 'stock', 'isActive', 'createdAt', 'imageUrlsJson', 'variantsJson');
      if (last) q = q.startAfter(last);
      const snap = await q.limit(ADMIN_PRODUCT_PAGE + 1).get();
      const page = snap.docs.slice(0, ADMIN_PRODUCT_PAGE);
      read += page.length;
      for (const d of page) { if (!words.length || has(d)) products.push(view(d)); }
      const ended = snap.docs.length <= ADMIN_PRODUCT_PAGE;   // nothing older than this page
      if (page.length) last = page[page.length - 1];
      // Without a search one read is one page. With one, keep reading older listings until a page's
      // worth has been found, the list ends, or the depth is reached.
      if (!words.length || ended || products.length >= ADMIN_PRODUCT_PAGE || read >= ADMIN_PRODUCT_SEARCH_DEPTH) {
        more = !ended;
        searchedAll = ended || !words.length;
        break;
      }
    }
    res.json({ products, next: more && last ? last.id : '', searchedAll, read });
  } catch (e) { console.error('products list', e.message); fail(res, 500, 'failed'); }
});

app.post('/api/admin/products/:id/delete', adminLimit, adminAuth, adminAudit, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  try {
    // never delete a product that still has money in play
    const ref = db.doc(`products/${req.params.id}`);
    const [snap, os] = await Promise.all([ref.get(), db.collection('orders').where('productId', '==', req.params.id).limit(200).get()]);
    const live = os.docs.some((d) => ['LOCKED', 'REFUND_PENDING', 'DISPUTED'].includes(d.data().escrowStatus));
    const p = snap.exists ? snap.data() : null;
    // activeOrderCount counts EVERY order it is in - an order names only its first item in productId,
    // so the query above alone missed a listing that was a cart's second item (27 November 2026)
    if (live || (p && (Number(p.activeOrderCount) || 0) > 0)) return fail(res, 400, 'product has orders in progress');
    // recursiveDelete, not a plain .delete(): a product carries a products/{id}/reviews subcollection that a
    // plain document delete leaves behind forever, orphaned in Firestore (unreachable through the app, but
    // never actually removed).
    await db.recursiveDelete(ref);
    // ...and, as the seller's own delete does: the wish-lists that kept it, and its stored photos
    if (p) {
      await deleteWishlistsOf(req.params.id);
      removeListingFiles(p);
    }
    res.json({ ok: true });
  } catch (e) { console.error('delete product', e.message); fail(res, 500, 'delete failed'); }
});

// Remove TEST orders only: no real payment attached (no Paystack reference, zero total).
app.post('/api/admin/orders/:id/delete', adminLimit, adminAuth, adminAudit, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  try {
    const ref = db.doc(`orders/${req.params.id}`);
    const snap = await ref.get();
    if (!snap.exists) return fail(res, 404, 'order not found');
    const o = snap.data();
    if (o.paystackReference || Number(o.totalNgn) > 0) return fail(res, 400, 'order has a real payment; it cannot be deleted');
    await db.recursiveDelete(ref);
    await db.doc(`disputes/${req.params.id}`).delete().catch(() => {});
    res.json({ ok: true });
  } catch (e) { console.error('delete order', e.message); fail(res, 500, 'delete failed'); }
});

// Find an order from the short code people see in the app (the last 8 characters, e.g. 04011A0E) or any part of its ID.
app.get('/api/admin/orders-find', adminReadLimit, adminAuth, async (req, res) => {
  const q = clip(req.query.q, 60).trim().replace(/^#/, '').toUpperCase();
  if (q.length < 4) return fail(res, 400, 'type at least 4 characters');
  try {
    const snap = await db.collection('orders').orderBy('createdAt', 'desc')
      .select('productTitle', 'productImage', 'buyerName', 'sellerName', 'totalNgn', 'status', 'escrowStatus', 'createdAt', 'variant', 'paymentMethod').limit(1000).get();
    const rows = snap.docs.filter((d) => d.id.toUpperCase().includes(q)).slice(0, 20).map((d) => { const o = d.data(); return { id: d.id,
      productTitle: o.productTitle || '', productImage: o.productImage || '', buyerName: o.buyerName || '', sellerName: o.sellerName || '', totalNgn: o.totalNgn || 0,
      status: o.status || '', escrowStatus: o.escrowStatus || '', createdAt: o.createdAt || 0, variant: o.variant || '', paymentMethod: o.paymentMethod || '' }; });
    res.json({ orders: rows });
  } catch (e) { console.error('orders find', e.message); fail(res, 500, 'failed'); }
});

app.get('/api/admin/orders/:id', adminReadLimit, adminAuth, async (req, res) => {
  if (!okId(req.params.id)) return fail(res, 400, 'bad id');
  try {
    const snap = await db.doc(`orders/${req.params.id}`).get();
    if (!snap.exists) return fail(res, 404, 'order not found');
    const tl = await db.collection(`orders/${req.params.id}/timeline`).orderBy('timestamp', 'asc').limit(40).get().catch(() => ({ docs: [] }));
    res.json({ id: snap.id, order: snap.data(), timeline: tl.docs.map((d) => d.data()) });
  } catch (e) { console.error('order view', e.message); fail(res, 500, 'failed'); }
});

app.get('/api/admin/logs', adminReadLimit, adminAuth, async (req, res) => {
  try {
    const snap = await db.collection('admin_logs').orderBy('at', 'desc').limit(40).get();
    res.json({ logs: snap.docs.map((d) => d.data()) });
  } catch (e) { fail(res, 500, 'failed'); }
});

// (The handler for errors no route caught used to stand here. It is at the very end of the file now,
// just before the server starts: Express gives an error to the next error handler AFTER the route it
// came from, and five routes are registered below this point - see routeErrorHandler.)

// ---------------------------------------------------------------
// PRODUCT REVIEWS: only a buyer whose order is COMPLETED (delivery confirmed, money released) can review it.
// One review per order (doc id = orderId). Written ONLY here, so ratings can never be faked from the app.
// products/{pid}/reviews/{orderId}; product.rating / reviewsCount are kept in step inside one transaction.
// ---------------------------------------------------------------
const reviewLimit = rateLimit({ windowMs: 60_000, limit: dynLimit(12), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
app.post('/api/reviews', reviewLimit, auth, async (req, res) => {
  try {
    const orderId = String(req.body.orderId || '');
    const rating = Math.floor(Number(req.body.rating));
    const text = clip(String(req.body.text || '').trim(), 1000);
    if (!orderId || orderId.includes('/')) return fail(res, 400, 'bad order');
    if (!(rating >= 1 && rating <= 5)) return fail(res, 400, 'Choose 1 to 5 stars');
    const cfg = r2Config();
    const prefix = cfg ? `${cfg.publicUrl}/images/${req.uid}/` : null;
    const raw = Array.isArray(req.body.imageUrls) ? req.body.imageUrls : [];
    if (raw.length > 3) return fail(res, 400, 'You can add up to 3 photos');
    const imageUrls = [];
    for (const u of raw) {
      if (typeof u !== 'string' || !prefix || !u.startsWith(prefix) || u.length > 400) return fail(res, 400, 'bad photo');
      imageUrls.push(u);
    }
    const uSnap = await db.doc(`users/${req.uid}`).get();
    const ud = uSnap.exists ? uSnap.data() : {};
    const buyerName = shownName([ud.displayName], req.isAdmin || ud.isVerified === true) || clip(ud.username, 60) || 'Buyer';
    const buyerAvatar = typeof ud.avatarUrl === 'string' ? ud.avatarUrl.slice(0, 400) : '';
    const oRef = db.doc(`orders/${orderId}`);
    const rRefOf = (pid) => db.doc(`products/${pid}/reviews/${orderId}`);
    let sellerId = null, title = '';
    await db.runTransaction(async (tx) => {
      const oSnap = await tx.get(oRef);
      if (!oSnap.exists) throw new Error('order not found');
      const o = oSnap.data();
      if (o.buyerId !== req.uid) throw new Error('Only the buyer of this order can review it');
      if (o.status !== 'COMPLETED' || o.escrowStatus !== 'RELEASED') throw new Error('You can review after you receive the item and confirm delivery');
      // Which item of the order: any one of a cart order's items (productId), each reviewed once -
      // until 26 November 2026 only a cart order's FIRST item could ever be reviewed.
      let lines = [];
      try { const parsed = JSON.parse(o.itemsJson || '[]'); if (Array.isArray(parsed)) lines = parsed; } catch (_) { /* a single-item order */ }
      const inOrder = new Set([o.productId].concat(lines.map((l) => l && l.productId)).filter((x) => okId(x)));
      const asked = req.body.productId == null || req.body.productId === '' ? o.productId : String(req.body.productId);
      if (!inOrder.has(asked)) throw new Error('That item is not in this order');
      const line = lines.find((l) => l && l.productId === asked);
      const pRef = db.doc(`products/${asked}`);
      const rRef = rRefOf(asked);
      const [pSnap, rSnap] = await Promise.all([tx.get(pRef), tx.get(rRef)]);
      if (rSnap.exists) throw new Error('You already reviewed this order');
      const t = nowMs();
      tx.set(rRef, { productId: asked, orderId, buyerId: req.uid, buyerName, buyerAvatar, sellerId: o.sellerId,
        rating, text, imageUrls, verifiedPurchase: true, sellerReply: '', createdAt: t });
      if (pSnap.exists) {
        const p = pSnap.data();
        const n = Number(p.reviewsCount) || 0, avg = Number(p.rating) || 0;
        const nn = n + 1;
        tx.update(pRef, { reviewsCount: nn, rating: Math.round(((avg * n + rating) / nn) * 100) / 100 });
      }
      sellerId = o.sellerId; title = (line && line.productTitle) || o.productTitle || '';
    });
    if (sellerId) notifyUser(sellerId, { title: `New ${rating}★ review`, body: `${buyerName} reviewed ${title || 'your product'}.`, productTitle: title });
    res.json({ ok: true });
  } catch (e) {
    const m = String(e.message || '');
    const known = /order|buyer|review|already/i.test(m);
    if (!known) console.error('review', m);
    fail(res, known ? 400 : 500, known ? m : 'Could not save your review');
  }
});

// Seller answers a review (one public reply per review, can be edited)
app.post('/api/reviews/reply', reviewLimit, auth, async (req, res) => {
  try {
    const productId = String(req.body.productId || ''), orderId = String(req.body.orderId || '');
    const text = clip(String(req.body.text || '').trim(), 500);
    if (!productId || !orderId || productId.includes('/') || orderId.includes('/')) return fail(res, 400, 'bad request');
    const rRef = db.doc(`products/${productId}/reviews/${orderId}`);
    const snap = await rRef.get();
    if (!snap.exists) return fail(res, 404, 'review not found');
    // The product's own team (OWNER/ADMIN/EDITOR), not just the strict seller, can reply - same
    // people who can already list/edit this product when it's sold through their Page. Mirrors
    // the pageRole() + pageId check already used for commenting "as" a Page, above.
    let allowed = snap.data().sellerId === req.uid;
    if (!allowed) {
      const prodSnap = await db.doc(`products/${productId}`).get();
      const pageId = prodSnap.exists ? String(prodSnap.data().pageId || '') : '';
      if (pageId) {
        const [pgSnap, teamSnap] = await Promise.all([db.doc(`pages/${pageId}`).get(), pageTeamRef(pageId).get()]);
        allowed = pgSnap.exists && !!pageRole(pgSnap.data(), teamSnap.exists ? teamSnap.data() : {}, req.uid);
      }
    }
    if (!allowed) return fail(res, 403, 'Only the seller can reply');
    await rRef.update({ sellerReply: text, sellerReplyAt: nowMs() });
    res.json({ ok: true });
  } catch (e) { console.error('review reply', e.message); fail(res, 500, 'Could not save the reply'); }
});


// ---------------------------------------------------------------
// PUBLIC LEGAL PAGES (needed by Google Play) + ACCOUNT DELETION
// ---------------------------------------------------------------
app.get('/privacy', (req, res) => { publicPageRules(res, false); res.type('html').send(legal.privacy); });
app.get('/delete-account', (req, res) => { publicPageRules(res, false); res.type('html').send(legal.del); });

const deleteAccountLimit = rateLimit({ windowMs: 60 * 60_000, limit: dynLimit(5), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey });
async function deleteWhere(query) {
  let n = 0;
  for (;;) {
    const snap = await query.limit(400).get();
    if (snap.empty) break;
    const b = db.batch();
    snap.docs.forEach((d) => b.delete(d.ref));
    await b.commit();
    n += snap.size;
    if (snap.size < 400) break;
  }
  return n;
}
app.post('/api/account/delete', deleteAccountLimit, auth, async (req, res) => {
  try {
    const uid = req.uid;
    // Deleting an account is irreversible, so it requires a RECENT sign-in, not just any still-valid
    // token - the Android app makes the person re-enter their password (Firebase reauthenticate(),
    // never sent to us) right before calling this, which refreshes auth_time; a token whose auth_time
    // is old came from a session that was already open before this request, which a stolen/unlocked
    // phone could also have used. Found by a security audit. auth_time is in SECONDS (JWT
    // convention) - everything else here is milliseconds.
    const authTimeMs = Number(req.claims && req.claims.auth_time) * 1000;
    // (a sign-in with WhatsApp - a custom token, 25 December 2026 - is not the password: it is asked for here as well)
    const byWhatsApp = !!(req.claims && req.claims.firebase && req.claims.firebase.sign_in_provider === 'custom');
    if (!Number.isFinite(authTimeMs) || nowMs() - authTimeMs > 10 * MIN || byWhatsApp)
      return fail(res, 401, 'For your safety, please re-enter your password to delete your account, then try again.');
    // 1. Money safety: nothing may be in flight, and the wallet must be empty.
    const [asBuyer, asSeller] = await Promise.all([
      db.collection('orders').where('buyerId', '==', uid).get(),
      db.collection('orders').where('sellerId', '==', uid).get(),
    ]);
    const open = [...asBuyer.docs, ...asSeller.docs].some((d) => !['COMPLETED', 'CANCELLED'].includes(String(d.data().status)));
    if (open) return fail(res, 409, 'You still have an open order. Finish or cancel it first, then delete your account.');
    const wallet = (await db.doc(`vendor_wallets/${uid}`).get()).data();
    if (wallet && Math.round((Number(wallet.availableBalance) || 0) * 100) > 0)
      return fail(res, 409, 'You still have money in your Salog wallet. Withdraw it first, then delete your account.');
    const pend = await db.collection('payout_requests').where('vendorId', '==', uid).where('status', '==', 'PROCESSING').limit(1).get();
    if (!pend.empty) return fail(res, 409, 'A withdrawal is still being processed. Try again once it finishes.');
    // A Page this person owns must not be left behind ownerless (its products would be deleted below
    // with nothing to replace them, and the Page itself would stay up with a dead ownerId forever).
    const ownedPages = await db.collection('pages').where('ownerId', '==', uid).limit(1).get();
    if (!ownedPages.empty) return fail(res, 409, 'You still own a Page. Give it to someone else (Page settings > Transfer ownership) or delete it first, then delete your account.');
    // The company's own shop (Salog Store) is on this same account: a debt to the shop, an order of
    // the shop's on its way, or money the shop is returning must be finished first. Until 10 December
    // 2026 this route knew nothing of the shop, and an account that owed it money could simply be deleted.
    const shopSays = await storeHooks.accountBlock(uid, req.headers && req.headers['x-lang']);   // the Salog Store app says which of its languages it is showing
    if (shopSays) return fail(res, 409, shopSays);

    // 2. Remove the person's own content (order/payment records are kept for the law and dispute handling).
    // Paginated the same way deleteWhere() below is, rather than one single .limit(2000) - a prolific
    // user's posts past 2000 used to be left behind, still public and still naming a now-deleted
    // author, even though the rest of the account was otherwise fully erased. Found by a security audit.
    for (;;) {
      const batch = await db.collection('posts').where('authorId', '==', uid).select('mediaUrlsJson', 'authorId').limit(400).get();
      if (batch.empty) break;
      for (const d of batch.docs) { await deleteVideoOfPost(d.data()); await db.recursiveDelete(d.ref); }   // the post, its comments and its files
      if (batch.size < 400) break;
    }
    await deleteWhere(db.collection('products').where('sellerId', '==', uid));
    await deleteWhere(db.collection('device_tokens').where('uid', '==', uid));
    // the person's record at the shop (shop name, market, phone), and their unpaid shop orders closed
    // If the shop finds, at this last moment, that the account owes it money, the deletion STOPS HERE: the sign-in
    // is not removed, the debt keeps its account, and the shop has already put the account back as an ordinary one.
    // (A fault at the shop that is not a debt does not stop the deletion, as before.)
    let shopKept = '';
    try { shopKept = await storeHooks.accountErase(uid); } catch (e) { console.warn('account delete: shop record', e.message); }
    if (shopKept === 'DEBT') {
      // (the shop has already put the account back as an ordinary one; said again here so that this way out does not depend on that having worked)
      try { await storeHooks.accountKeep(uid); } catch (x) { console.warn('account delete: shop state', x.message); }
      return fail(res, 409, 'You still owe money on Salog Store. Pay it in full first, then delete your account.');
    }
    await deleteWhere(db.collection('payout_destinations').where('uid', '==', uid));
    const uDoc = (await db.doc(`users/${uid}`).get()).data() || {};
    const uname = String(uDoc.username || '').toLowerCase();
    if (uname && usernameOk(uname)) {                                  // free the @name for other people
      const nref = db.doc(`usernames/${uname}`);
      if (((await nref.get()).data() || {}).uid === uid) await nref.delete().catch(() => {});
    }
    // Three things the steps above and below never reached (security audit 2026-11-25). Each is best
    // effort on its own - a failure in one is logged and must not stop the account being deleted.
    // (a) ANY other @name still reserved for this account - only the one on the profile document was
    //     freed above, so a reservation the profile did not (or no longer) point at stayed taken for
    //     good, by an account that no longer exists.
    try { await deleteWhere(db.collection('usernames').where('uid', '==', uid)); }
    catch (e) { console.warn('account delete: username reservations', e.message); }
    // ... and its proven phone number (phone_owners), and any check of one still waiting (phone_checks)
    try { await deleteWhere(db.collection('phone_owners').where('uid', '==', uid)); await deleteWhere(db.collection('phone_checks').where('uid', '==', uid)); }
    catch (e) { console.warn('account delete: phone number', e.message); }
    // (b) the name/@username chosen at sign-up, if the first verified login never consumed it.
    await db.doc(`pending_profiles/${uid}`).delete().catch((e) => console.warn('account delete: pending profile', e.message));
    // (c) the groups this person had joined: their uid stayed in each group's member (and admin) list
    //     and in its member count for ever. Found through their own "groups I am in" list, which is
    //     about to be deleted with the rest of users/{uid} - so it has to happen before that. That
    //     list is the person's own to write, so each group's real roster is what decides: a group they
    //     are not actually in is left untouched. A group they CREATED is left as it is too: taking its
    //     creator out would leave a group that firestore.rules lets nobody manage, and deleting other
    //     people's group is not this route's decision to make.
    try {
      const mine = await db.collection(`users/${uid}/groupMemberships`).limit(300).get();
      for (const m of mine.docs) {
        if (!okId(m.id)) continue;
        try {
          await db.runTransaction(async (tx) => {
            const gRef = db.doc(`groups/${m.id}`), rRef = groupRosterRef(m.id);
            const [g, r] = await Promise.all([tx.get(gRef), tx.get(rRef)]);   // all reads before any write
            if (!g.exists || !r.exists || g.data().creatorId === uid) return;
            const lists = groupLists(r.data());
            if (!lists.memberIds.includes(uid) && !lists.adminIds.includes(uid)) return;
            const memberIds = lists.memberIds.filter((x) => x !== uid);
            tx.set(rRef, { memberIds, adminIds: lists.adminIds.filter((x) => x !== uid), bannedIds: lists.bannedIds });
            tx.update(gRef, { membersCount: memberIds.length });
          });
        } catch (e) { console.warn('account delete: leaving group', m.id, e.message); }
      }
    } catch (e) { console.warn('account delete: groups', e.message); }
    await db.recursiveDelete(db.doc(`users/${uid}`));                  // the profile AND its private data, followers, notifications, interests

    // 3. Finally remove the sign-in account itself.
    try { await getAuth().deleteUser(uid); } catch (e) { if (e.code !== 'auth/user-not-found') throw e; }
    // the account is gone for good: the copy of the trader's record the shop had set aside, in case this failed, is destroyed
    try { await storeHooks.accountGone(uid); } catch (x) { console.warn('account delete: shop copy', x.message); }
    res.json({ ok: true });
  } catch (e) {
    console.error('account delete', e.message);
    // the deletion did not happen: at the shop the account is no longer "being deleted", and its trader's record - if the
    // shop had already removed it - is put back as it was. If THIS fails too, the shop puts it right at the account's next visit.
    try { await storeHooks.accountKeep(req.uid); } catch (x) { console.warn('account delete: shop state', x.message); }
    fail(res, 500, 'Could not delete the account right now. Please try again.');
  }
});

// ---- ONE-TIME MIGRATION (security audit finding, task #154; batch-limit fix, task #162) ----
// Every existing group's memberIds/adminIds/bannedIds used to live as plain fields on the public
// groups/{id} document, which firestore.rules has always read with "allow read: if true" (so that a
// PRIVATE group's name/photo/description/membersCount still show up in Discover/browse for people
// who have not joined it) - meaning anyone, member or not, could also read those three lists for
// every private group: its full member list, its admin list, and its ban list. Firestore rules
// cannot make some fields of one document public and others member-only, so the real fix moves
// memberIds/adminIds/bannedIds to a second, separate document instead: groups/{id}/private/roster
// (member-only to read - or public-group-readable, matching how the rest of a public group already
// behaves - see firestore.rules). Every group created from here on gets that second document from
// the start (see POST /api/groups and the Android app's own GroupService.create); this function only
// backfills groups that already existed before this fix shipped.
// Runs automatically on every server boot - never a manual step. Three steps per group, STRICTLY in
// this order, each its own Firestore batch (never combined into one):
//   1. create/overwrite groups/{id}/private/roster with the current memberIds/adminIds/bannedIds.
//      A single-document write, so it is never anywhere near Firestore's 500-writes-per-batch cap no
//      matter how large the group is, and redoing it with the same source data on a retry is harmless.
//   2. the reverse index (users/{uid}/groupMemberships/{groupId} - see firestore.rules and the
//      Android app's GroupService) so "which groups am I in" keeps working cheaply for a scrolling
//      list straight after this migration too, not just for groups joined from now on. Split into
//      chunks of GROUP_MIGRATION_INDEX_CHUNK members, each its own batch, well under the 500-write
//      cap - a group with hundreds (or thousands) of members can now never fail here, and redoing an
//      already-written chunk on a retry just re-sets the same joinedAt value, which is harmless.
//      (The previous version of this migration put the roster write, the field delete below, AND
//      every member's reverse-index write all in ONE batch - fine for a small group, but a group
//      with more than ~498 members would push that single batch over Firestore's hard 500-write cap,
//      and since the member count driving that failure never changes on its own, that group would
//      fail in exactly the same way on every future restart forever, never actually getting migrated.)
//   3. ONLY once steps 1 and 2 have BOTH fully succeeded, delete memberIds/adminIds/bannedIds off the
//      public document. If anything in step 1 or 2 throws, this line is never reached, memberIds
//      stays on the public document, and the next restart safely redoes steps 1-2 (both idempotent,
//      harmless to repeat) and retries step 3 - so a group can never get stuck retrying the same
//      failure forever, and the old exposure is never closed on a half-finished migration.
// Idempotent and resumable as a whole: a group that still has a memberIds field on its public
// document has not finished migrating yet (step 3 is always the LAST thing that happens for a group,
// so its absence on a retry means "pick this group up again from step 1"); a group with no memberIds
// field left is already fully done and is skipped at no cost. That makes it safe to just call this on
// every startup forever, rather than needing a one-off script run by hand. The only user-visible cost
// is a brief window, on the FIRST deploy of this fix only, where a private group whose turn has not
// come up yet in this scan shows its chat/posts/members tab as empty to its own real members (its
// roster does not exist yet, so firestore.rules' isGroupMember() - correctly - is not yet satisfied
// for anyone) - self-resolving within however long this one scan takes, and never a window where the
// OLD exposure (anyone can read any private group's roster) is still open, which is the trade-off
// actually worth making for a privacy fix.
//
// A ROSTER THAT ALREADY EXISTS IS NEVER OVERWRITTEN (security audit 2026-11-25). Step 1 used to be an
// unconditional set() from whatever the public document carried. That was only safe while the public
// document was the ONLY place those lists could come from - but the admin panel's "remove member"
// (POST /api/admin/group-content/delete, GROUP_MEMBER) still wrote memberIds/bannedIds onto the public
// document long after the roster had moved, and wrote memberIds as an EMPTY list (it read the list
// from the public document too, where it no longer was). The next server start then found a
// memberIds field, took the group for an unmigrated one, and replaced its real roster with that empty
// list: every member, and every admin, gone. That route no longer writes those fields at all, and
// here a roster document that already exists now always wins: its own lists are what the reverse
// index is (re)built from, the stale fields are simply taken off the public document, and the public
// member count is put back in step with the real roster.
// One more, separate, repair for a group that was ALREADY emptied that way before this fix shipped
// (its stale public fields long since deleted by the old step 3, so nothing marks it as unmigrated
// any more): a group can never legitimately have fewer than one member, because its creator cannot
// leave (see firestore.rules), so a public membersCount below 1 is the one cheap sign that something
// emptied the roster. For those groups only, the roster is read, and if the creator is missing from
// it the creator is put back (as a member and an admin) so the group can be run again. The other
// people who were in it are NOT restored: the only surviving record of them is each person's own
// users/{uid}/groupMemberships/{groupId} entry, which that person can write themselves, so rebuilding
// a private group's member list from it would let anyone add themselves to it. They have to be let
// back in by the creator. Every such repair is logged with the group's id.
// And the lists on a public document are only ever BELIEVED for a group that Firestore itself says
// was first written before the roster moved. Until firestore.rules stopped it (same audit), a
// group's creator could add a memberIds field to their own public document with a plain update, on a
// group they had made without any roster - and this function would then have turned that list into
// a real roster and written the group into the "groups I am in" list of every uid named in it,
// people who had never joined anything. A newer group found in that state gets a roster with its
// creator only.
async function migrateGroupRostersOnce() {
  const GROUP_MIGRATION_INDEX_CHUNK = 400;   // comfortably under Firestore's 500-writes-per-batch cap
  // The roster moved off the public document on 2026-11-21 (the app, firestore.rules and this
  // migration all shipped together). A day's margin; nothing made after it was ever in the old layout.
  const GROUP_ROSTER_SPLIT_MS = Date.UTC(2026, 10, 22);
  const strings = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);
  let scanned = 0, migrated = 0, repaired = 0, failed = 0;
  try {
    const snap = await db.collection('groups').get();
    scanned = snap.size;
    for (const doc of snap.docs) {
      const data = doc.data();
      const hasOldFields = 'memberIds' in data;
      const looksEmptied = !hasOldFields && !(Number(data.membersCount) >= 1);
      if (!hasOldFields && !looksEmptied) continue;   // already fully migrated, or created after this fix shipped (never has the field at all)
      const rosterRef = doc.ref.collection('private').doc('roster');
      const creatorId = typeof data.creatorId === 'string' ? data.creatorId : '';
      const indexRef = (uid) => db.collection('users').doc(uid).collection('groupMemberships').doc(doc.id);
      // When Firestore itself says this document was first written - set by the database, never by
      // whoever wrote the document (unlike its own createdAt field, which the phone fills in). Only a
      // group from before the roster moved can still be carrying the old layout's lists for real.
      const createdMs = doc.createTime && typeof doc.createTime.toMillis === 'function' ? doc.createTime.toMillis() : NaN;
      const createdBeforeSplit = createdMs < GROUP_ROSTER_SPLIT_MS;   // an unknown time (NaN) is never "before"
      try {
        const existing = await rosterRef.get();

        if (!hasOldFields) {
          // Emptied-roster repair (see the comment above). No roster at all = nothing to go on.
          if (!existing.exists) continue;
          const cur = existing.data() || {};
          const curMembers = strings(cur.memberIds);
          if (creatorId && !curMembers.includes(creatorId)) {
            const memberIds = [creatorId, ...curMembers];
            const adminIds = Array.from(new Set([creatorId, ...strings(cur.adminIds)]));
            const bannedIds = strings(cur.bannedIds).filter((x) => x !== creatorId);
            await db.batch()
              .set(rosterRef, { memberIds, adminIds, bannedIds })
              .set(indexRef(creatorId), { joinedAt: data.createdAt || Date.now() })
              .update(doc.ref, { membersCount: memberIds.length })
              .commit();
            repaired++;
            console.error('migrateGroupRostersOnce: group', doc.id, 'had an emptied roster - its creator was put back as a member; everyone else has to be let back in by the creator');
          } else if (curMembers.length >= 1) {
            await db.batch().update(doc.ref, { membersCount: curMembers.length }).commit();   // only the public count was wrong
            repaired++;
          }
          continue;
        }

        let memberIds, adminIds, bannedIds;
        // true = the public document disagreed with a roster that already existed (the stale-fields
        // case above), as opposed to an ordinary migration that was simply interrupted and is resuming.
        let disagreed = false;
        if (existing.exists) {
          // The roster is already the truth - never overwrite it from the public document.
          const cur = existing.data() || {};
          memberIds = strings(cur.memberIds); adminIds = strings(cur.adminIds); bannedIds = strings(cur.bannedIds);
          disagreed = JSON.stringify([memberIds, adminIds, bannedIds]) !== JSON.stringify([strings(data.memberIds), strings(data.adminIds), strings(data.bannedIds)]);
          if (creatorId && !memberIds.includes(creatorId)) {
            memberIds = [creatorId, ...memberIds];
            adminIds = Array.from(new Set([creatorId, ...adminIds]));
            bannedIds = bannedIds.filter((x) => x !== creatorId);
            await db.batch().set(rosterRef, { memberIds, adminIds, bannedIds }).commit();
            disagreed = true;   // the public count needs putting right below as well
            console.error('migrateGroupRostersOnce: group', doc.id, 'had a roster without its own creator - the creator was put back as a member');
          }
        } else if (createdBeforeSplit) {
          memberIds = strings(data.memberIds); adminIds = strings(data.adminIds); bannedIds = strings(data.bannedIds);
          // Step 1: the private roster copy, alone - independent of group size.
          await db.batch().set(rosterRef, { memberIds, adminIds, bannedIds }).commit();
        } else {
          // Not a group from before the roster moved (see createdBeforeSplit above), so the lists on
          // its public document are not a leftover of the old layout - somebody added them afterwards.
          // They are not believed: the group gets a roster holding its creator alone, and the fields
          // are taken off below like any other stale ones.
          if (!creatorId) { console.error('migrateGroupRostersOnce: group', doc.id, 'has member lists on its public document, no roster and no creator - left alone'); continue; }
          memberIds = [creatorId]; adminIds = [creatorId]; bannedIds = [];
          await db.batch().set(rosterRef, { memberIds, adminIds, bannedIds }).commit();
          disagreed = true;
          console.error('migrateGroupRostersOnce: group', doc.id, 'was made after the roster moved but carried member lists on its public document and had no roster - those lists were NOT used; it was given a roster with its creator only');
        }

        // Step 2: the reverse index, chunked well under the 500-writes-per-batch cap.
        const validUids = memberIds.filter((uid) => !!uid);
        for (let i = 0; i < validUids.length; i += GROUP_MIGRATION_INDEX_CHUNK) {
          const chunk = validUids.slice(i, i + GROUP_MIGRATION_INDEX_CHUNK);
          const indexBatch = db.batch();
          for (const uid of chunk) {
            indexBatch.set(indexRef(uid), { joinedAt: data.createdAt || Date.now() });
          }
          await indexBatch.commit();
        }

        // Step 3: only now delete the old exposed fields - see the big comment above for why this
        // must stay last. When the roster was already there, the public count is also put back in
        // step with it (the old admin "remove member" left it at 0).
        const cleanup = { memberIds: FieldValue.delete(), adminIds: FieldValue.delete(), bannedIds: FieldValue.delete() };
        if (disagreed && memberIds.length >= 1) cleanup.membersCount = memberIds.length;
        await db.batch().update(doc.ref, cleanup).commit();
        if (disagreed) {
          repaired++;
          console.error('migrateGroupRostersOnce: group', doc.id, 'had member lists on its public document that were not its real roster - the roster is what counts, and those fields were removed');
        } else migrated++;
      } catch (e) {
        failed++;
        console.error('migrateGroupRostersOnce: group', doc.id, 'failed:', e.message);
      }
    }
    console.log(`migrateGroupRostersOnce: scanned ${scanned} group(s), migrated ${migrated}, repaired ${repaired}, failed ${failed}${failed ? ' (will retry on next restart)' : ''}`);
  } catch (e) {
    console.error('migrateGroupRostersOnce: could not list groups:', e.message);
  }
}

// ---- ONE-TIME MIGRATION: legacy public voice-message files (code review finding, task #163) ----
// /api/audio/playback-url (above) already refuses a legacy voice message's playback URL to anyone who
// is not a genuine member of its conversation - but what it hands back for a legacy message is still
// the SAME bare public R2 address that has existed since the message was first sent, and a public
// bucket has no per-key ACL, so that exact address stays fetchable by anyone who has ever seen it
// (through this endpoint, through the chat screen's own Firestore listener reading mediaUrl directly,
// through a server log or cached response, anywhere) forever, with NO further membership check,
// completely bypassing this server. The membership check above stops someone from *discovering* that
// address through this endpoint if they were never in the chat; it cannot make an address that is
// already public stop being public. The only real fix is to actually move each legacy file's bytes
// onto the private bucket and repoint its message at the new r2key: form - this function does exactly
// that, automatically, for every pre-existing voice message, the same way migrateGroupRostersOnce()
// above backfills pre-existing groups.
// Finds every VOICE message across every conversation AND every pageConversation in one query (a
// Firestore collection-group query against every "messages" subcollection, regardless of parent) and,
// for each one still on the public bucket: downloads its bytes, re-uploads them to the private bucket
// under the SAME key, repoints the message's mediaUrl at 'r2key:<key>' (the same form newly sent
// messages already use - from this moment on, /api/audio/playback-url's existing, already
// membership-gated signed-URL path serves it, no route change needed), and only THEN deletes the
// original object off the public bucket. That order matters: if anything fails before the message's
// mediaUrl is actually repointed, playback keeps working exactly as before (the old public address is
// still there and still referenced) and this message is simply retried on the next restart; the old
// address is never deleted while it is still the only copy anything points to. A delete that itself
// fails (the new private copy already in place and already referenced) is logged and left for a
// future pass - worth knowing about, but no worse than today's exposure for that one file, never a
// new one, and the message itself is still counted as migrated since the part that matters (where
// playback now reads from) is already fixed.
// Guarded by r2PrivateConfig(): with no private bucket configured yet, this is a pure no-op (nothing
// to migrate TO) and is retried on every restart until that one manual infra step is done, exactly
// like the rest of the voice-privacy work.
// A full scan reads every voice message that still looks unmigrated on every call, which is fine for
// a small/medium collection but would mean re-reading a potentially large history forever even once
// there is truly nothing left to do - so once a scan finds and fully migrates (or finds already
// migrated) every voice message with zero failures, it records that in app_settings/voice_migration
// so every later restart can skip the scan entirely with one cheap document read. Any failure during a
// run simply leaves that marker unset, so the next restart scans again - and, thanks to the same
// per-item idempotency check, only the still-unmigrated messages do any real work then.
async function migrateLegacyVoiceMessagesOnce() {
  const markerRef = db.doc('app_settings/voice_migration');
  try {
    const marker = await markerRef.get();
    if (marker.exists && marker.data().legacyCleared === true) return;   // already fully done - skip the scan entirely
    const cfg = r2Config();
    const privateCfg = r2PrivateConfig();
    if (!cfg || !privateCfg) {
      console.log('migrateLegacyVoiceMessagesOnce: private bucket not configured yet - skipping (will retry on next restart)');
      return;
    }
    const snap = await db.collectionGroup('messages').where('messageType', '==', 'VOICE').get();
    let scanned = 0, migrated = 0, skipped = 0, unresolved = 0, failed = 0;
    for (const doc of snap.docs) {
      scanned++;
      const msg = doc.data();
      const mediaUrl = String(msg.mediaUrl || '');
      if (msg.deleted === true || !mediaUrl || mediaUrl.startsWith('r2key:')) { skipped++; continue; }   // already migrated, or nothing to migrate
      if (!mediaUrl.startsWith(`${cfg.publicUrl}/`)) { skipped++; continue; }   // not actually one of our public-bucket addresses - never ours to migrate, so never a public-exposure gap either
      // From this point on mediaUrl IS confirmed to still be sitting on OUR public bucket right now -
      // genuinely, measurably exposed - so "doesn't match the key shape we expect" must never be
      // waved through as a plain, safe skip the way the two checks above are (code review finding,
      // task #164 follow-up: this used to fall into the same `skipped` bucket as those, so the
      // completion marker below - gated only on `failed === 0` - could still get set with a real
      // public URL left behind forever, nothing ever retrying it again). It's counted and logged
      // separately as `unresolved` instead, and blocks the marker exactly like a real failure does.
      // The uid segment allows the same characters as this file's own okId() convention
      // (`_-:.` alongside alphanumerics, not just alphanumerics - see okId above), not only because a
      // real uid could contain one of those, but because a real voice upload that merely used one of
      // those characters must end up HERE, counted and retried, never silently through the safe-skip
      // checks above.
      const key = mediaUrl.slice(cfg.publicUrl.length + 1);
      if (!/^audio\/[A-Za-z0-9_\-:.]{1,128}\/\d{6}\/[a-f0-9]{32}\.m4a$/.test(key)) {
        unresolved++;
        console.error('migrateLegacyVoiceMessagesOnce: still-public URL for', doc.ref.path, "doesn't match the expected voice-upload key shape - leaving it in place, will retry on next restart:", mediaUrl);
        continue;
      }
      try {
        const getRes = await fetch(presign(cfg, { method: 'GET', key, expires: 60 }));
        if (!getRes.ok) throw new Error(`GET from public bucket failed: ${getRes.status}`);
        const bytes = Buffer.from(await getRes.arrayBuffer());
        const putHeaders = { 'content-type': 'audio/mp4', 'content-length': String(bytes.length) };
        const putRes = await fetch(presign(privateCfg, { method: 'PUT', key, expires: 60, headers: putHeaders }), { method: 'PUT', headers: putHeaders, body: bytes });
        if (!putRes.ok) throw new Error(`PUT to private bucket failed: ${putRes.status}`);
        await doc.ref.update({ mediaUrl: `r2key:${key}` });
        const delRes = await fetch(presign(cfg, { method: 'DELETE', key, expires: 60 }), { method: 'DELETE' });
        if (!delRes.ok && delRes.status !== 404) {
          console.error('migrateLegacyVoiceMessagesOnce: could not delete old public copy for', doc.ref.path, '- status', delRes.status, '(private copy is already in place and already in use; safe to clean up later)');
        }
        migrated++;
      } catch (e) {
        failed++;
        console.error('migrateLegacyVoiceMessagesOnce: message', doc.ref.path, 'failed:', e.message);
      }
    }
    console.log(`migrateLegacyVoiceMessagesOnce: scanned ${scanned} voice message(s), migrated ${migrated}, skipped ${skipped}, unresolved ${unresolved}, failed ${failed}${(failed || unresolved) ? ' (will retry on next restart)' : ''}`);
    // Never set legacyCleared while ANY still-public URL - resolved-but-failed, or never recognised
    // in the first place - is left behind: either one means a real object is still sitting in the
    // public bucket right now, and this marker is the only thing deciding whether a future restart
    // ever looks at it again.
    if (failed === 0 && unresolved === 0) await markerRef.set({ legacyCleared: true, at: Date.now() }, { merge: true });
  } catch (e) {
    console.error('migrateLegacyVoiceMessagesOnce: could not scan voice messages:', e.message);
  }
}

// ---- ONE-TIME MIGRATION: Page team roster split (code review finding, task #164) ----
// Every existing page's adminIds/editorIds used to live as plain fields on the public pages/{id}
// document, which firestore.rules has always read with "allow read: if true" (so a page's public
// profile - and Discover/browse - works for anyone, signed in or not) - meaning anyone could also
// read the full admin/editor list for every page on Salog, team member or not. The real fix moves
// adminIds/editorIds to a second, separate document instead: pages/{id}/team/roster (team-only to
// read - see firestore.rules). Every page created from here on starts with no team/roster document
// at all (a brand-new page has no admin/editor yet - see POST /api/pages/create) and gets one the
// first time someone is actually added (see POST /api/pages/:id/team); this function only backfills
// pages that already existed, with a real team, before this fix shipped.
// Runs automatically on every server boot - never a manual step - using the same idempotent,
// steps-strictly-in-order shape as migrateGroupRostersOnce() above: create the roster copy, THEN
// delete the old fields off the public document, and only once the first step has actually
// succeeded. A page's team is capped at 3 admins + 5 editors (see POST /api/pages/:id/team), so
// unlike a group's membership there is no reverse index and no risk of ever approaching Firestore's
// 500-write batch cap here - both steps safely fit in one tiny batch each. A page that still has an
// adminIds OR editorIds field on its public document has not been migrated yet; one with neither
// field left is already done (or never had a team at all) and is skipped at no cost - safe to call
// on every startup forever.
// The only user-visible cost is a brief window, on the FIRST deploy of this fix only, where a page
// team member whose page's turn has not come up yet in this scan is treated as a visitor (not yet
// recognised as admin/editor) until its roster is created - self-resolving within however long this
// one scan takes, and never a window where the OLD exposure (anyone can read any page's team) is
// still open.
async function migratePageTeamsOnce() {
  let scanned = 0, migrated = 0, failed = 0;
  try {
    const snap = await db.collection('pages').get();
    scanned = snap.size;
    for (const doc of snap.docs) {
      const data = doc.data();
      if (!('adminIds' in data) && !('editorIds' in data)) continue;   // already fully migrated, or never had a team at all
      const adminIds = Array.isArray(data.adminIds) ? data.adminIds.filter((x) => typeof x === 'string') : [];
      const editorIds = Array.isArray(data.editorIds) ? data.editorIds.filter((x) => typeof x === 'string') : [];
      try {
        if (adminIds.length || editorIds.length) {
          await db.batch().set(doc.ref.collection('team').doc('roster'), { adminIds, editorIds }).commit();
        }
        // Only now delete the old exposed fields - never before the roster copy (if there was
        // anything worth copying) has actually committed, so a crash in between always leaves the
        // old, already-open exposure as the worst case, never a page with neither copy at all.
        await db.batch().update(doc.ref, { adminIds: FieldValue.delete(), editorIds: FieldValue.delete() }).commit();
        migrated++;
      } catch (e) {
        failed++;
        console.error('migratePageTeamsOnce: page', doc.id, 'failed:', e.message);
      }
    }
    console.log(`migratePageTeamsOnce: scanned ${scanned} page(s), migrated ${migrated}, failed ${failed}${failed ? ' (will retry on next restart)' : ''}`);
  } catch (e) {
    console.error('migratePageTeamsOnce: could not list pages:', e.message);
  }
}

// ---- ONE-TIME CLEAN-UP: admin-only details that sat where other people could read them ----
// (security audit 2026-11-25). The routes that used to write these no longer do; this takes the
// ones already written out of reach. Four things, each skipped at almost no cost once done, so -
// like the migrations above - it simply runs on every start and needs no manual step:
//   1. users/{uid} is readable by anyone. It carried bannedReason / sellingDisabledReason (an
//      admin's private note about that person) and bannedBy / sellingDisabledBy (the uid of the
//      admin who did it). They are moved to user_moderation/{uid} (see moderationRef) - copied
//      first, removed second, and never copied over a newer note already kept there.
//   2. app_settings/{fees,paystack,links,home_config} are readable by anyone. Each carried
//      updatedBy, again an admin's uid; it is removed (admin_logs has always recorded who changed
//      what).
//   3. app_settings/home_config also carried blocked_ips_text, the admin's IP block list. It is
//      moved to admin_private/app_controls (see privateControlsRef) - copied first, removed second;
//      refreshBlockedIps() reads either place, so the list is in force the whole way through.
//   4. disputes/{id} is readable by that order's buyer and seller. It carried resolvedBy, and each
//      admin message in its chat carried the admin's uid as senderId. Both are removed/replaced.
//      Finding the messages means looking inside every dispute, so that part alone records
//      admin_private/migrations.disputeAdminIdsCleared once a full pass has succeeded.
// Nothing here changes who is banned, who may sell, what is blocked or how any dispute ended.
async function migratePrivateAdminDataOnce() {
  let cleaned = 0, failed = 0;
  try {
    const FIELDS = ['bannedReason', 'bannedBy', 'sellingDisabledReason', 'sellingDisabledBy'];
    const found = new Map();
    for (const f of FIELDS) {
      const snap = await db.collection('users').where(f, '>', '').limit(500).get();   // any non-empty text
      snap.docs.forEach((d) => found.set(d.id, d));
    }
    for (const d of found.values()) {
      try {
        const data = d.data() || {};
        const kept = (await moderationRef(d.id).get()).data() || {};
        const add = {}, strip = {};
        for (const f of FIELDS) {
          if (!(f in data)) continue;
          strip[f] = FieldValue.delete();
          if (typeof data[f] === 'string' && data[f] && !kept[f]) add[f] = data[f];
        }
        if (Object.keys(add).length) await moderationRef(d.id).set(add, { merge: true });
        await d.ref.update(strip);
        cleaned++;
      } catch (e) { failed++; console.error('migratePrivateAdminDataOnce: user', d.id, 'failed:', e.message); }
    }
  } catch (e) { failed++; console.error('migratePrivateAdminDataOnce: could not look for moderation notes:', e.message); }

  try {
    for (const path of ['app_settings/fees', 'app_settings/paystack', linksDocPath, 'app_settings/home_config']) {
      const ref = db.doc(path);
      const snap = await ref.get();
      if (!snap.exists) continue;
      const data = snap.data() || {};
      const strip = {};
      if ('updatedBy' in data) strip.updatedBy = FieldValue.delete();
      if (path === 'app_settings/home_config' && 'blocked_ips_text' in data) {
        const priv = await privateControlsRef().get();
        const alreadyKept = priv.exists && typeof (priv.data() || {}).blocked_ips_text === 'string';
        if (!alreadyKept) await privateControlsRef().set({ blocked_ips_text: typeof data.blocked_ips_text === 'string' ? data.blocked_ips_text : '', updatedAt: nowMs() }, { merge: true });
        strip.blocked_ips_text = FieldValue.delete();
      }
      if (Object.keys(strip).length) { await ref.update(strip); cleaned++; }
    }
  } catch (e) { failed++; console.error('migratePrivateAdminDataOnce: could not clean app_settings:', e.message); }

  try {
    const resolved = await db.collection('disputes').where('resolvedBy', '>', '').limit(500).get();
    for (const d of resolved.docs) {
      try { await d.ref.update({ resolvedBy: FieldValue.delete() }); cleaned++; }
      catch (e) { failed++; console.error('migratePrivateAdminDataOnce: dispute', d.id, 'failed:', e.message); }
    }
    const markerRef = db.doc('admin_private/migrations');
    const marker = await markerRef.get();
    if (!(marker.exists && marker.data().disputeAdminIdsCleared === true)) {
      let messageFailures = 0;
      const all = await db.collection('disputes').select().get();
      for (const d of all.docs) {
        try {
          const ms = await d.ref.collection('messages').where('senderRole', '==', 'ADMIN').get();
          for (const m of ms.docs) {
            if ((m.data() || {}).senderId === DISPUTE_ADMIN_SENDER) continue;
            await m.ref.update({ senderId: DISPUTE_ADMIN_SENDER });
            cleaned++;
          }
        } catch (e) { messageFailures++; failed++; console.error('migratePrivateAdminDataOnce: messages of dispute', d.id, 'failed:', e.message); }
      }
      if (messageFailures === 0) await markerRef.set({ disputeAdminIdsCleared: true, at: nowMs() }, { merge: true });
    }
  } catch (e) { failed++; console.error('migratePrivateAdminDataOnce: could not clean disputes:', e.message); }

  console.log(`migratePrivateAdminDataOnce: cleaned ${cleaned} document(s), failed ${failed}${failed ? ' (will retry on next restart)' : ''}`);
}

// Host is explicit (not left to Node's default) so the socket binds to every IPv4
// address, not just an IPv6-only wildcard some container networks pick when no host
// is given - Render's deploy scanner checks IPv4, so an IPv6-only bind can leave the
// process reportedly "up" in its own logs while the platform still sees no open port.
// THE COMPANY'S OWN SHOP (functions/store.js): a second app on the same accounts, in which only the
// company sells. Made here, after everything it borrows exists, and before the error handler below
// (which must stay last). The webhook above reaches it through storeHooks.
//
// THE SHOP'S OWN PAYSTACK ACCOUNT (optional): the Render environment variable
// STORE_PAYSTACK_SECRET_KEY. The marketplace's Paystack account holds money that belongs to sellers
// until an order is delivered; the shop's sales are the company's own. In one account the two are one
// balance, and a refund of the shop's can be paid out of what is being held for a seller. With this
// variable set to the secret key of a second Paystack account, everything the shop does at Paystack -
// starting a payment, checking one, refunding - goes to that account, and that account's notices
// arrive at their own address (POST /api/paystack/store-webhook, to be entered in that account's
// dashboard). Like PAYSTACK_SECRET_KEY, the key lives only in the Render environment: it is never
// read from, written to or shown by an admin page, and never touches Firestore or git.
// Not set (or the same key as the marketplace's): the shop uses the marketplace's account, as before.
const STORE_PAYSTACK_SECRET_KEY = String(process.env.STORE_PAYSTACK_SECRET_KEY || '').trim();
const shopHasOwnPaystack = /^sk_(test|live)_\w+$/.test(STORE_PAYSTACK_SECRET_KEY) && STORE_PAYSTACK_SECRET_KEY !== String(process.env.PAYSTACK_SECRET_KEY || '').trim();
if (STORE_PAYSTACK_SECRET_KEY && !shopHasOwnPaystack) console.error('STORE_PAYSTACK_SECRET_KEY is set but is not a Paystack secret key of its own (or is the marketplace\'s): the shop is using the marketplace\'s Paystack account');
console.log(`Salog Store: Paystack account - ${shopHasOwnPaystack ? `its own (${STORE_PAYSTACK_SECRET_KEY.startsWith('sk_test_') ? 'TEST' : 'LIVE'})` : 'the marketplace\'s'}`);
const shopPaystack = shopHasOwnPaystack ? (method, path, body) => paystackWithKey(STORE_PAYSTACK_SECRET_KEY, method, path, body) : paystack;
const store = require('./store').createStore({
  db, paystack: shopPaystack, askForRefund: (body) => askForRefund(body, shopPaystack), verifyRefundByReference: (reference) => verifyRefundByReference(reference, shopPaystack),
  refundRowState, quoteGiglDelivery, listInOrder, r2Config, r2PrivateConfig, presign, crypto, nowMs, clip, fail,
  // Lets this project's accounts use an authenticator app as a second step at sign-in (the shop's admin
  // page: Settings, pressed by the owner). A setting of the project's sign-in, changed once; it needs
  // "Firebase Authentication with Identity Platform" on the project, and says so if that is missing.
  // the sign-in of this uid, as the service gives it (it throws 'auth/user-not-found' when there is none): the shop reads the answer itself
  accountLookup: (uid) => getAuth().getUser(uid),
  // papers by e-mail: off (null) until BREVO_API_KEY and STORE_MAIL_FROM are set in the Render environment - see storeMail.js
  mail: require('./storeMail').createMailer({ fetch, key: process.env.BREVO_API_KEY, from: process.env.STORE_MAIL_FROM, log: console }),
  enableTotp: async () => { await getAuth().projectConfigManager().updateProjectConfig({ multiFactorConfig: { state: 'ENABLED', providerConfigs: [{ state: 'ENABLED', totpProviderConfig: { adjacentIntervals: 5 } }] } }); },
  // One notice to one phone that has the Salog Store app. 'ok', 'dead' (that phone is gone - the shop
  // forgets it) or why it was not sent. Data only, as the marketplace's are: the app draws the notice.
  // an account by the e-mail address it signs in with (to put someone on the shop's staff list): { uid, email } or null
  findUser: async (email) => { try { const u = await getAuth().getUserByEmail(String(email).toLowerCase()); return u ? { uid: u.uid, email: u.email || '' } : null; } catch (e) { return null; } },
  sendPush: async (token, data) => {
    if (await isPushPaused()) return 'paused';
    try { await getMessaging().send({ token, data, android: { priority: 'high' } }); return 'ok'; } catch (e) {
      const code = String((e && e.code) || '');
      if (/registration-token-not-registered|invalid-argument|invalid-registration-token/.test(code)) return 'dead';
      console.warn('store push failed:', code || (e && e.message));
      return 'failed';
    }
  },
});
if (shopHasOwnPaystack) {
  // The shop's notices come to their own address (POST /api/paystack/store-webhook, registered far
  // above, beside the marketplace's - see there for why), signed with the shop's own key.
  storeHooks.webhook = (rawBody, signature) => store.webhook(rawBody, signature, STORE_PAYSTACK_SECRET_KEY);
  // A payment named as the shop's ("STO-...") that arrives in the MARKETPLACE's account is in the
  // wrong account: the shop could not refund it, and it is not the marketplace's either. It is acted
  // on by neither - the reconciliation report lists it (SHOP_NO_RECORD) for a person to deal with.
  const misplaced = (what) => async (data) => {
    const ref = String((data && (data.reference || data.transaction_reference || (data.transaction && data.transaction.reference))) || '');
    if (!ref.startsWith('STO-')) return false;
    console.error(`paystack webhook: a shop ${what} (${ref}) arrived in the marketplace's account - left alone`);
    return true;
  };
  storeHooks.paid = misplaced('payment');
  storeHooks.refund = misplaced('refund');
  storeHooks.dispute = async (eventName, data) => misplaced('dispute')(data);
  // ...and what the shop is giving back leaves the shop's account, not this one: nothing to count here
} else {
  storeHooks.paid = store.onPaid;
  storeHooks.refund = store.onRefundEvent;
  storeHooks.dispute = store.onDisputeEvent;
  storeHooks.moneyBack = store.moneyOnItsWayBack;
}
storeHooks.accountBlock = store.accountBlock;
storeHooks.accountErase = store.accountErase;
storeHooks.shopPaths = store.shopPaths;
storeHooks.accountKeep = store.accountKeep;
storeHooks.accountGone = store.accountGone;
storeHooks.knowsPayment = store.knowsPayment;
store.register(app, {
  // (the shop's admin routes let its staff in as well as administrators - storeStaffAuth; each route then checks the role)
  auth: storeBuyerAuth, adminAuth: storeStaffAuth, adminAudit, isStoreOwner,
  // THE SHOP'S ADMIN PAGE HAS ITS OWN BUDGET, and looking is counted apart from doing. It used to share Salog's
  // 20 a minute for everything: one tab of the page reads two to five things, so a person walking through a
  // few tabs was told "Too many admin actions" having done nothing. Reading: 300 a minute. Changing something
  // (a sale at the counter is two): 120 a minute. Each per signed-in person, as before. (And the page itself
  // waits and asks again when it is told 429 - see `patient` in store-admin.html.)
  adminLimit: /*shop-admin-limit*/(() => {
    const reads = rateLimit({ windowMs: 60_000, limit: 300, standardHeaders: true, legacyHeaders: false, keyGenerator: userKey, message: ADMIN_RATE_MSG });
    const changes = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false, keyGenerator: userKey, message: ADMIN_RATE_MSG });
    return (req, res, next) => (req.method === 'GET' ? reads : changes)(req, res, next);
  })()/*end*/,
  readLimit: rateLimit({ windowMs: 60_000, limit: dynLimit(120), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey }),
  payLimit: rateLimit({ windowMs: 60_000, limit: dynLimit(15), standardHeaders: true, legacyHeaders: false, keyGenerator: userKey }),
  // a product's picture arrives as the body of the request (see uploadImage); JSON bodies are capped far lower
  rawImage: express.raw({ type: ['image/jpeg', 'image/png', 'image/webp'], limit: '7mb' }),
  // a short video of goods being returned (store.js checks what the bytes are, and their size, again)
  rawVideo: express.raw({ type: ['video/mp4', 'video/webm'], limit: '16mb' }),
  // a PDF sent with a complaint (storeCare.js checks what the bytes are, and their size, again)
  rawDoc: express.raw({ type: ['application/pdf'], limit: '6mb' }),
});
let storeSweeping = false, storeSweptAt = 0;
function storeSweep() {
  if (storeSweeping) return;
  storeSweeping = true;
  store.sweep().catch((e) => console.error('store sweep', e.message)).finally(() => { storeSweeping = false; storeSweptAt = nowMs(); });
}
setInterval(storeSweep, 10 * 60 * 1000).unref();
wakeStoreSweep = () => { if (nowMs() - storeSweptAt > 5 * 60 * 1000) storeSweep(); };

// AN ADDRESS UNDER /api THAT IS NO ROUTE: answered in the JSON the app and the admin pages read ({ error }), not
// with Express's own web page ("Cannot GET ..."), which they cannot read - an app of an older version asking for
// something since removed is told so in words. (After every route, the shop's included; before the error handler.)
function noSuchRoute(req, res, next) {
  if (!req.path.startsWith('/api/')) return next();
  fail(res, 404, 'not found');
}
app.use(noSuchRoute);

// An error no route caught. LAST of everything registered on the app, because Express hands an error to
// the next error handler after the route it came from: this stood in the middle of the file, with the
// routes for reviews, the two legal pages and deleting an account registered after it (28 November
// 2026). An error there had no handler of ours, and Express's own answered instead - a web page, not
// the JSON the app reads, and with the server's stack trace in it (NODE_ENV is not set to production
// on the host).
// What the phone sent could not be read (broken JSON) or was too big: that is the sender's mistake, and
// it is answered as one (400 / 413) instead of as a fault of the server (500).
function routeErrorHandler(err, req, res, next) {
  const kind = err && err.type;
  const status = kind === 'entity.too.large' ? 413 : (kind === 'entity.parse.failed' || kind === 'encoding.unsupported' || kind === 'charset.unsupported' || kind === 'request.aborted') ? 400 : 500;
  if (status === 500) console.error('unhandled route error:', req.method, req.path, err && err.message);
  if (res.headersSent) return next(err);
  const msg = status === 413 ? 'That is too large to send.' : status === 400 ? 'The request could not be read.' : 'server error';
  res.status(status).json({ error: msg, message: msg });
}
app.use(routeErrorHandler);

const server = app.listen(process.env.PORT || 3000, '0.0.0.0', () => {
  console.log('Salog escrow server up');
  // Fire-and-forget, after the port is already bound, so a slow or large first-run migration
  // never delays Render's own health check - see migrateGroupRostersOnce's own comment above.
  migrateGroupRostersOnce().catch((e) => console.error('migrateGroupRostersOnce: unexpected error:', e.message));
  migrateLegacyVoiceMessagesOnce().catch((e) => console.error('migrateLegacyVoiceMessagesOnce: unexpected error:', e.message));
  migratePageTeamsOnce().catch((e) => console.error('migratePageTeamsOnce: unexpected error:', e.message));
  migratePrivateAdminDataOnce().catch((e) => console.error('migratePrivateAdminDataOnce: unexpected error:', e.message));
});

// A new version being deployed (or the host moving the service) stops this copy with SIGTERM. With no
// handler Node ends the process at that instant, in the middle of whatever was being answered - a
// checkout being recorded, a payout being sent. So: take no new connections, let the requests already
// here finish, then go; and go anyway after 25 seconds (the host waits 30 before it kills the process).
let shuttingDown = false;
process.on('SIGTERM', () => {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('SIGTERM: finishing the requests in flight, then stopping');
  try { server.close(() => process.exit(0)); } catch (e) { process.exit(0); }
  setTimeout(() => process.exit(0), 25000).unref();
});
