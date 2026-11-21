'use strict';
// REAL executed test for the refund.processed/refund.failed webhook handler (onRefund/refundOneOrder
// in functions/index.js). Covers two things a second AI's security review asked for directly:
//
// (1) A PARTIAL item refund's own webhook must resolve pendingItemRefundKobo, never the whole order's
// escrowStatus. Reading Paystack's real, documented webhook payload while building this found that the
// EXISTING disambiguation (checking a `data.transaction.amount` field) does not exist in the real
// payload - only a flat `transaction_reference` and `amount` do - so it silently never worked, and
// every partial refund's webhook fell straight through to the whole-order branch. WEBHOOK-4/5 below
// are the regression tests for that real, previously-undetected bug.
// (2) Duplicate and out-of-order webhook delivery must stay safe - WEBHOOK-6/7/8.
//
// MOCKED: the Firestore mock in ../support/, not a live service.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildWebhookRefundModule } = require('../support/webhookRefundModule');
const { makeMockFirestore } = require('../support/mockFirestore');

const fullOrder = (overrides) => Object.assign({ escrowStatus: 'REFUND_PENDING', refundReference: 'refund_o1_abc' }, overrides);

describe('refund.processed / refund.failed webhook handling (onRefund/refundOneOrder)', () => {
  describe('WEBHOOK-1: a refund.processed webhook for a FULL order refund settles escrowStatus', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/o1': fullOrder() });
      const mod = buildWebhookRefundModule(db);
      await mod.onRefund({ transaction_reference: 'o1', amount: '15000' }, true);
    });
    it('WEBHOOK-1: settles to REFUNDED and clears the dead-flag', () => {
      const o = db._store.get('orders/o1');
      assert.strictEqual(o.escrowStatus, 'REFUNDED');
      assert.strictEqual(o.refundReferenceFailed, false);
    });
  });

  describe('WEBHOOK-2: a refund.failed webhook for a FULL order refund reopens it and marks the reference dead', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/o2': fullOrder() });
      const mod = buildWebhookRefundModule(db);
      await mod.onRefund({ transaction_reference: 'o2', amount: '15000' }, false);
    });
    it('WEBHOOK-2: stays REFUND_PENDING (recoverable, never a silent dead end)', () => {
      assert.strictEqual(db._store.get('orders/o2').escrowStatus, 'REFUND_PENDING');
    });
    it('WEBHOOK-2b: the reference is marked dead - the next claim must mint a fresh one, never reuse this one', () => {
      assert.strictEqual(db._store.get('orders/o2').refundReferenceFailed, true);
    });
  });

  describe('WEBHOOK-3: a refund.failed webhook for an order that was never ours (no matching order doc) is safely ignored', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({});
      const mod = buildWebhookRefundModule(db);
      await mod.onRefund({ transaction_reference: 'does-not-exist', amount: '15000' }, false);
    });
    it('WEBHOOK-3: nothing throws and nothing is created', () => {
      assert.strictEqual(db._store.has('orders/does-not-exist'), false);
    });
  });

  describe('WEBHOOK-4 (regression - the real bug found while building this fix): a PARTIAL item refund\'s own webhook resolves ONLY pendingItemRefundKobo, never the order\'s escrowStatus', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/p1': {
        escrowStatus: 'LOCKED', status: 'ACCEPTED',   // the order is still actively proceeding for its kept items
        pendingItemRefundKobo: 3000, pendingItemRefundReference: 'itemrefund_p1_abc',
      } });
      const mod = buildWebhookRefundModule(db);
      // Paystack's real payload: transaction_reference + amount, nothing that names which obligation
      // this is about by reference - amount (3000) is what correctly matches the PARTIAL amount here,
      // not the (absent in this fixture, and in reality irrelevant) full order total.
      await mod.onRefund({ transaction_reference: 'p1', amount: 3000 }, true);
    });
    it('WEBHOOK-4: pendingItemRefundKobo is cleared', () => {
      assert.strictEqual(db._store.get('orders/p1').pendingItemRefundKobo, 0);
    });
    it('WEBHOOK-4b: escrowStatus and status are completely untouched - this order is NOT being refunded as a whole', () => {
      const o = db._store.get('orders/p1');
      assert.strictEqual(o.escrowStatus, 'LOCKED');
      assert.strictEqual(o.status, 'ACCEPTED');
    });
  });

  describe('WEBHOOK-5: a PARTIAL item refund\'s own refund.failed webhook marks ITS OWN reference dead, still never touching escrowStatus', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/p2': {
        escrowStatus: 'LOCKED', status: 'ACCEPTED',
        pendingItemRefundKobo: 3000, pendingItemRefundReference: 'itemrefund_p2_abc',
      } });
      const mod = buildWebhookRefundModule(db);
      await mod.onRefund({ transaction_reference: 'p2', amount: '3000' }, false);
    });
    it('WEBHOOK-5: the amount outstanding is left exactly as it was - recoverable, not cleared on a failure', () => {
      assert.strictEqual(db._store.get('orders/p2').pendingItemRefundKobo, 3000);
    });
    it('WEBHOOK-5b: its own dead-flag is set so the next retry mints a fresh reference', () => {
      assert.strictEqual(db._store.get('orders/p2').pendingItemRefundReferenceFailed, true);
    });
    it('WEBHOOK-5c: escrowStatus/status are still completely untouched', () => {
      const o = db._store.get('orders/p2');
      assert.strictEqual(o.escrowStatus, 'LOCKED');
      assert.strictEqual(o.status, 'ACCEPTED');
    });
  });

  describe('WEBHOOK-6: duplicate webhook delivery (refund.processed delivered twice for the same order) is a safe no-op the second time', () => {
    let db, mod;
    before(async () => {
      db = makeMockFirestore({ 'orders/d1': fullOrder() });
      mod = buildWebhookRefundModule(db);
      await mod.onRefund({ transaction_reference: 'd1', amount: '15000' }, true);
      await mod.onRefund({ transaction_reference: 'd1', amount: '15000' }, true);   // Paystack redelivers
    });
    it('WEBHOOK-6: still just REFUNDED - the redelivery changed nothing', () => {
      assert.strictEqual(db._store.get('orders/d1').escrowStatus, 'REFUNDED');
    });
  });

  describe('WEBHOOK-7 (out-of-order delivery): a LATE refund.failed for an order ALREADY settled REFUNDED must never reopen it', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/o3': fullOrder() });
      const mod = buildWebhookRefundModule(db);
      await mod.onRefund({ transaction_reference: 'o3', amount: '15000' }, true);    // refund.processed arrives first
      await mod.onRefund({ transaction_reference: 'o3', amount: '15000' }, false);   // a stale/out-of-order refund.failed for the SAME event arrives after
    });
    it('WEBHOOK-7: the order is still REFUNDED - a genuinely completed refund is never reopened by a late/duplicate failure signal', () => {
      assert.strictEqual(db._store.get('orders/o3').escrowStatus, 'REFUNDED');
    });
  });

  describe('WEBHOOK-9 (out-of-order delivery, found while writing these tests): a STALE webhook for an ALREADY-COMPLETED partial refund must never fall through and flip an unrelated, actively-proceeding order to REFUNDED', () => {
    // Once pendingItemRefundKobo reaches 0, onRefund()'s own partial-match branch no longer matches (its
    // guard is pendingItemRefundKobo > 0) - a late-arriving duplicate of that SAME now-resolved event
    // would fall through to refundOneOrder() instead. This order never had a whole-order refund
    // obligation at all (escrowStatus stayed LOCKED throughout), so refundOneOrder() must refuse to
    // touch it regardless of what the stale event claims.
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/p3': {
        escrowStatus: 'LOCKED', status: 'ACCEPTED', pendingItemRefundKobo: 0,   // already resolved earlier
      } });
      const mod = buildWebhookRefundModule(db);
      await mod.onRefund({ transaction_reference: 'p3', amount: '3000' }, true);   // a stale redelivery of the old partial-refund success
    });
    it('WEBHOOK-9: escrowStatus is completely untouched - still LOCKED, never spuriously REFUNDED', () => {
      const o = db._store.get('orders/p3');
      assert.strictEqual(o.escrowStatus, 'LOCKED');
      assert.strictEqual(o.status, 'ACCEPTED');
    });
  });

  describe('WEBHOOK-8 (the normal recovery sequence): refund.failed followed later by the real refund.processed moves the order all the way to REFUNDED', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/o4': fullOrder() });
      const mod = buildWebhookRefundModule(db);
      await mod.onRefund({ transaction_reference: 'o4', amount: '15000' }, false);   // first attempt confirmed failed
      assert.strictEqual(db._store.get('orders/o4').refundReferenceFailed, true, 'sanity: marked dead after the failure');
      // ... claimRefundAttempt() would mint a fresh reference here in the real flow (proven separately
      // in order-refund-claim.test.js's ORDERREFUND-13) - the SAME webhook handler resolves whichever
      // reference the retry actually used, once Paystack succeeds with it.
      await mod.onRefund({ transaction_reference: 'o4', amount: '15000' }, true);
    });
    it('WEBHOOK-8: settles to REFUNDED and the dead-flag is cleared', () => {
      const o = db._store.get('orders/o4');
      assert.strictEqual(o.escrowStatus, 'REFUNDED');
      assert.strictEqual(o.refundReferenceFailed, false);
    });
  });
});
