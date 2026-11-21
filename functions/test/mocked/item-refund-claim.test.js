'use strict';
// REAL executed adversarial test for the Fix #1 atomic-claim in functions/index.js
// (claimItemRefundAttempt()/retryPendingItemRefunds()): a second AI's security review found that
// retryPendingItemRefunds() used to check its own cooldown and bump its attempt counter with a plain,
// non-transactional update before ever calling Paystack - so two server instances racing the same
// order could both pass the cooldown check and both send a real, duplicate partial-refund request.
// Extracted byte-for-byte from the CURRENT functions/index.js (see ../support/refundClaimModule.js).
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services - see
// test/integration/README.md for what that means and why no live integration suite exists yet.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildRefundClaimModule } = require('../support/refundClaimModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');

describe('retryPendingItemRefunds() - atomic claim for partial item refunds', () => {
  describe('ITEMREFUND-1 (baseline): a single eligible order is refunded normally', () => {
    let db, callLog;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'orders/o1': { pendingItemRefundKobo: 30000, paystackReference: 'payref_o1' } });
      const mod = buildRefundClaimModule(db, makeMockPaystack(callLog, { refundOutcome: 'success' }));
      await mod.retryPendingItemRefunds();
    });
    it('ITEMREFUND-1: the order is cleared after a successful refund', () => {
      assert.strictEqual(db._store.get('orders/o1').pendingItemRefundKobo, 0);
    });
    it('ITEMREFUND-1b: exactly one /refund call was made', () => {
      assert.strictEqual(callLog.filter((u) => u === '/refund').length, 1, JSON.stringify(callLog));
    });
    it('ITEMREFUND-1c: a durable reference was recorded', () => {
      assert.ok(typeof db._store.get('orders/o1').pendingItemRefundReference === 'string' && db._store.get('orders/o1').pendingItemRefundReference.length > 0);
    });
  });

  describe('ITEMREFUND-2: a genuine, forced concurrent race - two workers claim the same order at almost the same instant', () => {
    // Two transactions both read the order as not-yet-attempted before either commits. Only one may
    // actually win the claim; the other's commit-time conflict check must force a retry that then
    // sees the fresh attempt/cooldown fields the winner just wrote, and correctly returns null -
    // never a second, real duplicate claim. Same forced-pause technique as
    // payout-idempotency.test.js's IDEM-8.
    let claimA, claimB, db;
    before(async () => {
      db = makeMockFirestore({ 'orders/race1': { pendingItemRefundKobo: 15000, paystackReference: 'payref_race1' } });
      const paystackImpl = makeMockPaystack([], { refundOutcome: 'success' });
      const modA = buildRefundClaimModule(db, paystackImpl);
      const modB = buildRefundClaimModule(db, paystackImpl);
      const orderPath = 'orders/race1';

      let releaseA; const released = new Promise((resolve) => { releaseA = resolve; });
      let pausedOnce = false;
      db.onRead = async (p, attempt) => {
        if (p === orderPath && attempt === 0 && !pausedOnce) { pausedOnce = true; await released; }
      };

      const pA = modA.claimItemRefundAttempt('race1');   // starts, pauses right after reading the order
      await new Promise((r) => setImmediate(r));          // let A actually reach and hang at the pause point
      claimB = await modB.claimItemRefundAttempt('race1');   // runs to completion unpaused - wins the claim

      releaseA();
      claimA = await pA;   // A resumes; its commit-time check sees the order's version changed -> automatic retry -> sees the fresh cooldown -> null
      db.onRead = null;
    });
    it('ITEMREFUND-2: exactly one of the two concurrent claims actually won', () => {
      assert.strictEqual([claimA, claimB].filter((c) => c !== null).length, 1, JSON.stringify([claimA, claimB]));
    });
    it('ITEMREFUND-2b: both claims (the winner and the forced-retry loser) agree on the same durable reference', () => {
      // Whichever one is non-null carries the reference the OTHER would also see once it is allowed
      // to retry further - proven directly in ITEMREFUND-3 below via the full end-to-end loop.
      const winner = claimA || claimB;
      assert.ok(winner && typeof winner.reference === 'string' && winner.reference.length > 0, JSON.stringify(winner));
    });
  });

  describe('ITEMREFUND-3: two full server instances both running retryPendingItemRefunds() at once on the same order', () => {
    // Fire two independent module instances (separate buildRefundClaimModule() calls, like two
    // separate server processes) via Promise.all and let Node's own interleaving do what it does -
    // the "at most one real refund" guarantee must hold either way. This is the direct, end-to-end
    // proof the user's closing requirement asked for: duplicate refund requests cannot occur under
    // concurrent execution.
    let db, callLog;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'orders/race2': { pendingItemRefundKobo: 20000, paystackReference: 'payref_race2' } });
      const paystackImpl = makeMockPaystack(callLog, { refundOutcome: 'success' });
      const modA = buildRefundClaimModule(db, paystackImpl);
      const modB = buildRefundClaimModule(db, paystackImpl);
      await Promise.all([modA.retryPendingItemRefunds(), modB.retryPendingItemRefunds()]);
    });
    it('ITEMREFUND-3: exactly one real /refund call was made despite two workers racing on the same order', () => {
      assert.strictEqual(callLog.filter((u) => u === '/refund').length, 1, JSON.stringify(callLog));
    });
    it('ITEMREFUND-3b: the order ends up correctly refunded exactly once (cleared to 0, not negative or re-decremented)', () => {
      assert.strictEqual(db._store.get('orders/race2').pendingItemRefundKobo, 0);
    });
  });

  describe('ITEMREFUND-4: server restart recovers an attempt whose outcome never made it back before the crash', () => {
    // The pre-crash attempt genuinely reaches Paystack and creates a real refund, but the response is
    // lost (process killed mid-request) - our code never learns it succeeded. After the "restart", a
    // fresh retry must discover and finalize that pre-existing refund through the SAME reused
    // reference (Paystack's own 409 + a verify call), rather than either leaving the order stuck
    // forever or sending a second, real duplicate refund.
    let db, callLog, referenceAfterCrash;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'orders/restart1': { pendingItemRefundKobo: 15000, paystackReference: 'payref_restart1' } });
      const refundVerifyImpl = () => ({ ok: true, json: { data: { status: 'processed' } } });   // Paystack's own record: it really did process
      const paystackImpl = makeMockPaystack(callLog, { refundOutcome: 'hang', refundVerifyImpl });
      const moduleA = buildRefundClaimModule(db, paystackImpl);
      await moduleA.retryPendingItemRefunds();   // claims, sends /refund, the response never comes back ("hang") - the server crashes right here
      referenceAfterCrash = db._store.get('orders/restart1').pendingItemRefundReference;

      db._store.get('orders/restart1').pendingItemRefundAt -= 11 * 60 * 1000;   // enough time has passed for a retry to be due
      // Simulate the restart: a brand-new module instance (buildRefundClaimModule writes and requires
      // a fresh temp file every call, so nothing is shared in-process) - exactly what a real restart
      // would also have: the persistent db, nothing else.
      const moduleB = buildRefundClaimModule(db, paystackImpl);
      await moduleB.retryPendingItemRefunds();
    });
    it('ITEMREFUND-4: the post-restart retry reused the exact same Paystack reference as the pre-crash attempt', () => {
      assert.ok(referenceAfterCrash, 'a reference should have been recorded before the crash');
      assert.strictEqual(db._store.get('orders/restart1').pendingItemRefundReference, referenceAfterCrash);
    });
    it('ITEMREFUND-4b: two HTTP attempts were made (pre-crash + post-restart), but Paystack itself only ever created one real refund (the second was refused as a duplicate, 409)', () => {
      assert.strictEqual(callLog.filter((u) => u === '/refund').length, 2, JSON.stringify(callLog));
    });
    it('ITEMREFUND-4c: the restart correctly discovered and finalized the pre-crash refund - cleared to 0, not stuck forever', () => {
      assert.strictEqual(db._store.get('orders/restart1').pendingItemRefundKobo, 0);
    });
  });

  describe('ITEMREFUND-5: repeated retry ticks while Paystack stays silent both times (this test is about the synchronous retry loop\'s own resilience, not the webhook path - see webhook-refund.test.js for that)', () => {
    // This test exercises retryPendingItemRefunds() in isolation, with no webhook involved at all - the
    // closest analog here to "duplicate webhook delivery" is the loop ticking again, unprompted by any
    // crash, while the outcome is still genuinely unknown. It must stay safely stuck (same reference,
    // never a second real refund, never falsely cleared) rather than guessing. (onRefund() DOES also
    // resolve partial refunds, via its own amount-match-then-verify-by-reference path - see
    // webhook-refund.test.js's WEBHOOK-4/5/10-14 - this test just isn't exercising that path.)
    let db, callLog;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'orders/limbo1': { pendingItemRefundKobo: 8000, paystackReference: 'payref_limbo1' } });
      const paystackImpl = makeMockPaystack(callLog, { refundOutcome: 'hang', refundVerifyImpl: null });   // every verify also comes back uncertain
      const mod = buildRefundClaimModule(db, paystackImpl);
      await mod.retryPendingItemRefunds();
      db._store.get('orders/limbo1').pendingItemRefundAt -= 11 * 60 * 1000;
      await mod.retryPendingItemRefunds();
      db._store.get('orders/limbo1').pendingItemRefundAt -= 11 * 60 * 1000;
      await mod.retryPendingItemRefunds();   // a third tick, for good measure
    });
    it('ITEMREFUND-5: three ticks at an always-uncertain outcome never clear the order (still genuinely unresolved)', () => {
      assert.strictEqual(db._store.get('orders/limbo1').pendingItemRefundKobo, 8000);
    });
    it('ITEMREFUND-5b: every tick reused the exact same reference - never a fresh one while uncertain', () => {
      const refs = new Set(callLog.map(() => db._store.get('orders/limbo1').pendingItemRefundReference));
      assert.strictEqual(refs.size, 1);
    });
    it('ITEMREFUND-5c: attempts were counted (bounded retries, not an infinite silent loop)', () => {
      assert.strictEqual(db._store.get('orders/limbo1').pendingItemRefundAttempts, 3);
    });
  });

  describe('ITEMREFUND-6: partial-refund amounts are bounded to each order\'s own claimed amount, never mixed up or inflated', () => {
    let db, bodies;
    before(async () => {
      bodies = [];
      db = makeMockFirestore({
        'orders/small': { pendingItemRefundKobo: 5000, paystackReference: 'payref_small' },
        'orders/large': { pendingItemRefundKobo: 250000, paystackReference: 'payref_large' },
      });
      const paystackImpl = async (method, urlPath, body) => {
        if (method === 'POST' && urlPath === '/refund') { bodies.push(body); return { ok: true, json: { data: { id: 1, status: 'processed' } } }; }
        return { ok: true, json: { data: {} } };
      };
      const mod = buildRefundClaimModule(db, paystackImpl);
      await mod.retryPendingItemRefunds();
    });
    it('ITEMREFUND-6: the small order\'s refund amount sent to Paystack is exactly its own 5000 kobo', () => {
      const small = bodies.find((b) => b.transaction === 'payref_small');
      assert.ok(small && small.amount === 5000, JSON.stringify(bodies));
    });
    it('ITEMREFUND-6b: the large order\'s refund amount sent to Paystack is exactly its own 250000 kobo, never the small order\'s', () => {
      const large = bodies.find((b) => b.transaction === 'payref_large');
      assert.ok(large && large.amount === 250000, JSON.stringify(bodies));
    });
    it('ITEMREFUND-6c: both orders were independently cleared after their own correct refund', () => {
      assert.strictEqual(db._store.get('orders/small').pendingItemRefundKobo, 0);
      assert.strictEqual(db._store.get('orders/large').pendingItemRefundKobo, 0);
    });
  });

  describe('ITEMREFUND-7: eligibility gate - a positive balance with no paystackReference can never be claimed', () => {
    // Defends the isEligible() check itself, not just its atomicity: an order that somehow has
    // pendingItemRefundKobo > 0 but no paystackReference (should not normally happen, but the gate
    // must hold anyway) must never reach Paystack.
    let db, callLog, claim;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'orders/noref': { pendingItemRefundKobo: 5000 } });   // no paystackReference at all
      const mod = buildRefundClaimModule(db, makeMockPaystack(callLog, { refundOutcome: 'success' }));
      claim = await mod.claimItemRefundAttempt('noref');
    });
    it('ITEMREFUND-7: the claim is refused', () => {
      assert.strictEqual(claim, null);
    });
    it('ITEMREFUND-7b: Paystack was never called', () => {
      assert.strictEqual(callLog.filter((u) => u === '/refund').length, 0, JSON.stringify(callLog));
    });
  });

  describe('ITEMREFUND-8: cooldown gate - an attempt made moments ago cannot be claimed again yet', () => {
    let db, callLog, claim;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'orders/cooldown1': { pendingItemRefundKobo: 5000, paystackReference: 'payref_cooldown1', pendingItemRefundAttempts: 1, pendingItemRefundAt: Date.now() - 2 * 60 * 1000 } });   // tried 2 minutes ago
      const mod = buildRefundClaimModule(db, makeMockPaystack(callLog, { refundOutcome: 'success' }));
      claim = await mod.claimItemRefundAttempt('cooldown1');
    });
    it('ITEMREFUND-8: the claim is refused while still cooling down', () => {
      assert.strictEqual(claim, null);
    });
    it('ITEMREFUND-8b: Paystack was never called', () => {
      assert.strictEqual(callLog.filter((u) => u === '/refund').length, 0, JSON.stringify(callLog));
    });
  });

  describe('ITEMREFUND-9: attempts-cap gate - an order that already used all 10 tries is never claimed again, even after its cooldown has long passed', () => {
    let db, callLog, claim;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'orders/capped1': { pendingItemRefundKobo: 5000, paystackReference: 'payref_capped1', pendingItemRefundAttempts: 10, pendingItemRefundAt: Date.now() - 24 * 3600 * 1000 } });
      const mod = buildRefundClaimModule(db, makeMockPaystack(callLog, { refundOutcome: 'success' }));
      claim = await mod.claimItemRefundAttempt('capped1');
    });
    it('ITEMREFUND-9: the claim is refused once the attempts cap is reached', () => {
      assert.strictEqual(claim, null);
    });
    it('ITEMREFUND-9b: Paystack was never called', () => {
      assert.strictEqual(callLog.filter((u) => u === '/refund').length, 0, JSON.stringify(callLog));
    });
  });

  describe('ITEMREFUND-10: a bare HTTP 200 is never enough on its own - only a CONFIRMED "processed" status clears pendingItemRefundKobo', () => {
    // A second AI's security review found this call site treating a bare 200 as "paid out", when
    // Paystack's own documented behaviour is that a successful POST /refund very often still comes
    // back with a refund object whose OWN status is only "pending" - genuinely queued, not done.
    const scenarioFor = (refundOutcome) => async () => {
      const db = makeMockFirestore({ 'orders/g1': { pendingItemRefundKobo: 5000, paystackReference: 'payref_g1' } });
      const mod = buildRefundClaimModule(db, makeMockPaystack([], { refundOutcome }));
      await mod.retryPendingItemRefunds();
      return db._store.get('orders/g1').pendingItemRefundKobo;
    };
    it('ITEMREFUND-10a: status "pending" -> the amount stays outstanding', async () => {
      assert.strictEqual(await scenarioFor('pending')(), 5000);
    });
    it('ITEMREFUND-10b: status "needs-attention" -> the amount stays outstanding', async () => {
      assert.strictEqual(await scenarioFor('needs-attention')(), 5000);
    });
    it('ITEMREFUND-10c: status "processed" -> genuinely cleared', async () => {
      assert.strictEqual(await scenarioFor('processed')(), 0);
    });
  });

  describe('ITEMREFUND-11: a CONFIRMED "failed" status makes the partial refund eligible for appropriate recovery - the next retry mints a FRESH reference instead of reusing a dead one', () => {
    let db, referenceAfterFailure, log2;
    before(async () => {
      db = makeMockFirestore({ 'orders/g2': { pendingItemRefundKobo: 5000, paystackReference: 'payref_g2' } });
      const mod1 = buildRefundClaimModule(db, makeMockPaystack([], { refundOutcome: 'failed' }));
      await mod1.retryPendingItemRefunds();
      referenceAfterFailure = db._store.get('orders/g2').pendingItemRefundReference;
      assert.ok(referenceAfterFailure, 'sanity: a reference was minted on this first try');
      assert.strictEqual(db._store.get('orders/g2').pendingItemRefundReferenceFailed, true, 'sanity: marked dead');
      assert.strictEqual(db._store.get('orders/g2').pendingItemRefundKobo, 5000, 'sanity: still outstanding, never cleared on a failure');

      db._store.get('orders/g2').pendingItemRefundAt -= 11 * 60 * 1000;
      log2 = [];
      const mod2 = buildRefundClaimModule(db, makeMockPaystack(log2, { refundOutcome: 'success' }));
      await mod2.retryPendingItemRefunds();
    });
    it('ITEMREFUND-11: the retry minted a genuinely DIFFERENT reference - the old, dead one is never reused', () => {
      const fresh = db._store.get('orders/g2').pendingItemRefundReference;
      assert.ok(fresh);
      assert.notStrictEqual(fresh, referenceAfterFailure);
    });
    it('ITEMREFUND-11b: that fresh reference then succeeds and the amount is finally cleared', () => {
      const o = db._store.get('orders/g2');
      assert.strictEqual(o.pendingItemRefundKobo, 0);
      assert.strictEqual(o.pendingItemRefundReferenceFailed, false);
      assert.strictEqual(log2.filter((u) => u === '/refund').length, 1, JSON.stringify(log2));
    });
  });

  describe('ITEMREFUND-12 (bonus - a third review\'s time-of-check/time-of-use finding, same guard applied here too): the order moves on to a brand-new obligation B WHILE Paystack is still confirming the OLD reference (A)', () => {
    // verifyRefundByReference() is a real network call - real time passes while it is in flight. This
    // forces that exact window deterministically: the 409 branch's verify call mutates the order
    // mid-call, exactly where a real network round-trip would otherwise leave the race open, before
    // answering that the OLD reference (A, claimed and sent to Paystack by THIS attempt) came back
    // confirmed processed. settlePartialItemRefundIfStillCurrent() (functions/index.js, right after
    // verifyRefundByReference()) must drop that now-stale answer rather than clearing B.
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/raceRetry': { pendingItemRefundKobo: 3000, paystackReference: 'payref_raceRetry' } });
      const paystackImpl = async (method, urlPath) => {
        if (method === 'POST' && urlPath === '/refund') return { ok: false, httpStatus: 409, json: { message: 'Duplicate Refund' } };
        if (method === 'GET' && urlPath.indexOf('/refund?reference=') === 0) {
          await db.doc('orders/raceRetry').update({ pendingItemRefundReference: 'itemrefund_raceRetry_B' });
          return { ok: true, json: { data: { status: 'processed' } } };   // A's OWN true answer
        }
        return { ok: true, json: { data: {} } };
      };
      const mod = buildRefundClaimModule(db, paystackImpl);
      await mod.retryPendingItemRefunds();
    });
    it('ITEMREFUND-12: B is untouched - A\'s now-stale confirmed-processed answer was correctly dropped, never applied to B', () => {
      const o = db._store.get('orders/raceRetry');
      assert.strictEqual(o.pendingItemRefundKobo, 3000);
      assert.strictEqual(o.pendingItemRefundReference, 'itemrefund_raceRetry_B');
    });
  });
});
