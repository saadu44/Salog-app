'use strict';
// What a full review of the marketplace found on 26 November 2026, each fixed and held here:
//   SALE     a listing the admin has not approved (or turned down) could be bought by anyone with its
//            link: checkout looked at isActive only. Now neither checkout route opens a payment for
//            it, a payment that arrives for it anyway is given back, and it is not shared or indexed.
//   WISH     "price dropped" for N1 off, again and again, would have been a stream of notifications;
//            and a listing back in stock because an order was cancelled told nobody.
//   REVIEW   a cart order's items after the first could never be reviewed.
// The REAL code of functions/index.js, over the stand-in Firestore and Paystack.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildCheckoutModule } = require('../support/checkoutModule');
const { buildChargeSuccessModule } = require('../support/chargeSuccessModule');
const { buildOrderRefundModule } = require('../support/orderRefundModule');
const { buildListingsModule, STORAGE } = require('../support/listingsModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeMockPaystack } = require('../support/mockPaystack');
const { makeReq, makeRes, loadFreshModule } = require('../support/httpHarness');
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

const call = async (route, req) => { const r = makeRes(); await route(req, r); return r; };
const settle = () => new Promise((r) => setTimeout(r, 15));
const FEES = { escrowPercent: 2.5, escrowFlatNgn: 50, payoutFeeSmallNgn: 10, payoutFeeMediumNgn: 25, payoutFeeLargeNgn: 50, verifyPriceUserNgn: 2000, verifyPricePageNgn: 5000, feesCarriedOverAt: 1, updatedAt: 1 };
const product = (over) => Object.assign({ title: 'Blue kettle', sellerId: 'seller1', sellerName: 'Seller One', priceNgn: 10000, stock: 5, isActive: true, deliveryFeeNgn: 1000 }, over || {});
const buyReq = (body) => makeReq('buyer1', Object.assign({ productId: 'p1', quantity: 1, deliveryAddress: '12 Zoo Road, Kano, Nigeria', deliveryState: 'Kano', buyerPhone: '0800' }, body || {}), { email: 'buyer@example.com' });

describe('SALE: a listing that is not approved cannot be bought', () => {
  for (const state of ['pending', 'rejected']) {
    it(`SALE-1 (${state}): neither checkout opens a payment for it; an approved one still does`, async () => {
      const db = makeMockFirestore({ 'products/p1': product({ reviewState: state }), 'products/p2': product({ reviewState: 'approved' }), 'users/buyer1': {}, 'users/seller1': {}, 'app_settings/fees': FEES });
      const m = buildCheckoutModule(db);
      const one = await call(m.initialize, buyReq());
      assert.deepStrictEqual([one._status, one._body.message], [400, 'product unavailable']);
      const cart = await call(m.cartInitialize, buyReq({ items: [{ productId: 'p1', quantity: 1 }] }));
      assert.strictEqual(cart._status, 400);
      assert.match(cart._body.message, /no longer available/);
      assert.strictEqual(m.paystackCalls.filter((c) => c.urlPath === '/transaction/initialize').length, 0);
      const ok = await call(m.initialize, buyReq({ productId: 'p2' }));
      assert.strictEqual(ok._status, 200, JSON.stringify(ok._body));
    });
  }
  it('SALE-2: a payment that arrives for one turned down after the checkout opened is given back, and no order is made', async () => {
    const checkout = { status: 'INITIATED', buyerId: 'buyer1', buyerName: 'B', buyerEmail: 'b@example.com', buyerPhone: '0800', sellerId: 'seller1', sellerName: 'S', isPageShop: false, pageId: null, pageName: null,
      productId: 'p1', productTitle: 'Blue kettle', productImage: '', variant: '', quantity: 1, deliveryAddress: '1 Test Street, Kano', deliveryState: 'Kano', offerPath: null,
      unitPriceKobo: 500000, subtotalKobo: 500000, deliveryKobo: 100000, escrowKobo: 7500, totalKobo: 607500, shipViaGigLogistics: false, createdAt: Date.now() - 60000 };
    const db = makeMockFirestore({ 'pending_checkouts/ORD-9': checkout, 'products/p1': product({ priceNgn: 5000, reviewState: 'rejected' }) });
    const log = [];
    const mod = buildChargeSuccessModule(db, makeMockPaystack(log, { refundOutcome: 'processed' }));
    await mod.onChargeSuccess({ reference: 'ORD-9', currency: 'NGN', amount: 607500, paid_at: new Date().toISOString(), channel: 'card' });
    assert.strictEqual(db._store.get('pending_checkouts/ORD-9').reason, 'product_unavailable');
    assert.ok(![...db._store.keys()].some((k) => k.startsWith('orders/')), 'no order');
    assert.strictEqual(log.filter((u) => u === '/refund').length, 1);
  });
  it('SALE-3: the same for a cart: one item waiting for the admin, and the whole payment is given back', async () => {
    const line = (productId) => ({ productId, productTitle: productId, productImage: '', quantity: 1, variant: '', sellerId: 'seller1', sellerName: 'S',
      isPageShop: false, pageId: null, pageName: null, unitPriceKobo: 100000, subtotalKobo: 100000, deliveryKobo: 0, escrowKobo: 0, totalKobo: 100000, offerPath: null });
    const db = makeMockFirestore({
      'pending_checkouts/ORD-C': { status: 'INITIATED', buyerId: 'buyer1', buyerEmail: 'b@example.com', sellerId: 'seller1', isCart: true, items: [line('p1'), line('p2')],
        deliveryAddress: '1 Test Street, Kano', deliveryState: 'Kano', subtotalKobo: 200000, deliveryKobo: 0, escrowKobo: 0, totalKobo: 200000, createdAt: Date.now() - 60000 },
      'products/p1': product({ stock: 5 }), 'products/p2': product({ stock: 5, reviewState: 'pending' }) });
    const log = [];
    await buildChargeSuccessModule(db, makeMockPaystack(log, { refundOutcome: 'processed' })).onChargeSuccess({ reference: 'ORD-C', currency: 'NGN', amount: 200000, paid_at: new Date().toISOString(), channel: 'card' });
    assert.strictEqual(db._store.get('pending_checkouts/ORD-C').reason, 'product_unavailable');
    assert.deepStrictEqual([db._store.get('products/p1').stock, db._store.get('products/p2').stock], [5, 5]);
  });
});

describe('WISH: the people who keep a listing hear real news, and all of it', () => {
  const ID = 'prod_1764000000000_ab12cd34';
  const photo = `${STORAGE.publicUrl}/images/ada/202611/${'a'.repeat(32)}.jpg`;
  const body = (over) => Object.assign({ id: ID, title: 'Blue kettle', description: '', category: 'Home & Living', priceNgn: 10000, stock: 3, isActive: true,
    imageUrlsJson: photo, deliveryFeeNgn: 1500, deliveryDays: '2-4 days', deliveryZonesJson: '', shipViaGigLogistics: false, weightKg: 1, videoUrl: '', variantsJson: '' }, over);
  const approved = {};
  for (let i = 0; i < 3; i++) approved[`products/prod_old${i}`] = { sellerId: 'ada', reviewState: 'approved' };
  const save = async (mod, b) => call(mod.save, makeReq('ada', b));
  it('WISH-3: a price taken down by less than 3% is not news; one person hears "price dropped" about one listing at most once a day', async () => {
    const db = makeMockFirestore(Object.assign({ 'users/ada': { displayName: 'Ada' } }, approved)), mod = buildListingsModule(db);
    await save(mod, body({}));
    await call(mod.wish, makeReq('bola', { productId: ID }));
    await save(mod, body({ priceNgn: 9800 })); await settle();
    assert.strictEqual(mod.told.length, 0, '2% off');
    await save(mod, body({ priceNgn: 9000 })); await settle();
    assert.deepStrictEqual(mod.told.map(([u, m]) => [u, m.title]), [['bola', 'Price dropped']]);
    await save(mod, body({ priceNgn: 8000 })); await settle();
    assert.strictEqual(mod.told.length, 1, 'not again the same day');
    const w = db._store.get(`wishlists/${ID}_bola`);
    db._store.set(`wishlists/${ID}_bola`, Object.assign({}, w, { toldCheaperAt: w.toldCheaperAt - 25 * 3600000 }));
    await save(mod, body({ priceNgn: 7000 })); await settle();
    assert.strictEqual(mod.told.length, 2, 'a day later, yes');
  });
  it('WISH-4: a listing waiting for the admin tells nobody anything', async () => {
    const db = makeMockFirestore({ 'users/ada': { displayName: 'Ada' } }), mod = buildListingsModule(db);   // a new seller: pending
    await save(mod, body({ stock: 0 }));
    db._store.set(`wishlists/${ID}_bola`, { uid: 'bola', productId: ID, at: 1 });
    await save(mod, body({ stock: 5, priceNgn: 5000 })); await settle();
    assert.strictEqual(mod.told.length, 0);
  });
  it('WISH-5: an order cancelled before it was shipped, that brings a sold-out listing back, is "back in stock" news; one that leaves it sold out, or a listing that was not sold out, is not', async () => {
    const order = (pid, qty) => ({ status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED', buyerId: 'buyer1', sellerId: 'seller1', paystackReference: 'ref_' + pid,
      productTitle: 'T', productId: pid, quantity: qty, itemsJson: '[]' });
    const db = makeMockFirestore({ 'orders/o1': order('sold', 2), 'orders/o2': order('plenty', 1), 'orders/o3': order('opts', 1),
      'products/sold': { stock: 0, soldCount: 2 }, 'products/plenty': { stock: 4, soldCount: 1 },
      'products/opts': { stock: 0, variantsJson: JSON.stringify({ attrs: [{ name: 'Size', values: ['S', 'M'] }], stock: { 'Size: S': 0, 'Size: M': 0 } }) } });
    db._store.get('orders/o3').variant = 'Size: M';
    const m = buildOrderRefundModule(db, makeMockPaystack([], { refundOutcome: 'success' }));
    for (const o of ['o1', 'o2', 'o3']) await m.cancelOrder(o, 'buyer1');
    assert.deepStrictEqual(m.backInStock.sort(), ['opts', 'sold']);
    assert.strictEqual(db._store.get('products/sold').stock, 2);
  });
});

describe('SEARCH: a word asked for in the plural finds the singular', () => {
  const { makeCatalog } = require('../../catalog');
  it('SEARCH-1: "phones" finds "Phone", "dresses" finds "Dress", "boxes" finds "Box"; the exact word still ranks first; "glass" is not cut to "glas"', () => {
    const c = makeCatalog({ thumbOf: () => '' });
    const list = { a: 'Samsung phone', b: 'Phones and tablets bundle', d: 'Ankara dress', x: 'Lunch box', g: 'Glass cup', z: 'Kettle' };
    for (const [id, title] of Object.entries(list)) c.upsert('p_' + id, { title, category: 'Other', priceNgn: 1000, stock: 2, isActive: true, sellerId: 's_' + id, createdAt: 1 });
    const u = c.standing.all(); c.standing.replace({ sellers: new Map(u.sellers.map((id) => [id, false])), pages: new Map() });
    const ids = (q) => c.search({ q, now: 2 }).items.map((x) => x.id);
    assert.deepStrictEqual(ids('phones'), ['p_b', 'p_a']);
    assert.deepStrictEqual(ids('dresses'), ['p_d']);
    assert.deepStrictEqual(ids('boxes'), ['p_x']);
    assert.deepStrictEqual(ids('glass'), ['p_g']);
    assert.deepStrictEqual(ids('kettles'), ['p_z']);
    assert.deepStrictEqual(ids('bus'), []);
  });
});

describe('WEB: the public /browse pages and the sitemap', () => {
  const { buildMarketModule } = require('../support/marketModule');
  function web(db) {
    const m = buildMarketModule(db), s = readIndexSource();
    const src = extractBetween(s, 'const BROWSE_PAGE_SIZE = 24;', "\n// Public (no login): the app reads the current fee", INDEX_JS_PATH);
    const mod = loadFreshModule([
      extractLine(s, 'const nowMs = () => Date.now();', INDEX_JS_PATH),
      extractLine(s, 'const clip = (v, n) =>', INDEX_JS_PATH),
      extractLine(s, 'const listingOffSale = (p) =>', INDEX_JS_PATH),
      src,
    ], { db, marketFeed: m.marketFeed, marketIndex: m.marketIndex, MARKET_WAIT_MS: 300, shareLimit: (q, r, n) => n(), getLinks: async () => ({ playStoreUrl: '' }),
      escHtml: (x) => String(x), fmtNgn: (n) => 'N' + n, firstMediaUrl: (x) => x || '', firstStoredDataPhoto: () => '', SHARE_IMG_PLACEHOLDER: '', publicPageRules: () => '',
      sellersNotSelling: async () => new Set(), pagesNotSelling: async () => new Set() }, []);
    return { browse: mod.routeFor('/browse'), sitemap: mod.routeFor('/sitemap.xml'), reads: () => db.readCount || 0 };
  }
  const res = () => { const r = { _status: 200, _body: '', _headers: {} }; r.status = (c) => { r._status = c; return r; }; r.set = (k, v) => { if (typeof k === 'string') r._headers[k] = v; return r; }; r.type = () => r; r.send = (b) => { r._body = b; return r; }; return r; };
  const ask = async (route, query) => { const r = res(); await route({ query: query || {}, protocol: 'https', get: () => 'salogapp.com' }, r); return r; };
  const world = () => {
    const docs = { 'users/banned': { banned: true }, 'pages/pg1': { name: 'P', createdAt: 1 } };
    for (let i = 0; i < 60; i++) docs[`products/prod_${1764000000000 + i}`] = { title: 'Item ' + i, priceNgn: 100 + i, stock: 1, isActive: true, sellerId: i === 59 ? 'banned' : 's' + i, createdAt: 1764000000000 + i,
      reviewState: i === 58 ? 'pending' : undefined };
    const db = makeMockFirestore(docs); db.realOrder = true;
    return db;
  };
  it('WEB-1: /browse lists what buyers may see, newest first, a page of 24 - not a banned seller\'s listing, nor one waiting for the admin (from the marketplace index, not Firestore)', async () => {
    const db = world(), w = web(db);
    const p1 = await ask(w.browse, {});
    assert.strictEqual(p1._status, 200);
    assert.ok(!p1._body.includes('Item 59') && !p1._body.includes('Item 58'));
    assert.ok(p1._body.indexOf('Item 57') < p1._body.indexOf('Item 56'), 'newest first');
    assert.ok(p1._body.includes('?page=2'));
    const p3 = await ask(w.browse, { page: '3' });
    assert.ok(p3._body.includes('Item 0') && !p3._body.includes('?page=4'), 'the last page');
  });
  it('WEB-2: the sitemap leaves out what buyers may not see, and is built at most once an hour', async () => {
    const db = world(), w = web(db);
    const a = await ask(w.sitemap);
    assert.strictEqual(a._status, 200);
    assert.ok(a._body.includes('/p/prod_1764000000057') && !a._body.includes('/p/prod_1764000000059') && !a._body.includes('/p/prod_1764000000058'));
    let pageReads = 0; const was = db.collection.bind(db);
    db.collection = (name) => { if (name === 'pages') pageReads++; return was(name); };
    const b = await ask(w.sitemap);
    assert.strictEqual(b._body, a._body);
    assert.strictEqual(pageReads, 0, 'the second one is the first, kept');
  });
});

describe('REVIEW: every item of a cart order can be reviewed, once', () => {
  function reviews(db) {
    const s = readIndexSource();
    const mod = loadFreshModule([
      extractLine(s, 'const nowMs = () => Date.now();', INDEX_JS_PATH),
      extractLine(s, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH),
      extractLine(s, 'const okId = (s) =>', INDEX_JS_PATH),
      extractLine(s, 'const clip = (v, n) =>', INDEX_JS_PATH),
      extractBetween(s, "app.post('/api/reviews', reviewLimit", '\n// Seller answers a review', INDEX_JS_PATH),
    ], { db, reviewLimit: (q, r, n) => n(), auth: (q, r, n) => n(), r2Config: () => null, shownName: (n) => n[0] || '', notifyUser: () => {} }, []);
    return mod.routeFor('/api/reviews');
  }
  const cart = { buyerId: 'buyer1', sellerId: 'seller1', status: 'COMPLETED', escrowStatus: 'RELEASED', productId: 'pA', productTitle: '2 items from Shop',
    itemsJson: JSON.stringify([{ productId: 'pA', productTitle: 'Kettle' }, { productId: 'pB', productTitle: 'Cup' }]) };
  it('REVIEW-1: the second item of a cart order is reviewed under its own listing; each once; an item not in the order is refused; no productId = the first item, as before', async () => {
    const db = makeMockFirestore({ 'orders/o1': cart, 'products/pA': { rating: 0, reviewsCount: 0 }, 'products/pB': { rating: 0, reviewsCount: 0 }, 'users/buyer1': { displayName: 'Bola' } });
    const route = reviews(db);
    const r = (body) => call(route, makeReq('buyer1', Object.assign({ orderId: 'o1', rating: 4, text: 'ok' }, body)));
    assert.strictEqual((await r({ productId: 'pB' }))._status, 200);
    assert.deepStrictEqual([db._store.get('products/pB').reviewsCount, db._store.get('products/pB').rating], [1, 4]);
    assert.strictEqual(db._store.get('products/pB/reviews/o1').productId, 'pB');
    assert.strictEqual((await r({ productId: 'pB' }))._status, 400, 'once');
    assert.strictEqual((await r({ productId: 'pZ' }))._status, 400, 'not in the order');
    assert.strictEqual((await r({}))._status, 200, 'the first item, as an older app sends it');
    assert.strictEqual(db._store.get('products/pA').reviewsCount, 1);
    assert.strictEqual((await call(route, makeReq('someone', { orderId: 'o1', rating: 5, productId: 'pB' })))._status, 400, 'only the buyer');
  });
});
