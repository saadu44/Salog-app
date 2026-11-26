'use strict';
// Builds real instances of refundOneOrder()/onRefund() (functions/index.js) - the refund.processed/
// refund.failed webhook handler. A second AI's security review asked specifically for this handler to
// be fixed so a PARTIAL item refund can be matched to its own obligation and never touch the whole
// order's escrowStatus. Reading the real, current Paystack webhook payload shape while fixing this
// found that the EXISTING partial/full disambiguation (`data.transaction && data.transaction.amount`)
// checked a field that does not exist in Paystack's real refund.processed/refund.failed payload (only
// a flat `data.transaction_reference` and `data.amount` exist - confirmed against Paystack's own docs
// and a third-party webhook-payload reference), so it silently never fired and every partial refund's
// webhook fell through to the whole-order branch - a real, previously-undetected bug, fixed by matching
// on amount against the order's own pendingItemRefundKobo.
//
// A SECOND review then found that amount-match alone is still not enough: a stale/duplicate webhook for
// an OLDER, already-resolved partial refund can share the exact same amount as a BRAND NEW partial
// refund created afterwards on the same order (item-refund amounts are often round numbers), and
// nothing in the event's own data says which obligation it is really about. onRefund() now treats the
// amount match only as a trigger, and reconciles by asking Paystack directly what the order's
// CURRENTLY persisted reference (pendingItemRefundReference) has actually done via
// verifyRefundByReference() - see onRefund()'s own comment in functions/index.js for the full
// reasoning. That makes verifyRefundByReference() (and the `paystack` call it makes) part of this
// module's own real, extracted code now, not just refundOneOrder()/onRefund() - a mock paystackImpl
// must be supplied.
//
// Extracted byte-for-byte from the CURRENT functions/index.js - never a hand-copied reimplementation.
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');
const { extractRefundShared } = require('./refundSharedSource');

function extractWebhookRefundSource() {
  const source = readIndexSource();
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  const naira0Src = extractLine(source, "const naira0 = (n) => '₦' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });", INDEX_JS_PATH);
  // timelineEntry() - a full financial-ledger audit found that refundOneOrder() left refund COMPLETION
  // (unlike initiation, elsewhere) with no immutable record at all, and fixed that by giving it one of
  // these on success. Pulls in walletLedgerEntry() too (defined directly after it in the real file) -
  // unused here, harmless.
  const timelineEntrySrc = extractBetween(source, 'function timelineEntry', '\n// PUSH NOTIFICATIONS', INDEX_JS_PATH);
  const webhookSrc = extractBetween(source, 'async function refundOneOrder', '\n// Everything below: JSON body', INDEX_JS_PATH);
  // verifyRefundByReference() - onRefund()'s own partial-refund branch now calls this directly (see
  // above); defined on its own, far below refundOneOrder/onRefund in the real file.
  const verifySrc = extractBetween(source, 'async function verifyRefundByReference', '\n// retryPendingItemRefunds() and reconcileCheckouts()', INDEX_JS_PATH);
  // The refund-state helpers and settleCheckoutRefund() (see refundSharedSource.js): onRefund() now
  // also settles the refund of a payment that never became an order, and reads Paystack's own word
  // for a refund through refundRowState().
  const shared = extractRefundShared(source);
  return [nowMsSrc, naira0Src, shared.states, timelineEntrySrc, verifySrc, shared.askAndSettleCheckout, webhookSrc];
}

function buildWebhookRefundModule(db, paystackImpl) {
  // What settleCheckoutRefund() tells the buyer is recorded here; the two wording helpers are stand-ins.
  const notifications = [];
  const mod = loadFreshModule(extractWebhookRefundSource(), {
    db, paystack: paystackImpl,
    notifyUser: async (uid, payload) => { notifications.push({ uid, payload }); },
    checkoutTitleFor: () => 'Test checkout', refundReasonText: () => 'a test reason',
  }, ['refundOneOrder', 'onRefund', 'verifyRefundByReference', 'settleCheckoutRefund']);
  return Object.assign({ notifications }, mod);
}

module.exports = { buildWebhookRefundModule, extractWebhookRefundSource };
