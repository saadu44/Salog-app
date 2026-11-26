'use strict';
// The admin's ESCROW CHECK (POST /api/admin/jobs/escrow-check, buildEscrowCheck() in index.js):
// Salog's own records against each other - what the orders say about the money held for them, against
// what the sellers' ledgers say was paid out. An order's money leaves escrow one way only: to the
// seller (a ledger entry under the order's own id), or back to the buyer. Asked for by an independent
// review ("escrow liability reconciliation ... clearly distinguish seller wallet liabilities, GIG
// delivery obligations, pending refunds ... and Salog's own fees").
//
// These tests run the REAL function, extracted from the current index.js (../support/moneyChecksModule.js).
// MOCKED: Firestore is the stand-in in ../support/mockFirestore.js. Paystack is never asked by this
// check - the stand-in here fails the test if it is.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildMoneyChecksModule } = require('../support/moneyChecksModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');

const DAY = 24 * 3600 * 1000;
// Fixed days, so that nothing here depends on the day the tests are run: 1 to 25 November 2026.
const DAYS = { fromMs: Date.UTC(2026, 10, 1), toMs: Date.UTC(2026, 10, 25) };
const inDays = Date.UTC(2026, 10, 20), beforeDays = Date.UTC(2026, 9, 1);
let n = 0;

function world() {
  const docs = {};
  const w = {
    docs,
    // goods 4,900 + fee 100 = 5,000, the seller delivers: the seller is owed 4,900
    order(escrowStatus, extra = {}) {
      const id = `ORD-${1764000000000 + (++n)}-AB12CD34`;
      docs[`orders/${id}`] = Object.assign({ buyerId: 'b', sellerId: 'seller1', paystackReference: id, subtotalNgn: 4900, deliveryFeeNgn: 0, escrowFeeNgn: 100, totalNgn: 5000, escrowStatus },
        escrowStatus === 'RELEASED' ? { status: 'COMPLETED', releasedAt: inDays } : {}, ['REFUND_PENDING', 'REFUNDED'].includes(escrowStatus) ? { status: 'CANCELLED', cancelledAt: inDays } : {}, extra);
      return id;
    },
    // goods 4,000 + GIG delivery 1,500 + fee 100 = 5,600: the seller is owed 4,000, GIG 1,500
    gigOrder(escrowStatus, extra = {}) { return w.order(escrowStatus, Object.assign({ shipViaGigLogistics: true, subtotalNgn: 4000, deliveryFeeNgn: 1500, totalNgn: 5600 }, extra)); },
    // the seller's ledger entry for an order, as releaseOrder() writes it
    paid(orderId, amountNgn, extra = {}) {
      const o = docs[`orders/${orderId}`];
      docs[`vendor_wallets/${o.sellerId}/ledger/${orderId}`] = Object.assign({ sellerId: o.sellerId, type: 'ESCROW_RELEASE', direction: 'CREDIT', amountKobo: Math.round(amountNgn * 100), orderId, status: 'COMPLETED', createdAt: inDays }, extra);
    },
    async check(days = DAYS, tweak) {
      const db = makeMockFirestore(docs);
      if (tweak) tweak(db);
      const before = JSON.stringify([...db._store]);
      const report = await buildMoneyChecksModule(db, async (method, urlPath) => { throw new Error('the escrow check must not ask Paystack anything: ' + method + ' ' + urlPath); }).buildEscrowCheck(days);
      return { report, changed: JSON.stringify([...db._store]) !== before };
    },
  };
  return w;
}
const whats = (report) => report.findings.map((f) => f.severity + ' ' + f.what);
const only = (report) => { assert.strictEqual(report.findings.length, 1, 'exactly one finding, got: ' + JSON.stringify(whats(report))); return report.findings[0]; };

describe('Escrow check: orders against sellers\' ledgers', () => {
  describe('ECHECK-1: when the records agree', () => {
    it('ECHECK-1: held, in dispute, being refunded, refunded, released (by the buyer, and by an admin\'s decision) -> CLEAN, each counted', async () => {
      const w = world();
      w.order('LOCKED'); w.order('DISPUTED'); w.order('REFUND_PENDING'); w.order('REFUNDED');
      w.paid(w.order('RELEASED'), 4900);
      w.paid(w.order('RELEASED'), 4900, { type: 'DISPUTE_RELEASE' });
      w.paid(w.gigOrder('RELEASED'), 4000);
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'CLEAN', JSON.stringify(report.findings));
      assert.strictEqual(report.summary.clean, true);
      assert.deepStrictEqual(report.coverage, { truncated: [], held: 2, beingRefunded: 1, refunded: 1, released: 3, agreed: 7, paidUnderOlderGigRule: 0 });
    });
    it('ECHECK-1b: what is held is added up by class - to sellers, to GIG Logistics, Salog\'s own fee - and the three make the total', async () => {
      const w = world(); w.order('LOCKED'); w.gigOrder('LOCKED'); w.gigOrder('DISPUTED'); w.order('REFUND_PENDING'); w.paid(w.order('RELEASED'), 4900);
      const { report } = await w.check();
      assert.deepStrictEqual(report.held, { totalKobo: 1620000, toSellersKobo: 1290000, toGigKobo: 300000, salogFeeKobo: 30000 });
      assert.strictEqual(report.held.toSellersKobo + report.held.toGigKobo + report.held.salogFeeKobo, report.held.totalKobo);
    });
    it('ECHECK-1c: nothing at all -> CLEAN', async () => {
      assert.strictEqual((await world().check()).report.summary.state, 'CLEAN');
    });
  });

  describe('ECHECK-2: the records disagree', () => {
    it('ECHECK-2: an order still HELD whose seller\'s ledger already shows it paid -> HIGH (it would be paid again on release)', async () => {
      for (const es of ['LOCKED', 'DISPUTED']) {
        const w = world(); const id = w.order(es); w.paid(id, 4900);
        const { report } = await w.check();
        assert.strictEqual(report.summary.state, 'MISMATCH');
        const f = only(report);
        assert.strictEqual(f.severity + ' ' + f.what, 'HIGH HELD_BUT_SELLER_ALREADY_PAID', es);
        assert.deepStrictEqual([f.orderId, f.sellerId, f.escrowStatus, f.paidKobo, f.totalKobo], [id, 'seller1', es, 490000, 500000]);
      }
    });
    it('ECHECK-2b: an order refunded, or being refunded, whose seller was also paid -> HIGH (both sides have the money)', async () => {
      for (const es of ['REFUND_PENDING', 'REFUNDED']) {
        const w = world(); const id = w.order(es); w.paid(id, 4900);
        const f = only((await w.check()).report);
        assert.strictEqual(f.severity + ' ' + f.what, 'HIGH REFUNDED_AND_SELLER_PAID', es);
        assert.strictEqual(f.orderId, id);
      }
    });
    it('ECHECK-2c: an order marked RELEASED with nothing in the seller\'s ledger -> HIGH', async () => {
      const w = world(); const id = w.order('RELEASED');
      const f = only((await w.check()).report);
      assert.strictEqual(f.severity + ' ' + f.what, 'HIGH RELEASED_BUT_NOT_IN_THE_LEDGER');
      assert.deepStrictEqual([f.orderId, f.sellerKobo], [id, 490000]);
    });
    it('ECHECK-2d: the ledger shows a different amount from what the order gives the seller -> HIGH, with both', async () => {
      const w = world(); const id = w.order('RELEASED'); w.paid(id, 5000);   // the fee was paid out too
      const f = only((await w.check()).report);
      assert.strictEqual(f.severity + ' ' + f.what, 'HIGH SELLER_PAID_A_DIFFERENT_AMOUNT');
      assert.deepStrictEqual([f.orderId, f.paidKobo, f.sellerKobo], [id, 500000, 490000]);
    });
    it('ECHECK-2e: an order whose own numbers do not add up (goods + delivery + fee is not its total) -> MEDIUM, whatever its state', async () => {
      const w = world(); const id = w.order('LOCKED', { subtotalNgn: 4000 });
      const f = only((await w.check()).report);
      assert.strictEqual(f.severity + ' ' + f.what, 'MEDIUM ORDER_NUMBERS_DO_NOT_ADD_UP');
      assert.strictEqual(f.orderId, id);
    });
    it('ECHECK-2f: HIGH comes before MEDIUM', async () => {
      const w = world(); w.order('LOCKED', { subtotalNgn: 4000 }); w.order('RELEASED');
      const { report } = await w.check();
      assert.deepStrictEqual(report.findings.map((f) => f.severity), ['HIGH', 'MEDIUM']);
      assert.deepStrictEqual([report.summary.high, report.summary.medium, report.summary.low], [1, 1, 0]);
    });
  });

  describe('ECHECK-3: orders shipped by GIG Logistics', () => {
    it('ECHECK-3: released since 13 November 2026 - the seller is owed the goods only; delivery paid out too is a difference', async () => {
      const w = world(); const id = w.gigOrder('RELEASED'); w.paid(id, 5500);
      const f = only((await w.check()).report);
      assert.strictEqual(f.severity + ' ' + f.what, 'HIGH SELLER_PAID_A_DIFFERENT_AMOUNT');
      assert.deepStrictEqual([f.paidKobo, f.sellerKobo], [550000, 400000]);
    });
    it('ECHECK-3b: released BEFORE 13 November 2026 - total minus fee was the rule of that day: counted, not a difference', async () => {
      const w = world(); w.paid(w.gigOrder('RELEASED', { releasedAt: Date.UTC(2026, 10, 10) }), 5500);
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'CLEAN');
      assert.strictEqual(report.coverage.paidUnderOlderGigRule, 1);
    });
    it('ECHECK-3c: the older rule excuses that one amount only, and GIG orders only', async () => {
      const gig = world(); gig.paid(gig.gigOrder('RELEASED', { releasedAt: Date.UTC(2026, 10, 10) }), 5600);
      assert.deepStrictEqual(whats((await gig.check()).report), ['HIGH SELLER_PAID_A_DIFFERENT_AMOUNT']);
      const own = world(); own.paid(own.order('RELEASED', { releasedAt: Date.UTC(2026, 10, 10), deliveryFeeNgn: 500, subtotalNgn: 4400 }), 4900);
      const r = (await own.check()).report;   // a seller who delivers himself is owed goods + delivery under either rule
      assert.strictEqual(r.summary.state, 'CLEAN');
      assert.strictEqual(r.coverage.paidUnderOlderGigRule, 0);
    });
  });

  describe('ECHECK-4: what could not be checked is never passed over', () => {
    it('ECHECK-4: a ledger entry written before 22 November 2026 (amountNgn only) is still read', async () => {
      const ok = world(); const a = ok.order('RELEASED');
      ok.docs[`vendor_wallets/seller1/ledger/${a}`] = { type: 'ESCROW_RELEASE', amountNgn: 4900, orderId: a, createdAt: inDays };
      assert.strictEqual((await ok.check()).report.summary.state, 'CLEAN');
      const off = world(); const b = off.order('RELEASED');
      off.docs[`vendor_wallets/seller1/ledger/${b}`] = { type: 'ESCROW_RELEASE', amountNgn: 4500, orderId: b, createdAt: inDays };
      assert.deepStrictEqual(whats((await off.check()).report), ['HIGH SELLER_PAID_A_DIFFERENT_AMOUNT']);
    });
    it('ECHECK-4b: a ledger entry with no amount in it -> named as not checked, state INCOMPLETE', async () => {
      const w = world(); const id = w.order('RELEASED');
      w.docs[`vendor_wallets/seller1/ledger/${id}`] = { type: 'ESCROW_RELEASE', orderId: id };
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'order', id, why: 'LEDGER_ENTRY_HAS_NO_AMOUNT' }]);
      assert.strictEqual(report.coverage.agreed, 0);
    });
    it('ECHECK-4c: an order with no seller on it -> named as not checked', async () => {
      const w = world(); const id = w.order('LOCKED', { sellerId: '' });
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'order', id, why: 'NO_SELLER_ON_THE_ORDER' }]);
    });
    it('ECHECK-4c2: a seller id that could not name a wallet (it has a "/" in it) is treated the same way - never used as a place to read from', async () => {
      const w = world(); const id = w.order('LOCKED', { sellerId: 'x/ledger/y/z' });
      const reads = [];
      const { report } = await w.check(DAYS, (db) => { db.onGet = async (p) => { reads.push(p); }; });
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'order', id, why: 'NO_SELLER_ON_THE_ORDER' }]);
      assert.deepStrictEqual(report.errors, []);
      assert.deepStrictEqual(reads, []);
    });
    it('ECHECK-4d: one seller\'s ledger cannot be read -> ERROR, and every other order is still checked', async () => {
      const w = world(); const bad = w.order('LOCKED'); w.order('RELEASED');
      const { report } = await w.check(DAYS, (db) => { db.onGet = async (p) => { if (p === `vendor_wallets/seller1/ledger/${bad}`) throw new Error('UNAVAILABLE'); }; });
      assert.strictEqual(report.summary.state, 'ERROR');
      assert.deepStrictEqual(report.errors, [{ stage: 'read a seller\'s ledger', orderId: bad, message: 'UNAVAILABLE' }]);
      assert.deepStrictEqual(whats(report), ['HIGH RELEASED_BUT_NOT_IN_THE_LEDGER']);
    });
    it('ECHECK-4e: more orders held than one run reads (2,001) -> named, INCOMPLETE - and 2,000 of them are checked', async () => {
      const w = world(); for (let i = 0; i < 2001; i++) w.order('LOCKED');
      const { report } = await w.check();
      assert.deepStrictEqual(report.coverage.truncated, ['orders being held']);
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.strictEqual(report.coverage.held, 2000);
      assert.strictEqual(report.held.totalKobo, 2000 * 500000);
    });
  });

  describe('ECHECK-5: which orders are looked at', () => {
    it('ECHECK-5: held and being-refunded orders are all looked at, however old; released and refunded ones only for the days asked about', async () => {
      const w = world();
      const oldHeld = w.order('LOCKED', { createdAt: beforeDays }); w.paid(oldHeld, 4900);                          // old, still held: looked at
      const oldRefunding = w.order('REFUND_PENDING', { cancelledAt: beforeDays }); w.paid(oldRefunding, 4900);      // old, still being refunded: looked at
      w.order('RELEASED', { releasedAt: beforeDays });                                                               // released before these days, no entry: not looked at
      w.paid(w.order('REFUNDED', { cancelledAt: beforeDays }), 4900);                                                // refunded before these days: not looked at
      const { report } = await w.check();
      assert.deepStrictEqual(report.findings.map((f) => f.orderId).sort(), [oldHeld, oldRefunding].sort());
      assert.deepStrictEqual([report.coverage.held, report.coverage.beingRefunded, report.coverage.refunded, report.coverage.released], [1, 1, 0, 0]);
    });
    it('ECHECK-5b: an order is checked once, whichever lists it is in', async () => {
      const w = world(); w.order('REFUND_PENDING');   // in "being refunded" and in "cancelled in these days"
      const { report } = await w.check();
      assert.strictEqual(report.coverage.beingRefunded, 1);
      assert.strictEqual(report.coverage.agreed, 1);
    });
  });

  describe('ECHECK-6: it only reads', () => {
    it('ECHECK-6: with every kind of difference present, not one document is changed, and Paystack is not asked anything', async () => {
      const w = world();
      w.paid(w.order('LOCKED'), 4900); w.paid(w.order('REFUNDED'), 4900); w.order('RELEASED'); w.paid(w.order('RELEASED'), 1); w.order('DISPUTED', { subtotalNgn: 1 });
      const { report, changed } = await w.check();
      assert.strictEqual(report.summary.state, 'MISMATCH');
      assert.strictEqual(report.findings.length, 5);
      assert.strictEqual(changed, false, 'the database is exactly as it was');
    });
    it('ECHECK-6b: the route - the last 30 days unless told otherwise, 31 days at most, and the report as the answer', async () => {
      const w = world(); w.order('RELEASED', { releasedAt: Date.now() - DAY });
      const mod = buildMoneyChecksModule(makeMockFirestore(w.docs));
      const res = makeRes(); await mod.escrowRoute(makeReq('admin1', {}), res);
      assert.strictEqual(res._status, 200);
      assert.strictEqual(res._body.ok, true);
      assert.deepStrictEqual(whats(res._body.report), ['HIGH RELEASED_BUT_NOT_IN_THE_LEDGER']);
      assert.ok(Math.abs((res._body.report.toMs - res._body.report.fromMs) - 30 * DAY) < 1000);
      const bad = makeRes(); await mod.escrowRoute(makeReq('admin1', { fromMs: Date.now() - 32 * DAY }), bad);
      assert.strictEqual(bad._status, 400);
      const named = makeRes(); await mod.escrowRoute(makeReq('admin1', { fromMs: Date.now() - 10 * DAY, toMs: Date.now() - 5 * DAY }), named);
      assert.strictEqual(named._body.report.summary.state, 'CLEAN', 'the order released yesterday is outside the days named');
    });
  });
});
