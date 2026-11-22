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
// (3) A SECOND review then found that amount-match alone is still not safe: an OLDER, already-resolved
// partial refund's stale/duplicate webhook can share the exact same amount as a BRAND NEW partial
// refund created afterwards on the same order (item-refund amounts are often round numbers), and the
// event's own data never says which obligation it is really about. onRefund() now treats the amount
// match only as a trigger and reconciles by asking Paystack directly what the order's CURRENTLY
// persisted reference (pendingItemRefundReference) has actually done - never trusting data.amount or
// the event type (`success`) to settle anything by themselves. WEBHOOK-4/5 below now supply a mock
// paystack so that real verify call has something to answer; WEBHOOK-10 through WEBHOOK-14 are the
// regression tests for this second fix specifically (stale-same-amount-different-obligation safety).
// (4) A THIRD review then caught a time-of-check/time-of-use race IN that fix itself: the verify call
// is a real network round-trip, so by the time it returns and onRefund() is ready to write its answer,
// the order could already have moved on to a brand-new obligation. settlePartialItemRefundIfStillCurrent()
// (functions/index.js, right after verifyRefundByReference()) re-reads the order in a transaction and
// writes only if the reference AND amount it just verified are still exactly what the order is tracking
// right now. WEBHOOK-15 through WEBHOOK-17 force this race deterministically (mutating the order from
// inside the mock Paystack call itself, exactly where the real network call would otherwise be in flight).
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildWebhookRefundModule } = require('../support/webhookRefundModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');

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
      // The webhook's amount match is now only a TRIGGER - the actual clearing decision comes from
      // verifyRefundByReference() asking Paystack about this order's OWN persisted reference, so the
      // mock must confirm THAT reference (itemrefund_p1_abc) as genuinely processed.
      const mod = buildWebhookRefundModule(db, makeMockPaystack([], { refundVerifyImpl: () => ({ ok: true, json: { data: { status: 'processed' } } }) }));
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
      // Confirm THIS order's own persisted reference (itemrefund_p2_abc) as genuinely failed - the
      // webhook's `success=false` flag is no longer trusted by itself to mark anything dead.
      const mod = buildWebhookRefundModule(db, makeMockPaystack([], { refundVerifyImpl: () => ({ ok: true, json: { data: { status: 'failed' } } }) }));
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

  // WEBHOOK-10 through WEBHOOK-14: a second security review found that matching a partial-refund
  // webhook by amount alone (WEBHOOK-4/5 above) is still not safe - an OLDER, already-resolved partial
  // refund (call it A) can leave a stale or duplicate webhook in flight, and a BRAND NEW partial refund
  // (B) created afterwards on the SAME order can easily have the exact same amount (item-refund amounts
  // are often round numbers). The event's own data never says which obligation it is really about, so
  // onRefund() no longer trusts data.amount or the event type (`success`) to settle anything for the
  // partial branch - it only uses the amount match as a trigger, then asks Paystack directly what the
  // order's CURRENTLY persisted reference (pendingItemRefundReference, i.e. B's) has actually done.
  const staleOrder = (ref) => ({ escrowStatus: 'LOCKED', status: 'ACCEPTED', pendingItemRefundKobo: 3000, pendingItemRefundReference: ref });

  describe('WEBHOOK-10 (stale-same-amount safety, required test 1): a delayed "processed" webhook that merely matches B\'s CURRENT amount must not clear it while B\'s OWN reference is still only pending', () => {
    let db, log;
    before(async () => {
      db = makeMockFirestore({ 'orders/stale1': staleOrder('itemrefund_stale1_B') });
      log = [];
      const mod = buildWebhookRefundModule(db, makeMockPaystack(log, { refundVerifyImpl: () => ({ ok: true, json: { data: { status: 'pending' } } }) }));
      await mod.onRefund({ transaction_reference: 'stale1', amount: 3000 }, true);   // A's stale refund.processed webhook, amount coincides with B
    });
    it('WEBHOOK-10: B stays outstanding - never cleared merely because the webhook amount matched', () => {
      assert.strictEqual(db._store.get('orders/stale1').pendingItemRefundKobo, 3000);
    });
    it('WEBHOOK-10b: the verify call went to B\'s OWN persisted reference, never A\'s', () => {
      assert.ok(log.some((u) => u.includes('itemrefund_stale1_B')), JSON.stringify(log));
    });
  });

  describe('WEBHOOK-11 (required test 2): a delayed "failed" webhook that merely matches B\'s CURRENT amount must not mark B\'s reference dead while B\'s OWN reference is still only pending', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/stale2': staleOrder('itemrefund_stale2_B') });
      const mod = buildWebhookRefundModule(db, makeMockPaystack([], { refundVerifyImpl: () => ({ ok: true, json: { data: { status: 'pending' } } }) }));
      await mod.onRefund({ transaction_reference: 'stale2', amount: 3000 }, false);   // A's stale refund.failed webhook, amount coincides with B
    });
    it('WEBHOOK-11: B\'s own reference is NOT marked dead - a stale failure signal is never enough by itself', () => {
      assert.ok(!db._store.get('orders/stale2').pendingItemRefundReferenceFailed, JSON.stringify(db._store.get('orders/stale2')));
    });
    it('WEBHOOK-11b: and the amount stays outstanding too - nothing about B was settled either way', () => {
      assert.strictEqual(db._store.get('orders/stale2').pendingItemRefundKobo, 3000);
    });
  });

  describe('WEBHOOK-12 (required test 3): B is cleared once, and only once, ITS OWN reference is independently verified as processed - regardless of which event type triggered the check', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/stale3': staleOrder('itemrefund_stale3_B') });
      const mod = buildWebhookRefundModule(db, makeMockPaystack([], { refundVerifyImpl: () => ({ ok: true, json: { data: { status: 'processed' } } }) }));
      // Deliberately the OPPOSITE event type (refund.failed / success=false) - proves the event's own
      // flag never settles this; only the verify call's answer about B's OWN reference does.
      await mod.onRefund({ transaction_reference: 'stale3', amount: 3000 }, false);
    });
    it('WEBHOOK-12: B is genuinely cleared because ITS OWN reference came back confirmed processed', () => {
      const o = db._store.get('orders/stale3');
      assert.strictEqual(o.pendingItemRefundKobo, 0);
      assert.strictEqual(o.pendingItemRefundReferenceFailed, false);
    });
  });

  describe('WEBHOOK-13 (required test 4): duplicate stale webhook deliveries never accumulate any effect on B - each is independently reconciled against the same ground truth', () => {
    let db, log;
    before(async () => {
      db = makeMockFirestore({ 'orders/stale4': staleOrder('itemrefund_stale4_B') });
      log = [];
      const mod = buildWebhookRefundModule(db, makeMockPaystack(log, { refundVerifyImpl: () => ({ ok: true, json: { data: { status: 'pending' } } }) }));
      await mod.onRefund({ transaction_reference: 'stale4', amount: 3000 }, true);
      await mod.onRefund({ transaction_reference: 'stale4', amount: 3000 }, true);    // Paystack redelivers
      await mod.onRefund({ transaction_reference: 'stale4', amount: 3000 }, false);   // and again, a different event type entirely
    });
    it('WEBHOOK-13: three duplicate/stale deliveries later, B is still exactly as outstanding as before any of them', () => {
      const o = db._store.get('orders/stale4');
      assert.strictEqual(o.pendingItemRefundKobo, 3000);
      assert.ok(!o.pendingItemRefundReferenceFailed, JSON.stringify(o));
    });
    it('WEBHOOK-13b: each delivery independently re-verified the SAME reference - three checks, never trusting an earlier one', () => {
      assert.strictEqual(log.filter((u) => u.includes('itemrefund_stale4_B')).length, 3, JSON.stringify(log));
    });
  });

  describe('WEBHOOK-14 (required test 5): an UNKNOWN/uncertain Paystack verification result leaves B exactly as pending - never guessed either way', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/stale5': staleOrder('itemrefund_stale5_B') });
      // No refundVerifyImpl supplied - makeMockPaystack's own documented default for GET
      // /refund?reference=... is a network error ("uncertain"), exactly like Paystack being
      // unreachable or returning something verifyRefundByReference() cannot parse.
      const mod = buildWebhookRefundModule(db, makeMockPaystack([]));
      await mod.onRefund({ transaction_reference: 'stale5', amount: 3000 }, true);
    });
    it('WEBHOOK-14: B is left exactly as it was - an uncertain verification is never treated as either answer', () => {
      const o = db._store.get('orders/stale5');
      assert.strictEqual(o.pendingItemRefundKobo, 3000);
      assert.ok(!o.pendingItemRefundReferenceFailed, JSON.stringify(o));
    });
  });

  // WEBHOOK-15 through WEBHOOK-17: a THIRD review caught a genuine time-of-check/time-of-use race in
  // the WEBHOOK-10..14 fix itself. verifyRefundByReference() is a real network call; real time passes
  // while it is in flight. If, during exactly that window, the order is resolved and replaced by a
  // brand-new obligation (B) - same amount as the old one (A), under a fresh reference - then A's
  // answer (which really is true, about A) must never be allowed to settle B, which Paystack was never
  // asked about at all. These tests force that interleaving deterministically: the mock Paystack
  // function itself mutates the order mid-call, at exactly the point a real network round-trip would
  // otherwise leave the race window open.
  describe('onRefund() time-of-check/time-of-use race (a third review): the order moves on to a brand-new obligation B WHILE Paystack is still being asked about the OLD one (A)', () => {
    const raceOrder = (ref) => ({ escrowStatus: 'LOCKED', status: 'ACCEPTED', pendingItemRefundKobo: 3000, pendingItemRefundReference: ref });

    describe('WEBHOOK-15 (required race test 1): A verifies as "processed" after the order already moved on to B - B must remain pending, never cleared', () => {
      let db;
      before(async () => {
        db = makeMockFirestore({ 'orders/race1': raceOrder('itemrefund_race1_A') });
        const paystackImpl = async (method, urlPath) => {
          if (method === 'GET' && urlPath.indexOf('/refund?reference=') === 0) {
            // The race: BEFORE this verify call returns, some other process (another accept-route
            // call, or retryPendingItemRefunds()) resolves A and replaces it with a brand-new
            // obligation B - same amount, a completely different reference.
            await db.doc('orders/race1').update({ pendingItemRefundReference: 'itemrefund_race1_B' });
            return { ok: true, json: { data: { status: 'processed' } } };   // A's OWN true answer
          }
          return { ok: true, json: { data: {} } };
        };
        const mod = buildWebhookRefundModule(db, paystackImpl);
        await mod.onRefund({ transaction_reference: 'race1', amount: 3000 }, true);
      });
      it('WEBHOOK-15: pendingItemRefundKobo is untouched - B is still exactly as outstanding as before A\'s (now-stale) answer arrived', () => {
        assert.strictEqual(db._store.get('orders/race1').pendingItemRefundKobo, 3000);
      });
      it('WEBHOOK-15b: B\'s reference is still B\'s - A\'s confirmed-processed answer was correctly dropped, never applied to B', () => {
        const o = db._store.get('orders/race1');
        assert.strictEqual(o.pendingItemRefundReference, 'itemrefund_race1_B');
        assert.ok(!o.pendingItemRefundReferenceFailed, JSON.stringify(o));
      });
    });

    describe('WEBHOOK-16 (required race test 2): A verifies as "failed" after the order already moved on to B - B\'s reference must NOT be marked dead', () => {
      let db;
      before(async () => {
        db = makeMockFirestore({ 'orders/race2': raceOrder('itemrefund_race2_A') });
        const paystackImpl = async (method, urlPath) => {
          if (method === 'GET' && urlPath.indexOf('/refund?reference=') === 0) {
            await db.doc('orders/race2').update({ pendingItemRefundReference: 'itemrefund_race2_B' });
            return { ok: true, json: { data: { status: 'failed' } } };   // A's OWN true answer - confirmed dead
          }
          return { ok: true, json: { data: {} } };
        };
        const mod = buildWebhookRefundModule(db, paystackImpl);
        await mod.onRefund({ transaction_reference: 'race2', amount: 3000 }, false);
      });
      it('WEBHOOK-16: B\'s reference is NOT marked dead - A\'s confirmed failure was correctly dropped, never applied to B', () => {
        const o = db._store.get('orders/race2');
        assert.ok(!o.pendingItemRefundReferenceFailed, JSON.stringify(o));
        assert.strictEqual(o.pendingItemRefundReference, 'itemrefund_race2_B');
      });
      it('WEBHOOK-16b: and the amount stays outstanding too - nothing about B was settled either way', () => {
        assert.strictEqual(db._store.get('orders/race2').pendingItemRefundKobo, 3000);
      });
    });

    describe('WEBHOOK-17 (required race test 3): once B is independently verified as processed UNDER ITS OWN REFERENCE (no race this time), B may then genuinely be cleared', () => {
      let db;
      before(async () => {
        // B is already the CURRENT obligation here - no race in flight. This proves the guard only
        // ever blocks a STALE mismatch, never a genuine, up-to-date confirmation.
        db = makeMockFirestore({ 'orders/race3': raceOrder('itemrefund_race3_B') });
        const paystackImpl = async (method, urlPath) => {
          if (method === 'GET' && urlPath.indexOf('/refund?reference=') === 0) {
            assert.ok(urlPath.includes('itemrefund_race3_B'), urlPath);   // genuinely asking about B, not A
            return { ok: true, json: { data: { status: 'processed' } } };
          }
          return { ok: true, json: { data: {} } };
        };
        const mod = buildWebhookRefundModule(db, paystackImpl);
        await mod.onRefund({ transaction_reference: 'race3', amount: 3000 }, true);
      });
      it('WEBHOOK-17: B is genuinely cleared - the guard never blocks a confirmation that is actually still current', () => {
        const o = db._store.get('orders/race3');
        assert.strictEqual(o.pendingItemRefundKobo, 0);
        assert.strictEqual(o.pendingItemRefundReferenceFailed, false);
      });
    });
  });

  describe('LEDGER-GAP-1: refund completion now gets an immutable timeline entry too (initiation already had one; completion never did until a full financial-ledger audit found the gap)', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/ledgerGap1': fullOrder({ totalNgn: 15000, status: 'CANCELLED' }) });
      const mod = buildWebhookRefundModule(db);
      await mod.onRefund({ transaction_reference: 'ledgerGap1', amount: '15000' }, true);
    });
    it('LEDGER-GAP-1: exactly one timeline entry now exists, recording the completed refund', () => {
      const entries = [...db._store.entries()].filter(([k]) => k.startsWith('orders/ledgerGap1/timeline/'));
      assert.strictEqual(entries.length, 1, JSON.stringify(entries));
      assert.strictEqual(entries[0][1].escrowStatus, 'REFUNDED');
      assert.strictEqual(entries[0][1].status, 'CANCELLED');
      assert.ok(entries[0][1].description.includes('₦15,000'), entries[0][1].description);
    });
    it('LEDGER-GAP-1b: a failed (not yet refunded) attempt gets no completion entry - only a genuine completion does', async () => {
      const db2 = makeMockFirestore({ 'orders/ledgerGap1b': fullOrder({ totalNgn: 5000 }) });
      const mod2 = buildWebhookRefundModule(db2);
      await mod2.onRefund({ transaction_reference: 'ledgerGap1b', amount: '5000' }, false);
      const entries = [...db2._store.entries()].filter(([k]) => k.startsWith('orders/ledgerGap1b/timeline/'));
      assert.strictEqual(entries.length, 0, JSON.stringify(entries));
    });
  });

  describe('RACE-REFUND: refundOneOrder is now transactional - a stale refund.failed landing mid-flight cannot un-refund an order a concurrent refund.processed just settled', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/raceFull': fullOrder({ totalNgn: 15000 }) });
      const modA = buildWebhookRefundModule(db);   // the late, stale refund.failed - loses the race
      const modB = buildWebhookRefundModule(db);   // the fresh refund.processed - commits in between
      let armed = true;
      db.onRead = async (path) => {
        if (armed && path === 'orders/raceFull') {
          armed = false;   // fire exactly once - B's own read of the same path must pass straight through
          // B's WHOLE transaction - genuinely concurrent in reality - completes here, strictly between A's
          // read (A's snapshot value is already fixed) and A's own eventual commit attempt below.
          await modB.onRefund({ transaction_reference: 'raceFull', amount: '15000' }, true);
        }
      };
      // A: a late, stale refund.failed for the very same order reference (Paystack's real payload has no
      // way to say which refund ATTEMPT an event is about - see refundOneOrder()'s own comment).
      await modA.onRefund({ transaction_reference: 'raceFull', amount: '15000' }, false);
    });
    it('RACE-REFUND-1: the order stays REFUNDED - A was forced to retry against the new state and correctly no-opped instead of overwriting it', () => {
      assert.strictEqual(db._store.get('orders/raceFull').escrowStatus, 'REFUNDED');
    });
    it('RACE-REFUND-2: refundReferenceFailed was never set true by the stale loser', () => {
      assert.strictEqual(db._store.get('orders/raceFull').refundReferenceFailed, false);
    });
    it('RACE-REFUND-3: exactly one "Refund completed" timeline entry exists - B\'s genuine success, never duplicated by A\'s retried no-op', () => {
      const entries = [...db._store.entries()].filter(([k]) => k.startsWith('orders/raceFull/timeline/'));
      assert.strictEqual(entries.length, 1, JSON.stringify(entries));
      assert.strictEqual(entries[0][1].title, 'Refund completed');
    });
  });
});
