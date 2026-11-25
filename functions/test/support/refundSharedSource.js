'use strict';
// The pieces of functions/index.js that every refund path now shares, sliced out of the CURRENT file
// by content (see extractSource.js) so that each refund test module pulls in the same real code:
//   states               - REFUND_STATES_IN_FLIGHT, refundStateOf(), refundRowState(),
//                          refundRecheckGapMs(), REFUND_TOO_LONG_MS
//   askAndSettleCheckout - askForRefund() (one refund request and what became of it) and
//                          settleCheckoutRefund() (writes that down for a payment that never became an
//                          order, and tells the buyer once)
//   allDocs              - allDocs(), the page-by-page reader the retry loops use instead of a
//                          fixed limit
// A marker that goes missing fails loudly, naming itself, exactly as everywhere else in this suite.
const { extractBetween, INDEX_JS_PATH } = require('./extractSource');

function extractRefundShared(source) {
  return {
    states: extractBetween(source, 'const REFUND_STATES_IN_FLIGHT', '\n// ---------------------------------------------------------------\n// BANK LIST', INDEX_JS_PATH),
    askAndSettleCheckout: extractBetween(source, 'async function askForRefund', '\n// One withdrawal INTENT', INDEX_JS_PATH),
    allDocs: extractBetween(source, 'async function allDocs', '\n// POST /api/orders/:id/ship puts a courier order into the status SHIPPING', INDEX_JS_PATH),
  };
}

module.exports = { extractRefundShared };
