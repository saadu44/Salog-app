'use strict';
// The company's own shop, 10 December 2026: the REAL functions/store.js (required as it is - it reads
// no secret and starts nothing, so it needs no lifting out of index.js).
// MOCKED: Firestore, Paystack, the refund helpers, GIG Logistics and the photo store are stand-ins.
//
//   STORE-1   the list of goods: only what is on sale; category, search and order; a page at a time
//   STORE-2   a basket is priced from the database, never from what the app sends
//   STORE-3   the three ways to receive an order, each only when the company has set it up
//   STORE-4   checkout: the order is on record before Paystack is asked; a changed price makes nothing
//   STORE-5   a payment makes the order PAID and takes the goods out of stock - once, however often it is told
//   STORE-6   a payment that cannot become an order is given back: wrong amount, sold out meanwhile, paid too late
//   STORE-7   a refund: one name per attempt, written before Paystack is asked; followed up until Paystack says
//   STORE-8   an order is the buyer's alone; the buyer can cancel only before paying
//   STORE-9   the company moves an order one allowed step at a time
//   STORE-10  the company cancels a paid order: the goods go back into stock and the money is returned
//   STORE-11  goods: what an admin may save, and what is refused; stock given as a change is not lost to a sale
//   STORE-12  a picture is judged by its bytes; settings are cleaned
//   STORE-13  every route for buyers needs a signed-in person, every admin route an admin
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const realCrypto = require('crypto');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');
const { createStore, NEXT } = require('../../store');

const SETTINGS = {
  storeName: 'Salog Store', open: true, categories: ['Phones', 'Clothes'], payWindowHours: 24,
  pickup: { enabled: true, address: '12 Zoo Road, Kano', note: 'Mon-Sat, 9am-5pm' },
  company: { enabled: true, fees: [{ state: 'Kano', feeKobo: 150000 }, { state: 'Kaduna', feeKobo: 300000 }], otherStatesKobo: null, note: '' },
  gigl: { enabled: true, sellerUid: 'company_uid' },
};
const product = (over) => Object.assign({ title: 'Phone', description: '', category: 'Phones', priceKobo: 5000000, compareAtKobo: 0, stock: 5, weightKg: 0.4, images: [], active: true, createdAt: 1000, searchFold: 'phone phones' }, over);

function build(docs = {}, opts = {}) {
  const db = makeMockFirestore(Object.assign({ 'store_settings/main': opts.settings || SETTINGS }, docs)); db.realOrder = true;
  let clock = opts.now || 1765000000000;
  const calls = { paystack: [], refunds: [], verified: [], gigl: [], puts: [] };
  const refundAnswers = opts.refundAnswers || [];          // what Paystack says to each refund request, in turn
  const refundRows = opts.refundRows || {};                // what Paystack says a refund's state is, by its name
  const deps = {
    db, crypto: realCrypto, nowMs: () => clock,
    clip: (v, n) => String(v == null ? '' : v).trim().slice(0, n),
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    log: { error: () => {} },
    paystack: async (method, path, body) => {
      calls.paystack.push({ method, path, body });
      if (opts.paystack) return opts.paystack(method, path, body);
      if (path === '/transaction/initialize') return { ok: true, json: { data: { authorization_url: 'https://checkout.paystack.com/x', access_code: 'ac_1' } } };
      return { ok: false, json: {} };
    },
    // (what the order has on record as its refund's name AT THE MOMENT Paystack is asked is kept with the call)
    askForRefund: async (body) => { calls.refunds.push(Object.assign({ onRecord: ((db._store.get(`store_orders/${body.transaction}`) || {}).refund || {}).reference }, body)); return refundAnswers.length ? refundAnswers.shift() : 'pending'; },
    verifyRefundByReference: async (reference) => { calls.verified.push(reference); return reference in refundRows ? { status: refundRows[reference] } : null; },
    refundRowState: (row) => (row && typeof row.status === 'string' ? row.status : ''),
    quoteGiglDelivery: async (input) => { calls.gigl.push(input); return opts.gigl ? opts.gigl(input) : { ok: true, deliveryFeeNgn: 2500, giglVehicleType: 'BIKE', giglPickUpOptions: 'SERVICECENTER', sellerGiglPickupMode: 'BRANCH' }; },
    listInOrder: async (col, field, value, by, dir, limit) => (await db.collection(col).where(field, '==', value).orderBy(by, dir).limit(limit).get()).docs,
    r2Config: () => (opts.noPhotos ? null : { publicUrl: 'https://pub-x.r2.dev' }),
    presign: (cfg, o) => `https://r2.example/${o.key}?sig=1`,
    fetch: async (url, init) => { calls.puts.push({ url, type: init.headers['content-type'], bytes: init.body.length }); return { ok: opts.putFails !== true, status: opts.putFails ? 500 : 200 }; },
  };
  const store = createStore(deps);
  const routes = {}, guards = {};
  const mark = (name) => { const f = (req, res, next) => next(); f.guard = name; return f; };
  const app = {};
  for (const m of ['get', 'post', 'put', 'delete']) app[m] = (path, ...h) => { routes[`${m.toUpperCase()} ${path}`] = h[h.length - 1]; guards[`${m.toUpperCase()} ${path}`] = h.slice(0, -1).map((x) => x.guard); };
  store.register(app, { auth: mark('auth'), adminAuth: mark('adminAuth'), adminAudit: mark('adminAudit'), adminLimit: mark('adminLimit'), readLimit: mark('readLimit'), payLimit: mark('payLimit'), rawImage: mark('rawImage') });
  const call = async (route, uid, body, extra) => {
    const res = makeRes();
    await routes[route](Object.assign(makeReq(uid, body || {}, extra), { email: uid ? `${uid}@example.com` : '', params: (extra && extra.params) || {}, query: (extra && extra.query) || {} }), res);
    return { status: res._status, body: res._body };
  };
  return { db, store, calls, call, guards, tick: (ms) => { clock += ms; }, now: () => clock, order: (id) => db._store.get(`store_orders/${id}`), stock: (id) => db._store.get(`store_products/${id}`).stock };
}
const BUYER = { name: 'Amina Bello', phone: '08031234567' };
const PICKUP = { method: 'PICKUP' };
// one order made and waiting for payment; answers its id
async function checkout(b, items = [{ productId: 'p1', qty: 2 }], delivery = PICKUP, uid = 'amina') {
  const r = await b.call('POST /api/store/checkout', uid, Object.assign({ items, delivery }, BUYER));
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  return r.body.orderId;
}
const paid = (id, amount) => ({ reference: id, amount, currency: 'NGN' });

describe('The company\'s own shop', () => {
  it('STORE-1: the list of goods - only what is on sale; category, search, order; 24 to a page', async () => {
    const docs = { 'store_products/hidden': product({ title: 'Withdrawn', active: false, createdAt: 9999 }) };
    for (let i = 0; i < 30; i++) docs[`store_products/p${String(i).padStart(2, '0')}`] = product({ title: i === 7 ? 'Blue Ankara Dress' : 'Phone ' + i, category: i === 7 ? 'Clothes' : 'Phones', priceKobo: (i + 1) * 100000, createdAt: 1000 + i, searchFold: i === 7 ? 'blue ankara dress clothes' : `phone ${i} phones` });
    const b = build(docs);
    const first = (await b.call('GET /api/store/products', 'amina')).body;
    assert.deepStrictEqual([first.products.length, first.total, first.more, first.products[0].id], [24, 30, true, 'p29'], 'the newest first, the withdrawn one nowhere');
    const second = (await b.call('GET /api/store/products', 'amina', {}, { query: { page: '1' } })).body;
    assert.deepStrictEqual([second.products.length, second.more], [6, false]);
    assert.deepStrictEqual((await b.call('GET /api/store/products', 'amina', {}, { query: { category: 'clothes' } })).body.products.map((p) => p.id), ['p07']);
    assert.deepStrictEqual((await b.call('GET /api/store/products', 'amina', {}, { query: { q: 'ANKARA blue' } })).body.products.map((p) => p.title), ['Blue Ankara Dress']);
    assert.strictEqual((await b.call('GET /api/store/products', 'amina', {}, { query: { sort: 'price_asc' } })).body.products[0].id, 'p00');
    assert.strictEqual((await b.call('GET /api/store/products', 'amina', {}, { query: { sort: 'price_desc' } })).body.products[0].id, 'p29');
    // one product; a withdrawn one and a made-up id are both "not available"
    assert.strictEqual((await b.call('GET /api/store/products/:id', 'amina', {}, { params: { id: 'p07' } })).body.product.title, 'Blue Ankara Dress');
    assert.strictEqual((await b.call('GET /api/store/products/:id', 'amina', {}, { params: { id: 'hidden' } })).status, 404);
    assert.strictEqual((await b.call('GET /api/store/products/:id', 'amina', {}, { params: { id: '../users/x' } })).status, 404);
    // nothing of the shop's inner settings goes to the app
    const cfg = (await b.call('GET /api/store/config', 'amina')).body;
    assert.deepStrictEqual(cfg.methods, ['GIGL', 'COMPANY', 'PICKUP']);
    assert.ok(!JSON.stringify(cfg).includes('company_uid'));
  });

  it('STORE-2: a basket is priced from the database - the app sends ids and quantities, and no amount it sends is used', async () => {
    const b = build({ 'store_products/p1': product({ priceKobo: 5000000, stock: 5 }), 'store_products/p2': product({ title: 'Case', priceKobo: 250000, stock: 1 }), 'store_products/gone': product({ active: false }) });
    const q = (await b.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p1', qty: 2, priceKobo: 1, unitPriceKobo: 1 }, { productId: 'p2', qty: 1 }], delivery: PICKUP, totalKobo: 5 })).body;
    assert.deepStrictEqual([q.subtotalKobo, q.deliveryKobo, q.totalKobo, q.problems], [10250000, 0, 10250000, []]);
    // the same product twice is one line; a quantity is whole and at most 99
    const twice = (await b.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p1', qty: 1 }, { productId: 'p1', qty: 2.9 }], delivery: PICKUP })).body;
    assert.deepStrictEqual(twice.lines.map((l) => [l.productId, l.qty]), [['p1', 3]]);
    // more than is left, something withdrawn, nothing at all, a made-up id: each is a problem, in words
    assert.deepStrictEqual((await b.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p2', qty: 2 }], delivery: PICKUP })).body.problems, ['Only 1 of "Case" left.']);
    assert.match((await b.call('POST /api/store/quote', 'amina', { items: [{ productId: 'gone', qty: 1 }], delivery: PICKUP })).body.problems[0], /no longer sold/);
    assert.deepStrictEqual((await b.call('POST /api/store/quote', 'amina', { items: [], delivery: PICKUP })).body.problems, ['Your basket is empty']);
    assert.deepStrictEqual((await b.call('POST /api/store/quote', 'amina', { items: [{ productId: 'a/b', qty: 1 }, { productId: 'p1', qty: 0 }, { productId: 'p1', qty: -3 }], delivery: PICKUP })).body.problems, ['Your basket is empty']);
    // a closed shop still prices, and says it is closed
    const closed = build({ 'store_products/p1': product() }, { settings: Object.assign({}, SETTINGS, { open: false, closedNote: 'Back on Monday' }) });
    assert.strictEqual((await closed.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP })).body.problems[0], 'Back on Monday');
    assert.strictEqual((await closed.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP }, BUYER))).status, 400);
  });

  it('STORE-3: the three ways to receive an order - the company\'s own fee by state, GIG Logistics\' price, or collecting it', async () => {
    const b = build({ 'store_products/p1': product({ priceKobo: 5000000, weightKg: 0.4 }) });
    const items = [{ productId: 'p1', qty: 2 }];
    const ask = async (delivery, bb = b) => (await bb.call('POST /api/store/quote', 'amina', { items, delivery })).body;
    // the company's own delivery: the fee of the state (however it is written), and no price for a state not listed
    const kano = await ask({ method: 'COMPANY', state: ' kano ', city: 'Kano', address: '5 Ibrahim Taiwo Road' });
    assert.deepStrictEqual([kano.deliveryKobo, kano.totalKobo, kano.problems], [150000, 10150000, []]);
    assert.match((await ask({ method: 'COMPANY', state: 'Lagos', address: '1 Marina Road' })).problems[0], /do not deliver to Lagos/);
    assert.deepStrictEqual((await ask({ method: 'COMPANY', state: 'Kano', address: 'x' })).problems, ['Write the address to deliver to']);
    // ...unless the company has set a fee for "everywhere else"
    const elsewhere = build({ 'store_products/p1': product() }, { settings: Object.assign({}, SETTINGS, { company: Object.assign({}, SETTINGS.company, { otherStatesKobo: 500000 }) }) });
    assert.strictEqual((await ask({ method: 'COMPANY', state: 'Lagos', address: '1 Marina Road' }, elsewhere)).deliveryKobo, 500000);
    // GIG Logistics: asked from the company's own account, with the basket's weight and worth
    const g = await ask({ method: 'GIGL', giglStationId: '44', giglStationName: 'Ikeja', giglStateName: 'Lagos' });
    assert.deepStrictEqual([g.deliveryKobo, g.problems], [250000, []]);
    assert.deepStrictEqual([b.calls.gigl[0].sellerId, b.calls.gigl[0].totalWeightKg, b.calls.gigl[0].totalValueNgn, b.calls.gigl[0].buyerGiglStationId], ['company_uid', 0.8, 100000, '44']);
    const down = build({ 'store_products/p1': product() }, { gigl: () => ({ ok: false, message: 'Please choose your GIG Logistics delivery branch or address.' }) });
    assert.deepStrictEqual((await ask({ method: 'GIGL' }, down)).problems, ['Please choose your GIG Logistics delivery branch or address.']);
    // a way the company has not set up is not on offer, whatever the app asks for
    const only = build({ 'store_products/p1': product() }, { settings: Object.assign({}, SETTINGS, { pickup: { enabled: false, address: '' }, gigl: { enabled: true, sellerUid: '' } }) });
    assert.deepStrictEqual((await only.call('GET /api/store/config', 'amina')).body.methods, ['COMPANY']);
    assert.match((await ask(PICKUP, only)).problems[0], /not available/);
    assert.match((await ask({ method: 'GIGL', giglStationId: '44' }, only)).problems[0], /not available/);
    assert.strictEqual(only.calls.gigl.length, 0);
    assert.deepStrictEqual((await ask({ method: 'DRONE' })).problems, ['Choose how you want to receive your order']);
  });

  it('STORE-4: checkout - the order is on record before Paystack is asked; a changed price makes nothing; a failed start is closed', async () => {
    let onRecordWhenAsked = null;
    const b = build({ 'store_products/p1': product({ priceKobo: 5000000 }) }, { paystack: async (m, p, body) => { onRecordWhenAsked = b.order(body.reference) && b.order(body.reference).status; return { ok: true, json: { data: { authorization_url: 'https://checkout.paystack.com/x', access_code: 'ac' } } }; } });
    const r = await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 2 }], delivery: PICKUP, expectTotalKobo: 10000000 }, BUYER));
    assert.strictEqual(r.status, 200);
    assert.match(r.body.orderId, /^STO-[0-9A-Z]+-[0-9A-F]{10}$/);
    assert.strictEqual(onRecordWhenAsked, 'AWAITING_PAYMENT');
    const sent = b.calls.paystack[0].body;
    assert.deepStrictEqual([sent.amount, sent.currency, sent.reference, sent.email], [10000000, 'NGN', r.body.orderId, 'amina@example.com']);
    const o = b.order(r.body.orderId);
    assert.deepStrictEqual([o.buyerId, o.totalKobo, o.items[0].unitPriceKobo, o.items[0].qty, o.delivery.method, o.payBy - o.createdAt], ['amina', 10000000, 5000000, 2, 'PICKUP', 24 * 3600000]);
    assert.strictEqual(b.stock('p1'), 5, 'nothing leaves stock until it is paid for');
    // the price the buyer saw is no longer the price: no order, no call to Paystack, the new price sent back
    const stale = await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 2 }], delivery: PICKUP, expectTotalKobo: 9000000 }, BUYER));
    assert.deepStrictEqual([stale.status, stale.body.quote.totalKobo, b.calls.paystack.length], [409, 10000000, 1]);
    // a basket with a problem, no name, no phone: nothing made
    assert.strictEqual((await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 9 }], delivery: PICKUP }, BUYER))).status, 400);
    assert.strictEqual((await b.call('POST /api/store/checkout', 'amina', { items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, name: 'A', phone: '08031234567' })).status, 400);
    assert.strictEqual((await b.call('POST /api/store/checkout', 'amina', { items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, name: 'Amina', phone: '123' })).status, 400);
    assert.strictEqual([...b.db._store.keys()].filter((k) => k.startsWith('store_orders/')).length, 1);
    // Paystack refuses to start: the order made for it is closed, not left waiting
    const refused = build({ 'store_products/p1': product() }, { paystack: async () => ({ ok: false, json: {} }) });
    assert.strictEqual((await refused.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP }, BUYER))).status, 502);
    assert.deepStrictEqual([...refused.db._store.entries()].filter(([k]) => k.startsWith('store_orders/')).map(([, v]) => v.status), ['CANCELLED']);
  });

  it('STORE-5: a payment makes the order PAID and takes the goods out of stock - once, however often it is told', async () => {
    const b = build({ 'store_products/p1': product({ stock: 5 }), 'store_products/p2': product({ title: 'Case', priceKobo: 250000, stock: 3 }) });
    const id = await checkout(b, [{ productId: 'p1', qty: 2 }, { productId: 'p2', qty: 1 }]);
    assert.strictEqual(await b.store.onPaid(paid(id, 10250000)), true);
    assert.deepStrictEqual([b.order(id).status, b.order(id).paidKobo, b.stock('p1'), b.stock('p2')], ['PAID', 10250000, 3, 2]);
    // the webhook again, and the app asking: nothing more is taken
    await b.store.onPaid(paid(id, 10250000));
    await b.store.onPaid(paid(id, 10250000));
    assert.deepStrictEqual([b.stock('p1'), b.stock('p2'), b.order(id).timeline.filter((t) => t.status === 'PAID').length], [3, 2, 1]);
    assert.strictEqual(b.calls.refunds.length, 0);
    // a payment that is not the shop's is left to the marketplace (false), and nothing is touched
    assert.strictEqual(await b.store.onPaid({ reference: 'T1234', amount: 5, currency: 'NGN' }), false);
    assert.strictEqual(await b.store.onPaid({ reference: 'VER-1', amount: 5, currency: 'NGN' }), false);
    assert.strictEqual(await b.store.onPaid({ reference: 'STO-NOSUCH-0000000000', amount: 5, currency: 'NGN' }), true, 'the shop\'s, though unknown: not the marketplace\'s to guess at');
    // "I have paid" from the app before Paystack's own word arrived: Paystack is asked, and the order is made
    const v = build({ 'store_products/p1': product({ stock: 5 }) }, { paystack: async (m, p) => (p.startsWith('/transaction/verify/') ? { ok: true, json: { data: { status: 'success', reference: p.split('/').pop(), amount: 10000000, currency: 'NGN' } } } : { ok: true, json: { data: { authorization_url: 'u', access_code: 'a' } } }) });
    const vid = await checkout(v);
    const seen = await v.call('POST /api/store/orders/:id/verify', 'amina', {}, { params: { id: vid } });
    assert.deepStrictEqual([seen.body.order.status, v.stock('p1')], ['PAID', 3]);
    // ...and a payment Paystack does not call a success makes nothing
    const nv = build({ 'store_products/p1': product() }, { paystack: async (m, p) => (p.startsWith('/transaction/verify/') ? { ok: true, json: { data: { status: 'abandoned' } } } : { ok: true, json: { data: { authorization_url: 'u' } } }) });
    const nid = await checkout(nv);
    assert.strictEqual((await nv.call('POST /api/store/orders/:id/verify', 'amina', {}, { params: { id: nid } })).body.order.status, 'AWAITING_PAYMENT');
  });

  it('STORE-6: a payment that cannot become an order is given back - wrong amount, sold out meanwhile, paid too late', async () => {
    // the wrong amount
    const a = build({ 'store_products/p1': product({ stock: 5 }) }, { refundAnswers: ['processed'] });
    const aid = await checkout(a);
    await a.store.onPaid(paid(aid, 9999));
    assert.deepStrictEqual([a.order(aid).status, a.order(aid).refund.reason, a.stock('p1')], ['REFUNDED', 'amount_mismatch', 5]);
    assert.deepStrictEqual([a.calls.refunds[0].transaction, a.calls.refunds[0].amount], [aid, 9999], 'what was paid is what is returned');
    // another currency
    const c = build({ 'store_products/p1': product() }, { refundAnswers: ['processed'] });
    const cid = await checkout(c);
    await c.store.onPaid({ reference: cid, amount: 10000000, currency: 'USD' });
    assert.strictEqual(c.order(cid).refund.reason, 'amount_mismatch');
    // two buyers, one item left: the first to pay has it, the second is refunded
    const s = build({ 'store_products/p1': product({ stock: 1, priceKobo: 5000000 }) }, { refundAnswers: ['pending'] });
    const first = await checkout(s, [{ productId: 'p1', qty: 1 }], PICKUP, 'amina');
    const second = await checkout(s, [{ productId: 'p1', qty: 1 }], PICKUP, 'bello');
    await s.store.onPaid(paid(first, 5000000));
    await s.store.onPaid(paid(second, 5000000));
    assert.deepStrictEqual([s.order(first).status, s.order(second).status, s.order(second).refund.reason, s.stock('p1')], ['PAID', 'REFUND_PENDING', 'out_of_stock', 0]);
    // not paid in time: closed by the sweep; paid after that: given back
    const l = build({ 'store_products/p1': product({ stock: 5 }) }, { refundAnswers: ['processed'] });
    const lid = await checkout(l);
    l.tick(23 * 3600000); await l.store.sweep();
    assert.strictEqual(l.order(lid).status, 'AWAITING_PAYMENT', 'an hour still to go');
    l.tick(2 * 3600000); await l.store.sweep();
    assert.strictEqual(l.order(lid).status, 'EXPIRED');
    await l.store.onPaid(paid(lid, 10000000));
    assert.deepStrictEqual([l.order(lid).status, l.order(lid).refund.reason, l.stock('p1')], ['REFUNDED', 'paid_after_expired', 5]);
    await l.store.onPaid(paid(lid, 10000000));
    assert.strictEqual(l.calls.refunds.length, 1, 'told twice of the late payment: one refund');
  });

  it('STORE-7: a refund - its name is written before Paystack is asked, and it is followed up under that name until Paystack says', async () => {
    const b = build({ 'store_products/p1': product({ stock: 5 }) }, { refundAnswers: [''], refundRows: {} });
    const id = await checkout(b);
    await b.store.onPaid(paid(id, 1));
    const nameOnRecordWhenAsked = b.calls.refunds[0].onRecord;
    assert.match(nameOnRecordWhenAsked, new RegExp(`^storerefund_${id}_[0-9a-f]{12}$`));
    assert.strictEqual(b.calls.refunds[0].reference, nameOnRecordWhenAsked, 'Paystack was asked under the name already written down');
    assert.strictEqual(b.order(id).refund.reference, nameOnRecordWhenAsked);
    assert.deepStrictEqual([b.order(id).status, b.order(id).refund.state, b.order(id).refund.attempts], ['REFUND_PENDING', '', 1], 'no answer: nothing is known, nothing is claimed');
    // the sweep leaves it alone for five minutes, then ASKS ABOUT that refund - it does not make another
    await b.store.sweep();
    assert.strictEqual(b.calls.verified.length, 0);
    b.tick(6 * 60000);
    await b.store.sweep();
    assert.deepStrictEqual([b.calls.verified, b.calls.refunds.length], [[nameOnRecordWhenAsked], 1]);
    // Paystack now knows it as pending, then as processed (its own word arriving through the webhook)
    const rows = {}; rows[nameOnRecordWhenAsked] = 'processed';
    const done = build({ 'store_products/p1': product() }, { refundRows: rows });
    done.db._store.set(`store_orders/${id}`, Object.assign({}, b.order(id)));
    assert.strictEqual(await done.store.onRefundEvent({ transaction_reference: id }), true);
    assert.deepStrictEqual([done.order(id).status, done.order(id).refund.state], ['REFUNDED', 'processed']);
    assert.strictEqual(await done.store.onRefundEvent({ transaction_reference: 'T999' }), false, 'a marketplace refund is not the shop\'s');
    // a refund Paystack FAILED is asked for again under a NEW name (the old one can never succeed)
    const f = build({ 'store_products/p1': product() }, { refundAnswers: ['failed', 'processed'] });
    const fid = await checkout(f);
    await f.store.onPaid(paid(fid, 1));
    const firstName = f.order(fid).refund.reference;
    assert.strictEqual(f.order(fid).refund.state, 'failed');
    f.tick(6 * 60000); await f.store.sweep();
    assert.deepStrictEqual([f.order(fid).status, f.calls.refunds.length, f.calls.refunds[1].reference !== firstName, f.order(fid).refund.attempts], ['REFUNDED', 2, true, 2]);
    // it does not try for ever by itself: after 12 failures it waits for a person, who can ask again
    const many = build({ 'store_products/p1': product() }, { refundAnswers: Array(14).fill('failed') });
    const mid = await checkout(many);
    await many.store.onPaid(paid(mid, 1));
    for (let i = 0; i < 20; i++) { many.tick(6 * 60000); await many.store.sweep(); }
    assert.strictEqual(many.calls.refunds.length, 12);
    assert.strictEqual((await many.call('POST /api/admin/store/orders/:id/refund-retry', 'admin', {}, { params: { id: mid } })).status, 200);
    assert.strictEqual(many.calls.refunds.length, 13);
  });

  it('STORE-8: an order is the buyer\'s alone; the buyer can cancel only before paying', async () => {
    const b = build({ 'store_products/p1': product({ stock: 9 }) });
    const mine = await checkout(b, [{ productId: 'p1', qty: 1 }], PICKUP, 'amina');
    b.tick(1000);
    const hers = await checkout(b, [{ productId: 'p1', qty: 1 }], PICKUP, 'bola');
    assert.deepStrictEqual((await b.call('GET /api/store/orders', 'amina')).body.orders.map((o) => o.id), [mine]);
    assert.strictEqual((await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: hers } })).status, 404, 'someone else\'s order is no order');
    assert.strictEqual((await b.call('POST /api/store/orders/:id/cancel', 'amina', {}, { params: { id: hers } })).status, 404);
    assert.strictEqual((await b.call('POST /api/store/orders/:id/verify', 'amina', {}, { params: { id: hers } })).status, 404);
    assert.strictEqual(b.order(hers).status, 'AWAITING_PAYMENT');
    // what a buyer is shown of their own order has nothing of the refund's inner record or anyone's e-mail
    const view = (await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: mine } })).body.order;
    assert.ok(!('buyerEmail' in view) && !('refund' in view) && !('buyerId' in view));
    assert.strictEqual((await b.call('POST /api/store/orders/:id/cancel', 'amina', {}, { params: { id: mine } })).status, 200);
    assert.strictEqual(b.order(mine).status, 'CANCELLED');
    // paid: not the buyer's to cancel any more
    await b.store.onPaid(paid(hers, 5000000));
    assert.strictEqual((await b.call('POST /api/store/orders/:id/cancel', 'bola', {}, { params: { id: hers } })).status, 400);
    assert.strictEqual(b.order(hers).status, 'PAID');
  });

  it('STORE-9: the company moves an order one allowed step at a time, and to the end that fits how it is received', async () => {
    const b = build({ 'store_products/p1': product({ stock: 9 }) });
    const move = async (id, status, extra) => (await b.call('POST /api/admin/store/orders/:id/status', 'admin', Object.assign({ status }, extra), { params: { id } })).status;
    const pick = await checkout(b, [{ productId: 'p1', qty: 1 }], PICKUP);
    assert.strictEqual(await move(pick, 'PROCESSING'), 400, 'not paid yet');
    await b.store.onPaid(paid(pick, 5000000));
    assert.strictEqual(await move(pick, 'SHIPPED'), 400, 'a step is not skipped');
    assert.strictEqual(await move(pick, 'DELIVERED'), 400);
    assert.strictEqual(await move(pick, 'PROCESSING'), 200);
    assert.strictEqual(await move(pick, 'SHIPPED'), 400, 'it is to be collected');
    assert.strictEqual(await move(pick, 'READY_FOR_PICKUP'), 200);
    assert.strictEqual(await move(pick, 'DELIVERED'), 200);
    assert.strictEqual(await move(pick, 'PROCESSING'), 400, 'nothing after the end');
    assert.deepStrictEqual(b.order(pick).timeline.map((t) => t.status), ['AWAITING_PAYMENT', 'PAID', 'PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']);
    const sent = await checkout(b, [{ productId: 'p1', qty: 1 }], { method: 'COMPANY', state: 'Kano', address: '5 Ibrahim Taiwo Road' });
    await b.store.onPaid(paid(sent, 5150000));
    await move(sent, 'PROCESSING');
    assert.strictEqual(await move(sent, 'READY_FOR_PICKUP'), 400, 'it is to be delivered');
    assert.strictEqual(await move(sent, 'SHIPPED', { tracking: 'GIG-12345' }), 200);
    assert.deepStrictEqual([b.order(sent).tracking, b.order(sent).timeline.pop().text], ['GIG-12345', 'Your order is on its way (tracking: GIG-12345)']);
    assert.strictEqual(await move('STO-NOSUCH-0000000000', 'PROCESSING'), 404);
    assert.strictEqual(await move(sent, 'REFUNDED'), 400, 'not a state a person sets');
    assert.ok(Object.values(NEXT).flat().every((s) => !['REFUNDED', 'REFUND_PENDING', 'PAID', 'CANCELLED', 'EXPIRED'].includes(s)));
    // the admin's list: by state, the newest first
    assert.deepStrictEqual((await b.call('GET /api/admin/store/orders', 'admin', {}, { query: { status: 'SHIPPED' } })).body.orders.map((o) => [o.id, o.buyerEmail]), [[sent, 'amina@example.com']]);
    assert.strictEqual((await b.call('GET /api/admin/store/orders', 'admin', {}, { query: { status: 'ALL' } })).body.orders.length, 2);
  });

  it('STORE-10: the company cancels a paid order - the goods go back into stock and the money is returned; not once it has been sent', async () => {
    const b = build({ 'store_products/p1': product({ stock: 5 }) }, { refundAnswers: ['processed', 'pending'] });
    const cancel = async (id, note) => b.call('POST /api/admin/store/orders/:id/cancel', 'admin', { note }, { params: { id } });
    const id = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    await b.store.onPaid(paid(id, 10000000));
    assert.strictEqual(b.stock('p1'), 3);
    assert.strictEqual((await cancel(id, '')).status, 400, 'a reason is required');
    const r = await cancel(id, 'The item arrived damaged');
    assert.deepStrictEqual([r.status, r.body.refundState, b.order(id).status, b.stock('p1')], [200, 'processed', 'REFUNDED', 5]);
    assert.deepStrictEqual([b.calls.refunds[0].transaction, b.calls.refunds[0].amount], [id, 10000000]);
    assert.strictEqual((await cancel(id, 'again')).status, 400, 'twice: the goods are not put back twice');
    assert.strictEqual(b.stock('p1'), 5);
    // not paid: simply closed, no refund asked for
    const unpaid = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    assert.strictEqual((await cancel(unpaid, 'Buyer asked')).status, 200);
    assert.deepStrictEqual([b.order(unpaid).status, b.calls.refunds.length], ['CANCELLED', 1]);
    // already on its way: not here
    const sent = await checkout(b, [{ productId: 'p1', qty: 1 }], { method: 'COMPANY', state: 'Kano', address: '5 Ibrahim Taiwo Road' });
    await b.store.onPaid(paid(sent, 5150000));
    for (const s of ['PROCESSING', 'SHIPPED']) await b.call('POST /api/admin/store/orders/:id/status', 'admin', { status: s }, { params: { id: sent } });
    assert.strictEqual((await cancel(sent, 'Changed our mind')).status, 400);
    assert.deepStrictEqual([b.order(sent).status, b.stock('p1')], ['SHIPPED', 4]);
  });

  it('STORE-11: goods - what an admin may save and what is refused; stock given as a change is not lost to a sale', async () => {
    const b = build();
    const good = { title: 'Blue Ankara Dress', description: 'Hand made', category: 'Clothes', priceKobo: 1500000, compareAtKobo: 2000000, stock: 4, weightKg: 0.3,
      images: ['https://pub-x.r2.dev/store/202612/0123456789abcdef0123456789abcdef.jpg', 'https://evil.example/x.jpg', 'https://pub-x.r2.dev/images/u1/202612/a.jpg', 'https://pub-x.r2.dev/store/../secret.jpg'] };
    const made = await b.call('POST /api/admin/store/products', 'admin', good);
    assert.strictEqual(made.status, 200);
    const saved = b.db._store.get(`store_products/${made.body.id}`);
    assert.deepStrictEqual(saved.images, ['https://pub-x.r2.dev/store/202612/0123456789abcdef0123456789abcdef.jpg'], 'only pictures this server stored for the shop');
    assert.deepStrictEqual([saved.priceKobo, saved.stock, saved.active, saved.searchFold, saved.createdBy], [1500000, 4, true, 'blue ankara dress clothes', 'admin']);
    for (const [bad, why] of [[{ title: 'x' }, /name/], [{ priceKobo: 0 }, /price/], [{ priceKobo: 10.5 }, /price/], [{ priceKobo: '1500000abc' }, /price/], [{ compareAtKobo: 1000 }, /old price/], [{ stock: -1 }, /stock/], [{ stock: 1.5 }, /stock/], [{ weightKg: -2 }, /weight/]]) {
      const r = await b.call('POST /api/admin/store/products', 'admin', Object.assign({}, good, bad));
      assert.strictEqual(r.status, 400, JSON.stringify(bad)); assert.match(r.body.error, why);
    }
    // a sale lands while the admin's form is open: "+10" is added to what is there NOW, not to what the form showed
    const id = made.body.id;
    const oid = await checkout(b, [{ productId: id, qty: 3 }]);
    await b.store.onPaid(paid(oid, 4500000));
    assert.strictEqual(b.stock(id), 1);
    assert.strictEqual((await b.call('PUT /api/admin/store/products/:id', 'admin', Object.assign({}, good, { stock: 4, stockDelta: 10 }), { params: { id } })).status, 200);
    assert.strictEqual(b.stock(id), 11);
    assert.strictEqual((await b.call('PUT /api/admin/store/products/:id', 'admin', Object.assign({}, good, { stockDelta: 'many' }), { params: { id } })).status, 400);
    assert.strictEqual((await b.call('PUT /api/admin/store/products/:id', 'admin', good, { params: { id: 'nosuch' } })).status, 404);
    // "delete" takes it off sale; the order that bought it still names it
    assert.strictEqual((await b.call('DELETE /api/admin/store/products/:id', 'admin', {}, { params: { id } })).status, 200);
    assert.strictEqual(b.db._store.get(`store_products/${id}`).active, false);
    assert.strictEqual((await b.call('GET /api/store/products', 'amina')).body.total, 0);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/products', 'admin')).body.products.map((p) => [p.id, p.active]), [[id, false]]);
    assert.strictEqual(b.order(oid).items[0].title, 'Blue Ankara Dress');
  });

  it('STORE-12: a picture is judged by its bytes; the shop\'s settings are cleaned before they are kept', async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]);
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200)]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(200)]);
    const b = build();
    const up = async (body, bb = b) => bb.call('POST /api/admin/store/image', 'admin', body);
    const ok = await up(jpeg);
    assert.match(ok.body.url, /^https:\/\/pub-x\.r2\.dev\/store\/\d{6}\/[0-9a-f]{32}\.jpg$/);
    assert.match((await up(png)).body.url, /\.png$/);
    assert.match((await up(webp)).body.url, /\.webp$/);
    assert.deepStrictEqual(b.calls.puts.map((p) => p.type), ['image/jpeg', 'image/png', 'image/webp']);
    for (const notOne of [Buffer.from('<script>alert(1)</script>'), Buffer.from('GIF89a' + 'x'.repeat(50)), Buffer.alloc(0), {}, 'a string']) assert.strictEqual((await up(notOne)).status, 400);
    assert.strictEqual((await up(Buffer.concat([jpeg, Buffer.alloc(6 * 1024 * 1024)]))).status, 400, 'too big');
    assert.strictEqual(b.calls.puts.length, 3, 'nothing refused was stored');
    assert.strictEqual((await up(jpeg, build({}, { noPhotos: true }))).status, 503);
    assert.strictEqual((await up(jpeg, build({}, { putFails: true }))).status, 502);
    // settings
    const s = b.store._.cleanSettings({ storeName: '  My Shop ', open: 'no', categories: ['Phones', ' phones ', '', 'Clothes'], payWindowHours: 9999,
      pickup: { enabled: true, address: 'x'.repeat(900) }, gigl: { enabled: true, sellerUid: 'a/b' },
      company: { enabled: true, otherStatesKobo: '', fees: [{ state: 'Kano', feeKobo: 150000 }, { state: 'kano', feeKobo: 1 }, { state: 'Lagos', feeKobo: -5 }, { state: '', feeKobo: 5 }, { state: 'Abuja', feeKobo: 2.5 }, { state: 'Jos', feeKobo: 0 }] } });
    assert.deepStrictEqual([s.storeName, s.open, s.categories, s.payWindowHours, s.pickup.address.length, s.gigl.sellerUid], ['My Shop', true, ['Phones', 'Clothes'], 24, 300, '']);
    assert.deepStrictEqual([s.company.fees, s.company.otherStatesKobo], [[{ state: 'Kano', feeKobo: 150000 }, { state: 'Jos', feeKobo: 0 }], null]);
    assert.strictEqual(b.store._.cleanSettings({ open: false }).open, false);
    // saved through the route; GIG Logistics without an account to send from, and pickup without an address, are refused
    const put = async (settings) => b.call('PUT /api/admin/store/settings', 'admin', { settings });
    assert.strictEqual((await put(Object.assign({}, SETTINGS, { gigl: { enabled: true, sellerUid: '' } }))).status, 400);
    assert.strictEqual((await put(Object.assign({}, SETTINGS, { pickup: { enabled: true, address: '' } }))).status, 400);
    assert.strictEqual((await put(Object.assign({}, SETTINGS, { storeName: 'Renamed', unknownField: 'x' }))).status, 200);
    assert.deepStrictEqual([b.db._store.get('store_settings/main').storeName, 'unknownField' in b.db._store.get('store_settings/main'), b.db._store.get('store_settings/main').updatedBy], ['Renamed', false, 'admin']);
    assert.strictEqual((await b.call('GET /api/store/config', 'amina')).body.storeName, 'Renamed', 'and in force at once');
  });

  it('STORE-13: every route for buyers needs a signed-in person, every admin route an admin; every change by an admin is logged', async () => {
    const { guards } = build();
    const names = Object.keys(guards);
    assert.strictEqual(names.length, 20, names.join(' | '));
    for (const n of names) {
      const admin = n.includes('/api/admin/');
      assert.ok(guards[n].includes(admin ? 'adminAuth' : 'auth'), n);
      assert.ok(!guards[n].includes(admin ? 'auth' : 'adminAuth'), n);
      assert.ok(guards[n].some((g) => /Limit$/.test(g)), n + ' is rate limited');
      assert.ok(guards[n].findIndex((g) => /Limit$/.test(g)) < guards[n].findIndex((g) => /auth/i.test(g)), n + ': limited before the token is checked');
      if (admin && !n.startsWith('GET ') && !n.endsWith('/image')) assert.ok(guards[n].includes('adminAudit'), n + ' is logged');
    }
    assert.deepStrictEqual(guards['POST /api/store/checkout'], ['payLimit', 'auth']);
    assert.deepStrictEqual(guards['POST /api/admin/store/image'], ['adminLimit', 'adminAuth', 'rawImage'], 'the picture is read only after the caller is known to be an admin');
  });

  it('STORE-14: the admin page: its script is sound, it writes text and never HTML, and every address it calls is a route of the shop', () => {
    const fs = require('fs'), path = require('path'), vm = require('vm');
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'store-admin.html'), 'utf8');
    const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
    assert.ok(script.length > 5000);
    assert.doesNotThrow(() => new vm.Script(script), 'the page script parses');
    for (const banned of ['innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write', 'eval(']) assert.ok(!html.includes(banned), banned + ' is not used');
    const { guards } = build();
    // every '/api/...' the page names, with what follows a product or order id put back as :id
    const named = [...new Set((script.match(/'\/api\/[a-z/-]+/g) || []).map((s) => s.slice(1)))];
    assert.ok(named.length >= 5, named.join(' | '));
    const routes = Object.keys(guards).map((k) => k.split(' ')[1]);
    for (const n of named) assert.ok(routes.some((r) => r === n || r === n.replace(/\/$/, '') || r.startsWith(n + ':id')), n + ' is a route');
    for (const n of named) assert.ok(n.startsWith('/api/admin/store/'), n + ': the page calls only the shop\'s admin routes');
    // and index.js serves it with the same page rules as the main admin page
    const index = fs.readFileSync(path.join(__dirname, '..', '..', 'index.js'), 'utf8');
    assert.match(index, /app\.get\('\/admin\/store', \(req, res\) => \{\s*res\.set\(adminPageHeaders\(\)\);\s*res\.sendFile\(path\.join\(__dirname, 'store-admin\.html'\)\);/);
    assert.match(index, /app\.get\('\/admin', \(req, res\) => \{\s*res\.set\(adminPageHeaders\(\)\);/);
  });
});
