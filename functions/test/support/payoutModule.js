'use strict';
// Builds a fresh, real instance of the /api/payouts/instant-transfer route (plus the onTransferDone/
// reuseExistingPayout settlement logic it shares with the webhook and the background reconciler),
// extracted byte-for-byte from the CURRENT functions/index.js -- never a hand-copied reimplementation.
// Shared by test/mocked/payout-idempotency.test.js and test/mocked/payout-destination-claim.test.js,
// which exercise two different security fixes living in this same route.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractPayoutSource() {
  const source = readIndexSource();
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  const clipSrc = extractLine(source, "const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);", INDEX_JS_PATH);
  const failSrc = extractLine(source, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH);
  const minSrc = extractLine(source, 'const MIN = 60 * 1000;', INDEX_JS_PATH);
  // payoutIntentKey, onTransferDone, reuseExistingPayout: the persistent idempotency lock and the one
  // function (onTransferDone) that every settlement path -- webhook, reconciler, and a client retry --
  // funnels through.
  const lockAndSettle = extractBetween(source, 'const payoutIntentKey = ', '\nasync function refundOneOrder', INDEX_JS_PATH);
  // payoutFeeFor + the full /api/payouts/instant-transfer route itself.
  const route = extractBetween(source, 'const payoutFeeFor = ', '\n// 8. ADMIN', INDEX_JS_PATH);
  return [nowMsSrc, clipSrc, failSrc, minSrc, lockAndSettle, route];
}

// `cfgOverrides` lets a test shrink/loosen the daily-limit or new-account-hold settings; everything
// else defaults to admin.html's own documented defaults.
function buildPayoutModule(db, paystackImpl, cfgOverrides) {
  const cfg = Object.assign({
    minPayoutNgn: 500, maxPayoutNgn: 500000,
    payoutFeeSmallNgn: 50, payoutFeeMediumNgn: 100, payoutFeeLargeNgn: 200,
    maxPayoutsPerDay: 5, maxPayoutNgnPerDay: 200000,
    newPayoutAccountHoldHours: 0,   // 0 = off, per admin.html's own documented meaning -- keeps these tests on the lock/claim/balance logic, not the separate new-destination-hold feature
  }, cfgOverrides);
  const globals = {
    db, paystack: paystackImpl, getSettings: async () => cfg,
    FieldValue: { increment: (n) => ({ __increment: n }) },
    notifyUser: async () => {}, naira0: (n) => '₦' + n,
    blockDuringMaintenance: (req, res, next) => next(),
    strictLimit: (req, res, next) => next(),
    auth: (req, res, next) => next(),
  };
  const mod = loadFreshModule(extractPayoutSource(), globals, ['onTransferDone']);
  return { handler: mod.routeFor('/api/payouts/instant-transfer'), onTransferDone: mod.onTransferDone };
}

module.exports = { buildPayoutModule, extractPayoutSource };
