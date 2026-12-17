'use strict';
// The second full review of the marketplace (27 November 2026). Each finding, fixed and held here:
//   OFFER    one price agreed in chat, for one item, was given to two lines of one cart (two sizes of
//            the same listing, one of each) - and paying marked it used only once.
//   DELIVERY a cart - one seller, one parcel, one address - paid every line's delivery fee; now the
//            dearest fee once, as buying several of one listing always did. When the seller removes
//            lines before accepting, the parcel left costs its own dearest fee.
//   ZONES    a delivery fee written for a name checkout does not know ("Kano State") was accepted,
//            never charged, and made "delivered to Kano" say no; a GIG Logistics listing (any state)
//            was filtered by fees checkout never reads for it.
//   TRUST    a seller nobody had ever rated was "trusted" on sales alone (see catalog-index TRUST-1).
//   ADMIN    the admin's delete missed a listing that was a cart's second item, and left wish-lists
//            and stored photos behind.
//   WISH     every heart tapped read all the person's wish-list documents (up to 300 reads).
// The REAL code of functions/index.js and catalog.js, over the stand-in Firestore and Paystack.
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
const { makeCatalog } = require('../../catalog');

const call = async (route, req) => { const r = makeRes(); await route(req, r); return r; };
const FEES = { escrowPercent: 2.5, escrowFlatNgn: 50, payoutFeeSmallNgn: 10, payoutFeeMediumNgn: 25, payoutFeeLargeNgn: 50, verifyPriceUserNgn: 2000, verifyPricePageNgn: 5000, feesCarriedOverAt: 1, updatedAt: 1 };
const product = (over) => Object.assign({ title: 'Blue kettle', sellerId: 'seller1', sellerName: 'Seller One', priceNgn: 10000, stock: 5, isActive: true, deliveryFeeNgn: 1000 }, over || {});
const cartReq = (items, over) => makeReq('buyer1', Object.assign({ items, deliveryAddress: '12 Zoo Road, Kano, Nigeria', deliveryState: 'Kano', buyerPhone: '0800' }, over || {}), { email: 'buyer@example.com' });
const sizes = JSON.stringify({ attrs: [{ name: 'Size', values: ['S', 'M'] }], stock: { 'Size: S': 3, 'Size: M': 3 } });
const world = (extra) => makeMockFirestore(Object.assign({ 'users/buyer1': {}, 'users/seller1': {}, 'app_settings/fees': FEES }, extra || {}));
const checkoutOf = (db) => [...db._store.entries()].find(([k]) => k.startsWith('pending_checkouts/'))[1];

describe('OFFER: one agreed price is for one item', () => {
  const deal = () => ({
    'conversations/deal_buyer1_seller1_p1': { participantIds: ['buyer1', 'seller1'], relatedProductId: 'p1' },
    'conversations/deal_buyer1_seller1_p1/messages/m1': { messageType: 'PRICE_OFFER', offerStatus: 'ACCEPTED', senderId: 'seller1', timestamp: Date.now() - 60000, offerPricePi: 8000, originalPricePi: 10000 },
  });
  it('OFFER-1: two sizes of the same listing in one cart, one of each: the agreed price on the first line only', async () => {
    const db = world(Object.assign({ 'products/p1': product({ variantsJson: sizes }) }, deal()));
    const m = buildCheckoutModule(db);
    const r = await call(m.cartInitialize, cartReq([{ productId: 'p1', quantity: 1, variant: 'Size: S' }, { productId: 'p1', quantity: 1, variant: 'Size: M' }]));
    assert.strictEqual(r._status, 200, JSON.stringify(r._body));
    const c = checkoutOf(db);
    assert.deepStrictEqual(c.items.map((l) => l.unitPriceKobo), [800000, 1000000]);
    assert.deepStrictEqual(c.items.map((l) => !!l.offerPath), [true, false]);
  });
  it('OFFER-2: a cart that reaches payment with the same agreement on two lines anyway is given back whole', async () => {
    const line = (variant) => ({ productId: 'p1', productTitle: 'Kettle', productImage: '', quantity: 1, variant, sellerId: 'seller1', sellerName: 'S', isPageShop: false, pageId: null, pageName: null,
      unitPriceKobo: 800000, subtotalKobo: 800000, deliveryKobo: 0, escrowKobo: 0, totalKobo: 800000, offerPath: 'conversations/deal_buyer1_seller1_p1/messages/m1' });
    const db = makeMockFirestore(Object.assign({
      'pending_checkouts/ORD-O': { status: 'INITIATED', buyerId: 'buyer1', buyerEmail: 'b@example.com', sellerId: 'seller1', isCart: true, items: [line('Size: S'), line('Size: M')],
        deliveryAddress: '1 Test Street, Kano', deliveryState: 'Kano', subtotalKobo: 1600000, deliveryKobo: 0, escrowKobo: 0, totalKobo: 1600000, createdAt: Date.now() - 60000 },
      'products/p1': product({ variantsJson: sizes }) }, deal()));
    const log = [];
    await buildChargeSuccessModule(db, makeMockPaystack(log, { refundOutcome: 'processed' })).onChargeSuccess({ reference: 'ORD-O', currency: 'NGN', amount: 1600000, paid_at: new Date().toISOString(), channel: 'card' });
    assert.strictEqual(db._store.get('pending_checkouts/ORD-O').reason, 'offer_already_used');
    assert.ok(![...db._store.keys()].some((k) => k.startsWith('orders/')));
  });
});

describe('DELIVERY: one parcel, one delivery fee', () => {
  it('DELIVERY-1: a cart of two listings from one seller (N1,000 and N500 delivery) pays N1,000 once, shared by the lines; each line keeps its own fee', async () => {
    const db = world({ 'products/p1': product(), 'products/p2': product({ title: 'Red cup', priceNgn: 2000, deliveryFeeNgn: 500 }) });
    const r = await call(buildCheckoutModule(db).cartInitialize, cartReq([{ productId: 'p1', quantity: 1 }, { productId: 'p2', quantity: 1 }]));
    assert.strictEqual(r._status, 200, JSON.stringify(r._body));
    const c = checkoutOf(db);
    assert.strictEqual(c.deliveryKobo, 100000);
    assert.strictEqual(c.items.reduce((s, l) => s + l.deliveryKobo, 0), 100000);
    assert.deepStrictEqual(c.items.map((l) => l.ownDeliveryKobo), [100000, 50000]);
    assert.strictEqual(c.totalKobo, 1200000 + 100000 + c.escrowKobo);
  });
  it('DELIVERY-2: with fees per state, the dearest line\'s fee for the buyer\'s state; a line not delivered there still stops the cart', async () => {
    const db = world({ 'products/p1': product({ deliveryZonesJson: '{"Kano":2000,"*":5000}' }), 'products/p2': product({ title: 'Cup', deliveryFeeNgn: 3000 }), 'products/p3': product({ title: 'Lagos only', deliveryZonesJson: '{"Lagos":100}' }) });
    const m = buildCheckoutModule(db);
    await call(m.cartInitialize, cartReq([{ productId: 'p1', quantity: 1 }, { productId: 'p2', quantity: 1 }]));
    assert.strictEqual(checkoutOf(db).deliveryKobo, 300000);
    const no = await call(m.cartInitialize, cartReq([{ productId: 'p1', quantity: 1 }, { productId: 'p3', quantity: 1 }]));
    assert.deepStrictEqual([no._status, no._body.message], [400, 'Lagos only does not deliver to Kano.']);
  });
  it('DELIVERY-3: the paid cart carries each line\'s own fee onto the order', async () => {
    const line = (productId, own, share) => ({ productId, productTitle: productId, productImage: '', quantity: 1, variant: '', sellerId: 'seller1', sellerName: 'S', isPageShop: false, pageId: null, pageName: null,
      unitPriceKobo: 100000, subtotalKobo: 100000, deliveryKobo: share, ownDeliveryKobo: own, escrowKobo: 0, totalKobo: 100000 + share, offerPath: null });
    const db = makeMockFirestore({
      'pending_checkouts/ORD-D': { status: 'INITIATED', buyerId: 'buyer1', buyerEmail: 'b@example.com', sellerId: 'seller1', isCart: true, items: [line('p1', 150000, 75000), line('p2', 50000, 75000)],
        deliveryAddress: '1 Test Street, Kano', deliveryState: 'Kano', subtotalKobo: 200000, deliveryKobo: 150000, escrowKobo: 0, totalKobo: 350000, createdAt: Date.now() - 60000 },
      'products/p1': product(), 'products/p2': product() });
    await buildChargeSuccessModule(db, makeMockPaystack([], {})).onChargeSuccess({ reference: 'ORD-D', currency: 'NGN', amount: 350000, paid_at: new Date().toISOString(), channel: 'card' });
    const o = db._store.get('orders/ORD-D');
    assert.deepStrictEqual(JSON.parse(o.itemsJson).map((l) => [l.deliveryFeeNgn, l.ownDeliveryFeeNgn]), [[750, 1500], [750, 500]]);
    assert.strictEqual(o.deliveryFeeNgn, 1500);
  });
  const order = (items) => ({ status: 'PAID_PENDING_ACCEPTANCE', escrowStatus: 'LOCKED', sellerId: 'seller1', buyerId: 'buyer1', paystackReference: 'payref', productTitle: 'Cart',
    itemsJson: JSON.stringify(items), subtotalNgn: items.reduce((s, l) => s + l.subtotalNgn, 0), deliveryFeeNgn: items.reduce((s, l) => s + l.deliveryFeeNgn, 0), escrowFeeNgn: 0 });
  const accept = async (id, items, remove) => {
    const db = makeMockFirestore({ [`orders/${id}`]: order(items), 'products/A': { stock: 1 }, 'products/B': { stock: 1 }, 'products/C': { stock: 1 } });
    // 'pending': Paystack has the refund, the bank has not paid it yet - pendingItemRefundKobo stays to be read
    const m = buildOrderRefundModule(db, makeMockPaystack([], { refundOutcome: 'pending' }));
    const r = makeRes();
    await m.acceptOrder(makeReq('seller1', { removeProductIds: remove }, { params: { id } }), r);
    return { r, o: db._store.get(`orders/${id}`) };
  };
  it('DELIVERY-4: the seller removes the line with the dearest fee: the parcel left costs its own fee, and the difference goes back to the buyer', async () => {
    // paid one delivery of N1,500 (A's), shared 1,250 / 250 by price
    const items = [{ productId: 'A', productTitle: 'A', quantity: 1, variant: '', subtotalNgn: 10000, deliveryFeeNgn: 1250, ownDeliveryFeeNgn: 1500, escrowFeeNgn: 100, totalNgn: 11350 },
      { productId: 'B', productTitle: 'B', quantity: 1, variant: '', subtotalNgn: 2000, deliveryFeeNgn: 250, ownDeliveryFeeNgn: 500, escrowFeeNgn: 20, totalNgn: 2270 }];
    const { o } = await accept('d4', items, ['A']);
    assert.strictEqual(o.status, 'ACCEPTED');
    assert.strictEqual(o.deliveryFeeNgn, 500, 'B\'s own fee');
    assert.strictEqual(o.totalNgn, 2000 + 500 + 20);
    assert.strictEqual(o.pendingItemRefundKobo + Math.round(o.totalNgn * 100), Math.round((11350 + 2270) * 100), 'what is given back and what is kept make up what was paid');
    assert.strictEqual(o.pendingItemRefundKobo, (10000 + 100 + 1000) * 100);
  });
  it('DELIVERY-5: removing a cheap line leaves the delivery the dearest kept line needs - never more than was paid', async () => {
    const items = [{ productId: 'A', productTitle: 'A', quantity: 1, variant: '', subtotalNgn: 10000, deliveryFeeNgn: 1000, ownDeliveryFeeNgn: 1500, escrowFeeNgn: 0, totalNgn: 11000 },
      { productId: 'B', productTitle: 'B', quantity: 1, variant: '', subtotalNgn: 5000, deliveryFeeNgn: 500, ownDeliveryFeeNgn: 500, escrowFeeNgn: 0, totalNgn: 5500 },
      { productId: 'C', productTitle: 'C', quantity: 1, variant: '', subtotalNgn: 1000, deliveryFeeNgn: 0, ownDeliveryFeeNgn: 200, escrowFeeNgn: 0, totalNgn: 1000 }];
    const { o } = await accept('d5', items, ['C']);
    assert.strictEqual(o.deliveryFeeNgn, 1500);
    assert.deepStrictEqual(JSON.parse(o.itemsJson).map((l) => l.deliveryFeeNgn), [1000, 500], 'shared by price: 1,500 x 10/15 and the rest');
    assert.strictEqual(o.pendingItemRefundKobo, 1000 * 100, 'only C\'s price: the delivery is still the same parcel');
    // the order keeps no more delivery than it was paid, whatever a line's own fee says
    const odd = [{ productId: 'A', productTitle: 'A', quantity: 1, variant: '', subtotalNgn: 1000, deliveryFeeNgn: 200, ownDeliveryFeeNgn: 900, escrowFeeNgn: 0, totalNgn: 1200 },
      { productId: 'B', productTitle: 'B', quantity: 1, variant: '', subtotalNgn: 1000, deliveryFeeNgn: 100, ownDeliveryFeeNgn: 100, escrowFeeNgn: 0, totalNgn: 1100 }];
    const second = (await accept('d5b', odd, ['B'])).o;
    assert.deepStrictEqual([second.deliveryFeeNgn, second.totalNgn, second.pendingItemRefundKobo], [300, 1300, 1000 * 100]);
  });
  it('DELIVERY-6: an older cart, whose every line paid its own delivery, gives back exactly the removed lines\' fees, as before', async () => {
    const items = [{ productId: 'A', productTitle: 'A', quantity: 1, variant: '', subtotalNgn: 10000, deliveryFeeNgn: 1500, escrowFeeNgn: 0, totalNgn: 11500 },
      { productId: 'B', productTitle: 'B', quantity: 1, variant: '', subtotalNgn: 2000, deliveryFeeNgn: 500, escrowFeeNgn: 0, totalNgn: 2500 }];
    const { o } = await accept('d6', items, ['A']);
    assert.strictEqual(o.pendingItemRefundKobo, 11500 * 100);
    assert.strictEqual(o.deliveryFeeNgn, 500);
  });
});

describe('ZONES: fees for names checkout knows; GIGL listings go everywhere', () => {
  const ID = 'prod_1764000000000_ab12cd34';
  const photo = `${STORAGE.publicUrl}/images/ada/202611/${'a'.repeat(32)}.jpg`;
  const body = (over) => Object.assign({ id: ID, title: 'Blue kettle', description: '', category: 'Home & Living', priceNgn: 10000, stock: 3, isActive: true,
    imageUrlsJson: photo, deliveryFeeNgn: 1500, deliveryDays: '2-4 days', deliveryZonesJson: '', shipViaGigLogistics: false, weightKg: 1, videoUrl: '', variantsJson: '' }, over);
  it('ZONES-1: a fee for a name that is not a state as the app lists them is refused; the app\'s own names and "*" are taken', async () => {
    const mod = buildListingsModule(makeMockFirestore({ 'users/ada': { displayName: 'Ada' } }));
    const bad = await call(mod.save, makeReq('ada', body({ deliveryZonesJson: '{"Kano State":1500}' })));
    assert.deepStrictEqual([bad._status, bad._body.message], [400, '"Kano State" is not a Nigerian state as the app lists them']);
    const ok = await call(mod.save, makeReq('ada', body({ deliveryZonesJson: '{"Kano":1500,"Abuja (FCT)":2000,"*":4000}' })));
    assert.strictEqual(ok._status, 200, JSON.stringify(ok._body));
  });
  it('ZONES-2: "delivered to Kano" reads the fees as checkout does: an unknown name is no fee, a GIGL listing goes anywhere', () => {
    const { parseDeliveryZones } = loadFreshModule([extractLine(readIndexSource(), 'const NG_STATES = [', INDEX_JS_PATH),
      extractBetween(readIndexSource(), 'function parseDeliveryZones(raw) {', '\n\n// ---- GIG Logistics delivery pricing', INDEX_JS_PATH)], {}, ['parseDeliveryZones']);
    const c = makeCatalog({ deliveryZones: parseDeliveryZones });
    const add = (id, p) => c.upsert(id, Object.assign({ title: 'Kettle ' + id, category: 'Home', priceNgn: 1000, stock: 2, isActive: true, sellerId: 's' + id, createdAt: 1 }, p));
    add('old', { deliveryZonesJson: '{"Kano State":1500}' });   // written before ZONES-1: checkout delivers it everywhere
    add('gig', { deliveryZonesJson: '{"Lagos":100}', shipViaGigLogistics: true });
    add('lagos', { deliveryZonesJson: '{"Lagos":100}' });
    add('kano', { deliveryZonesJson: '{"Kano":100}' });
    const u = c.standing.all(); c.standing.replace({ sellers: new Map(u.sellers.map((id) => [id, false])), pages: new Map() });
    const ids = c.browse({ now: 2, sort: 'newest', filter: { state: 'Kano' } }).items.map((x) => x.id).sort();
    assert.deepStrictEqual(ids, ['gig', 'kano', 'old']);
  });
});

describe('REVIEW-FIRST: a seller with approved listings is not asked to wait again', () => {
  it('REVIEW-FIRST-1: twelve listings waiting and three approved: the next one is approved - all of them are counted, not any twelve', async () => {
    const docs = { 'users/ada': { displayName: 'Ada' } };
    for (let i = 0; i < 12; i++) docs[`products/prod_w${i}`] = { sellerId: 'ada', reviewState: 'pending' };
    for (let i = 0; i < 3; i++) docs[`products/prod_a${i}`] = { sellerId: 'ada' };   // from before reviews: approved
    const db = makeMockFirestore(docs), mod = buildListingsModule(db);
    const photo = `${STORAGE.publicUrl}/images/ada/202611/${'a'.repeat(32)}.jpg`;
    const r = await call(mod.save, makeReq('ada', { id: 'prod_1764000000000_ab12cd34', title: 'Kettle', description: '', category: 'Home & Living', priceNgn: 1000, stock: 1, isActive: true,
      imageUrlsJson: photo, deliveryFeeNgn: 0, deliveryDays: '', deliveryZonesJson: '', shipViaGigLogistics: false, weightKg: 1, videoUrl: '', variantsJson: '' }));
    assert.deepStrictEqual([r._status, r._body.reviewState], [200, 'approved']);
  });
});

describe('ADMIN: deleting a listing', () => {
  function adminDelete(db, removed) {
    const s = readIndexSource();
    const mod = loadFreshModule([
      extractLine(s, "const okId = (s) => typeof s === 'string' &&", INDEX_JS_PATH),
      extractLine(s, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH),
      // (every wish-list entry of the listing, however many: wishlistsOf / deleteWishlistsOf)
      extractBetween(s, 'async function wishlistsOf(', '\n}', INDEX_JS_PATH) + '\n}',
      extractBetween(s, 'async function deleteWishlistsOf(', '\n}', INDEX_JS_PATH) + '\n}',
      extractBetween(s, "app.post('/api/admin/products/:id/delete'", '\n});', INDEX_JS_PATH) + '\n});',
    ], { db, adminLimit: (q, r, n) => n(), adminAuth: (q, r, n) => n(), adminAudit: (q, r, n) => n(), removeListingFiles: (p) => removed.push(p.title) }, []);
    return mod.routeFor('/api/admin/products/:id/delete');
  }
  it('ADMIN-1: not while it is in an order still in progress - even as a cart\'s second item; once free, its wish-lists and photos go too', async () => {
    const db = makeMockFirestore({ 'products/p2': { title: 'Cup', activeOrderCount: 1 }, 'orders/o1': { productId: 'p1', escrowStatus: 'LOCKED' }, 'wishlists/p2_bola': { uid: 'bola', productId: 'p2' } });
    const removed = [], route = adminDelete(db, removed);
    const r = await call(route, makeReq('admin', {}, { params: { id: 'p2' } }));
    assert.deepStrictEqual([r._status, r._body.message], [400, 'product has orders in progress']);
    db._store.get('products/p2').activeOrderCount = 0;
    assert.strictEqual((await call(route, makeReq('admin', {}, { params: { id: 'p2' } })))._status, 200);
    assert.ok(!db._store.has('products/p2') && !db._store.has('wishlists/p2_bola'));
    assert.deepStrictEqual(removed, ['Cup']);
    // a listing kept by more than one read's worth of people: every entry goes, not the first 500
    db._store.set('products/p3', { title: 'Kettle', activeOrderCount: 0 });
    for (let i = 0; i < 1203; i++) db._store.set(`wishlists/p3_u${i}`, { uid: 'u' + i, productId: 'p3' });
    assert.strictEqual((await call(route, makeReq('admin', {}, { params: { id: 'p3' } })))._status, 200);
    assert.strictEqual([...db._store.keys()].filter((k) => k.startsWith('wishlists/p3_')).length, 0);
  });
});

describe('WISH: keeping a listing', () => {
  it('WISH-6: keeping one already kept reads no list and changes nothing; the limit is counted, not read', async () => {
    const db = makeMockFirestore({ 'products/p1': { title: 'Kettle', priceNgn: 1000, sellerId: 's' }, 'wishlists/p1_bola': { uid: 'bola', productId: 'p1', at: 5, priceAtSave: 900 } });
    const mod = buildListingsModule(db);
    const r = await call(mod.wish, makeReq('bola', { productId: 'p1' }));
    assert.strictEqual(r._status, 200);
    assert.deepStrictEqual(db._store.get('wishlists/p1_bola'), { uid: 'bola', productId: 'p1', at: 5, priceAtSave: 900 });
    for (let i = 0; i < 300; i++) db._store.set(`wishlists/x${i}_ada`, { uid: 'ada', productId: 'x' + i, at: i });
    const full = await call(mod.wish, makeReq('ada', { productId: 'p1' }));
    assert.deepStrictEqual([full._status, full._body.message], [400, 'You can keep at most 300 listings.']);
  });
});
