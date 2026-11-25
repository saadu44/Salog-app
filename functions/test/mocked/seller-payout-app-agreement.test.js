'use strict';
// The server pays the seller; the app only shows the seller what they will be paid. Two programs,
// one rule - and they came apart once: from 13 November 2026 the server kept the delivery fee of an
// order shipped by GIG Logistics (Salog pays GIG with it), while three screens of the app went on
// showing the seller "total - fee", delivery fee included.
//
// So the rule now sits in ONE table of hand-worked cases, ../fixtures/seller-payout-cases.txt, read
// by two tests:
//   - this one runs the REAL sellerPayoutNgn() of the current functions/index.js over every line;
//   - app/src/test/java/com/example/util/OrderMoneyTest.kt runs the app's copy (OrderMoney.kt) over
//     the same lines.
// Change the server's rule and this test fails until the table is changed; change the table and the
// app's test fails until the app follows.
//
// No live service is involved: sellerPayoutNgn() is plain arithmetic on an order's own numbers.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');
const { loadFreshModule } = require('../support/httpHarness');

const TABLE_PATH = path.join(__dirname, '..', 'fixtures', 'seller-payout-cases.txt');
const APP_RULE_PATH = path.join(__dirname, '..', '..', '..', 'app', 'src', 'main', 'java', 'com', 'example', 'util', 'OrderMoney.kt');
const APP_TEST_PATH = path.join(__dirname, '..', '..', '..', 'app', 'src', 'test', 'java', 'com', 'example', 'util', 'OrderMoneyTest.kt');

// One case per line: goods, delivery, fee, shippedByGig (yes/no), sellerIsPaid. '#' starts a comment.
function readTable() {
  return fs.readFileSync(TABLE_PATH, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')).map((line) => {
    const p = line.split(/\s+/);
    assert.strictEqual(p.length, 5, `cannot read this line of the table: ${line}`);
    assert.ok(p[3] === 'yes' || p[3] === 'no', `shippedByGig must be yes or no: ${line}`);
    const [goods, delivery, fee, , sellerIsPaid] = p.map(Number);
    for (const n of [goods, delivery, fee, sellerIsPaid]) assert.ok(Number.isFinite(n) && n >= 0, `not an amount in: ${line}`);
    return { line, goods, delivery, fee, gig: p[3] === 'yes', sellerIsPaid };
  });
}
const kobo = (n) => Math.round(n * 100) / 100;
// The order as the server stores it at checkout (onChargeSuccess): the four amounts side by side.
const orderOf = (c) => ({ subtotalNgn: c.goods, deliveryFeeNgn: c.delivery, escrowFeeNgn: c.fee, totalNgn: kobo(c.goods + c.delivery + c.fee), shipViaGigLogistics: c.gig });

describe('What the seller is paid: the server and the app go by one table', () => {
  const { sellerPayoutNgn } = loadFreshModule(
    [extractBetween(readIndexSource(), 'function sellerPayoutNgn', '\nasync function releaseOrder', INDEX_JS_PATH)], {}, ['sellerPayoutNgn']);
  const table = readTable();

  it('PAYOUT-TABLE-1: the table holds enough cases, of both kinds, with and without a fee and a delivery fee', () => {
    assert.ok(table.length >= 12, `only ${table.length} cases`);
    assert.ok(table.some((c) => c.gig) && table.some((c) => !c.gig));
    assert.ok(table.some((c) => c.fee === 0) && table.some((c) => c.fee > 0));
    assert.ok(table.some((c) => c.delivery === 0) && table.some((c) => c.delivery > 0));
    assert.ok(table.some((c) => c.gig && c.delivery > 0), 'a GIG order WITH a delivery fee is the case that went wrong');
  });

  it('PAYOUT-TABLE-2: the server\'s own sellerPayoutNgn() pays exactly the amount in the table, for every line', () => {
    for (const c of table) assert.strictEqual(sellerPayoutNgn(orderOf(c)), c.sellerIsPaid, c.line);
  });

  it('PAYOUT-TABLE-3: on a GIG order with a delivery fee, "total - fee" (what the app\'s screens used to show) is NOT what the server pays - it is more, by the delivery fee', () => {
    const c = table.find((x) => x.gig && x.delivery > 0);
    const o = orderOf(c);
    assert.strictEqual(kobo(o.totalNgn - o.escrowFeeNgn) - sellerPayoutNgn(o), c.delivery, c.line);
  });

  it('PAYOUT-TABLE-4: the app\'s rule and the app\'s test are where this table says they are, and the test reads this table', () => {
    assert.ok(fs.existsSync(APP_RULE_PATH), 'OrderMoney.kt has moved - the table\'s header and this test name it');
    assert.match(fs.readFileSync(APP_RULE_PATH, 'utf8'), /fun sellerPayoutNgn\(totalNgn: Double, escrowFeeNgn: Double, deliveryFeeNgn: Double, shipViaGigLogistics: Boolean\): Double/);
    assert.match(fs.readFileSync(APP_TEST_PATH, 'utf8'), /functions\/test\/fixtures\/seller-payout-cases\.txt/, 'OrderMoneyTest.kt no longer reads the shared table');
  });
});
