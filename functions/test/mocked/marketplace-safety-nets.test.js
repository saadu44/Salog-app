'use strict';
// Five smaller repairs to the marketplace's money paths, each run against the real code from the
// CURRENT functions/index.js (see ../support/):
//   HOOK     - the Paystack webhook's signature check (it had no test), and a second lock on it: the
//              route itself believes nothing when there is no secret key to check against;
//   DISPUTE  - a chargeback Paystack reports is written down and the order marked (it was dropped);
//   SHIPPING - an order left in the status SHIPPING is un-stuck;
//   LIMIT    - a withdrawal that failed no longer counts towards the seller's daily amount;
//   NOTIFY   - a Page admin who ships an order can have the buyer told.
//
// MOCKED: Firestore and Paystack are the stand-ins in ../support/, not live services - see
// test/integration/README.md.
const { describe, it, before } = require('node:test');
const assert = require('node:assert/strict');
const { buildWebhookRouteModule } = require('../support/webhookRouteModule');
const { buildPayoutModule } = require('../support/payoutModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes, loadFreshModule } = require('../support/httpHarness');
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

const MINUTE = 60 * 1000;

describe('HOOK: the Paystack webhook', () => {
  const charge = { event: 'charge.success', data: { reference: 'ORD-1', amount: 1000, currency: 'NGN' } };
  it('HOOK-1: a correctly signed event is accepted and handed to its handler', async () => {
    const mod = buildWebhookRouteModule(makeMockFirestore({}), { secretKey: 'sk_test_secret' });
    assert.strictEqual(await mod.deliver(charge, 'sk_test_secret'), 200);
    assert.deepStrictEqual(mod.handled.map((h) => h.handler), ['onChargeSuccess']);
  });
  it('HOOK-2: an event signed with the wrong key is refused (401) and reaches nothing', async () => {
    const mod = buildWebhookRouteModule(makeMockFirestore({}), { secretKey: 'sk_test_secret' });
    assert.strictEqual(await mod.deliver(charge, 'a guess'), 401);
    assert.strictEqual(mod.handled.length, 0);
  });
  // The server refuses to start without PAYSTACK_SECRET_KEY, so an empty key cannot happen on a
  // running server today. HOOK-3 and HOOK-4 are about the route not depending on that alone: on its
  // own, the route used to accept an event "signed" with the empty key as genuine.
  it('HOOK-3: with NO secret key, an event "signed" with the empty key is refused by the route itself', async () => {
    const mod = buildWebhookRouteModule(makeMockFirestore({}), { secretKey: '' });
    assert.strictEqual(await mod.deliver(charge, ''), 503);
    assert.strictEqual(mod.handled.length, 0, JSON.stringify(mod.handled));
  });
  it('HOOK-4: in that state a forged transfer or refund event is refused the same way', async () => {
    const mod = buildWebhookRouteModule(makeMockFirestore({}), { secretKey: '' });
    assert.strictEqual(await mod.deliver({ event: 'transfer.success', data: { reference: 'po_x' } }, ''), 503);
    assert.strictEqual(await mod.deliver({ event: 'refund.processed', data: { transaction_reference: 'ORD-1' } }, ''), 503);
    assert.strictEqual(mod.handled.length, 0);
  });
  it('HOOK-5 (must not change): transfer and refund events still go where they went', async () => {
    const mod = buildWebhookRouteModule(makeMockFirestore({}));
    for (const e of ['transfer.success', 'transfer.failed', 'transfer.reversed', 'refund.processed', 'refund.failed']) await mod.deliver({ event: e, data: { reference: 'x' } }, 'sk_test_secret');
    assert.deepStrictEqual(mod.handled.map((h) => [h.handler, h.success]), [['onTransferDone', true], ['onTransferDone', false], ['onTransferDone', false], ['onRefund', true], ['onRefund', false]]);
  });
  // 10 December 2026: the company's own shop (functions/store.js) is offered each payment and refund first.
  it('HOOK-7: a payment or refund of the company\'s shop goes to the shop and NOT to the marketplace; everything else goes on as before; a forged one reaches neither', async () => {
    const shops = (data) => String(data.reference || data.transaction_reference || '').startsWith('STO-');
    const mod = buildWebhookRouteModule(makeMockFirestore({}), { storeTakes: shops });
    assert.strictEqual(await mod.deliver({ event: 'charge.success', data: { reference: 'STO-ABC-0123456789' } }, 'sk_test_secret'), 200);
    assert.strictEqual(await mod.deliver({ event: 'charge.success', data: { reference: 'T123' } }, 'sk_test_secret'), 200);
    assert.strictEqual(await mod.deliver({ event: 'refund.processed', data: { transaction_reference: 'STO-ABC-0123456789' } }, 'sk_test_secret'), 200);
    assert.strictEqual(await mod.deliver({ event: 'refund.failed', data: { transaction_reference: 'STO-ABC-0123456789' } }, 'sk_test_secret'), 200);
    assert.strictEqual(await mod.deliver({ event: 'refund.processed', data: { transaction_reference: 'T123' } }, 'sk_test_secret'), 200);
    assert.deepStrictEqual(mod.handled.map((h) => h.handler), ['store.paid', 'onChargeSuccess', 'store.refund', 'store.refund', 'onRefund']);
    assert.strictEqual(await mod.deliver({ event: 'charge.success', data: { reference: 'STO-FORGED-0000000000' } }, 'not-the-key'), 401);
    assert.strictEqual(mod.handled.length, 5);
  });
  it('HOOK-6: an event the server has no use for is acknowledged (200) and reaches nothing', async () => {
    const mod = buildWebhookRouteModule(makeMockFirestore({}));
    assert.strictEqual(await mod.deliver({ event: 'subscription.create', data: {} }, 'sk_test_secret'), 200);
    assert.strictEqual(mod.handled.length, 0);
  });
});

describe('DISPUTE: a chargeback Paystack reports', () => {
  const order = () => ({ buyerId: 'buyer1', sellerId: 'seller1', productTitle: 'Blue kettle', totalNgn: 5800, status: 'COMPLETED', escrowStatus: 'RELEASED' });
  it('HOOK-D1: a bank\'s dispute of a payment to the shop ("STO-...") goes to the shop, not to the marketplace\'s list as "no order of ours"', async () => {
    const db = makeMockFirestore({});
    const takes = (d) => String((d && d.transaction && d.transaction.reference) || (d && d.transaction_reference) || '').startsWith('STO-');
    const mod = buildWebhookRouteModule(db, { secretKey: 'sk_test_secret', storeTakes: takes });
    const shop = { event: 'charge.dispute.create', data: { id: 7001, transaction: { reference: 'STO-ABC-0123456789', amount: 500000 } } };
    assert.strictEqual(await mod.deliver(shop, 'sk_test_secret'), 200);
    assert.deepStrictEqual([mod.handled.map((h) => [h.handler, h.eventName]), db._store.get('paystack_disputes/d_7001')], [[['store.dispute', 'charge.dispute.create']], undefined]);
    // a marketplace payment's dispute is the marketplace's, as before
    assert.strictEqual(await mod.deliver({ event: 'charge.dispute.create', data: { id: 7002, transaction: { reference: 'ORD-9', amount: 1 } } }, 'sk_test_secret'), 200);
    assert.ok(db._store.get('paystack_disputes/d_7002'));
  });
  const created = { event: 'charge.dispute.create', data: { id: 358950, refund_amount: 580000, currency: 'NGN', status: 'awaiting-merchant-feedback', category: 'chargeback',
    dueAt: '2026-11-28T18:00:00.000Z', transaction: { reference: 'ORD-77', amount: 580000 } } };
  describe('DISPUTE-1: opened against one of our orders', () => {
    let db, mod, status;
    before(async () => {
      db = makeMockFirestore({ 'orders/ORD-77': order() });
      mod = buildWebhookRouteModule(db);
      status = await mod.deliver(created, 'sk_test_secret');
    });
    it('DISPUTE-1: acknowledged with 200', () => assert.strictEqual(status, 200));
    it('DISPUTE-1b: it is written down, open, with the amount, the deadline and the order it belongs to', () => {
      const d = db._store.get('paystack_disputes/d_358950');
      assert.ok(d, 'a record exists');
      assert.strictEqual(d.open, true);
      assert.strictEqual(d.amountKobo, 580000);
      assert.strictEqual(d.dueAt, '2026-11-28T18:00:00.000Z');
      assert.strictEqual(d.orderId, 'ORD-77');
      assert.strictEqual(d.sellerId, 'seller1');
      assert.strictEqual(d.escrowStatusThen, 'RELEASED', 'the seller had already been paid when it arrived - exactly what the admin needs to know');
      assert.strictEqual(d.status, 'awaiting-merchant-feedback');
    });
    it('DISPUTE-1c: the order itself is marked', () => {
      assert.strictEqual(db._store.get('orders/ORD-77').paystackDisputeOpen, true);
    });
    it('DISPUTE-1d: nothing else about the order changed - no money moves on a chargeback notice', () => {
      const o = db._store.get('orders/ORD-77');
      assert.strictEqual(o.status, 'COMPLETED');
      assert.strictEqual(o.escrowStatus, 'RELEASED');
    });
    it('DISPUTE-1e: a reminder keeps it open and keeps the time it was first seen; "resolve" closes it and un-marks the order', async () => {
      const first = db._store.get('paystack_disputes/d_358950').firstSeenAt;
      await mod.deliver({ event: 'charge.dispute.remind', data: created.data }, 'sk_test_secret');
      assert.strictEqual(db._store.get('paystack_disputes/d_358950').open, true);
      assert.strictEqual(db._store.get('paystack_disputes/d_358950').firstSeenAt, first);
      await mod.deliver({ event: 'charge.dispute.resolve', data: Object.assign({}, created.data, { status: 'resolved', resolution: 'merchant-accepted' }) }, 'sk_test_secret');
      const d = db._store.get('paystack_disputes/d_358950');
      assert.strictEqual(d.open, false);
      assert.strictEqual(d.resolution, 'merchant-accepted');
      assert.strictEqual(db._store.get('orders/ORD-77').paystackDisputeOpen, false);
    });
  });
  it('DISPUTE-2: one about a payment that is not an order of ours is still written down, with no order', async () => {
    const db = makeMockFirestore({});
    await buildWebhookRouteModule(db).deliver(created, 'sk_test_secret');
    const d = db._store.get('paystack_disputes/d_358950');
    assert.strictEqual(d.orderId, '');
    assert.strictEqual(d.transactionReference, 'ORD-77');
  });
  it('DISPUTE-3: fields in other places or missing altogether do not break it (Paystack publishes no sample of this event)', async () => {
    const db = makeMockFirestore({ 'orders/ORD-88': order() });
    const mod = buildWebhookRouteModule(db);
    assert.strictEqual(await mod.deliver({ event: 'charge.dispute.create', data: { transaction_reference: 'ORD-88', due_at: 'soon' } }, 'sk_test_secret'), 200);
    const d = db._store.get('paystack_disputes/tx_ORD-88');
    assert.strictEqual(d.orderId, 'ORD-88');
    assert.strictEqual(d.dueAt, 'soon');
    assert.strictEqual(d.amountKobo, 0);
    assert.strictEqual(await mod.deliver({ event: 'charge.dispute.create', data: {} }, 'sk_test_secret'), 200);
    assert.strictEqual(await mod.deliver({ event: 'charge.dispute.create' }, 'sk_test_secret'), 200);
  });
  it('DISPUTE-4: a reference that is not a plain id is never used as a document path', async () => {
    const db = makeMockFirestore({});
    await buildWebhookRouteModule(db).deliver({ event: 'charge.dispute.create', data: { id: 'a/b', transaction: { reference: '../users/x' } } }, 'sk_test_secret');
    assert.strictEqual([...db._store.keys()].length, 0);
  });
});

describe('SHIPPING: an order left in the status SHIPPING by a /ship request that never finished', () => {
  const stuck = (over) => Object.assign({ buyerId: 'buyer1', sellerId: 'seller1', productTitle: 'Blue kettle', orderNumber: 'ORD-9', status: 'SHIPPING', escrowStatus: 'LOCKED',
    shipViaGigLogistics: true, shippingStartedAt: Date.now() - 20 * MINUTE }, over || {});
  it('SHIPPING-1: no courier booking was made -> back to ACCEPTED, where it can be shipped, cancelled or time out again', async () => {
    const db = makeMockFirestore({ 'orders/s1': stuck() });
    const mod = buildWebhookRouteModule(db);
    await mod.recoverAbandonedShipping('s1');
    assert.strictEqual(db._store.get('orders/s1').status, 'ACCEPTED');
    assert.strictEqual(mod.notifications.length, 0);
  });
  describe('SHIPPING-2: the courier booking WAS made (its waybill was stashed) -> the order is completed as SHIPPED', () => {
    let db, mod;
    before(async () => {
      db = makeMockFirestore({ 'orders/s2': stuck({ giglWaybillPending: 'WB-123456' }) });
      mod = buildWebhookRouteModule(db);
      await mod.recoverAbandonedShipping('s2');
      await mod.recoverAbandonedShipping('s2');   // the next sweep finds nothing more to do
    });
    it('SHIPPING-2: SHIPPED, with the waybill as its tracking number', () => {
      const o = db._store.get('orders/s2');
      assert.strictEqual(o.status, 'SHIPPED');
      assert.strictEqual(o.trackingNumber, 'WB-123456');
      assert.strictEqual(o.carrier, 'GIG Logistics');
      assert.ok(o.shippedAt > 0);
      assert.strictEqual('giglWaybillPending' in o, false);
      assert.strictEqual(o.escrowStatus, 'LOCKED', 'the money stays held until the buyer confirms');
    });
    it('SHIPPING-2b: one timeline entry, and the buyer told once', () => {
      const entries = [...db._store.entries()].filter(([k]) => k.startsWith('orders/s2/timeline/'));
      assert.strictEqual(entries.length, 1);
      assert.match(entries[0][1].description, /WB-123456/);
      assert.strictEqual(mod.notifications.length, 1);
      assert.strictEqual(mod.notifications[0].uid, 'buyer1');
      assert.strictEqual(db._store.get('orders/s2').pushShipped, true);
    });
  });
  it('SHIPPING-3: a claim only a minute old is left alone - that /ship request may still be at work', async () => {
    const db = makeMockFirestore({ 'orders/s3': stuck({ shippingStartedAt: Date.now() - MINUTE, giglWaybillPending: 'WB-1' }) });
    await buildWebhookRouteModule(db).recoverAbandonedShipping('s3');
    assert.strictEqual(db._store.get('orders/s3').status, 'SHIPPING');
  });
  it('SHIPPING-4: the wait is longer than the longest a /ship request can run', () => {
    const mod = buildWebhookRouteModule(makeMockFirestore({}));
    const gigl = require('../../gigl');
    assert.ok(mod.SHIPPING_ABANDONED_MS > 4 * gigl.GIGL_TIMEOUT_MS + 40 * 1000);
  });
  it('SHIPPING-5: an order in any other status is never touched', async () => {
    for (const status of ['ACCEPTED', 'SHIPPED', 'CANCELLED', 'COMPLETED']) {
      const db = makeMockFirestore({ 'orders/s5': stuck({ status, giglWaybillPending: 'WB-1' }) });
      await buildWebhookRouteModule(db).recoverAbandonedShipping('s5');
      assert.strictEqual(db._store.get('orders/s5').status, status);
    }
  });
});

describe('LIMIT: a withdrawal that failed does not use up the seller\'s daily amount', () => {
  const day = new Date().toISOString().slice(0, 10);
  const world = () => ({ 'vendor_wallets/seller1': { sellerId: 'seller1', availableBalance: 300000 }, 'users/seller1': { displayName: 'Seller One' } });
  const body = (amountNgn) => ({ amountNgn, accountNumber: '0123456789', bankCode: '058', bankName: 'Test Bank' });
  const limits = { maxPayoutNgnPerDay: 200000, maxPayoutNgn: 500000, payoutFeeSmallNgn: 0, payoutFeeMediumNgn: 0, payoutFeeLargeNgn: 0 };
  describe('LIMIT-1: Paystack refuses a 150,000 withdrawal (its own balance was short); the seller tries again', () => {
    let db, first, second;
    before(async () => {
      db = makeMockFirestore(world());
      first = makeRes();
      await buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'rejected' }), limits).handler(makeReq('seller1', body(150000)), first);
      db._store.get('vendor_wallets/seller1').lastPayoutAt -= 60 * 1000;   // not a double tap
      second = makeRes();
      await buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }), limits).handler(makeReq('seller1', body(150000)), second);
    });
    it('LIMIT-1: the first one failed and the money went back to the wallet', () => {
      assert.strictEqual(first._status, 400);
    });
    it('LIMIT-1b: the second one goes through - it used to be refused with "Daily withdrawal amount limit reached" (150,000 + 150,000 > 200,000)', () => {
      assert.strictEqual(second._body.ok, true, JSON.stringify(second._body));
      assert.strictEqual(db._store.get('vendor_wallets/seller1').availableBalance, 150000);
    });
    it('LIMIT-1c: today\'s total is what was really sent: 150,000', () => {
      const w = db._store.get('vendor_wallets/seller1');
      assert.strictEqual(w.payoutDay, day);
      assert.strictEqual(w.payoutTotal, 150000);
    });
    it('LIMIT-1d: both tries still count as tries (the count per day is a different limit and is left alone)', () => {
      assert.strictEqual(db._store.get('vendor_wallets/seller1').payoutCount, 2);
    });
    it('LIMIT-1e: what Paystack said about the refusal is kept for the admin', () => {
      const failed = [...db._store.entries()].find(([k, v]) => k.startsWith('payout_requests/') && v.status === 'FAILED');
      assert.strictEqual(failed[1].providerMessage, 'bad recipient');
    });
  });
  it('LIMIT-2 (must not change): money that WAS sent still counts - a second withdrawal over the daily amount is refused', async () => {
    const db = makeMockFirestore(world());
    const ok = makeRes();
    await buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }), limits).handler(makeReq('seller1', body(150000)), ok);
    assert.strictEqual(ok._body.ok, true);
    db._store.get('vendor_wallets/seller1').lastPayoutAt -= 60 * 1000;
    const refused = makeRes();
    await buildPayoutModule(db, makeMockPaystack([], { transferOutcome: 'success' }), limits).handler(makeReq('seller1', body(100000)), refused);
    assert.strictEqual(refused._status, 400);
    assert.match(refused._body.error, /Daily withdrawal amount limit/);
  });
  it('LIMIT-3: a failure reported on a LATER day does not touch that later day\'s total', async () => {
    const db = makeMockFirestore(Object.assign(world(), {
      'payout_requests/po_old': { id: 'po_old', vendorId: 'seller1', amountNgn: 50000, netNgn: 50000, status: 'PROCESSING', bankCode: '058', accountNumber: '0123456789', requestedAt: Date.now() - 2 * 24 * 3600 * 1000 },
    }));
    Object.assign(db._store.get('vendor_wallets/seller1'), { payoutDay: day, payoutTotal: 70000, payoutCount: 1 });
    await buildPayoutModule(db, makeMockPaystack([], {}), limits).onTransferDone({ reference: 'po_old' }, false, 'transfer.failed');
    const w = db._store.get('vendor_wallets/seller1');
    assert.strictEqual(w.availableBalance, 350000, 'the money itself is given back as always');
    assert.strictEqual(w.payoutTotal, 70000);
  });
});

describe('NOTIFY: telling the buyer an order was accepted or shipped', () => {
  function build(db) {
    const s = readIndexSource();
    const sent = [];
    const pass = (req, res, next) => next();
    const mod = loadFreshModule([
      extractLine(s, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH),
      extractLine(s, 'const pageRole = ', INDEX_JS_PATH),
      extractLine(s, 'const pageTeamRef = ', INDEX_JS_PATH),
      extractBetween(s, "app.post('/api/orders/:id/notify-status'", '\n\n\n// ---------------------------------------------------------------\n// Blocking: neither side of a block may buy from the other', INDEX_JS_PATH),
    ], { db, pushLimit: pass, auth: pass, notifyUser: async (uid, payload) => { sent.push({ uid, payload }); } }, []);
    return { sent, route: mod.routeFor('/api/orders/:id/notify-status') };
  }
  const world = () => ({
    'orders/n1': { buyerId: 'buyer1', sellerId: 'owner1', isPageShop: true, pageId: 'pg1', productTitle: 'Blue kettle', status: 'SHIPPED', escrowStatus: 'LOCKED', carrier: 'DHL', trackingNumber: 'T1' },
    'pages/pg1': { ownerId: 'owner1' },
    'pages/pg1/team/roster': { adminIds: ['admin1'], editorIds: ['editor1'] },
  });
  const call = async (uid) => { const db = makeMockFirestore(world()); const m = build(db); const res = makeRes(); await m.route(makeReq(uid, {}, { params: { id: 'n1' } }), res); return { res, sent: m.sent, db }; };
  it('NOTIFY-1: the Page\'s owner (the seller on record) - told, as before', async () => {
    const { res, sent } = await call('owner1');
    assert.strictEqual(res._body.sent, true);
    assert.strictEqual(sent[0].uid, 'buyer1');
  });
  it('NOTIFY-2: an ADMIN of the Page, who may ship its orders - the buyer is told too (the call used to be refused, so the buyer never heard)', async () => {
    const { res, sent, db } = await call('admin1');
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.sent, true);
    assert.strictEqual(sent.length, 1);
    assert.strictEqual(db._store.get('orders/n1').pushShipped, true);
  });
  it('NOTIFY-3: an editor of the Page, the buyer, or a stranger - still refused', async () => {
    for (const uid of ['editor1', 'buyer1', 'stranger']) {
      const { res, sent } = await call(uid);
      assert.strictEqual(res._status, 403, uid);
      assert.strictEqual(sent.length, 0, uid);
    }
  });
});
