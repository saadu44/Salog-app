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

  // ---- asked for by an independent review: say WHOSE each part of the money is, and never present a
  // list that was cut off, or a comparison with one account, as the whole picture ----
  describe('MONEY-7: what is held for unfinished orders, divided three ways', () => {
    // a  seller delivers:        goods 5,000 + delivery 1,000 + fee 75  = 6,075  -> seller 6,000 (goods and delivery)        fee 75
    // b  GIG, not yet shipped:   goods 20,000 + delivery 2,500 + fee 300 = 22,800 -> seller 20,000, GIG 2,500                fee 300
    // c  GIG, booked, disputed:  goods 8,000 + delivery 1,500 + fee 120 = 9,620  -> seller 8,000,  GIG 1,500                fee 120
    // d  GIG, an old order with no goods price recorded: total 3,000, delivery 500, fee 45 -> seller 2,455, GIG 500        fee 45
    // e  seller delivers, but its numbers do not agree: goods 1,000 + delivery 0 + fee 15 is not its total of 1,100 -> seller 1,085, fee 15
    const split = () => ({
      'orders/a': { escrowStatus: 'LOCKED', status: 'ACCEPTED', subtotalNgn: 5000, deliveryFeeNgn: 1000, escrowFeeNgn: 75, totalNgn: 6075, shipViaGigLogistics: false },
      'orders/b': { escrowStatus: 'LOCKED', status: 'ACCEPTED', subtotalNgn: 20000, deliveryFeeNgn: 2500, escrowFeeNgn: 300, totalNgn: 22800, shipViaGigLogistics: true },
      'orders/c': { escrowStatus: 'DISPUTED', status: 'DISPUTED', subtotalNgn: 8000, deliveryFeeNgn: 1500, escrowFeeNgn: 120, totalNgn: 9620, shipViaGigLogistics: true, carrier: 'GIG Logistics', trackingNumber: 'WB1' },
      'orders/d': { escrowStatus: 'LOCKED', status: 'SHIPPING', deliveryFeeNgn: 500, escrowFeeNgn: 45, totalNgn: 3000, shipViaGigLogistics: true, giglWaybillPending: 'WB2' },
      'orders/e': { escrowStatus: 'LOCKED', status: 'ACCEPTED', subtotalNgn: 1000, deliveryFeeNgn: 0, escrowFeeNgn: 15, totalNgn: 1100, shipViaGigLogistics: false },
      'vendor_wallets/s1': { availableBalance: 500 },
      'payout_requests/p1': { status: 'PROCESSING', amountNgn: 5000, feeNgn: 50, netNgn: 4950 },
    });
    let body;
    before(async () => {
      const res = makeRes();
      await buildAdminMoneyModule(makeMockFirestore(split()), { paystackBalanceKobo: 100000 }).owed(makeReq('admin1', {}), res);
      body = res._body;
    });
    it('MONEY-7: all of it is held: 6,075 + 22,800 + 9,620 + 3,000 + 1,100 = 42,595 in 5 orders', () => {
      assert.strictEqual(body.heldForOrdersNgn, 42595);
      assert.strictEqual(body.ordersHeld, 5);
    });
    it('MONEY-7b: the sellers\' part, by the same rule that pays them: 6,000 + 20,000 + 8,000 + 2,455 + 1,085 = 37,540', () => {
      assert.strictEqual(body.held.toSellersNgn, 37540);
    });
    it('MONEY-7c: the part owed to GIG Logistics for delivery: 2,500 + 1,500 + 500 = 4,500 on 3 orders - never counted as the seller\'s', () => {
      assert.strictEqual(body.held.toGigNgn, 4500);
      assert.strictEqual(body.held.gigOrders, 3);
    });
    it('MONEY-7d: Salog\'s own fee inside those orders: 75 + 300 + 120 + 45 + 15 = 555', () => {
      assert.strictEqual(body.held.salogFeeNgn, 555);
    });
    it('MONEY-7e: the three parts are the whole of what is held - nothing is counted twice and nothing is left over', () => {
      assert.strictEqual(body.held.toSellersNgn + body.held.toGigNgn + body.held.salogFeeNgn, body.heldForOrdersNgn);
    });
    it('MONEY-7f: of the delivery money, what GIG has already been booked for (a waybill exists, saved or still being saved): 1,500 + 500 = 2,000', () => {
      assert.strictEqual(body.held.gigBookedNgn, 2000);
    });
    it('MONEY-7g: the order whose own numbers do not add up is counted, and reported: 1', () => {
      assert.strictEqual(body.held.notAddingUp, 1);
    });
    it('MONEY-7h: owed to sellers in all: 500 in a wallet + 4,950 on its way to a bank + 37,540 in unfinished orders = 42,990', () => {
      assert.strictEqual(body.owedToSellersNgn, 42990);
      assert.strictEqual(body.withdrawalFeesKeptNgn, 50);
    });
    it('MONEY-7i: the total that is not Salog\'s to keep is unchanged by the dividing: 500 + 4,950 + 42,595 = 48,045', () => {
      assert.strictEqual(body.owedNgn, 48045);
    });
  });

  describe('MONEY-8: GIG Logistics, on orders that are no longer held', () => {
    const gig = (over) => Object.assign({ status: 'COMPLETED', subtotalNgn: 10000, escrowFeeNgn: 150, shipViaGigLogistics: true, carrier: 'GIG Logistics', trackingNumber: 'W' }, over);
    let body;
    before(async () => {
      const res = makeRes();
      await buildAdminMoneyModule(makeMockFirestore({
        'orders/g1': gig({ escrowStatus: 'RELEASED', deliveryFeeNgn: 2000, totalNgn: 12150 }),
        'orders/g2': gig({ escrowStatus: 'RELEASED', deliveryFeeNgn: 1000, totalNgn: 11150 }),
        'orders/g3': gig({ escrowStatus: 'REFUNDED', status: 'CANCELLED', deliveryFeeNgn: 1800, totalNgn: 11950 }),                          // booked, then refunded
        'orders/g4': gig({ escrowStatus: 'REFUNDED', status: 'CANCELLED', deliveryFeeNgn: 900, totalNgn: 11050, carrier: '', trackingNumber: '' }),   // refunded before any booking
        'orders/n1': { escrowStatus: 'RELEASED', status: 'COMPLETED', subtotalNgn: 4000, deliveryFeeNgn: 700, escrowFeeNgn: 60, totalNgn: 4760, shipViaGigLogistics: false },   // the seller delivered it
      }), { paystackBalanceKobo: 0 }).owed(makeReq('admin1', {}), res);
      body = res._body;
    });
    it('MONEY-8: delivery fees kept on finished GIG orders: 2,000 + 1,000 = 3,000 on 2 orders (an order the seller delivered is not in it)', () => {
      assert.strictEqual(body.gig.completedOrders, 2);
      assert.strictEqual(body.gig.collectedOnCompletedNgn, 3000);
    });
    it('MONEY-8b: a parcel GIG was booked for whose order was then refunded is named: 1, at 1,800 - one refunded before any booking is not', () => {
      assert.strictEqual(body.gig.refundedAfterBooking, 1);
      assert.strictEqual(body.gig.refundedAfterBookingNgn, 1800);
    });
    it('MONEY-8c: none of this is added to what is owed - it is finished business with the buyer and the seller', () => {
      assert.strictEqual(body.owedNgn, 0);
    });
  });

  describe('MONEY-9: blue-tick payments being given back', () => {
    let body;
    before(async () => {
      const res = makeRes();
      await buildAdminMoneyModule(makeMockFirestore({
        'verification_payments/VER-1': { status: 'REFUND_NEEDED', amountKobo: 150000, paidKobo: 140000, refundReference: 'verrefund_VER-1_aa' },   // 1,400 was paid
        'verification_payments/VER-2': { status: 'REFUND_FAILED', amountKobo: 300000, paidKobo: 300000, refundReference: 'verrefund_VER-2_bb', refundInFlight: true },
        'verification_payments/VER-3': { status: 'REFUND_NEEDED', amountKobo: 150000, paidKobo: 150000 },      // from before Salog kept track of these
        'verification_payments/VER-4': { status: 'PAID', amountKobo: 150000 },
        'verification_payments/VER-5': { status: 'REFUNDED', amountKobo: 150000, paidKobo: 150000, refundReference: 'verrefund_VER-5_cc' },
      }), { paystackBalanceKobo: 0 }).owed(makeReq('admin1', {}), res);
      body = res._body;
    });
    it('MONEY-9: the ones Salog is following are owed: 1,400 + 3,000 = 4,400 in 2 payments', () => {
      assert.strictEqual(body.refunds.blueTicks, 2);
      assert.strictEqual(body.refunds.blueTicksNgn, 4400);
      assert.strictEqual(body.refundsOnTheWayNgn, 4400);
      assert.strictEqual(body.owedNgn, 4400);
    });
    it('MONEY-9b: one marked "to give back" before these were followed is shown on its own (1, for 1,500) and NOT added to what is owed', () => {
      assert.deepStrictEqual(body.blueTicksNotTracked, { count: 1, ngn: 1500 });
    });
  });

  describe('MONEY-10: a list longer than the report adds up in one go is said to be cut off - it is never shown as the whole', () => {
    const many = (n, make) => { const w = {}; for (let i = 0; i < n; i++) w[make(i)[0]] = make(i)[1]; return w; };
    const owed = async (world) => { const res = makeRes(); await buildAdminMoneyModule(makeMockFirestore(world), { paystackBalanceKobo: 99999999999 }).owed(makeReq('admin1', {}), res); return res._body; };
    const itemRefund = (i) => ['orders/i' + String(i).padStart(5, '0'), { escrowStatus: 'LOCKED', status: 'ACCEPTED', totalNgn: 1000, escrowFeeNgn: 15, pendingItemRefundKobo: 10000 }];
    it('MONEY-10: 5,001 refunds for removed items -> INCOMPLETE, the list is named, and 5,000 of them are added up (500,000)', async () => {
      const body = await owed(many(5001, itemRefund));
      assert.strictEqual(body.state, 'INCOMPLETE');
      assert.ok(body.incomplete.includes('refunds for removed items'), JSON.stringify(body.incomplete));
      assert.strictEqual(body.refunds.removedItems, 5000);
      assert.strictEqual(body.refunds.removedItemsNgn, 500000);
      assert.deepStrictEqual(body.partial, body.incomplete);
    });
    it('MONEY-10b: exactly 5,000 of them -> nothing was cut off: COMPLETE, and all are added up', async () => {
      const body = await owed(many(5000, itemRefund));
      assert.strictEqual(body.state, 'COMPLETE');
      assert.deepStrictEqual(body.incomplete, []);
      assert.strictEqual(body.refunds.removedItems, 5000);
    });
    it('MONEY-10c: 600 of them -> all 600 are added up (the old report stopped at 500 and did not say so)', async () => {
      const body = await owed(many(600, itemRefund));
      assert.strictEqual(body.state, 'COMPLETE');
      assert.strictEqual(body.refunds.removedItems, 600);
      assert.strictEqual(body.refunds.removedItemsNgn, 60000);
    });
    it('MONEY-10d: 5,001 seller wallets -> INCOMPLETE, and it is the wallets that are named', async () => {
      const body = await owed(many(5001, (i) => ['vendor_wallets/w' + String(i).padStart(5, '0'), { availableBalance: 10 }]));
      assert.strictEqual(body.state, 'INCOMPLETE');
      assert.deepStrictEqual(body.incomplete, ['seller wallets']);
      assert.strictEqual(body.walletsNgn, 50000);
    });
    it('MONEY-10e: the everyday case: nothing cut off -> COMPLETE (of the lists - the answer carries no verdict on Salog\'s finances)', async () => {
      const body = await owed(world());
      assert.strictEqual(body.state, 'COMPLETE');
      assert.strictEqual(body.cap, 5000);
      for (const k of Object.keys(body)) assert.doesNotMatch(k, /solven|enough|healthy|safe/i);
    });
  });

  describe('MONEY-11: Paystack\'s balance beside what sellers can withdraw today', () => {
    const owed = async (paystackBalanceKobo) => { const res = makeRes(); await buildAdminMoneyModule(makeMockFirestore(world()), { paystackBalanceKobo }).owed(makeReq('admin1', {}), res); return res._body; };
    it('MONEY-11: sellers can withdraw 15,500.50 and the balance is 10,000 -> 5,500.50 of withdrawals could not be sent', async () => {
      assert.strictEqual((await owed(1000000)).shortForWithdrawalsNgn, 5500.5);
    });
    it('MONEY-11b: balance 30,000 -> withdrawals are covered (0), though it is 47,115.50 less than everything listed', async () => {
      const b = await owed(3000000);
      assert.strictEqual(b.shortForWithdrawalsNgn, 0);
      assert.strictEqual(b.shortNgn, 47115.5);
    });
    it('MONEY-11c: balance not readable -> neither figure is made up', async () => {
      const b = await owed(null);
      assert.strictEqual(b.shortForWithdrawalsNgn, null);
      assert.strictEqual(b.shortNgn, null);
    });
  });

  describe('MONEY-12: the lists of what needs a person show 50 at most, and say when there are more', () => {
    const attention = async (world) => { const res = makeRes(); await buildAdminMoneyModule(makeMockFirestore(world)).attention(makeReq('admin1', {}), res); return res._body; };
    const stuck = (n) => { const w = {}; for (let i = 0; i < n; i++) w['orders/s' + String(i).padStart(3, '0')] = { escrowStatus: 'REFUND_PENDING', refundNeedsAttention: true, totalNgn: 100 }; return w; };
    it('MONEY-12: 51 orders -> 50 are listed and the page is told there are more', async () => {
      const b = await attention(stuck(51));
      assert.strictEqual(b.refunds.length, 50);
      assert.strictEqual(b.more.orderRefunds, true);
      assert.strictEqual(b.more.paymentRefunds, false);
      assert.strictEqual(b.more.chargebacks, false);
      assert.strictEqual(b.shownAtMost, 50);
    });
    it('MONEY-12b: exactly 50 -> all are listed and nothing is said about more', async () => {
      const b = await attention(stuck(50));
      assert.strictEqual(b.refunds.length, 50);
      assert.deepStrictEqual(b.more, { orderRefunds: false, paymentRefunds: false, chargebacks: false });
    });
    it('MONEY-12c: 51 open chargebacks -> 50 listed, more flagged', async () => {
      const w = {}; for (let i = 0; i < 51; i++) w['paystack_disputes/d_' + String(i).padStart(3, '0')] = { open: true, amountKobo: 100 };
      const b = await attention(w);
      assert.strictEqual(b.chargebacks.length, 50);
      assert.strictEqual(b.more.chargebacks, true);
    });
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
