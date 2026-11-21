'use strict';
// REAL executed adversarial test for the Fix #2 atomic-claim in functions/index.js
// (claimCheckoutRefundAttempt()/reconcileCheckouts()): a second AI's security review found that
// reconcileCheckouts() checked refundTriedAt and sent Paystack refunds without ever atomically
// claiming the checkout first - so two server instances racing the same pending_checkouts doc could
// both pass the cooldown check and both send a real, duplicate refund request. Extracted byte-for-byte
// from the CURRENT functions/index.js (see ../support/refundClaimModule.js).
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services - see
// test/integration/README.md for what that means and why no live integration suite exists yet.
//
// Scope note: reconcileCheckouts()'s OTHER branch (status === 'INITIATED', a charge-verify, not a
// refund at all) is untouched by this fix and is only sanity-checked once below (CKOUTREFUND-8) via a
// thin recording fake for onChargeSuccess - see refundClaimModule.js's own comment for why the real,
// much larger onChargeSuccess (its own transaction, cart/stock/order-creation logic) is not pulled
// into this module.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildRefundClaimModule } = require('../support/refundClaimModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');

describe('reconcileCheckouts() - atomic claim for checkout refunds', () => {
  describe('CKOUTREFUND-1 (baseline): a single eligible checkout is refunded normally', () => {
    let db, callLog, mod;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'pending_checkouts/ck1': { status: 'REFUND_NEEDED', createdAt: Date.now(), buyerId: 'buyer1', totalKobo: 50000, reason: 'out_of_stock' } });
      mod = buildRefundClaimModule(db, makeMockPaystack(callLog, { refundOutcome: 'success' }));
      await mod.reconcileCheckouts();
    });
    it('CKOUTREFUND-1: the checkout settles to REFUNDED', () => {
      assert.strictEqual(db._store.get('pending_checkouts/ck1').status, 'REFUNDED');
    });
    it('CKOUTREFUND-1b: exactly one /refund call was made', () => {
      assert.strictEqual(callLog.filter((u) => u === '/refund').length, 1, JSON.stringify(callLog));
    });
    it('CKOUTREFUND-1c: a durable reference was recorded', () => {
      assert.ok(typeof db._store.get('pending_checkouts/ck1').refundReference === 'string' && db._store.get('pending_checkouts/ck1').refundReference.length > 0);
    });
    it('CKOUTREFUND-1d: the buyer was notified exactly once', () => {
      assert.strictEqual(mod.notifications.length, 1, JSON.stringify(mod.notifications));
      assert.strictEqual(mod.notifications[0].uid, 'buyer1');
    });
  });

  describe('CKOUTREFUND-2: a genuine, forced concurrent race - two workers claim the same checkout at almost the same instant', () => {
    // Same forced-pause technique as payout-idempotency.test.js's IDEM-8 and item-refund-claim's
    // ITEMREFUND-2: only one of the two racing transactions may win the claim.
    let claimA, claimB, db;
    before(async () => {
      db = makeMockFirestore({ 'pending_checkouts/ck2': { status: 'REFUND_NEEDED', createdAt: Date.now(), buyerId: 'buyer2', totalKobo: 30000 } });
      const paystackImpl = makeMockPaystack([], { refundOutcome: 'success' });
      const modA = buildRefundClaimModule(db, paystackImpl);
      const modB = buildRefundClaimModule(db, paystackImpl);
      const checkoutPath = 'pending_checkouts/ck2';

      let releaseA; const released = new Promise((resolve) => { releaseA = resolve; });
      let pausedOnce = false;
      db.onRead = async (p, attempt) => {
        if (p === checkoutPath && attempt === 0 && !pausedOnce) { pausedOnce = true; await released; }
      };

      const pA = modA.claimCheckoutRefundAttempt('ck2');
      await new Promise((r) => setImmediate(r));
      claimB = await modB.claimCheckoutRefundAttempt('ck2');

      releaseA();
      claimA = await pA;
      db.onRead = null;
    });
    it('CKOUTREFUND-2: exactly one of the two concurrent claims actually won', () => {
      assert.strictEqual([claimA, claimB].filter((c) => c !== null).length, 1, JSON.stringify([claimA, claimB]));
    });
  });

  describe('CKOUTREFUND-3: two full server instances both running reconcileCheckouts() at once on the same checkout', () => {
    // Direct, end-to-end proof of the user's closing requirement: duplicate refund requests cannot
    // occur under concurrent execution.
    let db, callLog;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'pending_checkouts/ck3': { status: 'REFUND_NEEDED', createdAt: Date.now(), buyerId: 'buyer3', totalKobo: 40000 } });
      const paystackImpl = makeMockPaystack(callLog, { refundOutcome: 'success' });
      const modA = buildRefundClaimModule(db, paystackImpl);
      const modB = buildRefundClaimModule(db, paystackImpl);
      await Promise.all([modA.reconcileCheckouts(), modB.reconcileCheckouts()]);
    });
    it('CKOUTREFUND-3: exactly one real /refund call was made despite two workers racing on the same checkout', () => {
      assert.strictEqual(callLog.filter((u) => u === '/refund').length, 1, JSON.stringify(callLog));
    });
    it('CKOUTREFUND-3b: the checkout settles to REFUNDED exactly once, never double-processed', () => {
      assert.strictEqual(db._store.get('pending_checkouts/ck3').status, 'REFUNDED');
    });
  });

  describe('CKOUTREFUND-4: server restart recovers an attempt whose outcome never made it back before the crash', () => {
    let db, callLog, referenceAfterCrash;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'pending_checkouts/ck4': { status: 'REFUND_NEEDED', createdAt: Date.now(), buyerId: 'buyer4', totalKobo: 60000 } });
      const refundVerifyImpl = () => ({ ok: true, json: { data: { status: 'processed' } } });   // Paystack's own record: it really did process
      const paystackImpl = makeMockPaystack(callLog, { refundOutcome: 'hang', refundVerifyImpl });
      const moduleA = buildRefundClaimModule(db, paystackImpl);
      await moduleA.reconcileCheckouts();   // claims, sends /refund, the response never comes back - the server crashes right here
      referenceAfterCrash = db._store.get('pending_checkouts/ck4').refundReference;

      db._store.get('pending_checkouts/ck4').refundTriedAt -= 11 * 60 * 1000;   // enough time has passed for a retry to be due
      const moduleB = buildRefundClaimModule(db, paystackImpl);   // "restart": a brand-new module instance, zero shared in-process state
      await moduleB.reconcileCheckouts();
    });
    it('CKOUTREFUND-4: the post-restart retry reused the exact same Paystack reference as the pre-crash attempt', () => {
      assert.ok(referenceAfterCrash, 'a reference should have been recorded before the crash');
      assert.strictEqual(db._store.get('pending_checkouts/ck4').refundReference, referenceAfterCrash);
    });
    it('CKOUTREFUND-4b: two HTTP attempts were made, but Paystack itself only ever created one real refund (the second was refused as a duplicate, 409)', () => {
      assert.strictEqual(callLog.filter((u) => u === '/refund').length, 2, JSON.stringify(callLog));
    });
    it('CKOUTREFUND-4c: the restart correctly discovered and finalized the pre-crash refund - REFUNDED, not stuck forever', () => {
      assert.strictEqual(db._store.get('pending_checkouts/ck4').status, 'REFUNDED');
    });
  });

  describe('CKOUTREFUND-5: repeated retry ticks while Paystack stays silent every time (the duplicate-webhook-delivery analog for this code path - see refundClaimModule.js for why there is no literal webhook here)', () => {
    let db, callLog;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'pending_checkouts/ck5': { status: 'REFUND_NEEDED', createdAt: Date.now(), buyerId: 'buyer5', totalKobo: 10000 } });
      const paystackImpl = makeMockPaystack(callLog, { refundOutcome: 'hang', refundVerifyImpl: null });
      const mod = buildRefundClaimModule(db, paystackImpl);
      await mod.reconcileCheckouts();
      db._store.get('pending_checkouts/ck5').refundTriedAt -= 11 * 60 * 1000;
      await mod.reconcileCheckouts();
      db._store.get('pending_checkouts/ck5').refundTriedAt -= 11 * 60 * 1000;
      await mod.reconcileCheckouts();
    });
    it('CKOUTREFUND-5: three ticks at an always-uncertain outcome never falsely settle to REFUNDED', () => {
      assert.notStrictEqual(db._store.get('pending_checkouts/ck5').status, 'REFUNDED');
    });
    it('CKOUTREFUND-5b: every tick reused the exact same reference - never a fresh one while uncertain', () => {
      const refs = new Set(callLog.map(() => db._store.get('pending_checkouts/ck5').refundReference));
      assert.strictEqual(refs.size, 1);
    });
    it('CKOUTREFUND-5c: attempts were counted (bounded retries, not an infinite silent loop)', () => {
      assert.strictEqual(db._store.get('pending_checkouts/ck5').refundAttempts, 3);
    });
  });

  describe('CKOUTREFUND-6: eligibility gate - a checkout still INITIATED (not a refund case at all) can never be claimed as a refund', () => {
    let db, callLog, claim;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'pending_checkouts/ck6': { status: 'INITIATED' } });
      const mod = buildRefundClaimModule(db, makeMockPaystack(callLog, { refundOutcome: 'success' }));
      claim = await mod.claimCheckoutRefundAttempt('ck6');
    });
    it('CKOUTREFUND-6: the claim is refused', () => {
      assert.strictEqual(claim, null);
    });
    it('CKOUTREFUND-6b: Paystack was never called', () => {
      assert.strictEqual(callLog.length, 0, JSON.stringify(callLog));
    });
  });

  describe('CKOUTREFUND-7: after 10 attempts, the checkout gives up instead of retrying forever, and still tells the buyer', () => {
    let db, callLog, mod;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'pending_checkouts/ck7': { status: 'REFUND_FAILED', createdAt: Date.now(), buyerId: 'buyer7', totalKobo: 20000, refundAttempts: 10 } });
      mod = buildRefundClaimModule(db, makeMockPaystack(callLog, { refundOutcome: 'success' }));
      await mod.reconcileCheckouts();
    });
    it('CKOUTREFUND-7: the checkout is marked REFUND_GAVE_UP', () => {
      assert.strictEqual(db._store.get('pending_checkouts/ck7').status, 'REFUND_GAVE_UP');
    });
    it('CKOUTREFUND-7b: Paystack was never called - no 11th attempt was ever sent', () => {
      assert.strictEqual(callLog.filter((u) => u === '/refund').length, 0, JSON.stringify(callLog));
    });
    it('CKOUTREFUND-7c: the buyer was notified that their refund needs a closer look', () => {
      assert.strictEqual(mod.notifications.length, 1, JSON.stringify(mod.notifications));
      assert.strictEqual(mod.notifications[0].uid, 'buyer7');
    });
  });

  describe('CKOUTREFUND-8: the unchanged INITIATED branch still calls through to onChargeSuccess on a successful charge-verify', () => {
    let mod;
    before(async () => {
      const db = makeMockFirestore({ 'pending_checkouts/ck8': { status: 'INITIATED', createdAt: Date.now() - 15 * 60 * 1000 } });
      const paystackImpl = async (method, urlPath) => {
        if (method === 'GET' && urlPath === '/transaction/verify/ck8') return { ok: true, json: { data: { status: 'success', reference: 'ck8', amount: 0, currency: 'NGN' } } };
        return { ok: true, json: { data: {} } };
      };
      mod = buildRefundClaimModule(db, paystackImpl);
      await mod.reconcileCheckouts();
    });
    it('CKOUTREFUND-8: onChargeSuccess was called exactly once with the verified charge data', () => {
      assert.strictEqual(mod.onChargeSuccessCalls.length, 1, JSON.stringify(mod.onChargeSuccessCalls));
      assert.strictEqual(mod.onChargeSuccessCalls[0].reference, 'ck8');
    });
  });

  describe('CKOUTREFUND-9: a bare HTTP 200 is never enough on its own - only a CONFIRMED "processed" status settles the checkout as REFUNDED', () => {
    // A second AI's security review found this call site treating a bare 200 as "refunded", when
    // Paystack's own documented behaviour is that a successful POST /refund very often still comes
    // back with a refund object whose OWN status is only "pending" - genuinely queued, not done.
    const scenarioFor = (refundOutcome) => async () => {
      const db = makeMockFirestore({ 'pending_checkouts/ck9': { status: 'REFUND_NEEDED', createdAt: Date.now() } });
      const mod = buildRefundClaimModule(db, makeMockPaystack([], { refundOutcome }));
      await mod.reconcileCheckouts();
      return db._store.get('pending_checkouts/ck9').status;
    };
    it('CKOUTREFUND-9a: status "processing" -> stays REFUND_FAILED (recoverable), never REFUNDED', async () => {
      assert.strictEqual(await scenarioFor('processing')(), 'REFUND_FAILED');
    });
    it('CKOUTREFUND-9b: status "needs-attention" -> stays REFUND_FAILED (recoverable), never REFUNDED', async () => {
      assert.strictEqual(await scenarioFor('needs-attention')(), 'REFUND_FAILED');
    });
    it('CKOUTREFUND-9c: status "processed" -> genuinely settles to REFUNDED', async () => {
      assert.strictEqual(await scenarioFor('processed')(), 'REFUNDED');
    });
  });

  describe('CKOUTREFUND-10: a CONFIRMED "failed" status makes the checkout refund eligible for appropriate recovery - the next retry mints a FRESH reference instead of reusing a dead one', () => {
    let db, referenceAfterFailure, log2;
    before(async () => {
      db = makeMockFirestore({ 'pending_checkouts/ck10': { status: 'REFUND_NEEDED', createdAt: Date.now() } });
      const mod1 = buildRefundClaimModule(db, makeMockPaystack([], { refundOutcome: 'failed' }));
      await mod1.reconcileCheckouts();
      referenceAfterFailure = db._store.get('pending_checkouts/ck10').refundReference;
      assert.ok(referenceAfterFailure, 'sanity: a reference was minted on this first try');
      assert.strictEqual(db._store.get('pending_checkouts/ck10').refundReferenceFailed, true, 'sanity: marked dead');
      assert.strictEqual(db._store.get('pending_checkouts/ck10').status, 'REFUND_FAILED', 'sanity: recoverable, not REFUNDED');

      db._store.get('pending_checkouts/ck10').refundTriedAt -= 11 * 60 * 1000;
      log2 = [];
      const mod2 = buildRefundClaimModule(db, makeMockPaystack(log2, { refundOutcome: 'success' }));
      await mod2.reconcileCheckouts();
    });
    it('CKOUTREFUND-10: the retry minted a genuinely DIFFERENT reference - the old, dead one is never reused', () => {
      const fresh = db._store.get('pending_checkouts/ck10').refundReference;
      assert.ok(fresh);
      assert.notStrictEqual(fresh, referenceAfterFailure);
    });
    it('CKOUTREFUND-10b: that fresh reference then succeeds and the checkout finally settles to REFUNDED', () => {
      const c = db._store.get('pending_checkouts/ck10');
      assert.strictEqual(c.status, 'REFUNDED');
      assert.strictEqual(log2.filter((u) => u === '/refund').length, 1, JSON.stringify(log2));
    });
  });
});
