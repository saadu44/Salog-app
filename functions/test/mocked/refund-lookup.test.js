'use strict';
// verifyRefundByReference() is how Salog learns what became of a refund it asked for: it asks Paystack
// "GET /refund?reference=<the reference Salog gave that refund>" and reads the status off the record
// that comes back. Every refund path leans on it - the retry loops that only LOOK at a refund Paystack
// is working on, the 409 "this reference already exists" answer, the refund webhooks.
//
// Paystack's guide to refunds documents that lookup; Paystack's API reference page for the same
// endpoint does not list the `reference` filter at all (both read on 26 November 2026). If the filter
// were ever ignored, the answer would be the account's latest refunds - and this function used to take
// the FIRST record as its answer whatever it was: another buyer's refund finishing could mark this
// buyer's as finished. These tests run the REAL function (see ../support/orderRefundModule.js) and
// hold it to believing an answer only when it can be the refund that was asked about.
//
// MOCKED: Paystack is a stand-in that answers with whatever the test hands it; Firestore is the
// stand-in in ../support/mockFirestore.js. No live service is contacted.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildOrderRefundModule } = require('../support/orderRefundModule');
const { makeMockFirestore } = require('../support/mockFirestore');

const PAYMENT = 'ORD-1764000000000-AB12CD34';
const REF = `refund_${PAYMENT}_0123456789abcdef`;               // the whole order's refund
const ITEM_REF = `itemrefund_${PAYMENT}_fedcba9876543210`;      // the same payment's other refund (a removed item)
const OTHER = 'refund_ORD-1764000009999-ZZ99ZZ99_aaaaaaaaaaaaaaaa';   // somebody else's refund

// A Paystack stand-in that answers every refund lookup with `data`, and records what it was asked.
function paystackAnswering(answer) {
  const asked = [];
  const impl = async (method, urlPath) => {
    asked.push(method + ' ' + urlPath);
    if (method === 'GET' && urlPath.indexOf('/refund?reference=') === 0) return typeof answer === 'function' ? answer(urlPath) : { ok: true, json: { data: answer } };
    return { ok: true, json: { data: {} } };
  };
  return { impl, asked };
}
const lookup = (answer, reference = REF) => {
  const errors = [];
  const realError = console.error;
  console.error = (...a) => errors.push(a.join(' '));
  const p = paystackAnswering(answer);
  return buildOrderRefundModule(makeMockFirestore({}), p.impl).verifyRefundByReference(reference)
    .then((row) => ({ row, errors, asked: p.asked })).finally(() => { console.error = realError; });
};

describe('A refund lookup is believed only when the answer can be the refund that was asked about', () => {
  describe('LOOKUP-1: the record names this refund', () => {
    it('LOOKUP-1: one record with this reference -> it is the answer', async () => {
      const { row, asked } = await lookup([{ id: 7, reference: REF, status: 'processed', amount: 500000 }]);
      assert.strictEqual(row.status, 'processed');
      assert.strictEqual(row.amount, 500000);
      assert.deepStrictEqual(asked, ['GET /refund?reference=' + encodeURIComponent(REF)]);
    });
    it('LOOKUP-1b: Paystack treats references as case-insensitive - the same reference in capitals is still this refund', async () => {
      assert.strictEqual((await lookup([{ reference: REF.toUpperCase(), status: 'pending' }])).row.status, 'pending');
    });
    it('LOOKUP-1c: named under `refund_reference` instead -> accepted', async () => {
      assert.strictEqual((await lookup([{ refund_reference: REF, status: 'failed' }])).row.status, 'failed');
    });
    it('LOOKUP-1d: the answer is one record on its own rather than a list -> the same', async () => {
      assert.strictEqual((await lookup({ reference: REF, status: 'processing' })).row.status, 'processing');
    });
  });

  describe('LOOKUP-2: one record that names no refund is accepted, as it always was', () => {
    it('LOOKUP-2: no reference on the record at all (the shape Paystack\'s own list sample has)', async () => {
      assert.strictEqual((await lookup([{ id: 1, transaction: 1641, status: 'processed', amount: 500000 }])).row.status, 'processed');
      assert.strictEqual((await lookup({ status: 'pending' })).row.status, 'pending');
    });
    it('LOOKUP-2b: a `reference` that is only the PAYMENT\'s own reference names the payment, not a refund -> accepted the same way', async () => {
      assert.strictEqual((await lookup([{ reference: PAYMENT, status: 'processed' }])).row.status, 'processed');
    });
  });

  describe('LOOKUP-3: the record names a different refund -> no answer', () => {
    it('LOOKUP-3: somebody else\'s refund, finished -> null (it used to be taken as this refund finishing)', async () => {
      const { row, errors } = await lookup([{ reference: OTHER, status: 'processed' }]);
      assert.strictEqual(row, null);
      assert.strictEqual(errors.length, 1);
      assert.match(errors[0], /cannot be tied to the reference asked for/);
    });
    it('LOOKUP-3b: the OTHER refund of the same payment (the removed item\'s, when asking about the whole order\'s) -> null', async () => {
      assert.strictEqual((await lookup([{ reference: ITEM_REF, status: 'processed' }])).row, null);
    });
    it('LOOKUP-3c: and the other way round - asking about the item\'s refund and getting the whole order\'s', async () => {
      assert.strictEqual((await lookup([{ reference: REF, status: 'failed' }], ITEM_REF)).row, null);
    });
    it('LOOKUP-3d: the different refund is named under `refund_reference` -> null just the same', async () => {
      assert.strictEqual((await lookup([{ refund_reference: OTHER, status: 'processed' }])).row, null);
      assert.strictEqual((await lookup([{ reference: PAYMENT, refund_reference: ITEM_REF, status: 'processed' }])).row, null);
    });
  });

  describe('LOOKUP-4: several records come back', () => {
    it('LOOKUP-4: one of them names this refund -> that one, wherever it is in the list', async () => {
      const { row } = await lookup([{ reference: OTHER, status: 'processed' }, { reference: ITEM_REF, status: 'failed' }, { reference: REF, status: 'pending' }]);
      assert.strictEqual(row.status, 'pending');
    });
    it('LOOKUP-4b: none names any refund (what a filter that was ignored would look like) -> no answer; the first used to be taken', async () => {
      const { row, errors } = await lookup([{ id: 1, status: 'processed' }, { id: 2, status: 'failed' }]);
      assert.strictEqual(row, null);
      assert.strictEqual(errors.length, 1);
    });
    it('LOOKUP-4c: all of them name other refunds -> no answer', async () => {
      assert.strictEqual((await lookup([{ reference: OTHER, status: 'processed' }, { reference: ITEM_REF, status: 'processed' }])).row, null);
    });
    it('LOOKUP-4d: two records both naming this refund cannot be told apart -> no answer', async () => {
      assert.strictEqual((await lookup([{ reference: REF, status: 'processed' }, { reference: REF, status: 'failed' }])).row, null);
    });
  });

  describe('LOOKUP-5: nothing usable came back -> no answer, and nothing is logged as an oddity', () => {
    it('LOOKUP-5: an empty list', async () => {
      const { row, errors } = await lookup([]);
      assert.strictEqual(row, null);
      assert.deepStrictEqual(errors, []);
    });
    it('LOOKUP-5b: the request failed, or the answer has no data in it', async () => {
      assert.strictEqual((await lookup(() => ({ ok: false, httpStatus: 0, json: {}, networkError: true }))).row, null);
      assert.strictEqual((await lookup(() => ({ ok: true, json: {} }))).row, null);
      assert.strictEqual((await lookup(() => { throw new Error('socket hang up'); })).row, null);
    });
    it('LOOKUP-5c: a list holding something that is not a record at all', async () => {
      assert.strictEqual((await lookup([null, 'processed'])).row, null);
    });
  });

  describe('LOOKUP-6: what that means for an order whose refund Paystack is working on', () => {
    const twoHoursAgo = () => Date.now() - 2 * 3600 * 1000;
    const order = () => ({ buyerId: 'buyer1', sellerId: 'seller1', productTitle: 'Blue kettle', totalNgn: 5000, status: 'CANCELLED', escrowStatus: 'REFUND_PENDING',
      paystackReference: PAYMENT, refundReference: REF, refundInFlight: true, refundAttempts: 1, updatedAt: twoHoursAgo() });
    const look = async (answer) => {
      const db = makeMockFirestore({ [`orders/${PAYMENT}`]: order() });
      const p = paystackAnswering(answer);
      const realError = console.error; console.error = () => {};
      let outcome;
      try { outcome = await buildOrderRefundModule(db, p.impl).workOrderRefund(PAYMENT, db._store.get(`orders/${PAYMENT}`)); } finally { console.error = realError; }
      return { outcome, order: db._store.get(`orders/${PAYMENT}`), asked: p.asked };
    };
    it('LOOKUP-6: the look comes back with somebody else\'s refund, finished -> this order is NOT marked refunded; it goes on waiting', async () => {
      const { outcome, order: o, asked } = await look([{ reference: OTHER, status: 'processed' }]);
      assert.strictEqual(outcome, 'waiting');
      assert.strictEqual(o.escrowStatus, 'REFUND_PENDING');
      assert.strictEqual(o.refundInFlight, true);
      assert.strictEqual(asked.filter((a) => a.indexOf('POST') === 0).length, 0, 'and nothing was sent again');
    });
    it('LOOKUP-6b: the look comes back with somebody else\'s refund, FAILED -> this order\'s refund is not marked dead either', async () => {
      const { order: o } = await look([{ reference: OTHER, status: 'failed' }]);
      assert.strictEqual(o.escrowStatus, 'REFUND_PENDING');
      assert.notStrictEqual(o.refundReferenceFailed, true);
      assert.strictEqual(o.refundReference, REF);
    });
    it('LOOKUP-6c: the look comes back with THIS order\'s refund, finished -> it is marked refunded (the looks above were not simply being ignored)', async () => {
      const { outcome, order: o } = await look([{ reference: REF, status: 'processed' }]);
      assert.strictEqual(outcome, 'refunded');
      assert.strictEqual(o.escrowStatus, 'REFUNDED');
    });
  });
});
