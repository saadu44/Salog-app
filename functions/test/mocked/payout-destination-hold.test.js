'use strict';
// REAL executed regression test for the Fix #3 bankCode fix in functions/index.js's new-destination
// security hold (/api/payouts/instant-transfer): a second AI's security review found the lookup
// matched a past payout only by accountNumber, never checking bankCode too. Nigerian NUBAN account
// numbers are only unique WITHIN a bank, not across banks, so the same 10 digits can be a completely
// different, never-paid-to destination at a different bank - the old check let that case skip the
// new-destination hold entirely. Extracted byte-for-byte from the CURRENT functions/index.js (see
// ../support/payoutModule.js, shared with payout-idempotency.test.js and
// payout-destination-claim.test.js, since all three fixes live in the same route).
//
// This is a DIFFERENT mechanism from payout-destination-claim.test.js's payout_destination_owners fix
// (stops a stranger from permanently claiming someone else's bank account): this one is the
// payout_destinations first-time-use delay (newPayoutAccountHoldHours), left at its default 0 (off)
// by buildPayoutModule() for every OTHER suite so this feature does not interfere with their own
// assertions - these tests are the ones that turn it on and exercise it directly.
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services - see
// test/integration/README.md.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildPayoutModule } = require('../support/payoutModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes } = require('../support/httpHarness');

describe('/api/payouts/instant-transfer - new-destination hold (bankCode fix)', () => {
  describe('HOLD-1: a genuinely brand-new destination (never withdrawn to before, by anyone) gets held', () => {
    let res, dSnap;
    before(async () => {
      const db = makeMockFirestore({ 'vendor_wallets/sellerH1': { availableBalance: 100000 } });
      const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }), { newPayoutAccountHoldHours: 24 });
      res = makeRes();
      await handler(makeReq('sellerH1', { amountNgn: 5000, accountNumber: '0123456789', bankCode: '058', bankName: 'GTBank' }), res);
      dSnap = await db.doc('payout_destinations/sellerH1_058_0123456789').get();
    });
    it('HOLD-1: held with a 403 and the new-account wait message', () => {
      assert.ok(res._status === 403 && /new bank account/.test((res._body || {}).error || ''), JSON.stringify(res._body));
    });
    it('HOLD-1b: the destination is recorded as first-seen just now, not as already-known', () => {
      assert.ok(dSnap.exists && dSnap.data().firstSeenAt > 0, JSON.stringify(dSnap.exists && dSnap.data()));
    });
  });

  describe('HOLD-2 (THE FIX): the same account number used before at a DIFFERENT bank must still be held', () => {
    // Regression case ChatGPT's review asked for explicitly: same accountNumber, two different
    // bankCodes. Before the fix, this seller's genuine past withdrawal to bank 058 would have made
    // bank 044's withdrawal to the SAME 10-digit account number look "already seen" too, even though
    // it is a completely different, never-paid-to destination.
    let res, dSnap, w, claim;
    before(async () => {
      const db = makeMockFirestore({
        'vendor_wallets/sellerH2': { availableBalance: 100000 },
        // sellerH2 genuinely withdrew to bank 058 before - never to bank 044, which this request uses.
        'payout_requests/old1': { vendorId: 'sellerH2', accountNumber: '0123456789', bankCode: '058' },
      });
      const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }), { newPayoutAccountHoldHours: 24 });
      res = makeRes();
      // same 10-digit account number, but bank 044 this time - a genuinely different, never-paid-to destination
      await handler(makeReq('sellerH2', { amountNgn: 5000, accountNumber: '0123456789', bankCode: '044', bankName: 'Access Bank' }), res);
      dSnap = await db.doc('payout_destinations/sellerH2_044_0123456789').get();
      w = await db.doc('vendor_wallets/sellerH2').get();
      claim = await db.doc('payout_destination_owners/044_0123456789').get();
    });
    it('HOLD-2: still held (403) even though the same account number was used before at a different bank', () => {
      assert.ok(res._status === 403 && /new bank account/.test((res._body || {}).error || ''), JSON.stringify(res._body));
    });
    it('HOLD-2b: the (bankCode, accountNumber) pair is recorded as first-seen just now, not as already-known (firstSeenAt is not the 0 sentinel)', () => {
      assert.ok(dSnap.exists && dSnap.data().firstSeenAt > 0, JSON.stringify(dSnap.exists && dSnap.data()));
    });
    it('HOLD-2c: the wallet was never touched - the hold happens before any debit', () => {
      assert.strictEqual(w.data().availableBalance, 100000);
    });
    it('HOLD-2d: no ownership claim was made either - a held request never reaches the claim/debit transaction', () => {
      assert.strictEqual(claim.exists, false);
    });
  });

  describe('HOLD-3: the SAME (bankCode, accountNumber) pair genuinely used before is correctly NOT held', () => {
    // Proves the fix does not over-correct: a seller's real past withdrawal to the exact same bank
    // AND account must still be treated as already-known, same as before this fix.
    let res, dSnap;
    before(async () => {
      const db = makeMockFirestore({
        'vendor_wallets/sellerH3': { availableBalance: 100000 },
        'payout_requests/old2': { vendorId: 'sellerH3', accountNumber: '0123456789', bankCode: '058' },
      });
      const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }), { newPayoutAccountHoldHours: 24 });
      res = makeRes();
      await handler(makeReq('sellerH3', { amountNgn: 5000, accountNumber: '0123456789', bankCode: '058', bankName: 'GTBank' }), res);
      dSnap = await db.doc('payout_destinations/sellerH3_058_0123456789').get();
    });
    it('HOLD-3: a destination genuinely used before (same bank AND account) is not held', () => {
      assert.ok(res._body && res._body.ok === true, JSON.stringify(res._body));
    });
    it('HOLD-3b: recorded as already-known (firstSeenAt is the 0 sentinel), not as brand-new', () => {
      assert.ok(dSnap.exists && dSnap.data().firstSeenAt === 0, JSON.stringify(dSnap.exists && dSnap.data()));
    });
  });
});
