'use strict';
// Builds real instances of the admin's two read-only checks - buildRefundCheck() (Salog's refunds
// against Paystack's refund records) and buildEscrowCheck() (orders against sellers' ledgers) - and
// their routes, extracted byte-for-byte from the CURRENT functions/index.js.
//
// MOCKED: Firestore is the stand-in in ./mockFirestore.js; Paystack is whatever function the test
// hands in (see paystackWithRefunds() below for the usual one). No live service is contacted.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');
const { extractRefundShared } = require('./refundSharedSource');

function extractMoneyChecksSource() {
  const s = readIndexSource();
  const shared = extractRefundShared(s);
  return [
    extractLine(s, 'const nowMs = () => Date.now();', INDEX_JS_PATH),
    extractLine(s, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH),
    extractLine(s, 'const wholeRefundAmountKobo = (o) =>', INDEX_JS_PATH),
    extractLine(s, 'const okId = (s) =>', INDEX_JS_PATH),
    shared.states,      // REFUND_STATES_IN_FLIGHT, refundRowState()
    shared.allDocs,
    extractBetween(s, 'function sellerPayoutNgn', '\nasync function releaseOrder', INDEX_JS_PATH),   // + orderMoneySplit()
    // verifyRefundByReference(), lookUpRefund(), refundRowIsFor() (and the claim helpers after them, unused here)
    extractBetween(s, 'async function verifyRefundByReference', '\n// uid = the buyer/seller asking', INDEX_JS_PATH),
    extractBetween(s, '// 8b. REFUND CHECK and ESCROW CHECK', '\n// ---------------------------------------------------------------\n// 9. ADMIN TOOLS', INDEX_JS_PATH),
  ];
}

function buildMoneyChecksModule(db, paystackImpl) {
  const pass = (req, res, next) => next();
  const mod = loadFreshModule(extractMoneyChecksSource(), {
    db, paystack: paystackImpl || (async () => ({ ok: false, httpStatus: 0, json: {}, networkError: true })),
    adminLimit: pass, adminAuth: pass, adminAudit: pass,
  }, ['buildRefundCheck', 'buildEscrowCheck', 'lookUpRefund', 'MONEY_CHECK_LIST', 'REFUND_CHECK_LOOKUPS', 'REFUND_CHECK_PAGES']);
  return Object.assign(mod, { refundRoute: mod.routeFor('/api/admin/jobs/refund-check'), escrowRoute: mod.routeFor('/api/admin/jobs/escrow-check') });
}

// A Paystack stand-in for the refund check.
//   byReference  { '<refund reference>': record | [records] | 'unreachable' } - what GET /refund?reference= answers
//                (a reference not named here: an empty list, i.e. "Paystack has no such refund")
//   listed       the records GET /refund?from=..&to=.. lists, in pages of 100 (or 'unreachable')
//   transactions { '<Paystack's number for a payment>': '<its reference>' } - what GET /transaction/:id answers
// `asked` records every request made, so a test can show that nothing but GETs was sent.
function paystackWithRefunds({ byReference = {}, listed = [], transactions = {} } = {}) {
  const asked = [];
  const down = { ok: false, httpStatus: 0, json: {}, networkError: true };
  const impl = async (method, urlPath) => {
    asked.push(method + ' ' + urlPath);
    if (method !== 'GET') throw new Error('the checks must only read: ' + method + ' ' + urlPath);
    const one = /^\/refund\?reference=([^&]+)$/.exec(urlPath);
    if (one) {
      const hit = byReference[decodeURIComponent(one[1])];
      if (hit === 'unreachable') return down;
      return { ok: true, json: { data: hit === undefined ? [] : Array.isArray(hit) ? hit : [hit] } };
    }
    const page = /^\/refund\?from=[^&]+&to=[^&]+&perPage=100&page=(\d+)$/.exec(urlPath);
    if (page) {
      if (listed === 'unreachable') return down;
      const n = Number(page[1]);
      return { ok: true, json: { data: listed.slice((n - 1) * 100, n * 100) } };
    }
    const txn = /^\/transaction\/(\d+)$/.exec(urlPath);
    if (txn) return transactions[txn[1]] ? { ok: true, json: { data: { id: Number(txn[1]), reference: transactions[txn[1]] } } } : { ok: false, httpStatus: 404, json: { message: 'Transaction not found' } };
    return down;
  };
  return { impl, asked };
}

module.exports = { buildMoneyChecksModule, extractMoneyChecksSource, paystackWithRefunds };
