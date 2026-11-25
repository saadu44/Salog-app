'use strict';
// The plain functions behind the admin page's "Fees and limits" screen, loaded from the CURRENT
// admin.html (see ../support/adminFeePage.js) and run with no browser:
//   - the small print under a fee box no longer names a "default" (there is none any more);
//   - when a fee is not set, the page says in plain words what is stopped;
//   - the profit check: what is left of Salog's own fee on one order after what Paystack charges for
//     the payment and for the seller's withdrawal.
// The profit numbers below are worked out by hand in the comments, from Paystack's published prices
// as read on 25 November 2026: 1.5% of the whole payment + 100 naira (no 100 under 2,500; never more
// than 2,000), and 10 / 25 / 50 naira per transfer by size, plus 50 naira stamp duty from 10,000.
//
// No live service is involved: these are pure functions with no I/O.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { loadAdminFeePage } = require('../support/adminFeePage');

describe('admin.html - Fees and limits', () => {
  const { settingSmallPrint, feesNotSetText, PAYSTACK_PRICES, profitCheck, retryRefundsMessage, moneyOwedReport } = loadAdminFeePage();
  const limits = { escrowPercent: [0, 10], acceptWindowHours: [1, 168] };
  const defaults = { acceptWindowHours: 48 };
  const adminOnly = new Set(['escrowPercent']);

  describe('FEEPAGE-1: the small print under a box', () => {
    it('FEEPAGE-1: a fee shows its allowed range and says there is no default', () => {
      const t = settingSmallPrint('escrowPercent', limits, defaults, adminOnly);
      assert.match(t, /allowed 0 to 10/);
      assert.match(t, /no default/);
      assert.doesNotMatch(t, /default \d/);
      assert.doesNotMatch(t, /undefined/);
    });
    it('FEEPAGE-1b: any other setting still shows its default, as before', () => {
      assert.strictEqual(settingSmallPrint('acceptWindowHours', limits, defaults, adminOnly), 'allowed 1 to 168, default 48');
    });
  });

  describe('FEEPAGE-2: what the page says is stopped while a fee is not set', () => {
    it('FEEPAGE-2: the Buyer Protection fee -> buyers cannot pay', () => {
      const t = feesNotSetText(['escrowPercent']);
      assert.match(t, /buyers cannot pay/);
      assert.doesNotMatch(t, /withdraw|blue tick/);
      assert.match(t, /0 is allowed/);
    });
    it('FEEPAGE-2b: a withdrawal fee -> sellers cannot withdraw', () => {
      assert.match(feesNotSetText(['payoutFeeMediumNgn']), /sellers cannot withdraw/);
    });
    it('FEEPAGE-2c: a blue tick price -> nobody can pay for a blue tick', () => {
      assert.match(feesNotSetText(['verifyPricePageNgn']), /nobody can pay for a blue tick/);
    });
    it('FEEPAGE-2e: on Home the text says where to set it; on the Fees page, where the boxes are, it says to type in them', () => {
      // The Home card used to carry the Fees page's own ending - "type a value in each of these boxes
      // below" - above a button, with no boxes anywhere on that page.
      const home = feesNotSetText(['escrowPercent']);
      assert.match(home, /Set it in Fees and limits \(0 is allowed\)\.$/);
      assert.doesNotMatch(home, /below|Save changes/);
      assert.match(feesNotSetText(['escrowPercent', 'verifyPricePageNgn']), /Set them in Fees and limits \(0 is allowed\)\.$/);
      assert.match(feesNotSetText(['escrowPercent'], true), /Type a value in its box below \(0 is allowed\) and press Save changes\.$/);
      assert.match(feesNotSetText(['escrowPercent', 'verifyPricePageNgn'], true), /Type a value in each of these boxes below \(0 is allowed\) and press Save changes\.$/);
    });
    it('FEEPAGE-2d: several at once -> each thing that is stopped is named, as one readable sentence', () => {
      const t = feesNotSetText(['escrowFlatNgn', 'payoutFeeSmallNgn', 'verifyPriceUserNgn']);
      assert.match(t, /buyers cannot pay for anything, sellers cannot withdraw and nobody can pay for a blue tick\./);
      assert.match(feesNotSetText(['escrowPercent', 'verifyPricePageNgn']), /buyers cannot pay for anything and nobody can pay for a blue tick\./);
    });
  });

  describe('FEEPAGE-3: the profit check', () => {
    it('FEEPAGE-3: Paystack\'s prices are the published ones, and only the page\'s own calculator knows them', () => {
      assert.deepStrictEqual(PAYSTACK_PRICES, { percent: 1.5, flat: 100, flatFromNgn: 2500, capNgn: 2000, transferTiers: [[5000, 10], [50000, 25], [Infinity, 50]], stampDutyFromNgn: 10000, stampDutyNgn: 50 });
    });
    it('FEEPAGE-3b: fee 1.5% + 0, item 5,000, delivery 1,000: fee 75; buyer pays 6,075; Paystack 91.13 + 100 = 191.13 on the payment and 25 on the transfer; Salog loses 141.13', () => {
      const r = profitCheck({ percent: 1.5, flat: 0, price: 5000, delivery: 1000, keptFromWithdrawal: 0 });
      assert.strictEqual(r.fee, 75);
      assert.strictEqual(r.total, 6075);
      assert.strictEqual(r.onPayment, 191.13);     // 6,075 x 1.5% = 91.125, + 100
      assert.strictEqual(r.onTransfer, 25);        // seller withdraws 6,000: the 5,001-50,000 size, under 10,000 so no stamp duty
      assert.strictEqual(r.net, -141.13);
    });
    it('FEEPAGE-3c: a payment under 2,500 is not charged the 100: item 2,000, no delivery, fee 1.5% -> Paystack 30.45 on the payment', () => {
      const r = profitCheck({ percent: 1.5, flat: 0, price: 2000, delivery: 0, keptFromWithdrawal: 0 });
      assert.strictEqual(r.total, 2030);
      assert.strictEqual(r.onPayment, 30.45);
      assert.strictEqual(r.onTransfer, 10);
      assert.strictEqual(r.net, -10.45);           // 30 - 30.45 - 10
    });
    it('FEEPAGE-3d: Paystack\'s charge on the payment stops at 2,000: item 200,000, fee 2%', () => {
      const r = profitCheck({ percent: 2, flat: 0, price: 200000, delivery: 0, keptFromWithdrawal: 0 });
      assert.strictEqual(r.fee, 4000);
      assert.strictEqual(r.onPayment, 2000);
      assert.strictEqual(r.onTransfer, 100);       // above 50,000: 50, + 50 stamp duty
      assert.strictEqual(r.net, 1900);
    });
    it('FEEPAGE-3e: stamp duty starts at exactly 10,000 withdrawn', () => {
      assert.strictEqual(profitCheck({ percent: 0, flat: 0, price: 9999, delivery: 0, keptFromWithdrawal: 0 }).onTransfer, 25);
      assert.strictEqual(profitCheck({ percent: 0, flat: 0, price: 10000, delivery: 0, keptFromWithdrawal: 0 }).onTransfer, 75);
    });
    it('FEEPAGE-3f: a fixed part and a withdrawal fee Salog keeps both count towards what is earned', () => {
      // item 5,000, no delivery, 3% + 100: fee 250; payment 5,250 -> Paystack 78.75 + 100 = 178.75; transfer 10; kept 50
      const r = profitCheck({ percent: 3, flat: 100, price: 5000, delivery: 0, keptFromWithdrawal: 50 });
      assert.strictEqual(r.fee, 250);
      assert.strictEqual(r.onPayment, 178.75);
      assert.strictEqual(r.onTransfer, 10);
      assert.strictEqual(r.net, 111.25);           // 250 + 50 - 178.75 - 10
    });
    it('FEEPAGE-3g: the fee is worked out exactly as the server does it: percentage of the product price, rounded to the kobo, plus the fixed part', () => {
      // 333.33 x 1.5% = 4.99995 -> 5.00
      assert.strictEqual(profitCheck({ percent: 1.5, flat: 0, price: 333.33, delivery: 0, keptFromWithdrawal: 0 }).fee, 5);
      assert.strictEqual(profitCheck({ percent: 2.5, flat: 50, price: 10000, delivery: 1000, keptFromWithdrawal: 0 }).fee, 300);
    });
    it('FEEPAGE-3h: numbers that cannot be used give no answer rather than a wrong one', () => {
      assert.strictEqual(profitCheck({ percent: NaN, flat: 0, price: 5000, delivery: 0, keptFromWithdrawal: 0 }), null);
      assert.strictEqual(profitCheck({ percent: 1.5, flat: 0, price: 0, delivery: 0, keptFromWithdrawal: 0 }), null);
      assert.strictEqual(profitCheck({ percent: 1.5, flat: 0, price: 5000, delivery: -1, keptFromWithdrawal: 0 }), null);
    });
  });

  describe('FEEPAGE-4: what the "Retry pending refunds" button says afterwards', () => {
    it('FEEPAGE-4: nothing was waiting', () => {
      assert.strictEqual(retryRefundsMessage({ tried: 0, refunded: 0 }), 'No refund is waiting.');
    });
    it('FEEPAGE-4b: every outcome is counted and named', () => {
      const t = retryRefundsMessage({ tried: 6, refunded: 2, waiting: 3, skipped: 1 });
      assert.match(t, /6 refunds/);
      assert.match(t, /2 finished/);
      assert.match(t, /3 with Paystack/);
      assert.match(t, /1 looked at too recently/);
    });
    it('FEEPAGE-4c: one refund is "1 refund", and outcomes that did not happen are left out', () => {
      assert.strictEqual(retryRefundsMessage({ tried: 1, refunded: 1, waiting: 0, skipped: 0 }), 'Went through 1 refund: 1 finished.');
    });
  });

  describe('FEEPAGE-5: the "money owed" report says only what its numbers show', () => {
    const base = { sellersWithMoney: 2, walletsNgn: 15500.5, ordersHeld: 3, heldForOrdersNgn: 34375, refundsCount: 6, refundsOnTheWayNgn: 22290,
      withdrawalsCount: 1, withdrawalsBeingSentNgn: 4950, owedNgn: 77115.5, partial: [] };
    it('FEEPAGE-5: Paystack holds less than is owed -> the gap is named, with what can make it look bigger than it is', () => {
      const r = moneyOwedReport(Object.assign({}, base, { paystackBalanceNgn: 30000, shortNgn: 47115.5 }));
      assert.strictEqual(r.kind, 'bad');
      assert.match(r.verdict, /47,115\.5 less/);
      assert.match(r.verdict, /topped up/);
      assert.strictEqual(r.lines[4][1], '₦77,115.5');
      assert.strictEqual(r.lines[5][1], '₦30,000');
    });
    it('FEEPAGE-5b: Paystack holds enough -> said plainly', () => {
      const r = moneyOwedReport(Object.assign({}, base, { paystackBalanceNgn: 100000, shortNgn: 0 }));
      assert.strictEqual(r.kind, 'ok');
      assert.match(r.verdict, /enough to cover/);
    });
    it('FEEPAGE-5c: Paystack\'s balance could not be read -> it is not shown as 0 and nothing is called enough or short', () => {
      const r = moneyOwedReport(Object.assign({}, base, { paystackBalanceNgn: null, shortNgn: null }));
      assert.strictEqual(r.kind, 'bad');
      assert.strictEqual(r.lines[5][1], 'could not be read');
      assert.doesNotMatch(r.verdict, /enough|less than/);
    });
    it('FEEPAGE-5d: a total that was cut off is never presented as complete, whatever the balance', () => {
      const r = moneyOwedReport(Object.assign({}, base, { paystackBalanceNgn: 99999999, shortNgn: 0, partial: ['seller wallets'] }));
      assert.strictEqual(r.kind, 'bad');
      assert.match(r.verdict, /Not complete/);
      assert.match(r.verdict, /seller wallets/);
      assert.doesNotMatch(r.verdict, /enough/);
    });
  });
});
