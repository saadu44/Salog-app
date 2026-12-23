'use strict';
// REAL executed regression tests for one finding of the 2026-11-25 security audit: the two checkout
// routes and the two delivery-quote routes put the productId from the request straight into a
// Firestore document path after checking only that it was a non-empty string. An id with a "/" in
// it ("x/reviews/y") therefore pointed the route at some OTHER document under products/ and read
// that as if it were the listing. All four now require one plain id (okId) before any read.
// Each route is extracted from the CURRENT functions/index.js; the database is a recorder that
// notes every path it is asked for, so "nothing was read" is checked, not assumed.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('../support/extractSource');
const { loadFreshModule, makeReq, makeRes } = require('../support/httpHarness');

function build() {
  const s = readIndexSource();
  const blocks = [
    extractLine(s, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH),
    extractLine(s, "const okId = (s) => typeof s === 'string' &&", INDEX_JS_PATH),
    extractBetween(s, "app.post('/api/orders/initialize'", '\n// A page-shop cart: several products from ONE seller', INDEX_JS_PATH),
    extractBetween(s, 'const MAX_CART_ITEMS = 20;', "\napp.get('/api/orders/checkout-status'", INDEX_JS_PATH),
    extractBetween(s, "app.post('/api/gigl/quote'", '\n// Dispute list and one dispute with its full conversation', INDEX_JS_PATH),
  ];
  const reads = [];
  const db = {
    doc: (p) => { reads.push(p); return { get: async () => ({ exists: false, data: () => undefined }) }; },
    collection: (p) => { reads.push(p); throw new Error('unexpected collection read: ' + p); },
  };
  const pass = (req, res, next) => next();
  // Only what runs BEFORE the id check has to be real; a refused request never reaches the rest.
  const mod = loadFreshModule(blocks, {
    db, fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    strictLimit: pass, blockDuringMaintenance: pass, auth: pass, feedLimit: pass,
  }, []);
  return {
    reads,
    init: mod.routeFor('/api/orders/initialize'),
    cart: mod.routeFor('/api/orders/cart-initialize'),
    quote: mod.routeFor('/api/gigl/quote'),
    cartQuote: mod.routeFor('/api/gigl/cart-quote'),
  };
}

const BAD_IDS = ['x/reviews/y', '../users/victim', 'a/b', 'prod_1/', '/prod_1', 'prod 1', 'prod_1?x', '', 'x'.repeat(201), null, 42, { id: 'prod_1' }, ['prod_1']];
const address = '12 Zoo Road, Kano, Nigeria';

describe('a productId must be one plain id before it is put into a document path', () => {
  for (const bad of BAD_IDS) {
    const label = JSON.stringify(bad).slice(0, 40);

    it(`PID-1 POST /api/orders/initialize refuses ${label} without reading anything`, async () => {
      const m = build();
      const res = makeRes();
      await m.init(makeReq('buyer', { productId: bad, quantity: 1, deliveryAddress: address }), res);
      assert.strictEqual(res._status, 400, JSON.stringify(res._body));
      assert.deepStrictEqual(m.reads, []);
    });

    it(`PID-2 POST /api/orders/cart-initialize refuses ${label} without reading any product`, async () => {
      const m = build();
      const res = makeRes();
      await m.cart(makeReq('buyer', { items: [{ productId: bad, quantity: 1 }], deliveryAddress: address }), res);
      assert.strictEqual(res._status, 400, JSON.stringify(res._body));
      assert.deepStrictEqual(m.reads.filter((p) => p.startsWith('products/')), []);
    });

    it(`PID-3 POST /api/gigl/quote refuses ${label} without reading anything`, async () => {
      const m = build();
      const res = makeRes();
      await m.quote(makeReq('buyer', { productId: bad, quantity: 1, buyerGiglStationId: 's1' }), res);
      assert.strictEqual(res._status, 400, JSON.stringify(res._body));
      assert.deepStrictEqual(m.reads, []);
    });

    it(`PID-4 POST /api/gigl/cart-quote refuses ${label} without reading any product`, async () => {
      const m = build();
      const res = makeRes();
      await m.cartQuote(makeReq('buyer', { items: [{ productId: bad, quantity: 1 }], buyerGiglStationId: 's1' }), res);
      assert.strictEqual(res._status, 400, JSON.stringify(res._body));
      assert.deepStrictEqual(m.reads.filter((p) => p.startsWith('products/')), []);
    });
  }

  it('PID-5: a second, bad item is refused even when the first item in the cart is fine', async () => {
    const m = build();
    const res = makeRes();
    await m.cart(makeReq('buyer', { items: [{ productId: 'prod_1700000000000', quantity: 1 }, { productId: 'x/reviews/y', quantity: 1 }], deliveryAddress: address }), res);
    assert.ok(res._status === 400 || res._status === 404, JSON.stringify(res._body));
    assert.ok(!m.reads.includes('products/x/reviews/y'));
  });

  it('PID-6: the ids the app really makes ("prod_" + a timestamp) still go through to the product lookup', async () => {
    const m = build();
    const res = makeRes();
    await m.init(makeReq('buyer', { productId: 'prod_1700000000000', quantity: 1, deliveryAddress: address }), res);
    assert.strictEqual(res._status, 404, 'reaches the lookup, which (in this empty database) finds nothing');
    assert.deepStrictEqual(m.reads, ['products/prod_1700000000000']);
  });
});
