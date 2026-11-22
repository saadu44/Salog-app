'use strict';
// Builds a real instance of releaseOrder() (the buyer confirm-delivery escrow-release path) and its
// /api/orders/:id/confirm-delivery route - extracted byte-for-byte from the CURRENT functions/index.js,
// never a hand-copied reimplementation. Before a full financial-ledger audit, this was the one real
// wallet-balance-changing path in the whole file with NO dedicated test module at all (confirmed by
// grepping test/mocked/ for "releaseOrder", "confirm-delivery", "ESCROW_RELEASE" and finding nothing) -
// this module exists to close that gap, both to prove the ledger-entry wiring the audit added and to
// give the user's required "duplicate escrow release" and "concurrent wallet withdrawal"-style test
// coverage a real path to run against.
//
// MOCKED: the Firestore mock in ../support/mockFirestore.js, not a live Firestore connection - see
// test/integration/README.md for what that distinction means.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractReleaseOrderSource() {
  const source = readIndexSource();
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  // walletLedgerEntry() (and timelineEntry(), pulled in alongside it, unused here but harmless) - same
  // reused extraction span as orderRefundModule.js/webhookRefundModule.js/payoutModule.js, rather than a
  // fourth marker pair for the identical span.
  const walletLedgerEntrySrc = extractBetween(source, 'function timelineEntry', '\n// PUSH NOTIFICATIONS', INDEX_JS_PATH);
  // releaseActiveOrderCount() - releaseOrder()'s own first read-then-write step (decrements each
  // product's activeOrderCount); a separate, non-contiguous block well above releaseOrder() itself.
  const releaseActiveOrderCountSrc = extractBetween(source, 'async function releaseActiveOrderCount', "\napp.post('/api/orders/initialize'", INDEX_JS_PATH);
  // sellerPayoutNgn() + releaseOrder() + the confirm-delivery route itself - all three sit back-to-back
  // in the real file.
  const releaseSrc = extractBetween(source, 'function sellerPayoutNgn', '\n// ---------------------------------------------------------------\n// 4. DISPUTE', INDEX_JS_PATH);
  return [nowMsSrc, walletLedgerEntrySrc, releaseActiveOrderCountSrc, releaseSrc];
}

function buildReleaseOrderModule(db) {
  const notifications = [];
  const globals = {
    db,
    FieldValue: { increment: (n) => ({ __increment: n }) },
    notifyUser: async (uid, payload) => { notifications.push({ uid, payload }); },
    naira0: (n) => '₦' + n,
    strictLimit: (req, res, next) => next(),
    auth: (req, res, next) => next(),
  };
  const mod = loadFreshModule(extractReleaseOrderSource(), globals, ['releaseOrder']);
  return Object.assign({ notifications, confirmDelivery: mod.routeFor('/api/orders/:id/confirm-delivery') }, mod);
}

module.exports = { buildReleaseOrderModule, extractReleaseOrderSource };
