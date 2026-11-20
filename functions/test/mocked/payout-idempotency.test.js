'use strict';
// REAL executed adversarial test for the payout IDEMPOTENCY fix in functions/index.js: a single
// withdrawal intent (same seller, same bank destination, same amount) must tie up at most one real
// Paystack transfer, however many times the client retries it - a slow network, a timeout, an app
// restart or a SERVER restart must all land on the exact same payout record and the exact same
// Paystack reference, never a fresh one. Extracted byte-for-byte from the CURRENT functions/index.js
// (see ../support/payoutModule.js) against a Firestore mock that models REAL optimistic-concurrency
// transactions (per-document versions, commit-time conflict detection, automatic retry of the whole
// transaction callback on conflict - see ../support/mockFirestore.js) - not just a stage-then-apply
// mock - because the concurrency guarantee this fix depends on cannot be exercised honestly without
// that.
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services. No live Firestore
// Emulator or live Paystack test account was reachable from the sandbox this suite was written in
// (outbound access to the registries/SDKs needed to stand one up was blocked by network policy, not by
// a code issue) - see test/integration/README.md for exactly what that means and how to add a real
// integration suite later.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildPayoutModule } = require('../support/payoutModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes } = require('../support/httpHarness');

// The same key format the real code documents: uid_bankCode_accountNumber_amountKobo. Used only to
// locate the lock document in the mock store for assertions - never to decide test outcomes.
const intentPath = (uid, bankCode, accountNumber, amountNgn) => `payout_intents/${uid}_${bankCode}_${accountNumber}_${Math.round(amountNgn * 100)}`;
const reqBody = (overrides) => Object.assign({ amountNgn: 5000, accountNumber: '0123456789', bankCode: '058', bankName: 'GTBank' }, overrides);

// Helper used by IDEM-6: resolves an already-created, still-PROCESSING payoutId to a terminal state via
// a CLIENT retry hitting the real route again (one of the three legitimate ways a PROCESSING payout
// gets settled - the other two, the webhook and the reconciler, are exercised directly in IDEM-10/11).
// Always goes through the real extracted route code, never a hand-rolled shortcut.
async function reuseViaModule(db, callLog, payoutId, verifyImpl) {
  const mod = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang', verifyImpl }));
  const p = db._store.get(`payout_requests/${payoutId}`);
  const res = makeRes();
  await mod.handler(makeReq(p.vendorId, reqBody({ amountNgn: p.amountNgn, accountNumber: p.accountNumber, bankCode: p.bankCode, bankName: p.bankName })), res);
  return res._body;
}

describe('/api/payouts/instant-transfer - idempotency lock', () => {
  describe('IDEM-1 (baseline): a single legitimate withdrawal still succeeds', () => {
    let res, callLog, db;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller1': { availableBalance: 100000 } });
      const { handler } = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'success' }));
      res = makeRes();
      await handler(makeReq('seller1', reqBody()), res);
    });
    it('IDEM-1: a normal withdrawal still succeeds', () => {
      assert.ok(res._body && res._body.ok === true && res._body.status === 'PROCESSING', JSON.stringify(res._body));
    });
    it('IDEM-1b: exactly one /transfer call was made', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
    it('IDEM-1c: the intent lock exists, pointing at this payoutId', () => {
      assert.strictEqual(db._store.get(intentPath('seller1', '058', '0123456789', 5000)).payoutId, res._body.payoutId);
    });
    it('IDEM-1d: the wallet was debited exactly once', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller1').availableBalance, 95000, JSON.stringify(db._store.get('vendor_wallets/seller1')));
    });
  });

  describe('IDEM-2: a duplicate request while the original transfer\'s outcome is genuinely still unknown', () => {
    let res1, res2, callLog, db;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller2': { availableBalance: 100000 } });
      const paystackImpl = makeMockPaystack(callLog, { transferOutcome: 'hang' });   // the FIRST transfer call's own outcome is unknown to us
      const { handler } = buildPayoutModule(db, paystackImpl);
      res1 = makeRes();
      await handler(makeReq('seller2', reqBody()), res1);
      res2 = makeRes();
      await handler(makeReq('seller2', reqBody()), res2);   // the client retrying after a timeout
    });
    it('IDEM-2: the retry reuses the exact same payoutId', () => {
      assert.strictEqual(res2._body.payoutId, res1._body.payoutId, JSON.stringify([res1._body, res2._body]));
    });
    it('IDEM-2b: the retry is marked as reused, still PROCESSING', () => {
      assert.ok(res2._body.reused === true && res2._body.status === 'PROCESSING', JSON.stringify(res2._body));
    });
    it('IDEM-2c: /transfer was called exactly ONCE across both requests', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
    it('IDEM-2d: the wallet was debited exactly once, not twice', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller2').availableBalance, 95000, JSON.stringify(db._store.get('vendor_wallets/seller2')));
    });
  });

  describe('IDEM-2b: the EXACT gap reported - a retry arriving more than 2 minutes later, while the outcome is still unknown', () => {
    // Confirmed by running this exact scenario against the pre-fix code from git history, which does
    // produce two different payoutIds and two /transfer calls - see the PR description for that
    // sanity check. The new lock has no time limit at all, so the retry must be reused identically
    // whether it comes back immediately or, as here, more than two minutes later.
    let res1, res2, callLog, db;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller2b': { availableBalance: 100000 } });
      const { handler } = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang' }));
      res1 = makeRes();
      await handler(makeReq('seller2b', reqBody()), res1);
      db._store.get('vendor_wallets/seller2b').lastPayoutAt -= 3 * 60 * 1000;   // simulate the client's retry arriving 3 minutes later
      res2 = makeRes();
      await handler(makeReq('seller2b', reqBody()), res2);
    });
    it('IDEM-2b: a retry more than 2 minutes later still reuses the exact same payoutId (no time limit on the lock)', () => {
      assert.ok(res2._body.payoutId === res1._body.payoutId && res2._body.reused === true, JSON.stringify([res1._body, res2._body]));
    });
    it('IDEM-2b-ii: /transfer was still only ever called once', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
    it('IDEM-2b-iii: the wallet was debited exactly once, not twice', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller2b').availableBalance, 95000, JSON.stringify(db._store.get('vendor_wallets/seller2b')));
    });
  });

  describe('IDEM-3: a successful retry - the retry\'s own live verify check finds Paystack actually says success', () => {
    let res1, res2, callLog, db;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller3': { availableBalance: 100000 } });
      const verifyImpl = () => ({ ok: true, json: { data: { status: 'success' } } });
      const { handler } = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang', verifyImpl }));
      res1 = makeRes();
      await handler(makeReq('seller3', reqBody()), res1);
      res2 = makeRes();
      await handler(makeReq('seller3', reqBody()), res2);
    });
    it('IDEM-3: the retry settles and reports PAID', () => {
      assert.ok(res2._body.payoutId === res1._body.payoutId && res2._body.status === 'PAID', JSON.stringify(res2._body));
    });
    it('IDEM-3b: /transfer itself was still only ever called once', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
    it('IDEM-3c: the wallet was debited once and never re-credited', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller3').availableBalance, 95000, JSON.stringify(db._store.get('vendor_wallets/seller3')));
    });
    it('IDEM-3d: the intent lock was released now that the outcome is known', () => {
      assert.strictEqual(db._store.has(intentPath('seller3', '058', '0123456789', 5000)), false);
    });
  });

  describe('IDEM-4: a retry discovers the original actually failed', () => {
    // IDEM-4 itself needs the wallet balance AS IT STOOD right after the first attempt, before the
    // retry's refund runs - a snapshot only before() can take, since every it() below only runs once
    // before() (both the first attempt AND the retry) has already finished. Reading db._store live from
    // an it() would always see the POST-retry state (IDEM-4c's 100000), never this intermediate one.
    let res1, res2, callLog, db, balanceAfterFirstAttempt;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller4': { availableBalance: 100000 } });
      const verifyImpl = () => ({ ok: true, json: { data: { status: 'failed' } } });
      const { handler } = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang', verifyImpl }));
      res1 = makeRes();
      await handler(makeReq('seller4', reqBody()), res1);
      balanceAfterFirstAttempt = db._store.get('vendor_wallets/seller4').availableBalance;
      res2 = makeRes();
      await handler(makeReq('seller4', reqBody()), res2);
    });
    it('IDEM-4: after the first (unknown-outcome) attempt the wallet is already debited', () => {
      assert.strictEqual(balanceAfterFirstAttempt, 95000);
    });
    it('IDEM-4b: the retry settles and reports FAILED', () => {
      assert.ok(res2._body.payoutId === res1._body.payoutId && res2._body.status === 'FAILED', JSON.stringify(res2._body));
    });
    it('IDEM-4c: the balance was restored - back to the original 100000, not 105000', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller4').availableBalance, 100000, JSON.stringify(db._store.get('vendor_wallets/seller4')));
    });
    it('IDEM-4d: /transfer was still only ever called once (the retry never sent another)', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
  });

  describe('IDEM-5: every signal is uncertain - network timeout on the original AND on every retry\'s verify check', () => {
    let res1, res2, res3, callLog, db;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller5': { availableBalance: 100000 } });
      const { handler } = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang', verifyImpl: null }));   // verify defaults to networkError
      res1 = makeRes();
      await handler(makeReq('seller5', reqBody()), res1);
      res2 = makeRes();
      await handler(makeReq('seller5', reqBody()), res2);
      res3 = makeRes();
      await handler(makeReq('seller5', reqBody()), res3);   // a second retry, for good measure
    });
    it('IDEM-5: three attempts at an always-uncertain outcome all report the same payoutId, still PROCESSING', () => {
      assert.ok([res1, res2, res3].every((r) => r._body.payoutId === res1._body.payoutId) && res3._body.status === 'PROCESSING', JSON.stringify([res1._body, res2._body, res3._body]));
    });
    it('IDEM-5b: /transfer was still only ever called once across all three attempts', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
    it('IDEM-5c: the lock is still held - nothing has been decided yet', () => {
      assert.strictEqual(db._store.has(intentPath('seller5', '058', '0123456789', 5000)), true);
    });
  });

  describe('IDEM-6: a genuinely NEW withdrawal after the previous identical one fully resolved', () => {
    // IDEM-6a needs to know whether the lock was released right after the FIRST withdrawal settled -
    // before the second, brand-new withdrawal (same uid+bank+amount, so the SAME lock key) takes the
    // lock again. Every it() below only runs after before() has finished BOTH withdrawals, so by then
    // the lock is held again by the second one; only a snapshot taken mid-before(), between the two
    // calls, can see the moment the first withdrawal's lock was actually released.
    let res1, res2, settled, callLog, db, lockReleasedAfterSettlement;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller6': { availableBalance: 100000 } });
      const { handler } = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang' }));
      res1 = makeRes();
      await handler(makeReq('seller6', reqBody()), res1);   // outcome unknown for now - stays PROCESSING, lock held

      const verifyImpl = () => ({ ok: true, json: { data: { status: 'success' } } });
      settled = await reuseViaModule(db, callLog, res1._body.payoutId, verifyImpl);   // settle it to PAID, same as a webhook/reconciler would
      lockReleasedAfterSettlement = !db._store.has(intentPath('seller6', '058', '0123456789', 5000));

      // Push the wallet's own unrelated 15-second double-tap cooldown into the past, so this test only
      // exercises the idempotency LOCK (already released above), not the separate, unrelated cooldown.
      db._store.get('vendor_wallets/seller6').lastPayoutAt -= 20_000;
      res2 = makeRes();
      await handler(makeReq('seller6', reqBody()), res2);   // a brand-new withdrawal, same bank+amount, submitted AFTER the first is done
    });
    it('IDEM-6a: the first withdrawal settles to PAID and its lock is released', () => {
      assert.ok(settled.status === 'PAID' && lockReleasedAfterSettlement, JSON.stringify({ settled, lockReleasedAfterSettlement }));
    });
    it('IDEM-6b: a genuinely new withdrawal with the same bank+amount gets a FRESH payoutId once the previous one is resolved', () => {
      assert.ok(res2._body.payoutId !== res1._body.payoutId && res2._body.reused !== true, JSON.stringify([res1._body, res2._body]));
    });
    it('IDEM-6c: the wallet was debited twice in total (5000 + 5000), once per real withdrawal', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller6').availableBalance, 90000, JSON.stringify(db._store.get('vendor_wallets/seller6')));
    });
  });

  describe('IDEM-7: server restart - a fresh module instance (no shared in-process state) must still find and reuse the record', () => {
    let res1, res2, callLog, db;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller7': { availableBalance: 100000 } });
      const moduleA = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang' }));
      res1 = makeRes();
      await moduleA.handler(makeReq('seller7', reqBody()), res1);   // the "server" dies right after this, outcome unknown

      // Simulate the restart: a completely fresh require of the same route code (buildPayoutModule
      // writes a new temp file and requires it fresh every call), zero shared JS state, only the
      // arguments handed to it again - exactly what a real restart would also have: the persistent db,
      // nothing else.
      const moduleB = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang' }));
      res2 = makeRes();
      await moduleB.handler(makeReq('seller7', reqBody()), res2);
    });
    it('IDEM-7: the post-restart retry reuses the pre-restart payoutId', () => {
      assert.strictEqual(res2._body.payoutId, res1._body.payoutId, JSON.stringify([res1._body, res2._body]));
    });
    it('IDEM-7b: /transfer was only ever called once, before the restart', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
    it('IDEM-7c: the wallet was debited exactly once', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller7').availableBalance, 95000);
    });
  });

  describe('IDEM-8: a genuine, forced concurrent race - double tap / two devices at almost the same instant', () => {
    // Two transactions both read the intent lock as NOT YET existing before either commits. Only one
    // may actually win; the other's commit-time conflict check must force it to retry and discover the
    // lock, taking the reuse path - never both creating a payout, never double-debiting the wallet.
    let resA, resB, callLog, db;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller8': { availableBalance: 100000 } });
      const paystackImpl = makeMockPaystack(callLog, { transferOutcome: 'success' });
      const moduleA = buildPayoutModule(db, paystackImpl);
      const moduleB = buildPayoutModule(db, paystackImpl);
      const path8 = intentPath('seller8', '058', '0123456789', 5000);

      let releaseA; const released = new Promise((resolve) => { releaseA = resolve; });
      let pausedOnce = false;
      db.onRead = async (p, attempt) => {
        if (p === path8 && attempt === 0 && !pausedOnce) { pausedOnce = true; await released; }
      };

      resA = makeRes();
      const pA = moduleA.handler(makeReq('seller8', reqBody()), resA);   // starts, pauses right after reading the (not-yet-existing) intent

      await new Promise((r) => setImmediate(r));   // let A actually reach and hang at the pause point

      resB = makeRes();
      await moduleB.handler(makeReq('seller8', reqBody()), resB);        // runs to completion unpaused - wins the lock

      releaseA();
      await pA;   // A resumes, its commit-time check sees the intent's version changed -> automatic retry -> sees it exists -> reuse path
      db.onRead = null;
    });
    it('IDEM-8: both callers ended up reporting the SAME payoutId', () => {
      assert.strictEqual(resA._body.payoutId, resB._body.payoutId, JSON.stringify([resA._body, resB._body]));
    });
    it('IDEM-8b: exactly one of the two was the real new claim (not marked reused), the other reused it', () => {
      assert.strictEqual([resA._body.reused, resB._body.reused].filter((r) => r === true).length, 1, JSON.stringify([resA._body, resB._body]));
    });
    it('IDEM-8c: /transfer was called exactly ONCE despite the race', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
    it('IDEM-8d: the wallet was debited exactly once, not twice', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller8').availableBalance, 95000, JSON.stringify(db._store.get('vendor_wallets/seller8')));
    });
  });

  describe('IDEM-9: double-tap under natural scheduling, no forced instrumentation', () => {
    // Fire two identical requests via Promise.all and let Node's own interleaving do what it does -
    // the outcome guarantee must hold either way (fully serial or genuinely interleaved).
    let resA, resB, callLog, db;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller9': { availableBalance: 100000 } });
      const paystackImpl = makeMockPaystack(callLog, { transferOutcome: 'success' });
      const { handler } = buildPayoutModule(db, paystackImpl);
      resA = makeRes(); resB = makeRes();
      await Promise.all([
        handler(makeReq('seller9', reqBody()), resA),
        handler(makeReq('seller9', reqBody()), resB),
      ]);
    });
    it('IDEM-9: a double-tap (Promise.all) never produces two different payoutIds', () => {
      assert.strictEqual(resA._body.payoutId, resB._body.payoutId, JSON.stringify([resA._body, resB._body]));
    });
    it('IDEM-9b: /transfer was called exactly once', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
    it('IDEM-9c: the wallet was debited exactly once', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller9').availableBalance, 95000, JSON.stringify(db._store.get('vendor_wallets/seller9')));
    });
  });

  describe('IDEM-10: duplicate webhook delivery, PAID', () => {
    // Paystack retries webhooks on anything but a 200, so the exact same transfer.success event can
    // arrive twice. This calls onTransferDone DIRECTLY, twice - exactly how two webhook deliveries
    // would, never through the client-facing route. The second delivery must be a pure no-op.
    let db, payoutId, processedAt1, processedAt2;
    before(async () => {
      const callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller10': { availableBalance: 100000 } });
      const { handler, onTransferDone } = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang' }));
      const res1 = makeRes();
      await handler(makeReq('seller10', reqBody()), res1);
      payoutId = res1._body.payoutId;

      await onTransferDone({ reference: payoutId }, true);   // webhook delivery #1: transfer.success
      processedAt1 = db._store.get(`payout_requests/${payoutId}`).processedAt;

      await onTransferDone({ reference: payoutId }, true);   // webhook delivery #2: the exact same event, redelivered
      processedAt2 = db._store.get(`payout_requests/${payoutId}`).processedAt;
    });
    it('IDEM-10: the payout settled to PAID on the first delivery', () => {
      assert.strictEqual(db._store.get(`payout_requests/${payoutId}`).status, 'PAID');
    });
    it('IDEM-10b: the intent lock was released', () => {
      assert.strictEqual(db._store.has(intentPath('seller10', '058', '0123456789', 5000)), false);
    });
    it('IDEM-10c: a second, duplicate delivery is a pure no-op (processedAt unchanged, still PAID)', () => {
      assert.ok(processedAt1 === processedAt2 && db._store.get(`payout_requests/${payoutId}`).status === 'PAID', JSON.stringify({ processedAt1, processedAt2 }));
    });
    it('IDEM-10d: the wallet was never credited (PAID does not refund)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller10').availableBalance, 95000);
    });
  });

  describe('IDEM-11: duplicate webhook delivery, FAILED', () => {
    // The second delivery must not restore the balance a second time.
    let db, balanceAfterFirstDelivery;
    before(async () => {
      const callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller11': { availableBalance: 100000 } });
      const { handler, onTransferDone } = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang' }));
      const res1 = makeRes();
      await handler(makeReq('seller11', reqBody()), res1);
      const payoutId = res1._body.payoutId;
      await onTransferDone({ reference: payoutId }, false);   // webhook delivery #1: transfer.failed
      balanceAfterFirstDelivery = db._store.get('vendor_wallets/seller11').availableBalance;
      await onTransferDone({ reference: payoutId }, false);   // webhook delivery #2: redelivered (Paystack retries on anything but 200)
    });
    it('IDEM-11: first delivery restores the balance', () => {
      assert.strictEqual(balanceAfterFirstDelivery, 100000);
    });
    it('IDEM-11b: a second FAILED delivery does not restore the balance again (still 100000, not 105000)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller11').availableBalance, 100000, JSON.stringify(db._store.get('vendor_wallets/seller11')));
    });
  });

  describe('IDEM-12: a definite Paystack verify answer that is neither success nor failed/reversed (e.g. "pending")', () => {
    // Added in the follow-up verification pass: Paystack itself has simply not decided yet. The route
    // must treat this exactly like an uncertain/unknown outcome: never settle, never send a second
    // transfer, same payoutId, lock stays held. Exercises the "any other status" branch of
    // reuseExistingPayout() that IDEM-2/3/4/5 never specifically hit, since those only ever returned
    // success/failed/reversed/networkError.
    let res1, res2, callLog, db;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller12': { availableBalance: 100000 } });
      const verifyImpl = () => ({ ok: true, json: { data: { status: 'pending' } } });
      const { handler } = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang', verifyImpl }));
      res1 = makeRes();
      await handler(makeReq('seller12', reqBody()), res1);
      res2 = makeRes();
      await handler(makeReq('seller12', reqBody()), res2);
    });
    it('IDEM-12: a definite-but-not-final verify status ("pending") settles nothing - same payoutId, still PROCESSING', () => {
      assert.ok(res2._body.payoutId === res1._body.payoutId && res2._body.status === 'PROCESSING', JSON.stringify([res1._body, res2._body]));
    });
    it('IDEM-12b: /transfer was still only ever called once', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
    it('IDEM-12c: the lock is still held - nothing has been decided', () => {
      assert.strictEqual(db._store.has(intentPath('seller12', '058', '0123456789', 5000)), true);
    });
  });

  describe('IDEM-13: a FAILED VERIFICATION REQUEST that is a definite HTTP error, not a bare network error (e.g. a 404)', () => {
    // Must be treated with the same caution as a network timeout: never guessed as failed, never a
    // reason to refund or retry the transfer.
    let res1, res2, callLog, db;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller13': { availableBalance: 100000 } });
      const verifyImpl = () => ({ ok: false, httpStatus: 404, json: { message: 'Transfer not found' } });
      const { handler } = buildPayoutModule(db, makeMockPaystack(callLog, { transferOutcome: 'hang', verifyImpl }));
      res1 = makeRes();
      await handler(makeReq('seller13', reqBody()), res1);
      res2 = makeRes();
      await handler(makeReq('seller13', reqBody()), res2);
    });
    it('IDEM-13: a definite HTTP error from verify (404) is treated as uncertain, not as failure - same payoutId, still PROCESSING', () => {
      assert.ok(res2._body.payoutId === res1._body.payoutId && res2._body.status === 'PROCESSING', JSON.stringify([res1._body, res2._body]));
    });
    it('IDEM-13b: the wallet is NOT refunded just because the verify call itself errored', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller13').availableBalance, 95000, JSON.stringify(db._store.get('vendor_wallets/seller13')));
    });
    it('IDEM-13c: /transfer was still only ever called once', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 1, JSON.stringify(callLog));
    });
  });

  describe('IDEM-14: direct, explicit proof for "legitimate identical withdrawals"', () => {
    // After the FIRST withdrawal is fully settled to PAID (via the webhook, not just a retry), a
    // second, genuinely separate withdrawal - same seller, same bank, same account, same amount - must
    // not just get a different payoutId (IDEM-6 already showed that): it must actually cause a REAL
    // second call to Paystack's /transfer endpoint. Counting callLog here (2 real /transfer calls
    // total) is a stronger, more direct assertion than IDEM-6's wallet-balance inference.
    let res1, res2, callLog, db, firstFullyPaid;
    before(async () => {
      callLog = [];
      db = makeMockFirestore({ 'vendor_wallets/seller14': { availableBalance: 200000 } });
      const paystackImpl = makeMockPaystack(callLog, { transferOutcome: 'success' });
      const { handler, onTransferDone } = buildPayoutModule(db, paystackImpl);
      res1 = makeRes();
      await handler(makeReq('seller14', reqBody()), res1);
      await onTransferDone({ reference: res1._body.payoutId }, true);   // the webhook settles the FIRST withdrawal to PAID
      firstFullyPaid = db._store.get(`payout_requests/${res1._body.payoutId}`).status === 'PAID' && !db._store.has(intentPath('seller14', '058', '0123456789', 5000));

      db._store.get('vendor_wallets/seller14').lastPayoutAt -= 20_000;   // clear the unrelated 15s double-tap cooldown only - not the idempotency lock, which is already released above
      res2 = makeRes();
      await handler(makeReq('seller14', reqBody()), res2);   // a second, genuinely separate, intentional withdrawal - same bank+amount, submitted after the first is fully done
    });
    it('IDEM-14 setup: the first withdrawal is fully PAID and its lock released', () => {
      assert.strictEqual(firstFullyPaid, true);
    });
    it('IDEM-14: the second genuine withdrawal gets its OWN fresh payoutId, not the first one reused', () => {
      assert.ok(res2._body.payoutId !== res1._body.payoutId && res2._body.reused !== true, JSON.stringify([res1._body, res2._body]));
    });
    it('IDEM-14b: a REAL second /transfer call was actually sent to Paystack - two real transfers total, not one reused', () => {
      assert.strictEqual(callLog.filter((u) => u === '/transfer').length, 2, JSON.stringify(callLog));
    });
    it('IDEM-14c: the wallet reflects two separate real debits (200000 - 5000 - 5000 = 190000)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller14').availableBalance, 190000, JSON.stringify(db._store.get('vendor_wallets/seller14')));
    });
  });
});
