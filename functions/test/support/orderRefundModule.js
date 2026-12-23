'use strict';
// Builds real instances of the full-order-refund idempotency fix in functions/index.js:
// refundOrder(), claimRefundAttempt(), cancelOrder(), the admin's
// /api/admin/orders/:id/resolve-dispute refund branch, retryPendingRefunds(), and the admin's manual
// /api/admin/jobs/retry-refunds - every caller of refundOrder() a second AI's security review named
// by name, plus accept-with-removal's own whole-cancellation branch (found while auditing "any other
// direct caller of refundOrder()": it creates the exact same REFUND_PENDING obligation through a
// different code path and used to send Paystack no reference at all). Extracted byte-for-byte from
// the CURRENT functions/index.js - never a hand-copied reimplementation.
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services - see
// test/integration/README.md for what that means, and the final report for why Paystack Test Mode
// itself could not be exercised from this sandbox.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');
const { extractRefundShared } = require('./refundSharedSource');

function extractOrderRefundSource() {
  const source = readIndexSource();
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  const minSrc = extractLine(source, 'const MIN = 60 * 1000;', INDEX_JS_PATH);
  const clipSrc = extractLine(source, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH);
  const failSrc = extractLine(source, 'const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });', INDEX_JS_PATH);
  const maxCartItemsSrc = extractLine(source, 'const MAX_CART_ITEMS = 20;', INDEX_JS_PATH);
  // refundProcessed()/refundConfirmedFailed() - the status-awareness fix's own tiny helpers, defined
  // right next to paystack() itself, far above refundOrder() and everything else in this module.
  const refundProcessedSrc = extractLine(source, 'const refundProcessed = (r) =>', INDEX_JS_PATH);
  const refundConfirmedFailedSrc = extractLine(source, 'const refundConfirmedFailed = (r) =>', INDEX_JS_PATH);
  const pageRoleSrc = extractLine(source, 'const pageRole = ', INDEX_JS_PATH);
  const pageTeamRefSrc = extractLine(source, 'const pageTeamRef = ', INDEX_JS_PATH);
  // timelineEntry() - the order-timeline writer every path below calls. walletLedgerEntry() (defined
  // directly after it, in the same extracted span) is pulled in too: a full financial-ledger audit
  // found resolve-dispute's releaseToSeller:true branch changed the wallet with no ledger record at
  // all, same gap as releaseOrder() had, and gave it one. Same reused span as payoutModule.js/
  // webhookRefundModule.js/releaseOrderModule.js.
  const timelineSrc = extractBetween(source, 'function timelineEntry', '\n// PUSH NOTIFICATIONS', INDEX_JS_PATH);
  // sellerPayoutNgn() - the real GIGL-vs-non-GIGL payout math shared with releaseOrder(). Until this
  // audit, resolve-dispute's OWN release branch (this module's resolveDispute()) was tested only with
  // this faked out as a constant 0 (see buildOrderRefundModule's comment), because no test exercised
  // releaseToSeller:true at all - confirmed by grepping this module's own test file. Extracted for
  // real now so the ledger/payout tests this audit adds exercise the actual production function, never
  // a stand-in.
  const sellerPayoutNgnSrc = extractBetween(source, 'function sellerPayoutNgn', '\nasync function releaseOrder', INDEX_JS_PATH);
  // releaseActiveOrderCount() - same reasoning, same previously-faked function, extracted for real.
  // Shares the identical marker pair as releaseOrderModule.js's own extraction of this function.
  const releaseActiveOrderCountSrc = extractBetween(source, 'async function releaseActiveOrderCount', "\napp.post('/api/orders/initialize'", INDEX_JS_PATH);
  // parseVariants/stockFor/stockDeltaUpdate/isColorAttr/imageForVariant/restoreOrderStock - the stock-
  // restore chain cancelOrder()/resolve-dispute/accept-with-removal all call before creating a refund
  // obligation. Pulled in as one block since they sit back-to-back in the real file; the ones besides
  // stockDeltaUpdate/restoreOrderStock are unused here but harmless (pure, no free variables of
  // their own beyond what this module already provides).
  const stockSrc = extractBetween(source, 'function parseVariants', '\n// Lower a product', INDEX_JS_PATH);
  // refundOrder(), claimRefundAttempt(), verifyRefundByReference(), claimRefundReferenceAttempt(),
  // claimItemRefundAttempt(), claimCheckoutRefundAttempt() - the shared claim/reference core. The
  // last two are unused by anything in this module but harmless to include (see refundClaimModule.js,
  // which extracts the exact same block for the item/checkout refund fixes).
  const refundCoreSrc = extractBetween(source, 'async function refundOrder', '\n// uid = the buyer/seller asking', INDEX_JS_PATH);
  const cancelOrderSrc = extractBetween(source, 'async function cancelOrder', "\napp.post('/api/orders/:id/cancel'", INDEX_JS_PATH);
  // The accept-with-removal route itself - not just simulated via a pre-seeded doc. Its whole-cancel
  // branch (`if (!keep.length)`) is the one ChatGPT's "any other direct caller of refundOrder()"
  // prompted auditing and is exercised for real here, not only through retryPendingRefunds() picking
  // up an already-created obligation afterwards.
  const acceptRouteSrc = extractBetween(source, "app.post('/api/orders/:id/accept'", '\n// Seller marks an ACCEPTED order as shipped', INDEX_JS_PATH);
  const retryPendingRefundsSrc = extractBetween(source, 'async function retryPendingRefunds', '\n// Orders where accept-with-removal', INDEX_JS_PATH);
  const resolveDisputeRouteSrc = extractBetween(source, "app.post('/api/admin/orders/:id/resolve-dispute'", '\n// Retry refunds that failed earlier', INDEX_JS_PATH);
  const retryRefundsRouteSrc = extractBetween(source, "app.post('/api/admin/jobs/retry-refunds'", '\n// 9. ADMIN TOOLS', INDEX_JS_PATH);
  // What the refund paths above now share (see refundSharedSource.js), plus the pieces refundOrder()
  // itself leans on since it stopped writing the order with a bare update:
  // - naira0() and refundOneOrder(): a refund Paystack reports as complete is settled by the same
  //   transactional function the refund.processed webhook uses, timeline entry included;
  // - wholeRefundAmountKobo(): the amount to name when part of the payment has already gone back
  //   (defined just above refundOrder(), outside refundCoreSrc's own span);
  // - workCheckoutRefund(): the admin's retry button now also works through payments that never
  //   became an order. (workOrderRefund() comes with retryPendingRefundsSrc, settleOrderRefund() with
  //   refundCoreSrc.)
  const shared = extractRefundShared(source);
  const naira0Src = extractLine(source, "const naira0 = (n) => '₦' + Number(n || 0).toLocaleString('en-NG', { maximumFractionDigits: 2 });", INDEX_JS_PATH);
  const refundOneOrderSrc = extractBetween(source, 'async function refundOneOrder', '\nasync function onRefund', INDEX_JS_PATH);
  const wholeRefundAmountSrc = extractLine(source, 'const wholeRefundAmountKobo = (o) =>', INDEX_JS_PATH);
  const workCheckoutRefundSrc = extractBetween(source, 'async function workCheckoutRefund', '\n// A payout is debited BEFORE the transfer is sent', INDEX_JS_PATH);
  return [
    nowMsSrc, minSrc, clipSrc, failSrc, maxCartItemsSrc, refundProcessedSrc, refundConfirmedFailedSrc,
    shared.states, shared.askAndSettleCheckout, shared.allDocs, naira0Src,
    pageRoleSrc, pageTeamRefSrc, timelineSrc, sellerPayoutNgnSrc, releaseActiveOrderCountSrc, stockSrc,
    refundOneOrderSrc, wholeRefundAmountSrc, refundCoreSrc, workCheckoutRefundSrc,
    cancelOrderSrc, acceptRouteSrc, retryPendingRefundsSrc, resolveDisputeRouteSrc, retryRefundsRouteSrc,
  ];
}

function buildOrderRefundModule(db, paystackImpl) {
  const notifications = [];
  const globals = {
    db, paystack: paystackImpl,
    // delete(): resolve-dispute now clears resolvedBy off the dispute document (the admin's own uid
    // must not sit where the buyer and seller can read it) - the shared mock removes the field.
    FieldValue: { increment: (n) => ({ __increment: n }), delete: () => ({ __delete: true }) },
    notifyUser: async (uid, payload) => { notifications.push({ uid, payload }); },
    // settleCheckoutRefund() (reached through the admin's retry button) words its message to the buyer
    // with these two; the wording itself is not what this module's tests are about.
    checkoutTitleFor: () => 'Test checkout', refundReasonText: () => 'a test reason',
    // sellerPayoutNgn/releaseActiveOrderCount used to be faked out here (resolve-dispute's
    // releaseToSeller:true branch was reached by no test in this module) - both are now extracted for
    // real above, so they come from sourceBlocks, not a global.
    // Express middleware arguments to app.post(path, ...middleware, handler) are evaluated as plain
    // identifiers the moment that line runs, even though httpHarness.js's fake app.post only keeps
    // the LAST argument (the real handler) - every middleware name used by the two admin routes below
    // must still resolve to something, even though it is never actually invoked here.
    adminLimit: (req, res, next) => next(), adminAuth: (req, res, next) => next(), adminAudit: (req, res, next) => next(),
    strictLimit: (req, res, next) => next(), auth: (req, res, next) => next(),
  };
  // the listings a cancelled order brought back from sold out (listingBackInStock, set by LISTING
  // WRITES in the server - here, the one line of glue that records them)
  const backInStock = [];
  globals.TEST_BACK_IN_STOCK = backInStock;
  const mod = loadFreshModule(extractOrderRefundSource().concat(['listingBackInStock = (id) => TEST_BACK_IN_STOCK.push(id);']), globals, [
    'refundOrder', 'claimRefundAttempt', 'verifyRefundByReference', 'cancelOrder', 'retryPendingRefunds',
    'workOrderRefund', 'settleOrderRefund', 'wholeRefundAmountKobo',
  ]);
  return Object.assign({
    notifications, backInStock,
    acceptOrder: mod.routeFor('/api/orders/:id/accept'),
    resolveDispute: mod.routeFor('/api/admin/orders/:id/resolve-dispute'),
    retryRefundsEndpoint: mod.routeFor('/api/admin/jobs/retry-refunds'),
  }, mod);
}

module.exports = { buildOrderRefundModule, extractOrderRefundSource };
