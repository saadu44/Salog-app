'use strict';
// One Paystack account, two businesses (10 December 2026).
//
// The marketplace's payments (held for sellers until delivery) and the company's own shop's (Salog
// Store - the company's to keep) arrive in the SAME Paystack account. The marketplace's two money
// pages look at that one account and knew nothing of the shop:
//   - the reconciliation report listed every successful Paystack payment with no marketplace checkout
//     as "money that arrived and was never counted" - which every sale of the shop's would have been;
//   - "money owed" compared what the account holds with what the marketplace owes, and did not count
//     what the shop was in the middle of giving back, so it would call that money available.
//
// Both routes are the REAL ones from the current index.js; the shop behind them is the REAL
// functions/store.js, asked through the same hooks index.js gives them. MOCKED: Firestore, Paystack.
//
//   SHOPMONEY-1  the report: a shop payment the shop has on record is not listed; one it does not know is
//   SHOPMONEY-2  the report: the marketplace's own payments are judged exactly as before
//   SHOPMONEY-3  money owed: what the shop is giving back is counted; what it has sold is not
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildReconciliationModule } = require('../support/reconciliationModule');
const { buildAdminMoneyModule } = require('../support/adminMoneyModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');
const { createStore } = require('../../store');

function shopOn(db) {
  return createStore({ db, crypto: require('crypto'), nowMs: () => Date.now(), clip: (v, n) => String(v == null ? '' : v).trim().slice(0, n), fail: () => {}, log: { error: () => {} },
    listInOrder: async (col, field, value, by, dir, limit) => (await db.collection(col).where(field, '==', value).orderBy(by, dir).limit(limit).get()).docs });
}
const paystackListing = (txns) => async (method, path) => (method === 'GET' && path.startsWith('/transaction?')
  ? { ok: true, json: { data: /[?&]page=1(&|$)/.test(path) ? txns : [] } } : { ok: false, json: {} });
const window = { fromMs: 1_000_000, toMs: 2_000_000 };
const PAID = 'STO-AAA-0123456789', OWED = 'STO-BBB-0123456789', WAITING = 'STO-CCC-0123456789';

describe('One Paystack account, two businesses', () => {
  const seed = () => ({
    [`store_orders/${PAID}`]: { buyerId: 'amina', status: 'PAID', totalKobo: 5000000, paidAt: 1500000, paidKobo: 5000000 },
    [`store_orders/${OWED}`]: { buyerId: 'amina', status: 'PAID', pay: 'CREDIT', creditState: 'OWED', totalKobo: 9000000, creditPaidKobo: 2000000 },
    [`store_payments/${OWED}-Rabcdef12`]: { orderId: OWED, buyerId: 'amina', by: 'PAYSTACK', amountKobo: 2000000, appliedKobo: 2000000, open: false },
    [`store_orders/${WAITING}`]: { buyerId: 'amina', status: 'AWAITING_PAYMENT', totalKobo: 100000 },
    'pending_checkouts/T-market-1': { status: 'COMPLETED', buyerId: 'amina' },
  });

  it('SHOPMONEY-1: the report - a payment the shop has on record is not listed; one it knows nothing of is, marked as the shop\'s', async () => {
    const db = makeMockFirestore(seed());
    const shop = shopOn(db);
    const txns = [
      { reference: PAID, amount: 5000000, paid_at: 'x' },                          // an order paid at checkout: on record
      { reference: `${OWED}-Rabcdef12`, amount: 2000000, paid_at: 'x' },           // a payment towards credit: on record
      { reference: `${OWED}-R00000009`, amount: 300000, paid_at: 'x' },            // a payment towards credit nobody counted
      { reference: WAITING, amount: 100000, paid_at: 'x' },                        // paid at Paystack, and the order still says "waiting"
      { reference: 'STO-ZZZ-0123456789', amount: 700000, paid_at: 'x' },           // named as the shop's; no such order
    ];
    const report = await buildReconciliationModule(db, paystackListing(txns), { knowsPayment: shop.knowsPayment }).buildReconciliationReport(window);
    assert.deepStrictEqual(report.paystackUnreflected.map((u) => [u.reference, u.salogStatus, u.amountKobo]), [
      [`${OWED}-R00000009`, 'SHOP_NO_RECORD', 300000], [WAITING, 'SHOP_NO_RECORD', 100000], ['STO-ZZZ-0123456789', 'SHOP_NO_RECORD', 700000]]);
    assert.deepStrictEqual(report.errors, []);
    assert.strictEqual(report.coverage.transactions.count, 5, 'all five were looked at');
  });

  it('SHOPMONEY-2: the report - the marketplace\'s own payments are judged as before, with the shop in the room', async () => {
    const db = makeMockFirestore(seed());
    const shop = shopOn(db);
    const txns = [{ reference: 'T-market-1', amount: 1, paid_at: 'x' }, { reference: 'T-market-orphan', amount: 2, paid_at: 'x' }, { reference: PAID, amount: 5000000, paid_at: 'x' }];
    const report = await buildReconciliationModule(db, paystackListing(txns), { knowsPayment: shop.knowsPayment }).buildReconciliationReport(window);
    assert.deepStrictEqual(report.paystackUnreflected.map((u) => [u.reference, u.salogStatus]), [['T-market-orphan', 'NO_RECORD']]);
    // and the shop says "not mine" of anything that is not named as its own
    assert.deepStrictEqual([await shop.knowsPayment('T-market-1'), await shop.knowsPayment(''), await shop.knowsPayment('STO-../x'), await shop.knowsPayment(PAID)], [null, null, null, true]);
    // a problem asking the shop is reported, not passed over as "fine"
    const broken = await buildReconciliationModule(db, paystackListing(txns), { knowsPayment: async () => { throw new Error('the shop is unwell'); } }).buildReconciliationReport(window);
    assert.strictEqual(broken.errors.filter((e) => e.stage === 'lookup-shop-payment').length, 3);
    assert.strictEqual(broken.summary.clean, false);
  });

  it('SHOPMONEY-3: money owed - what the shop is giving back is counted as leaving; what it has sold, and what it is owed, is not', async () => {
    const world = Object.assign(seed(), {
      'store_orders/STO-R1-0123456789': { buyerId: 'amina', status: 'REFUND_PENDING', totalKobo: 3000000, paidKobo: 3000000 },
      'store_orders/STO-R2-0123456789': { buyerId: 'amina', status: 'REFUNDED', totalKobo: 800000, paidKobo: 800000 },
      'store_payments/STO-R3-0123456789-Rabcdef12': { orderId: 'STO-R3-0123456789', by: 'PAYSTACK', open: true, returnKobo: 150000, laterKobo: 50000 },
    });
    const run = async (storeHooks) => { const res = makeRes(); await buildAdminMoneyModule(makeMockFirestore(world), { paystackBalanceKobo: 2000000, storeHooks }).owed(makeReq('admin1', {}), res); return res._body; };
    const without = await run(undefined);
    const db = makeMockFirestore(world);
    const withShop = await run({ moneyBack: shopOn(db).moneyOnItsWayBack });
    assert.deepStrictEqual([withShop.shopRefundsOnTheWayNgn, withShop.shopRefundsCount], [32000, 2], '30,000 being refunded + 2,000 being returned; the refund already done is not counted');
    assert.strictEqual(withShop.owedNgn, without.owedNgn + 32000);
    assert.deepStrictEqual([without.shortNgn, withShop.shortNgn], [0, 12000], 'the account holds 20,000 and 32,000 is leaving it: short by 12,000 - which it did not say before');
    // the shop cannot be asked: the page says its figures are incomplete, and does not fail
    const unwell = await run({ moneyBack: async () => { throw new Error('the shop is unwell'); } });
    assert.deepStrictEqual([unwell.state, unwell.incomplete.includes('shop refunds'), unwell.shopRefundsOnTheWayNgn], ['INCOMPLETE', true, 0]);
  });
});
