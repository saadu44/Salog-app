'use strict';
// A refund that Paystack has accepted and is still working on ("pending", "processing",
// "needs-attention") is the normal state of nearly every refund for days: Paystack's own account of
// its statuses says "processed" means the money has reached the customer. These tests are about what
// the server does with a refund in that state, for all three kinds of refund it makes:
//   - a payment that never became an order   (pending_checkouts, reconcileCheckouts)
//   - a whole order                          (orders, retryPendingRefunds / the admin's retry button)
//   - one removed item of an accepted order  (orders.pendingItemRefundKobo, retryPendingItemRefunds)
// and about the two things that used to go wrong around it: every look at such a refund was counted as
// a failed attempt, so after ten of them (about 100 minutes) it was abandoned; and each retry loop
// read only the first 20-30 documents, so anything past those was never reached.
//
// Real code from the CURRENT functions/index.js throughout (see ../support/). MOCKED: Firestore and
// Paystack are the stand-ins in ../support/, not live services - see test/integration/README.md.
const { describe, it, before, after, mock } = require('node:test');
const assert = require('node:assert/strict');
const { buildRefundClaimModule } = require('../support/refundClaimModule');
const { buildOrderRefundModule } = require('../support/orderRefundModule');
const { buildWebhookRefundModule } = require('../support/webhookRefundModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes } = require('../support/httpHarness');

const MINUTE = 60 * 1000;
// A Paystack stand-in that keeps every request (method, path, body), on top of the shared mock.
function recordingPaystack(options) {
  const calls = [];
  const base = makeMockPaystack([], options);
  const impl = async (method, urlPath, body) => { calls.push({ method, urlPath, body }); return base(method, urlPath, body); };
  return {
    impl, calls,
    posts: () => calls.filter((c) => c.method === 'POST' && c.urlPath === '/refund'),
    looks: () => calls.filter((c) => c.method === 'GET' && c.urlPath.indexOf('/refund?reference=') === 0),
  };
}
const verifyAs = (status) => () => ({ ok: true, json: { data: { status } } });
// Moves a document's clock fields back, as if that much time had passed since they were written.
const age = (db, path, fields, ms) => { const d = db._store.get(path); for (const f of fields) if (typeof d[f] === 'number') d[f] -= ms; };

const order = (over) => Object.assign({
  buyerId: 'buyer1', sellerId: 'seller1', productId: 'p1', productTitle: 'Blue kettle', quantity: 1,
  subtotalNgn: 5000, deliveryFeeNgn: 1000, escrowFeeNgn: 75, totalNgn: 6075,
  status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED', paystackReference: 'payref', createdAt: Date.now(), updatedAt: Date.now(),
}, over || {});

describe('Refunds Paystack is still working on', () => {
  // ------------------------------------------------------------------ payments that never became an order
  describe('FLIGHT-1: a payment being given back - looked at, not sent again, and never "given up" on', () => {
    let db, ps, mod;
    const path = 'pending_checkouts/ck1';
    before(async () => {
      db = makeMockFirestore({ [path]: { status: 'REFUND_NEEDED', createdAt: Date.now(), buyerId: 'buyer1', totalKobo: 50000, reason: 'out_of_stock' } });
      ps = recordingPaystack({ refundOutcome: 'pending', refundVerifyImpl: verifyAs('pending') });
      mod = buildRefundClaimModule(db, ps.impl);
      await mod.reconcileCheckouts();                       // sends the refund; Paystack: "pending"
    });
    it('FLIGHT-1: after the first run the refund is recorded as in Paystack\'s hands, and the buyer has been told', () => {
      const c = db._store.get(path);
      assert.strictEqual(c.status, 'REFUND_FAILED');
      assert.strictEqual(c.refundInFlight, true);
      assert.strictEqual(c.refundAttempts, 1);
      assert.strictEqual(mod.notifications.length, 1, JSON.stringify(mod.notifications));
    });
    it('FLIGHT-1b: a run eleven minutes later sends nothing and asks nothing - it is not due for a look yet', async () => {
      age(db, path, ['refundTriedAt', 'refundCheckedAt'], 11 * MINUTE);
      await mod.reconcileCheckouts();
      assert.strictEqual(ps.posts().length, 1, JSON.stringify(ps.calls));
      assert.strictEqual(ps.looks().length, 0, JSON.stringify(ps.calls));
    });
    it('FLIGHT-1c: twelve more runs, each half an hour on: twelve looks, still ONE request, still one attempt, never REFUND_GAVE_UP', async () => {
      for (let i = 0; i < 12; i++) {
        age(db, path, ['refundTriedAt', 'refundCheckedAt'], 31 * MINUTE);
        await mod.reconcileCheckouts();
      }
      const c = db._store.get(path);
      assert.strictEqual(ps.posts().length, 1, 'never sent a second time');
      assert.strictEqual(ps.looks().length, 12);
      assert.strictEqual(c.refundAttempts, 1, 'a look is not an attempt');
      assert.strictEqual(c.status, 'REFUND_FAILED');
      assert.strictEqual(c.refundInFlight, true);
    });
    it('FLIGHT-1d: the buyer was not sent anything more in all that time - above all not "needs a closer look"', () => {
      assert.strictEqual(mod.notifications.length, 1, JSON.stringify(mod.notifications));
    });
    it('FLIGHT-1e: when Paystack finally says "processed", the next look settles it REFUNDED', async () => {
      const done = recordingPaystack({ refundVerifyImpl: verifyAs('processed') });
      const mod2 = buildRefundClaimModule(db, done.impl);
      age(db, path, ['refundTriedAt', 'refundCheckedAt'], 4 * 60 * MINUTE);
      await mod2.reconcileCheckouts();
      const c = db._store.get(path);
      assert.strictEqual(c.status, 'REFUNDED');
      assert.strictEqual(c.refundInFlight, false);
      assert.strictEqual(done.posts().length, 0, 'settled by looking, not by sending');
      assert.strictEqual(mod2.notifications.length, 0, 'the buyer had already been told');
    });
  });

  describe('FLIGHT-2: Paystack says "needs-attention" (it needs the buyer\'s bank details) - flagged for the admin, still not given up on', () => {
    let db;
    before(async () => {
      db = makeMockFirestore({ 'pending_checkouts/ck2': { status: 'REFUND_NEEDED', createdAt: Date.now(), buyerId: 'buyer2', totalKobo: 10000 } });
      await buildRefundClaimModule(db, makeMockPaystack([], { refundOutcome: 'needs-attention' })).reconcileCheckouts();
    });
    it('FLIGHT-2: refundNeedsAttention is set, the refund stays in flight', () => {
      const c = db._store.get('pending_checkouts/ck2');
      assert.strictEqual(c.refundNeedsAttention, true);
      assert.strictEqual(c.refundInFlight, true);
      assert.strictEqual(c.status, 'REFUND_FAILED');
    });
  });

  describe('FLIGHT-3: a refund Paystack then reports as "failed" goes back to being sent, under a new reference', () => {
    let db, first, second, firstReference;
    const path = 'pending_checkouts/ck3';
    before(async () => {
      db = makeMockFirestore({ [path]: { status: 'REFUND_NEEDED', createdAt: Date.now(), buyerId: 'buyer3', totalKobo: 10000 } });
      first = recordingPaystack({ refundOutcome: 'pending', refundVerifyImpl: verifyAs('failed') });
      const mod = buildRefundClaimModule(db, first.impl);
      await mod.reconcileCheckouts();                       // accepted: pending
      firstReference = db._store.get(path).refundReference;
      age(db, path, ['refundTriedAt', 'refundCheckedAt'], 31 * MINUTE);
      await mod.reconcileCheckouts();                       // look: failed
      second = recordingPaystack({ refundOutcome: 'processed' });
      await buildRefundClaimModule(db, second.impl).reconcileCheckouts();   // sends again
    });
    it('FLIGHT-3: the failed reference was marked dead by the look', () => {
      assert.strictEqual(first.posts().length, 1);
      assert.strictEqual(first.looks().length, 1);
    });
    it('FLIGHT-3b: the next request went out under a DIFFERENT reference and completed', () => {
      assert.strictEqual(second.posts().length, 1);
      assert.notStrictEqual(second.posts()[0].body.reference, firstReference);
      assert.strictEqual(db._store.get(path).status, 'REFUNDED');
    });
  });

  describe('FLIGHT-4: thirty-five unpaid checkouts ahead of it no longer hide a payment that must be given back', () => {
    // Checkout ids begin with the time they were made, so the unpaid ones below sort BEFORE the refund.
    // The loop used to read one query for all three statuses with limit(30): the first thirty by id,
    // every time - the refund at position 36 was never reached while they were there.
    let db, ps;
    before(async () => {
      const docs = {};
      for (let i = 0; i < 35; i++) docs[`pending_checkouts/ORD-1000${String(i).padStart(2, '0')}`] = { status: 'INITIATED', createdAt: Date.now() - 30 * MINUTE };
      docs['pending_checkouts/ORD-200000'] = { status: 'REFUND_NEEDED', createdAt: Date.now(), buyerId: 'buyerX', totalKobo: 70000 };
      db = makeMockFirestore(docs);
      ps = recordingPaystack({ refundOutcome: 'pending' });
      await buildRefundClaimModule(db, ps.impl).reconcileCheckouts();
    });
    it('FLIGHT-4: the refund was asked for in that same run', () => {
      assert.strictEqual(ps.posts().length, 1, JSON.stringify(ps.calls.map((c) => c.urlPath)));
      assert.strictEqual(ps.posts()[0].body.transaction, 'ORD-200000');
      assert.strictEqual(db._store.get('pending_checkouts/ORD-200000').refundInFlight, true);
    });
    it('FLIGHT-4b: and it was asked for BEFORE any unpaid checkout was looked at', () => {
      const firstRefund = ps.calls.findIndex((c) => c.urlPath === '/refund');
      const firstVerify = ps.calls.findIndex((c) => c.urlPath.indexOf('/transaction/verify/') === 0);
      assert.ok(firstRefund !== -1 && firstVerify !== -1);
      assert.ok(firstRefund < firstVerify, `refund at ${firstRefund}, first unpaid check at ${firstVerify}`);
    });
    it('FLIGHT-4c: all thirty-five unpaid checkouts were still checked (none is hidden behind a limit either)', () => {
      assert.strictEqual(ps.calls.filter((c) => c.urlPath.indexOf('/transaction/verify/') === 0).length, 35);
    });
  });

  describe('FLIGHT-5: more than one page of unpaid checkouts (130) is read to the end', () => {
    let ps;
    before(async () => {
      const docs = {};
      for (let i = 0; i < 130; i++) docs[`pending_checkouts/ORD-${String(i).padStart(4, '0')}`] = { status: 'INITIATED', createdAt: Date.now() - 30 * MINUTE };
      ps = recordingPaystack({});
      await buildRefundClaimModule(makeMockFirestore(docs), ps.impl).reconcileCheckouts();
    });
    it('FLIGHT-5: every one of the 130 was checked, each exactly once', () => {
      const seen = ps.calls.filter((c) => c.urlPath.indexOf('/transaction/verify/') === 0).map((c) => c.urlPath);
      assert.strictEqual(seen.length, 130);
      assert.strictEqual(new Set(seen).size, 130);
    });
  });

  describe('FLIGHT-6: an unpaid checkout more than two hours old is not asked about on every run', () => {
    // The clock itself is moved here (node:test's own Date stand-in), because what is being tested is
    // how the loop behaves as real time passes between its runs.
    let db, ps, mod;
    const path = 'pending_checkouts/ORD-OLD';
    const start = Date.parse('2026-11-25T12:00:00Z');
    before(() => {
      mock.timers.enable({ apis: ['Date'], now: start });
      db = makeMockFirestore({ [path]: { status: 'INITIATED', createdAt: start - (5 * 60 + 20) * MINUTE } });   // 5h20m old
      ps = recordingPaystack({});
      mod = buildRefundClaimModule(db, ps.impl);
    });
    after(() => mock.timers.reset());
    const checks = () => ps.calls.filter((c) => c.urlPath === '/transaction/verify/ORD-OLD').length;
    it('FLIGHT-6: the first run on a freshly started server checks it', async () => {
      await mod.reconcileCheckouts();
      assert.strictEqual(checks(), 1);
    });
    it('FLIGHT-6b: runs ten and twenty minutes later do not (it is 5h30m, then 5h40m old - no new hour passed)', async () => {
      mock.timers.tick(10 * MINUTE); await mod.reconcileCheckouts();
      mock.timers.tick(10 * MINUTE); await mod.reconcileCheckouts();
      assert.strictEqual(checks(), 1);
    });
    it('FLIGHT-6c: the first run after it turns six hours old checks it again, and the next one does not', async () => {
      mock.timers.tick(30 * MINUTE); await mod.reconcileCheckouts();   // 6h10m old
      assert.strictEqual(checks(), 2);
      mock.timers.tick(10 * MINUTE); await mod.reconcileCheckouts();   // 6h20m old
      assert.strictEqual(checks(), 2);
    });
    it('FLIGHT-6d: a server that slept through several hours checks it once on waking, not once per hour missed', async () => {
      mock.timers.tick(5 * 60 * MINUTE); await mod.reconcileCheckouts();   // 11h20m old
      assert.strictEqual(checks(), 3);
    });
    it('FLIGHT-6e: still unpaid after 48 hours, it is marked EXPIRED on the check that follows', async () => {
      mock.timers.tick(37 * 60 * MINUTE); await mod.reconcileCheckouts();  // 48h20m old
      assert.strictEqual(checks(), 4);
      assert.strictEqual(db._store.get(path).status, 'EXPIRED');
    });
    it('FLIGHT-6f: one that is under two hours old is checked on every run, as before', async () => {
      const db2 = makeMockFirestore({ 'pending_checkouts/ORD-NEW': { status: 'INITIATED', createdAt: Date.now() - 40 * MINUTE } });
      const ps2 = recordingPaystack({});
      const mod2 = buildRefundClaimModule(db2, ps2.impl);
      await mod2.reconcileCheckouts();
      mock.timers.tick(10 * MINUTE); await mod2.reconcileCheckouts();
      mock.timers.tick(10 * MINUTE); await mod2.reconcileCheckouts();
      assert.strictEqual(ps2.calls.filter((c) => c.urlPath === '/transaction/verify/ORD-NEW').length, 3);
    });
  });

  // ------------------------------------------------------------------ the refund.* webhook, for such a payment
  describe('FLIGHT-7: the refund.processed webhook settles a payment that never became an order', () => {
    const run = async (start, verifyStatus) => {
      const db = makeMockFirestore({ 'pending_checkouts/ORD-W': Object.assign({ buyerId: 'buyerW', totalKobo: 90000, refundReference: 'ckoutrefund_ORD-W_aa', reason: 'out_of_stock' }, start) });
      const ps = recordingPaystack({ refundVerifyImpl: verifyStatus ? verifyAs(verifyStatus) : null });
      const mod = buildWebhookRefundModule(db, ps.impl);
      await mod.onRefund({ transaction_reference: 'ORD-W', amount: 90000 }, true);
      return { c: db._store.get('pending_checkouts/ORD-W'), ps, mod };
    };
    it('FLIGHT-7: in flight + Paystack confirms "processed" -> REFUNDED (it used to stay as it was for good)', async () => {
      const { c, ps } = await run({ status: 'REFUND_FAILED', refundInFlight: true, refundNotified: true }, 'processed');
      assert.strictEqual(c.status, 'REFUNDED');
      assert.strictEqual(ps.looks().length, 1);
      assert.strictEqual(ps.looks()[0].urlPath, '/refund?reference=ckoutrefund_ORD-W_aa');
    });
    it('FLIGHT-7b: a checkout the old loop had given up on is put right the same way', async () => {
      const { c } = await run({ status: 'REFUND_GAVE_UP', refundAttempts: 10 }, 'processed');
      assert.strictEqual(c.status, 'REFUNDED');
      assert.strictEqual(c.refundNeedsAttention, false);
    });
    it('FLIGHT-7c: the event alone is never believed - if Paystack says this reference is still "pending", nothing is called refunded', async () => {
      const { c } = await run({ status: 'REFUND_FAILED' }, 'pending');
      assert.strictEqual(c.status, 'REFUND_FAILED');
      assert.strictEqual(c.refundInFlight, true);
    });
    it('FLIGHT-7d: if Paystack cannot be asked right now, nothing is changed at all', async () => {
      const { c } = await run({ status: 'REFUND_FAILED', refundInFlight: true }, null);
      assert.strictEqual(c.status, 'REFUND_FAILED');
      assert.strictEqual(c.refundInFlight, true);
    });
    it('FLIGHT-7e: a buyer who had not been told yet is told now, once', async () => {
      const { mod } = await run({ status: 'REFUND_FAILED' }, 'processed');
      assert.strictEqual(mod.notifications.length, 1);
      assert.strictEqual(mod.notifications[0].uid, 'buyerW');
    });
    it('FLIGHT-7f: a checkout that was PROCESSED into an order long ago is never touched by a refund event', async () => {
      const { c, ps } = await run({ status: 'PROCESSED' }, 'processed');
      assert.strictEqual(c.status, 'PROCESSED');
      assert.strictEqual(ps.looks().length, 0);
    });
  });

  // ------------------------------------------------------------------ whole orders
  describe('FLIGHT-8: a cancelled order whose refund Paystack is working on', () => {
    let db, ps, mod;
    before(async () => {
      db = makeMockFirestore({ 'orders/o8': order() });
      ps = recordingPaystack({ refundOutcome: 'pending', refundVerifyImpl: verifyAs('pending') });
      mod = buildOrderRefundModule(db, ps.impl);
      await mod.cancelOrder('o8', 'buyer1');
    });
    it('FLIGHT-8: after the cancel it is REFUND_PENDING and marked as in Paystack\'s hands', () => {
      const o = db._store.get('orders/o8');
      assert.strictEqual(o.escrowStatus, 'REFUND_PENDING');
      assert.strictEqual(o.refundInFlight, true);
      assert.strictEqual(o.refundAttempts, 1);
    });
    it('FLIGHT-8b: fifteen automatic runs over the next hours: looks only, one request ever, attempts stay at 1', async () => {
      for (let i = 0; i < 15; i++) {
        age(db, 'orders/o8', ['updatedAt', 'refundCheckedAt'], 31 * MINUTE);
        await mod.retryPendingRefunds();
      }
      const o = db._store.get('orders/o8');
      assert.strictEqual(ps.posts().length, 1, JSON.stringify(ps.calls.map((c) => c.urlPath)));
      assert.strictEqual(ps.looks().length, 15);
      assert.strictEqual(o.refundAttempts, 1);
      assert.notStrictEqual(o.refundNeedsAttention, true);
    });
    it('FLIGHT-8c: looking does not move the order\'s own updatedAt (the app sorts and listens on it)', async () => {
      const beforeLook = db._store.get('orders/o8').updatedAt;
      age(db, 'orders/o8', ['refundCheckedAt'], 31 * MINUTE);
      db._store.get('orders/o8').updatedAt = beforeLook - 31 * MINUTE;
      await mod.retryPendingRefunds();
      assert.strictEqual(db._store.get('orders/o8').updatedAt, beforeLook - 31 * MINUTE);
    });
    it('FLIGHT-8d: when Paystack says "processed" a look settles it - with no webhook at all - and writes the "Refund completed" entry', async () => {
      const done = recordingPaystack({ refundVerifyImpl: verifyAs('processed') });
      age(db, 'orders/o8', ['updatedAt', 'refundCheckedAt'], 31 * MINUTE);
      await buildOrderRefundModule(db, done.impl).retryPendingRefunds();
      const o = db._store.get('orders/o8');
      assert.strictEqual(o.escrowStatus, 'REFUNDED');
      assert.strictEqual(o.refundInFlight, false);
      assert.strictEqual(done.posts().length, 0);
      const completed = [...db._store.entries()].filter(([k, v]) => k.startsWith('orders/o8/timeline/') && v.title === 'Refund completed');
      assert.strictEqual(completed.length, 1);
    });
  });

  describe('FLIGHT-9: twenty-five orders waiting on refunds no longer hide the twenty-sixth', () => {
    let db, ps;
    before(async () => {
      const docs = {};
      // 25 older orders, all in Paystack's hands and looked at a minute ago (nothing due).
      for (let i = 0; i < 25; i++) {
        docs[`orders/ORD-1000${String(i).padStart(2, '0')}`] = order({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', refundAttempts: 1,
          refundReference: `refund_a${i}`, refundInFlight: true, refundCheckedAt: Date.now() - MINUTE, updatedAt: Date.now() - 20 * MINUTE });
      }
      // A newer one whose first request never got through at all.
      docs['orders/ORD-200000'] = order({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', refundAttempts: 1,
        refundReference: 'refund_new', updatedAt: Date.now() - 20 * MINUTE, paystackReference: 'payref_new' });
      db = makeMockFirestore(docs);
      ps = recordingPaystack({ refundOutcome: 'pending' });
      await buildOrderRefundModule(db, ps.impl).retryPendingRefunds();
    });
    it('FLIGHT-9: its refund was sent in that same run (the loop used to stop at the first 20)', () => {
      assert.strictEqual(ps.posts().length, 1, JSON.stringify(ps.calls.map((c) => c.urlPath)));
      assert.strictEqual(ps.posts()[0].body.transaction, 'payref_new');
      assert.strictEqual(ps.posts()[0].body.reference, 'refund_new');
      assert.strictEqual(db._store.get('orders/ORD-200000').refundInFlight, true);
    });
  });

  describe('FLIGHT-10: a late answer can no longer undo a finished refund or land on a newer reference', () => {
    it('FLIGHT-10: "pending" arriving for an order the webhook has already settled leaves it REFUNDED', async () => {
      const db = makeMockFirestore({ 'orders/r1': order({ status: 'CANCELLED', escrowStatus: 'REFUNDED', refundReference: 'refund_r1' }) });
      const mod = buildOrderRefundModule(db, makeMockPaystack([], {}));
      const refunded = await mod.settleOrderRefund('r1', 'refund_r1', 'pending');
      assert.strictEqual(refunded, false);
      assert.strictEqual(db._store.get('orders/r1').escrowStatus, 'REFUNDED');
      assert.strictEqual(db._store.get('orders/r1').refundInFlight, undefined);
    });
    it('FLIGHT-10b: "failed" for an OLD reference does not mark the order\'s NEW reference dead', async () => {
      const db = makeMockFirestore({ 'orders/r2': order({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', refundReference: 'refund_new', refundReferenceFailed: false, refundInFlight: true }) });
      const mod = buildOrderRefundModule(db, makeMockPaystack([], {}));
      await mod.settleOrderRefund('r2', 'refund_old', 'failed');
      const o = db._store.get('orders/r2');
      assert.strictEqual(o.refundReferenceFailed, false);
      assert.strictEqual(o.refundInFlight, true);
    });
    it('FLIGHT-10c: no answer at all ("") changes neither flag', async () => {
      const db = makeMockFirestore({ 'orders/r3': order({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', refundReference: 'refund_r3', refundInFlight: true }) });
      await buildOrderRefundModule(db, makeMockPaystack([], {})).settleOrderRefund('r3', 'refund_r3', '');
      const o = db._store.get('orders/r3');
      assert.strictEqual(o.escrowStatus, 'REFUND_PENDING');
      assert.strictEqual(o.refundInFlight, true);
      assert.strictEqual(o.refundReferenceFailed, false);
    });
  });

  describe('FLIGHT-11: ten requests Paystack never accepted - the automatic loop stops and says so; the admin\'s button may still try', () => {
    let db, auto, admin, res;
    before(async () => {
      db = makeMockFirestore({ 'orders/c1': order({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', refundAttempts: 10, refundReference: 'refund_c1', updatedAt: Date.now() - 24 * 60 * MINUTE }) });
      auto = recordingPaystack({ refundOutcome: 'processed' });
      await buildOrderRefundModule(db, auto.impl).retryPendingRefunds();
    });
    it('FLIGHT-11: the automatic loop sends nothing more', () => {
      assert.strictEqual(auto.calls.length, 0, JSON.stringify(auto.calls));
      assert.strictEqual(db._store.get('orders/c1').escrowStatus, 'REFUND_PENDING');
    });
    it('FLIGHT-11b: and marks the order as needing a person, which is what the admin page counts', () => {
      assert.strictEqual(db._store.get('orders/c1').refundNeedsAttention, true);
    });
    it('FLIGHT-11c: the admin\'s "Retry pending refunds" button does try once more, and here it goes through', async () => {
      admin = recordingPaystack({ refundOutcome: 'processed' });
      res = makeRes();
      await buildOrderRefundModule(db, admin.impl).retryRefundsEndpoint(makeReq('admin1', {}), res);
      assert.strictEqual(admin.posts().length, 1);
      assert.strictEqual(admin.posts()[0].body.reference, 'refund_c1', 'the same reference, so Paystack cannot refund twice');
      assert.strictEqual(res._body.refunded, 1, JSON.stringify(res._body));
      const o = db._store.get('orders/c1');
      assert.strictEqual(o.escrowStatus, 'REFUNDED');
      assert.strictEqual(o.refundNeedsAttention, false);
    });
  });

  describe('FLIGHT-12: the admin\'s button also works through payments that never became an order, including ones given up on', () => {
    let db, ps, res;
    before(async () => {
      db = makeMockFirestore({
        // given up on by the old loop while its refund was in fact on its way; Paystack has since finished it
        'pending_checkouts/g1': { status: 'REFUND_GAVE_UP', refundAttempts: 10, refundReference: 'ckoutrefund_g1_aa', refundTriedAt: Date.now() - 3 * 24 * 60 * MINUTE, buyerId: 'buyerG', totalKobo: 40000 },
        // never successfully asked for at all
        'pending_checkouts/g2': { status: 'REFUND_FAILED', refundAttempts: 3, refundTriedAt: Date.now() - 60 * MINUTE, buyerId: 'buyerH', totalKobo: 20000 },
      });
      const seenReferences = new Set(['ckoutrefund_g1_aa']);   // Paystack already has g1's refund
      ps = recordingPaystack({ refundOutcome: 'pending', seenReferences, refundVerifyImpl: verifyAs('processed') });
      res = makeRes();
      await buildOrderRefundModule(db, ps.impl).retryRefundsEndpoint(makeReq('admin1', {}), res);
    });
    it('FLIGHT-12: the given-up one is found to be complete and becomes REFUNDED', () => {
      assert.strictEqual(db._store.get('pending_checkouts/g1').status, 'REFUNDED');
    });
    it('FLIGHT-12b: the other one is sent and is now in Paystack\'s hands', () => {
      const c = db._store.get('pending_checkouts/g2');
      assert.strictEqual(c.status, 'REFUND_FAILED');
      assert.strictEqual(c.refundInFlight, true);
    });
    it('FLIGHT-12c: the answer counts both', () => {
      assert.strictEqual(res._body.tried, 2, JSON.stringify(res._body));
      assert.strictEqual(res._body.refunded, 1, JSON.stringify(res._body));
      assert.strictEqual(res._body.waiting, 1, JSON.stringify(res._body));
    });
  });

  // ------------------------------------------------------------------ the refund.* webhook, for a whole order
  describe('FLIGHT-13: a refund event is no longer taken at its word for a whole order that has a reference of its own', () => {
    const run = async (success, verifyStatus, start) => {
      const db = makeMockFirestore({ 'orders/w1': order(Object.assign({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', refundReference: 'refund_w1', refundInFlight: true }, start || {})) });
      const ps = recordingPaystack({ refundVerifyImpl: verifyStatus ? verifyAs(verifyStatus) : null });
      await buildWebhookRefundModule(db, ps.impl).onRefund({ transaction_reference: 'w1', amount: 123 }, success);
      return db._store.get('orders/w1');
    };
    it('FLIGHT-13: "processed" event, but this order\'s own refund is still pending at Paystack (the event was about an earlier, partial one) -> stays REFUND_PENDING', async () => {
      const o = await run(true, 'pending');
      assert.strictEqual(o.escrowStatus, 'REFUND_PENDING');
      assert.strictEqual(o.refundInFlight, true);
    });
    it('FLIGHT-13b: "failed" event, but this order\'s own refund is in fact processed -> REFUNDED', async () => {
      assert.strictEqual((await run(false, 'processed')).escrowStatus, 'REFUNDED');
    });
    it('FLIGHT-13c: "processed" event and Paystack confirms it -> REFUNDED', async () => {
      assert.strictEqual((await run(true, 'processed')).escrowStatus, 'REFUNDED');
    });
    it('FLIGHT-13d: "failed" event and Paystack confirms it -> reference marked dead, no longer in flight', async () => {
      const o = await run(false, 'failed');
      assert.strictEqual(o.escrowStatus, 'REFUND_PENDING');
      assert.strictEqual(o.refundReferenceFailed, true);
      assert.strictEqual(o.refundInFlight, false);
    });
    it('FLIGHT-13e: Paystack cannot be asked right now -> the event\'s own word stands, exactly as before', async () => {
      assert.strictEqual((await run(true, null)).escrowStatus, 'REFUNDED');
    });
  });

  describe('FLIGHT-14: a removed item\'s refund and the whole order\'s refund of the SAME amount, both waiting', () => {
    // Two equal items; the seller removed one (its refund is still outstanding), then the rest was cancelled.
    let db;
    before(async () => {
      db = makeMockFirestore({ 'orders/s1': order({ status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', totalNgn: 3000,
        refundReference: 'refund_s1', refundInFlight: true, pendingItemRefundKobo: 300000, pendingItemRefundReference: 'itemrefund_s1' }) });
      const ps = recordingPaystack({ refundVerifyImpl: verifyAs('processed') });   // Paystack has finished both
      await buildWebhookRefundModule(db, ps.impl).onRefund({ transaction_reference: 's1', amount: 300000 }, true);
    });
    it('FLIGHT-14: one event is enough to settle both, each on Paystack\'s word about its own reference', () => {
      const o = db._store.get('orders/s1');
      assert.strictEqual(o.pendingItemRefundKobo, 0);
      assert.strictEqual(o.escrowStatus, 'REFUNDED');
    });
  });

  // ------------------------------------------------------------------ a removed item's refund
  describe('FLIGHT-15: a removed item\'s refund Paystack is working on', () => {
    let db, ps, mod;
    before(async () => {
      db = makeMockFirestore({ 'orders/i1': order({ status: 'ACCEPTED', pendingItemRefundKobo: 250000, pendingItemRefundAt: Date.now() - 20 * MINUTE, pendingItemRefundReference: 'itemrefund_i1' }) });
      ps = recordingPaystack({ refundOutcome: 'pending', refundVerifyImpl: verifyAs('pending') });
      mod = buildRefundClaimModule(db, ps.impl);
      await mod.retryPendingItemRefunds();
    });
    it('FLIGHT-15: sent once, for exactly the removed item\'s amount, and noted as in Paystack\'s hands', () => {
      assert.strictEqual(ps.posts().length, 1);
      assert.strictEqual(ps.posts()[0].body.amount, 250000);
      const o = db._store.get('orders/i1');
      assert.strictEqual(o.pendingItemRefundInFlight, true);
      assert.strictEqual(o.pendingItemRefundKobo, 250000, 'not cleared before it is really done');
    });
    it('FLIGHT-15b: twelve later runs only look; the attempt count stays at 1 and the order itself is untouched', async () => {
      for (let i = 0; i < 12; i++) {
        age(db, 'orders/i1', ['pendingItemRefundAt', 'pendingItemRefundCheckedAt'], 31 * MINUTE);
        await mod.retryPendingItemRefunds();
      }
      const o = db._store.get('orders/i1');
      assert.strictEqual(ps.posts().length, 1);
      assert.strictEqual(ps.looks().length, 12);
      assert.strictEqual(o.pendingItemRefundAttempts, 1);
      assert.strictEqual(o.status, 'ACCEPTED');
      assert.strictEqual(o.escrowStatus, 'LOCKED');
    });
    it('FLIGHT-15c: once Paystack says "processed" a look clears it', async () => {
      const done = recordingPaystack({ refundVerifyImpl: verifyAs('processed') });
      age(db, 'orders/i1', ['pendingItemRefundAt', 'pendingItemRefundCheckedAt'], 31 * MINUTE);
      await buildRefundClaimModule(db, done.impl).retryPendingItemRefunds();
      const o = db._store.get('orders/i1');
      assert.strictEqual(o.pendingItemRefundKobo, 0);
      assert.strictEqual(o.pendingItemRefundInFlight, false);
      assert.strictEqual(done.posts().length, 0);
    });
  });
});
