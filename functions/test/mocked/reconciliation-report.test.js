'use strict';
// REAL executed test for buildReconciliationReport() (functions/index.js), the read-only Paystack/
// internal-ledger reconciliation a full financial-ledger audit added. See
// ../support/reconciliationModule.js and the function's own long comment in index.js for the three
// checks (A: collections, B: payouts, C: ledger self-consistency) and exactly why each is shaped the
// way it is.
//
// MOCKED: a small, purpose-built local fake Paystack (fakePaystack below), not the shared
// ../support/mockPaystack.js - that mock is tailored to initiating/retrying a transfer or refund, a
// different call shape than this feature's GET /transaction?... list and GET /transfer/verify/:ref
// calls. These tests prove the COMPARISON LOGIC flags exactly the right cases against realistic
// responses shaped like Paystack's own documented API - never that the live network calls themselves
// work end to end against a real Paystack account, which this sandbox cannot reach. Check (C) needs no
// Paystack call at all and is exercised exactly as it runs in production.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildReconciliationModule } = require('../support/reconciliationModule');
const { makeMockFirestore } = require('../support/mockFirestore');

// `transactionPages[0]` answers page=1 of GET /transaction?...; every later page answers empty, which
// is what actually stops the real function's own pagination loop (see its "data.length === 0 -> break").
// `transactionError`, if set, makes every /transaction?... call throw instead - simulating the Paystack
// list call itself failing outright (network error, 5xx), never a bad/empty response.
function fakePaystack({ transactionPages = [[]], transferVerifyByRef = {}, transactionError = null } = {}) {
  return async (method, path) => {
    if (method === 'GET' && path.startsWith('/transaction?')) {
      if (transactionError) throw new Error(transactionError);
      const m = /page=(\d+)/.exec(path);
      const page = m ? Number(m[1]) : 1;
      return { ok: true, json: { data: transactionPages[page - 1] || [], meta: { next: null } } };
    }
    const m = /^\/transfer\/verify\/(.+)$/.exec(path);
    if (method === 'GET' && m) {
      const ref = decodeURIComponent(m[1]);
      if (!(ref in transferVerifyByRef)) return { ok: false, httpStatus: 404, json: { message: 'Transfer not found' } };
      return { ok: true, json: { data: { status: transferVerifyByRef[ref] } } };
    }
    throw new Error('fakePaystack: unexpected call ' + method + ' ' + path);
  };
}

// Wraps a real mockFirestore db so db.collection(failingName) itself throws on .get() (any .where()/
// .limit() chaining before it still works, same as the real mock's chain) - simulates the Firestore
// QUERY itself failing outright, never a query that succeeds but returns zero/bad data.
function withFailingCollection(db, failingName, message) {
  return Object.assign({}, db, {
    collection: (name) => {
      if (name === failingName) {
        const chain = { where: () => chain, limit: () => chain, get: async () => { throw new Error(message); } };
        return chain;
      }
      return db.collection(name);
    },
  });
}

const window = { fromMs: 1_000_000, toMs: 2_000_000 };

describe('buildReconciliationReport(): Paystack + internal-ledger reconciliation', () => {
  describe('RECON-1: a fully clean window reports summary.clean === true with every list empty', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({
        'pending_checkouts/txClean': { status: 'COMPLETED' },
        'payout_requests/poClean': { vendorId: 'sellerClean', amountNgn: 5000, status: 'PAID', requestedAt: 1_500_000 },
        'vendor_wallets/sellerLedgerClean': { availableBalance: 90 },
        'vendor_wallets/sellerLedgerClean/ledger/entry1': { amountKobo: 900000, direction: 'CREDIT' },
        'vendor_wallets/sellerLedgerClean/ledger/entry2': { amountKobo: 900000, direction: 'DEBIT' },
        'vendor_wallets/sellerLedgerClean/ledger/entry3': { amountKobo: 9000, direction: 'CREDIT' },
      });
      const mod = buildReconciliationModule(db, fakePaystack({
        transactionPages: [[{ reference: 'txClean', amount: 1000000, paid_at: '2026-01-01T00:00:00.000Z' }]],
        transferVerifyByRef: { poClean: 'success' },
      }));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-1: clean, zero flags, zero errors', () => {
      assert.strictEqual(report.summary.clean, true, JSON.stringify(report));
      assert.strictEqual(report.summary.state, 'CLEAN');
      assert.strictEqual(report.paystackUnreflected.length, 0);
      assert.strictEqual(report.payoutMismatches.length, 0);
      assert.strictEqual(report.ledgerBalanceMismatches.length, 0);
      assert.strictEqual(report.errors.length, 0);
    });
  });

  describe('RECON-2 (A): a Paystack-confirmed payment with NO matching checkout doc at all is flagged NO_RECORD', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({});
      const mod = buildReconciliationModule(db, fakePaystack({
        transactionPages: [[{ reference: 'txOrphan', amount: 500000, paid_at: '2026-01-01T00:00:00.000Z' }]],
      }));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-2: flagged with salogStatus NO_RECORD', () => {
      assert.strictEqual(report.paystackUnreflected.length, 1, JSON.stringify(report.paystackUnreflected));
      assert.strictEqual(report.paystackUnreflected[0].reference, 'txOrphan');
      assert.strictEqual(report.paystackUnreflected[0].salogStatus, 'NO_RECORD');
      assert.strictEqual(report.summary.clean, false);
    });
  });

  describe('RECON-3 (A): a checkout that never advanced past INITIATED is flagged, even though the doc exists', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({ 'pending_checkouts/txStuck': { status: 'INITIATED' } });
      const mod = buildReconciliationModule(db, fakePaystack({
        transactionPages: [[{ reference: 'txStuck', amount: 200000 }]],
      }));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-3: flagged with salogStatus INITIATED, not silently treated as fine', () => {
      assert.strictEqual(report.paystackUnreflected.length, 1, JSON.stringify(report.paystackUnreflected));
      assert.strictEqual(report.paystackUnreflected[0].salogStatus, 'INITIATED');
    });
  });

  describe('RECON-4 (A): a checkout that DID advance is never flagged', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({ 'pending_checkouts/txOk': { status: 'ORDER_CREATED' } });
      const mod = buildReconciliationModule(db, fakePaystack({
        transactionPages: [[{ reference: 'txOk', amount: 300000 }]],
      }));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-4: not flagged', () => {
      assert.strictEqual(report.paystackUnreflected.length, 0, JSON.stringify(report.paystackUnreflected));
    });
  });

  describe('RECON-5 (B): Salog says PAID but Paystack says the transfer actually failed', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({
        'payout_requests/poPaidButFailed': { vendorId: 's1', amountNgn: 4000, status: 'PAID', requestedAt: 1_500_000 },
      });
      const mod = buildReconciliationModule(db, fakePaystack({ transferVerifyByRef: { poPaidButFailed: 'failed' } }));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-5: flagged MEDIUM - Salog wrongly believes this payout completed', () => {
      assert.strictEqual(report.payoutMismatches.length, 1, JSON.stringify(report.payoutMismatches));
      const m = report.payoutMismatches[0];
      assert.strictEqual(m.payoutId, 'poPaidButFailed');
      assert.strictEqual(m.salogStatus, 'PAID');
      assert.strictEqual(m.paystackStatus, 'failed');
      assert.strictEqual(m.severity, 'MEDIUM');
    });
  });

  describe('RECON-6 (B): Salog says FAILED (balance already restored) but Paystack says the transfer actually succeeded - the dangerous direction', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({
        'payout_requests/poFailedButPaid': { vendorId: 's2', amountNgn: 7000, status: 'FAILED', requestedAt: 1_500_000 },
      });
      const mod = buildReconciliationModule(db, fakePaystack({ transferVerifyByRef: { poFailedButPaid: 'success' } }));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-6: flagged HIGH - money may have actually left while Salog\'s own books show it was returned', () => {
      assert.strictEqual(report.payoutMismatches.length, 1, JSON.stringify(report.payoutMismatches));
      assert.strictEqual(report.payoutMismatches[0].severity, 'HIGH');
    });
  });

  describe('RECON-7 (B): a payout Paystack has no record of at all is logged as an error, never silently skipped or wrongly flagged as a mismatch', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({
        'payout_requests/poUnknown': { vendorId: 's3', amountNgn: 1000, status: 'PROCESSING', requestedAt: 1_500_000 },
      });
      const mod = buildReconciliationModule(db, fakePaystack({}));   // transferVerifyByRef has no entry for poUnknown -> 404
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-7: recorded under errors, not payoutMismatches, and the report is ERROR, never CLEAN', () => {
      assert.strictEqual(report.payoutMismatches.length, 0, JSON.stringify(report.payoutMismatches));
      assert.strictEqual(report.errors.some((e) => e.stage === 'verify-transfer' && e.payoutId === 'poUnknown'), true, JSON.stringify(report.errors));
      assert.strictEqual(report.summary.state, 'ERROR');
      assert.strictEqual(report.summary.clean, false);
    });
  });

  describe('RECON-8 (C): a wallet whose ledger does not add up to its own live balance is flagged, with the exact kobo difference', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({
        'vendor_wallets/sellerDrift': { availableBalance: 100 },   // 10000 kobo live
        'vendor_wallets/sellerDrift/ledger/e1': { amountKobo: 900000, direction: 'CREDIT' },   // ledger alone replays to 900000 kobo (9000 Naira)
      });
      const mod = buildReconciliationModule(db, fakePaystack({}));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-8: flagged with the live balance, the replayed balance, and their exact difference', () => {
      assert.strictEqual(report.ledgerBalanceMismatches.length, 1, JSON.stringify(report.ledgerBalanceMismatches));
      const m = report.ledgerBalanceMismatches[0];
      assert.strictEqual(m.sellerId, 'sellerDrift');
      assert.strictEqual(m.liveBalanceKobo, 10000);
      assert.strictEqual(m.replayedFromLedgerKobo, 900000);
      assert.strictEqual(m.differenceKobo, 10000 - 900000);
    });
  });

  describe('RECON-9 (C): a wallet with no ledger entries at all (e.g. never touched) is not flagged', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({ 'vendor_wallets/sellerNeverTouched': { availableBalance: 0 } });
      const mod = buildReconciliationModule(db, fakePaystack({}));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-9: not flagged - nothing to replay is not treated as a mismatch', () => {
      assert.strictEqual(report.ledgerBalanceMismatches.length, 0, JSON.stringify(report.ledgerBalanceMismatches));
    });
    it('RECON-9b: a genuinely untouched wallet (zero balance too) is not added to noLedgerWallets either, and the report stays CLEAN', () => {
      assert.strictEqual(report.noLedgerWallets.length, 0, JSON.stringify(report.noLedgerWallets));
      assert.strictEqual(report.summary.state, 'CLEAN');
      assert.strictEqual(report.summary.clean, true);
    });
  });

  describe('RECON-10 (C): a wallet with an OLD-shaped ledger entry (from before this audit - no amountKobo/direction) is reported separately, never as a false mismatch', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({
        'vendor_wallets/sellerLegacy': { availableBalance: 200 },   // 20000 kobo live - real, correct balance
        // The OLD shape this audit found incomplete: no amountKobo, no direction (see
        // walletLedgerEntry()'s own comment in index.js) - exactly what every pre-existing escrow/
        // dispute-release entry looked like before this round.
        'vendor_wallets/sellerLegacy/ledger/old1': { type: 'ESCROW_RELEASE', amountNgn: 200, orderId: 'oldOrder1', createdAt: 1 },
      });
      const mod = buildReconciliationModule(db, fakePaystack({}));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-10a: NOT reported as a ledger balance mismatch', () => {
      assert.strictEqual(report.ledgerBalanceMismatches.some((m) => m.sellerId === 'sellerLegacy'), false, JSON.stringify(report.ledgerBalanceMismatches));
    });
    it('RECON-10b: reported instead as a legacy-ledger wallet, which the overall report now treats as INCOMPLETE - not fully verifiable, and never CLEAN', () => {
      assert.strictEqual(report.legacyLedgerWallets.some((m) => m.sellerId === 'sellerLegacy'), true, JSON.stringify(report.legacyLedgerWallets));
      assert.strictEqual(report.summary.legacyLedgerWalletCount, 1);
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.strictEqual(report.summary.clean, false);
    });
  });

  describe('RECON-11 (C): a wallet with BOTH an old-shaped entry and new-shaped entries is still reported as legacy, not partially replayed', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({
        'vendor_wallets/sellerMixed': { availableBalance: 290 },   // 29000 kobo live (200 old + 90 new, correctly)
        'vendor_wallets/sellerMixed/ledger/old1': { type: 'ESCROW_RELEASE', amountNgn: 200, orderId: 'oldOrder1', createdAt: 1 },
        'vendor_wallets/sellerMixed/ledger/new1': { amountKobo: 900000, direction: 'CREDIT', sellerId: 'sellerMixed', createdAt: 2 },
      });
      const mod = buildReconciliationModule(db, fakePaystack({}));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-11: reported as legacy, not as a mismatch (replaying only the new entry would wrongly show a 20000-kobo gap), and the report is INCOMPLETE, never CLEAN', () => {
      assert.strictEqual(report.ledgerBalanceMismatches.some((m) => m.sellerId === 'sellerMixed'), false, JSON.stringify(report.ledgerBalanceMismatches));
      assert.strictEqual(report.legacyLedgerWallets.some((m) => m.sellerId === 'sellerMixed'), true, JSON.stringify(report.legacyLedgerWallets));
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.strictEqual(report.summary.clean, false);
    });
  });

  describe('RECON-12 (A): the Paystack transaction-list call itself failing outright (network error/5xx) must never produce a CLEAN report', () => {
    let report;
    before(async () => {
      const db = makeMockFirestore({});
      const mod = buildReconciliationModule(db, fakePaystack({ transactionError: 'ECONNRESET' }));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-12: recorded as an error, and the report state is ERROR, never CLEAN', () => {
      assert.strictEqual(report.errors.some((e) => e.stage === 'list-transactions' && e.message === 'ECONNRESET'), true, JSON.stringify(report.errors));
      assert.strictEqual(report.summary.state, 'ERROR');
      assert.strictEqual(report.summary.clean, false);
    });
  });

  describe('RECON-13 (C): the Firestore vendor_wallets query itself failing must never produce a CLEAN report', () => {
    let report;
    before(async () => {
      const realDb = makeMockFirestore({});
      const db = withFailingCollection(realDb, 'vendor_wallets', 'Firestore unavailable');
      const mod = buildReconciliationModule(db, fakePaystack({}));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-13: recorded as an error, and the report state is ERROR, never CLEAN', () => {
      assert.strictEqual(report.errors.some((e) => e.stage === 'list-wallets'), true, JSON.stringify(report.errors));
      assert.strictEqual(report.summary.state, 'ERROR');
      assert.strictEqual(report.summary.clean, false);
    });
  });

  describe('RECON-14 (B): the Firestore payout_requests query itself failing must never produce a CLEAN report', () => {
    let report;
    before(async () => {
      const realDb = makeMockFirestore({});
      const db = withFailingCollection(realDb, 'payout_requests', 'Firestore unavailable');
      const mod = buildReconciliationModule(db, fakePaystack({}));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-14: recorded as an error, and the report state is ERROR, never CLEAN', () => {
      assert.strictEqual(report.errors.some((e) => e.stage === 'list-payouts'), true, JSON.stringify(report.errors));
      assert.strictEqual(report.summary.state, 'ERROR');
      assert.strictEqual(report.summary.clean, false);
    });
  });

  describe('RECON-15 (B): more than 200 payouts in the window must be marked truncated/incomplete, never silently capped', () => {
    let report;
    before(async () => {
      const seed = {};
      const transferVerifyByRef = {};
      for (let i = 0; i < 205; i++) {
        const id = 'poMany' + String(i).padStart(4, '0');
        seed['payout_requests/' + id] = { vendorId: 'vMany', amountNgn: 100, status: 'PAID', requestedAt: 1_500_000 };
        transferVerifyByRef[id] = 'success';   // consistent with Salog's own PAID status - isolates the truncation signal from any mismatch/error
      }
      const db = makeMockFirestore(seed);
      const mod = buildReconciliationModule(db, fakePaystack({ transferVerifyByRef }));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-15: only 200 processed, flagged truncated in coverage, and the report is INCOMPLETE, never CLEAN', () => {
      assert.strictEqual(report.coverage.payouts.count, 200, JSON.stringify(report.coverage));
      assert.strictEqual(report.coverage.payouts.truncated, true);
      assert.strictEqual(report.payoutMismatches.length, 0, JSON.stringify(report.payoutMismatches));
      assert.strictEqual(report.errors.length, 0, JSON.stringify(report.errors));
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.strictEqual(report.summary.clean, false);
    });
  });

  describe('RECON-16 (C): more than 500 wallets must be marked truncated/incomplete, never silently capped', () => {
    let report;
    before(async () => {
      const seed = {};
      for (let i = 0; i < 505; i++) {
        seed['vendor_wallets/sellerMany' + String(i).padStart(4, '0')] = { availableBalance: 0 };   // no ledger at all - isolates the wallets-truncation signal
      }
      const db = makeMockFirestore(seed);
      const mod = buildReconciliationModule(db, fakePaystack({}));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-16: only 500 processed, flagged truncated in coverage, and the report is INCOMPLETE, never CLEAN', () => {
      assert.strictEqual(report.coverage.wallets.count, 500, JSON.stringify(report.coverage));
      assert.strictEqual(report.coverage.wallets.truncated, true);
      assert.strictEqual(report.ledgerBalanceMismatches.length, 0, JSON.stringify(report.ledgerBalanceMismatches));
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.strictEqual(report.summary.clean, false);
    });
  });

  describe('RECON-17 (C): a single wallet with over 1000 ledger entries must not have its overflow silently ignored', () => {
    let report;
    before(async () => {
      // 1000 CREDIT entries of 100 kobo + 5 DEBIT entries of 100 kobo = 99500 kobo replayed over all
      // 1005 entries - matching the 995-Naira live balance exactly IF fully replayed. Replaying only
      // the first 1000 (all CREDIT) gives 100000 kobo instead - a 500-kobo gap that must NOT be reported
      // as a ledgerBalanceMismatch, since a partial replay proves nothing either way.
      const seed = { 'vendor_wallets/sellerBigLedger': { availableBalance: 995 } };
      for (let i = 0; i < 1000; i++) seed['vendor_wallets/sellerBigLedger/ledger/e' + String(i).padStart(4, '0')] = { amountKobo: 100, direction: 'CREDIT' };
      for (let i = 1000; i < 1005; i++) seed['vendor_wallets/sellerBigLedger/ledger/e' + String(i).padStart(4, '0')] = { amountKobo: 100, direction: 'DEBIT' };
      const db = makeMockFirestore(seed);
      const mod = buildReconciliationModule(db, fakePaystack({}));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-17: flagged as a ledger-truncated wallet, never as a false mismatch, and the report is INCOMPLETE, never CLEAN', () => {
      assert.strictEqual(report.coverage.ledgerTruncatedWallets.includes('sellerBigLedger'), true, JSON.stringify(report.coverage));
      assert.strictEqual(report.ledgerBalanceMismatches.some((m) => m.sellerId === 'sellerBigLedger'), false, JSON.stringify(report.ledgerBalanceMismatches));
      assert.strictEqual(report.legacyLedgerWallets.some((m) => m.sellerId === 'sellerBigLedger'), false, JSON.stringify(report.legacyLedgerWallets));
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.strictEqual(report.summary.clean, false);
    });
  });

  describe('RECON-18 (C): a wallet with a NON-ZERO balance but NO ledger entries at all must never be silently treated as fine', () => {
    let report;
    before(async () => {
      // 250,000 found separately by independent review: a wallet holding real money with an entirely
      // empty ledger means either a write that bypassed every ledgered call site, or history old
      // enough that even a legacy-shaped entry was never written - either way, exactly what check (C)
      // exists to catch, never something to wave through as "nothing to replay".
      const db = makeMockFirestore({ 'vendor_wallets/sellerNoLedger': { availableBalance: 250000 } });   // =N=250,000 = 25,000,000 kobo
      const mod = buildReconciliationModule(db, fakePaystack({}));
      report = await mod.buildReconciliationReport(window);
    });
    it('RECON-18: flagged as a no-ledger wallet, never fabricated as a mismatch against an invented history, and the report is INCOMPLETE, never CLEAN', () => {
      assert.strictEqual(report.noLedgerWallets.some((m) => m.sellerId === 'sellerNoLedger' && m.liveBalanceKobo === 25000000), true, JSON.stringify(report.noLedgerWallets));
      assert.strictEqual(report.ledgerBalanceMismatches.some((m) => m.sellerId === 'sellerNoLedger'), false, JSON.stringify(report.ledgerBalanceMismatches));
      assert.strictEqual(report.legacyLedgerWallets.some((m) => m.sellerId === 'sellerNoLedger'), false, JSON.stringify(report.legacyLedgerWallets));
      assert.strictEqual(report.summary.noLedgerWalletCount, 1);
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.strictEqual(report.summary.clean, false);
    });
  });
});
