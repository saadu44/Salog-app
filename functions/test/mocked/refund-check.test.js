'use strict';
// The admin's REFUND CHECK (POST /api/admin/jobs/refund-check, buildRefundCheck() in index.js): what
// Salog's records say about refunds, against what Paystack's refund records say - in both directions.
// It was asked for by an independent review ("compare Paystack's actual refund records/statuses and
// amounts against Salog's refund obligations; do not change balances or order states on a mismatch").
//
// These tests run the REAL function, extracted from the current index.js (../support/moneyChecksModule.js).
// MOCKED: Firestore is the stand-in in ../support/mockFirestore.js; Paystack is a stand-in that answers
// from tables the test supplies. The shape of Paystack's real refund records is taken from its
// documentation, not from a live account - see the final report for what that leaves unproven.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildMoneyChecksModule, paystackWithRefunds } = require('../support/moneyChecksModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');

const DAY = 24 * 3600 * 1000;
const NOW = Date.now(), DAYS = { fromMs: NOW - 30 * DAY, toMs: NOW };
const inDays = NOW - 3 * DAY, before = NOW - 60 * DAY;
let n = 0;
const payRef = () => `ORD-${1764000000000 + (++n)}-AB12CD34`;
const refundRef = (kind, pay) => `${kind}_${pay}_${String(n).padStart(16, '0')}`;

// One world: Salog's documents, and Paystack's tables beside them.
function world() {
  const docs = {}, byReference = {}, listed = [], transactions = {};
  const w = {
    docs, byReference, listed, transactions,
    // an order whose whole payment is going back. salog: 'DONE' | 'WITH_PAYSTACK' | 'OWED' | 'OWED_DEAD'. paystack: a status, 'none', or a record.
    order(salog, paystack, extra = {}) {
      const id = payRef(), reference = extra.refundReference === undefined ? refundRef('refund', id) : extra.refundReference;
      docs[`orders/${id}`] = Object.assign({ buyerId: 'b', sellerId: 's', paystackReference: id, totalNgn: 5000, escrowFeeNgn: 100, status: 'CANCELLED', cancelledAt: inDays,
        escrowStatus: salog === 'DONE' ? 'REFUNDED' : 'REFUND_PENDING', refundReference: reference, refundInFlight: salog === 'WITH_PAYSTACK', refundReferenceFailed: salog === 'OWED_DEAD' }, extra);
      w.paystackSays(reference, paystack, 500000);
      return { id, reference };
    },
    checkout(salog, paystack, extra = {}) {
      const id = payRef(), reference = refundRef('ckoutrefund', id);
      docs[`pending_checkouts/${id}`] = Object.assign({ buyerId: 'b', totalKobo: 300000, paidKobo: 300000, refundReference: reference,
        status: salog === 'DONE' ? 'REFUNDED' : 'REFUND_FAILED', refundInFlight: salog === 'WITH_PAYSTACK', refundReferenceFailed: salog === 'OWED_DEAD' }, salog === 'DONE' ? { refundedAt: inDays } : {}, extra);
      w.paystackSays(reference, paystack, 300000);
      return { id, reference };
    },
    // an order that goes ahead, with one removed item's refund
    item(salog, paystack, extra = {}) {
      const id = payRef(), reference = refundRef('itemrefund', id);
      docs[`orders/${id}`] = Object.assign({ buyerId: 'b', sellerId: 's', paystackReference: id, totalNgn: 3500, escrowFeeNgn: 100, status: 'ACCEPTED', escrowStatus: 'LOCKED',
        pendingItemRefundAt: inDays, pendingItemRefundReference: reference, pendingItemRefundKobo: salog === 'DONE' ? 0 : 150000,
        pendingItemRefundInFlight: salog === 'WITH_PAYSTACK', pendingItemRefundReferenceFailed: salog === 'OWED_DEAD' }, salog === 'DONE' ? { itemRefundedKobo: 150000 } : {}, extra);
      w.paystackSays(reference, paystack, 150000);
      return { id, reference };
    },
    paystackSays(reference, paystack, amount) {
      if (!reference || paystack === 'none' || paystack === undefined) return;
      byReference[reference] = typeof paystack === 'string' && paystack !== 'unreachable' ? { reference, status: paystack, amount } : paystack;
    },
    // a refund in Paystack's own list for these days
    lists(payment, amount, status = 'processed', extra = {}) { listed.push(Object.assign({ id: 9000 + listed.length, transaction_reference: payment, amount, status }, extra)); },
    async check(days = DAYS) {
      const db = makeMockFirestore(docs), p = paystackWithRefunds({ byReference, listed, transactions });
      const before_ = JSON.stringify([...db._store]);
      const realError = console.error; console.error = () => {};
      let report;
      try { report = await buildMoneyChecksModule(db, p.impl).buildRefundCheck(days); } finally { console.error = realError; }
      return { report, asked: p.asked, changed: JSON.stringify([...db._store]) !== before_ };
    },
  };
  return w;
}
const whats = (report) => report.findings.map((f) => f.severity + ' ' + f.what);
const only = (report) => { assert.strictEqual(report.findings.length, 1, 'exactly one finding, got: ' + JSON.stringify(whats(report))); return report.findings[0]; };

describe('Refund check: Salog\'s refunds against Paystack\'s refund records', () => {
  describe('RCHECK-1: when the two sides agree', () => {
    it('RCHECK-1: finished, on its way, a payment with no order, a removed item - all the same on both sides -> CLEAN', async () => {
      const w = world();
      const a = w.order('DONE', 'processed'), b = w.order('WITH_PAYSTACK', 'pending'), c = w.checkout('DONE', 'processed'), d = w.item('WITH_PAYSTACK', 'processing');
      w.lists(a.id, 500000); w.lists(b.id, 500000, 'pending'); w.lists(c.id, 300000); w.lists(d.id, 150000, 'processing');
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'CLEAN');
      assert.strictEqual(report.summary.clean, true);
      assert.deepStrictEqual(report.findings, []);
      assert.strictEqual(report.coverage.salogRefunds, 4);
      assert.strictEqual(report.coverage.askedAbout, 4);
      assert.strictEqual(report.coverage.agreed, 4);
      assert.strictEqual(report.coverage.paystackRefunds, 4);
      assert.strictEqual(report.coverage.paystackPayments, 4);
    });
    it('RCHECK-1b: nothing to check at all -> CLEAN, having asked Paystack for its list', async () => {
      const { report, asked } = await world().check();
      assert.strictEqual(report.summary.state, 'CLEAN');
      assert.strictEqual(asked.length, 1);
      assert.match(asked[0], /^GET \/refund\?from=.*&to=.*&perPage=100&page=1$/);
    });
    it('RCHECK-1c: a refund Paystack has not taken yet, which Salog knows is still owed -> no finding; it is counted as not yet at Paystack', async () => {
      const w = world(); w.order('OWED', 'none');
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'CLEAN');
      assert.strictEqual(report.coverage.notYetAtPaystack, 1);
    });
    it('RCHECK-1d: a reference Salog holds to be dead, and Paystack says failed -> agreed', async () => {
      const w = world(); w.order('OWED_DEAD', 'failed'); w.checkout('OWED_DEAD', 'failed'); w.item('OWED_DEAD', 'failed');
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'CLEAN');
      assert.strictEqual(report.coverage.agreed, 3);
    });
    it('RCHECK-1e: an order refunded before these days is not asked about; one still being refunded is, however old', async () => {
      const w = world();
      w.order('DONE', 'failed', { cancelledAt: before });            // would be a finding if it were looked at
      const old = w.order('WITH_PAYSTACK', 'pending', { cancelledAt: before });
      const { report, asked } = await w.check();
      assert.strictEqual(report.summary.state, 'CLEAN');
      assert.deepStrictEqual(asked.filter((x) => x.includes('reference=')), ['GET /refund?reference=' + encodeURIComponent(old.reference)]);
    });
  });

  describe('RCHECK-2: the two sides say different things about a refund', () => {
    const cases = [
      ['RCHECK-2a', 'Salog: finished. Paystack: failed -> HIGH (the buyer has not been paid back)', 'DONE', 'failed', 'HIGH SALOG_FINISHED_PAYSTACK_NOT'],
      ['RCHECK-2b', 'Salog: finished. Paystack: still working on it -> MEDIUM', 'DONE', 'processing', 'MEDIUM SALOG_FINISHED_PAYSTACK_NOT'],
      ['RCHECK-2c', 'Salog: finished. Paystack: has no such refund -> HIGH', 'DONE', 'none', 'HIGH SALOG_FINISHED_PAYSTACK_HAS_NONE'],
      ['RCHECK-2d', 'Salog: Paystack is working on it. Paystack: has no such refund -> HIGH', 'WITH_PAYSTACK', 'none', 'HIGH SALOG_WAITING_PAYSTACK_HAS_NONE'],
      ['RCHECK-2e', 'Salog: on its way. Paystack: finished -> LOW (Salog has not caught up)', 'WITH_PAYSTACK', 'processed', 'LOW PAYSTACK_FINISHED_SALOG_BEHIND'],
      ['RCHECK-2f', 'Salog: on its way. Paystack: failed -> LOW', 'WITH_PAYSTACK', 'failed', 'LOW PAYSTACK_FAILED_SALOG_BEHIND'],
      ['RCHECK-2g', 'Salog: not accepted yet. Paystack: working on it -> LOW', 'OWED', 'needs-attention', 'LOW PAYSTACK_WORKING_SALOG_BEHIND'],
      ['RCHECK-2h', 'Salog: this reference is dead, will ask again. Paystack: finished -> HIGH (could be paid back twice)', 'OWED_DEAD', 'processed', 'HIGH SALOG_WILL_ASK_AGAIN_PAYSTACK_HAS_IT'],
      ['RCHECK-2i', 'Salog: this reference is dead, will ask again. Paystack: working on it -> HIGH', 'OWED_DEAD', 'pending', 'HIGH SALOG_WILL_ASK_AGAIN_PAYSTACK_HAS_IT'],
    ];
    for (const [id, title, salog, paystack, expected] of cases) {
      it(`${id}: ${title}`, async () => {
        for (const kind of ['order', 'checkout', 'item']) {
          const w = world(), made = w[kind](salog, paystack);
          const { report } = await w.check();
          assert.strictEqual(report.summary.state, 'MISMATCH', kind);
          const f = only(report);
          assert.strictEqual(f.severity + ' ' + f.what, expected, kind);
          assert.strictEqual(f.id, made.id);
          assert.strictEqual(f.reference, made.reference);
          assert.strictEqual(f.kind, kind === 'order' ? 'order' : kind === 'checkout' ? 'payment with no order' : 'removed item');
          if (paystack !== 'none') assert.strictEqual(f.paystackStatus, paystack);
        }
      });
    }
    it('RCHECK-2j: what needs a person soonest comes first: HIGH, then MEDIUM, then LOW', async () => {
      const w = world();
      w.order('WITH_PAYSTACK', 'processed'); w.order('DONE', 'pending'); w.order('DONE', 'failed');
      const { report } = await w.check();
      assert.deepStrictEqual(report.findings.map((f) => f.severity), ['HIGH', 'MEDIUM', 'LOW']);
      assert.deepStrictEqual([report.summary.high, report.summary.medium, report.summary.low, report.summary.findingCount], [1, 1, 1, 3]);
    });
  });

  describe('RCHECK-3: the amounts', () => {
    it('RCHECK-3: Paystack gave back MORE than Salog\'s records say -> HIGH; less -> MEDIUM', async () => {
      const more = world(); more.order('DONE', { status: 'processed', amount: 600000 });
      const f1 = only((await more.check()).report);
      assert.strictEqual(f1.severity + ' ' + f1.what, 'HIGH AMOUNT_DIFFERS');
      assert.deepStrictEqual([f1.expectedKobo, f1.paystackKobo], [500000, 600000]);
      const less = world(); less.checkout('DONE', { status: 'processed', amount: 250000 });
      const f2 = only((await less.check()).report);
      assert.strictEqual(f2.severity + ' ' + f2.what, 'MEDIUM AMOUNT_DIFFERS');
    });
    it('RCHECK-3b: an order that had an item removed owes back only what is left - Paystack returning the first total is a difference', async () => {
      const w = world();
      // 5,000 paid; a 1,500 item was removed (its own refund is finished); the remaining 3,500 was then cancelled
      const o = w.order('DONE', { status: 'processed', amount: 500000 }, { totalNgn: 3500, pendingItemRefundReference: 'itemrefund_x_00000000000000aa', pendingItemRefundKobo: 0, itemRefundedKobo: 150000 });
      w.byReference['itemrefund_x_00000000000000aa'] = { status: 'processed', amount: 150000 };
      const { report } = await w.check();
      const f = report.findings.find((x) => x.kind === 'order');
      assert.strictEqual(f.what, 'AMOUNT_DIFFERS');
      assert.deepStrictEqual([f.id, f.expectedKobo, f.paystackKobo], [o.id, 350000, 500000]);
    });
    it('RCHECK-3c: a FAILED refund gave nothing back - its amount is not compared', async () => {
      const w = world(); w.order('OWED_DEAD', { status: 'failed', amount: 1 });
      assert.strictEqual((await w.check()).report.summary.state, 'CLEAN');
    });
    it('RCHECK-3d: Paystack\'s record carries no amount -> the refund is named as not fully checked, and the state is not CLEAN', async () => {
      const w = world(); const o = w.order('DONE', { status: 'processed' });
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'order', id: o.id, why: 'AMOUNT_NOT_COMPARED' }]);
      assert.strictEqual(report.coverage.agreed, 0);
    });
    it('RCHECK-3e: a removed item\'s refund finished before its amount was kept on the order -> status is compared, the amount is named as not compared', async () => {
      const w = world(); const o = w.item('DONE', 'processed', { itemRefundedKobo: undefined });
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'removed item', id: o.id, why: 'AMOUNT_NOT_COMPARED' }]);
    });
  });

  describe('RCHECK-4: what could not be checked is never passed over', () => {
    it('RCHECK-4: a refund with no reference on record cannot be looked up -> named, state INCOMPLETE', async () => {
      const w = world(); const o = w.order('DONE', 'none', { refundReference: '' });
      const { report, asked } = await w.check();
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.strictEqual(report.summary.unverifiableCount, 1);
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'order', id: o.id, why: 'NO_REFERENCE' }]);
      assert.strictEqual(asked.filter((x) => x.includes('reference=')).length, 0);
    });
    it('RCHECK-4b: a blue-tick payment marked "to give back" with no reference -> named the same way', async () => {
      const w = world();
      w.docs['verification_payments/VER-1764000000001-AA11BB22'] = { kind: 'user', ownerId: 'u', amountKobo: 100000, paidKobo: 90000, status: 'REFUND_NEEDED', createdAt: before };
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'blue-tick payment', id: 'VER-1764000000001-AA11BB22', why: 'NO_REFERENCE' }]);
    });
    it('RCHECK-4c: Paystack could not be asked about one refund -> ERROR (never "Paystack has no such refund")', async () => {
      const w = world(); const o = w.order('DONE', 'unreachable'); w.order('DONE', 'processed');
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'ERROR');
      assert.deepStrictEqual(report.findings, []);
      assert.deepStrictEqual(report.errors, [{ stage: 'ask Paystack about a refund', reference: o.reference, message: 'no answer from Paystack' }]);
      assert.strictEqual(report.coverage.agreed, 1, 'the other refund is still checked');
    });
    it('RCHECK-4d: Paystack answers with another refund\'s record -> not believed, named as not checked', async () => {
      const w = world(); const o = w.order('DONE', { reference: 'refund_ORD-1-ZZZZZZZZ_aaaaaaaaaaaaaaaa', status: 'processed', amount: 500000 });
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'order', id: o.id, why: 'ANSWER_NOT_ABOUT_THIS_REFUND' }]);
    });
    it('RCHECK-4e: a status this check does not know -> named, not guessed at', async () => {
      const w = world(); const o = w.order('DONE', 'queued');
      const { report } = await w.check();
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'order', id: o.id, why: 'STATUS_NOT_KNOWN' }]);
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
    });
    it('RCHECK-4f: one of Salog\'s own lists cannot be read -> ERROR, and the rest is still checked', async () => {
      const w = world(); w.order('DONE', 'failed');
      const db = makeMockFirestore(w.docs), p = paystackWithRefunds(w);
      const realCollection = db.collection.bind(db);
      // every read of this one collection fails, the way Firestore fails: when the query is run
      const failing = new Proxy({}, { get: (_, name) => (name === 'get' ? async () => { throw new Error('UNAVAILABLE'); } : () => failing) });
      db.collection = (name) => (name === 'verification_payments' ? failing : realCollection(name));
      const report = await buildMoneyChecksModule(db, p.impl).buildRefundCheck(DAYS);
      assert.strictEqual(report.summary.state, 'ERROR');
      assert.ok(report.errors.some((e) => /^read blue-tick payments/.test(e.stage) && e.message === 'UNAVAILABLE'));
      assert.deepStrictEqual(whats(report), ['HIGH SALOG_FINISHED_PAYSTACK_NOT']);
    });
    it('RCHECK-4g: an ERROR outranks a difference, a difference outranks "not everything was checked"', async () => {
      const w = world(); w.order('DONE', 'failed'); w.order('DONE', 'none', { refundReference: '' });
      assert.strictEqual((await w.check()).report.summary.state, 'MISMATCH');
      w.order('DONE', 'unreachable');
      assert.strictEqual((await w.check()).report.summary.state, 'ERROR');
    });
  });

  describe('RCHECK-5: the caps - a check that stopped early says so', () => {
    it('RCHECK-5: 201 refunds to ask about -> 200 are asked, the state is INCOMPLETE and says how many', async () => {
      const w = world(); for (let i = 0; i < 201; i++) w.order('DONE', 'processed');
      const { report, asked } = await w.check();
      assert.strictEqual(asked.filter((x) => x.includes('reference=')).length, 200);
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.deepStrictEqual(report.coverage.truncated, ['refunds asked about at Paystack (200 of 201)']);
      assert.strictEqual(report.coverage.agreed, 200);
    });
    it('RCHECK-5b: exactly 200 -> all asked, CLEAN', async () => {
      const w = world(); for (let i = 0; i < 200; i++) w.order('DONE', 'processed');
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'CLEAN');
      assert.strictEqual(report.coverage.askedAbout, 200);
    });
    it('RCHECK-5c: when there are too many, the refunds that are NOT finished are the ones asked about', async () => {
      const w = world(); for (let i = 0; i < 230; i++) w.order('DONE', 'processed');
      const open = [w.order('WITH_PAYSTACK', 'none'), w.checkout('WITH_PAYSTACK', 'none'), w.item('WITH_PAYSTACK', 'none')];   // made last, asked first
      const { report } = await w.check();
      assert.deepStrictEqual(report.findings.map((f) => f.id).sort(), open.map((x) => x.id).sort());
      assert.strictEqual(report.summary.high, 3);
    });
    it('RCHECK-5d: one of Salog\'s lists is longer than a run reads (2,001 orders being refunded) -> named, INCOMPLETE', async () => {
      const w = world(); for (let i = 0; i < 2001; i++) w.order('OWED', 'none', { cancelledAt: before });
      const { report } = await w.check();
      assert.ok(report.coverage.truncated.includes('orders being refunded'));
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.strictEqual(report.coverage.salogRefunds, 2000);
    });
    it('RCHECK-5e: Paystack\'s list fills all 5 pages (500) -> INCOMPLETE; 450 -> read to its end', async () => {
      const full = world(); for (let i = 0; i < 500; i++) { const o = full.order('OWED', 'none', { escrowStatus: 'REFUNDED', refundReference: '' }); full.lists(o.id, 500000); }
      const r1 = (await full.check()).report;
      assert.ok(r1.coverage.truncated.includes('Paystack\'s list of refunds (the first 500 read)'));
      assert.deepStrictEqual([r1.coverage.paystackPages, r1.coverage.paystackRefunds], [5, 500]);
      const part = world(); for (let i = 0; i < 450; i++) { const o = part.order('OWED', 'none', { escrowStatus: 'REFUNDED', refundReference: '' }); part.lists(o.id, 500000); }
      const r2 = (await part.check()).report;
      assert.strictEqual(r2.coverage.truncated.some((t) => /Paystack's list/.test(t)), false);
      assert.deepStrictEqual([r2.coverage.paystackPages, r2.coverage.paystackRefunds], [5, 450]);
    });
    it('RCHECK-5f: Paystack\'s list cannot be read -> ERROR', async () => {
      const w = world(); w.listed = 'unreachable';
      const db = makeMockFirestore(w.docs), p = paystackWithRefunds({ listed: 'unreachable' });
      const report = await buildMoneyChecksModule(db, p.impl).buildRefundCheck(DAYS);
      assert.strictEqual(report.summary.state, 'ERROR');
      assert.strictEqual(report.errors[0].stage, 'list Paystack\'s refunds');
    });
  });

  describe('RCHECK-6: Paystack\'s own list, traced back to Salog\'s records', () => {
    const lockedOrder = (w, extra = {}) => { const id = payRef(); w.docs[`orders/${id}`] = Object.assign({ buyerId: 'b', sellerId: 's', paystackReference: id, totalNgn: 5000, escrowFeeNgn: 100, status: 'SHIPPED', escrowStatus: 'LOCKED' }, extra); return id; };
    it('RCHECK-6: money went back for an order Salog is still holding for the seller, and Salog never asked -> HIGH', async () => {
      const w = world(); const id = lockedOrder(w); w.lists(id, 500000);
      const f = only((await w.check()).report);
      assert.strictEqual(f.severity + ' ' + f.what, 'HIGH PAYSTACK_REFUND_SALOG_DID_NOT_ASK_FOR');
      assert.deepStrictEqual([f.payment, f.record, f.salogStatus, f.expectedKobo, f.paystackKobo, f.paystackRefunds], [id, 'order', 'LOCKED', 0, 500000, 1]);
    });
    it('RCHECK-6b: the same for an order already paid to the seller (both sides have the money), and one in dispute', async () => {
      for (const es of ['RELEASED', 'DISPUTED']) {
        const w = world(); const id = lockedOrder(w, { escrowStatus: es }); w.lists(id, 500000, 'pending');
        const f = only((await w.check()).report);
        assert.strictEqual(f.severity + ' ' + f.what, 'HIGH PAYSTACK_REFUND_SALOG_DID_NOT_ASK_FOR', es);
        assert.deepStrictEqual(f.paystackStatuses, ['pending']);
      }
    });
    it('RCHECK-6c: a refund of a payment that is not an order being held (a paid blue tick) -> MEDIUM', async () => {
      const w = world(); w.docs['verification_payments/VER-1764000000002-AA11BB22'] = { ownerId: 'u', amountKobo: 100000, status: 'PAID' }; w.lists('VER-1764000000002-AA11BB22', 100000);
      const f = only((await w.check()).report);
      assert.strictEqual(f.severity + ' ' + f.what, 'MEDIUM PAYSTACK_REFUND_SALOG_DID_NOT_ASK_FOR');
      assert.strictEqual(f.record, 'blue-tick payment');
    });
    it('RCHECK-6d: a refund of a payment Salog has no record of at all -> MEDIUM', async () => {
      const w = world(); w.lists('SOME-OTHER-PAYMENT', 70000);
      const f = only((await w.check()).report);
      assert.strictEqual(f.severity + ' ' + f.what, 'MEDIUM PAYSTACK_REFUND_OF_A_PAYMENT_SALOG_DOES_NOT_KNOW');
      assert.strictEqual(f.payment, 'SOME-OTHER-PAYMENT');
    });
    it('RCHECK-6e: a FAILED refund in the list gave nothing back -> not a finding, whatever the order', async () => {
      const w = world(); w.lists(lockedOrder(w), 500000, 'failed');
      assert.strictEqual((await w.check()).report.summary.state, 'CLEAN');
    });
    it('RCHECK-6f: more went back from one payment than Salog\'s records say -> HIGH, with both sums', async () => {
      const w = world(); const o = w.order('DONE', 'processed'); w.lists(o.id, 500000); w.lists(o.id, 200000, 'pending');
      const f = only((await w.check()).report);
      assert.strictEqual(f.severity + ' ' + f.what, 'HIGH PAYSTACK_GAVE_BACK_MORE');
      assert.deepStrictEqual([f.expectedKobo, f.paystackKobo, f.paystackRefunds], [500000, 700000, 2]);
    });
    it('RCHECK-6g: two refunds of one payment that Salog DID ask for (a removed item, then the rest) -> no finding', async () => {
      const w = world();
      const o = w.order('DONE', { status: 'processed', amount: 350000 }, { totalNgn: 3500, pendingItemRefundReference: 'itemrefund_y_00000000000000bb', pendingItemRefundKobo: 0, itemRefundedKobo: 150000, pendingItemRefundAt: inDays });
      w.byReference['itemrefund_y_00000000000000bb'] = { status: 'processed', amount: 150000 };
      w.lists(o.id, 150000); w.lists(o.id, 350000);
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'CLEAN', JSON.stringify(report.findings) + JSON.stringify(report.unverifiable));
    });
    it('RCHECK-6h: the list names only the refund\'s reference, in small letters -> the payment is read out of it', async () => {
      const w = world(); const id = lockedOrder(w);
      w.lists(undefined, 500000, 'processed', { transaction_reference: undefined, transaction: 77001, reference: `refund_${id}_0123456789abcdef`.toLowerCase() });
      const { report, asked } = await w.check();
      assert.strictEqual(only(report).payment, id);
      assert.strictEqual(asked.filter((x) => x.startsWith('GET /transaction/')).length, 0);
    });
    it('RCHECK-6i: the list names only Paystack\'s number for the payment -> Paystack is asked which payment that is', async () => {
      const w = world(); const id = lockedOrder(w);
      w.lists(undefined, 500000, 'processed', { transaction_reference: undefined, transaction: 77002 });
      w.transactions['77002'] = id;
      const { report, asked } = await w.check();
      assert.strictEqual(only(report).payment, id);
      assert.deepStrictEqual(asked.filter((x) => x.startsWith('GET /transaction/')), ['GET /transaction/77002']);
    });
    it('RCHECK-6j: the payment behind a listed refund cannot be worked out -> named as not checked, state INCOMPLETE', async () => {
      const w = world(); w.lists(undefined, 500000, 'processed', { id: 4242, transaction_reference: undefined, transaction: 77003 });
      const { report } = await w.check();
      assert.strictEqual(report.summary.state, 'INCOMPLETE');
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'refund in Paystack\'s list', id: '4242', why: 'PAYMENT_NOT_FOUND' }]);
    });
    it('RCHECK-6j2: a payment reference in Paystack\'s list that is not an ordinary id is never used as a place to read from', async () => {
      const w = world(); w.lists('orders/x/secrets', 500000, 'processed', { id: 4243 }); w.lists('a b', 100, 'processed', { id: 4244 });
      const db = makeMockFirestore(w.docs), reads = [];
      db.onGet = async (p) => { reads.push(p); };
      const report = await buildMoneyChecksModule(db, paystackWithRefunds(w).impl).buildRefundCheck(DAYS);
      assert.deepStrictEqual(report.unverifiable, [{ kind: 'refund in Paystack\'s list', id: '4243', why: 'PAYMENT_NOT_FOUND' }, { kind: 'refund in Paystack\'s list', id: '4244', why: 'PAYMENT_NOT_FOUND' }]);
      assert.deepStrictEqual(report.errors, []);
      assert.deepStrictEqual(reads, [], 'no document was read for either');
    });
    it('RCHECK-6k: more went back than is on record, but an earlier removed-item refund has no amount on record -> named, not called a difference', async () => {
      const w = world();
      const o = w.item('DONE', 'none', { itemRefundedKobo: undefined, pendingItemRefundAt: before });
      w.lists(o.id, 150000);
      const { report } = await w.check();
      assert.deepStrictEqual(report.findings, []);
      assert.ok(report.unverifiable.some((u) => u.id === o.id && u.why === 'EARLIER_AMOUNT_NOT_ON_RECORD'));
    });
    it('RCHECK-6l: the same refund coming back on two pages is counted once', async () => {
      const w = world(); const o = w.order('DONE', 'processed');
      for (let i = 0; i < 100; i++) w.lists('X-' + i, 1000, 'failed');
      w.lists(o.id, 500000, 'processed', { id: 9000 }); w.listed[0] = Object.assign({}, w.listed[100]);   // page 1 and page 2 both carry refund 9000
      const { report } = await w.check();
      assert.strictEqual(report.coverage.paystackRefunds, 100);
      assert.strictEqual(report.summary.state, 'CLEAN', JSON.stringify(report.findings));
    });
  });

  describe('RCHECK-7: it only reads', () => {
    it('RCHECK-7: with every kind of difference present, not one document is changed and nothing but GETs go to Paystack', async () => {
      const w = world();
      w.order('DONE', 'failed'); w.order('WITH_PAYSTACK', 'processed'); w.order('OWED_DEAD', 'processed'); w.checkout('DONE', 'none'); w.item('WITH_PAYSTACK', 'failed');
      const id = payRef(); w.docs[`orders/${id}`] = { sellerId: 's', paystackReference: id, totalNgn: 5000, escrowFeeNgn: 100, escrowStatus: 'RELEASED' }; w.lists(id, 500000);
      const { report, asked, changed } = await w.check();
      assert.strictEqual(report.summary.state, 'MISMATCH');
      assert.ok(report.findings.length >= 6);
      assert.strictEqual(changed, false, 'the database is exactly as it was');
      assert.ok(asked.length > 0 && asked.every((x) => x.startsWith('GET ')), 'only GET requests');
    });
    it('RCHECK-7b: the route - the last 30 days unless told otherwise, 31 days at most, and the report as the answer', async () => {
      const w = world(); w.order('DONE', 'failed');
      const db = makeMockFirestore(w.docs), mod = buildMoneyChecksModule(db, paystackWithRefunds(w).impl);
      const res = makeRes(); await mod.refundRoute(makeReq('admin1', {}), res);
      assert.strictEqual(res._status, 200);
      assert.strictEqual(res._body.ok, true);
      assert.strictEqual(res._body.report.summary.state, 'MISMATCH');
      assert.ok(Math.abs((res._body.report.toMs - res._body.report.fromMs) - 30 * DAY) < 1000);
      const bad = makeRes(); await mod.refundRoute(makeReq('admin1', { fromMs: NOW - 32 * DAY, toMs: NOW }), bad);
      assert.strictEqual(bad._status, 400);
      const backwards = makeRes(); await mod.refundRoute(makeReq('admin1', { fromMs: NOW, toMs: NOW - DAY }), backwards);
      assert.strictEqual(backwards._status, 400);
      const noBody = makeRes(); await mod.refundRoute(makeReq('admin1', undefined), noBody);
      assert.strictEqual(noBody._status, 200);
    });
    it('RCHECK-7c: the days asked about are the days looked at', async () => {
      const w = world(); w.order('DONE', 'failed', { cancelledAt: NOW - 10 * DAY });
      assert.strictEqual((await w.check({ fromMs: NOW - 5 * DAY, toMs: NOW })).report.summary.state, 'CLEAN');
      assert.strictEqual((await w.check({ fromMs: NOW - 12 * DAY, toMs: NOW - 8 * DAY })).report.summary.state, 'MISMATCH');
    });
  });
});
