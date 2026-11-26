'use strict';
// Builds a real instance of onChargeSuccess() - the function that turns a confirmed Paystack payment
// into an order, or gives the money back when it cannot - together with everything the refund side of
// it now leans on: askForRefund(), settleCheckoutRefund(), the claim helpers and reconcileCheckouts().
// Extracted byte-for-byte from the CURRENT functions/index.js - never a hand-copied reimplementation.
//
// Why this module exists: until now no test ran the real onChargeSuccess() at all. The suite that
// covers reconcileCheckouts() (refundClaimModule.js) deliberately replaces it with a recording fake,
// and that left the block at its very end - the refund sent the moment a payment cannot become an
// order - never executed by anything. That block read a variable that only exists inside the
// transaction above it and threw on every single call. A test that runs the real function is the only
// kind that can see a mistake like that, so this module pulls the whole of it in: the checkout
// transaction, the stock and order-creation code, and the refund at the end.
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services - see
// test/integration/README.md for what that means.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');
const { extractRefundShared } = require('./refundSharedSource');

function extractChargeSuccessSource() {
  const source = readIndexSource();
  const shared = extractRefundShared(source);
  return [
    extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH),
    extractLine(source, 'const MIN = 60 * 1000;', INDEX_JS_PATH),
    extractLine(source, "const naira0 = (n) => '₦' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });", INDEX_JS_PATH),
    extractLine(source, 'const refundProcessed = (r) =>', INDEX_JS_PATH),
    extractLine(source, 'const refundConfirmedFailed = (r) =>', INDEX_JS_PATH),
    shared.states,
    // timelineEntry() (and walletLedgerEntry(), defined right after it - unused here, harmless).
    extractBetween(source, 'function timelineEntry', '\n// PUSH NOTIFICATIONS', INDEX_JS_PATH),
    // parseVariants/stockFor/stockDeltaUpdate/... - the stock code the order-creating branch uses.
    extractBetween(source, 'function parseVariants', '\n// Lower a product', INDEX_JS_PATH),
    // REFUND_REASON_TEXT, refundReasonText(), checkoutTitleFor() and onChargeSuccess() itself.
    extractBetween(source, 'const REFUND_REASON_TEXT = {', '\n// Asks Paystack for one refund under one reference', INDEX_JS_PATH),
    shared.askAndSettleCheckout,
    shared.allDocs,
    // verifyRefundByReference(), settlePartialItemRefundIfStillCurrent() and the three claim helpers.
    extractBetween(source, 'async function verifyRefundByReference', '\n// uid = the buyer/seller asking', INDEX_JS_PATH),
    // reconcileCheckouts() and workCheckoutRefund() - with the REAL onChargeSuccess() behind them here.
    extractBetween(source, 'async function reconcileCheckouts', '\n// A payout is debited BEFORE the transfer is sent', INDEX_JS_PATH),
  ];
}

// paystackImpl: (method, path, body) => Promise<{ ok, httpStatus, json }>.
// settings: what getSettings() returns (only checkoutHoldHours is read here).
function buildChargeSuccessModule(db, paystackImpl, settings) {
  const notifications = [];
  const globals = {
    db, paystack: paystackImpl,
    getSettings: async () => Object.assign({ checkoutHoldHours: 6 }, settings || {}),
    FieldValue: { increment: (n) => ({ __increment: n }) },
    notifyUser: (uid, payload) => { notifications.push({ uid, payload }); },
    // A blue-tick payment and the feed's interest signals are other subjects entirely.
    onVerificationPaid: async () => {}, applySignals: async () => [],
    productFacts: () => null, noteBoughtTogether: async () => {},
  };
  const mod = loadFreshModule(extractChargeSuccessSource(), globals, [
    'onChargeSuccess', 'reconcileCheckouts', 'settleCheckoutRefund', 'askForRefund', 'workCheckoutRefund',
  ]);
  return Object.assign({ notifications }, mod);
}

module.exports = { buildChargeSuccessModule, extractChargeSuccessSource };
