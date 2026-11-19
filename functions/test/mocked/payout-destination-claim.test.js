'use strict';
// REAL executed adversarial/regression test for the payout_destination_owners fix in
// functions/index.js (the "claim a stranger's bank account for free" gap a second AI's review found: a
// brand-new, always-empty wallet could permanently lock out the real owner of a bank account with one
// API call, because the claim used to be written in its own transaction with no balance check anywhere
// near it). Extracted byte-for-byte from the CURRENT functions/index.js (see ../support/payoutModule.js,
// shared with payout-idempotency.test.js, since both fixes live in the same route) and run against real
// requests.
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services - see
// test/integration/README.md.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildPayoutModule } = require('../support/payoutModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes } = require('../support/httpHarness');

describe('/api/payouts/instant-transfer - destination-ownership claim', () => {
  describe('PAYOUT-1: a legitimate seller with ample balance, withdrawing to a FRESH destination', () => {
    let res, claim, w;
    before(async () => {
      const db = makeMockFirestore({ 'vendor_wallets/seller_real': { availableBalance: 100000 } });
      const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }));
      res = makeRes();
      await handler(makeReq('seller_real', { amountNgn: 5000, accountNumber: '0123456789', bankCode: '058', bankName: 'GTBank' }), res);
      claim = await db.doc('payout_destination_owners/058_0123456789').get();
      w = await db.doc('vendor_wallets/seller_real').get();
    });
    it('PAYOUT-1: succeeds', () => {
      assert.ok(res._body && res._body.ok === true, JSON.stringify(res._body));
    });
    it('PAYOUT-1b: the destination is now genuinely claimed by the real payer', () => {
      assert.ok(claim.exists && claim.data().uid === 'seller_real', JSON.stringify(claim.exists && claim.data()));
    });
    it('PAYOUT-1c: the wallet was actually debited the full amount', () => {
      assert.strictEqual(w.data().availableBalance, 95000, JSON.stringify(w.data()));
    });
  });

  describe("PAYOUT-2 (THE FIX): a brand-new, zero-balance account tries to claim a stranger's real bank account", () => {
    let res, claim;
    before(async () => {
      const db = makeMockFirestore({});   // no vendor_wallets/attacker doc at all
      const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }));
      res = makeRes();
      await handler(makeReq('attacker', { amountNgn: 5000, accountNumber: '9999999999', bankCode: '058', bankName: 'GTBank' }), res);
      claim = await db.doc('payout_destination_owners/058_9999999999').get();
    });
    it('PAYOUT-2: a zero-balance attacker is rejected (insufficient balance)', () => {
      assert.ok(res._status === 400 && res._body && res._body.error === 'insufficient balance', JSON.stringify(res._body));
    });
    it("PAYOUT-2b (THE FIX): the victim's real account is NOT left claimed by the attacker", () => {
      assert.strictEqual(claim.exists, false);
    });
  });

  it('PAYOUT-2c: a small but genuinely insufficient (nonzero) balance also cannot claim', async () => {
    const db = makeMockFirestore({ 'vendor_wallets/attacker2': { availableBalance: 100 } });
    const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }));
    const res = makeRes();
    await handler(makeReq('attacker2', { amountNgn: 5000, accountNumber: '8888888888', bankCode: '058', bankName: 'GTBank' }), res);
    const claim = await db.doc('payout_destination_owners/058_8888888888').get();
    assert.ok(res._status === 400 && claim.exists === false, JSON.stringify({ body: res._body, claimed: claim.exists }));
  });

  describe('PAYOUT-3: a destination already genuinely claimed by someone else', () => {
    let res, w;
    before(async () => {
      const db = makeMockFirestore({
        'vendor_wallets/real_owner': { availableBalance: 100000 },
        'payout_destination_owners/044_1112223334': { uid: 'other_seller', bankCode: '044', accountNumber: '1112223334', firstSeenAt: Date.now() - 1000 },
      });
      const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }));
      res = makeRes();
      await handler(makeReq('real_owner', { amountNgn: 5000, accountNumber: '1112223334', bankCode: '044', bankName: 'Access Bank' }), res);
      w = await db.doc('vendor_wallets/real_owner').get();
    });
    it('PAYOUT-3: still blocks a different uid (403)', () => {
      assert.ok(res._status === 403 && /already registered/.test((res._body || {}).error || ''), JSON.stringify(res._body));
    });
    it("PAYOUT-3b: the blocked seller's own wallet is left untouched", () => {
      assert.strictEqual(w.data().availableBalance, 100000);
    });
  });

  it('PAYOUT-4: withdrawing again to a destination you yourself already legitimately claimed is not blocked', async () => {
    const db = makeMockFirestore({
      'vendor_wallets/seller_real': { availableBalance: 100000 },
      'payout_destination_owners/058_0123456789': { uid: 'seller_real', bankCode: '058', accountNumber: '0123456789', firstSeenAt: Date.now() - 1000 },
    });
    const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }));
    const res = makeRes();
    await handler(makeReq('seller_real', { amountNgn: 2000, accountNumber: '0123456789', bankCode: '058', bankName: 'GTBank' }), res);
    assert.ok(res._body && res._body.ok === true, JSON.stringify(res._body));
  });
});
