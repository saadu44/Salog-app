'use strict';
// Builds real instances of refundOneOrder()/onRefund() (functions/index.js) - the refund.processed/
// refund.failed webhook handler. A second AI's security review asked specifically for this handler to
// be fixed so a PARTIAL item refund can be matched to its own obligation and never touch the whole
// order's escrowStatus. Reading the real, current Paystack webhook payload shape while fixing this
// found that the EXISTING partial/full disambiguation (`data.transaction && data.transaction.amount`)
// checked a field that does not exist in Paystack's real refund.processed/refund.failed payload (only
// a flat `data.transaction_reference` and `data.amount` exist - confirmed against Paystack's own docs
// and a third-party webhook-payload reference), so it silently never fired and every partial refund's
// webhook fell through to the whole-order branch - a real, previously-undetected bug, now fixed by
// matching on amount against the order's own pendingItemRefundKobo instead (see onRefund()'s own
// comment in functions/index.js for the full reasoning).
//
// Extracted byte-for-byte from the CURRENT functions/index.js - never a hand-copied reimplementation.
// MOCKED: the Firestore mock in ../support/, not a live service.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractWebhookRefundSource() {
  const source = readIndexSource();
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  const webhookSrc = extractBetween(source, 'async function refundOneOrder', '\n// Everything below: JSON body', INDEX_JS_PATH);
  return [nowMsSrc, webhookSrc];
}

function buildWebhookRefundModule(db) {
  const mod = loadFreshModule(extractWebhookRefundSource(), { db }, ['refundOneOrder', 'onRefund']);
  return mod;
}

module.exports = { buildWebhookRefundModule, extractWebhookRefundSource };
