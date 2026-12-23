'use strict';
// Builds real instances of the admin's read-only money pages - GET /api/admin/overview (the counts on
// the home page), GET /api/admin/money-attention (refunds and chargebacks that need a person) and
// GET /api/admin/money-owed (what is owed, beside what Paystack holds) - extracted byte-for-byte from
// the CURRENT functions/index.js. Settings come from a plain object the test supplies; Paystack is
// asked only for its balance.
//
// MOCKED: Firestore is the stand-in in ./mockFirestore.js - see test/integration/README.md.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');
const { extractRefundShared } = require('./refundSharedSource');
const { extractFeeGuards } = require('./settingsSource');

function extractAdminMoneySource() {
  const s = readIndexSource();
  return [
    extractLine(s, 'const nowMs = () => Date.now();', INDEX_JS_PATH),
    extractLine(s, 'const MIN = 60 * 1000;', INDEX_JS_PATH),
    extractLine(s, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH),
    extractLine(s, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH),
    extractLine(s, 'const countOf = async (q) =>', INDEX_JS_PATH),
    extractLine(s, 'const wholeRefundAmountKobo = (o) =>', INDEX_JS_PATH),
    // sellerPayoutNgn() + orderMoneySplit(): how one order's money divides
    extractBetween(s, 'function sellerPayoutNgn', '\nasync function releaseOrder', INDEX_JS_PATH),
    extractBetween(s, 'const checkoutTitleFor = (c) => c.isCart', '\n\nasync function onChargeSuccess', INDEX_JS_PATH),
    extractFeeGuards(s),
    extractRefundShared(s).allDocs,
    extractBetween(s, "app.get('/api/admin/overview'", "\napp.get('/api/admin/payouts'", INDEX_JS_PATH),
  ];
}

// settings: what getSettings() returns. paystackBalanceKobo: what Paystack says it holds (null = Paystack cannot be reached).
// storeHooks: what the company's own shop (functions/store.js) is giving back - by default nothing.
function buildAdminMoneyModule(db, { settings, paystackBalanceKobo = 0, storeHooks } = {}) {
  const pass = (req, res, next) => next();
  const mod = loadFreshModule(extractAdminMoneySource(), {
    db, storeHooks: storeHooks || { moneyBack: async () => ({ kobo: 0, count: 0 }) },
    getSettings: async () => Object.assign({ escrowPercent: 2, escrowFlatNgn: 0, payoutFeeSmallNgn: 0, payoutFeeMediumNgn: 0, payoutFeeLargeNgn: 0, verifyPriceUserNgn: 1000, verifyPricePageNgn: 2000 }, settings || {}),
    paystack: async (method, urlPath) => (urlPath === '/balance' && paystackBalanceKobo !== null
      ? { ok: true, json: { data: [{ currency: 'NGN', balance: paystackBalanceKobo }] } }
      : { ok: false, httpStatus: 0, json: {}, networkError: true }),
    adminReadLimit: pass, adminLimit: pass, adminAuth: pass,
  }, []);
  return { overview: mod.routeFor('/api/admin/overview'), attention: mod.routeFor('/api/admin/money-attention'), owed: mod.routeFor('/api/admin/money-owed') };
}

module.exports = { buildAdminMoneyModule, extractAdminMoneySource };
