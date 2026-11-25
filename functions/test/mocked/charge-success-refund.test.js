'use strict';
// The REAL onChargeSuccess() from functions/index.js (see ../support/chargeSuccessModule.js), run for
// the payments that cannot become an order - wrong amount, sold out, listing gone, agreed price already
// used, paid too late - and for the ordinary payment that does.
//
// Before this file existed nothing ran that function at all, and the refund at its very end threw
// ("c is not defined") on every call: Paystack was never asked, the buyer was told nothing, the
// webhook answered 500. CHARGE-1 to CHARGE-3 are that defect; each of them fails against the code as
// it was.
//
// MOCKED: the Firestore and Paystack mocks in ../support/, not live services - see
// test/integration/README.md for what that means.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildChargeSuccessModule } = require('../support/chargeSuccessModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');

// A Paystack stand-in that also keeps the BODY of every request, so a test can see exactly what a
// refund was asked for (which payment, under which reference).
function recordingPaystack(options) {
  const calls = [], log = [];
  const base = makeMockPaystack(log, options);
  const impl = async (method, urlPath, body) => { calls.push({ method, urlPath, body }); return base(method, urlPath, body); };
  return { impl, calls, refundPosts: () => calls.filter((c) => c.method === 'POST' && c.urlPath === '/refund') };
}
const checkout = (over) => Object.assign({
  status: 'INITIATED', buyerId: 'buyer1', buyerName: 'Buyer One', buyerEmail: 'b@example.com', buyerPhone: '0800',
  sellerId: 'seller1', sellerName: 'Seller One', isPageShop: false, pageId: null, pageName: null,
  productId: 'p1', productTitle: 'Blue kettle', productImage: '', variant: '', quantity: 1,
  deliveryAddress: '1 Test Street, Kano', deliveryState: 'Kano', offerPath: null,
  unitPriceKobo: 500000, subtotalKobo: 500000, deliveryKobo: 100000, escrowKobo: 7500, totalKobo: 607500,
  shipViaGigLogistics: false, createdAt: Date.now() - 60 * 1000,
}, over || {});
const charge = (reference, over) => Object.assign({ reference, currency: 'NGN', amount: 607500, paid_at: new Date().toISOString(), channel: 'card' }, over || {});
const product = (over) => Object.assign({ title: 'Blue kettle', sellerId: 'seller1', priceNgn: 5000, stock: 3, isActive: true }, over || {});

describe('onChargeSuccess() - the refund sent when a payment cannot become an order', () => {
  describe('CHARGE-1: a payment of the wrong amount is given back at once', () => {
    let db, ps, mod, threw = null;
    before(async () => {
      db = makeMockFirestore({ 'pending_checkouts/ORD-1': checkout(), 'products/p1': product() });
      ps = recordingPaystack({ refundOutcome: 'processed' });
      mod = buildChargeSuccessModule(db, ps.impl);
      try { await mod.onChargeSuccess(charge('ORD-1', { amount: 600000 })); } catch (e) { threw = e; }
    });
    it('CHARGE-1: the handler does not throw (the webhook answers 200, not 500)', () => {
      assert.strictEqual(threw, null, threw && threw.stack);
    });
    it('CHARGE-1b: exactly one refund was asked for, for this payment', () => {
      assert.strictEqual(ps.refundPosts().length, 1, JSON.stringify(ps.calls));
      assert.strictEqual(ps.refundPosts()[0].body.transaction, 'ORD-1');
    });
    it('CHARGE-1c: it was asked under the reference the checkout has on record', () => {
      const c = db._store.get('pending_checkouts/ORD-1');
      assert.ok(typeof c.refundReference === 'string' && c.refundReference.startsWith('ckoutrefund_ORD-1_'), JSON.stringify(c));
      assert.strictEqual(ps.refundPosts()[0].body.reference, c.refundReference);
    });
    it('CHARGE-1d: the checkout is REFUNDED, with the reason and what was actually paid', () => {
      const c = db._store.get('pending_checkouts/ORD-1');
      assert.strictEqual(c.status, 'REFUNDED');
      assert.strictEqual(c.reason, 'amount_mismatch');
      assert.strictEqual(c.paidKobo, 600000);
    });
    it('CHARGE-1e: the buyer was told once, and no order was made', () => {
      assert.strictEqual(mod.notifications.length, 1, JSON.stringify(mod.notifications));
      assert.strictEqual(mod.notifications[0].uid, 'buyer1');
      assert.strictEqual(db._store.has('orders/ORD-1'), false);
    });
  });

  describe('CHARGE-2: Paystack accepts the refund but has not finished it ("pending" - the normal answer)', () => {
    let db, ps, mod;
    before(async () => {
      db = makeMockFirestore({ 'pending_checkouts/ORD-2': checkout(), 'products/p1': product({ stock: 0 }) });
      ps = recordingPaystack({ refundOutcome: 'pending' });
      mod = buildChargeSuccessModule(db, ps.impl);
      await mod.onChargeSuccess(charge('ORD-2'));
    });
    it('CHARGE-2: the item had sold out, so a refund was asked for and no order was made', () => {
      assert.strictEqual(ps.refundPosts().length, 1);
      assert.strictEqual(db._store.get('pending_checkouts/ORD-2').reason, 'out_of_stock');
      assert.strictEqual(db._store.has('orders/ORD-2'), false);
    });
    it('CHARGE-2b: the checkout is not called REFUNDED before it is - it is marked as in Paystack\'s hands', () => {
      const c = db._store.get('pending_checkouts/ORD-2');
      assert.strictEqual(c.status, 'REFUND_FAILED');   // the name the apps read as "your money is being refunded"
      assert.strictEqual(c.refundInFlight, true);
      assert.strictEqual(c.refundState, 'pending');
      assert.strictEqual(c.refundReferenceFailed, false);
    });
    it('CHARGE-2c: the buyer is told now that the money is on its way back, not days later', () => {
      assert.strictEqual(mod.notifications.length, 1, JSON.stringify(mod.notifications));
      assert.match(mod.notifications[0].payload.body, /is being refunded/);
      assert.match(mod.notifications[0].payload.body, /sold out/);
    });
    it('CHARGE-2d: the stock was not touched', () => {
      assert.strictEqual(db._store.get('products/p1').stock, 0);
    });
  });

  describe('CHARGE-3: Paystack delivers the same charge.success again', () => {
    let db, ps, mod;
    before(async () => {
      db = makeMockFirestore({ 'pending_checkouts/ORD-3': checkout(), 'products/p1': product({ isActive: false }) });
      ps = recordingPaystack({ refundOutcome: 'pending' });
      mod = buildChargeSuccessModule(db, ps.impl);
      await mod.onChargeSuccess(charge('ORD-3'));
      await mod.onChargeSuccess(charge('ORD-3'));
      await mod.onChargeSuccess(charge('ORD-3'));
    });
    it('CHARGE-3: still exactly one refund request', () => {
      assert.strictEqual(ps.refundPosts().length, 1, JSON.stringify(ps.calls));
    });
    it('CHARGE-3b: still exactly one message to the buyer', () => {
      assert.strictEqual(mod.notifications.length, 1, JSON.stringify(mod.notifications));
    });
    it('CHARGE-3c: the reason recorded is that the listing is no longer available', () => {
      assert.strictEqual(db._store.get('pending_checkouts/ORD-3').reason, 'product_unavailable');
    });
  });

  describe('CHARGE-4: the reference is on record BEFORE Paystack is asked, so a crash in between cannot lead to a second refund', () => {
    let db, referenceSeenByPaystackCall, mod2, ps2;
    before(async () => {
      db = makeMockFirestore({ 'pending_checkouts/ORD-4': checkout(), 'products/p1': product() });
      const seenReferences = new Set();
      // The first server asks Paystack; at that very moment the test looks at what Firestore holds.
      const crashing = async (method, urlPath, body) => {
        if (method === 'POST' && urlPath === '/refund') {
          referenceSeenByPaystackCall = { asked: body.reference, onRecord: (db._store.get('pending_checkouts/ORD-4') || {}).refundReference };
          seenReferences.add(body.reference);            // Paystack did create the refund...
          throw new Error('server died here');           // ...and this server never learned it
        }
        return { ok: true, json: { data: {} } };
      };
      const mod1 = buildChargeSuccessModule(db, crashing);
      await assert.rejects(() => mod1.onChargeSuccess(charge('ORD-4', { amount: 1 })));
      // A new server instance, later: the retry loop finds the checkout and asks again.
      db._store.get('pending_checkouts/ORD-4').refundTriedAt -= 11 * 60 * 1000;
      ps2 = recordingPaystack({ refundOutcome: 'pending', seenReferences, refundVerifyImpl: () => ({ ok: true, json: { data: { status: 'processed' } } }) });
      mod2 = buildChargeSuccessModule(db, ps2.impl);
      await mod2.reconcileCheckouts();
    });
    it('CHARGE-4: at the moment Paystack was asked, the same reference was already stored on the checkout', () => {
      assert.ok(referenceSeenByPaystackCall && referenceSeenByPaystackCall.asked);
      assert.strictEqual(referenceSeenByPaystackCall.onRecord, referenceSeenByPaystackCall.asked);
    });
    it('CHARGE-4b: the retry asked under that SAME reference (Paystack answers 409 and makes nothing new)', () => {
      assert.strictEqual(ps2.refundPosts().length, 1);
      assert.strictEqual(ps2.refundPosts()[0].body.reference, referenceSeenByPaystackCall.asked);
    });
    it('CHARGE-4c: it then looked the refund up, found it complete, and settled the checkout', () => {
      assert.strictEqual(db._store.get('pending_checkouts/ORD-4').status, 'REFUNDED');
      assert.strictEqual(mod2.notifications.length, 1, 'the buyer hears about it once, from whichever server gets that far');
    });
  });

  describe('CHARGE-5: money that arrives for a checkout we had stopped waiting for (EXPIRED) is given back, not kept', () => {
    let db, ps, mod;
    before(async () => {
      db = makeMockFirestore({ 'pending_checkouts/ORD-5': checkout({ status: 'EXPIRED', createdAt: Date.now() - 50 * 3600 * 1000 }), 'products/p1': product() });
      ps = recordingPaystack({ refundOutcome: 'pending' });
      mod = buildChargeSuccessModule(db, ps.impl);
      await mod.onChargeSuccess(charge('ORD-5'));
    });
    it('CHARGE-5: a refund was asked for', () => {
      assert.strictEqual(ps.refundPosts().length, 1, JSON.stringify(ps.calls));
      assert.strictEqual(ps.refundPosts()[0].body.transaction, 'ORD-5');
    });
    it('CHARGE-5b: the checkout records why, and no order was made', () => {
      const c = db._store.get('pending_checkouts/ORD-5');
      assert.strictEqual(c.reason, 'checkout_too_old');
      assert.strictEqual(c.refundInFlight, true);
      assert.strictEqual(db._store.has('orders/ORD-5'), false);
    });
    it('CHARGE-5c: the buyer was told', () => {
      assert.strictEqual(mod.notifications.length, 1);
    });
  });

  describe('CHARGE-6: a payment made after the price hold ran out is given back', () => {
    let db, ps;
    before(async () => {
      db = makeMockFirestore({ 'pending_checkouts/ORD-6': checkout({ createdAt: Date.now() - 7 * 3600 * 1000 }), 'products/p1': product() });
      ps = recordingPaystack({ refundOutcome: 'processed' });
      await buildChargeSuccessModule(db, ps.impl, { checkoutHoldHours: 6 }).onChargeSuccess(charge('ORD-6'));
    });
    it('CHARGE-6: refunded with reason checkout_too_old', () => {
      const c = db._store.get('pending_checkouts/ORD-6');
      assert.strictEqual(c.status, 'REFUNDED');
      assert.strictEqual(c.reason, 'checkout_too_old');
      assert.strictEqual(ps.refundPosts().length, 1);
    });
  });

  describe('CHARGE-7: an agreed price that was already used for another order', () => {
    let db, ps;
    before(async () => {
      db = makeMockFirestore({
        'pending_checkouts/ORD-7': checkout({ offerPath: 'conversations/deal_x/messages/m1' }),
        'products/p1': product(),
        'conversations/deal_x/messages/m1': { offerUsed: true },
      });
      ps = recordingPaystack({ refundOutcome: 'pending' });
      await buildChargeSuccessModule(db, ps.impl).onChargeSuccess(charge('ORD-7'));
    });
    it('CHARGE-7: refund asked for, reason offer_already_used, no order', () => {
      assert.strictEqual(ps.refundPosts().length, 1);
      assert.strictEqual(db._store.get('pending_checkouts/ORD-7').reason, 'offer_already_used');
      assert.strictEqual(db._store.has('orders/ORD-7'), false);
    });
  });

  describe('CHARGE-8: a cart payment where one of the items has sold out', () => {
    let db, ps;
    before(async () => {
      const line = (productId, qty) => ({ productId, productTitle: productId, productImage: '', quantity: qty, variant: '', sellerId: 'seller1', sellerName: 'Seller One',
        isPageShop: false, pageId: null, pageName: null, unitPriceKobo: 100000, subtotalKobo: 100000 * qty, deliveryKobo: 0, escrowKobo: 0, totalKobo: 100000 * qty, offerPath: null });
      db = makeMockFirestore({
        'pending_checkouts/ORD-8': checkout({ isCart: true, items: [line('p1', 1), line('p2', 2)], subtotalKobo: 300000, deliveryKobo: 0, escrowKobo: 0, totalKobo: 300000 }),
        'products/p1': product({ stock: 5 }), 'products/p2': product({ stock: 1 }),
      });
      ps = recordingPaystack({ refundOutcome: 'pending' });
      await buildChargeSuccessModule(db, ps.impl).onChargeSuccess(charge('ORD-8', { amount: 300000 }));
    });
    it('CHARGE-8: the whole payment is given back and neither item\'s stock moved', () => {
      assert.strictEqual(ps.refundPosts().length, 1);
      assert.strictEqual(ps.refundPosts()[0].body.amount, undefined, 'the full payment: no amount is named');
      assert.strictEqual(db._store.get('pending_checkouts/ORD-8').reason, 'out_of_stock');
      assert.strictEqual(db._store.get('products/p1').stock, 5);
      assert.strictEqual(db._store.get('products/p2').stock, 1);
      assert.strictEqual(db._store.has('orders/ORD-8'), false);
    });
  });

  describe('CHARGE-9 (must not change): an ordinary payment still becomes an order, and nothing is refunded', () => {
    let db, ps, mod;
    before(async () => {
      db = makeMockFirestore({ 'pending_checkouts/ORD-9': checkout({ quantity: 2, subtotalKobo: 1000000, totalKobo: 1107500 }), 'products/p1': product({ stock: 3 }) });
      ps = recordingPaystack({ refundOutcome: 'processed' });
      mod = buildChargeSuccessModule(db, ps.impl);
      await mod.onChargeSuccess(charge('ORD-9', { amount: 1107500 }));
      await mod.onChargeSuccess(charge('ORD-9', { amount: 1107500 }));   // delivered twice
    });
    it('CHARGE-9: the order exists, paid and locked, with the amounts the checkout held', () => {
      const o = db._store.get('orders/ORD-9');
      assert.ok(o, 'order was created');
      assert.strictEqual(o.status, 'PAID_PENDING_ACCEPTANCE');
      assert.strictEqual(o.escrowStatus, 'LOCKED');
      assert.strictEqual(o.totalNgn, 11075);
      assert.strictEqual(o.escrowFeeNgn, 75);
      assert.strictEqual(o.subtotalNgn, 10000);
    });
    it('CHARGE-9b: stock went down by the quantity bought - once, though the event came twice', () => {
      assert.strictEqual(db._store.get('products/p1').stock, 1);
    });
    it('CHARGE-9c: the checkout is PROCESSED and Paystack was never asked for a refund', () => {
      assert.strictEqual(db._store.get('pending_checkouts/ORD-9').status, 'PROCESSED');
      assert.strictEqual(ps.refundPosts().length, 0, JSON.stringify(ps.calls));
    });
    it('CHARGE-9d: buyer and seller were each told once', () => {
      assert.deepStrictEqual(mod.notifications.map((n) => n.uid).sort(), ['buyer1', 'seller1']);
    });
  });

  describe('CHARGE-10: a payment for a reference we know nothing about is left alone', () => {
    let ps, threw = null;
    before(async () => {
      ps = recordingPaystack({ refundOutcome: 'processed' });
      try { await buildChargeSuccessModule(makeMockFirestore({}), ps.impl).onChargeSuccess(charge('ORD-UNKNOWN')); } catch (e) { threw = e; }
    });
    it('CHARGE-10: nothing throws and Paystack is not called', () => {
      assert.strictEqual(threw, null);
      assert.strictEqual(ps.calls.length, 0);
    });
  });
});
