'use strict';
// REAL executed test for releaseOrder() (buyer confirm-delivery escrow release) in functions/index.js.
// Before a full financial-ledger audit, this was the one real wallet-balance-changing path in the whole
// file with NO dedicated test module at all (confirmed by grepping test/mocked/ for "releaseOrder",
// "confirm-delivery", "ESCROW_RELEASE" and finding nothing). This file closes that gap:
//
// (1) RELEASE-1/2 prove the basic credit, the GIGL-vs-non-GIGL payout math (sellerPayoutNgn), and that
// the new ledger entry (walletLedgerEntry(), added by the audit) records the right previous/resulting
// kobo balance.
// (2) RELEASE-3 is the user's explicitly required "duplicate escrow release" test: a plain second call
// on an already-released order must be rejected outright, never double-credit.
// (3) RELEASE-4 goes further and forces a GENUINE concurrent double-release (same technique as
// webhook-refund.test.js's RACE-REFUND: a db.onRead hook makes a second, "simultaneous" call complete
// its whole transaction strictly between the first call's read and its own commit attempt) - proving
// Firestore's own optimistic-concurrency retry, not just the simpler sequential guard, is what actually
// keeps a real race safe.
// (4) RELEASE-5 proves the forbidden-buyer guard leaves the wallet and ledger untouched.
//
// MOCKED: the Firestore mock in ../support/mockFirestore.js, not a live Firestore connection.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildReleaseOrderModule } = require('../support/releaseOrderModule');
const { makeMockFirestore } = require('../support/mockFirestore');

const shippedOrder = (overrides) => Object.assign({
  buyerId: 'buyer1', sellerId: 'seller1', status: 'SHIPPED', escrowStatus: 'LOCKED',
  subtotalNgn: 8000, totalNgn: 10000, escrowFeeNgn: 1000, shipViaGigLogistics: false,
  productTitle: 'Test product',
}, overrides);

describe('releaseOrder(): buyer confirm-delivery escrow release', () => {
  describe('RELEASE-1: a normal (non-GIGL) release credits totalNgn - escrowFeeNgn and writes one ledger entry', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/rel1': shippedOrder({ sellerId: 'sellerA' }) });
      const mod = buildReleaseOrderModule(db);
      await mod.releaseOrder('rel1', { buyerId: 'buyer1' });
    });
    it('RELEASE-1a: order moves to COMPLETED/RELEASED', () => {
      const o = db._store.get('orders/rel1');
      assert.strictEqual(o.status, 'COMPLETED');
      assert.strictEqual(o.escrowStatus, 'RELEASED');
    });
    it('RELEASE-1b: wallet is credited 10000 - 1000 = 9000', () => {
      const w = db._store.get('vendor_wallets/sellerA');
      assert.strictEqual(w.availableBalance, 9000);
      assert.strictEqual(w.totalEarned, 9000);
    });
    it('RELEASE-1c: exactly one ESCROW_RELEASE ledger entry exists, in kobo, previous balance zero', () => {
      const entry = db._store.get('vendor_wallets/sellerA/ledger/rel1');
      assert.ok(entry, 'expected a ledger entry at vendor_wallets/sellerA/ledger/rel1');
      assert.strictEqual(entry.type, 'ESCROW_RELEASE');
      assert.strictEqual(entry.direction, 'CREDIT');
      assert.strictEqual(entry.amountKobo, 900000);
      assert.strictEqual(entry.previousBalanceKobo, 0);
      assert.strictEqual(entry.resultingBalanceKobo, 900000);
      assert.strictEqual(entry.orderId, 'rel1');
      assert.strictEqual(entry.sellerId, 'sellerA');
      assert.strictEqual(entry.status, 'COMPLETED');
    });
  });

  describe('RELEASE-2: a GIGL-shipped order pays subtotalNgn only - Salog keeps the delivery fee', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/rel2': shippedOrder({ sellerId: 'sellerB', shipViaGigLogistics: true }) });
      const mod = buildReleaseOrderModule(db);
      await mod.releaseOrder('rel2', { buyerId: 'buyer1' });
    });
    it('RELEASE-2: wallet is credited subtotalNgn (8000), not totalNgn - escrowFeeNgn (9000)', () => {
      const w = db._store.get('vendor_wallets/sellerB');
      assert.strictEqual(w.availableBalance, 8000);
      const entry = db._store.get('vendor_wallets/sellerB/ledger/rel2');
      assert.strictEqual(entry.amountKobo, 800000);
    });
  });

  describe('RELEASE-3: a plain duplicate release (already COMPLETED) is rejected outright, never double-credits', () => {
    let db, secondError;
    before(async () => {
      db = makeMockFirestore({ 'orders/rel3': shippedOrder({ sellerId: 'sellerC' }) });
      const mod = buildReleaseOrderModule(db);
      await mod.releaseOrder('rel3', { buyerId: 'buyer1' });   // first, legitimate release
      secondError = null;
      try { await mod.releaseOrder('rel3', { buyerId: 'buyer1' }); }   // a retried click / duplicate call
      catch (e) { secondError = e; }
    });
    it('RELEASE-3a: the second call is rejected ("invalid state")', () => {
      assert.ok(secondError, 'expected the duplicate release to throw');
      assert.strictEqual(secondError.message, 'invalid state');
    });
    it('RELEASE-3b: the wallet was credited exactly once (9000), not twice (18000)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerC').availableBalance, 9000);
    });
    it('RELEASE-3c: exactly one ledger entry exists for this order', () => {
      const entries = [...db._store.entries()].filter(([k]) => k.startsWith('vendor_wallets/sellerC/ledger/'));
      assert.strictEqual(entries.length, 1, JSON.stringify(entries));
    });
  });

  describe('RELEASE-4: a GENUINE concurrent double-release (forced interleaving via db.onRead) still credits only once', () => {
    let db, loserError;
    before(async () => {
      db = makeMockFirestore({ 'orders/rel4': shippedOrder({ sellerId: 'sellerD', totalNgn: 10000, escrowFeeNgn: 1000 }) });
      const modA = buildReleaseOrderModule(db);   // the "loser" - reads a stale SHIPPED/LOCKED snapshot
      const modB = buildReleaseOrderModule(db);   // the "winner" - completes entirely in between
      let armed = true;
      db.onRead = async (path) => {
        if (armed && path === 'orders/rel4') {
          armed = false;   // fire exactly once - B's own read of the same path must pass straight through
          // B's WHOLE transaction - genuinely concurrent in reality - completes here, strictly between A's
          // read (A's snapshot value is already fixed) and A's own eventual commit attempt below.
          await modB.releaseOrder('rel4', { buyerId: 'buyer1' });
        }
      };
      loserError = null;
      try { await modA.releaseOrder('rel4', { buyerId: 'buyer1' }); }
      catch (e) { loserError = e; }   // A's commit detects B's write to the same doc and retries against
                                      // the NEW state, where the guard correctly rejects it - see
                                      // mockFirestore.js's documented optimistic-concurrency retry.
    });
    it('RELEASE-4a: the loser is rejected on retry ("invalid state"), never silently double-applies', () => {
      assert.ok(loserError, 'expected the losing concurrent call to throw');
      assert.strictEqual(loserError.message, 'invalid state');
    });
    it('RELEASE-4b: the wallet was credited exactly once (9000), not twice (18000)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerD').availableBalance, 9000);
    });
    it('RELEASE-4c: exactly one ledger entry exists - the winner\'s, never duplicated by the loser\'s retried attempt', () => {
      const entries = [...db._store.entries()].filter(([k]) => k.startsWith('vendor_wallets/sellerD/ledger/'));
      assert.strictEqual(entries.length, 1, JSON.stringify(entries));
      assert.strictEqual(entries[0][1].amountKobo, 900000);
    });
    it('RELEASE-4d: the order itself ends up COMPLETED/RELEASED exactly once (the winner\'s commit)', () => {
      const o = db._store.get('orders/rel4');
      assert.strictEqual(o.status, 'COMPLETED');
      assert.strictEqual(o.escrowStatus, 'RELEASED');
    });
  });

  describe('RELEASE-5: a buyerId that does not match the order is forbidden - no wallet or ledger change', () => {
    let db, err;
    before(async () => {
      db = makeMockFirestore({ 'orders/rel5': shippedOrder({ sellerId: 'sellerE' }) });
      const mod = buildReleaseOrderModule(db);
      err = null;
      try { await mod.releaseOrder('rel5', { buyerId: 'someone-else' }); }
      catch (e) { err = e; }
    });
    it('RELEASE-5a: rejected as forbidden', () => {
      assert.ok(err);
      assert.strictEqual(err.message, 'forbidden');
    });
    it('RELEASE-5b: the order and wallet are both untouched', () => {
      const o = db._store.get('orders/rel5');
      assert.strictEqual(o.status, 'SHIPPED');
      assert.strictEqual(o.escrowStatus, 'LOCKED');
      assert.strictEqual(db._store.has('vendor_wallets/sellerE'), false);
    });
  });

  describe('RELEASE-6: a seller with an existing wallet balance gets the correct previous/resulting ledger balance', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({
        'orders/rel6': shippedOrder({ sellerId: 'sellerF' }),
        'vendor_wallets/sellerF': { sellerId: 'sellerF', availableBalance: 5000, totalEarned: 5000 },
      });
      const mod = buildReleaseOrderModule(db);
      await mod.releaseOrder('rel6', { buyerId: 'buyer1' });
    });
    it('RELEASE-6: previousBalanceKobo is the real pre-release balance (500000), not zero', () => {
      const entry = db._store.get('vendor_wallets/sellerF/ledger/rel6');
      assert.strictEqual(entry.previousBalanceKobo, 500000);
      assert.strictEqual(entry.amountKobo, 900000);
      assert.strictEqual(entry.resultingBalanceKobo, 1400000);
      assert.strictEqual(db._store.get('vendor_wallets/sellerF').availableBalance, 14000);
    });
  });
});
