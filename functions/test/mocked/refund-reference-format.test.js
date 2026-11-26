'use strict';
// Every refund Salog asks Paystack for carries a reference Salog makes up: it is what stops the same
// refund being paid twice, and what the refund is looked up by afterwards. Paystack only accepts a
// reference of 8 to 64 characters made of letters, digits, hyphens and underscores (its guide to
// refunds, https://paystack.com/docs/payments/refunds/, read 26 November 2026); one outside that is
// refused, and the refund would then never be accepted however often it is retried.
//
// Salog's references are <kind>_<the payment's own reference>_<16 hex>, so their length depends on
// the payment reference. This file holds them to Paystack's rule: the real functions are made to mint
// one of each kind, and the source is read for every place a reference is minted - so that a new kind
// (a longer prefix, say) cannot be added without this test being looked at.
//
// MOCKED: Firestore and Paystack are the stand-ins in ../support/. No live service is contacted, and
// whether Paystack really enforces the rule as its guide states it is not something this can show.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildOrderRefundModule } = require('../support/orderRefundModule');
const { buildRefundClaimModule } = require('../support/refundClaimModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { readIndexSource } = require('../support/extractSource');

const PAYSTACK_ACCEPTS = /^[A-Za-z0-9_-]{8,64}$/;
// A payment reference exactly as the server makes one: ORD-<the time in ms>-<8 hex, in capitals>.
const source = readIndexSource();
const PAYMENT = 'ORD-1764000000000-AB12CD34';
const neverCalled = async () => { throw new Error('Paystack is not needed to mint a reference'); };
const longAgo = Date.now() - 24 * 3600 * 1000;

describe('Refund references are ones Paystack accepts', () => {
  it('REFFORMAT-1: the payment references they are built from are made the way this test assumes', () => {
    const minted = [...source.matchAll(/const reference = `(ORD|VER)-\$\{Date\.now\(\)\}-\$\{crypto\.randomBytes\(4\)\.toString\('hex'\)\.toUpperCase\(\)\}`;/g)].map((m) => m[1]);
    assert.deepStrictEqual(minted.sort(), ['ORD', 'ORD', 'VER'], 'order/checkout and blue-tick payment references: <3 letters>-<ms>-<8 hex>');
    assert.match(PAYMENT, /^ORD-\d{13}-[0-9A-F]{8}$/);
    assert.strictEqual(PAYMENT.length, 26);
    assert.strictEqual(String(Date.now()).length, 13, 'the time in ms has 13 digits until the year 2286');
  });

  it('REFFORMAT-2: a whole order\'s refund, a removed item\'s and a payment-with-no-order\'s: each reference really minted is one Paystack accepts', async () => {
    const orders = makeMockFirestore({ [`orders/${PAYMENT}`]: { buyerId: 'b', sellerId: 's', paystackReference: PAYMENT, totalNgn: 5000, status: 'CANCELLED', escrowStatus: 'REFUND_PENDING', refundAttempts: 0, updatedAt: longAgo } });
    const whole = await buildOrderRefundModule(orders, neverCalled).claimRefundAttempt(PAYMENT);
    const claims = makeMockFirestore({
      [`orders/${PAYMENT}`]: { buyerId: 'b', sellerId: 's', paystackReference: PAYMENT, totalNgn: 3500, status: 'ACCEPTED', escrowStatus: 'LOCKED', pendingItemRefundKobo: 150000, pendingItemRefundAt: longAgo },
      [`pending_checkouts/${PAYMENT}`]: { buyerId: 'b', totalKobo: 500000, paidKobo: 500000, status: 'REFUND_NEEDED' },
    });
    const mod = buildRefundClaimModule(claims, neverCalled);
    const item = await mod.claimItemRefundAttempt(PAYMENT), checkout = await mod.claimCheckoutRefundAttempt(PAYMENT);
    const minted = { refund: whole.reference, itemrefund: item.reference, ckoutrefund: checkout.reference };
    for (const [kind, reference] of Object.entries(minted)) {
      assert.match(reference, PAYSTACK_ACCEPTS, kind);
      assert.match(reference, new RegExp(`^${kind}_${PAYMENT}_[0-9a-f]{16}$`), kind);
    }
    assert.deepStrictEqual(Object.values(minted).map((r) => r.length), [50, 54, 55]);
    // and each is the one written down on the document, to be used again on every retry
    assert.strictEqual(orders._store.get(`orders/${PAYMENT}`).refundReference, whole.reference);
    assert.strictEqual(claims._store.get(`orders/${PAYMENT}`).pendingItemRefundReference, item.reference);
    assert.strictEqual(claims._store.get(`pending_checkouts/${PAYMENT}`).refundReference, checkout.reference);
  });

  it('REFFORMAT-3: those three kinds are the only ones there are - every place the server mints a refund reference uses one of them', () => {
    const sites = source.split('\n').filter((l) => /_\$\{crypto\.randomBytes\(8\)\.toString\('hex'\)\}`/.test(l));
    const kinds = sites.map((l) => /`(\$\{referencePrefix\}|[a-z]+)_\$\{[^}]+\}_\$\{crypto\.randomBytes\(8\)/.exec(l)[1]);
    assert.deepStrictEqual(kinds.sort(), ['${referencePrefix}', 'ckoutrefund', 'itemrefund', 'refund', 'refund', 'refund'],
      'six places mint a refund reference; a new one must be added here, and its length checked against Paystack\'s 64');
    const prefixes = [...source.matchAll(/referencePrefix: '([a-z]+)'/g)].map((m) => m[1]);
    assert.deepStrictEqual(prefixes.sort(), ['ckoutrefund', 'itemrefund', 'refund']);
  });

  it('REFFORMAT-4: the room that is left - the longest kind still fits a payment reference of up to 35 characters (today\'s are 26)', () => {
    const longestKind = 'ckoutrefund', tail = '_' + '0'.repeat(16);
    const fits = (paymentReference) => PAYSTACK_ACCEPTS.test(`${longestKind}_${paymentReference}${tail}`);
    assert.strictEqual(fits(PAYMENT), true);
    assert.strictEqual(fits('X'.repeat(35)), true);
    assert.strictEqual(fits('X'.repeat(36)), false);
  });
});
