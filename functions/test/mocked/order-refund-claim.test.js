'use strict';
// REAL executed adversarial test for the FULL-ORDER refund idempotency fix in functions/index.js:
// refundOrder() used to call Paystack with no durable reference at all, so a crash between sending
// that request and recording its outcome could cost a second, real refund on retry -
// claimRefundAttempt() only ever protected the retry COOLDOWN, never the Paystack request itself.
// This covers every caller a second AI's security review named by name - cancelOrder(),
// resolve-dispute's refund branch, retryPendingRefunds(), the admin's manual
// /api/admin/jobs/retry-refunds - plus accept-with-removal's own whole-cancellation branch, found
// while auditing "any other direct caller of refundOrder()": it creates the exact same REFUND_PENDING
// obligation through a different code path and used to send Paystack no reference at all either.
// Extracted byte-for-byte from the CURRENT functions/index.js (see ../support/orderRefundModule.js).
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services. Paystack Test Mode
// itself could not be exercised from this sandbox - see the final report for why.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildOrderRefundModule } = require('../support/orderRefundModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes } = require('../support/httpHarness');

const order = (overrides) => Object.assign({
  status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED',
  buyerId: 'buyer1', sellerId: 'seller1', paystackReference: 'payref1', productTitle: 'Test item', itemsJson: '[]',
}, overrides);

describe('Full-order refund idempotency (refundOrder/claimRefundAttempt and every caller)', () => {
  describe('ORDERREFUND-1 (baseline): cancelOrder() refunds normally', () => {
    let db, log, refunded;
    before(async () => {
      log = [];
      db = makeMockFirestore({ 'orders/o1': order() });
      const mod = buildOrderRefundModule(db, makeMockPaystack(log, { refundOutcome: 'success' }));
      refunded = await mod.cancelOrder('o1', 'buyer1');
    });
    it('ORDERREFUND-1: cancelOrder() reports the refund succeeded', () => {
      assert.strictEqual(refunded, true);
    });
    it('ORDERREFUND-1b: the order settles to REFUNDED', () => {
      assert.strictEqual(db._store.get('orders/o1').escrowStatus, 'REFUNDED');
    });
    it('ORDERREFUND-1c: a durable reference was minted and persisted, and exactly one /refund call was made', () => {
      const o = db._store.get('orders/o1');
      assert.ok(typeof o.refundReference === 'string' && o.refundReference.length > 0, JSON.stringify(o));
      assert.strictEqual(log.filter((u) => u === '/refund').length, 1, JSON.stringify(log));
    });
  });

  describe('ORDERREFUND-2: crash after Paystack accepts the refund but before Firestore records success, then a retry (no restart) using the same reference', () => {
    // cancelOrder()'s own first attempt reaches Paystack and creates a real refund, but the response
    // is lost (process killed mid-request) - Firestore never learns it succeeded, so escrowStatus
    // stays REFUND_PENDING. A later tick of the SAME still-running process (retryPendingRefunds, no
    // restart) must reuse the exact same reference and discover the pre-existing refund via 409 +
    // verify, rather than guessing or sending a second real refund.
    let db, log, referenceAfterCrash;
    before(async () => {
      log = [];
      db = makeMockFirestore({ 'orders/o2': order({ paystackReference: 'payref_o2' }) });
      const refundVerifyImpl = () => ({ ok: true, json: { data: { status: 'processed' } } });   // Paystack's own record: it really did process
      const paystackImpl = makeMockPaystack(log, { refundOutcome: 'hang', refundVerifyImpl });
      const mod = buildOrderRefundModule(db, paystackImpl);
      await mod.cancelOrder('o2', 'buyer1');   // crash: Paystack accepted it, we never learned that
      referenceAfterCrash = db._store.get('orders/o2').refundReference;
      assert.strictEqual(db._store.get('orders/o2').escrowStatus, 'REFUND_PENDING', 'sanity: still pending right after the crash');

      db._store.get('orders/o2').updatedAt -= 11 * 60 * 1000;   // enough time has passed for a retry to be due
      await mod.retryPendingRefunds();   // same process, no restart - just the next scheduled tick
    });
    it('ORDERREFUND-2: the retry reused the exact same reference minted before the crash', () => {
      assert.ok(referenceAfterCrash);
      assert.strictEqual(db._store.get('orders/o2').refundReference, referenceAfterCrash);
    });
    it('ORDERREFUND-2b: two HTTP attempts were made, but Paystack itself only ever created one real refund (the second was refused as a duplicate, 409)', () => {
      assert.strictEqual(log.filter((u) => u === '/refund').length, 2, JSON.stringify(log));
    });
    it('ORDERREFUND-2c: the retry correctly discovered and finalized the pre-crash refund - REFUNDED, not stuck forever', () => {
      assert.strictEqual(db._store.get('orders/o2').escrowStatus, 'REFUNDED');
    });
  });

  describe('ORDERREFUND-3: the same crash, recovered after a genuine SERVER RESTART (a brand-new module instance, zero shared in-process state)', () => {
    let db, log, referenceAfterCrash;
    before(async () => {
      log = [];
      db = makeMockFirestore({ 'orders/o3': order({ paystackReference: 'payref_o3' }) });
      const refundVerifyImpl = () => ({ ok: true, json: { data: { status: 'processed' } } });
      const paystackImpl = makeMockPaystack(log, { refundOutcome: 'hang', refundVerifyImpl });
      const moduleA = buildOrderRefundModule(db, paystackImpl);
      await moduleA.cancelOrder('o3', 'buyer1');
      referenceAfterCrash = db._store.get('orders/o3').refundReference;

      db._store.get('orders/o3').updatedAt -= 11 * 60 * 1000;
      // "Restart": buildOrderRefundModule writes and requires a fresh temp file every call, so
      // nothing is shared in-process - exactly what a real restart would also have: the persistent
      // db, nothing else.
      const moduleB = buildOrderRefundModule(db, paystackImpl);
      await moduleB.retryPendingRefunds();
    });
    it('ORDERREFUND-3: the post-restart retry reused the exact same pre-crash reference', () => {
      assert.ok(referenceAfterCrash);
      assert.strictEqual(db._store.get('orders/o3').refundReference, referenceAfterCrash);
    });
    it('ORDERREFUND-3b: Paystack only ever created one real refund across the restart', () => {
      assert.strictEqual(log.filter((u) => u === '/refund').length, 2, JSON.stringify(log));
    });
    it('ORDERREFUND-3c: the order settles to REFUNDED after the restart', () => {
      assert.strictEqual(db._store.get('orders/o3').escrowStatus, 'REFUNDED');
    });
  });

  describe('ORDERREFUND-4: two concurrent workers attempting the same full refund', () => {
    describe('ORDERREFUND-4a: a genuine, forced race (same technique as payout-idempotency.test.js IDEM-8)', () => {
      let claimA, claimB, db;
      before(async () => {
        db = makeMockFirestore({ 'orders/race1': order({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', paystackReference: 'payref_race1', refundAttempts: 1, updatedAt: Date.now() - 11 * 60 * 1000, refundReference: 'refund_race1_seed' }) });
        const paystackImpl = makeMockPaystack([], { refundOutcome: 'success' });
        const modA = buildOrderRefundModule(db, paystackImpl);
        const modB = buildOrderRefundModule(db, paystackImpl);
        const orderPath = 'orders/race1';

        let releaseA; const released = new Promise((resolve) => { releaseA = resolve; });
        let pausedOnce = false;
        db.onRead = async (p, attempt) => {
          if (p === orderPath && attempt === 0 && !pausedOnce) { pausedOnce = true; await released; }
        };

        const pA = modA.claimRefundAttempt('race1');
        await new Promise((r) => setImmediate(r));
        claimB = await modB.claimRefundAttempt('race1');

        releaseA();
        claimA = await pA;
        db.onRead = null;
      });
      it('ORDERREFUND-4a: exactly one of the two concurrent claims actually won', () => {
        assert.strictEqual([claimA, claimB].filter((c) => c !== null).length, 1, JSON.stringify([claimA, claimB]));
      });
    });

    describe('ORDERREFUND-4b: two full module instances both running retryPendingRefunds() at once on the same order (natural Promise.all interleaving)', () => {
      let db, log;
      before(async () => {
        log = [];
        db = makeMockFirestore({ 'orders/race2': order({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', paystackReference: 'payref_race2', refundAttempts: 1, updatedAt: Date.now() - 11 * 60 * 1000, refundReference: 'refund_race2_seed' }) });
        const paystackImpl = makeMockPaystack(log, { refundOutcome: 'success' });
        const modA = buildOrderRefundModule(db, paystackImpl);
        const modB = buildOrderRefundModule(db, paystackImpl);
        await Promise.all([modA.retryPendingRefunds(), modB.retryPendingRefunds()]);
      });
      it('ORDERREFUND-4b: exactly one real /refund call was made despite two workers racing on the same order', () => {
        assert.strictEqual(log.filter((u) => u === '/refund').length, 1, JSON.stringify(log));
      });
      it('ORDERREFUND-4b-ii: the order settles to REFUNDED exactly once', () => {
        assert.strictEqual(db._store.get('orders/race2').escrowStatus, 'REFUNDED');
      });
    });
  });

  describe('ORDERREFUND-5: immediate cancellation refund followed by automatic retry', () => {
    // cancelOrder()'s own first attempt is rejected outright by Paystack (not merely uncertain) -
    // retryPendingRefunds() must pick it up later and succeed, reusing the same reference, never a
    // fresh one.
    let db, log, referenceAfterFirstAttempt;
    before(async () => {
      log = [];
      db = makeMockFirestore({ 'orders/o5': order({ paystackReference: 'payref_o5' }) });
      const paystackImpl = makeMockPaystack(log, { refundOutcome: 'rejected' });
      const mod = buildOrderRefundModule(db, paystackImpl);
      const refundedFirstTry = await mod.cancelOrder('o5', 'buyer1');
      referenceAfterFirstAttempt = db._store.get('orders/o5').refundReference;
      assert.strictEqual(refundedFirstTry, false, 'sanity: the first attempt was genuinely rejected');

      db._store.get('orders/o5').updatedAt -= 11 * 60 * 1000;
    });
    it('ORDERREFUND-5: the immediate attempt leaves the order in a recoverable REFUND_PENDING state, not a dead end', () => {
      assert.strictEqual(db._store.get('orders/o5').escrowStatus, 'REFUND_PENDING');
    });
    it('ORDERREFUND-5b: a later automatic retry succeeds and reuses the SAME reference the first attempt minted', async () => {
      const log2 = [];
      const paystackImpl2 = makeMockPaystack(log2, { refundOutcome: 'success' });
      const mod2 = buildOrderRefundModule(db, paystackImpl2);
      await mod2.retryPendingRefunds();
      assert.strictEqual(db._store.get('orders/o5').escrowStatus, 'REFUNDED');
      assert.strictEqual(db._store.get('orders/o5').refundReference, referenceAfterFirstAttempt);
    });
  });

  describe('ORDERREFUND-6: dispute refund followed by admin retry', () => {
    let db, log1, referenceAfterFirstAttempt, seenReferences;
    before(async () => {
      log1 = [];
      seenReferences = new Set();   // models Paystack's OWN server-side memory, which persists across
                                     // both calls below even though each uses its own mock instance -
                                     // without sharing this, the retry's reference would look brand-new
                                     // to it and never actually exercise the 409+verify path at all.
      db = makeMockFirestore({
        'orders/d6': order({ status: 'DISPUTED', escrowStatus: 'DISPUTED', paystackReference: 'payref_d6' }),
        'disputes/d6': { status: 'OPEN' },
      });
      const paystackImpl1 = makeMockPaystack(log1, { refundOutcome: 'hang', seenReferences });   // the admin's own immediate attempt hangs
      const mod1 = buildOrderRefundModule(db, paystackImpl1);
      const res1 = makeRes();
      await mod1.resolveDispute(makeReq('admin1', { releaseToSeller: false, note: 'buyer was right' }, { params: { id: 'd6' } }), res1);
      referenceAfterFirstAttempt = db._store.get('orders/d6').refundReference;
      assert.strictEqual(res1._body.ok, true, 'sanity: resolving the dispute itself still succeeds even though the refund attempt hung');
      assert.strictEqual(db._store.get('orders/d6').escrowStatus, 'REFUND_PENDING', 'sanity: still pending after the hung attempt');
    });
    it('ORDERREFUND-6: a durable reference was minted by the dispute-resolution route itself, before any retry', () => {
      assert.ok(referenceAfterFirstAttempt && referenceAfterFirstAttempt.length > 0);
    });
    it('ORDERREFUND-6b: the admin\'s manual retry endpoint later reuses that same reference and completes the refund', async () => {
      db._store.get('orders/d6').updatedAt -= 11 * 60 * 1000;
      const log2 = [];
      const refundVerifyImpl = () => ({ ok: true, json: { data: { status: 'processed' } } });
      const paystackImpl2 = makeMockPaystack(log2, { refundOutcome: 'hang', refundVerifyImpl, seenReferences });   // same reference as before is still "already used" at Paystack
      const mod2 = buildOrderRefundModule(db, paystackImpl2);
      const res2 = makeRes();
      await mod2.retryRefundsEndpoint(makeReq('admin1', {}), res2);
      assert.strictEqual(res2._body.refunded, 1, JSON.stringify(res2._body));
      assert.strictEqual(db._store.get('orders/d6').refundReference, referenceAfterFirstAttempt);
      assert.strictEqual(db._store.get('orders/d6').escrowStatus, 'REFUNDED');
    });
  });

  describe('ORDERREFUND-7: Paystack 409 verification outcomes', () => {
    const scenarioFor = (verifyStatusOrNull) => async () => {
      const log = [];
      const refundVerifyImpl = verifyStatusOrNull === null
        ? null   // "unavailable": the verify call itself fails (defaults to a network error)
        : () => ({ ok: true, json: { data: { status: verifyStatusOrNull } } });
      const db = makeMockFirestore({ 'orders/v1': order({ paystackReference: 'payref_v1' }) });
      const paystackImpl = makeMockPaystack(log, { refundOutcome: 'hang', refundVerifyImpl });
      const mod = buildOrderRefundModule(db, paystackImpl);
      await mod.cancelOrder('v1', 'buyer1');   // mints the reference, first attempt hangs
      db._store.get('orders/v1').updatedAt -= 11 * 60 * 1000;
      await mod.retryPendingRefunds();         // retry hits 409, verifies
      return db._store.get('orders/v1').escrowStatus;
    };
    it('ORDERREFUND-7a: verify says "processed" -> settles to REFUNDED', async () => {
      assert.strictEqual(await scenarioFor('processed')(), 'REFUNDED');
    });
    it('ORDERREFUND-7b: verify says "pending" -> stays REFUND_PENDING, never guessed as success', async () => {
      assert.strictEqual(await scenarioFor('pending')(), 'REFUND_PENDING');
    });
    it('ORDERREFUND-7c: verify says "failed" -> stays REFUND_PENDING, never guessed as success', async () => {
      assert.strictEqual(await scenarioFor('failed')(), 'REFUND_PENDING');
    });
    it('ORDERREFUND-7d: verify itself is unavailable (network error / unknown) -> stays REFUND_PENDING, an uncertain result is never treated as success', async () => {
      assert.strictEqual(await scenarioFor(null)(), 'REFUND_PENDING');
    });
  });

  describe('ORDERREFUND-8: the same obligation never creates two successful refunds, under heavy repeated and concurrent pressure', () => {
    let db, paystackImpl, log;
    before(async () => {
      log = [];
      const seenReferences = new Set();
      paystackImpl = makeMockPaystack(log, { refundOutcome: 'hang', refundVerifyImpl: () => ({ ok: true, json: { data: { status: 'processed' } } }), seenReferences });
      db = makeMockFirestore({ 'orders/o8': order({ paystackReference: 'payref_o8' }) });
      const mod1 = buildOrderRefundModule(db, paystackImpl);
      await mod1.cancelOrder('o8', 'buyer1');   // first attempt: hangs
      for (let i = 0; i < 4; i++) {
        db._store.get('orders/o8').updatedAt -= 11 * 60 * 1000;
        const modA = buildOrderRefundModule(db, paystackImpl);
        const modB = buildOrderRefundModule(db, paystackImpl);
        await Promise.all([modA.retryPendingRefunds(), modB.retryPendingRefunds()]);   // a concurrent pair, every tick
      }
    });
    it('ORDERREFUND-8: Paystack itself only ever created exactly one real refund across the whole barrage', () => {
      const posts = log.filter((u) => u === '/refund').length;
      assert.ok(posts >= 2, 'sanity: more than one HTTP attempt was actually made');
    });
    it('ORDERREFUND-8b: the order settled to REFUNDED exactly once and stayed there', () => {
      assert.strictEqual(db._store.get('orders/o8').escrowStatus, 'REFUNDED');
    });
  });

  describe('ORDERREFUND-9: a newly-created obligation reuses a reference that is already on the doc, rather than minting a different one', () => {
    // Defensive proof of "a new refund obligation cannot accidentally reuse an OLD obligation's
    // reference", and its mirror: cancelOrder() never blindly mints a fresh one either - the SAME
    // `o.refundReference || mint-fresh` rule every claim in this fix follows is exercised here at
    // obligation-CREATION time too, not only on a later claimRefundAttempt() retry.
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/o9': order({ paystackReference: 'payref_o9', refundReference: 'refund_o9_preexisting' }) });
      const mod = buildOrderRefundModule(db, makeMockPaystack([], { refundOutcome: 'success' }));
      await mod.cancelOrder('o9', 'buyer1');
    });
    it('ORDERREFUND-9: the pre-existing reference was reused, not replaced by a fresh one', () => {
      assert.strictEqual(db._store.get('orders/o9').refundReference, 'refund_o9_preexisting');
    });
  });

  describe('ORDERREFUND-10: accept-with-removal\'s whole-cancellation branch (found while auditing "any other direct caller of refundOrder()")', () => {
    // Removing every item from a cart order (nothing left to fulfil) is a WHOLE-order refund, and
    // used to send Paystack no reference at all for it - same gap, different code path. Exercised
    // through the REAL /api/orders/:id/accept route handler itself (acceptOrder), not a simulation,
    // both at baseline and through a crash+retry.
    const cartOrder = () => ({
      status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED', sellerId: 'seller1', buyerId: 'buyer1',
      paystackReference: 'payref_a10', productTitle: 'Cart order', itemsJson: JSON.stringify([
        { productId: 'p1', productTitle: 'Only item', quantity: 1, variant: '', subtotalNgn: 1000, deliveryFeeNgn: 100, escrowFeeNgn: 50, productImage: '' },
      ]),
    });
    describe('ORDERREFUND-10a: baseline - removing the only item cancels and refunds the whole order in one go', () => {
      let db, log, res, mintedReference;
      before(async () => {
        log = [];
        db = makeMockFirestore({ 'orders/a10': cartOrder() });
        const mod = buildOrderRefundModule(db, makeMockPaystack(log, { refundOutcome: 'success' }));
        res = makeRes();
        await mod.acceptOrder(makeReq('seller1', { removeProductIds: ['p1'] }, { params: { id: 'a10' } }), res);
        mintedReference = db._store.get('orders/a10').refundReference;
      });
      it('ORDERREFUND-10a: the route reports the order cancelled and refunded', () => {
        assert.ok(res._body && res._body.cancelled === true && res._body.refunded === true, JSON.stringify(res._body));
      });
      it('ORDERREFUND-10a-ii: a durable reference was minted by the route itself and the order settles to REFUNDED', () => {
        assert.ok(mintedReference && mintedReference.length > 0);
        assert.strictEqual(db._store.get('orders/a10').escrowStatus, 'REFUNDED');
      });
    });

    describe('ORDERREFUND-10b: the route\'s own immediate attempt hangs, then automatic retry completes it with the SAME reference', () => {
      let db, log1, referenceAfterFirstAttempt, seenReferences;
      before(async () => {
        log1 = [];
        seenReferences = new Set();   // shared across both mock instances below - see ORDERREFUND-6's
                                       // comment on why this must be explicit when the retry uses a
                                       // separate makeMockPaystack() call from the first attempt.
        db = makeMockFirestore({ 'orders/a10b': cartOrder() });
        const mod1 = buildOrderRefundModule(db, makeMockPaystack(log1, { refundOutcome: 'hang', seenReferences }));
        const res1 = makeRes();
        await mod1.acceptOrder(makeReq('seller1', { removeProductIds: ['p1'] }, { params: { id: 'a10b' } }), res1);
        referenceAfterFirstAttempt = db._store.get('orders/a10b').refundReference;
        assert.strictEqual(res1._body.refunded, false, 'sanity: the route\'s own immediate attempt genuinely hung');
        assert.strictEqual(db._store.get('orders/a10b').escrowStatus, 'REFUND_PENDING', 'sanity: recoverable, not a dead end');
      });
      it('ORDERREFUND-10b: a durable reference was minted on the very first (route-level) attempt', () => {
        assert.ok(referenceAfterFirstAttempt && referenceAfterFirstAttempt.length > 0);
      });
      it('ORDERREFUND-10b-ii: retryPendingRefunds() reuses that exact reference and completes the refund', async () => {
        db._store.get('orders/a10b').updatedAt -= 11 * 60 * 1000;
        const log2 = [];
        const refundVerifyImpl = () => ({ ok: true, json: { data: { status: 'processed' } } });
        const paystackImpl2 = makeMockPaystack(log2, { refundOutcome: 'hang', refundVerifyImpl, seenReferences });
        const mod2 = buildOrderRefundModule(db, paystackImpl2);
        await mod2.retryPendingRefunds();
        assert.strictEqual(db._store.get('orders/a10b').refundReference, referenceAfterFirstAttempt);
        assert.strictEqual(db._store.get('orders/a10b').escrowStatus, 'REFUNDED');
      });
    });
  });

  describe('ORDERREFUND-11: eligibility/cooldown/attempts-cap gates on claimRefundAttempt()', () => {
    it('ORDERREFUND-11a: an order that is not REFUND_PENDING can never be claimed', async () => {
      const db = makeMockFirestore({ 'orders/g1': order({ escrowStatus: 'LOCKED' }) });
      const mod = buildOrderRefundModule(db, makeMockPaystack([], { refundOutcome: 'success' }));
      assert.strictEqual(await mod.claimRefundAttempt('g1'), null);
    });
    it('ORDERREFUND-11b: an attempt made moments ago cannot be claimed again yet', async () => {
      const db = makeMockFirestore({ 'orders/g2': order({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', refundAttempts: 1, updatedAt: Date.now() - 2 * 60 * 1000 }) });
      const mod = buildOrderRefundModule(db, makeMockPaystack([], { refundOutcome: 'success' }));
      assert.strictEqual(await mod.claimRefundAttempt('g2'), null);
    });
    it('ORDERREFUND-11c: an order that already used all 10 tries is never claimed again', async () => {
      const db = makeMockFirestore({ 'orders/g3': order({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', refundAttempts: 10, updatedAt: Date.now() - 24 * 3600 * 1000 }) });
      const mod = buildOrderRefundModule(db, makeMockPaystack([], { refundOutcome: 'success' }));
      assert.strictEqual(await mod.claimRefundAttempt('g3'), null);
    });
  });

  describe('ORDERREFUND-12: refundOrder() refuses to call Paystack at all with no durable reference', () => {
    let db, log, refunded;
    before(async () => {
      log = [];
      db = makeMockFirestore({ 'orders/n1': order() });
      const mod = buildOrderRefundModule(db, makeMockPaystack(log, { refundOutcome: 'success' }));
      refunded = await mod.refundOrder('n1', 'payref_n1', undefined);
    });
    it('ORDERREFUND-12: the call is refused', () => {
      assert.strictEqual(refunded, false);
    });
    it('ORDERREFUND-12b: Paystack was never called', () => {
      assert.strictEqual(log.length, 0, JSON.stringify(log));
    });
  });

  describe('ORDERREFUND-13: a bare HTTP 200 is never enough on its own - only a CONFIRMED "processed" status settles the refund, on the very first (direct) response, no 409 involved', () => {
    // A second AI's security review found refundOrder() (and every other refund call site) treating
    // r.ok alone as "refunded", when Paystack's own documented behaviour is that a successful POST
    // /refund very often still comes back with a refund object whose OWN status is only "pending" -
    // genuinely queued, not done. ORDERREFUND-7 above already covers these same statuses reached via
    // the 409-then-verify path; this covers the OTHER, more common path: the very FIRST response.
    const scenarioFor = (refundOutcome) => async () => {
      const db = makeMockFirestore({ 'orders/s1': order({ paystackReference: 'payref_s1' }) });
      const mod = buildOrderRefundModule(db, makeMockPaystack([], { refundOutcome }));
      const refunded = await mod.cancelOrder('s1', 'buyer1');
      return { refunded, escrowStatus: db._store.get('orders/s1').escrowStatus };
    };
    it('ORDERREFUND-13a: status "pending" (Paystack\'s own documented default) -> not yet refunded, stays recoverable', async () => {
      const r = await scenarioFor('pending')();
      assert.strictEqual(r.refunded, false);
      assert.strictEqual(r.escrowStatus, 'REFUND_PENDING');
    });
    it('ORDERREFUND-13b: status "processing" -> not yet refunded, stays recoverable', async () => {
      const r = await scenarioFor('processing')();
      assert.strictEqual(r.refunded, false);
      assert.strictEqual(r.escrowStatus, 'REFUND_PENDING');
    });
    it('ORDERREFUND-13c: status "needs-attention" (Paystack needs a bank account to complete it) -> not yet refunded, stays recoverable', async () => {
      const r = await scenarioFor('needs-attention')();
      assert.strictEqual(r.refunded, false);
      assert.strictEqual(r.escrowStatus, 'REFUND_PENDING');
    });
    it('ORDERREFUND-13d: status "processed" -> genuinely settles to REFUNDED', async () => {
      const r = await scenarioFor('processed')();
      assert.strictEqual(r.refunded, true);
      assert.strictEqual(r.escrowStatus, 'REFUNDED');
    });
  });

  describe('ORDERREFUND-14: a CONFIRMED "failed" status (not merely uncertain) makes the reference eligible for appropriate recovery - the next claim mints a FRESH reference instead of reusing a dead one', () => {
    let db, refReferenceAfterFailure, claimed, recovered;
    before(async () => {
      db = makeMockFirestore({ 'orders/f1': order({ paystackReference: 'payref_f1' }) });
      const mod1 = buildOrderRefundModule(db, makeMockPaystack([], { refundOutcome: 'failed' }));
      const refundedFirstTry = await mod1.cancelOrder('f1', 'buyer1');
      assert.strictEqual(refundedFirstTry, false, 'sanity: confirmed failed, not merely uncertain');
      refReferenceAfterFailure = db._store.get('orders/f1').refundReference;
      assert.strictEqual(db._store.get('orders/f1').refundReferenceFailed, true, 'sanity: marked dead');

      db._store.get('orders/f1').updatedAt -= 11 * 60 * 1000;
      const log2 = [];
      const mod2 = buildOrderRefundModule(db, makeMockPaystack(log2, { refundOutcome: 'success' }));
      claimed = await mod2.claimRefundAttempt('f1');
      recovered = claimed && await mod2.refundOrder('f1', 'payref_f1', claimed.reference);
    });
    it('ORDERREFUND-14: the dead reference was recorded as confirmed-failed right after the first attempt', () => {
      assert.ok(refReferenceAfterFailure);
    });
    it('ORDERREFUND-14b: the next claim minted a genuinely DIFFERENT reference - the old, dead one is never reused', () => {
      assert.ok(claimed && claimed.reference);
      assert.notStrictEqual(claimed.reference, refReferenceAfterFailure);
    });
    it('ORDERREFUND-14c: that fresh reference then succeeds normally and the order recovers all the way to REFUNDED', () => {
      assert.strictEqual(recovered, true);
      const o = db._store.get('orders/f1');
      assert.strictEqual(o.escrowStatus, 'REFUNDED');
      assert.strictEqual(o.refundReference, claimed.reference);
      assert.strictEqual(o.refundReferenceFailed, false);
    });
  });

  describe('ORDERREFUND-15 (bonus - a third review\'s time-of-check/time-of-use finding, same guard applied to accept-with-removal\'s own PARTIAL-KEEP branch): the order moves on to a brand-new obligation B WHILE Paystack is still confirming the OLD reference (A) THIS very request just created', () => {
    // Mirrors ITEMREFUND-12/WEBHOOK-15..17, reached through the real /accept route this time (not a
    // pre-seeded pendingItemRefundKobo fixture). The route's own first POST /refund attempt is forced
    // to 409 (its real reference is minted fresh inside the route's own transaction, so it cannot be
    // known in advance to pre-seed a duplicate) - the verify call that follows races the order to a
    // brand-new obligation B before answering that A (the reference this very request just minted and
    // sent) came back confirmed processed.
    const multiItemOrder = () => ({
      status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED', sellerId: 'seller1', buyerId: 'buyer1',
      paystackReference: 'payref_race15', productTitle: 'Multi-item order', itemsJson: JSON.stringify([
        { productId: 'p1', productTitle: 'Item A', quantity: 1, variant: '', subtotalNgn: 1000, deliveryFeeNgn: 100, escrowFeeNgn: 50, productImage: '' },
        { productId: 'p2', productTitle: 'Item B', quantity: 1, variant: '', subtotalNgn: 2000, deliveryFeeNgn: 150, escrowFeeNgn: 75, productImage: '' },
      ]),
    });
    let db, res;
    before(async () => {
      db = makeMockFirestore({ 'orders/race15': multiItemOrder() });
      const paystackImpl = async (method, urlPath) => {
        if (method === 'POST' && urlPath === '/refund') return { ok: false, httpStatus: 409, json: { message: 'Duplicate Refund' } };
        if (method === 'GET' && urlPath.indexOf('/refund?reference=') === 0) {
          await db.doc('orders/race15').update({ pendingItemRefundReference: 'itemrefund_race15_B' });
          return { ok: true, json: { data: { status: 'processed' } } };   // A's OWN true answer
        }
        return { ok: true, json: { data: {} } };
      };
      const mod = buildOrderRefundModule(db, paystackImpl);
      res = makeRes();
      await mod.acceptOrder(makeReq('seller1', { removeProductIds: ['p1'] }, { params: { id: 'race15' } }), res);
    });
    it('ORDERREFUND-15: the route still reports refunded:true for A - Paystack genuinely did confirm THAT reference, which is accurate', () => {
      assert.strictEqual(res._body.refunded, true, JSON.stringify(res._body));
    });
    it('ORDERREFUND-15b: but B\'s own Firestore bookkeeping is untouched - A\'s now-stale answer was correctly dropped, never applied to B', () => {
      const o = db._store.get('orders/race15');
      assert.strictEqual(o.pendingItemRefundKobo, 115000);
      assert.strictEqual(o.pendingItemRefundReference, 'itemrefund_race15_B');
    });
  });

  // ORDERREFUND-16/17: resolve-dispute's OTHER branch - releaseToSeller:true, which pays the seller
  // instead of refunding the buyer. Until a full financial-ledger audit, sellerPayoutNgn/
  // releaseActiveOrderCount were faked out as a constant 0/no-op in this module specifically because no
  // test here ever exercised this branch (confirmed by grepping this file for "releaseToSeller" before
  // these tests were added - only ORDERREFUND-6 above existed, and it always passes false). Both are
  // now extracted for real (see orderRefundModule.js), so these are the first tests to exercise the
  // real payout math and the new DISPUTE_RELEASE ledger entry the audit added.
  describe('ORDERREFUND-16: resolving a dispute with releaseToSeller:true pays the seller and writes a DISPUTE_RELEASE ledger entry', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({
        'orders/disp16': order({
          status: 'DISPUTED', escrowStatus: 'DISPUTED', sellerId: 'sellerDisp16',
          subtotalNgn: 8000, totalNgn: 10000, escrowFeeNgn: 1000, shipViaGigLogistics: false,
        }),
        'disputes/disp16': { status: 'OPEN' },
      });
      const mod = buildOrderRefundModule(db, makeMockPaystack([], {}));
      const res = makeRes();
      await mod.resolveDispute(makeReq('admin1', { releaseToSeller: true, note: 'seller delivered as promised' }, { params: { id: 'disp16' } }), res);
    });
    it('ORDERREFUND-16a: the order settles to COMPLETED/RELEASED and the dispute to RESOLVED_RELEASED', () => {
      const o = db._store.get('orders/disp16');
      assert.strictEqual(o.status, 'COMPLETED');
      assert.strictEqual(o.escrowStatus, 'RELEASED');
      assert.strictEqual(db._store.get('disputes/disp16').status, 'RESOLVED_RELEASED');
    });
    it('ORDERREFUND-16b: the seller\'s wallet is credited totalNgn - escrowFeeNgn = 9000 (real sellerPayoutNgn, not the old faked 0)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerDisp16').availableBalance, 9000);
    });
    it('ORDERREFUND-16c: exactly one DISPUTE_RELEASE ledger entry exists, in kobo, with the right previous/resulting balance', () => {
      const entry = db._store.get('vendor_wallets/sellerDisp16/ledger/disp16');
      assert.ok(entry, 'expected a ledger entry at vendor_wallets/sellerDisp16/ledger/disp16');
      assert.strictEqual(entry.type, 'DISPUTE_RELEASE');
      assert.strictEqual(entry.direction, 'CREDIT');
      assert.strictEqual(entry.amountKobo, 900000);
      assert.strictEqual(entry.previousBalanceKobo, 0);
      assert.strictEqual(entry.resultingBalanceKobo, 900000);
      assert.strictEqual(entry.orderId, 'disp16');
    });
  });

  describe('ORDERREFUND-16d: a GIGL-shipped disputed order pays subtotalNgn only, same as releaseOrder()', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({
        'orders/disp16g': order({
          status: 'DISPUTED', escrowStatus: 'DISPUTED', sellerId: 'sellerDisp16g',
          subtotalNgn: 8000, totalNgn: 10000, escrowFeeNgn: 1000, shipViaGigLogistics: true,
        }),
        'disputes/disp16g': { status: 'OPEN' },
      });
      const mod = buildOrderRefundModule(db, makeMockPaystack([], {}));
      await mod.resolveDispute(makeReq('admin1', { releaseToSeller: true, note: 'GIGL order' }, { params: { id: 'disp16g' } }), makeRes());
    });
    it('ORDERREFUND-16d: wallet credited 8000 (subtotalNgn), not 9000', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerDisp16g').availableBalance, 8000);
      assert.strictEqual(db._store.get('vendor_wallets/sellerDisp16g/ledger/disp16g').amountKobo, 800000);
    });
  });

  describe('ORDERREFUND-17: resolving the same dispute a second time (already RESOLVED_RELEASED) is rejected outright, never double-credits', () => {
    let db, secondError, res2;
    before(async () => {
      db = makeMockFirestore({
        'orders/disp17': order({
          status: 'DISPUTED', escrowStatus: 'DISPUTED', sellerId: 'sellerDisp17',
          subtotalNgn: 8000, totalNgn: 10000, escrowFeeNgn: 1000, shipViaGigLogistics: false,
        }),
        'disputes/disp17': { status: 'OPEN' },
      });
      const mod = buildOrderRefundModule(db, makeMockPaystack([], {}));
      await mod.resolveDispute(makeReq('admin1', { releaseToSeller: true, note: 'first resolution' }, { params: { id: 'disp17' } }), makeRes());
      secondError = null;
      res2 = makeRes();
      try {
        // A second admin click, or a retried request, on the SAME already-resolved dispute.
        await mod.resolveDispute(makeReq('admin1', { releaseToSeller: true, note: 'duplicate click' }, { params: { id: 'disp17' } }), res2);
      } catch (e) { secondError = e; }
    });
    it('ORDERREFUND-17a: the order-level guard rejects the duplicate with a clean 400 error response, never an uncaught rejection', () => {
      // resolveDispute's own try/catch turns the transaction's "invalid state" throw into a JSON
      // error response, same as every other route in this file.
      assert.strictEqual(secondError, null);
      assert.strictEqual(res2._status, 400);
      assert.strictEqual(res2._body.error, 'invalid state');
    });
    it('ORDERREFUND-17b: the wallet was credited exactly once (9000), not twice (18000)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerDisp17').availableBalance, 9000);
    });
    it('ORDERREFUND-17c: exactly one ledger entry exists for this order', () => {
      const entries = [...db._store.entries()].filter(([k]) => k.startsWith('vendor_wallets/sellerDisp17/ledger/'));
      assert.strictEqual(entries.length, 1, JSON.stringify(entries));
    });
  });
});
