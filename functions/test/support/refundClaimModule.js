'use strict';
// Builds real instances of claimItemRefundAttempt()/retryPendingItemRefunds() and
// claimCheckoutRefundAttempt()/reconcileCheckouts() (functions/index.js) -- the atomic-claim fix for
// two refund-retry loops a second AI's security review found racing on a plain, non-transactional
// cooldown-and-attempt-bump before ever calling Paystack (see claimRefundAttempt(), right above this
// code in index.js, which closed the exact same gap once already for full order refunds -- "found by
// a security audit" -- just never carried over to these two other refund code paths until now).
// Extracted byte-for-byte from the CURRENT functions/index.js -- never a hand-copied reimplementation.
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services -- see
// test/integration/README.md for what that means.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');
const { extractRefundShared } = require('./refundSharedSource');

function extractRefundClaimSource() {
  const source = readIndexSource();
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  const minSrc = extractLine(source, 'const MIN = 60 * 1000;', INDEX_JS_PATH);
  // refundProcessed()/refundConfirmedFailed() - the status-awareness fix's own tiny helpers, defined
  // right next to paystack() itself, far above everything else this module extracts.
  const refundProcessedSrc = extractLine(source, 'const refundProcessed = (r) =>', INDEX_JS_PATH);
  const refundConfirmedFailedSrc = extractLine(source, 'const refundConfirmedFailed = (r) =>', INDEX_JS_PATH);
  // verifyRefundByReference, claimRefundReferenceAttempt, claimItemRefundAttempt,
  // claimCheckoutRefundAttempt -- the shared claim helpers both retry loops below call.
  const claims = extractBetween(source, 'async function verifyRefundByReference', '\n// uid = the buyer/seller asking', INDEX_JS_PATH);
  // reconcileCheckouts()'s refund branch is Fix #2 (checkout refunds); its unchanged INITIATED branch
  // (charge-verify, not a refund at all) comes along for free since the whole function is one unit --
  // onChargeSuccess is injected below as a thin recording fake, since the fixes under test never touch
  // that branch.
  const reconcile = extractBetween(source, 'async function reconcileCheckouts', '\n// A payout is debited BEFORE the transfer is sent', INDEX_JS_PATH);
  // retryPendingItemRefunds() is Fix #1 (partial item refunds).
  const retryItem = extractBetween(source, 'async function retryPendingItemRefunds', '\n// Read a whole (equality-filtered)', INDEX_JS_PATH);
  // The refund-state helpers, askForRefund()/settleCheckoutRefund() and allDocs() - see
  // refundSharedSource.js. reconcileCheckouts() and retryPendingItemRefunds() both go through them now
  // (workCheckoutRefund(), which reconcileCheckouts() calls, sits inside `reconcile` above).
  const shared = extractRefundShared(source);
  return [nowMsSrc, minSrc, refundProcessedSrc, refundConfirmedFailedSrc, shared.states, shared.askAndSettleCheckout, shared.allDocs, claims, reconcile, retryItem];
}

function buildRefundClaimModule(db, paystackImpl) {
  const notifications = [];
  const onChargeSuccessCalls = [];
  const globals = {
    db, paystack: paystackImpl,
    FieldValue: { increment: (n) => ({ __increment: n }) },
    notifyUser: async (uid, payload) => { notifications.push({ uid, payload }); },
    checkoutTitleFor: () => 'Test checkout',
    refundReasonText: () => 'a test reason',
    naira0: (n) => '₦' + n,
    // reconcileCheckouts()'s INITIATED branch (charge-verify, unrelated to the refund-claim fixes this
    // module exists to test) calls the real onChargeSuccess on a successful verify. A thin recording
    // fake is enough here: onChargeSuccess has its own, separately-exercised idempotency guard
    // ("if (c.status !== 'INITIATED') return;") and pulling the real function into this module would
    // mean extracting its entire webhook-processing transaction for a branch none of the three fixes
    // under test touch.
    onChargeSuccess: async (data) => { onChargeSuccessCalls.push(data); },
  };
  const mod = loadFreshModule(extractRefundClaimSource(), globals, [
    'claimItemRefundAttempt', 'claimCheckoutRefundAttempt', 'retryPendingItemRefunds', 'reconcileCheckouts', 'verifyRefundByReference',
    'workCheckoutRefund', 'settleCheckoutRefund', 'askForRefund',
  ]);
  return Object.assign({ notifications, onChargeSuccessCalls }, mod);
}

module.exports = { buildRefundClaimModule, extractRefundClaimSource };
