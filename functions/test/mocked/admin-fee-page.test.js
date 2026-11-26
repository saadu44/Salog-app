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
  const { settingSmallPrint, feesNotSetText, PAYSTACK_PRICES, profitCheck, retryRefundsMessage, moneyOwedReport, attentionMoreText, MONEY_NOT_SEEN } = loadAdminFeePage();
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

  // This block replaces the four tests the first version of the report came with. One of them
  // (FEEPAGE-5b) held the report to saying "Paystack is holding enough to cover everything that is
  // owed", in green, whenever Paystack's balance was the bigger number - and an independent review
  // pointed out what that is: a whole answer from a part of the picture. The page sees what Salog
  // owes and ONE place the money can be (Paystack's balance); it does not see the bank account
  // Paystack pays into, GIG's invoices or Paystack's own charges. So the wording is now held to the
  // opposite: it states the numbers, never calls them "enough", and always says what it cannot see.
  describe('FEEPAGE-5: the "money owed" report says what is owed, class by class, and never that Salog has enough', () => {
    const base = { state: 'COMPLETE', incomplete: [], partial: [], sellersWithMoney: 2, walletsNgn: 15500.5,
      withdrawalsCount: 1, withdrawalsBeingSentNgn: 4950, withdrawalFeesKeptNgn: 0,
      ordersHeld: 3, heldForOrdersNgn: 34375, held: { toSellersNgn: 31100, toGigNgn: 2500, salogFeeNgn: 775, gigOrders: 1, gigBookedNgn: 0, notAddingUp: 0 },
      refundsCount: 6, refundsOnTheWayNgn: 22290, refunds: { ordersNgn: 8560, orders: 2, removedItemsNgn: 2330, removedItems: 1, paymentsNgn: 11400, payments: 3, blueTicksNgn: 0, blueTicks: 0 },
      blueTicksNotTracked: { count: 0, ngn: 0 }, gig: { completedOrders: 0, collectedOnCompletedNgn: 0, refundedAfterBooking: 0, refundedAfterBookingNgn: 0 },
      owedNgn: 77115.5 };
    const withBalance = (over) => moneyOwedReport(Object.assign({}, base, over));
    const line = (r, start) => { const l = r.lines.find((x) => x[0].indexOf(start) === 0); assert.ok(l, 'no line starting "' + start + '"'); return l; };
    const sellersShort = { paystackBalanceNgn: 10000, shortForWithdrawalsNgn: 5500.5, shortNgn: 67115.5 };
    const lessThanAll = { paystackBalanceNgn: 30000, shortForWithdrawalsNgn: 0, shortNgn: 47115.5 };
    const moreThanAll = { paystackBalanceNgn: 100000, shortForWithdrawalsNgn: 0, shortNgn: 0 };
    const unreadable = { paystackBalanceNgn: null, shortForWithdrawalsNgn: null, shortNgn: null };
    const cutOff = { paystackBalanceNgn: 99999999, shortForWithdrawalsNgn: 0, shortNgn: 0, state: 'INCOMPLETE', incomplete: ['seller wallets'], partial: ['seller wallets'] };

    it('FEEPAGE-5: every class of money is its own line, and what is held for unfinished orders is shown divided three ways', () => {
      const r = withBalance(lessThanAll);
      assert.deepStrictEqual(line(r, 'Sellers can withdraw now (2 with money)').slice(1), ['₦15,500.5', 0]);
      assert.deepStrictEqual(line(r, 'Withdrawals being sent (1)').slice(1), ['₦4,950', 0]);
      assert.deepStrictEqual(line(r, 'Held for orders not finished (3)').slice(1), ['₦34,375', 0]);
      assert.deepStrictEqual(line(r, 'if they finish: to the sellers').slice(1), ['₦31,100', 1]);
      assert.deepStrictEqual(line(r, 'if they finish: to GIG Logistics, for delivery (1 order)').slice(1), ['₦2,500', 1]);
      assert.deepStrictEqual(line(r, 'if they finish: your own fee').slice(1), ['₦775', 1]);
      assert.deepStrictEqual(line(r, 'On its way back to buyers (6)').slice(1), ['₦22,290', 0]);
      assert.deepStrictEqual(line(r, 'orders cancelled (2)').slice(1), ['₦8,560', 1]);
      assert.deepStrictEqual(line(r, 'items sellers could not supply (1)').slice(1), ['₦2,330', 1]);
      assert.deepStrictEqual(line(r, 'payments that never became an order (3)').slice(1), ['₦11,400', 1]);
      assert.deepStrictEqual(line(r, 'blue-tick payments (0)').slice(1), ['₦0', 1]);
      assert.deepStrictEqual(line(r, 'Not yours to keep right now, in all').slice(1), ['₦77,115.5', 0]);
      assert.deepStrictEqual(line(r, 'Paystack\'s balance').slice(1), ['₦30,000', 0]);
    });
    it('FEEPAGE-5b: sellers could withdraw more than Paystack\'s balance -> that, and only that, is called a shortfall: withdrawals would fail', () => {
      const r = withBalance(sellersShort);
      assert.strictEqual(r.kind, 'bad');
      assert.match(r.verdict, /Sellers can withdraw ₦15,500\.5 today and Paystack's balance is ₦10,000/);
      assert.match(r.verdict, /₦5,500\.5 could not be sent/);
      assert.match(r.verdict, /top it up/);
    });
    it('FEEPAGE-5c: the balance covers the sellers but is less than everything listed -> the difference is stated, as a caution, with why it does not by itself mean money is missing', () => {
      const r = withBalance(lessThanAll);
      assert.strictEqual(r.kind, 'warn');
      assert.match(r.verdict, /₦47,115\.5 less than everything listed above/);
      assert.match(r.verdict, /does not mean money is missing/);
      assert.match(r.verdict, /bank account/);
    });
    it('FEEPAGE-5d: the balance is more than everything listed -> the two numbers are stated; it is NOT called enough, covered or safe, and it is not green', () => {
      const r = withBalance(moreThanAll);
      assert.strictEqual(r.kind, 'plain');
      assert.strictEqual(r.verdict, 'Paystack\'s balance (₦100,000) is more than everything listed above (₦77,115.5).');
      assert.doesNotMatch(r.verdict, /enough|cover|safe|solvent|healthy|all is well/i);
    });
    it('FEEPAGE-5e: whatever the numbers say, the report is never shown as "ok", and it always says what it cannot see', () => {
      for (const over of [sellersShort, lessThanAll, moreThanAll, unreadable, cutOff]) {
        const r = withBalance(over);
        assert.notStrictEqual(r.kind, 'ok', JSON.stringify(over));
        assert.strictEqual(r.notSeen, MONEY_NOT_SEEN);
        assert.doesNotMatch(r.verdict, /enough to cover|solvent/i);
      }
      assert.match(MONEY_NOT_SEEN, /^This is not a check of whether Salog has enough money\./);
      for (const unseen of [/bank account Paystack pays into/, /GIG Logistics has invoiced or been paid/, /Paystack keeps as its own charges/, /chargeback that is not decided/]) assert.match(MONEY_NOT_SEEN, unseen);
    });
    it('FEEPAGE-5f: Paystack\'s balance could not be read -> it is not shown as 0, and nothing is compared with anything', () => {
      const r = withBalance(unreadable);
      assert.strictEqual(r.kind, 'bad');
      assert.strictEqual(line(r, 'Paystack\'s balance')[1], 'could not be read');
      assert.doesNotMatch(r.verdict, /more than|less than|could not be sent/);
    });
    it('FEEPAGE-5g: a list that was cut off at its cap is named, and no comparison is made however large the balance is', () => {
      const r = withBalance(cutOff);
      assert.strictEqual(r.kind, 'bad');
      assert.match(r.verdict, /^Not complete/);
      assert.match(r.verdict, /seller wallets/);
      assert.match(r.verdict, /at least the totals above/);
      assert.doesNotMatch(r.verdict, /more than everything/);
    });
    it('FEEPAGE-5h: with nothing unusual there are no notes at all', () => {
      assert.deepStrictEqual(withBalance(lessThanAll).notes, []);
    });
    it('FEEPAGE-5i: each thing worth knowing gets its own note, only when there is something to say', () => {
      const r = withBalance(Object.assign({}, lessThanAll, { withdrawalFeesKeptNgn: 50,
        held: Object.assign({}, base.held, { gigBookedNgn: 1500, notAddingUp: 2 }),
        gig: { completedOrders: 4, collectedOnCompletedNgn: 6000, refundedAfterBooking: 1, refundedAfterBookingNgn: 1800 },
        blueTicksNotTracked: { count: 3, ngn: 4500 } }));
      assert.strictEqual(r.notes.length, 6);
      const has = (re) => assert.ok(r.notes.some((n) => re.test(n)), String(re));
      has(/₦50 more was kept as your withdrawal fee/);
      has(/already been booked for ₦1,500 of the delivery money held above/);
      has(/2 orders held above have numbers that do not add up/);
      has(/on 4 finished orders so far Salog kept ₦6,000 of delivery fees to pay GIG with/);
      has(/not recorded in Salog - compare this with GIG's invoices/);
      has(/1 parcel was booked with GIG Logistics for orders that were then refunded\. GIG is still owed for that trip \(about ₦1,800/);
      has(/3 blue-tick payments \(₦4,500\) were marked "to give back" before Salog kept track of these refunds\. They are not in the totals above/);
    });
    it('FEEPAGE-5j: an answer from a server that does not send the parts yet still shows the classes, with nothing invented', () => {
      const r = moneyOwedReport({ sellersWithMoney: 1, walletsNgn: 100, ordersHeld: 0, heldForOrdersNgn: 0, refundsCount: 0, refundsOnTheWayNgn: 0, withdrawalsCount: 0, withdrawalsBeingSentNgn: 0, owedNgn: 100, partial: [], paystackBalanceNgn: 500, shortNgn: 0 });
      assert.strictEqual(line(r, 'Sellers can withdraw now (1 with money)')[1], '₦100');
      assert.strictEqual(line(r, 'if they finish: to the sellers')[1], '₦0');
      assert.strictEqual(r.kind, 'plain');
      assert.deepStrictEqual(r.notes, []);
    });
  });

  describe('FEEPAGE-6: a list on the Money check page that stopped at its limit says that there are more', () => {
    it('FEEPAGE-6: nothing more -> nothing is said', () => {
      assert.deepStrictEqual(attentionMoreText({ orderRefunds: false, paymentRefunds: false, chargebacks: false }, 50), { refunds: '', chargebacks: '' });
      assert.deepStrictEqual(attentionMoreText(undefined, 50), { refunds: '', chargebacks: '' });
    });
    it('FEEPAGE-6b: more refunds of either kind -> said under the refunds, with how many are shown', () => {
      assert.match(attentionMoreText({ orderRefunds: true }, 50).refunds, /Only the first 50 of each kind are shown here\. There are more/);
      assert.match(attentionMoreText({ paymentRefunds: true }, 50).refunds, /Only the first 50/);
      assert.strictEqual(attentionMoreText({ paymentRefunds: true }, 50).chargebacks, '');
    });
    it('FEEPAGE-6c: more chargebacks -> said under the chargebacks, with where all of them can be seen', () => {
      const t = attentionMoreText({ chargebacks: true }, 50);
      assert.match(t.chargebacks, /Only the first 50 are shown here\. There are more - see Disputes in your Paystack dashboard/);
      assert.strictEqual(t.refunds, '');
    });
  });
});
