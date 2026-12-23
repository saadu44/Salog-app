'use strict';
// Builds real instances of the blue-tick payment code in functions/index.js - verSubject, setTick,
// the three /api/verification routes, activateVerification() and onVerificationPaid() - extracted
// byte-for-byte from the CURRENT file, against the shared in-memory Firestore mock (whose
// transactions really do re-run when a document they read is changed underneath them, which is the
// whole point of the test this exists for: two deliveries of the same payment at the same moment).
// Paystack and the push are stand-ins that only record what they were asked to do.
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule, makeReq, makeRes } = require('./httpHarness');
const { makeMockFirestore } = require('./mockFirestore');
const { extractFeeGuards } = require('./settingsSource');

function extractVerificationSource() {
  const s = readIndexSource();
  return [
    extractLine(s, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH),
    extractLine(s, "const okId = (s) => typeof s === 'string' &&", INDEX_JS_PATH),
    // feesNotSet() and friends: paying for the tick is refused while the admin has not set its price
    // (see settingsSource.js). The settings themselves stay this module's own (getSettings below).
    extractFeeGuards(s),
    extractBetween(s, 'const DAY_MS = 24 * 3600 * 1000;', '\n// Safety net: a payment whose webhook was lost', INDEX_JS_PATH),
  ];
}

const pass = (req, res, next) => next();

/** [db] may be a mock shared between two modules (two "server processes" working on the same
 *  database), or omitted to get a fresh one from [seed]. */
function buildVerificationModule(seedOrDb, overrides) {
  const db = seedOrDb && typeof seedOrDb.runTransaction === 'function' ? seedOrDb : makeMockFirestore(seedOrDb || {});
  const refunds = [];
  const notices = [];
  const globals = Object.assign({
    db,
    nowMs: () => Date.now(),
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    getSettings: async () => ({ verifyDays: 30, verifyPriceUserNgn: 1000, verifyPricePageNgn: 2000 }),
    paystack: async (method, path, body) => { if (path === '/refund') refunds.push(body); return { ok: true, json: { data: {} } }; },
    notifySocial: (uid, title, body) => { notices.push({ uid, title, body }); },
    supportReadLimit: pass, strictLimit: pass, blockDuringMaintenance: pass, auth: pass,
  }, overrides || {});
  const mod = loadFreshModule(extractVerificationSource(), globals, ['onVerificationPaid', 'activateVerification']);
  return { db, refunds, notices, onVerificationPaid: mod.onVerificationPaid, activateVerification: mod.activateVerification, pay: mod.routeFor('/api/verification/pay') };
}

module.exports = { buildVerificationModule, makeMockFirestore, makeReq, makeRes };
