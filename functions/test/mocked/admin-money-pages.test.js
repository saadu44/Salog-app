'use strict';
// The admin's read-only money pages, run against the real routes from the CURRENT functions/index.js
// (see ../support/adminMoneyModule.js):
//   - the home page counts what needs a person: refunds only a person can move, chargebacks, and
//     fees that are not set (each of which stops something);
//   - "money owed" adds up what sellers can withdraw, what is held for unfinished orders and what is
//     on its way back to buyers, and puts it beside what Paystack says it is holding.
// None of them changes anything: the last test checks that nothing in the database moved.
//
// MOCKED: Firestore is the stand-in in ../support/mockFirestore.js; Paystack answers only its balance.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildAdminMoneyModule } = require('../support/adminMoneyModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');

const world = () => ({
  // sellers' wallets: 12,000 + 3,500.50 (+ one empty)
  'vendor_wallets/s1': { availableBalance: 12000 }, 'vendor_wallets/s2': { availableBalance: 3500.5 }, 'vendor_wallets/s3': { availableBalance: 0 },
  // held for unfinished orders: 6,075 (locked) + 20,300 (in dispute)
  'orders/o1': { escrowStatus: 'LOCKED', status: 'SHIPPED', totalNgn: 6075, buyerName: 'Buyer One', productTitle: 'Kettle' },
  'orders/o2': { escrowStatus: 'DISPUTED', status: 'DISPUTED', totalNgn: 20300 },
  // finished: counts for nothing
  'orders/o3': { escrowStatus: 'RELEASED', status: 'COMPLETED', totalNgn: 99999 },
  'orders/o4': { escrowStatus: 'REFUNDED', status: 'CANCELLED', totalNgn: 99999 },
  // on its way back to buyers: an order of 4,000; an order with an item removed earlier (4,560 left);
  // a removed item of 2,330 on an accepted order (also still held: 8,000); a payment of 9,000 that never became an order
  'orders/o5': { escrowStatus: 'REFUND_PENDING', status: 'CANCELLED', totalNgn: 4000, refundInFlight: true, paystackReference: 'o5' },
  'orders/o6': { escrowStatus: 'REFUND_PENDING', status: 'CANCELLED', totalNgn: 4560, pendingItemRefundReference: 'itemrefund_o6', refundNeedsAttention: true, refundState: 'needs-attention',
    refundInFlight: true, refundReference: 'refund_o6', refundAttempts: 1, productTitle: 'Cup', buyerName: 'Buyer Six', cancelledAt: 5 },
  'orders/o7': { escrowStatus: 'LOCKED', status: 'ACCEPTED', totalNgn: 8000, pendingItemRefundKobo: 233000 },
  'pending_checkouts/c1': { status: 'REFUND_FAILED', refundInFlight: true, totalKobo: 900000 },
  'pending_checkouts/c2': { status: 'REFUND_GAVE_UP', refundNeedsAttention: true, totalKobo: 150000, paidKobo: 140000, refundAttempts: 10, productTitle: 'Lamp', buyerName: 'Buyer C', createdAt: 7 },
  'pending_checkouts/c3': { status: 'INITIATED', totalKobo: 5000000 },      // nobody paid: counts for nothing
  'pending_checkouts/c4': { status: 'REFUND_NEEDED', totalKobo: 100000 },
  // a withdrawal already taken out of a wallet and being sent: 5,000 (net 4,950)
  'payout_requests/p1': { status: 'PROCESSING', amountNgn: 5000, netNgn: 4950, requestedAt: Date.now() },
  'payout_requests/p2': { status: 'PAID', amountNgn: 70000, netNgn: 70000 },
  // chargebacks: one open, one closed
  'paystack_disputes/d_1': { open: true, transactionReference: 'o3', orderId: 'o3', amountKobo: 9999900, status: 'awaiting-merchant-feedback', dueAt: '2026-11-28', escrowStatusThen: 'RELEASED' },
  'paystack_disputes/d_2': { open: false, transactionReference: 'zz' },
});
const snapshot = (db) => JSON.stringify([...db._store.entries()]);

describe('The admin\'s money pages', () => {
  describe('MONEY-1: money owed', () => {
    let db, before1, body;
    before(async () => {
      db = makeMockFirestore(world());
      before1 = snapshot(db);
      const res = makeRes();
      await buildAdminMoneyModule(db, { paystackBalanceKobo: 3000000 }).owed(makeReq('admin1', {}), res);
      body = res._body;
    });
    it('MONEY-1: what sellers can withdraw: 15,500.50 across 2 sellers', () => {
      assert.strictEqual(body.walletsNgn, 15500.5);
      assert.strictEqual(body.sellersWithMoney, 2);
    });
    it('MONEY-1b: held for unfinished orders: 6,075 + 20,300 + 8,000 = 34,375 in 3 orders', () => {
      assert.strictEqual(body.heldForOrdersNgn, 34375);
      assert.strictEqual(body.ordersHeld, 3);
    });
    it('MONEY-1c: on its way back to buyers: 4,000 + 4,560 + 2,330 + 9,000 + 1,400 + 1,000 = 22,290', () => {
      assert.strictEqual(body.refundsOnTheWayNgn, 22290);
      assert.strictEqual(body.refundsCount, 6);
    });
    it('MONEY-1d: a withdrawal being sent counts for what the bank will receive: 4,950', () => {
      assert.strictEqual(body.withdrawalsBeingSentNgn, 4950);
    });
    it('MONEY-1e: owed in all: 15,500.50 + 34,375 + 22,290 + 4,950 = 77,115.50', () => {
      assert.strictEqual(body.owedNgn, 77115.5);
    });
    it('MONEY-1f: Paystack holds 30,000, so it is 47,115.50 short of that', () => {
      assert.strictEqual(body.paystackBalanceNgn, 30000);
      assert.strictEqual(body.shortNgn, 47115.5);
    });
    it('MONEY-1g: nothing was cut off at a cap', () => {
      assert.deepStrictEqual(body.partial, []);
    });
    it('MONEY-1h: and nothing in the database was changed by asking', () => {
      assert.strictEqual(snapshot(db), before1);
    });
  });

  it('MONEY-2: when Paystack holds more than is owed, nothing is short', async () => {
    const res = makeRes();
    await buildAdminMoneyModule(makeMockFirestore(world()), { paystackBalanceKobo: 100000000 }).owed(makeReq('admin1', {}), res);
    assert.strictEqual(res._body.shortNgn, 0);
  });

  it('MONEY-3: when Paystack cannot be asked, its balance is "not known" (null) - never shown as 0, and no shortfall is made up', async () => {
    const res = makeRes();
    await buildAdminMoneyModule(makeMockFirestore(world()), { paystackBalanceKobo: null }).owed(makeReq('admin1', {}), res);
    assert.strictEqual(res._body.paystackBalanceNgn, null);
    assert.strictEqual(res._body.shortNgn, null);
    assert.strictEqual(res._body.owedNgn, 77115.5, 'what is owed is still worked out');
  });

  describe('MONEY-4: the home page counts', () => {
    let body;
    before(async () => {
      const res = makeRes();
      await buildAdminMoneyModule(makeMockFirestore(world())).overview(makeReq('admin1', {}), res);
      body = res._body;
    });
    it('MONEY-4: refunds only a person can move: the order Paystack is waiting on + the payment the loop gave up on = 2', () => {
      assert.strictEqual(body.refundsNeedYou, 2);
    });
    it('MONEY-4b: payments being given back, on their way: 2; orders being refunded: 2', () => {
      assert.strictEqual(body.refundsOnTheWay, 2);
      assert.strictEqual(body.refundPending, 2);
    });
    it('MONEY-4c: open chargebacks: 1', () => {
      assert.strictEqual(body.chargebacksOpen, 1);
    });
    it('MONEY-4d: every fee is set, so nothing is reported as stopped', () => {
      assert.deepStrictEqual(body.feesNotSet, []);
    });
    it('MONEY-4e (must not change): the counts the page already showed', () => {
      assert.strictEqual(body.orders, 7);
      assert.strictEqual(body.escrowLocked, 2);
      assert.strictEqual(body.stuckPayouts, 0);
    });
  });

  it('MONEY-5: a fee that is not set is named on the home page', async () => {
    const res = makeRes();
    await buildAdminMoneyModule(makeMockFirestore(world()), { settings: { escrowPercent: null } }).overview(makeReq('admin1', {}), res);
    assert.deepStrictEqual(res._body.feesNotSet, ['escrowPercent']);
  });

  describe('MONEY-6: the list of what needs a person', () => {
    let body;
    before(async () => {
      const res = makeRes();
      await buildAdminMoneyModule(makeMockFirestore(world())).attention(makeReq('admin1', {}), res);
      body = res._body;
    });
    it('MONEY-6: the order - with what is left to refund, its Paystack reference and why it is stuck', () => {
      const r = body.refunds.find((x) => x.kind === 'order');
      assert.strictEqual(r.id, 'o6');
      assert.strictEqual(r.amountNgn, 4560);
      assert.strictEqual(r.refundReference, 'refund_o6');
      assert.match(r.why, /bank details/);
    });
    it('MONEY-6b: the payment that never became an order - with what was actually paid', () => {
      const r = body.refunds.find((x) => x.kind === 'payment');
      assert.strictEqual(r.id, 'c2');
      assert.strictEqual(r.amountNgn, 1400);
      assert.match(r.why, /did not accept/);
    });
    it('MONEY-6c: the open chargeback, with its deadline and whether the seller had already been paid', () => {
      assert.strictEqual(body.chargebacks.length, 1);
      assert.strictEqual(body.chargebacks[0].orderId, 'o3');
      assert.strictEqual(body.chargebacks[0].dueAt, '2026-11-28');
      assert.strictEqual(body.chargebacks[0].escrowStatusThen, 'RELEASED');
      assert.strictEqual(body.chargebacks[0].amountNgn, 99999);
    });
  });
});
