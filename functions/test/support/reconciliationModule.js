'use strict';
// Builds a real instance of buildReconciliationReport() and its admin route - extracted byte-for-byte
// from the CURRENT functions/index.js, never a hand-copied reimplementation. A full financial-ledger
// audit added this: a read-only report comparing Salog's own records against Paystack's and against
// the wallet ledger's own internal consistency (see index.js's own long comment right above the
// function for the three checks and exactly why each is shaped the way it is - especially why (B)
// verifies each of Salog's OWN payout records individually rather than matching a Paystack transfer
// LIST, which does not even return a `reference` field).
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services. Sections (A)/(B) of the
// real function need a reachable Paystack account to ever run against real data - these tests prove
// the COMPARISON LOGIC is correct against realistic mocked list/verify responses, never that the live
// network calls themselves work; see the final report for what still needs real integration testing.
// Section (C) needs no network access at all and is exercised exactly as it runs in production.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractReconciliationSource() {
  const source = readIndexSource();
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  const failSrc = extractLine(source, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH);
  const terminalFailuresSrc = extractLine(source, 'const TERMINAL_TRANSFER_FAILURES = ', INDEX_JS_PATH);
  const reportSrc = extractBetween(source, 'async function buildReconciliationReport', '\n// ---------------------------------------------------------------\n// 9. ADMIN TOOLS', INDEX_JS_PATH);
  return [nowMsSrc, failSrc, terminalFailuresSrc, reportSrc];
}

// storeHooks: what the company's own shop (functions/store.js) says of a payment - by default "not mine".
function buildReconciliationModule(db, paystackImpl, storeHooks) {
  const globals = {
    db, paystack: paystackImpl, storeHooks: storeHooks || { knowsPayment: async () => null },
    adminLimit: (req, res, next) => next(), adminAuth: (req, res, next) => next(), adminAudit: (req, res, next) => next(),
  };
  const mod = loadFreshModule(extractReconciliationSource(), globals, ['buildReconciliationReport']);
  return { buildReconciliationReport: mod.buildReconciliationReport, route: mod.routeFor('/api/admin/jobs/reconciliation-report') };
}

module.exports = { buildReconciliationModule, extractReconciliationSource };
