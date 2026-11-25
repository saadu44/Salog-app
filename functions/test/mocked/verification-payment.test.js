'use strict';
// REAL executed regression tests for the blue-tick payment handler in functions/index.js
// (onVerificationPaid / activateVerification) - written with the 2026-11-25 security audit fixes.
//
// What was wrong: onVerificationPaid() read the payment document, saw INITIATED, and only afterwards
// - in separate writes nothing guarded - marked it PAID and added a full period to the tick. Paystack
// delivers the same charge.success more than once as a matter of course, and
// reconcileVerifications() re-checks the same payments on a timer; two of those running at the same
// moment both saw INITIATED and both added a period. One payment, two periods.
// Now the payment is read, checked and marked PAID inside the same transaction that extends the tick.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildVerificationModule, makeMockFirestore, makeReq, makeRes } = require('../support/verificationModule');

const DAY = 24 * 3600 * 1000;
const seed = (extra) => Object.assign({
  'verification_payments/VER-1': { kind: 'USER', subjectId: 'amina', ownerId: 'amina', amountKobo: 100000, status: 'INITIATED', createdAt: 1 },
  'verifications/u_amina': { kind: 'USER', subjectId: 'amina', ownerId: 'amina', status: 'APPROVED' },
  'users/amina': { displayName: 'Amina Yusuf', isVerified: false },
}, extra || {});
const paid = (extra) => Object.assign({ reference: 'VER-1', currency: 'NGN', amount: 100000 }, extra || {});
const days = (ms) => Math.round((ms - Date.now()) / DAY);

describe('onVerificationPaid - one payment extends the tick exactly once', () => {
  it('VP-1: a paid, approved request becomes ACTIVE for the configured number of days and the tick is switched on', async () => {
    const m = buildVerificationModule(seed());
    await m.onVerificationPaid(paid());
    const v = m.db._store.get('verifications/u_amina');
    assert.strictEqual(v.status, 'ACTIVE');
    assert.strictEqual(days(v.expiresAt), 30);
    assert.strictEqual(v.lastPaymentRef, 'VER-1');
    assert.strictEqual(m.db._store.get('verification_payments/VER-1').status, 'PAID');
    assert.strictEqual(m.db._store.get('users/amina').isVerified, true);
    assert.deepStrictEqual(m.notices.map((n) => [n.uid, n.title]), [['amina', 'You are verified']]);
  });

  it('VP-2: the same delivery arriving again later changes nothing (as before)', async () => {
    const m = buildVerificationModule(seed());
    await m.onVerificationPaid(paid());
    const first = m.db._store.get('verifications/u_amina').expiresAt;
    await m.onVerificationPaid(paid());
    await m.onVerificationPaid(paid());
    assert.strictEqual(m.db._store.get('verifications/u_amina').expiresAt, first);
    assert.strictEqual(m.notices.length, 1);
  });

  it('VP-3 (THE BUG this closes): two deliveries of the same payment at the SAME moment still add only one period', async () => {
    // Two server-side handlers on one database: the webhook, and the reconcile timer (or a second
    // webhook delivery). B runs start to finish at the exact point A has read the payment as
    // INITIATED but not yet written anything - the interleaving that used to pay out twice.
    const db = makeMockFirestore(seed());
    const a = buildVerificationModule(db);
    const b = buildVerificationModule(db);
    // A's first, plain read of the payment gets the value as it was at that instant (frozen - a real
    // snapshot does not change after it is read), and B's whole run happens before A carries on.
    const realDoc = db.doc;
    let armed = true;
    db.doc = (p) => {
      const d = realDoc(p);
      if (p !== 'verification_payments/VER-1') return d;
      const realGet = d.get;
      d.get = async () => {
        const snap = await realGet();
        const value = snap.exists ? JSON.parse(JSON.stringify(snap.data())) : undefined;
        if (armed) { armed = false; await b.onVerificationPaid(paid()); }
        return { exists: snap.exists, data: () => value };
      };
      return d;
    };
    await a.onVerificationPaid(paid());
    db.doc = realDoc;
    assert.strictEqual(b.notices.length, 1, 'B really did run, and complete, in the middle of A');
    const v = db._store.get('verifications/u_amina');
    assert.strictEqual(days(v.expiresAt), 30, 'exactly one period - not 60 days');
    assert.strictEqual(a.notices.length + b.notices.length, 1, 'and the person is told once');
    assert.strictEqual(db._store.get('verification_payments/VER-1').status, 'PAID');
  });

  it('VP-3b: the same race one step later - B lands after A has already begun its own transaction', async () => {
    const db = makeMockFirestore(seed());
    const a = buildVerificationModule(db);
    const b = buildVerificationModule(db);
    let armed = true;
    db.onRead = async (path) => {
      if (armed && path === 'verification_payments/VER-1') { armed = false; await b.onVerificationPaid(paid()); }
    };
    await a.onVerificationPaid(paid());
    db.onRead = null;
    assert.strictEqual(b.notices.length, 1, 'B really did run in the middle of A');
    assert.strictEqual(days(db._store.get('verifications/u_amina').expiresAt), 30);
    assert.strictEqual(a.notices.length, 0, 'A was made to start again, found the payment used, and did nothing');
  });

  it('VP-4: the same holds for a RENEWAL - a second period is added once, on top of the time still left', async () => {
    const until = Date.now() + 5 * DAY;
    const db = makeMockFirestore(seed({ 'verifications/u_amina': { kind: 'USER', subjectId: 'amina', ownerId: 'amina', status: 'ACTIVE', expiresAt: until } }));
    const a = buildVerificationModule(db);
    const b = buildVerificationModule(db);
    let armed = true;
    db.onRead = async (path) => {
      if (armed && path === 'verification_payments/VER-1') { armed = false; await b.onVerificationPaid(paid()); }
    };
    await a.onVerificationPaid(paid());
    db.onRead = null;
    assert.strictEqual(db._store.get('verifications/u_amina').expiresAt, until + 30 * DAY);
  });

  it('VP-5: two DIFFERENT payments each add their own period (the guard is per payment, not per person)', async () => {
    const m = buildVerificationModule(seed({
      'verification_payments/VER-2': { kind: 'USER', subjectId: 'amina', ownerId: 'amina', amountKobo: 100000, status: 'INITIATED', createdAt: 2 },
    }));
    await m.onVerificationPaid(paid());
    await m.onVerificationPaid(paid({ reference: 'VER-2' }));
    assert.strictEqual(days(m.db._store.get('verifications/u_amina').expiresAt), 60);
  });

  it('VP-6: a payment of the wrong amount gives no tick and is refunded', async () => {
    const m = buildVerificationModule(seed());
    await m.onVerificationPaid(paid({ amount: 100 }));
    assert.strictEqual(m.db._store.get('verifications/u_amina').status, 'APPROVED');
    assert.strictEqual(m.db._store.get('users/amina').isVerified, false);
    assert.deepStrictEqual(m.db._store.get('verification_payments/VER-1').status, 'REFUND_NEEDED');
    assert.strictEqual(m.db._store.get('verification_payments/VER-1').paidKobo, 100);
    assert.deepStrictEqual(m.refunds, [{ transaction: 'VER-1' }]);
  });

  it('VP-7: ...and the wrong currency likewise', async () => {
    const m = buildVerificationModule(seed());
    await m.onVerificationPaid(paid({ currency: 'USD' }));
    assert.strictEqual(m.db._store.get('verification_payments/VER-1').status, 'REFUND_NEEDED');
    assert.strictEqual(m.refunds.length, 1);
    assert.strictEqual(m.db._store.get('users/amina').isVerified, false);
  });

  it('VP-8: two deliveries of a wrong-amount payment at the same moment ask Paystack for ONE refund, not two', async () => {
    const db = makeMockFirestore(seed());
    const a = buildVerificationModule(db);
    const b = buildVerificationModule(db);
    const realDoc = db.doc;
    let armed = true;
    db.doc = (p) => {
      const d = realDoc(p);
      if (p !== 'verification_payments/VER-1') return d;
      const realGet = d.get;
      d.get = async () => {
        const snap = await realGet();
        const value = snap.exists ? JSON.parse(JSON.stringify(snap.data())) : undefined;
        if (armed) { armed = false; await b.onVerificationPaid(paid({ amount: 100 })); }
        return { exists: snap.exists, data: () => value };
      };
      return d;
    };
    await a.onVerificationPaid(paid({ amount: 100 }));
    db.doc = realDoc;
    assert.strictEqual(b.refunds.length, 1, 'B really did run in the middle of A');
    assert.strictEqual(a.refunds.length + b.refunds.length, 1);
  });

  it('VP-9: a reference this server never issued is ignored completely', async () => {
    const m = buildVerificationModule(seed());
    await m.onVerificationPaid(paid({ reference: 'VER-NOT-OURS' }));
    assert.strictEqual(m.db._store.get('verifications/u_amina').status, 'APPROVED');
    assert.strictEqual(m.db._store.has('verification_payments/VER-NOT-OURS'), false);
    assert.strictEqual(m.notices.length, 0);
  });

  it('VP-10: a payment already marked EXPIRED or REFUND_NEEDED can never give a tick afterwards', async () => {
    for (const status of ['EXPIRED', 'REFUND_NEEDED', 'PAID']) {
      const m = buildVerificationModule(seed({ 'verification_payments/VER-1': { kind: 'USER', subjectId: 'amina', ownerId: 'amina', amountKobo: 100000, status, createdAt: 1 } }));
      await m.onVerificationPaid(paid());
      assert.strictEqual(m.db._store.get('verifications/u_amina').status, 'APPROVED', status);
      assert.strictEqual(m.db._store.get('users/amina').isVerified, false, status);
    }
  });
});

describe('activateVerification - the free path is unchanged', () => {
  it('VP-11: with no payment document (price set to 0, or given by an admin) it simply activates, every time it is called', async () => {
    const m = buildVerificationModule(seed());
    assert.strictEqual(await m.activateVerification('USER', 'amina', 'amina', { verifyDays: 30 }, 'FREE'), true);
    assert.strictEqual(m.db._store.get('verifications/u_amina').status, 'ACTIVE');
    assert.strictEqual(m.db._store.get('verifications/u_amina').lastPaymentRef, 'FREE');
    assert.strictEqual(m.db._store.get('users/amina').isVerified, true);
  });

  it('VP-12: POST /api/verification/pay with a price of 0 activates at once through that same path', async () => {
    const m = buildVerificationModule(seed(), { getSettings: async () => ({ verifyDays: 30, verifyPriceUserNgn: 0, verifyPricePageNgn: 0 }) });
    const res = makeRes();
    await m.pay(makeReq('amina', { kind: 'USER' }), res);
    assert.deepStrictEqual(res._body, { activated: true });
    assert.strictEqual(m.db._store.get('users/amina').isVerified, true);
  });
});
