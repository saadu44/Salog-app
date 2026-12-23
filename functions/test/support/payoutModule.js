'use strict';
// Builds a fresh, real instance of the /api/payouts/instant-transfer route, the admin-only OTP-finalize
// route, and the onTransferDone/reuseExistingPayout settlement logic all three share with the webhook
// and the background reconciler -- extracted byte-for-byte from the CURRENT functions/index.js -- never
// a hand-copied reimplementation. Shared by test/mocked/payout-idempotency.test.js and
// test/mocked/payout-destination-claim.test.js (two different security fixes living in the seller-
// facing route) and test/mocked/payout-otp-and-terminal-failures.test.js (the OTP-persistence,
// finalize_transfer, and abandoned/blocked/rejected terminal-failure fix).
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');
const { extractFeeGuards } = require('./settingsSource');

function extractPayoutSource() {
  const source = readIndexSource();
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  const clipSrc = extractLine(source, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH);
  const failSrc = extractLine(source, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH);
  const minSrc = extractLine(source, 'const MIN = 60 * 1000;', INDEX_JS_PATH);
  // walletLedgerEntry() - a full financial-ledger audit found the balance-changing code below (the
  // instant-transfer debit, and onTransferDone's reversed/failed restore branches) had no ledger record
  // at all, and gave each one one of these. Reuses the SAME extraction span as orderRefundModule.js/
  // webhookRefundModule.js (`function timelineEntry` -> `// PUSH NOTIFICATIONS`) rather than inventing a
  // second marker pair for the same span - timelineEntry itself is pulled in too and unused here, harmless.
  const walletLedgerEntrySrc = extractBetween(source, 'function timelineEntry', '\n// PUSH NOTIFICATIONS', INDEX_JS_PATH);
  // payoutIntentKey, TERMINAL_TRANSFER_FAILURES, FAILURE_NOTES, onTransferDone, reuseExistingPayout: the
  // persistent idempotency lock and the one function (onTransferDone) that every settlement path --
  // webhook, reconciler, a client retry, and now the admin OTP-finalize route below -- funnels through.
  const lockAndSettle = extractBetween(source, 'const payoutIntentKey = ', '\nasync function refundOneOrder', INDEX_JS_PATH);
  // payoutFeeFor + the full /api/payouts/instant-transfer route itself.
  const route = extractBetween(source, 'const payoutFeeFor = ', '\n// 8. ADMIN', INDEX_JS_PATH);
  // The read-only admin payouts list (GET /api/admin/payouts) -- a separate, non-contiguous block
  // further down the file, between /api/admin/overview and the admin-only finalize-otp route below
  // (verified not to overlap any other test-support module's own extraction range: nothing else extracts
  // from anywhere in this file by searching for text inside this specific route). Added together with
  // the payout_secrets follow-up fix, since that fix changed exactly how this route derives its
  // response's otpPending field, and admin.html's own "needs OTP" control depends on it being right.
  const listRoute = extractBetween(source, "app.get('/api/admin/payouts', adminReadLimit, adminAuth, async (req, res) => {", '\n\n// An admin-only way to answer Paystack', INDEX_JS_PATH);
  // The admin-only finalize-otp route -- a separate, non-contiguous block much further down the file,
  // between /api/admin/payouts and /api/admin/banks (verified, when this was written, not to overlap
  // any OTHER test-support module's own extraction range - see adminPayoutRoutesModule.js and
  // banksModule.js, which independently extract the routes immediately before and after this one from
  // this same canonical source).
  const finalizeOtpRoute = extractBetween(source, "app.post('/api/admin/payouts/:id/finalize-otp'", "app.get('/api/admin/banks'", INDEX_JS_PATH);
  // feesNotSet() and friends: the withdrawal route refuses to run while the admin has not set the fee
  // kept from a withdrawal (see settingsSource.js). The settings themselves stay this module's own.
  return [nowMsSrc, clipSrc, failSrc, minSrc, extractFeeGuards(source), walletLedgerEntrySrc, lockAndSettle, route, listRoute, finalizeOtpRoute];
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
    // The admin finalize-otp route's and admin payouts list route's own middleware -- no-ops here, same
    // as every other test module that extracts an admin route (see adminPayoutRoutesModule.js/orderRefundModule.js).
    adminLimit: (req, res, next) => next(), adminAuth: (req, res, next) => next(), adminAudit: (req, res, next) => next(),
    adminReadLimit: (req, res, next) => next(),
  };
  const mod = loadFreshModule(extractPayoutSource(), globals, ['onTransferDone']);
  return {
    handler: mod.routeFor('/api/payouts/instant-transfer'),
    listPayoutsHandler: mod.routeFor('/api/admin/payouts'),
    finalizeOtpHandler: mod.routeFor('/api/admin/payouts/:id/finalize-otp'),
    onTransferDone: mod.onTransferDone,
  };
}

module.exports = { buildPayoutModule, extractPayoutSource };
