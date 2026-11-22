'use strict';
// REAL executed test for reconciliationReportMessage(), the pure function added to functions/admin.html
// that decides what the reconciliation-report button shows the admin. Loaded directly from the CURRENT
// admin.html (see ../support/reconciliationReportMessage.js) - never a hand-copied reimplementation -
// and run with no DOM needed, since it was deliberately written as a plain function of (report) with no
// closure over any UI element, specifically so it could be tested this way (the same way
// releaseButtonEnabled() is tested in admin-release-button-state.test.js). This is the piece that makes
// "the admin UI clearly displays errors, truncation and legacy wallets, and never shows a clean-looking
// toast unless the report is actually CLEAN" an actual tested guarantee instead of a claim.
//
// MOCKED: no live service involved at all - this is a pure function with no I/O; the report objects
// below are shaped exactly like buildReconciliationReport()'s own real output (see
// reconciliation-report.test.js's RECON tests) but typed by hand here for direct control over each
// display scenario.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadReconciliationReportMessage } = require('../support/reconciliationReportMessage');

describe('admin.html reconciliationReportMessage()', () => {
  const reconciliationReportMessage = loadReconciliationReportMessage();

  it('UI-1: a CLEAN report shows the clean text with kind "ok"', () => {
    const report = {
      summary: { state: 'CLEAN', clean: true, errorCount: 0, paystackUnreflectedCount: 0, payoutMismatchCount: 0, ledgerBalanceMismatchCount: 0, legacyLedgerWalletCount: 0 },
      errors: [],
      coverage: { transactions: { truncated: false }, payouts: { truncated: false }, wallets: { truncated: false }, ledgerTruncatedWallets: [] },
    };
    const m = reconciliationReportMessage(report);
    assert.strictEqual(m.kind, 'ok');
    assert.match(m.text, /CLEAN/);
  });

  it('UI-2: an ERROR report shows kind "err", names the failed stage and message, and never the clean text', () => {
    const report = {
      summary: { state: 'ERROR', clean: false, errorCount: 1, paystackUnreflectedCount: 0, payoutMismatchCount: 0, ledgerBalanceMismatchCount: 0, legacyLedgerWalletCount: 0 },
      errors: [{ stage: 'list-wallets', message: 'Firestore unavailable' }],
      coverage: { transactions: { truncated: false }, payouts: { truncated: false }, wallets: { truncated: false }, ledgerTruncatedWallets: [] },
    };
    const m = reconciliationReportMessage(report);
    assert.strictEqual(m.kind, 'err');
    assert.match(m.text, /ERROR/);
    assert.match(m.text, /list-wallets/);
    assert.match(m.text, /Firestore unavailable/);
    assert.doesNotMatch(m.text, /^CLEAN/);
  });

  it('UI-3: truncated datasets are each named, with kind "err"', () => {
    const report = {
      summary: { state: 'INCOMPLETE', clean: false, errorCount: 0, paystackUnreflectedCount: 0, payoutMismatchCount: 0, ledgerBalanceMismatchCount: 0, legacyLedgerWalletCount: 0 },
      errors: [],
      coverage: { transactions: { truncated: false }, payouts: { truncated: true }, wallets: { truncated: true }, ledgerTruncatedWallets: ['sellerBig'] },
    };
    const m = reconciliationReportMessage(report);
    assert.strictEqual(m.kind, 'err');
    assert.match(m.text, /INCOMPLETE/);
    assert.match(m.text, /payouts/);
    assert.match(m.text, /wallets/);
    assert.match(m.text, /over 1000 ledger entries/);
  });

  it('UI-4: legacy-ledger wallets are named, with kind "err"', () => {
    const report = {
      summary: { state: 'INCOMPLETE', clean: false, errorCount: 0, paystackUnreflectedCount: 0, payoutMismatchCount: 0, ledgerBalanceMismatchCount: 0, legacyLedgerWalletCount: 2 },
      errors: [],
      coverage: { transactions: { truncated: false }, payouts: { truncated: false }, wallets: { truncated: false }, ledgerTruncatedWallets: [] },
    };
    const m = reconciliationReportMessage(report);
    assert.strictEqual(m.kind, 'err');
    assert.match(m.text, /2 wallet\(s\) have pre-ledger-audit entries/);
  });

  it('UI-5: a MISMATCH report names each mismatch count, with kind "err"', () => {
    const report = {
      summary: { state: 'MISMATCH', clean: false, errorCount: 0, paystackUnreflectedCount: 3, payoutMismatchCount: 1, ledgerBalanceMismatchCount: 2, legacyLedgerWalletCount: 0 },
      errors: [],
      coverage: { transactions: { truncated: false }, payouts: { truncated: false }, wallets: { truncated: false }, ledgerTruncatedWallets: [] },
    };
    const m = reconciliationReportMessage(report);
    assert.strictEqual(m.kind, 'err');
    assert.match(m.text, /MISMATCH/);
    assert.match(m.text, /3 Paystack payment\(s\)/);
    assert.match(m.text, /1 payout mismatch/);
    assert.match(m.text, /2 ledger balance mismatch/);
  });

  it('UI-6: wallets with a balance but no ledger at all are named, with kind "err"', () => {
    const report = {
      summary: { state: 'INCOMPLETE', clean: false, errorCount: 0, paystackUnreflectedCount: 0, payoutMismatchCount: 0, ledgerBalanceMismatchCount: 0, legacyLedgerWalletCount: 0, noLedgerWalletCount: 1 },
      errors: [],
      coverage: { transactions: { truncated: false }, payouts: { truncated: false }, wallets: { truncated: false }, ledgerTruncatedWallets: [] },
    };
    const m = reconciliationReportMessage(report);
    assert.strictEqual(m.kind, 'err');
    assert.match(m.text, /1 wallet\(s\) have a non-zero balance with NO ledger entries/);
  });
});
