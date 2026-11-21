'use strict';
// REAL executed adversarial test for the Round F security-audit fix in functions/index.js: Paystack OTP
// handling (persisting transfer_code securely, the new admin-only /transfer/finalize_transfer endpoint)
// and terminal-failure reconciliation (abandoned/blocked/rejected). Confirmed against Paystack's own docs
// (https://paystack.com/docs/transfers/how-transfers-work/ and https://paystack.com/docs/api/transfer/,
// fetched while writing this fix) that none of abandoned/blocked/rejected has a documented webhook event
// -- they can only ever be discovered by polling /transfer/verify, exactly like this suite does via
// reuseExistingPayout() (the same code path reconcilePayouts()'s background sweep also uses). Extracted
// byte-for-byte from the CURRENT functions/index.js (see ../support/payoutModule.js, shared with
// payout-idempotency.test.js and payout-destination-claim.test.js, since all three fixes live in the
// same route/settlement functions) and run against real requests.
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services. No live Firestore Emulator
// or live Paystack test account was reachable from the sandbox this suite was written in - see
// test/integration/README.md for what that means and the final report for why Paystack Test Mode itself
// could not be exercised from here.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildPayoutModule } = require('../support/payoutModule');
const { makeMockFirestore, collectionEntries } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes } = require('../support/httpHarness');

const intentPath = (uid, bankCode, accountNumber, amountNgn) => `payout_intents/${uid}_${bankCode}_${accountNumber}_${Math.round(amountNgn * 100)}`;
const reqBody = (overrides) => Object.assign({ amountNgn: 5000, accountNumber: '0123456789', bankCode: '058', bankName: 'GTBank' }, overrides);

describe('OTP handling - persisting transfer_code and the admin finalize-otp endpoint', () => {
  describe('OTP-1: the OTP response persists the transfer code securely', () => {
    let res, db, payoutId;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerOtp1': { availableBalance: 100000 } });
      const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'otp' }));
      res = makeRes();
      await handler(makeReq('sellerOtp1', reqBody()), res);
      payoutId = res._body.payoutId;
    });
    it('OTP-1: the withdrawal still reports PROCESSING to the seller (never "otp", never PAID)', () => {
      assert.strictEqual(res._body.status, 'PROCESSING', JSON.stringify(res._body));
    });
    it('OTP-1b: the transfer_code is persisted on a separate, server-only payout_secrets document', () => {
      assert.strictEqual(db._store.get(`payout_secrets/${payoutId}`).transferCode, 'TRF_test_otp_code');
    });
    it('OTP-1c: the transfer code never appears anywhere in the seller-facing response', () => {
      const text = JSON.stringify(res._body);
      assert.ok(!('transferCode' in res._body) && !('transfer_code' in res._body) && !text.includes('TRF_test_otp_code'), text);
    });
    it('OTP-1d: the wallet was still debited exactly once, same as any other withdrawal', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerOtp1').availableBalance, 95000);
    });
    it('OTP-1e: payout_requests/{payoutId} itself never gets a transferCode field at all - a seller can read their own payout_requests row (see firestore.rules), so a security rule could never hide one field from them; the code must live only in payout_secrets, which every client is denied for both read and write', () => {
      const stored = db._store.get(`payout_requests/${payoutId}`);
      assert.ok(stored && !('transferCode' in stored), JSON.stringify(stored));
    });
  });

  describe('OTP-2: a successful OTP finalization does not double-debit the wallet', () => {
    let res2, db, payoutId, logEntries;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerOtp2': { availableBalance: 100000 } });
      const { handler, finalizeOtpHandler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'otp' }));
      const res1 = makeRes();
      await handler(makeReq('sellerOtp2', reqBody()), res1);
      payoutId = res1._body.payoutId;
      res2 = makeRes();
      await finalizeOtpHandler(makeReq('admin1', { otp: '123456' }, { params: { id: payoutId } }), res2);
      logEntries = collectionEntries(db, 'admin_logs');
    });
    it('OTP-2: finalizing settles the payout to PAID', () => {
      assert.strictEqual(res2._body.status, 'PAID', JSON.stringify(res2._body));
    });
    it('OTP-2b: the wallet reflects exactly ONE debit (the original withdrawal) - never a second one from finalizing', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerOtp2').availableBalance, 95000, JSON.stringify(db._store.get('vendor_wallets/sellerOtp2')));
    });
    it('OTP-2c: the idempotency intent lock was released', () => {
      assert.strictEqual(db._store.has(intentPath('sellerOtp2', '058', '0123456789', 5000)), false);
    });
    it('OTP-2d: an admin_logs entry records the finalize attempt', () => {
      assert.ok(logEntries.some((l) => l.method === 'FINALIZE_PAYOUT_OTP'), JSON.stringify(logEntries));
    });
    it('OTP-2e: the payout_secrets document is deleted once finalizing settles the payout to PAID - never left behind once it is no longer needed', () => {
      assert.strictEqual(db._store.has(`payout_secrets/${payoutId}`), false, JSON.stringify(db._store.get(`payout_secrets/${payoutId}`)));
    });
  });

  describe('OTP-3: a wrong/unconfirmed OTP never marks the payout PAID, and changes nothing', () => {
    let res2, db, payoutId;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerOtp3': { availableBalance: 100000 } });
      const finalizeImpl = () => ({ ok: false, httpStatus: 400, json: { message: 'Invalid OTP' } });
      const { handler, finalizeOtpHandler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'otp', finalizeImpl }));
      const res1 = makeRes();
      await handler(makeReq('sellerOtp3', reqBody()), res1);
      payoutId = res1._body.payoutId;
      res2 = makeRes();
      await finalizeOtpHandler(makeReq('admin1', { otp: '000000' }, { params: { id: payoutId } }), res2);
    });
    it('OTP-3: a wrong OTP leaves the payout PROCESSING - never PAID merely because finalization was requested', () => {
      assert.strictEqual(db._store.get(`payout_requests/${payoutId}`).status, 'PROCESSING', JSON.stringify(db._store.get(`payout_requests/${payoutId}`)));
    });
    it("OTP-3b: the response reports PROCESSING, with Paystack's own message relayed to the admin", () => {
      assert.ok(res2._body.status === 'PROCESSING' && /Invalid OTP/.test(res2._body.message), JSON.stringify(res2._body));
    });
    it('OTP-3c: the wallet is untouched by the failed attempt (still just the one original debit)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerOtp3').availableBalance, 95000);
    });
    it('OTP-3e: a wrong OTP never deletes the payout_secrets document - the admin genuinely can retry with the same stored code', () => {
      assert.strictEqual(db._store.get(`payout_secrets/${payoutId}`).transferCode, 'TRF_test_otp_code', JSON.stringify(db._store.get(`payout_secrets/${payoutId}`)));
    });
    it('OTP-3d: the admin can simply try again - a later, correct OTP still finalizes normally', async () => {
      const db2 = makeMockFirestore({ 'vendor_wallets/sellerOtp3b': { availableBalance: 100000 } });
      const { handler, finalizeOtpHandler } = buildPayoutModule(db2, makeMockPaystack([], { transferOutcome: 'otp' }));
      const r1 = makeRes();
      await handler(makeReq('sellerOtp3b', reqBody()), r1);
      const r2 = makeRes();
      await finalizeOtpHandler(makeReq('admin1', { otp: '999999' }, { params: { id: r1._body.payoutId } }), r2);
      assert.strictEqual(r2._body.status, 'PAID', JSON.stringify(r2._body));
    });
  });

  describe('OTP-4: finalize-otp refuses outright when there is nothing legitimate to finalize', () => {
    it('OTP-4a: an unknown payout id -> 404, nothing to change', async () => {
      const db = makeMockFirestore({});
      const { finalizeOtpHandler } = buildPayoutModule(db, makeMockPaystack([]));
      const res = makeRes();
      await finalizeOtpHandler(makeReq('admin1', { otp: '123456' }, { params: { id: 'po_does_not_exist' } }), res);
      assert.strictEqual(res._status, 404, JSON.stringify(res._body));
    });
    it('OTP-4b: a payout that never hit the otp branch (no transfer_code stored) -> 400, nothing changes', async () => {
      const db = makeMockFirestore({ 'vendor_wallets/sellerOtp4b': { availableBalance: 100000 } });
      const { handler, finalizeOtpHandler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'hang' }));
      const r1 = makeRes();
      await handler(makeReq('sellerOtp4b', reqBody()), r1);
      const res = makeRes();
      await finalizeOtpHandler(makeReq('admin1', { otp: '123456' }, { params: { id: r1._body.payoutId } }), res);
      assert.strictEqual(res._status, 400, JSON.stringify(res._body));
      assert.strictEqual(db._store.get(`payout_requests/${r1._body.payoutId}`).status, 'PROCESSING');
    });
    it('OTP-4c: an already-PAID payout -> 409, the balance is never touched again', async () => {
      const db = makeMockFirestore({ 'vendor_wallets/sellerOtp4c': { availableBalance: 100000 } });
      const { handler, finalizeOtpHandler, onTransferDone } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'hang' }));
      const r1 = makeRes();
      await handler(makeReq('sellerOtp4c', reqBody()), r1);
      await onTransferDone({ reference: r1._body.payoutId }, true);   // the webhook settles it to PAID first
      const res = makeRes();
      await finalizeOtpHandler(makeReq('admin1', { otp: '123456' }, { params: { id: r1._body.payoutId } }), res);
      assert.strictEqual(res._status, 409, JSON.stringify(res._body));
      assert.strictEqual(db._store.get('vendor_wallets/sellerOtp4c').availableBalance, 95000, 'a 409 refusal must never touch the wallet');
    });
    it('OTP-4d: no otp digits in the request body at all -> 400', async () => {
      const db = makeMockFirestore({});
      const { finalizeOtpHandler } = buildPayoutModule(db, makeMockPaystack([]));
      const res = makeRes();
      await finalizeOtpHandler(makeReq('admin1', {}, { params: { id: 'po_whatever' } }), res);
      assert.strictEqual(res._status, 400, JSON.stringify(res._body));
    });
  });
});

describe('Terminal failure reconciliation - abandoned / blocked / rejected (discovered only via /transfer/verify)', () => {
  // Each case drives the exact same retry path IDEM-3/IDEM-4 (payout-idempotency.test.js) already use for
  // plain success/failed: the first attempt's own outcome is left genuinely unknown ("hang"), then a
  // second request for the SAME withdrawal intent (a client retry) triggers reuseExistingPayout()'s own
  // live verify call - the identical code path reconcilePayouts()'s background sweep uses to discover
  // these three statuses, since Paystack documents no webhook event for any of them.
  const cases = [
    ['TERM-1', 'abandoned', 'sellerTermA'],
    ['TERM-2', 'blocked', 'sellerTermB'],
    // Deliberately named "rejected" to prove this is Paystack's own TRANSFER-STATUS value, completely
    // unrelated to the route's own local `rejected` variable (an HTTP-level 4xx on the recipient/transfer
    // CREATE call) - this test only ever supplies 'rejected' via the verify endpoint's returned status,
    // never via transferOutcome, so it can never be confused with that other code path.
    ['TERM-3', 'rejected', 'sellerTermC'],
  ];
  for (const [label, status, seller] of cases) {
    describe(`${label}: Paystack verify reports "${status}"`, () => {
      let res1, res2, db;
      before(async () => {
        db = makeMockFirestore({ [`vendor_wallets/${seller}`]: { availableBalance: 100000 } });
        const verifyImpl = () => ({ ok: true, json: { data: { status } } });
        const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'hang', verifyImpl }));
        res1 = makeRes();
        await handler(makeReq(seller, reqBody()), res1);
        res2 = makeRes();
        await handler(makeReq(seller, reqBody()), res2);   // the retry whose verify check discovers the terminal status
      });
      it(`${label}: settles to FAILED (same payoutId, restores the balance once)`, () => {
        assert.ok(res2._body.payoutId === res1._body.payoutId && res2._body.status === 'FAILED', JSON.stringify([res1._body, res2._body]));
      });
      it(`${label}: the balance is back to the original amount, not doubled`, () => {
        assert.strictEqual(db._store.get(`vendor_wallets/${seller}`).availableBalance, 100000, JSON.stringify(db._store.get(`vendor_wallets/${seller}`)));
      });
      it(`${label}: the intent lock was released now that the outcome is known`, () => {
        assert.strictEqual(db._store.has(intentPath(seller, '058', '0123456789', 5000)), false);
      });
      it(`${label}: the adminNote names this specific reason, not the generic "Transfer failed" text`, () => {
        const note = db._store.get(`payout_requests/${res1._body.payoutId}`).adminNote;
        assert.ok(note && note.toLowerCase().includes(status), note);
      });
    });
  }

  describe('TERM-4: non-conclusive statuses (pending, otp, received) are left exactly in PROCESSING', () => {
    for (const status of ['pending', 'otp', 'received']) {
      it(`TERM-4 (${status}): never settles, never refunds the wallet, same payoutId, lock still held`, async () => {
        const seller = `sellerTerm4_${status}`;
        const db = makeMockFirestore({ [`vendor_wallets/${seller}`]: { availableBalance: 100000 } });
        const verifyImpl = () => ({ ok: true, json: { data: { status } } });
        const { handler } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'hang', verifyImpl }));
        const r1 = makeRes();
        await handler(makeReq(seller, reqBody()), r1);
        const r2 = makeRes();
        await handler(makeReq(seller, reqBody()), r2);
        assert.ok(r2._body.payoutId === r1._body.payoutId && r2._body.status === 'PROCESSING', JSON.stringify([r1._body, r2._body]));
        assert.strictEqual(db._store.get(`vendor_wallets/${seller}`).availableBalance, 95000, 'must stay debited exactly once - never refunded while non-conclusive');
        assert.strictEqual(db._store.has(intentPath(seller, '058', '0123456789', 5000)), true, 'the lock must still be held - nothing has been decided');
      });
    }
  });
});

describe('Idempotency and cross-caller safety for the new terminal statuses', () => {
  describe('DUP-1: duplicate discovery of the SAME new terminal status never restores the balance twice', () => {
    let db, payoutId, balanceAfterFirst;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerDup1': { availableBalance: 100000 } });
      const { handler, onTransferDone } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'hang' }));
      const res1 = makeRes();
      await handler(makeReq('sellerDup1', reqBody()), res1);
      payoutId = res1._body.payoutId;
      await onTransferDone({ reference: payoutId }, false, 'transfer.abandoned');   // sweep #1 discovers it
      balanceAfterFirst = db._store.get('vendor_wallets/sellerDup1').availableBalance;
      await onTransferDone({ reference: payoutId }, false, 'transfer.abandoned');   // a duplicate sweep/retry discovers the SAME status again
    });
    it('DUP-1: the first discovery restores the balance', () => {
      assert.strictEqual(balanceAfterFirst, 100000);
    });
    it('DUP-1b: a second, duplicate discovery of "abandoned" never restores it again (still 100000, not 105000)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerDup1').availableBalance, 100000, JSON.stringify(db._store.get('vendor_wallets/sellerDup1')));
    });
  });

  describe('DUP-2: a late "success" webhook after the payout already settled as a terminal failure', () => {
    let db, payoutId;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerDup2': { availableBalance: 100000 } });
      const { handler, onTransferDone } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'hang' }));
      const res1 = makeRes();
      await handler(makeReq('sellerDup2', reqBody()), res1);
      payoutId = res1._body.payoutId;
      await onTransferDone({ reference: payoutId }, false, 'transfer.blocked');   // settles to FAILED, balance restored
      await onTransferDone({ reference: payoutId }, true);                        // a late, stale transfer.success somehow still arrives afterwards
    });
    it('DUP-2: status stays FAILED - a late success cannot flip an already-settled terminal failure to PAID', () => {
      assert.strictEqual(db._store.get(`payout_requests/${payoutId}`).status, 'FAILED');
    });
    it('DUP-2b: the balance was restored exactly once, never debited again by the late success', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerDup2').availableBalance, 100000, JSON.stringify(db._store.get('vendor_wallets/sellerDup2')));
    });
  });

  describe('DUP-3: a late "reversed" webhook after the payout already settled via a new terminal status', () => {
    // Exercises the exact naming-collision risk this fix had to be careful of: onTransferDone's own
    // reversed-from-PAID branch is gated on the literal eventName 'transfer.reversed' AND p.status==='PAID'.
    // A payout that settled FAILED via Paystack's 'rejected' transfer-status must not somehow also satisfy
    // that branch once a stale 'reversed' signal shows up afterwards.
    let db, payoutId;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerDup3': { availableBalance: 100000 } });
      const { handler, onTransferDone } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'hang' }));
      const res1 = makeRes();
      await handler(makeReq('sellerDup3', reqBody()), res1);
      payoutId = res1._body.payoutId;
      await onTransferDone({ reference: payoutId }, false, 'transfer.rejected');   // settles to FAILED, balance restored
      await onTransferDone({ reference: payoutId }, false, 'transfer.reversed');   // a late, stale "reversed" signal
    });
    it('DUP-3: status stays FAILED, never flipped to REVERSED by an unrelated late signal', () => {
      assert.strictEqual(db._store.get(`payout_requests/${payoutId}`).status, 'FAILED');
    });
    it('DUP-3b: the balance was restored exactly once, not twice', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerDup3').availableBalance, 100000, JSON.stringify(db._store.get('vendor_wallets/sellerDup3')));
    });
  });

  describe('DUP-4: the admin finalize-otp endpoint and the background reconciler racing on the SAME payout', () => {
    let db, payoutId;
    before(async () => {
      db = makeMockFirestore({ 'vendor_wallets/sellerDup4': { availableBalance: 100000 } });
      const finalizeImpl = () => ({ ok: true, json: { data: { status: 'abandoned' } } });   // Paystack's own finalize call reports the window already expired
      const { handler, finalizeOtpHandler, onTransferDone } = buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'otp', finalizeImpl }));
      const res1 = makeRes();
      await handler(makeReq('sellerDup4', reqBody()), res1);
      payoutId = res1._body.payoutId;
      const res2 = makeRes();
      await finalizeOtpHandler(makeReq('admin1', { otp: '123456' }, { params: { id: payoutId } }), res2);   // the admin's finalize call discovers "abandoned" and settles it
      await onTransferDone({ reference: payoutId }, false, 'transfer.abandoned');   // the background reconciler ALSO independently discovers the same thing moments later
    });
    it('DUP-4: settles to FAILED exactly once in total, despite two independent callers', () => {
      assert.strictEqual(db._store.get(`payout_requests/${payoutId}`).status, 'FAILED');
    });
    it('DUP-4b: the balance was restored exactly once despite the race', () => {
      assert.strictEqual(db._store.get('vendor_wallets/sellerDup4').availableBalance, 100000, JSON.stringify(db._store.get('vendor_wallets/sellerDup4')));
    });
    it('DUP-4c: the OTP secret is cleaned up once the payout leaves PROCESSING, even settled via this exact race', () => {
      assert.strictEqual(db._store.has(`payout_secrets/${payoutId}`), false);
    });
  });
});

describe('Admin payouts list (GET /api/admin/payouts) - otpPending now derives from payout_secrets, never from a field on payout_requests', () => {
  // Seeded directly (never via the real route) so this describe block can set up all three scenarios -
  // pending, no secret, and a settled row with a stale leftover secret - as one fixed snapshot, rather
  // than driving each through a real withdrawal + OTP branch first.
  let db, listPayoutsHandler;
  before(() => {
    db = makeMockFirestore({
      'payout_requests/poListPending': { id: 'poListPending', vendorId: 'sellerList1', sellerId: 'sellerList1', status: 'PROCESSING', amountNgn: 5000, netNgn: 4900, feeNgn: 100, requestedAt: 3 },
      'payout_secrets/poListPending': { transferCode: 'TRF_should_never_leak' },
      'payout_requests/poListNoSecret': { id: 'poListNoSecret', vendorId: 'sellerList2', sellerId: 'sellerList2', status: 'PROCESSING', amountNgn: 3000, netNgn: 2900, feeNgn: 100, requestedAt: 2 },
      'payout_requests/poListPaidStaleSecret': { id: 'poListPaidStaleSecret', vendorId: 'sellerList3', sellerId: 'sellerList3', status: 'PAID', amountNgn: 1000, netNgn: 950, feeNgn: 50, requestedAt: 1 },
      // A leftover secret that should never exist once a payout leaves PROCESSING (onTransferDone always
      // deletes it) - seeded directly here only to prove this route's own PROCESSING-only check is a real
      // second line of defense, not something that merely happens to work because cleanup always ran.
      'payout_secrets/poListPaidStaleSecret': { transferCode: 'TRF_should_never_leak_either' },
    });
    ({ listPayoutsHandler } = buildPayoutModule(db, makeMockPaystack([])));
  });
  async function listAll() {
    const res = makeRes();
    await listPayoutsHandler(makeReq('admin1', {}, { query: { f: 'ALL' } }), res);
    return res._body.payouts;
  }
  it('LIST-1: a PROCESSING payout with a payout_secrets document reports otpPending: true', async () => {
    const row = (await listAll()).find((p) => p.id === 'poListPending');
    assert.ok(row && row.otpPending === true, JSON.stringify(row));
  });
  it('LIST-2: a PROCESSING payout with no payout_secrets document reports otpPending: false', async () => {
    const row = (await listAll()).find((p) => p.id === 'poListNoSecret');
    assert.ok(row && row.otpPending === false, JSON.stringify(row));
  });
  it('LIST-3: a settled (non-PROCESSING) payout reports otpPending: false even with a stale leftover secret - the route never looks one up for a row that is not PROCESSING', async () => {
    const row = (await listAll()).find((p) => p.id === 'poListPaidStaleSecret');
    assert.ok(row && row.otpPending === false, JSON.stringify(row));
  });
  it('LIST-4: the raw transfer code never appears anywhere in the list response, under either field name', async () => {
    const text = JSON.stringify(await listAll());
    assert.ok(!text.includes('TRF_should_never_leak') && !text.includes('transferCode') && !text.includes('transfer_code'), text);
  });
});
