'use strict';
// What Paystack is asked to send back when a WHOLE order is refunded after part of its payment has
// already gone back on its own.
//
// An order of several items can be accepted with one of them removed: that item's share is refunded
// right then (an amount is named), and the order carries on for the rest. If the rest is later
// cancelled or refunded by an admin, the server used to ask Paystack for a refund with NO amount.
// Paystack's own documentation calls that "a full refund" and says a refund may not exceed the
// payment; it does not say what a full refund does once part of the payment is already back. The
// server now names the amount in that one case - what is left of the order - which is right either
// way. An order that never had an item removed is asked for exactly as before: no amount.
//
// Real code from the CURRENT functions/index.js (see ../support/orderRefundModule.js). MOCKED:
// Firestore and Paystack are stand-ins, not live services - see test/integration/README.md.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildOrderRefundModule } = require('../support/orderRefundModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes } = require('../support/httpHarness');

function recordingPaystack(options) {
  const calls = [];
  const base = makeMockPaystack([], options);
  const impl = async (method, urlPath, body) => { calls.push({ method, urlPath, body }); return base(method, urlPath, body); };
  return { impl, calls, posts: () => calls.filter((c) => c.method === 'POST' && c.urlPath === '/refund') };
}
const item = (productId, subtotalNgn, deliveryFeeNgn, escrowFeeNgn) => ({ productId, productTitle: productId, productImage: '', quantity: 1, variant: '',
  unitPriceNgn: subtotalNgn, subtotalNgn, deliveryFeeNgn, escrowFeeNgn, totalNgn: subtotalNgn + deliveryFeeNgn + escrowFeeNgn });
// Two items: A = 4,000 + 500 + 60 = 4,560 and B = 2,000 + 300 + 30 = 2,330. Paid in one payment of 6,890.
const twoItemOrder = (over) => Object.assign({
  buyerId: 'buyer1', sellerId: 'seller1', productId: 'pA', productTitle: '2 items from Seller One', quantity: 2,
  itemsJson: JSON.stringify([item('pA', 4000, 500, 60), item('pB', 2000, 300, 30)]),
  subtotalNgn: 6000, deliveryFeeNgn: 800, escrowFeeNgn: 90, totalNgn: 6890,
  status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED', paystackReference: 'payref_two', createdAt: Date.now(), updatedAt: Date.now(),
}, over || {});
const acceptRemoving = async (mod, orderId, removeProductIds) => {
  const res = makeRes();
  await mod.acceptOrder(makeReq('seller1', { removeProductIds }, { params: { id: orderId } }), res);
  return res;
};

describe('A whole-order refund after an item\'s own refund names what is left', () => {
  describe('AMOUNT-1: seller removes item B, then the order is cancelled for not being shipped', () => {
    let db, ps, mod;
    before(async () => {
      db = makeMockFirestore({ 'orders/t1': twoItemOrder(), 'products/pA': { stock: 1 }, 'products/pB': { stock: 0 } });
      ps = recordingPaystack({ refundOutcome: 'pending' });
      mod = buildOrderRefundModule(db, ps.impl);
      const res = await acceptRemoving(mod, 't1', ['pB']);
      assert.strictEqual(res._body.ok, true, JSON.stringify(res._body));
      await mod.cancelOrder('t1', null, { unshipped: true });
    });
    it('AMOUNT-1: the removed item was refunded for exactly its own share (2,330.00)', () => {
      assert.strictEqual(ps.posts()[0].body.amount, 233000, JSON.stringify(ps.posts()));
      assert.strictEqual(ps.posts()[0].body.transaction, 'payref_two');
    });
    it('AMOUNT-1b: the later whole-order refund names what is left (4,560.00), not nothing', () => {
      assert.strictEqual(ps.posts().length, 2, JSON.stringify(ps.posts()));
      assert.strictEqual(ps.posts()[1].body.amount, 456000);
      assert.strictEqual(ps.posts()[1].body.transaction, 'payref_two');
    });
    it('AMOUNT-1c: the two amounts add up to exactly what the buyer paid (6,890.00)', () => {
      assert.strictEqual(ps.posts()[0].body.amount + ps.posts()[1].body.amount, 689000);
    });
    it('AMOUNT-1d: they are two separate refunds at Paystack - two different references', () => {
      assert.notStrictEqual(ps.posts()[0].body.reference, ps.posts()[1].body.reference);
      assert.ok(ps.posts()[0].body.reference.startsWith('itemrefund_t1_'));
      assert.ok(ps.posts()[1].body.reference.startsWith('refund_t1_'));
    });
  });

  describe('AMOUNT-2 (must not change): an order that never had an item removed is still refunded with no amount named', () => {
    let ps;
    before(async () => {
      const db = makeMockFirestore({ 'orders/t2': twoItemOrder(), 'products/pA': { stock: 1 }, 'products/pB': { stock: 1 } });
      ps = recordingPaystack({ refundOutcome: 'pending' });
      await buildOrderRefundModule(db, ps.impl).cancelOrder('t2', 'buyer1');
    });
    it('AMOUNT-2: one request, the full payment, no amount field at all', () => {
      assert.strictEqual(ps.posts().length, 1);
      assert.strictEqual('amount' in ps.posts()[0].body, false, JSON.stringify(ps.posts()[0].body));
    });
  });

  describe('AMOUNT-3 (must not change): a seller who removes EVERY item cancels the order - one full refund, no amount named', () => {
    let ps, db;
    before(async () => {
      db = makeMockFirestore({ 'orders/t3': twoItemOrder(), 'products/pA': { stock: 0 }, 'products/pB': { stock: 0 } });
      ps = recordingPaystack({ refundOutcome: 'pending' });
      await acceptRemoving(buildOrderRefundModule(db, ps.impl), 't3', ['pA', 'pB']);
    });
    it('AMOUNT-3: exactly one request, and it names no amount', () => {
      assert.strictEqual(ps.posts().length, 1, JSON.stringify(ps.posts()));
      assert.strictEqual('amount' in ps.posts()[0].body, false);
      assert.strictEqual(db._store.get('orders/t3').status, 'CANCELLED');
    });
  });

  describe('AMOUNT-4: an admin refunds a disputed order that had an item removed at acceptance', () => {
    let ps;
    before(async () => {
      const db = makeMockFirestore({
        'orders/t4': twoItemOrder({ status: 'DISPUTED', escrowStatus: 'DISPUTED', itemsJson: JSON.stringify([item('pA', 4000, 500, 60)]),
          subtotalNgn: 4000, deliveryFeeNgn: 500, escrowFeeNgn: 60, totalNgn: 4560, quantity: 1,
          pendingItemRefundKobo: 0, pendingItemRefundReference: 'itemrefund_t4_done' }),
        'disputes/t4': { status: 'OPEN' }, 'products/pA': { stock: 0 },
      });
      ps = recordingPaystack({ refundOutcome: 'pending' });
      const res = makeRes();
      await buildOrderRefundModule(db, ps.impl).resolveDispute(makeReq('admin1', { releaseToSeller: false, note: 'buyer was right' }, { params: { id: 't4' } }), res);
      assert.strictEqual(res._body.ok, true, JSON.stringify(res._body));
    });
    it('AMOUNT-4: the refund names what is left of the order (4,560.00)', () => {
      assert.strictEqual(ps.posts().length, 1);
      assert.strictEqual(ps.posts()[0].body.amount, 456000);
    });
  });

  describe('AMOUNT-5: the automatic retry asks for the same amount, under the same reference', () => {
    let first, retry, db;
    before(async () => {
      db = makeMockFirestore({ 'orders/t5': twoItemOrder({ status: 'ACCEPTED', itemsJson: JSON.stringify([item('pA', 4000, 500, 60)]),
        subtotalNgn: 4000, deliveryFeeNgn: 500, escrowFeeNgn: 60, totalNgn: 4560, quantity: 1,
        pendingItemRefundKobo: 0, pendingItemRefundReference: 'itemrefund_t5_done' }), 'products/pA': { stock: 0 } });
      first = recordingPaystack({ refundOutcome: 'rejected' });               // Paystack refuses the first request outright
      await buildOrderRefundModule(db, first.impl).cancelOrder('t5', null, { unshipped: true });
      db._store.get('orders/t5').updatedAt -= 11 * 60 * 1000;
      retry = recordingPaystack({ refundOutcome: 'processed' });
      await buildOrderRefundModule(db, retry.impl).retryPendingRefunds();
    });
    it('AMOUNT-5: both requests named 4,560.00', () => {
      assert.strictEqual(first.posts()[0].body.amount, 456000);
      assert.strictEqual(retry.posts()[0].body.amount, 456000);
    });
    it('AMOUNT-5b: and used one and the same reference', () => {
      assert.strictEqual(retry.posts()[0].body.reference, first.posts()[0].body.reference);
      assert.strictEqual(db._store.get('orders/t5').escrowStatus, 'REFUNDED');
    });
  });

  describe('AMOUNT-6: wholeRefundAmountKobo() itself', () => {
    const mod = buildOrderRefundModule(makeMockFirestore({}), makeMockPaystack([], {}));
    it('AMOUNT-6: no item was ever removed -> 0 (meaning: name no amount, refund the full payment)', () => {
      assert.strictEqual(mod.wholeRefundAmountKobo({ totalNgn: 6890 }), 0);
    });
    it('AMOUNT-6b: an item was removed -> what is left, in kobo, exact to the kobo', () => {
      assert.strictEqual(mod.wholeRefundAmountKobo({ totalNgn: 4560, pendingItemRefundReference: 'itemrefund_x' }), 456000);
      assert.strictEqual(mod.wholeRefundAmountKobo({ totalNgn: 1234.56, pendingItemRefundReference: 'itemrefund_x' }), 123456);
      assert.strictEqual(mod.wholeRefundAmountKobo({ totalNgn: 0.1 + 0.2, pendingItemRefundReference: 'itemrefund_x' }), 30);
    });
    it('AMOUNT-6c: a missing order or a zero total never produces an amount', () => {
      assert.strictEqual(mod.wholeRefundAmountKobo(null), 0);
      assert.strictEqual(mod.wholeRefundAmountKobo({ totalNgn: 0, pendingItemRefundReference: 'itemrefund_x' }), 0);
    });
  });
});
