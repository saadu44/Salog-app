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
  const calls = { paystack: [], refunds: [], verified: [], gigl: [], puts: [], pushes: [], gets: [], stored: {}, deleted: [], deleteAsked: [] };
  const state = { privateBucket: opts.privateBucket || '' };
  const refundAnswers = opts.refundAnswers || [];          // what Paystack says to each refund request, in turn
  const refundRows = opts.refundRows || {};                // what Paystack says a refund's state is, by its name
  const deps = {
    db, crypto: realCrypto, nowMs: () => clock,
    clip: (v, n) => String(v == null ? '' : v).trim().slice(0, n),
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    log: { error: () => {} },
    // opts.push: what the notice service says to each phone's token ('ok', 'dead', 'failed', or it throws). Not given: the shop has no way to send notices.
    sendPush: opts.push ? async (token, data) => { calls.pushes.push(Object.assign({ token }, data)); return opts.push(token); } : undefined,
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
    noCatalogueTimer: true,   // (the catalogue is sent out by the tests that ask for it, not by a clock)
    findUser: async (email) => (opts.users && opts.users[email] ? { uid: opts.users[email], email } : null),
    // opts.privateBucket: the company has a bucket with no public address (documents go there)
    enableTotp: opts.enableTotp,
    accountLookup: opts.accountLookup,
    mail: opts.mail,
    r2PrivateConfig: () => (state.privateBucket ? { bucket: state.privateBucket, publicUrl: null } : null),
    presign: (cfg, o) => `https://r2.example/${cfg.bucket ? cfg.bucket + '/' : ''}${o.key}?sig=1`,
    // (what is stored is kept by its address, so that what is asked for again is what was put)
    fetch: async (url, init) => {
      if (init.method === 'GET') { calls.gets.push(url); const had = calls.stored[String(url).split('?')[0]]; return { ok: !!had, status: had ? 200 : 404, arrayBuffer: async () => (state.corruptPrivate && state.privateBucket && String(url).includes('/' + state.privateBucket + '/') ? Buffer.from('not what was put') : had) }; }
      if (init.method === 'DELETE') { calls.deleteAsked.push(String(url).split('?')[0]); if (state.deleteFails) return { ok: false, status: 500 }; calls.deleted.push(String(url).split('?')[0]); return { ok: true, status: 204 }; }
      calls.puts.push({ url, type: init.headers['content-type'], bytes: init.body.length }); if (opts.putFails !== true) calls.stored[String(url).split('?')[0]] = init.body; return { ok: opts.putFails !== true, status: opts.putFails ? 500 : 200 };
    },
  };
  const store = createStore(deps);
  const routes = {}, guards = {};
  const mark = (name) => { const f = (req, res, next) => next(); f.guard = name; return f; };
  const app = {};
  for (const m of ['get', 'post', 'put', 'delete']) app[m] = (path, ...h) => { routes[`${m.toUpperCase()} ${path}`] = h[h.length - 1]; guards[`${m.toUpperCase()} ${path}`] = h.slice(0, -1).map((x) => x.guard); };
  store.register(app, { auth: mark('auth'), adminAuth: mark('adminAuth'), adminAudit: mark('adminAudit'), adminLimit: mark('adminLimit'), readLimit: mark('readLimit'), payLimit: mark('payLimit'), rawImage: mark('rawImage'), rawVideo: mark('rawVideo'), rawDoc: mark('rawDoc') });
  const call = async (route, uid, body, extra) => {
    const res = makeRes();
    const req = Object.assign(makeReq(uid, body || {}, extra), { email: uid ? `${uid}@example.com` : '', params: (extra && extra.params) || {}, query: (extra && extra.query) || {} });
    // as in Express: a request's headers are read with get(), and the answer knows its request. extra.lang: the app's X-Lang header
    req.get = (name) => (String(name).toLowerCase() === 'x-lang' ? (extra && extra.lang) : undefined);
    res.req = req;
    // (a route that answers with a file, not JSON: its bytes are what the test is given)
    res.type = () => res; res.send = (bytes) => { res._body = bytes; return res; };
    // as the server's `auth` marks a request: in these tests "boss" and "admin" are administrators (the owner);
    // extra.role: a member of the company's staff, as storeStaffAuth marks one
    req.isAdmin = uid === 'boss' || uid === 'admin';
    if (extra && extra.role) req.storeRole = extra.role;
    await routes[route](req, res);
    return { status: res._status, body: res._body };
  };
  return { db, store, calls, call, guards, state, tick: (ms) => { clock += ms; }, now: () => clock, order: (id) => db._store.get(`store_orders/${id}`), stock: (id) => db._store.get(`store_products/${id}`).stock };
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
    // a closed shop says that it is closed, then gives the company's note (the note alone - "Salog", on
    // 11 December 2026 - told a buyer nothing)
    assert.deepStrictEqual((await closed.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP })).body.problems, ['The shop is not taking orders right now.', 'Back on Monday']);
    assert.deepStrictEqual((await closed.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP }, { lang: 'ha' })).body.problems, ['Shagon ba ya karɓar oda a yanzu.', 'Back on Monday']);
    const noNote = build({ 'store_products/p1': product() }, { settings: Object.assign({}, SETTINGS, { open: false, closedNote: '' }) });
    assert.deepStrictEqual((await noNote.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP })).body.problems, ['The shop is not taking orders right now.']);
    const refusedShut = await closed.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP }, BUYER));
    assert.deepStrictEqual([refusedShut.status, refusedShut.body.message, closed.calls.paystack.length], [400, 'The shop is not taking orders right now. Back on Monday', 0]);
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
    const full = { method: 'GIGL', giglStationId: '44', giglStationName: 'Ikeja', giglStateName: 'Lagos' };
    assert.deepStrictEqual((await ask(full, down)).problems, ['Please choose your GIG Logistics delivery branch or address.'], 'what GIG says is passed on');
    // what is missing is asked for in the shop's own words, and GIG is not asked at all (11 December
    // 2026: "See the total" with nothing chosen was answered with a sentence about "this seller")
    for (const [d, says] of [[{ method: 'GIGL' }, 'Choose your state'], [{ method: 'GIGL', giglStateName: 'Lagos' }, 'Choose the GIG Logistics branch you will collect from'],
      [{ method: 'GIGL', giglStateName: 'Lagos', giglPickupMode: 'HOME', address: 'x' }, 'Write the address to deliver to']]) {
      const quiet = build({ 'store_products/p1': product() });
      assert.deepStrictEqual([(await ask(d, quiet)).problems, quiet.calls.gigl.length], [[says], 0], JSON.stringify(d));
    }
    const home = build({ 'store_products/p1': product() });
    assert.deepStrictEqual([(await ask({ method: 'GIGL', giglStateName: 'Lagos', giglPickupMode: 'HOME', address: '5 Allen Avenue' }, home)).problems, home.calls.gigl[0].buyerGiglPickupMode], [[], 'HOME']);
    // the company's own account has no GIG pickup place: the marketplace's words ("This seller...") are not the buyer's to read
    const unset = build({ 'store_products/p1': product() }, { gigl: () => ({ ok: false, status: 400, message: 'This seller has not set up a GIG Logistics pickup branch or address yet, so this item cannot be bought right now.' }) });
    assert.deepStrictEqual((await ask(full, unset)).problems, ['GIG Logistics delivery is not available right now. Choose another way to receive your order.']);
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
    // the way to pay stays with the order while it is unpaid: a buyer who closed the payment page can
    // go back to it from the order (11 December 2026: there was no way back but to cancel and order again)
    const seen = async (bb, id, uid = 'amina') => (await bb.call('GET /api/store/orders/:id', uid, {}, { params: { id } })).body.order;
    assert.deepStrictEqual([(await seen(b, r.body.orderId)).payUrl, r.body.authorizationUrl], [r.body.authorizationUrl, r.body.authorizationUrl]);
    assert.match(r.body.authorizationUrl, /^https:\/\/checkout\.paystack\.com\//);
    const p = build({ 'store_products/p1': product() }, { paystack: async () => ({ ok: true, json: { data: { authorization_url: 'https://checkout.paystack.com/y' } } }) });
    const pid = await checkout(p, [{ productId: 'p1', qty: 1 }]);
    assert.strictEqual((await seen(p, pid)).payUrl, 'https://checkout.paystack.com/y');
    await p.store.onPaid(paid(pid, 5000000));
    assert.deepStrictEqual([(await seen(p, pid)).status, (await seen(p, pid)).payUrl], ['PAID', ''], 'once paid there is nothing to pay');
    // only a page of Paystack's is ever handed to the app as a place to pay
    for (const url of ['https://paystack.com.evil.example/x', 'http://checkout.paystack.com/x', 'https://evil.example/?u=https://checkout.paystack.com/x', 'javascript:alert(1)']) {
      const odd = build({ 'store_products/p1': product() }, { paystack: async () => ({ ok: true, json: { data: { authorization_url: url } } }) });
      const made = await odd.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP }, BUYER));
      assert.strictEqual((await seen(odd, made.body.orderId)).payUrl, '', url);
    }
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
    assert.match(nameOnRecordWhenAsked, new RegExp(`^storerefund_${id}_[0-9a-f]{16}$`));
    // The name's shape is what the SHARED lookup in index.js recognises a refund by (10 December 2026:
    // with 12 hex digits it did not, and a refund Paystack had paid out would have stayed "on its way"
    // for ever). So the real function is asked, with records as Paystack sends them:
    const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');
    const refundRowIsFor = new Function(extractBetween(readIndexSource(), 'function refundRowIsFor(row, reference) {', '\n\n// Every caller below learns a partial-item-refund', INDEX_JS_PATH) + '\nreturn refundRowIsFor;')();
    assert.strictEqual(refundRowIsFor({ reference: id, transaction_reference: id }, nameOnRecordWhenAsked), null, 'a record that names only the PAYMENT is not taken for some other refund');
    assert.strictEqual(refundRowIsFor({ refund_reference: nameOnRecordWhenAsked.toUpperCase() }, nameOnRecordWhenAsked), true);
    assert.strictEqual(refundRowIsFor({ refund_reference: `storerefund_${id}_0000000000000000` }, nameOnRecordWhenAsked), false, 'another attempt\'s refund is not this one');
    // ...and the same for what is given back of a payment towards credit, whose own name has a tail
    const credit = build({ 'store_payments/STO-X-0123456789-Rabcdef12': { orderId: 'STO-X-0123456789', by: 'PAYSTACK', amountKobo: 500, appliedKobo: 0, returnKobo: 500, laterKobo: 0, open: true, state: '', refundRef: '', attempts: 0, askedAt: 0 } });
    await credit.store._.returnPayment('STO-X-0123456789-Rabcdef12');
    const creditName = credit.calls.refunds[0].reference;
    assert.match(creditName, /^storerefund_STO-X-0123456789-Rabcdef12_[0-9a-f]{16}$/);
    assert.strictEqual(refundRowIsFor({ reference: 'STO-X-0123456789-Rabcdef12' }, creditName), null);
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

  it('STORE-8: an order is the buyer\'s alone; the buyer can cancel before paying, and no longer once the company has begun on it', async () => {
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
    // paid, and being prepared: not the buyer's to cancel any more. (Until 13 December 2026 paying alone
    // closed the door; a paid order nobody has begun on can now be cancelled by its buyer - STORE-27.)
    await b.store.onPaid(paid(hers, 5000000));
    await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: 'PROCESSING' }, { params: { id: hers } });
    assert.strictEqual((await b.call('POST /api/store/orders/:id/cancel', 'bola', {}, { params: { id: hers } })).status, 400);
    assert.strictEqual(b.order(hers).status, 'PROCESSING');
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
    // the buyer is told WHY (12 December 2026: the reason was written down and never shown to the one it was written for)
    const mine = async (oid) => (await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: oid } })).body.order;
    assert.strictEqual((await mine(id)).cancelReason, 'The item arrived damaged');
    const other = build({ 'store_products/p1': product() });   // a note on an order that is NOT cancelled is the company's own
    const kept = await checkout(other, [{ productId: 'p1', qty: 1 }]);
    await other.store.onPaid(paid(kept, 5000000));
    other.db._store.get(`store_orders/${kept}`).note = 'A note for the packers';
    assert.strictEqual((await other.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: kept } })).body.order.cancelReason, '');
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
    // the small copy of each picture, for lists: kept beside its own picture; only an address of ours; '' where there is none
    assert.deepStrictEqual(saved.thumbs, [''], 'none was sent');
    const P = (n) => `https://pub-x.r2.dev/store/202612/${String(n).repeat(32)}.jpg`;
    const pb = build();   // a shop of its own, so that the rest of this test still has exactly one product
    const pics = await pb.call('POST /api/admin/store/products', 'admin', Object.assign({}, good, { images: [P(1), 'https://evil.example/x.jpg', P(2), P(3), P(1)], thumbs: [P('a'), P('b'), 'https://evil.example/t.jpg', P(3), P('c')] }));
    const withPics = pb.db._store.get(`store_products/${pics.body.id}`);
    assert.deepStrictEqual([withPics.images, withPics.thumbs], [[P(1), P(2), P(3)], [P('a'), '', '']],
      'matched by place as sent (the refused picture\'s small copy goes with it); not an address of ours: none; the picture itself is not its own small copy; a picture sent twice keeps its first');
    const listed = (await pb.call('GET /api/store/products', 'amina', {}, { query: {} })).body.products.find((p) => p.id === pics.body.id);
    assert.deepStrictEqual([listed.thumb, listed.images[0], Object.prototype.hasOwnProperty.call(listed, 'thumbs')], [P('a'), P(1), false], 'a buyer\'s list is given the one small picture it shows');
    assert.strictEqual((await b.call('GET /api/store/products', 'amina', {}, { query: {} })).body.products.find((p) => p.id === made.body.id).thumb, '');
    assert.deepStrictEqual((await pb.call('GET /api/admin/store/products', 'admin')).body.products.find((p) => p.id === pics.body.id).thumbs, [P('a'), '', ''], 'the admin page gets them all back, to send again when the product is next saved');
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
    // the notice at the top of the app (app controls): saved, given to the app at once, kept short, and cleared
    assert.strictEqual((await put(Object.assign({}, SETTINGS, { notice: '  Sabuwar shinkafa ta iso  ' }))).status, 200);
    assert.strictEqual((await b.call('GET /api/store/config', 'amina')).body.notice, 'Sabuwar shinkafa ta iso');
    assert.strictEqual((await put(Object.assign({}, SETTINGS, { notice: 'x'.repeat(201) }))).status, 400, 'too long is said, not cut');
    assert.strictEqual((await put(Object.assign({}, SETTINGS, { notice: '' }))).status, 200);
    assert.strictEqual((await b.call('GET /api/store/config', 'amina')).body.notice, '');
  });

  it('STORE-13: every route for buyers needs a signed-in person, every admin route an admin; every change by an admin is logged', async () => {
    const { guards } = build();
    const names = Object.keys(guards);
    assert.strictEqual(names.length, 150, names.join(' | '));
    // ONE route is open to anyone: the page Paystack sends a buyer to after paying, opened by a browser
    // that has no sign-in. It is limited, and STORE-26 shows it reads and changes nothing.
    assert.deepStrictEqual(guards['GET /store/paid'], ['readLimit']);
    // ...and one more: the page the QR code on a paper leads to, opened by whoever was handed the paper (STORE-59)
    assert.deepStrictEqual(guards['GET /store/check/:id'], ['readLimit']);
    // ...and the shop on the web: its list of goods and each product's page, for people and search engines (STORE-88)
    assert.deepStrictEqual([guards['GET /shop'], guards['GET /shop/p/:id']], [['readLimit'], ['readLimit']]);
    for (const n of names.filter((x) => !['GET /store/paid', 'GET /store/check/:id', 'GET /shop', 'GET /shop/p/:id'].includes(x))) {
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

  // ---- wholesale and credit
  const CREDIT_ON = Object.assign({}, SETTINGS, { credit: { enabled: true } });
  const trader = (over) => Object.assign({ shopName: 'Bello Stores', market: 'Kantin Kwari', state: 'Kano', phone: '08031234567', creditState: 'APPROVED', creditLimitKobo: 20000000, creditTermDays: 14, owedKobo: 0 }, over);
  const onCredit = (b, items, uid = 'amina') => b.call('POST /api/store/checkout', uid, Object.assign({ items, delivery: PICKUP, pay: 'CREDIT' }, BUYER));

  it('STORE-15: wholesale - a product is sold by its unit, from its least number up, and cheaper from each quantity it names', async () => {
    const rice = product({ title: 'Rice', priceKobo: 1200000, stock: 500, unit: 'carton', unitSize: 24, minQty: 2, tiers: [{ minQty: 10, priceKobo: 1150000 }, { minQty: 50, priceKobo: 1100000 }] });
    const b = build({ 'store_products/p1': rice, 'store_products/old': product({ title: 'Old', priceKobo: 100000, stock: 5 }) });
    const quote = async (qty, id = 'p1') => (await b.call('POST /api/store/quote', 'amina', { items: [{ productId: id, qty }], delivery: PICKUP })).body;
    assert.deepStrictEqual((await quote(1)).problems, ['"Rice" is sold from 2 up.']);
    let q = await quote(2);
    assert.deepStrictEqual([q.problems, q.lines[0].unitPriceKobo, q.totalKobo, q.lines[0].unit, q.lines[0].unitSize, q.lines[0].next], [[], 1200000, 2400000, 'carton', 24, { minQty: 10, priceKobo: 1150000 }]);
    q = await quote(9); assert.strictEqual(q.lines[0].unitPriceKobo, 1200000);
    q = await quote(10); assert.deepStrictEqual([q.lines[0].unitPriceKobo, q.totalKobo, q.lines[0].next], [1150000, 11500000, { minQty: 50, priceKobo: 1100000 }]);
    q = await quote(50); assert.deepStrictEqual([q.lines[0].unitPriceKobo, q.totalKobo, q.lines[0].next, q.lines[0].listPriceKobo], [1100000, 55000000, null, 1200000]);
    // the order keeps the price of the quantity bought, and what one unit was
    const id = await checkout(b, [{ productId: 'p1', qty: 10 }]);
    assert.deepStrictEqual([b.order(id).totalKobo, b.order(id).items[0].unitPriceKobo, b.order(id).items[0].unit, b.order(id).items[0].unitSize], [11500000, 1150000, 'carton', 24]);
    // a product saved before wholesale is one sold by the piece, from one up, at one price
    q = await quote(1, 'old');
    assert.deepStrictEqual([q.problems, q.lines[0].unit, q.lines[0].unitSize, q.lines[0].minQty, q.lines[0].next], [[], 'piece', 1, 1, null]);
    const seen = (await b.call('GET /api/store/products/:id', 'amina', {}, { params: { id: 'p1' } })).body.product;
    assert.deepStrictEqual([seen.unit, seen.unitSize, seen.minQty, seen.tiers.length], ['carton', 24, 2, 2]);
    // what an admin may save
    const c = (over) => b.store._.cleanProduct(Object.assign({ title: 'Rice', priceKobo: 1200000, stock: 5, unit: 'carton', unitSize: 24, minQty: 2 }, over), { publicUrl: 'https://pub-x.r2.dev' });
    assert.deepStrictEqual(c({ tiers: [{ minQty: 50, priceKobo: 1100000 }, { minQty: 10, priceKobo: 1150000 }] }).product.tiers, [{ minQty: 10, priceKobo: 1150000 }, { minQty: 50, priceKobo: 1100000 }], 'kept in order');
    for (const bad of [{ unit: 'lorry' }, { unitSize: 0 }, { unitSize: 2.5 }, { unit: 'piece', unitSize: 12 }, { minQty: 0 }, { tiers: [{ minQty: 2, priceKobo: 1100000 }] }, { tiers: [{ minQty: 10, priceKobo: 1200000 }] },
      { tiers: [{ minQty: 10, priceKobo: 1100000 }, { minQty: 20, priceKobo: 1150000 }] }, { tiers: [{ minQty: 10, priceKobo: 1.5 }] }, { tiers: new Array(6).fill(0).map((_, i) => ({ minQty: 10 + i, priceKobo: 1000000 - i })) }]) {
      assert.ok(c(bad).error, JSON.stringify(bad));
    }
    assert.deepStrictEqual([c({ unit: undefined, unitSize: undefined, minQty: undefined }).product.unit, c({ unit: undefined, unitSize: undefined, minQty: undefined }).product.minQty], ['piece', 1]);
  });

  it('STORE-16: credit is asked for by the trader and given only by the company; a trader can set nothing about it', async () => {
    const b = build({}, { settings: CREDIT_ON });
    assert.strictEqual((await b.call('POST /api/store/credit/request', 'amina', { message: 'Please' })).body.error, 'First tell us about your shop');
    assert.strictEqual((await b.call('PUT /api/store/me', 'amina', { shopName: 'B', phone: '08031234567' })).status, 400);
    // what is sent about credit with the shop's details is not kept
    const saved = await b.call('PUT /api/store/me', 'amina', { shopName: 'Bello Stores', market: 'Kantin Kwari', state: 'Kano', phone: '0803 123 4567', creditState: 'APPROVED', creditLimitKobo: 99999999, owedKobo: -5 });
    assert.deepStrictEqual([saved.status, saved.body.credit.state, saved.body.credit.limitKobo, saved.body.profile.phone], [200, 'NONE', 0, '08031234567']);
    assert.ok(!('creditState' in b.db._store.get('store_buyers/amina')) && !('creditLimitKobo' in b.db._store.get('store_buyers/amina')));
    assert.strictEqual((await onCredit(b, [{ productId: 'p1', qty: 1 }])).status, 400, 'not before being allowed');
    assert.strictEqual((await b.call('POST /api/store/credit/request', 'amina', { message: 'I buy every week' })).status, 200);
    assert.strictEqual((await b.call('POST /api/store/credit/request', 'amina', {})).body.error, 'Your request is already with us');
    const waiting = (await b.call('GET /api/admin/store/buyers', 'admin', {}, { query: { credit: 'REQUESTED' } })).body.buyers;
    assert.deepStrictEqual([waiting.length, waiting[0].uid, waiting[0].profile.shopName, waiting[0].creditMessage], [1, 'amina', 'Bello Stores', 'I buy every week']);
    const decide = (body, uid = 'amina') => b.call('POST /api/admin/store/buyers/:uid/credit', 'admin', body, { params: { uid } });
    for (const bad of [{ action: 'approve' }, { action: 'approve', limitKobo: 0, termDays: 14 }, { action: 'approve', limitKobo: 1000000, termDays: 0 }, { action: 'approve', limitKobo: 1000000, termDays: 91 }, { action: 'give' }, { action: 'suspend' }]) assert.strictEqual((await decide(bad)).status, 400, JSON.stringify(bad));
    assert.strictEqual((await decide({ action: 'approve', limitKobo: 1000000, termDays: 14 }, 'nobody')).status, 404);
    assert.strictEqual((await decide({ action: 'approve', limitKobo: 20000000, termDays: 14 })).status, 200);
    const me = (await b.call('GET /api/store/me', 'amina')).body;
    assert.deepStrictEqual([me.credit.state, me.credit.limitKobo, me.credit.availableKobo, me.credit.termDays, me.creditOffered, me.overdue], ['APPROVED', 20000000, 20000000, 14, true, 0]);
    // put on hold; then refused traders may ask again only after a week
    assert.strictEqual((await decide({ action: 'suspend', note: 'late twice' })).status, 200);
    assert.deepStrictEqual([(await b.call('GET /api/store/me', 'amina')).body.credit.state, (await b.call('GET /api/store/me', 'amina')).body.credit.availableKobo], ['SUSPENDED', 0]);
    assert.strictEqual((await b.call('POST /api/store/credit/request', 'amina', {})).status, 400);
    // THE COMPANY GIVES CREDIT OF ITS OWN ACCORD: to a trader who never asked - found by the phone number of their shop
    const g = build({ 'store_products/p1': product({ priceKobo: 1000000, stock: 20 }), 'store_buyers/sani': { shopName: 'Sani Shoes', market: 'Sabon Gari', state: 'Kano', phone: '08055550001' },
      'store_buyers/other': { shopName: 'Other', phone: '+2348055550002' }, 'store_buyers/bare': { email: 'x@y.z' } }, { settings: CREDIT_ON });
    const find = (phone) => g.call('GET /api/admin/store/buyers', 'admin', {}, { query: { phone } });
    assert.deepStrictEqual((await find('0805 555 0001')).body.buyers.map((x) => [x.uid, x.profile.shopName, x.credit.state]), [['sani', 'Sani Shoes', 'NONE']]);
    assert.deepStrictEqual([(await find('+234 805 555 0001')).body.buyers.map((x) => x.uid), (await find('08055550002')).body.buyers.map((x) => x.uid), (await find('08099999999')).body.buyers, (await find('0805')).status], [['sani'], ['other'], [], 400]);
    assert.strictEqual((await g.call('GET /api/admin/store/buyers', 'clerk', {}, { query: { phone: '08055550001' }, role: 'INVENTORY' })).status, 403, 'not for a role without the traders');
    assert.strictEqual((await onCredit(g, [{ productId: 'p1', qty: 1 }], 'sani')).status, 400, 'nothing on credit before the company allows it');
    const give = (uid, body) => g.call('POST /api/admin/store/buyers/:uid/credit', 'admin', body, { params: { uid } });
    assert.deepStrictEqual([(await give('bare', { action: 'approve', limitKobo: 5000000, termDays: 14 })).body.error, (await give('sani', { action: 'refuse' })).status, (await give('sani', { action: 'suspend' })).status],
      ['This trader has not given their shop details yet', 400, 400], 'only a trader whose shop is known; and there is nothing to refuse or hold');
    assert.strictEqual((await give('sani', { action: 'approve', limitKobo: 5000000, termDays: 21 })).status, 200);
    const given = (await g.call('GET /api/store/me', 'sani')).body;
    assert.deepStrictEqual([given.credit.state, given.credit.limitKobo, given.credit.termDays, g.db._store.get('store_buyers/sani').creditDecidedBy], ['APPROVED', 5000000, 21, 'admin']);
    assert.deepStrictEqual([(await onCredit(g, [{ productId: 'p1', qty: 1 }], 'sani')).status, g.db._store.get('store_buyers/sani').owedKobo], [200, 1000000]);
    const b2 = build({ 'store_buyers/musa': trader({ creditState: 'REQUESTED' }) }, { settings: CREDIT_ON });
    assert.strictEqual((await b2.call('POST /api/admin/store/buyers/:uid/credit', 'admin', { action: 'refuse', note: 'new customer' }, { params: { uid: 'musa' } })).status, 200);
    assert.strictEqual((await b2.call('POST /api/store/credit/request', 'musa', {})).status, 400);
    b2.tick(7 * 86400000 + 1);
    assert.strictEqual((await b2.call('POST /api/store/credit/request', 'musa', {})).status, 200);
    // with credit switched off for the shop, nobody asks and nobody buys on it
    const off = build({ 'store_buyers/amina': trader(), 'store_products/p1': product() });
    assert.strictEqual((await off.call('POST /api/store/credit/request', 'amina', {})).status, 400);
    assert.strictEqual((await onCredit(off, [{ productId: 'p1', qty: 1 }])).status, 400);
    assert.strictEqual(off.stock('p1'), 5);
  });

  it('STORE-17: an order on credit - accepted at once, stock taken, the debt counted; never past the limit, never with a payment overdue', async () => {
    const b = build({ 'store_buyers/amina': trader(), 'store_products/p1': product({ priceKobo: 5000000, stock: 5 }) }, { settings: CREDIT_ON });
    const r = await onCredit(b, [{ productId: 'p1', qty: 2 }]);
    assert.deepStrictEqual([r.status, r.body.onCredit, r.body.authorizationUrl], [200, true, '']);
    const o = b.order(r.body.orderId);
    assert.deepStrictEqual([o.status, o.pay, o.creditState, o.creditDueAt - o.createdAt, o.stockTaken, o.shopName, b.stock('p1'), b.db._store.get('store_buyers/amina').owedKobo], ['PAID', 'CREDIT', 'OWED', 14 * 86400000, true, 'Bello Stores', 3, 10000000]);
    assert.strictEqual(b.calls.paystack.length, 0, 'Paystack is not asked for anything');
    // the limit is 200,000 naira and 100,000 is owed: 150,000 more is refused whole, and nothing moves
    const over = await onCredit(b, [{ productId: 'p1', qty: 3 }]);
    assert.deepStrictEqual([over.status, /credit you have left \(100000 naira\)/.test(over.body.error), b.stock('p1'), b.db._store.get('store_buyers/amina').owedKobo], [400, true, 3, 10000000]);
    assert.strictEqual((await onCredit(b, [{ productId: 'p1', qty: 2 }])).status, 200, 'exactly up to the limit is allowed');
    assert.deepStrictEqual([b.stock('p1'), b.db._store.get('store_buyers/amina').owedKobo], [1, 20000000]);
    // someone else's credit is not mine; a suspended trader takes no more
    assert.strictEqual((await onCredit(b, [{ productId: 'p1', qty: 1 }], 'musa')).status, 400);
    // (a limit still on record does not count once the company has put the credit on hold, or before it has said yes)
    for (const creditState of ['SUSPENDED', 'REQUESTED', 'REFUSED', 'NONE', 'approved']) {
      const held = build({ 'store_buyers/amina': trader({ creditState }), 'store_products/p1': product({ stock: 5 }) }, { settings: CREDIT_ON });
      const no = await onCredit(held, [{ productId: 'p1', qty: 1 }]);
      assert.deepStrictEqual([no.status, no.body.error, held.stock('p1'), held.db._store.get('store_buyers/amina').owedKobo], [400, 'You have not been allowed to buy on credit', 5, 0], creditState);
    }
    // sold out between the basket and the order: refused, nothing owed
    const b3 = build({ 'store_buyers/amina': trader(), 'store_products/p1': product({ stock: 1 }) }, { settings: CREDIT_ON });
    assert.strictEqual((await onCredit(b3, [{ productId: 'p1', qty: 2 }])).status, 400);
    assert.strictEqual(b3.db._store.get('store_buyers/amina').owedKobo, 0);
    // an order whose day to pay has passed stops new credit until it is paid for
    const b4 = build({ 'store_buyers/amina': trader({ creditLimitKobo: 90000000 }), 'store_products/p1': product({ stock: 9 }) }, { settings: CREDIT_ON });
    const first = (await onCredit(b4, [{ productId: 'p1', qty: 1 }])).body.orderId;
    b4.tick(14 * 86400000 + 1);
    const late = await onCredit(b4, [{ productId: 'p1', qty: 1 }]);
    assert.deepStrictEqual([late.status, /overdue/.test(late.body.error), (await b4.call('GET /api/store/me', 'amina')).body.overdue], [400, true, 1]);
    assert.strictEqual((await b4.call('POST /api/admin/store/orders/:id/settle', 'admin', { note: 'cash at the shop', method: 'CASH' }, { params: { id: first } })).status, 200);
    assert.strictEqual((await onCredit(b4, [{ productId: 'p1', qty: 1 }])).status, 200);
    // the company's list of what is owed
    assert.deepStrictEqual((await b.call('GET /api/admin/store/orders', 'admin', {}, { query: { status: 'OWED' } })).body.orders.map((x) => x.creditState), ['OWED', 'OWED']);
  });

  it('STORE-18: paying off an order on credit, a part at a time - each payment counted once; nothing beyond what is owed is kept', async () => {
    const b = build({ 'store_buyers/amina': trader(), 'store_products/p1': product({ priceKobo: 5000000, stock: 5 }) }, { settings: CREDIT_ON });
    const id = (await onCredit(b, [{ productId: 'p1', qty: 2 }])).body.orderId;   // 100,000 naira
    const repay = (body, uid = 'amina') => b.call('POST /api/store/orders/:id/repay', uid, body || {}, { params: { id } });
    const owed = () => b.db._store.get('store_buyers/amina').owedKobo;
    assert.strictEqual((await repay({}, 'musa')).status, 404, 'not someone else\'s order');
    // a part must be a whole amount, at least 1,000 naira, and no more than what is left
    for (const amountKobo of [0, -5, 1.5, 'x', 99999, 10000001]) assert.strictEqual((await repay({ amountKobo })).status, 400, String(amountKobo));
    assert.strictEqual(b.calls.paystack.length, 0);
    const start = await repay({ amountKobo: 4000000 });
    const ref = start.body.reference;
    assert.deepStrictEqual([start.status, ref.startsWith(id + '-R'), b.calls.paystack[0].body.amount, b.calls.paystack[0].body.reference, start.body.remainingKobo], [200, true, 4000000, ref, 10000000]);
    assert.deepStrictEqual([b.order(id).creditPaidKobo, owed()], [0, 10000000], 'starting a payment counts nothing');
    // the payment arrives - told twice, counted once
    assert.strictEqual(await b.store.onPaid({ reference: ref, amount: 4000000, currency: 'NGN' }), true);
    await b.store.onPaid({ reference: ref, amount: 4000000, currency: 'NGN' });
    const pay = (r) => b.db._store.get('store_payments/' + r);
    assert.deepStrictEqual([b.order(id).creditState, b.order(id).creditPaidKobo, b.order(id).creditPayments.length, owed(), pay(ref).appliedKobo, pay(ref).open, b.calls.refunds.length], ['OWED', 4000000, 1, 6000000, 4000000, false, 0]);
    const seen = (await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id } })).body.order;
    assert.deepStrictEqual([seen.creditPaidKobo, seen.creditRemainingKobo, seen.minPartKobo, seen.creditPayments[0].amountKobo], [4000000, 6000000, 100000, 4000000]);
    assert.strictEqual((await b.call('GET /api/store/me', 'amina')).body.credit.availableKobo, 14000000, 'what is paid off can be borrowed again');
    assert.strictEqual((await repay({ amountKobo: 6000001 })).status, 400, 'more than is left');
    // a payment larger than what is left: the debt is cleared, and the rest is given back - only the rest
    const big = id + '-Rabcdef12';
    await b.store.onPaid({ reference: big, amount: 7000000, currency: 'NGN' });
    assert.deepStrictEqual([b.order(id).creditState, b.order(id).creditSettledBy, b.order(id).creditPaidKobo, b.order(id).status, owed()], ['SETTLED', 'PAYSTACK', 10000000, 'PAID', 0]);
    assert.deepStrictEqual([b.calls.refunds.length, b.calls.refunds[0].transaction, b.calls.refunds[0].amount, pay(big).appliedKobo, pay(big).returnKobo, pay(big).open], [1, big, 1000000, 6000000, 1000000, true]);
    assert.ok(b.calls.refunds[0].reference.startsWith('storerefund_' + big + '_'));
    assert.strictEqual(pay(big).refundRef, b.calls.refunds[0].reference, 'the refund\'s name is on record');
    // a payment for an order already paid for: all of it is given back; told again, no second refund is made
    const late = id + '-R00000001';
    await b.store.onPaid({ reference: late, amount: 500000, currency: 'NGN' });
    await b.store.onPaid({ reference: late, amount: 500000, currency: 'NGN' });
    assert.deepStrictEqual([b.calls.refunds.length, b.calls.refunds[1].transaction, b.calls.refunds[1].amount, owed(), b.order(id).creditPaidKobo], [2, late, 500000, 0, 10000000]);
    assert.strictEqual((await repay({})).status, 400, 'nothing left to pay');
    // money that is not naira pays nothing off
    const b6 = build({ 'store_buyers/amina': trader({ owedKobo: 100 }), 'store_orders/STO-A-0123456789': { buyerId: 'amina', status: 'PAID', pay: 'CREDIT', creditState: 'OWED', totalKobo: 100 } }, { settings: CREDIT_ON });
    await b6.store.onPaid({ reference: 'STO-A-0123456789-Rabcdef12', amount: 100, currency: 'USD' });
    assert.deepStrictEqual([b6.order('STO-A-0123456789').creditState, b6.db._store.get('store_buyers/amina').owedKobo, b6.calls.refunds[0].amount], ['OWED', 100, 100]);
    // paid in very many parts: the last one allowed must be for all that is left
    const many = build({ 'store_orders/STO-A-0123456789': { buyerId: 'amina', status: 'PAID', pay: 'CREDIT', creditState: 'OWED', totalKobo: 90000000, creditPaidKobo: 39000000, creditPayments: new Array(39).fill({ amountKobo: 1000000, by: 'PAYSTACK', at: 1 }) } }, { settings: CREDIT_ON });
    assert.strictEqual((await many.call('POST /api/store/orders/:id/repay', 'amina', { amountKobo: 1000000 }, { params: { id: 'STO-A-0123456789' } })).status, 400);
    assert.strictEqual((await many.call('POST /api/store/orders/:id/repay', 'amina', {}, { params: { id: 'STO-A-0123456789' } })).body.totalKobo, 51000000);
    // what is being given back is followed up until Paystack says it is done, and then left alone
    b.tick(6 * 60000);
    await b.store.sweep();
    assert.strictEqual(pay(big).open, true);
    const b2 = build({ 'store_payments/STO-X-0123456789-Rabcdef12': { orderId: 'STO-X-0123456789', by: 'PAYSTACK', amountKobo: 500, appliedKobo: 0, returnKobo: 500, open: true, state: 'pending', refundRef: 'storerefund_x_1', attempts: 1, askedAt: 0 } }, { refundRows: { storerefund_x_1: 'processed' } });
    await b2.store.sweep();
    const done = b2.db._store.get('store_payments/STO-X-0123456789-Rabcdef12');
    assert.deepStrictEqual([done.open, done.returnedKobo, done.returnKobo, b2.calls.refunds.length, b2.calls.verified], [false, 500, 0, 0, ['storerefund_x_1']]);
    assert.strictEqual(await b2.store.onRefundEvent({ transaction_reference: 'STO-X-0123456789-Rabcdef12' }), true, 'Paystack\'s word about it is ours to hear');
    // the app asking after paying: only a name that belongs to THIS order is looked up
    const b3 = build({ 'store_buyers/amina': trader(), 'store_products/p1': product({ priceKobo: 5000000, stock: 5 }) }, { settings: CREDIT_ON,
      paystack: async (m, p) => (p.startsWith('/transaction/verify/') ? { ok: true, json: { data: { status: 'success', reference: decodeURIComponent(p.split('/').pop()), amount: 5000000, currency: 'NGN' } } } : { ok: true, json: { data: { authorization_url: 'u', access_code: 'a' } } }) });
    const id3 = (await onCredit(b3, [{ productId: 'p1', qty: 1 }])).body.orderId;
    const ref3 = (await b3.call('POST /api/store/orders/:id/repay', 'amina', {}, { params: { id: id3 } })).body.reference;
    assert.strictEqual((await b3.call('POST /api/store/orders/:id/verify', 'amina', { reference: 'STO-OTHER-0123456789-Rabcdef12' }, { params: { id: id3 } })).body.order.creditState, 'OWED');
    assert.strictEqual((await b3.call('POST /api/store/orders/:id/verify', 'amina', { reference: ref3 }, { params: { id: id3 } })).body.order.creditState, 'SETTLED');
  });

  it('STORE-19: the company and an order on credit - recording a payment by hand; cancelling one owed, one paid in the app, one paid by hand', async () => {
    const make = async () => {
      const b = build({ 'store_buyers/amina': trader(), 'store_products/p1': product({ priceKobo: 5000000, stock: 5 }) }, { settings: CREDIT_ON });
      return { b, id: (await onCredit(b, [{ productId: 'p1', qty: 2 }])).body.orderId };
    };
    const owed = (b) => b.db._store.get('store_buyers/amina').owedKobo;
    const pay = (b, r) => b.db._store.get('store_payments/' + r);
    const cancel = (b, id, note) => b.call('POST /api/admin/store/orders/:id/cancel', 'admin', { note }, { params: { id } });
    // by hand: how it came must be said; a part or all that is left; one entry sent twice is one payment
    let { b, id } = await make();
    const settle = (body) => b.call('POST /api/admin/store/orders/:id/settle', 'admin', Object.assign({ method: 'CASH' }, body), { params: { id } });
    assert.strictEqual((await settle({ note: '' })).status, 400);
    for (const amountKobo of [0, -1, 2.5, 10000001]) assert.strictEqual((await settle({ note: 'cash', amountKobo })).status, 400, String(amountKobo));
    assert.strictEqual((await settle({ note: 'cash at the shop', amountKobo: 3000000, key: 'aaaaaaaa' })).status, 200);
    assert.strictEqual((await settle({ note: 'cash at the shop', amountKobo: 3000000, key: 'aaaaaaaa' })).status, 200, 'the same entry again');
    assert.deepStrictEqual([b.order(id).creditState, b.order(id).creditPaidKobo, b.order(id).creditPayments.length, owed(b), pay(b, `HAND-${id}-aaaaaaaa`).byUid], ['OWED', 3000000, 1, 7000000, 'admin']);
    assert.strictEqual((await settle({ note: 'bank transfer, 10 Dec' })).status, 200, 'no amount: all that is left');
    assert.deepStrictEqual([b.order(id).creditState, b.order(id).creditSettledBy, b.order(id).creditPaidKobo, owed(b)], ['SETTLED', 'ADMIN', 10000000, 0]);
    assert.strictEqual((await settle({ note: 'again' })).status, 400);
    // ...and cancelled after that: Paystack has nothing to return - the company is told how much to return itself
    let c = await cancel(b, id, 'damaged goods');
    assert.deepStrictEqual([c.body.returnByHandKobo, c.body.returningKobo, b.order(id).status, b.order(id).creditState, b.stock('p1'), b.calls.refunds.length, owed(b)], [10000000, 0, 'CANCELLED', 'VOID', 5, 0, 0]);
    // cancelled while owed and nothing paid: back in stock, the debt taken off, nothing to return
    ({ b, id } = await make());
    c = await cancel(b, id, 'out of season');
    assert.deepStrictEqual([c.status, c.body.returnByHandKobo, c.body.returningKobo, b.order(id).status, b.order(id).creditState, b.stock('p1'), owed(b), b.calls.refunds.length], [200, 0, 0, 'CANCELLED', 'VOID', 5, 0, 0]);
    await b.store.onPaid({ reference: id + '-Rabcdef12', amount: 10000000, currency: 'NGN' });
    assert.deepStrictEqual([b.order(id).creditState, b.calls.refunds.length, b.calls.refunds[0].transaction, b.calls.refunds[0].amount, owed(b)], ['VOID', 1, id + '-Rabcdef12', 10000000, 0], 'a payment for a cancelled order is given back');
    // part paid in the app, part by hand, the rest owed - then cancelled: each goes back its own way
    const rows = {};
    // (the trader owes 20,000 naira on something else as well: that debt is not touched)
    b = build({ 'store_buyers/amina': trader({ owedKobo: 2000000 }), 'store_products/p1': product({ priceKobo: 5000000, stock: 5 }) }, { settings: CREDIT_ON, refundRows: rows });
    id = (await onCredit(b, [{ productId: 'p1', qty: 2 }])).body.orderId;
    const ref = id + '-Rabcdef12';
    await b.store.onPaid({ reference: ref, amount: 4000000, currency: 'NGN' });
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/settle', 'admin', { note: 'cash', method: 'CASH', amountKobo: 1000000, key: 'bbbbbbbb' }, { params: { id } })).status, 200);
    assert.strictEqual(owed(b), 7000000);
    c = await cancel(b, id, 'wrong item');
    assert.deepStrictEqual([c.body.returningKobo, c.body.returnByHandKobo, b.order(id).status, b.order(id).creditState, b.order(id).creditReturnedKobo, b.stock('p1'), owed(b)], [4000000, 1000000, 'CANCELLED', 'VOID', 5000000, 5, 2000000]);
    assert.deepStrictEqual([b.calls.refunds.length, b.calls.refunds[0].transaction, b.calls.refunds[0].amount, pay(b, ref).appliedKobo, pay(b, ref).returnKobo, pay(b, ref).open], [1, ref, 4000000, 0, 4000000, true]);
    assert.strictEqual(pay(b, `HAND-${id}-bbbbbbbb`).returnByHandKobo, 1000000);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/returns', 'admin')).body.returns.map((r) => [r.reference, r.returnKobo]), [[ref, 4000000]]);
    // Paystack's word about that refund arrives under the payment's name
    rows[pay(b, ref).refundRef] = 'processed';
    assert.strictEqual(await b.store.onRefundEvent({ transaction_reference: ref }), true);
    assert.deepStrictEqual([pay(b, ref).open, pay(b, ref).returnedKobo, b.calls.refunds.length], [false, 4000000, 1]);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/returns', 'admin')).body.returns, []);
    assert.strictEqual((await b.call('POST /api/admin/store/returns/:ref/retry', 'admin', {}, { params: { ref } })).status, 400, 'nothing waiting any more');
    assert.strictEqual((await b.call('POST /api/admin/store/returns/:ref/retry', 'admin', {}, { params: { ref: '../users/x' } })).status, 404);
    // a payment that overpaid, its excess still on its way back, and then the order is cancelled:
    // the rest of that payment waits its turn and is asked for as a refund of its own
    const rows2 = {};
    b = build({ 'store_buyers/amina': trader(), 'store_products/p1': product({ priceKobo: 5000000, stock: 5 }) }, { settings: CREDIT_ON, refundRows: rows2 });
    id = (await onCredit(b, [{ productId: 'p1', qty: 2 }])).body.orderId;
    const over = id + '-Rabcdef12';
    await b.store.onPaid({ reference: over, amount: 12000000, currency: 'NGN' });
    assert.deepStrictEqual([b.order(id).creditState, b.calls.refunds[0].amount], ['SETTLED', 2000000]);
    c = await cancel(b, id, 'recalled');
    assert.deepStrictEqual([c.body.returningKobo, pay(b, over).laterKobo, pay(b, over).returnKobo, b.calls.refunds.length], [10000000, 10000000, 2000000, 1]);
    rows2[pay(b, over).refundRef] = 'processed';
    await b.store._.returnPayment(over);
    assert.deepStrictEqual([b.calls.refunds.length, b.calls.refunds[1].transaction, b.calls.refunds[1].amount, pay(b, over).returnedKobo, pay(b, over).returnKobo, pay(b, over).laterKobo, pay(b, over).open], [2, over, 10000000, 2000000, 10000000, 0, true]);
    assert.notStrictEqual(b.calls.refunds[1].reference, b.calls.refunds[0].reference);
    // a payment counted on the order but not in hand (it arrived this instant): nothing is cancelled half-way
    const odd = build({ 'store_buyers/amina': trader({ owedKobo: 50 }), 'store_orders/STO-A-0123456789': { buyerId: 'amina', status: 'PAID', pay: 'CREDIT', creditState: 'OWED', totalKobo: 100, creditPaidKobo: 50, items: [] } }, { settings: CREDIT_ON });
    assert.strictEqual((await cancel(odd, 'STO-A-0123456789', 'recalled')).status, 409);
    assert.deepStrictEqual([odd.order('STO-A-0123456789').status, odd.db._store.get('store_buyers/amina').owedKobo], ['PAID', 50]);
    // an order paid for at checkout is cancelled as before: one refund, under the order's own name
    const plain = build({ 'store_products/p1': product({ priceKobo: 5000000, stock: 5 }) });
    const pid = await checkout(plain);
    await plain.store.onPaid(paid(pid, 10000000));
    c = await cancel(plain, pid, 'wrong item');
    assert.deepStrictEqual([plain.order(pid).status, plain.calls.refunds[0].transaction, plain.calls.refunds[0].amount, c.body.returningKobo], ['REFUND_PENDING', pid, 10000000, 0]);
    // the trader changes their mind: only while nothing is paid and the shop has not begun to prepare it
    ({ b, id } = await make());
    const mine = (b, id, uid = 'amina') => b.call('POST /api/store/orders/:id/cancel', uid, {}, { params: { id } });
    assert.strictEqual((await mine(b, id, 'musa')).status, 404);
    assert.strictEqual((await mine(b, id)).status, 200);
    assert.deepStrictEqual([b.order(id).status, b.order(id).creditState, b.stock('p1'), owed(b)], ['CANCELLED', 'VOID', 5, 0]);
    assert.strictEqual((await mine(b, id)).status, 400, 'once');
    assert.deepStrictEqual([b.stock('p1'), owed(b)], [5, 0]);
    ({ b, id } = await make());
    await b.store.onPaid({ reference: id + '-Rabcdef12', amount: 1000000, currency: 'NGN' });
    assert.strictEqual((await mine(b, id)).status, 400, 'not once something is paid on it');
    ({ b, id } = await make());
    await b.call('POST /api/admin/store/orders/:id/status', 'admin', { status: 'PROCESSING' }, { params: { id } });
    assert.strictEqual((await mine(b, id)).status, 400, 'not once it is being prepared');
    assert.deepStrictEqual([b.stock('p1'), owed(b)], [3, 10000000]);
    // an order on credit moves through the same steps as any other
    ({ b, id } = await make());
    for (const status of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/status', 'admin', { status }, { params: { id } })).status, 200);
    assert.deepStrictEqual([b.order(id).status, b.order(id).creditState, owed(b)], ['DELIVERED', 'OWED', 10000000], 'delivered, and still owed');
  });

  it('STORE-20: what is waiting for the company, as numbers - orders by state, what is owed and overdue, who is asking for credit, goods running out', async () => {
    const now = 1765000000000, DAY = 86400000;
    const o = (status, more) => Object.assign({ buyerId: 'amina', status, totalKobo: 1000000, createdAt: now - DAY }, more);
    const b = build({
      'store_orders/a': o('PAID'), 'store_orders/b': o('PAID'), 'store_orders/c': o('PROCESSING'), 'store_orders/d': o('SHIPPED'), 'store_orders/e': o('AWAITING_PAYMENT'), 'store_orders/f': o('CANCELLED'),
      // owed: 10,000 with 4,000 paid and its day passed; 10,000 with nothing paid and time left; one settled (not owed)
      'store_orders/g': o('DELIVERED', { pay: 'CREDIT', creditState: 'OWED', creditPaidKobo: 400000, creditDueAt: now - 1 }),
      'store_orders/h': o('PAID', { pay: 'CREDIT', creditState: 'OWED', creditDueAt: now + DAY }),
      'store_orders/i': o('DELIVERED', { pay: 'CREDIT', creditState: 'SETTLED', creditPaidKobo: 1000000 }),
      'store_buyers/x': trader({ creditState: 'REQUESTED' }), 'store_buyers/y': trader({ creditState: 'REQUESTED' }), 'store_buyers/z': trader(),
      'store_payments/STO-A-0123456789-Rabcdef12': { orderId: 'STO-A-0123456789', by: 'PAYSTACK', open: true, returnKobo: 5 }, 'store_payments/HAND-1': { by: 'ADMIN', open: false },
      'store_products/plenty': product({ stock: 500, minQty: 2 }), 'store_products/low': product({ stock: 5, minQty: 2 }), 'store_products/out': product({ stock: 1, minQty: 2 }), 'store_products/off': product({ stock: 0, active: false }),
    }, { now });
    const s = (await b.call('GET /api/admin/store/summary', 'admin')).body;
    assert.deepStrictEqual(s.orders, { PAID: 3, PROCESSING: 1, SHIPPED: 1, READY_FOR_PICKUP: 0, REFUND_PENDING: 0, AWAITING_PAYMENT: 1 });
    assert.deepStrictEqual(s.owed, { count: 2, kobo: 1600000, overdue: 1 }, 'what is LEFT to pay, not what was ordered');
    assert.deepStrictEqual([s.creditRequests, s.returns], [2, 1]);
    assert.deepStrictEqual(s.products, { onSale: 3, soldOut: 1, low: 1 }, 'goods taken off sale are not counted as running out');
    assert.deepStrictEqual(b.guards['GET /api/admin/store/summary'], ['adminLimit', 'adminAuth']);
  });

  it('STORE-21: the row of goods the Salog app shows - nothing until the company switches it on; then the newest twelve that can be bought now', async () => {
    const docs = { 'store_products/off': product({ title: 'Withdrawn', active: false, createdAt: 9999 }), 'store_products/out': product({ title: 'Sold out', stock: 0, createdAt: 9998 }),
      'store_products/short': product({ title: 'Fewer than its least', stock: 1, minQty: 2, createdAt: 9997 }) };
    for (let i = 0; i < 15; i++) docs[`store_products/p${String(i).padStart(2, '0')}`] = product({ title: 'Rice ' + i, createdAt: 1000 + i, unit: 'carton', unitSize: 24, minQty: 2 });
    const shelf = async (settings) => (await build(docs, { settings }).call('GET /api/store/shelf', 'amina')).body;
    assert.deepStrictEqual(await shelf(SETTINGS), { show: false, storeName: 'Salog Store', products: [] }, 'off unless switched on');
    const on = await shelf(Object.assign({}, SETTINGS, { salog: { showShelf: true } }));
    assert.deepStrictEqual([on.show, on.products.length, on.products[0].id, on.products[11].id], [true, 12, 'p14', 'p03']);
    assert.deepStrictEqual([on.products[0].unit, on.products[0].unitSize, on.products[0].minQty], ['carton', 24, 2]);
    assert.deepStrictEqual(await shelf(Object.assign({}, SETTINGS, { salog: { showShelf: true }, open: false })), { show: false, storeName: 'Salog Store', products: [] }, 'not while the shop takes no orders');
    assert.strictEqual((await build({ 'store_products/out': docs['store_products/out'] }, { settings: Object.assign({}, SETTINGS, { salog: { showShelf: true } }) }).call('GET /api/store/shelf', 'amina')).body.show, false, 'nothing to show: no row');
    const b = build();
    assert.deepStrictEqual(b.guards['GET /api/store/shelf'], ['readLimit', 'auth']);
    assert.strictEqual(b.store._.cleanSettings({ salog: { showShelf: 'yes' } }).salog.showShelf, false, 'only a plain true switches it on');
    // how the shop is reached: only what a phone number is made of is kept (these become tel: and wa.me links), and the app is told
    assert.deepStrictEqual(b.store._.cleanSettings({ contact: { phone: '+234 803-123 4567<script>', whatsapp: '+234 (803) 123 4567?text=x' } }).contact, { phone: '+2348031234567', whatsapp: '2348031234567' });
    assert.deepStrictEqual(b.store._.cleanSettings({}).contact, { phone: '', whatsapp: '' });
    const told = build({}, { settings: Object.assign({}, SETTINGS, { contact: { phone: '08031234567', whatsapp: '2348031234567' } }) });
    assert.deepStrictEqual((await told.call('GET /api/store/config', 'amina')).body.contact, { phone: '08031234567', whatsapp: '2348031234567' });
  });

  it('STORE-22: notices to a buyer\'s phone - where it is registered, what is sent when, in the phone\'s language; never in the way of the work', async () => {
    const TOKEN = 'phone-token-of-amina-0000001', TOKEN2 = 'phone-token-of-amina-0000002';
    const b = build({ 'store_products/p1': product({ stock: 9 }) }, { push: (t) => (t === TOKEN2 ? 'dead' : 'ok') });
    const tokens = () => [...b.db._store.keys()].filter((k) => k.startsWith('store_device_tokens/')).map((k) => b.db._store.get(k));
    // registering: a real-looking token only; the language is one of the two
    for (const token of [undefined, '', 'short', 'has a space in it, which no token does', 'x'.repeat(5000)]) assert.strictEqual((await b.call('POST /api/store/device', 'amina', { token, lang: 'ha' })).status, 400);
    assert.strictEqual(tokens().length, 0);
    assert.strictEqual((await b.call('POST /api/store/device', 'amina', { token: TOKEN, lang: 'ha' })).status, 200);
    assert.strictEqual((await b.call('POST /api/store/device', 'amina', { token: TOKEN, lang: 'ha' })).status, 200);
    assert.strictEqual((await b.call('POST /api/store/device', 'amina', { token: TOKEN2, lang: 'de' })).status, 200);
    assert.deepStrictEqual(tokens().map((t) => [t.uid, t.token, t.lang]).sort(), [['amina', TOKEN, 'ha'], ['amina', TOKEN2, 'en']], 'one record per phone; an unknown language is English');
    // paying: the buyer is told once, each phone in its own language - and a phone that is gone is forgotten
    const id = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(id, 5000000));
    await b.store.onPaid(paid(id, 5000000));
    assert.deepStrictEqual(b.calls.pushes.map((p) => [p.token, p.type, p.kind, p.title, p.order_id]).sort(), [[TOKEN, 'store', 'PAID', 'An karɓi biyanka', id], [TOKEN2, 'store', 'PAID', 'Payment received', id]], 'told again by Paystack, the buyer is not');
    assert.deepStrictEqual(tokens().map((t) => t.token), [TOKEN], 'the dead phone is gone');
    // each step the company takes
    b.calls.pushes.length = 0;
    for (const status of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status }, { params: { id } })).status, 200);
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: 'PROCESSING' }, { params: { id } })).status, 400);
    assert.deepStrictEqual(b.calls.pushes.map((p) => p.kind), ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED'], 'a step refused tells nobody');
    assert.ok(b.calls.pushes.every((p) => p.body && p.title && !/undefined|NaN|\[object/.test(p.title + p.body)));
    // another person's phone is never written to; signing out forgets one's own phone only
    assert.strictEqual((await b.call('POST /api/store/device', 'musa', { token: 'phone-token-of-musa-00000001', lang: 'en' })).status, 200);
    b.calls.pushes.length = 0;
    const id2 = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(id2, 5000000));
    assert.deepStrictEqual(b.calls.pushes.map((p) => p.token), [TOKEN]);
    await b.call('POST /api/store/device/forget', 'musa', { token: TOKEN });
    assert.strictEqual(tokens().length, 2, 'not someone else\'s');
    await b.call('POST /api/store/device/forget', 'amina', { token: TOKEN });
    assert.deepStrictEqual(tokens().map((t) => t.uid), ['musa']);
    // a notice service that throws, or says no, changes nothing about the order
    const broken = build({ 'store_products/p1': product() }, { push: () => { throw new Error('messaging is down'); } });
    await broken.call('POST /api/store/device', 'amina', { token: TOKEN, lang: 'en' });
    const id3 = await checkout(broken, [{ productId: 'p1', qty: 1 }]);
    assert.strictEqual(await broken.store.onPaid(paid(id3, 5000000)), true);
    assert.strictEqual(broken.order(id3).status, 'PAID');
    assert.strictEqual(broken.db._store.has('store_device_tokens/' + realCrypto.createHash('sha256').update(TOKEN).digest('hex').slice(0, 40)), true, 'a failure is not "this phone is gone"');
    // an account keeps its newest five phones
    const many = build({}, { push: () => 'ok' });
    for (let i = 0; i < 7; i++) { await many.call('POST /api/store/device', 'amina', { token: `phone-token-number-00000000${i}`, lang: 'en' }); many.tick(1000); }
    assert.deepStrictEqual([...many.db._store.keys()].filter((k) => k.startsWith('store_device_tokens/')).map((k) => many.db._store.get(k).token).sort(), [2, 3, 4, 5, 6].map((i) => `phone-token-number-00000000${i}`));
    // deleting the account takes its phones with it
    await many.store.accountErase('amina');
    assert.strictEqual([...many.db._store.keys()].filter((k) => k.startsWith('store_device_tokens/')).length, 0);
  });

  it('STORE-23: credit and notices - the company\'s answer, a payment counted, and one reminder before the day and one after', async () => {
    const TOKEN = 'phone-token-of-amina-0000001';
    const b = build({ 'store_buyers/amina': trader({ creditState: 'REQUESTED', creditLimitKobo: 0 }), 'store_products/p1': product({ priceKobo: 5000000, stock: 9 }) }, { settings: CREDIT_ON, push: () => 'ok' });
    await b.call('POST /api/store/device', 'amina', { token: TOKEN, lang: 'en' });
    const kinds = () => b.calls.pushes.map((p) => p.kind);
    assert.strictEqual((await b.call('POST /api/admin/store/buyers/:uid/credit', 'boss', { action: 'approve', limitKobo: 20000000, termDays: 14, note: 'ok' }, { params: { uid: 'amina' } })).status, 200);
    assert.deepStrictEqual([kinds(), b.calls.pushes[0].body], [['CREDIT_APPROVED'], 'You may owe up to ₦200,000, to be paid within 14 days.']);
    const id = (await onCredit(b, [{ productId: 'p1', qty: 2 }])).body.orderId;   // 100,000 naira, due in 14 days
    // a part paid in the app, and one recorded by hand: each told once
    const ref = (await b.call('POST /api/store/orders/:id/repay', 'amina', { amountKobo: 4000000 }, { params: { id } })).body.reference;
    await b.store.onPaid(paid(ref, 4000000)); await b.store.onPaid(paid(ref, 4000000));
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/settle', 'boss', { amountKobo: 1000000, note: 'cash at the shop', method: 'CASH', key: 'aaaaaaaa' }, { params: { id } })).status, 200);
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/settle', 'boss', { amountKobo: 1000000, note: 'cash at the shop', method: 'CASH', key: 'aaaaaaaa' }, { params: { id } })).status, 200);
    assert.deepStrictEqual(b.calls.pushes.slice(1).map((p) => [p.kind, p.body]), [['REPAID', 'We have received ₦40,000 towards your order.'], ['REPAID', 'We have received ₦10,000 towards your order.']]);
    // reminders: nothing while the day is far; once inside three days; once after it; never again
    b.calls.pushes.length = 0;
    await b.store.sweep(); b.tick(10 * 86400000); await b.store.sweep();
    assert.deepStrictEqual(kinds(), [], '4 days left');
    b.tick(1.5 * 86400000); await b.store.sweep(); await b.store.sweep();
    assert.deepStrictEqual(b.calls.pushes.map((p) => [p.kind, p.body, p.order_id]), [['DUE_SOON', '₦50,000 is due in 3 days.', id]]);
    b.tick(3 * 86400000); await b.store.sweep(); await b.store.sweep(); b.tick(86400000); await b.store.sweep();
    assert.deepStrictEqual(kinds(), ['DUE_SOON', 'OVERDUE']);
    assert.strictEqual(b.calls.pushes[1].body, '₦50,000 is past its date. Please pay now.');
    // an order paid off is not reminded about
    const c = build({ 'store_buyers/amina': trader(), 'store_products/p1': product({ priceKobo: 5000000, stock: 9 }) }, { settings: CREDIT_ON, push: () => 'ok' });
    await c.call('POST /api/store/device', 'amina', { token: TOKEN, lang: 'en' });
    const paidOff = (await onCredit(c, [{ productId: 'p1', qty: 1 }])).body.orderId;
    await c.call('POST /api/admin/store/orders/:id/settle', 'boss', { note: 'all of it, in cash', method: 'CASH', key: 'bbbbbbbb' }, { params: { id: paidOff } });
    c.calls.pushes.length = 0; c.tick(30 * 86400000); await c.store.sweep();
    assert.deepStrictEqual(c.calls.pushes, []);
    // the company putting credit on hold, and refusing a request
    await c.call('POST /api/admin/store/buyers/:uid/credit', 'boss', { action: 'suspend', note: 'late' }, { params: { uid: 'amina' } });
    assert.deepStrictEqual(c.calls.pushes.map((p) => p.kind), ['CREDIT_SUSPENDED']);
  });

  it('STORE-24: the app\'s other language - what the shop says to a buyer reading Hausa is said in Hausa; every such sentence has one', async () => {
    const b = build({ 'store_products/p1': product({ stock: 1 }) });
    const ha = { lang: 'ha' };
    const en = await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP }, BUYER, { name: '' }));
    const inHa = await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP }, BUYER, { name: '' }), ha);
    assert.deepStrictEqual([en.status, en.body.message, inHa.status, inHa.body.message, inHa.body.error], [400, 'Write your name', 400, 'Rubuta sunanka', 'Rubuta sunanka']);
    // a basket that cannot be bought: the list of what is wrong, and the refusal built from it
    const q = await b.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p1', qty: 3 }, { productId: 'gone', qty: 1 }], delivery: PICKUP }, ha);
    assert.deepStrictEqual(q.body.problems, ['Saura 1 kawai na "Phone".', 'Wani kaya a kwandonka ba a sayar da shi yanzu. Cire shi don ci gaba.']);
    const refused = await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 3 }], delivery: PICKUP }, BUYER), ha);
    assert.deepStrictEqual([refused.status, refused.body.message, refused.body.quote.problems], [400, 'Saura 1 kawai na "Phone".', ['Saura 1 kawai na "Phone".']]);
    const changed = await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, expectTotalKobo: 1 }, BUYER), ha);
    assert.deepStrictEqual([changed.status, changed.body.message, changed.body.quote.totalKobo], [409, 'Farashin ya canza. Duba sabon jimillar.', 5000000], 'the figures are untouched');
    assert.strictEqual((await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: 'STO-NOPE' }, lang: 'ha' })).body.message, 'Ba a sami odar ba');
    assert.strictEqual((await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: 'STO-NOPE' }, lang: 'de' })).body.message, 'Order not found', 'any other language is answered in English');
    assert.strictEqual((await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: 'STO-NOPE' }, lang: 'fr' })).body.message, 'Commande introuvable', 'French, Arabic, Yoruba and Igbo too (STORE-105)');
    // the company's own note when the shop is shut is the company's words: sent as written
    const shut = build({}, { settings: Object.assign({}, SETTINGS, { open: false, closedNote: 'Back on Monday' }) });
    assert.strictEqual((await shut.call('POST /api/store/checkout', 'amina', Object.assign({ items: [], delivery: PICKUP }, BUYER), ha)).body.message, 'Shagon ba ya karɓar oda a yanzu. Back on Monday');
    // EVERY sentence the shop can say to a buyer has a Hausa one. Read from store.js itself: the part
    // of the file before the admin routes, each sentence given to fail() or to a basket's problems.
    const talk = require('../../storeTalk');
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'store.js'), 'utf8');
    const part = (from, to) => { const a = src.indexOf(from), z = src.indexOf(to, a); assert.ok(a > 0 && z > a, from); return src.slice(a, z); };
    // pricing a basket; why an account cannot be deleted; and every route for buyers (not the company's own pages, which are in English)
    const buyers = part('async function priceBasket', '// The name a refund is asked for under') + part('async function accountBlock', 'async function accountErase') + part('// ---- for buyers', '// ---- for the company')
      + (() => { const c = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'storeCare.js'), 'utf8'), a = c.indexOf('// ---- care: for buyers'), z = c.indexOf('// ---- care: for the company'); assert.ok(a > 0 && z > a + 3000, 'the buyers\' part of storeCare.js'); return c.slice(a, z); })();
    assert.ok(buyers.length > 10000 && buyers.length < src.length);
    const said = [];
    for (const m of buyers.matchAll(/(?:fail\(res, \d+, |problems\.(?:push|unshift)\((?:[^'`\n]*?\? )?|return |message: |: )(['`])((?:(?!\1)[^\\\n]|\\.)+)\1/g)) {
      const s = m[2];
      if (!/^[A-Z"]/.test(s) || !/ /.test(s) || /^(Payment received|Not paid in time|Account deleted|Your money|Cancelled by|We are preparing|Order made|Order accepted on credit)/.test(s)) continue;   // sentences only; not the words of an order's history, which are kept as written
      said.push(s.replace(/\$\{naira\([^}]*\)\}/g, '₦5,000').replace(/\$\{clip\(p\.title, 60\)\}/g, 'Rice').replace(/\$\{Math\.floor\([^}]*\)\}/g, '700').replace(/\$\{(MAX_LINES|stock|least)\}/g, '7').replace(/\$\{state\}/g, 'Kano'));
    }
    assert.ok(said.length >= 30, `found ${said.length} sentences`);
    const missing = [...new Set(said)].filter((s) => !talk.known(s) && !/\$\{/.test(s));
    assert.deepStrictEqual(missing, [], 'sentences said to a buyer that have no Hausa in storeTalk.js');
    assert.deepStrictEqual([...new Set(said)].filter((s) => /\$\{/.test(s)), [], 'a sentence with something in it this test does not know how to fill');
    // and a sentence carries what was in it, unchanged
    assert.strictEqual(talk.hausa('Only ₦5,000 is left to pay on this order'), '₦5,000 kawai ya rage a biya a wannan odar');
    assert.strictEqual(talk.hausa('"$1 & <b>" is sold out.'), '"$1 & <b>" ya ƙare.');
    assert.strictEqual(talk.hausa('A sentence nobody wrote Hausa for'), 'A sentence nobody wrote Hausa for');
    for (const kind of Object.keys(talk.NOTICES)) for (const lang of ['en', 'ha']) {
      const n = talk.notice(kind, lang, { amount: '₦5,000', days: 3 });
      assert.ok(n.title.length > 3 && n.body.length > 10 && !/undefined/.test(n.body), kind + lang);
    }
    assert.strictEqual(talk.notice('NO_SUCH', 'en', {}), null);
  });

  it('STORE-25: settings the company can change - the least part payment, delivery by weight, the oldest app still allowed', async () => {
    const clean = build().store._.cleanSettings;
    assert.deepStrictEqual([clean({}).credit.minPartKobo, clean({}).company.perKgKobo, clean({}).company.includedKg, clean({}).app.minVersion], [100000, 0, 0, 0], 'as it was before, until set');
    for (const bad of [-1, 1.5, 'x', 9999, 100000001, null]) assert.strictEqual(clean({ credit: { minPartKobo: bad } }).credit.minPartKobo, 100000, String(bad));
    for (const bad of [-1, 1.5, 'x', 100000001]) assert.deepStrictEqual([clean({ app: { minVersion: bad } }).app.minVersion, clean({ company: { perKgKobo: bad } }).company.perKgKobo], [0, 0], String(bad));
    // the least part payment
    const b = build({ 'store_buyers/amina': trader(), 'store_products/p1': product({ priceKobo: 5000000, stock: 5 }) }, { settings: Object.assign({}, CREDIT_ON, { credit: { enabled: true, minPartKobo: 500000 } }) });
    const id = (await onCredit(b, [{ productId: 'p1', qty: 1 }])).body.orderId;
    const low = await b.call('POST /api/store/orders/:id/repay', 'amina', { amountKobo: 499999 }, { params: { id } });
    assert.deepStrictEqual([low.status, low.body.message], [400, 'Pay at least ₦5,000 at a time, or all that is left']);
    assert.strictEqual((await b.call('POST /api/store/orders/:id/repay', 'amina', { amountKobo: 500000 }, { params: { id } })).status, 200);
    assert.strictEqual((await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id } })).body.order.minPartKobo, 500000, 'the app is told the same figure');
    // delivery by weight: the state's fee covers 10 kg; each kilo, or part of one, above it costs 200 naira
    const heavy = Object.assign({}, SETTINGS, { company: Object.assign({}, SETTINGS.company, { includedKg: 10, perKgKobo: 20000 }) });
    const w = build({ 'store_products/rice': product({ title: 'Rice', weightKg: 5, stock: 100 }) }, { settings: heavy });
    const fee = async (qty) => (await w.call('POST /api/store/quote', 'amina', { items: [{ productId: 'rice', qty }], delivery: { method: 'COMPANY', state: 'Kano', city: 'Kano', address: '5 Market Road' } })).body.deliveryKobo;
    assert.deepStrictEqual([await fee(1), await fee(2), await fee(3), await fee(10)], [150000, 150000, 150000 + 5 * 20000, 150000 + 40 * 20000]);
    const frac = build({ 'store_products/tea': product({ title: 'Tea', weightKg: 0.3, stock: 100 }) }, { settings: Object.assign({}, heavy, { company: Object.assign({}, heavy.company, { includedKg: 1 }) }) });
    const teaFee = async (qty) => (await frac.call('POST /api/store/quote', 'amina', { items: [{ productId: 'tea', qty }], delivery: { method: 'COMPANY', state: 'Kano', city: 'Kano', address: '5 Market Road' } })).body.deliveryKobo;
    assert.deepStrictEqual([await teaFee(3), await teaFee(4), await teaFee(10)], [150000, 150000 + 20000, 150000 + 2 * 20000], '0.9 kg, 1.2 kg, 3 kg');
    assert.strictEqual(await (async () => (await build({ 'store_products/rice': product({ weightKg: 50, stock: 100 }) }).call('POST /api/store/quote', 'amina', { items: [{ productId: 'rice', qty: 9 }], delivery: { method: 'COMPANY', state: 'Kano', city: 'Kano', address: '5 Market Road' } })).body.deliveryKobo)(), 150000, 'not set: one fee whatever the weight');
    // the order is charged what the quote said
    const made = await w.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'rice', qty: 3 }], delivery: { method: 'COMPANY', state: 'Kano', city: 'Kano', address: '5 Market Road' } }, BUYER));
    assert.deepStrictEqual([made.status, w.order(made.body.orderId).deliveryKobo, w.calls.paystack[0].body.amount], [200, 250000, 3 * 5000000 + 250000]);
    // the oldest app allowed: the app is told the number
    const v = build({}, { settings: Object.assign({}, SETTINGS, { app: { minVersion: 412 } }) });
    assert.strictEqual((await v.call('GET /api/store/config', 'amina')).body.minVersion, 412);
    assert.strictEqual((await build().call('GET /api/store/config', 'amina')).body.minVersion, 0);
  });

  it('STORE-26: the end of an order\'s path - back to the app after paying, the company told, the buyer says "received"', async () => {
    // Paystack is told where to send the buyer afterwards: this server's page, for the right app and language
    const b = build({ 'store_products/p1': product({ stock: 9 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON, push: () => 'ok' });
    await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP }, BUYER));
    await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, from: 'salog' }, BUYER), { lang: 'ha' });
    await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, from: 'https://evil.example' }, BUYER), { lang: 'x&y=1' });
    assert.deepStrictEqual(b.calls.paystack.map((c) => c.body.callback_url), ['https://api.salogapp.com/store/paid?app=store&lang=en', 'https://api.salogapp.com/store/paid?app=salog&lang=ha', 'https://api.salogapp.com/store/paid?app=store&lang=en'],
      'nothing the app sends is copied into the address');
    // the page: a button that opens the Salog Store app at the order - and nothing from the address but an order's name of exactly the right shape
    const page = b.store._.paidPage;
    assert.match(page({ app: 'store', lang: 'en', reference: 'STO-MIZ3K9QA-0A1B2C3D4E' }), /<a class="b" href="salogstore:\/\/order\/STO-MIZ3K9QA-0A1B2C3D4E">Open Salog Store<\/a>/);
    assert.match(page({ app: 'store', lang: 'ha', trxref: 'STO-MIZ3K9QA-0A1B2C3D4E-Rabcdef12' }), /href="salogstore:\/\/order\/STO-MIZ3K9QA-0A1B2C3D4E">Buɗe Salog Store</, 'a part-payment leads to its order');
    assert.ok(!/salogstore:/.test(page({ app: 'salog', lang: 'en', reference: 'STO-MIZ3K9QA-0A1B2C3D4E' })) && /Go back to Salog</.test(page({ app: 'salog', reference: 'STO-MIZ3K9QA-0A1B2C3D4E' })), 'inside Salog there is no such link: the person goes back to Salog');
    for (const bad of ['"><script>alert(1)</script>', 'STO-MIZ3K9QA-0A1B2C3D4E"><b>', 'javascript:alert(1)', ['STO-MIZ3K9QA-0A1B2C3D4E'], { a: 1 }, 'ORD-1', '']) {
      for (const q of [{ reference: bad }, { trxref: bad }, { app: bad, lang: bad, reference: bad }]) {
        const html = page(Object.assign({ app: 'store' }, q));
        assert.ok(!/<script|<b>|javascript:|salogstore:|alert/.test(html), JSON.stringify(q));
      }
    }
    assert.ok(page(undefined).length > 200 && page({}).includes('Go back to Salog Store'));
    // the company is told of an order to prepare - once it is paid, not when it is merely made - and only admins who asked are
    await b.call('POST /api/store/device', 'boss', { token: 'phone-token-of-the-boss-0001', lang: 'en' });
    await b.call('POST /api/store/device', 'amina', { token: 'phone-token-of-amina-0000001', lang: 'en' });
    assert.deepStrictEqual([(await b.call('GET /api/store/me', 'boss')).body.admin, (await b.call('GET /api/store/me', 'boss')).body.alerts, (await b.call('GET /api/store/me', 'amina')).body.admin], [true, false, false]);
    const id = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    assert.deepStrictEqual(b.calls.pushes, [], 'an order nobody has paid for is not news');
    await b.store.onPaid(paid(id, 5000000));
    assert.deepStrictEqual(b.calls.pushes.map((p) => p.kind), ['PAID'], 'nobody at the company has asked to be told');
    assert.strictEqual((await b.call('POST /api/admin/store/alerts', 'boss', { on: true })).status, 200);
    assert.strictEqual((await b.call('GET /api/store/me', 'boss')).body.alerts, true);
    b.calls.pushes.length = 0;
    const id2 = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    await b.store.onPaid(paid(id2, 10000000)); await b.store.onPaid(paid(id2, 10000000));
    assert.deepStrictEqual(b.calls.pushes.map((p) => [p.token, p.kind, p.title, p.body, p.order_id]).sort(), [
      ['phone-token-of-amina-0000001', 'PAID', 'Payment received', 'We have your payment. We will start preparing your order.', id2],
      ['phone-token-of-the-boss-0001', 'NEW_ORDER', 'New order, paid', '₦100,000 from Bello Stores. Open the admin page to prepare it.', ''],
    ], 'once, however often Paystack says so; the company\'s notice opens no order (it is the buyer\'s)');
    b.calls.pushes.length = 0;
    await onCredit(b, [{ productId: 'p1', qty: 1 }]);
    assert.deepStrictEqual(b.calls.pushes.map((p) => [p.kind, p.title]), [['NEW_ORDER', 'New order on credit']]);
    assert.strictEqual((await b.call('POST /api/admin/store/alerts', 'boss', { on: false })).status, 200);
    assert.strictEqual(b.db._store.has('store_alerts/boss'), false);
    // "I have received it": only the buyer, only once it has been sent or is ready, and it closes the order
    const got = (uid, oid) => b.call('POST /api/store/orders/:id/received', uid, {}, { params: { id: oid } });
    assert.deepStrictEqual([(await got('amina', id)).status, (await got('amina', id)).body.message, b.order(id).status], [400, 'This order has not been sent yet', 'PAID']);
    await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: 'PROCESSING' }, { params: { id } });
    assert.strictEqual((await got('amina', id)).status, 400);
    await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: 'READY_FOR_PICKUP' }, { params: { id } });
    assert.deepStrictEqual([(await got('musa', id)).status, b.order(id).status], [404, 'READY_FOR_PICKUP'], 'not someone else\'s order');
    const done = await got('amina', id);
    assert.deepStrictEqual([done.status, done.body.order.status, b.order(id).status, b.order(id).timeline.slice(-1)[0].text], [200, 'DELIVERED', 'DELIVERED', 'Received: confirmed by the buyer']);
    assert.strictEqual((await got('amina', id)).status, 200, 'said twice');
    assert.strictEqual(b.order(id).timeline.filter((t) => t.status === 'DELIVERED').length, 1);
    // an order waiting for payment, or cancelled, cannot be "received"
    const unpaid = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    assert.deepStrictEqual([(await got('amina', unpaid)).status, b.order(unpaid).status], [400, 'AWAITING_PAYMENT']);
  });

  it('STORE-27: the buyer changes their mind after paying - before anyone has begun: goods back on the shelf, money back the way it came', async () => {
    const b = build({ 'store_products/p1': product({ stock: 5 }) });
    const stock = () => b.db._store.get('store_products/p1').stock;
    const cancel = (uid, id) => b.call('POST /api/store/orders/:id/cancel', uid, {}, { params: { id } });
    const id = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    await b.store.onPaid(paid(id, 10000000));
    assert.deepStrictEqual([b.order(id).status, stock()], ['PAID', 3]);
    assert.deepStrictEqual([(await cancel('musa', id)).status, b.order(id).status], [404, 'PAID'], 'not someone else\'s order');
    const done = await cancel('amina', id);
    assert.deepStrictEqual([done.status, done.body.refunding, b.order(id).status, b.order(id).refund.reason, b.order(id).stockTaken, stock()], [200, true, 'REFUND_PENDING', 'cancelled_by_buyer', false, 5]);
    assert.deepStrictEqual(b.calls.refunds.map((r) => [r.transaction, r.amount]), [[id, 10000000]], 'the whole payment, asked for at once');
    // twice: nothing more is put back, nothing more is asked for
    assert.strictEqual((await cancel('amina', id)).status, 400);
    assert.deepStrictEqual([stock(), b.calls.refunds.length], [5, 1]);
    // once the company has begun on it, the buyer has to ask
    const begun = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(begun, 5000000));
    await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: 'PROCESSING' }, { params: { id: begun } });
    const no = await cancel('amina', begun);
    assert.deepStrictEqual([no.status, no.body.message, b.order(begun).status, stock(), b.calls.refunds.length], [400, 'This order can no longer be cancelled here. Contact us for help.', 'PROCESSING', 4, 1]);
    // Paystack unreachable when the buyer cancels: the order is still cancelled, and the sweep asks for the money
    const down = build({ 'store_products/p1': product({ stock: 5 }) }, { refund: () => { throw new Error('paystack is down'); } });
    const later = await checkout(down, [{ productId: 'p1', qty: 1 }]);
    await down.store.onPaid(paid(later, 5000000));
    assert.deepStrictEqual([(await down.call('POST /api/store/orders/:id/cancel', 'amina', {}, { params: { id: later } })).status, down.order(later).status, down.db._store.get('store_products/p1').stock], [200, 'REFUND_PENDING', 5]);
  });

  it('STORE-28: the company finds an order and reads what was sold - search by name or phone, and the report for a period', async () => {
    const b = build({ 'store_products/p1': product({ stock: 50 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    const first = await checkout(b, [{ productId: 'p1', qty: 1 }]);            // paid
    await b.store.onPaid(paid(first, 5000000));
    b.tick(86400000);
    const second = await checkout(b, [{ productId: 'p1', qty: 2 }]);           // made, never paid
    const third = (await onCredit(b, [{ productId: 'p1', qty: 3 }])).body.orderId;   // on credit, 40,000 of 150,000 paid
    const ref = (await b.call('POST /api/store/orders/:id/repay', 'amina', { amountKobo: 4000000 }, { params: { id: third } })).body.reference;
    await b.store.onPaid(paid(ref, 4000000));
    const fourth = await checkout(b, [{ productId: 'p1', qty: 1 }]);           // paid, then cancelled by the company
    await b.store.onPaid(paid(fourth, 5000000));
    await b.call('POST /api/admin/store/orders/:id/cancel', 'boss', { note: 'Out of stock after all' }, { params: { id: fourth } });
    // search
    const find = async (q) => (await b.call('GET /api/admin/store/orders', 'boss', {}, { query: { q } })).body.orders.map((o) => o.id).sort();
    assert.deepStrictEqual(await find(first), [first]);
    assert.deepStrictEqual(await find(' ' + first.toLowerCase() + ' '), [first], 'however it is typed');
    const all = [first, second, third, fourth].sort();
    assert.strictEqual(b.order(first).buyerPhone, '08031234567');
    for (const typed of ['08031234567', '2348031234567', '+234 803 123 4567', '0803-123-4567']) assert.deepStrictEqual(await find(typed), all, typed);
    for (const nothing of ['STO-NOPE-0000000000', '08039999999', 'amina', '12', "'; drop"]) assert.deepStrictEqual(await find(nothing), [], nothing);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/orders', 'boss', {}, { query: { q: '', status: 'PAID' } })).body.orders.map((o) => o.id).sort(), [first, third].sort(), 'no search: the list of a state, as before (paid, and accepted on credit)');
    // the report: what was SOLD is what was paid for or accepted on credit and not cancelled
    const start = b.order(first).createdAt, end = b.order(fourth).createdAt + 1;
    const r = (await b.call('GET /api/admin/store/report', 'boss', {}, { query: { from: String(start), to: String(end) } })).body;
    assert.deepStrictEqual(r.totals, { orders: 2, soldKobo: 5000000 + 15000000, goodsKobo: 20000000, deliveryKobo: 0, paidNowKobo: 5000000, onCreditKobo: 15000000, creditPaidKobo: 4000000, creditOwedKobo: 11000000, cancelled: 0, refundedKobo: 5000000, unpaid: 1 });
    const row = (oid) => r.rows.find((x) => x.id === oid);
    assert.deepStrictEqual([r.more, r.rows.map((x) => x.id).sort(), r.rows[0].id, row(first).items, row(third).pay, row(third).creditOwedKobo, row(second).status], [false, all, first, '1 x Phone', 'CREDIT', 11000000, 'AWAITING_PAYMENT']);
    // only the days asked for
    const dayOne = (await b.call('GET /api/admin/store/report', 'boss', {}, { query: { from: String(start), to: String(start + 3600000) } })).body;
    assert.deepStrictEqual([dayOne.rows.map((x) => x.id), dayOne.totals.soldKobo], [[first], 5000000]);
    for (const bad of [{}, { from: 'x', to: 'y' }, { from: String(end), to: String(start) }, { from: '1', to: String(500 * 86400000) }]) assert.strictEqual((await b.call('GET /api/admin/store/report', 'boss', {}, { query: bad })).status, 400, JSON.stringify(bad));
  });

  it('STORE-29: invoices and receipts - one unbroken run of numbers, given once and kept; the document drawn from the order as it stands', async () => {
    const letterhead = { legalName: 'Salog Technologies and Commerce Limited', address: '24 Wambai Road, Kano', taxId: '12345678-0001', footer: 'Thank you for your order.' };
    const b = build({ 'store_products/p1': product({ stock: 50 }), 'store_buyers/amina': trader() }, { settings: Object.assign({}, CREDIT_ON, { invoice: letterhead, contact: { phone: '08030000000', whatsapp: '' } }) });
    const inv = async (id, uid = 'amina') => b.call('GET /api/store/orders/:id/invoice', uid, {}, { params: { id } });
    // not sold: no invoice, and no number is used up
    const unpaid = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    assert.deepStrictEqual([(await inv(unpaid)).status, (await inv(unpaid)).body.message, b.db._store.has('store_counters/documents')], [400, 'There is no invoice for an order that has not been paid for', false]);
    // paid at once: an invoice and one receipt, numbered when the payment is counted - and once, however often Paystack says so
    const first = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    await b.store.onPaid(paid(first, 10000000)); await b.store.onPaid(paid(first, 10000000));
    assert.deepStrictEqual([b.order(first).invoiceNo, b.order(first).receiptNo, b.db._store.get('store_counters/documents').invoice, b.db._store.get('store_counters/documents').receipt], ['INV-000001', 'RCT-000001', 1, 1]);
    const one = (await inv(first)).body.invoice;
    assert.deepStrictEqual([one.number, one.status, one.onCredit, one.totalKobo, one.paidKobo, one.balanceKobo, one.dueAt, one.receipts.map((r) => [r.number, r.amountKobo, r.by])],
      ['INV-000001', 'PAID', false, 10000000, 10000000, 0, 0, [['RCT-000001', 10000000, 'PAYSTACK']]]);
    assert.deepStrictEqual([[one.seller.name, one.seller.legalName, one.seller.address, one.seller.taxId, one.seller.phone], one.buyer.shopName, one.buyer.phone, one.lines, one.footer], [['Salog Store', letterhead.legalName, letterhead.address, letterhead.taxId, '08030000000'],
      'Bello Stores', '08031234567', [{ title: 'Phone', qty: 2, unit: 'piece', unitPriceKobo: 5000000, lineKobo: 10000000 }], letterhead.footer]);
    assert.strictEqual((await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: first } })).body.order.invoiceNo, 'INV-000001');
    assert.strictEqual((await inv(first, 'musa')).status, 404, 'an invoice is its buyer\'s alone');
    assert.strictEqual((await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id: first } })).body.invoice.number, 'INV-000001', 'the company prints the same document');
    // on credit: the invoice at once, unpaid and with its date to pay by; a receipt for each part as it is counted
    const second = (await onCredit(b, [{ productId: 'p1', qty: 3 }])).body.orderId;
    let two = (await inv(second)).body.invoice;
    assert.deepStrictEqual([two.number, two.status, two.onCredit, two.balanceKobo, two.dueAt > 0, two.receipts], ['INV-000002', 'UNPAID', true, 15000000, true, []]);
    const ref = (await b.call('POST /api/store/orders/:id/repay', 'amina', { amountKobo: 4000000 }, { params: { id: second } })).body.reference;
    await b.store.onPaid(paid(ref, 4000000)); await b.store.onPaid(paid(ref, 4000000));
    await b.call('POST /api/admin/store/orders/:id/settle', 'boss', { amountKobo: 1000000, note: 'cash at the shop', method: 'CASH', key: 'cccccccc' }, { params: { id: second } });
    two = (await inv(second)).body.invoice;
    assert.deepStrictEqual([two.status, two.paidKobo, two.balanceKobo, two.receipts.map((r) => [r.number, r.amountKobo, r.by])], ['PART_PAID', 5000000, 10000000, [['RCT-000002', 4000000, 'PAYSTACK'], ['RCT-000003', 1000000, 'HAND']]]);
    await b.call('POST /api/admin/store/orders/:id/settle', 'boss', { note: 'the rest, by transfer', method: 'TRANSFER', reference: 'GTB-778812', key: 'dddddddd' }, { params: { id: second } });
    two = (await inv(second)).body.invoice;
    assert.deepStrictEqual([two.status, two.balanceKobo, two.dueAt, two.receipts.map((r) => r.number)], ['PAID', 0, 0, ['RCT-000002', 'RCT-000003', 'RCT-000004']]);
    // how each came is on its receipt: in the app; in cash; by a transfer, with the bank's reference
    assert.deepStrictEqual(two.receipts.map((r) => [r.by, r.method, r.reference]), [['PAYSTACK', 'PAYSTACK', ''], ['HAND', 'CASH', ''], ['HAND', 'TRANSFER', 'GTB-778812']]);
    // asking again, by anyone, gives no new number
    await inv(first); await inv(second); await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id: second } });
    assert.deepStrictEqual([b.db._store.get('store_counters/documents').invoice, b.db._store.get('store_counters/documents').receipt], [2, 4]);
    // cancelled after it was sold: the invoice keeps its number and says so; nothing is owed on it
    await b.call('POST /api/store/orders/:id/cancel', 'amina', {}, { params: { id: first } });
    const undone = (await inv(first)).body.invoice;
    assert.deepStrictEqual([undone.number, undone.status, undone.paidKobo, undone.balanceKobo, undone.receipts.length], ['INV-000001', 'CANCELLED', 0, 0, 1]);
    // an order sold before invoices had numbers gets one the first time its invoice is asked for
    const old = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    Object.assign(b.db._store.get(`store_orders/${old}`), { status: 'DELIVERED', paidAt: 5, paidKobo: 5000000 });
    assert.deepStrictEqual([(await inv(old)).body.invoice.number, (await inv(old)).body.invoice.receipts[0].number], ['INV-000003', 'RCT-000005']);
    // a payment that arrives for an order that had run out of time goes straight back: never sold, never invoiced
    const late = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    b.tick(3 * 86400000); await b.store.sweep();
    await b.store.onPaid(paid(late, 5000000));
    assert.deepStrictEqual([b.order(late).status, b.order(late).invoiceNo, (await inv(late)).status, b.db._store.get('store_counters/documents').invoice], ['REFUND_PENDING', undefined, 400, 3]);
    // numbering that fails does not stop the money being counted
    const shaky = build({ 'store_products/p1': product() });
    const sid = await checkout(shaky, [{ productId: 'p1', qty: 1 }]);
    const real = shaky.db.doc.bind(shaky.db);
    shaky.db.doc = (path) => { if (path === 'store_counters/documents') throw new Error('counter unreachable'); return real(path); };
    assert.strictEqual(await shaky.store.onPaid(paid(sid, 5000000)), true);
    assert.deepStrictEqual([shaky.order(sid).status, shaky.order(sid).invoiceNo], ['PAID', undefined]);
    shaky.db.doc = real;
    assert.strictEqual((await shaky.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: sid } })).body.invoice.number, 'INV-000001', '...and it is numbered the next time it is asked for');
    // the statement of a trader's account: each invoice and payment in order, and what was owed after each
    const st = (await b.call('GET /api/store/statement', 'amina')).body.statement;
    assert.deepStrictEqual(st.rows.map((r) => [r.kind, r.number, r.amountKobo, r.balanceKobo]), [['INVOICE', 'INV-000002', 15000000, 15000000], ['PAYMENT', 'RCT-000002', 4000000, 11000000], ['PAYMENT', 'RCT-000003', 1000000, 10000000], ['PAYMENT', 'RCT-000004', 10000000, 0]]);
    assert.deepStrictEqual([st.owedKobo, st.buyer.shopName, st.seller.legalName, (await b.call('GET /api/store/statement', 'musa')).body.statement.rows], [0, 'Bello Stores', letterhead.legalName, []]);
    // the letterhead is the company's to set, and is cut to a sensible length
    const clean = b.store._.cleanSettings;
    assert.deepStrictEqual([clean({}).invoice, clean({}).profile], [{ legalName: '', address: '', taxId: '', footer: '', payInstructions: '', returnPolicy: '', rollMm: 80, printAs: 'PAGE' }, { rcNo: '', businessAddress: '', state: '', country: '', email: '', website: '', logo: '', seal: '', officer: '' }]);
    assert.strictEqual(clean({ invoice: { legalName: 'x'.repeat(500) } }).invoice.legalName.length, 120);
  });

  it('STORE-14: the admin page: its script is sound, it writes text and never HTML, and every address it calls is a route of the shop', () => {
    const fs = require('fs'), path = require('path'), vm = require('vm');
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'store-admin.html'), 'utf8');
    const script = html.slice(html.lastIndexOf('<script>') + 8, html.lastIndexOf('</script>'));
    assert.ok(script.length > 5000);
    assert.doesNotThrow(() => new vm.Script(script), 'the page script parses');
    // 10 December 2026: no picture could be added to a product. The page opened the chosen photo
    // through a "blob:" address, and the page's own rules (img-src, below) refuse blob: - so every
    // photo "could not be read". It must not come back, from either side: the page opens no blob:
    // address, and the rules it is served under are the ones it was checked against.
    assert.ok(!html.includes('createObjectURL'), 'a chosen picture is not opened through a blob: address');
    const served = fs.readFileSync(path.join(__dirname, '..', '..', 'index.js'), 'utf8');
    assert.match(served, /let imgSrc = "'self' data:";/, 'pictures: this server, data:, and (added below it) the photo store - nothing else');
    assert.ok(!/img-src[^;"]*blob:/.test(served));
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

  it('STORE-30: the company\'s profile - saved a section at a time without touching the rest; what is wrong is said and nothing saved; on its papers and nowhere public', async () => {
    const b = build({ 'store_products/p1': product({ stock: 50 }), 'store_buyers/amina': trader() }, { settings: Object.assign({}, CREDIT_ON, { contact: { phone: '08030000000', whatsapp: '2348030000000' } }) });
    const put = (settings, uid = 'boss') => b.call('PUT /api/admin/store/settings', uid, { settings });
    const saved = () => b.db._store.get('store_settings/main');
    const profile = { rcNo: 'RC 1234567', businessAddress: '3 Market Road, Kano', state: 'Kano', country: 'Nigeria', email: 'accounts@example.com', website: 'https://example.com', logo: 'https://pub-x.r2.dev/store/logo-1.png', seal: 'https://pub-x.r2.dev/store/seal-1.png', officer: 'A. Bello' };
    const invoice = { legalName: 'Example Trading Limited', address: '24 Wambai Road, Kano', taxId: '12345678-0001', footer: 'Thank you.', payInstructions: 'Pay into Example Bank 0123456789.', returnPolicy: 'Goods may be returned within 7 days.', rollMm: 58, printAs: 'ROLL' };
    // ONLY the two sections sent change: delivery, pickup, credit and contact are as they were
    assert.strictEqual((await put({ profile, invoice })).status, 200);
    assert.deepStrictEqual([saved().profile, saved().invoice, saved().updatedBy], [profile, invoice, 'boss']);
    assert.deepStrictEqual([saved().pickup, saved().company.fees.length, saved().gigl, saved().credit.enabled, saved().contact, saved().categories],
      [{ enabled: true, address: '12 Zoo Road, Kano', note: 'Mon-Sat, 9am-5pm', payLater: false, holdHours: 48 }, 2, { enabled: true, sellerUid: 'company_uid' }, true, { phone: '08030000000', whatsapp: '2348030000000' }, ['Phones', 'Clothes']]);
    // one field of one section: the rest of that section stays too
    assert.strictEqual((await put({ pickup: { note: 'Every day' }, profile: { officer: 'M. Sani' } })).status, 200);
    assert.deepStrictEqual([saved().pickup, saved().profile.officer, saved().profile.rcNo, saved().invoice.legalName], [{ enabled: true, address: '12 Zoo Road, Kano', note: 'Every day', payLater: false, holdHours: 48 }, 'M. Sani', 'RC 1234567', 'Example Trading Limited']);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/settings', 'boss')).body.settings.profile, Object.assign({}, profile, { officer: 'M. Sani' }), 'read back as saved');
    // what is wrong is said, in words - and nothing at all is saved
    const before = JSON.stringify(saved());
    const refused = [
      [{ invoice: { legalName: 'x'.repeat(121) } }, /registered company name is too long: 120/],
      [{ invoice: { payInstructions: 'x'.repeat(401) } }, /payment instructions is too long: 400/],
      [{ profile: { rcNo: 1234567 } }, /registration number \(RC\) must be written as text/],
      [{ profile: { email: 'accounts.example.com' } }, /e-mail address is not a complete one/],
      [{ profile: { website: 'example.com' } }, /website in full/],
      [{ profile: { logo: 'https://elsewhere.example/logo.png' } }, /logo has to be a picture uploaded from this page/],
      [{ profile: { seal: 'https://elsewhere.example/seal.png' } }, /company seal has to be a picture uploaded from this page/],
      [{ profile: { seal: 'https://pub-x.r2.dev/store/../seal.png?x=1' } }, /company seal has to be a picture uploaded/],
      [{ profile: { logo: 'https://pub-x.r2.dev/store/../secret.png?x=1' } }, /logo has to be a picture uploaded/],
      [{ contact: { phone: 'call me' } }, /telephone number may hold only digits/],
      [{ contact: { whatsapp: '+234 803' } }, /WhatsApp number in digits only/],
    ];
    for (const [settings, words] of refused) { const r = await put(settings); assert.strictEqual(r.status, 400, JSON.stringify(settings)); assert.match(r.body.message, words); }
    for (const settings of [null, 'x', []]) assert.strictEqual((await put(settings)).status, 400);
    assert.strictEqual(JSON.stringify(saved()), before, 'a refused change changes nothing');
    // an administrator's alone, and written down
    assert.deepStrictEqual(b.guards['PUT /api/admin/store/settings'], ['adminLimit', 'adminAuth', 'adminAudit']);
    assert.deepStrictEqual(b.guards['GET /api/admin/store/settings'], ['adminLimit', 'adminAuth']);
    // NOT in what every signed-in buyer's app is told: only the shop's name and how to reach it
    const told = (await b.call('GET /api/store/config', 'amina')).body;
    assert.deepStrictEqual(['profile' in told, 'invoice' in told, /RC 1234567|accounts@example\.com|0123456789|12345678-0001|M\. Sani/.test(JSON.stringify(told))], [false, false, false]);
    // ON ITS PAPERS: every line of the company is what the administrator wrote
    const id = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(id, 5000000));
    const inv = (await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id } })).body.invoice;
    assert.deepStrictEqual(inv.seller, { name: 'Salog Store', legalName: 'Example Trading Limited', address: '24 Wambai Road, Kano', taxId: '12345678-0001', phone: '08030000000',
      rcNo: 'RC 1234567', businessAddress: '3 Market Road, Kano', state: 'Kano', country: 'Nigeria', email: 'accounts@example.com', website: 'https://example.com', logo: 'https://pub-x.r2.dev/store/logo-1.png', seal: 'https://pub-x.r2.dev/store/seal-1.png' });
    assert.deepStrictEqual([inv.officer, inv.returnPolicy, inv.footer, inv.payInstructions], ['M. Sani', 'Goods may be returned within 7 days.', 'Thank you.', ''], 'paid in full: nothing about how to pay');
    const owing = (await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: (await onCredit(b, [{ productId: 'p1', qty: 1 }])).body.orderId } })).body.invoice;
    assert.deepStrictEqual([owing.status, owing.payInstructions], ['UNPAID', 'Pay into Example Bank 0123456789.'], 'something is owed: how to pay it is said');
    assert.deepStrictEqual((await b.call('GET /api/store/statement', 'amina')).body.statement.seller, inv.seller, 'the statement is headed the same');
    // NOTHING ENTERED, NOTHING INVENTED: a company that has written none of it has none of it on its papers
    const bare = build({ 'store_products/p1': product({ stock: 5 }) });
    const bareId = await checkout(bare, [{ productId: 'p1', qty: 1 }]);
    await bare.store.onPaid(paid(bareId, 5000000));
    const plain = (await bare.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: bareId } })).body.invoice;
    assert.deepStrictEqual([plain.seller, plain.officer, plain.returnPolicy, plain.payInstructions, plain.footer],
      [{ name: 'Salog Store', legalName: '', address: '', taxId: '', phone: '', rcNo: '', businessAddress: '', state: '', country: '', email: '', website: '', logo: '', seal: '' }, '', '', '', '']);
  });

  it('STORE-31: an order paid to the company by hand - an admin\'s act alone, for the exact total, with how it came; one receipt; a second payment in the app goes back', async () => {
    const b = build({ 'store_products/p1': product({ stock: 10 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON, refundAnswers: ['pending', 'pending'] });
    const byHand = (id, body, uid = 'boss') => b.call('POST /api/admin/store/orders/:id/paid-by-hand', uid, body, { params: { id } });
    const counters = () => b.db._store.get('store_counters/documents') || {};
    assert.deepStrictEqual(b.guards['POST /api/admin/store/orders/:id/paid-by-hand'], ['adminLimit', 'adminAuth', 'adminAudit'], 'no buyer reaches it, and every use is logged');
    const id = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    const good = { amountKobo: 10000000, method: 'TRANSFER', reference: 'GTB-0099123', note: 'Transfer seen in the GTB account', key: 'aaaaaaaa' };
    // everything about it has to be said
    for (const [over, words] of [[{ note: '' }, /Say how the payment was received/], [{ method: '' }, /Choose how the payment was received/], [{ method: 'CRYPTO' }, /Choose how/], [{ reference: '' }, /reference of the transfer/],
      [{ amountKobo: '' }, /how much was received/], [{ amountKobo: 9999900 }, /Record it only when exactly that has been received/], [{ amountKobo: 10000100 }, /exactly that/]]) {
      const r = await byHand(id, Object.assign({}, good, over)); assert.strictEqual(r.status, 400, JSON.stringify(over)); assert.match(r.body.message, words);
    }
    assert.deepStrictEqual([b.order(id).status, b.stock('p1'), b.order(id).invoiceNo, counters().receipt], ['AWAITING_PAYMENT', 10, undefined, undefined], 'refused: nothing happened');
    // recorded: paid, the goods out of stock, who recorded it and how written on the order and in a record of its own
    assert.strictEqual((await byHand(id, good)).status, 200);
    assert.strictEqual((await byHand(id, good)).status, 200, 'the same entry sent again is the same entry');
    const o = b.order(id), rec = b.db._store.get(`store_payments/HAND-${id}-aaaaaaaa`);
    assert.deepStrictEqual([o.status, o.paidKobo, o.stockTaken, o.paidBy, o.paidMethod, o.paidReference, o.paidNote, o.paidByUid, o.paidAt, b.stock('p1')],
      ['PAID', 10000000, true, 'HAND', 'TRANSFER', 'GTB-0099123', 'Transfer seen in the GTB account', 'boss', b.now(), 8]);
    assert.deepStrictEqual([rec.by, rec.byUid, rec.method, rec.reference, rec.note, rec.amountKobo, rec.at, rec.open], ['ADMIN', 'boss', 'TRANSFER', 'GTB-0099123', 'Transfer seen in the GTB account', 10000000, b.now(), false]);
    assert.strictEqual((await byHand(id, Object.assign({}, good, { key: 'bbbbbbbb' }))).status, 400, 'a second entry for an order already paid');
    // one invoice, one receipt, and the receipt says how the money came
    const inv = (await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id } })).body.invoice;
    assert.deepStrictEqual([inv.number, inv.status, inv.paidKobo, inv.balanceKobo, inv.receipts.map((r) => [r.number, r.amountKobo, r.by, r.method, r.reference]), counters().invoice, counters().receipt],
      ['INV-000001', 'PAID', 10000000, 0, [['RCT-000001', 10000000, 'HAND', 'TRANSFER', 'GTB-0099123']], 1, 1]);
    // THE BUYER PAYS IN THE APP AS WELL: the order stays as it is, and that payment - all of it - is sent back, once
    await b.store.onPaid(paid(id, 10000000)); await b.store.onPaid(paid(id, 10000000));
    const second = b.db._store.get(`store_payments/${id}`);
    assert.deepStrictEqual([b.order(id).status, b.stock('p1'), counters().receipt, b.calls.refunds.length, b.calls.refunds[0].transaction, b.calls.refunds[0].amount, second.returnKobo, second.open, second.appliedKobo],
      ['PAID', 8, 1, 1, id, 10000000, 10000000, true, 0]);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/returns', 'boss')).body.returns.map((r) => [r.reference, r.returnKobo]), [[id, 10000000]], 'and the admin page lists it as on its way back');
    assert.strictEqual(await b.store.knowsPayment(id), true);
    // the buyer cannot undo it from the app (there is nothing in Paystack to send back); the company can, and is told what to return by hand
    const mine = await b.call('POST /api/store/orders/:id/cancel', 'amina', {}, { params: { id } });
    assert.deepStrictEqual([mine.status, mine.body.message, b.order(id).status], [400, 'This order was paid to the shop directly. Contact the shop to cancel it.', 'PAID']);
    const shop = await b.call('POST /api/admin/store/orders/:id/cancel', 'boss', { note: 'Buyer changed their mind' }, { params: { id } });
    assert.deepStrictEqual([shop.status, shop.body.returnByHandKobo, shop.body.refundState, b.order(id).status, b.order(id).returnByHandKobo, b.stock('p1'), b.calls.refunds.length],
      [200, 10000000, '', 'CANCELLED', 10000000, 10, 1], 'no refund is asked of Paystack for money Paystack never held');
    assert.strictEqual((await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id } })).body.invoice.status, 'CANCELLED');
    // ...and a payment in the app that arrives after THAT still goes back
    const late = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await byHand(late, { amountKobo: 5000000, method: 'CASH', note: 'Cash at the shop', key: 'cccccccc' });
    await b.call('POST /api/admin/store/orders/:id/cancel', 'boss', { note: 'Damaged' }, { params: { id: late } });
    await b.store.onPaid(paid(late, 5000000));
    assert.deepStrictEqual([b.order(late).status, b.calls.refunds.length, b.calls.refunds[1].transaction, b.db._store.get(`store_payments/${late}`).returnKobo], ['CANCELLED', 2, late, 5000000]);
    // cash needs no reference; an order on credit, one that ran out of time, and one whose goods have gone are not marked paid this way
    const credit = (await onCredit(b, [{ productId: 'p1', qty: 1 }])).body.orderId;
    assert.match((await byHand(credit, { amountKobo: 5000000, method: 'CASH', note: 'Cash', key: 'dddddddd' })).body.message, /taken on credit/);
    const gone = await checkout(b, [{ productId: 'p1', qty: 3 }]);
    b.db._store.get('store_products/p1').stock = 2;
    const short = await byHand(gone, { amountKobo: 15000000, method: 'POS', reference: 'POS-5521', note: 'POS at the shop', key: 'eeeeeeee' });
    assert.deepStrictEqual([short.status, /no longer in stock/.test(short.body.message), b.order(gone).status, b.stock('p1')], [400, true, 'AWAITING_PAYMENT', 2]);
    b.tick(3 * 86400000); await b.store.sweep();
    assert.deepStrictEqual([b.order(gone).status, (await byHand(gone, { amountKobo: 15000000, method: 'CASH', note: 'Cash', key: 'ffffffff' })).status], ['EXPIRED', 400]);
  });
  it('STORE-32: goods returned - asked for by their buyer in time, answered by the company, and the money back the way it came, once', async () => {
    const ON = Object.assign({}, CREDIT_ON, { returns: { enabled: true, days: 7 } });
    const docs = () => ({ 'store_products/p1': product({ stock: 20 }), 'store_buyers/amina': trader() });
    const status = (b, id, to) => b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id } });
    const deliver = async (b, id) => { for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) assert.strictEqual((await status(b, id, to)).status, 200, to); };
    const ask = (b, id, body, uid = 'amina') => b.call('POST /api/store/orders/:id/return', uid, body, { params: { id } });
    const admin = (b, ret, what, body) => b.call(`POST /api/admin/store/goods-returns/:id/${what}`, 'boss', body || {}, { params: { id: ret } });
    const ret = (b, id) => b.db._store.get(`store_returns/${id}`);
    const want = { items: [{ productId: 'p1', qty: 1 }], reason: 'DAMAGED', note: 'The screen is cracked', photos: ['https://pub-x.r2.dev/store/returns/202612/a.jpg', 'https://elsewhere.example/x.jpg'] };
    const guards = build().guards;
    assert.deepStrictEqual([guards['POST /api/store/orders/:id/return'], guards['POST /api/store/return-photo'], guards['POST /api/admin/store/goods-returns/:id/received'], guards['POST /api/admin/store/goods-returns/:id/refunded'], guards['POST /api/admin/store/goods-returns/:id/decide']],
      [['payLimit', 'auth'], ['payLimit', 'auth', 'rawImage'], ['adminLimit', 'adminAuth', 'adminAudit'], ['adminLimit', 'adminAuth', 'adminAudit'], ['adminLimit', 'adminAuth', 'adminAudit']]);

    // ---- paid through Paystack
    const b = build(docs(), { settings: ON, refundAnswers: ['processed'] });
    const id = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    await b.store.onPaid(paid(id, 10000000));
    assert.match((await ask(b, id, want)).body.message, /Only an order that has been delivered/);
    await deliver(b, id);
    assert.strictEqual(b.order(id).deliveredAt, b.now());
    assert.strictEqual((await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id } })).body.order.returnBy, b.now() + 7 * 86400000, 'the app is told until when');
    for (const [over, words] of [[{ reason: 'BORED' }, /Choose why/], [{ note: 'bad' }, /Describe what is wrong/], [{ items: [] }, /Choose the goods/], [{ items: [{ productId: 'p1', qty: 3 }] }, /more of something than you bought/], [{ items: [{ productId: 'p1', qty: 0 }] }, /more of something/]]) {
      const r = await ask(b, id, Object.assign({}, want, over)); assert.strictEqual(r.status, 400, JSON.stringify(over)); assert.match(r.body.message, words);
    }
    assert.strictEqual((await ask(b, id, want, 'musa')).status, 404, 'only its own buyer');
    const made = await ask(b, id, want);
    const rid = b.order(id).returnId;
    assert.deepStrictEqual([made.status, made.body.order.ret.status, made.body.order.returnBy, ret(b, rid).status, ret(b, rid).items, ret(b, rid).photos, ret(b, rid).paidHow],
      [200, 'REQUESTED', 0, 'REQUESTED', [{ productId: 'p1', title: 'Phone', unit: 'piece', qty: 1, unitPriceKobo: 5000000, lineKobo: 5000000 }], ['https://pub-x.r2.dev/store/returns/202612/a.jpg'], 'PAYSTACK']);
    assert.match((await ask(b, id, want)).body.message, /already been asked for/);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/goods-returns', 'boss')).body.returns.map((r) => [r.id, r.status, r.valueKobo]), [[rid, 'REQUESTED', 5000000]]);
    // the company answers; nothing is given back before the goods are back and approved
    assert.strictEqual((await admin(b, rid, 'received', { restock: true })).status, 400, 'not approved yet');
    assert.strictEqual((await admin(b, rid, 'decide', { action: 'reject', note: '' })).status, 400, 'a refusal says why');
    assert.strictEqual((await admin(b, rid, 'decide', { action: 'approve' })).status, 200);
    assert.deepStrictEqual([ret(b, rid).status, ret(b, rid).decidedBy, b.order(id).returnStatus, b.calls.refunds.length, b.stock('p1')], ['APPROVED', 'boss', 'APPROVED', 0, 18]);
    assert.match((await admin(b, rid, 'received', { restock: true, refundKobo: 5000100 })).body.message, /No more than ₦50,000 can be given back/);
    // the goods are back: into stock, and exactly their price refunded through Paystack - once
    const got = await admin(b, rid, 'received', { restock: true, note: 'Screen cracked as said' });
    assert.deepStrictEqual([got.status, got.body.way, got.body.refundKobo, b.stock('p1'), b.calls.refunds.length, b.calls.refunds[0].transaction, b.calls.refunds[0].amount], [200, 'PAYSTACK', 5000000, 19, 1, id, 5000000]);
    assert.strictEqual((await admin(b, rid, 'received', { restock: true })).status, 400, 'the same again gives back nothing more');
    assert.deepStrictEqual([b.calls.refunds.length, b.stock('p1'), ret(b, rid).status, b.order(id).returnStatus, b.order(id).returnedKobo, b.order(id).status, b.db._store.get(`store_payments/${id}`).open], [1, 19, 'REFUNDED', 'REFUNDED', 5000000, 'DELIVERED', false]);
    const inv = (await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id } })).body.invoice;
    assert.deepStrictEqual([inv.status, inv.totalKobo, inv.paidKobo, inv.returnedKobo, inv.balanceKobo, inv.receipts.length], ['PAID', 10000000, 10000000, 5000000, 0, 1]);

    // ---- a refund that Paystack takes its time over: REFUNDING until it has arrived
    const rows = {};
    const slow = build(docs(), { settings: ON, refundAnswers: ['pending'], refundRows: rows });
    const sid = await checkout(slow, [{ productId: 'p1', qty: 1 }]);
    await slow.store.onPaid(paid(sid, 5000000)); await deliver(slow, sid);
    await ask(slow, sid, want); const srid = slow.order(sid).returnId;
    await admin(slow, srid, 'decide', { action: 'approve' }); await admin(slow, srid, 'received', { restock: false });
    assert.deepStrictEqual([ret(slow, srid).status, slow.stock('p1'), slow.calls.refunds.length], ['REFUNDING', 19, 1], 'damaged: not put back into stock');
    rows[slow.calls.refunds[0].reference] = 'processed';
    slow.tick(6 * 60000); await slow.store.sweep(); await slow.store.sweep();
    assert.deepStrictEqual([ret(slow, srid).status, slow.order(sid).returnStatus, slow.calls.refunds.length], ['REFUNDED', 'REFUNDED', 1]);

    // ---- paid to the company by hand: Paystack is asked nothing; the company returns it and records how
    const h = build(docs(), { settings: ON });
    const hid = await checkout(h, [{ productId: 'p1', qty: 2 }]);
    await h.call('POST /api/admin/store/orders/:id/paid-by-hand', 'boss', { amountKobo: 10000000, method: 'CASH', note: 'Cash at the shop', key: 'aaaaaaaa' }, { params: { id: hid } });
    await deliver(h, hid); await ask(h, hid, Object.assign({}, want, { items: [{ productId: 'p1', qty: 2 }] })); const hrid = h.order(hid).returnId;
    await admin(h, hrid, 'decide', { action: 'approve' });
    const back = await admin(h, hrid, 'received', { restock: true });
    assert.deepStrictEqual([back.body.way, back.body.handKobo, ret(h, hrid).status, h.calls.refunds.length, h.stock('p1')], ['HAND', 10000000, 'REFUND_DUE', 0, 20]);
    assert.strictEqual((await admin(h, hrid, 'refunded', { note: 'sent' })).status, 400, 'how it was returned has to be said');
    // (what has to be said with it - the evidence, and a person's word that it was done - is STORE-42's)
    const sent = { method: 'TRANSFER', reference: 'GTB-55', note: 'Sent to her account', confirmed: true, bankName: 'GTBank', accountName: 'Amina Bello', accountNumber: '0123456789' };
    assert.strictEqual((await admin(h, hrid, 'refunded', sent)).status, 200);
    assert.strictEqual((await admin(h, hrid, 'refunded', sent)).status, 200, 'said twice');
    assert.deepStrictEqual([ret(h, hrid).status, ret(h, hrid).given.method, ret(h, hrid).given.reference, ret(h, hrid).given.byUid, ret(h, hrid).given.amountKobo, h.order(hid).returnStatus], ['REFUNDED', 'TRANSFER', 'GTB-55', 'boss', 10000000, 'REFUNDED']);

    // ---- taken on credit and still owed: taken off the debt; not a payment, so no receipt
    const c = build(docs(), { settings: ON });
    const cid = (await onCredit(c, [{ productId: 'p1', qty: 3 }])).body.orderId;
    await deliver(c, cid); await ask(c, cid, want); const crid = c.order(cid).returnId;
    await admin(c, crid, 'decide', { action: 'approve' });
    const off = await admin(c, crid, 'received', { restock: true });
    assert.deepStrictEqual([off.body.way, off.body.handKobo, ret(c, crid).status, ret(c, crid).offDebtKobo, c.order(cid).creditRemainingKobo, c.db._store.get('store_buyers/amina').owedKobo, c.calls.refunds.length],
      ['CREDIT', 0, 'REFUNDED', 5000000, undefined, 10000000, 0]);
    const cinv = (await c.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: cid } })).body.invoice;
    assert.deepStrictEqual([cinv.status, cinv.paidKobo, cinv.returnedKobo, cinv.balanceKobo, cinv.receipts, c.db._store.get('store_counters/documents').receipt], ['PART_PAID', 0, 5000000, 10000000, [], 0]);
    assert.deepStrictEqual((await c.call('GET /api/store/statement', 'amina')).body.statement.rows.map((r) => [r.kind, r.amountKobo, r.balanceKobo]), [['INVOICE', 15000000, 15000000], ['RETURN', 5000000, 10000000]]);
    // ...and one already paid off (by hand): there is no debt to take it off, so the company returns it
    const d = build(docs(), { settings: ON });
    const did = (await onCredit(d, [{ productId: 'p1', qty: 1 }])).body.orderId;
    await d.call('POST /api/admin/store/orders/:id/settle', 'boss', { note: 'cash', method: 'CASH', key: 'bbbbbbbb' }, { params: { id: did } });
    await deliver(d, did); await ask(d, did, want); const drid = d.order(did).returnId;
    await admin(d, drid, 'decide', { action: 'approve' });
    assert.deepStrictEqual([(await admin(d, drid, 'received', { restock: true })).body.way, ret(d, drid).status, ret(d, drid).handKobo], ['HAND', 'REFUND_DUE', 5000000]);

    // ---- refused; too late; switched off
    const r = build(docs(), { settings: ON });
    const rid2 = await checkout(r, [{ productId: 'p1', qty: 1 }]);
    await r.store.onPaid(paid(rid2, 5000000)); await deliver(r, rid2); await ask(r, rid2, want); const rr = r.order(rid2).returnId;
    assert.strictEqual((await admin(r, rr, 'decide', { action: 'reject', note: 'Used for two weeks' })).status, 200);
    assert.deepStrictEqual([ret(r, rr).status, r.order(rid2).returnNote, (await admin(r, rr, 'received', { restock: true })).status, r.calls.refunds.length, (await r.call('GET /api/admin/store/goods-returns', 'boss')).body.returns.length], ['REJECTED', 'Used for two weeks', 400, 0, 0]);
    const late = await checkout(r, [{ productId: 'p1', qty: 1 }]);
    await r.store.onPaid(paid(late, 5000000)); await deliver(r, late);
    r.tick(7 * 86400000 + 1);
    assert.deepStrictEqual([(await ask(r, late, want)).body.message, (await r.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: late } })).body.order.returnBy], ['The time for returning goods from this order has passed', 0]);
    const offShop = build(docs(), { settings: CREDIT_ON });
    const oid = await checkout(offShop, [{ productId: 'p1', qty: 1 }]);
    await offShop.store.onPaid(paid(oid, 5000000)); await deliver(offShop, oid);
    assert.deepStrictEqual([(await ask(offShop, oid, want)).status, (await offShop.call('GET /api/store/config', 'amina')).body.returns, (await b.call('GET /api/store/config', 'amina')).body.returns], [400, null, { days: 7 }]);
    // the number of days is the company's to set
    assert.deepStrictEqual([b.store._.cleanSettings({ returns: { enabled: true, days: 14 } }).returns, b.store._.cleanSettings({ returns: { days: 500 } }).returns, b.store._.cleanSettings({}).returns], [{ enabled: true, days: 14 }, { enabled: false, days: 7 }, { enabled: false, days: 7 }]);
  });
  it('STORE-33: the company\'s staff - a role opens only its own work, everyone else is shut out, and only the owner says who is staff', async () => {
    const users = { 'sales@example.com': 'u_sales', 'stock@example.com': 'u_stock' };
    const b = build({ 'store_products/p1': product({ stock: 10 }), 'store_buyers/amina': trader() }, { settings: Object.assign({}, CREDIT_ON, { returns: { enabled: true, days: 7 } }), users });
    const adminRoutes = Object.keys(b.guards).filter((n) => n.includes('/api/admin/store/'));
    assert.ok(adminRoutes.length >= 30, String(adminRoutes.length));
    const params = { id: 'STO-NONE', uid: 'nobody', ref: 'STO-NONE' };
    const as = (route, role, body, extra) => b.call(route, role ? 'u_' + role.toLowerCase() : 'amina', body || {}, Object.assign({ params }, extra, role ? { role } : {}));
    // SHUT: a signed-in buyer, and a role nobody gave, reach none of them - whatever the route
    for (const route of adminRoutes) {
      for (const role of ['', 'HACKER', 'OWNER']) {   // ('OWNER' is not something a request can simply claim to be: only an administrator is the owner)
        const r = await as(route, role);
        assert.deepStrictEqual([r.status, r.body.message], [403, 'Your role does not allow this'], `${route} as ${role || 'a buyer'}`);
      }
    }
    // what each role is shut out of - every admin route is in exactly the lists it should be
    const shut = async (role) => { const out = []; for (const route of adminRoutes) if ((await as(route, role)).status === 403) out.push(route.replace('/api/admin/store', '')); return out.sort(); };
    const ownerOnly = ['GET /evidence', 'POST /evidence/move', 'POST /evidence/purge', 'POST /expenses/:id/decide', 'POST /periods/:id/close', 'POST /periods/:id/reopen', 'POST /security/totp', 'DELETE /staff/:uid', 'GET /buyers/:uid/data', 'POST /shop-customers/:uid/forget', 'GET /activity', 'GET /staff', 'POST /staff', 'POST /staff/:uid/active', 'PUT /settings'];
    const money = ['GET /chargebacks', 'GET /tills', 'POST /orders/:id/handed-back', 'POST /chargebacks/:id/outcome', 'GET /returns', 'POST /goods-returns/:id/received', 'POST /goods-returns/:id/refunded', 'POST /orders/:id/paid-by-hand', 'POST /orders/:id/refund-retry', 'POST /orders/:id/settle', 'POST /buyers/:uid/receive', 'GET /buyers/:uid/receive-preview', 'POST /purchases/:id/pay', 'POST /returns/:ref/retry'];
    // keeping the books: writing an expense or a fund entry, voiding one, setting what a product costs; reading them; and buying goods in
    const booksWrite = ['POST /bank/tick', 'POST /expenses', 'POST /expenses/:id/void', 'POST /funds', 'POST /funds/:id/void', 'POST /products/:id/books'];
    const booksRead = ['GET /bank', 'GET /books', 'GET /expenses', 'GET /funds', 'GET /periods'];
    const buying = ['POST /products/:id/stock', 'POST /purchase-orders', 'POST /purchases', 'POST /suppliers'];
    const approving = ['GET /coupons', 'POST /coupons', 'POST /purchase-orders/:id/decide'];   // discount codes too: the manager's   // deciding a purchase order: the manager (and the owner)
    const buyingRead = ['GET /purchase-orders', 'GET /purchases', 'GET /stock-moves', 'GET /suppliers'];
    const goodsWrite = ['DELETE /products/:id', 'POST /image', 'POST /products', 'PUT /products/:id'];
    const till = ['POST /counter-quote', 'POST /counter-sale'];   // selling at the counter: the manager and the sales officer
    // customer service: answering and deciding a ticket; reading the tickets and a buyer's history
    const careWrite = ['POST /tickets-file', 'POST /tickets/:id/reply', 'POST /tickets/:id/update'];
    const careRead = ['GET /care', 'GET /customers/:id/history', 'GET /tickets', 'GET /tickets/:id', 'GET /tickets/:id/messages/:mid/docs/:n'];
    assert.deepStrictEqual(await shut('MANAGER'), [...ownerOnly, ...booksWrite].sort());
    assert.deepStrictEqual(await shut('SALES'), [...approving, ...ownerOnly, ...money, ...goodsWrite, ...booksWrite, ...booksRead, ...buying, ...buyingRead, 'GET /ops', 'GET /report', 'GET /settings', 'POST /buyers/:uid/credit', 'POST /buyers/:uid/join', 'POST /buyers/:uid/join-ask', 'POST /buyers/:uid/walk-ins', 'POST /shop-customers', 'POST /shop-customers/:uid', 'POST /goods-returns/:id/decide', 'POST /orders/:id/take-back', 'POST /orders/:id/cancel', ...careWrite].sort());
    assert.deepStrictEqual(await shut('INVENTORY'), [...approving, ...till, ...ownerOnly, ...money, ...booksWrite, ...booksRead, 'GET /buyers', 'GET /buyers/:uid/alike', 'GET /buyers/:uid/debt-receipts', 'GET /buyers/:uid/statement', 'GET /buyers/:uid/walk-ins', 'GET /credit-ageing', 'GET /debt-receipts/:id', 'GET /goods-returns', 'GET /goods-returns/:id/credit-note', 'GET /ops', 'GET /report', 'GET /settings', 'POST /buyers/:uid/credit', 'POST /buyers/:uid/join', 'POST /buyers/:uid/join-ask', 'POST /buyers/:uid/walk-ins', 'POST /shop-customers', 'POST /shop-customers/:uid', 'POST /goods-returns/:id/decide', 'POST /orders/:id/take-back', 'POST /orders/:id/cancel', 'POST /orders/:id/email', 'POST /orders/:id/status', 'POST /orders/:id/track', ...careWrite, ...careRead].sort());
    assert.deepStrictEqual(await shut('ACCOUNTANT'), [...approving, ...till, ...ownerOnly, ...goodsWrite, ...buying, 'GET /ops', 'GET /settings', 'POST /buyers/:uid/credit', 'POST /buyers/:uid/join', 'POST /buyers/:uid/join-ask', 'POST /buyers/:uid/walk-ins', 'POST /shop-customers', 'POST /shop-customers/:uid', 'POST /goods-returns/:id/decide', 'POST /orders/:id/take-back', 'POST /orders/:id/cancel', 'POST /orders/:id/email', 'POST /orders/:id/status', 'POST /orders/:id/track', ...careWrite, ...careRead].sort());
    assert.deepStrictEqual(await shut('SUPPORT'), [...approving, ...till, ...ownerOnly, ...money, ...goodsWrite, ...booksWrite, ...booksRead, ...buying, ...buyingRead, 'GET /ops', 'GET /products', 'GET /stock-waits', 'GET /report', 'GET /settings', 'POST /buyers/:uid/credit', 'POST /buyers/:uid/join', 'POST /buyers/:uid/join-ask', 'POST /buyers/:uid/walk-ins', 'POST /shop-customers', 'POST /shop-customers/:uid', 'POST /orders/:id/cancel', 'POST /orders/:id/email', 'POST /orders/:id/status', 'POST /orders/:id/track'].sort());
    for (const route of adminRoutes) assert.notStrictEqual((await b.call(route, 'boss', {}, { params })).status, 403, route + ': the owner is never shut out');
    // a refusal is a refusal BEFORE the work: a sales officer cannot mark an order paid, and nothing about it changes
    const id = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    const tried = await as('POST /api/admin/store/orders/:id/paid-by-hand', 'SALES', { amountKobo: 5000000, method: 'CASH', note: 'Cash at the shop', key: 'aaaaaaaa' }, { params: { id } });
    assert.deepStrictEqual([tried.status, b.order(id).status, b.stock('p1'), b.db._store.has(`store_payments/HAND-${id}-aaaaaaaa`)], [403, 'AWAITING_PAYMENT', 10, false]);
    assert.strictEqual((await as('POST /api/admin/store/orders/:id/paid-by-hand', 'ACCOUNTANT', { amountKobo: 5000000, method: 'CASH', note: 'Cash at the shop', key: 'aaaaaaaa' }, { params: { id } })).status, 200, 'the accountant can');
    assert.strictEqual((await as('PUT /api/admin/store/settings', 'MANAGER', { settings: { storeName: 'Mine now' } })).status, 403);
    assert.strictEqual(b.db._store.get('store_settings/main').storeName, 'Salog Store');
    // the page is told who is calling and what they may use
    assert.deepStrictEqual([(await as('GET /api/admin/store/who', 'SALES')).body.role, (await as('GET /api/admin/store/who', 'SALES')).body.can.includes('payments'), (await b.call('GET /api/admin/store/who', 'boss')).body.can], ['SALES', false, ['*']]);

    // WHO IS STAFF is the owner's to say: by the e-mail address of an account that already exists
    const add = (body, uid = 'boss') => b.call('POST /api/admin/store/staff', uid, body);
    assert.match((await add({ email: 'nobody@example.com', role: 'SALES', name: 'No One' })).body.message, /No account uses that e-mail address/);
    for (const bad of [{ email: 'sales', role: 'SALES', name: 'Sani' }, { email: 'sales@example.com', role: 'OWNER', name: 'Sani' }, { email: 'sales@example.com', role: 'SALES', name: '' }]) assert.strictEqual((await add(bad)).status, 400, JSON.stringify(bad));
    assert.strictEqual(await b.store.staffRole('u_sales'), '', 'nobody is staff until added');
    assert.strictEqual((await add({ email: 'Sales@Example.com', role: 'SALES', name: 'Sani Musa' })).status, 200);
    assert.deepStrictEqual([await b.store.staffRole('u_sales'), b.db._store.get('store_staff/u_sales').addedBy, (await b.call('GET /api/admin/store/staff', 'boss')).body.staff.map((s) => [s.uid, s.role, s.active, s.email])], ['SALES', 'boss', [['u_sales', 'SALES', true, 'sales@example.com']]]);
    assert.strictEqual((await add({ email: 'sales@example.com', role: 'MANAGER', name: 'Sani Musa' })).status, 200);
    assert.strictEqual(await b.store.staffRole('u_sales'), 'MANAGER', 'a new role is in force at once');
    // suspended: out at the next request; let back in; removed
    await b.call('POST /api/admin/store/staff/:uid/active', 'boss', { active: false }, { params: { uid: 'u_sales' } });
    assert.strictEqual(await b.store.staffRole('u_sales'), '');
    await b.call('POST /api/admin/store/staff/:uid/active', 'boss', { active: true }, { params: { uid: 'u_sales' } });
    assert.strictEqual(await b.store.staffRole('u_sales'), 'MANAGER');
    await b.call('DELETE /api/admin/store/staff/:uid', 'boss', {}, { params: { uid: 'u_sales' } });
    assert.deepStrictEqual([await b.store.staffRole('u_sales'), await b.store.staffRole('amina'), await b.store.staffRole('a/b')], ['', '', '']);
    // a record with a role that does not exist gives nothing
    b.db._store.set('store_staff/u_stock', { role: 'SUPERUSER', active: true });
    assert.strictEqual(await b.store.staffRole('u_stock'), '');

    // AT THE DOOR (index.js): an administrator is the owner; staff need a verified e-mail and a role; everyone else is refused -
    // and only the shop's routes use this door
    const index = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'index.js'), 'utf8');
    const src = /async function storeStaffAuth\(req, res, next\) \{[\s\S]*?\n\}\n/.exec(index);
    assert.ok(src, 'storeStaffAuth is in index.js');
    const door = async (who, roles) => {
      const said = { status: 0, next: false };
      const auth = async (req, res, go) => go();
      const fail = (res, code) => { said.status = code; };
      const store = { staffRole: async (uid) => { if (roles === 'broken') throw new Error('db down'); return roles[uid] || ''; } };
      const isStoreOwner = (req) => req.isAdmin === true;   // (no list of the shop's owners: every admin - see store-owners.test.js)
      const fn = new Function('auth', 'fail', 'store', 'isStoreOwner', src[0] + '; return storeStaffAuth;')(auth, fail, store, isStoreOwner);
      const req = Object.assign({ uid: 'u1', claims: { email_verified: true } }, who);
      await fn(req, {}, () => { said.next = true; });
      return [said.next, said.status, req.storeRole, req.isAdmin === true];
    };
    assert.deepStrictEqual(await door({ isAdmin: true }, {}), [true, 0, 'OWNER', true]);
    assert.deepStrictEqual(await door({}, { u1: 'SALES' }), [true, 0, 'SALES', false], 'staff come in with their role and are NOT made administrators');
    assert.deepStrictEqual(await door({ claims: { email_verified: false } }, { u1: 'SALES' }), [false, 403, undefined, false], 'an unverified e-mail address is not staff');
    assert.deepStrictEqual(await door({}, {}), [false, 403, undefined, false]);
    assert.deepStrictEqual(await door({}, 'broken'), [false, 403, undefined, false], 'if the staff list cannot be read, nobody is let in');
    assert.match(index, /store\.register\(app, \{[^}]*adminAuth: storeStaffAuth,/);
    assert.ok(!/app\.(get|post|put|delete)\([^\n]*storeStaffAuth/.test(index), 'no other route of the server lets staff in');
  });
  it('STORE-34: stock, suppliers and the books - every stock change written down; goods bought in at cost; and accounts that balance, read from the records', async () => {
    const b = build({ 'store_products/p1': product({ stock: 0 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    const boss = (route, body, extra) => b.call(route, 'boss', body || {}, extra);
    const moves = () => [...b.db._store.keys()].filter((k) => k.startsWith('store_stock_moves/')).map((k) => b.db._store.get(k));
    const p1 = () => b.db._store.get('store_products/p1');
    // a supplier, and goods bought from them: into stock at what they cost, owed to the supplier - once, however often it is sent
    assert.strictEqual((await boss('POST /api/admin/store/suppliers', { name: '' })).status, 400);
    const sid = (await boss('POST /api/admin/store/suppliers', { name: 'Kano Phones Wholesale', phone: '0803 111 2222' })).body.id;
    const buy = (lines, key, over) => boss('POST /api/admin/store/purchases', Object.assign({ supplierId: sid, invoiceRef: 'KPW-221', lines, key }, over));
    for (const bad of [[], [{ productId: 'p1', qty: 0, unitCostKobo: 1 }], [{ productId: 'p1', qty: 1, unitCostKobo: -1 }], [{ productId: 'p1', qty: 1, unitCostKobo: 1 }, { productId: 'p1', qty: 2, unitCostKobo: 1 }]]) assert.strictEqual((await buy(bad, 'aaaaaaaa')).status, 400, JSON.stringify(bad));
    assert.match((await buy([{ productId: 'ghost', qty: 1, unitCostKobo: 1 }], 'abababab')).body.message, /no longer exists/);
    assert.strictEqual((await buy([{ productId: 'p1', qty: 1, unitCostKobo: 1 }], 'acacacac', { supplierId: 'SUP-NOPE' })).status, 400);
    const first = await buy([{ productId: 'p1', qty: 10, unitCostKobo: 3000000 }], 'aaaaaaaa');
    assert.strictEqual((await buy([{ productId: 'p1', qty: 10, unitCostKobo: 3000000 }], 'aaaaaaaa')).body.id, first.body.id, 'the same entry again');
    assert.deepStrictEqual([first.status, p1().stock, p1().costKobo, moves().map((m) => [m.kind, m.qty, m.after, m.valueKobo, m.ref])], [200, 10, 3000000, [['PURCHASED', 10, 10, 30000000, first.body.id]]]);
    const pay = (body) => boss('POST /api/admin/store/purchases/:id/pay', body, { params: { id: first.body.id } });
    assert.match((await pay({ amountKobo: 30000001, method: 'CASH', key: 'bbbbbbbb' })).body.message, /Only ₦300,000 is owed/);
    assert.strictEqual((await pay({ amountKobo: 10000000, method: 'TRANSFER', key: 'bbbbbbbb' })).status, 400, 'a transfer has a reference');
    assert.strictEqual((await pay({ amountKobo: 10000000, method: 'TRANSFER', reference: 'GTB-1', key: 'bbbbbbbb' })).status, 200);
    assert.strictEqual((await pay({ amountKobo: 10000000, method: 'TRANSFER', reference: 'GTB-1', key: 'bbbbbbbb' })).status, 200, 'the same payment again');
    assert.deepStrictEqual((await boss('GET /api/admin/store/suppliers')).body.suppliers.map((s) => [s.name, s.boughtKobo, s.owedKobo]), [['Kano Phones Wholesale', 30000000, 20000000]]);
    // money that is not a sale: capital and a shareholder's loan never show as income
    const fund = (body) => boss('POST /api/admin/store/funds', body);
    assert.strictEqual((await fund({ kind: 'SALES', amountKobo: 1, method: 'CASH', note: 'x y z', key: 'c0c0c0c0' })).status, 400);
    assert.strictEqual((await fund({ kind: 'CAPITAL', amountKobo: 50000000, method: 'TRANSFER', reference: 'CAP-1', note: 'Share capital paid in', key: 'c1c1c1c1' })).status, 200);
    assert.strictEqual((await fund({ kind: 'OWNER_LOAN', amountKobo: 20000000, method: 'CASH', note: 'Loan from the director', key: 'c2c2c2c2' })).status, 200);
    // sales: one paid in the app, one on credit and part paid in cash - each takes its goods out of stock at cost
    const sale = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    await b.store.onPaid(paid(sale, 10000000));
    const owed = (await onCredit(b, [{ productId: 'p1', qty: 1 }])).body.orderId;
    await boss('POST /api/admin/store/orders/:id/settle', { amountKobo: 2000000, method: 'CASH', note: 'cash at the shop', key: 'dddddddd' }, { params: { id: owed } });
    // an expense; one entered by mistake and voided (kept, and left out); a payment charge with Paystack's settlement
    const spend = (body) => boss('POST /api/admin/store/expenses', body);
    assert.strictEqual((await spend({ kind: 'RENT', amountKobo: 4000000, method: 'TRANSFER', reference: 'RENT-DEC', note: 'Shop rent, December', key: 'e1e1e1e1' })).status, 200);
    const wrong = (await spend({ kind: 'TRANSPORT', amountKobo: 1000000, method: 'CASH', note: 'entered twice', key: 'e2e2e2e2' })).body.id;
    assert.strictEqual((await boss('POST /api/admin/store/expenses/:id/void', { note: '' }, { params: { id: wrong } })).status, 400, 'voiding says why');
    assert.strictEqual((await boss('POST /api/admin/store/expenses/:id/void', { note: 'Entered twice' }, { params: { id: wrong } })).status, 200);
    assert.deepStrictEqual((await boss('GET /api/admin/store/expenses')).body.expenses.map((e) => [e.kind, e.voided]).sort(), [['RENT', false], ['TRANSPORT', true]], 'a voided entry stays on record');
    assert.strictEqual((await fund({ kind: 'PAYSTACK_SETTLEMENT', amountKobo: 9850000, feeKobo: 150000, note: 'Paystack settlement 13 Dec', key: 'c3c3c3c3' })).status, 200);
    // stock by hand: a reason is required; damaged goods leave at cost; no more can leave than there is
    const stock = (body) => boss('POST /api/admin/store/products/:id/stock', body, { params: { id: 'p1' } });
    assert.strictEqual((await stock({ kind: 'DAMAGED', qty: 1, note: '' })).status, 400);
    assert.match((await stock({ kind: 'ADJUSTED', qty: -100, note: 'recount' })).body.message, /Only 7 are in stock/);
    assert.strictEqual((await stock({ kind: 'DAMAGED', qty: 1, note: 'Screen broken in the store room' })).status, 200);
    // more bought at a higher price: the cost price becomes the average of what is held
    await buy([{ productId: 'p1', qty: 5, unitCostKobo: 3600000 }], 'f0f0f0f0');
    assert.deepStrictEqual([p1().stock, p1().costKobo, moves().map((m) => [m.kind, m.qty, m.valueKobo]).sort((x, y) => String(x).localeCompare(String(y)))],
      [11, 3272727, [['DAMAGED', -1, 3000000], ['PURCHASED', 10, 30000000], ['PURCHASED', 5, 18000000], ['SOLD', -1, 3000000], ['SOLD', -2, 6000000]]]);

    // THE BOOKS: every entry balances, and so does the whole
    const journal = await b.store._.books.journal();
    for (const e of journal.entries) assert.strictEqual(e.lines.reduce((s, l) => s + l[1], 0), e.lines.reduce((s, l) => s + l[2], 0), `${e.memo} ${e.ref}`);
    const books = (await boss('GET /api/admin/store/books')).body;
    const acc = (code) => { const r = books.trial.find((x) => x.code === code) || { debitKobo: 0, creditKobo: 0 }; return r.debitKobo - r.creditKobo; };
    assert.deepStrictEqual([books.balanced, books.debitsKobo === books.creditsKobo], [true, true]);
    assert.deepStrictEqual({ cash: acc(1000), bank: acc(1010), paystack: acc(1020), debtors: acc(1100), stock: acc(1200), creditors: -acc(2000), loans: -acc(2300), capital: -acc(3000), sales: -acc(4000), cogs: acc(5000), writtenOff: acc(5100), rent: acc(6000), charges: acc(6400), transport: acc(6200) },
      { cash: 22000000, bank: 45850000, paystack: 0, debtors: 3000000, stock: 36000000, creditors: 38000000, loans: 20000000, capital: 50000000, sales: 15000000, cogs: 9000000, writtenOff: 3000000, rent: 4000000, charges: 150000, transport: 0 });
    const pl = books.profitAndLoss, bs = books.balanceSheet;
    assert.deepStrictEqual([pl.incomeKobo, pl.costOfSalesKobo, pl.grossProfitKobo, pl.expensesKobo, pl.netProfitKobo], [15000000, 12000000, 3000000, 4150000, -1150000], 'capital and the loan are not income');
    assert.deepStrictEqual([bs.assetsKobo, bs.liabilitiesKobo, bs.equityKobo, bs.assetsKobo === bs.liabilitiesKobo + bs.equityKobo], [106850000, 58000000, 48850000, true]);
    assert.strictEqual(books.stockAtCostKobo, 11 * 3272727, 'the stock as counted, at cost, beside the account');
    // a period: nothing before its first day is in its profit; the balance sheet is as at its last
    const past = (await boss('GET /api/admin/store/books', {}, { query: { from: '2020-01-01', to: '2020-12-31' } })).body;
    assert.deepStrictEqual([past.profitAndLoss.incomeKobo, past.balanceSheet.assetsKobo, past.entries.length], [0, 0, 0]);
    assert.strictEqual((await boss('GET /api/admin/store/books', {}, { query: { from: '2026-12-31', to: '2026-01-01' } })).status, 400);

    // what the goods cost the company is not for every role, and never for a buyer
    const seen = async (role) => { const r = await b.call('GET /api/admin/store/products', 'u_x', {}, { role }); assert.strictEqual(r.status, 200, role + ' ' + JSON.stringify(r.body)); return r.body.products[0]; };
    assert.deepStrictEqual(['costKobo' in (await seen('SALES')), (await seen('INVENTORY')).costKobo, (await seen('ACCOUNTANT')).costKobo], [false, 3272727, 3272727]);
    assert.ok(!/costKobo|3272727/.test(JSON.stringify((await b.call('GET /api/store/products', 'amina', {}, { query: {} })).body)), 'a buyer is never told the cost');

    // VAT: off, nothing is recorded. On: prices include it, the order fixes how much, the invoice says so, the books keep it apart from sales
    assert.deepStrictEqual([b.order(sale).vatKobo, b.order(sale).vatBp, acc(2200)], [0, 0, 0]);
    const v = build({ 'store_products/p1': product({ stock: 5 }), 'store_products/p2': product({ stock: 5, vatZero: true }) }, { settings: Object.assign({}, SETTINGS, { tax: { vatEnabled: true, vatBp: 750 } }) });
    const taxed = await checkout(v, [{ productId: 'p1', qty: 1 }, { productId: 'p2', qty: 1 }]);
    await v.store.onPaid(paid(taxed, 10000000));
    const inv = (await v.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: taxed } })).body.invoice;
    const vb = (await v.call('GET /api/admin/store/books', 'boss')).body;
    const vacc = (code) => { const r = vb.trial.find((x) => x.code === code); return r ? r.creditKobo - r.debitKobo : 0; };
    assert.deepStrictEqual([v.order(taxed).totalKobo, v.order(taxed).vatKobo, inv.vatKobo, inv.vatBp, vacc(2200), vacc(4000), vb.balanced], [10000000, 348837, 348837, 750, 348837, 9651163, true], 'only the taxable product carries VAT; the buyer pays the same');
    assert.deepStrictEqual([v.store._.cleanSettings({}).tax, v.store._.cleanSettings({ tax: { vatEnabled: true, vatBp: 99999 } }).tax], [{ vatEnabled: false, vatBp: 750, vatOnDelivery: false }, { vatEnabled: true, vatBp: 750, vatOnDelivery: false }]);
  });
  it('STORE-35: the catalogue the phones read - exactly what the list route answers, nothing private, and sent out again when the goods change', async () => {
    const b = build({ 'store_products/p1': product({ stock: 10, costKobo: 4000000, createdAt: 2 }), 'store_products/p2': product({ title: 'Kettle', category: 'Home', stock: 3, createdAt: 1 }),
      'store_products/p3': product({ title: 'Hidden', active: false }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    const pub = (name) => b.db._store.get(`store_public/${name}`);
    assert.strictEqual(await b.store._.publishCatalogue(), 2);
    const goods = JSON.parse(pub('goods_0').json);
    const listed = (await b.call('GET /api/store/products', 'amina', {}, { query: {} })).body.products;
    assert.deepStrictEqual([pub('goods').parts, pub('goods').count, goods.map((p) => p.id)], [1, 2, ['p1', 'p2']], 'what is on sale, newest first; what is not on sale is not there');
    assert.deepStrictEqual(goods.map((p) => { const q = Object.assign({}, p); delete q.s; delete q.c; return q; }), listed, 'each product is what the list route answers - to the letter');
    assert.deepStrictEqual(goods.map((p) => [p.s, p.c]), [[b.db._store.get('store_products/p1').searchFold, 'phones'], [b.db._store.get('store_products/p2').searchFold, 'home']], 'with what the server searches it by, and its category folded - for searching on the phone');
    assert.ok(goods[0].s.includes('phone'));
    assert.ok(!/costKobo|4000000|searchFold|createdBy/.test(pub('goods_0').json), 'what the goods cost the company is nowhere in it');
    assert.deepStrictEqual(JSON.parse(pub('config').json), (await b.call('GET /api/store/config', 'amina')).body, 'the public settings, as the config route answers them');
    // a sale changes the stock: the catalogue is due again, and says so once sent
    const id = await checkout(b, [{ productId: 'p1', qty: 4 }]);
    await b.store.onPaid(paid(id, 20000000));
    assert.strictEqual(JSON.parse(pub('goods_0').json)[0].stock, 10, 'not yet sent');
    await b.store.sweep();
    assert.strictEqual(JSON.parse(pub('goods_0').json)[0].stock, 6, 'sent with the next sweep (in production: a few seconds after the change)');
    // a catalogue too big for one document goes out in pieces, each a whole list - and shrinks again without leaving a stale piece
    const many = {};
    for (let i = 0; i < 900; i += 1) many[`store_products/big${i}`] = product({ title: `Product number ${i}`, description: 'x'.repeat(900), createdAt: 1000 - i });
    const big = build(many, { settings: CREDIT_ON });
    assert.strictEqual(await big.store._.publishCatalogue(), 900);
    const parts = big.db._store.get('store_public/goods').parts;
    assert.ok(parts >= 2, String(parts));
    let all = [];
    for (let i = 0; i < parts; i += 1) { const piece = big.db._store.get(`store_public/goods_${i}`).json; assert.ok(piece.length < 700000, 'a piece fits in a document'); all = all.concat(JSON.parse(piece)); }
    assert.deepStrictEqual([all.length, all[0].id, all[899].id, new Set(all.map((p) => p.id)).size], [900, 'big0', 'big899', 900], 'every product once, in order, across the pieces');
    for (let i = 10; i < 900; i += 1) big.db._store.get(`store_products/big${i}`).active = false;
    big.store._.forgetProducts();
    assert.strictEqual(await big.store._.publishCatalogue(), 10);
    assert.deepStrictEqual([big.db._store.get('store_public/goods').parts, big.db._store.has('store_public/goods_1')], [1, false]);
  });
  it('STORE-36: goods for this buyer - from their own orders alone: what they buy again, then more of the kinds they buy; for a new buyer, what sells best', async () => {
    const b = build({
      'store_products/p1': product({ title: 'Phone A', category: 'Phones', stock: 50, costKobo: 4000000, createdAt: 1 }), 'store_products/p2': product({ title: 'Kettle', category: 'Home', stock: 50, createdAt: 2 }),
      'store_products/p3': product({ title: 'Phone B', category: 'Phones', stock: 50, createdAt: 3 }), 'store_products/p4': product({ title: 'Rice', category: 'Food', stock: 50, createdAt: 4 }),
      'store_products/p5': product({ title: 'Phone C (none left)', category: 'Phones', stock: 0, createdAt: 5 }), 'store_products/p6': product({ title: 'Phone D (withdrawn)', category: 'Phones', stock: 9, active: false, createdAt: 6 }),
      'store_products/p7': product({ title: 'Sugar', category: 'Food', stock: 50, createdAt: 7 }),
    });
    const buy = async (uid, items, pay = true) => { const id = await checkout(b, items, undefined, uid); if (pay) await b.store.onPaid(paid(id, b.order(id).totalKobo)); return id; };
    const ask = async (uid) => { b.store._.forgetProducts(); return (await b.call('GET /api/store/for-you', uid)).body; };
    const ids = (list) => list.map((p) => p.id);
    assert.deepStrictEqual(b.guards['GET /api/store/for-you'], ['readLimit', 'auth']);
    // nobody has bought anything: nothing to say
    assert.deepStrictEqual(await ask('amina'), { again: [], picked: [], because: 'POPULAR' });
    // amina buys phones (A twice) and a kettle; musa buys rice, a lot of it, and some sugar
    await buy('amina', [{ productId: 'p1', qty: 1 }]); b.tick(1000);
    await buy('amina', [{ productId: 'p1', qty: 2 }, { productId: 'p2', qty: 1 }]); b.tick(1000);
    await buy('musa', [{ productId: 'p4', qty: 9 }, { productId: 'p7', qty: 2 }]);
    const hers = await ask('amina');
    assert.deepStrictEqual([ids(hers.again), hers.because], [['p1', 'p2'], 'YOURS'], 'what she has bought - the one bought most often first');
    assert.deepStrictEqual(ids(hers.picked), ['p3', 'p4', 'p7'], 'then the other phone (her kind of goods) before the shop\'s best sellers; nothing she already buys; nothing that cannot be bought');
    assert.ok(!/costKobo|4000000/.test(JSON.stringify(hers)), 'each is what the list shows of a product - not its cost price');
    // an order she did not pay for, and one that was cancelled, say nothing about what she wants
    await buy('amina', [{ productId: 'p7', qty: 1 }], false);
    const undone = await buy('amina', [{ productId: 'p4', qty: 1 }]);
    await b.call('POST /api/store/orders/:id/cancel', 'amina', {}, { params: { id: undone } });
    assert.deepStrictEqual(ids((await ask('amina')).again), ['p1', 'p2']);
    // what one buyer buys is not shown to another as theirs: musa's answer is from musa's orders
    const his = await ask('musa');
    assert.deepStrictEqual([ids(his.again), ids(his.picked)], [['p4', 'p7'], ['p1', 'p2']], 'his own; then what sells in the shop (he buys no phones, so Phone B - which nobody has bought - is not pressed on him)');
    // someone new: what sells best, most first
    const fresh = await ask('zainab');
    assert.deepStrictEqual([fresh.again, ids(fresh.picked), fresh.because], [[], ['p4', 'p1', 'p7', 'p2'], 'POPULAR']);
    // a product she buys runs out: it is not offered until it is back
    b.db._store.get('store_products/p1').stock = 0;
    assert.deepStrictEqual(ids((await ask('amina')).again), ['p2']);
  });
  it('STORE-37: sold at the counter - priced by the server, stock taken, paid by hand and handed over at once; one sale per key; a discount is the manager\'s; undone by the shop', async () => {
    const rice = product({ title: 'Rice', priceKobo: 1200000, stock: 100, unit: 'bag', minQty: 1, tiers: [{ minQty: 10, priceKobo: 1100000 }], costKobo: 900000 });
    const b = build({ 'store_products/p1': rice, 'store_products/p2': product({ title: 'Sugar', priceKobo: 500000, stock: 3 }) }, { settings: Object.assign({}, CREDIT_ON, { open: false, pickup: { enabled: false, address: '', note: '' } }) });
    const sell = (body, uid = 'boss', role) => b.call('POST /api/admin/store/counter-sale', uid, body, role ? { role } : {});
    const sale = { items: [{ productId: 'p1', qty: 10 }, { productId: 'p2', qty: 1 }], method: 'CASH', key: '00aa11bb22cc33dd' };
    assert.deepStrictEqual([b.guards['POST /api/admin/store/counter-sale'], b.guards['POST /api/admin/store/counter-quote']], [['adminLimit', 'adminAuth', 'adminAudit'], ['adminLimit', 'adminAuth', 'adminAudit']]);
    // what it comes to, before it is sold: the app's own prices and quantity steps (10 bags at the 10-bag price) - even with the app's shop closed and no collection offered there
    const quote = (await b.call('POST /api/admin/store/counter-quote', 'boss', sale)).body;
    assert.deepStrictEqual([quote.subtotalKobo, quote.totalKobo, quote.problems, quote.lines.map((l) => [l.productId, l.unitPriceKobo, l.lineKobo])], [11500000, 11500000, [], [['p1', 1100000, 11000000], ['p2', 500000, 500000]]]);
    assert.strictEqual(b.stock('p1'), 100, 'asking changes nothing');
    // it has to say how the money came, and cannot sell what is not there
    assert.match((await sell(Object.assign({}, sale, { method: '' }))).body.message, /Choose how the payment was received/);
    assert.match((await sell(Object.assign({}, sale, { method: 'TRANSFER' }))).body.message, /reference of the transfer/);
    assert.match((await sell(Object.assign({}, sale, { items: [{ productId: 'p2', qty: 4 }] }))).body.message, /Only 3 of "Sugar" left/);
    assert.strictEqual((await sell(Object.assign({}, sale, { items: [] }))).status, 400);
    assert.strictEqual((await sell(Object.assign({}, sale, { expectTotalKobo: 1 }))).status, 409, 'the till showed another total');
    // SOLD: an order complete at once - paid by hand, handed over, stock out, one invoice and one receipt
    const done = await sell(Object.assign({}, sale, { customerName: 'Malam Garba', customerPhone: '0803 555 0000', expectTotalKobo: 11500000 }));
    const id = done.body.orderId, o = b.order(id);
    assert.deepStrictEqual([done.status, id, done.body.totalKobo], [200, 'STO-C00AA11BB22CC33DD', 11500000]);
    // THE PAPER OF A SALE AT THE COUNTER IS CHECKED LIKE ANY OTHER: its code leads to a page that knows it (its name is of another make than an app order's)
    const counterPaper = (await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id } })).body.invoice;
    const counterPage = await b.call('GET /store/check/:id', null, {}, { params: { id: counterPaper.verifyUrl.split('/').pop() } });
    assert.deepStrictEqual([counterPaper.verifyUrl.endsWith('/store/check/' + id), counterPaper.qr.length >= 21, counterPage.status, String(counterPage.body).includes('Genuine'), String(counterPage.body).includes(counterPaper.number)], [true, true, 200, true, true]);
    // the longest name a sale at the counter can have still fits in the code; a name of neither make is told nothing
    for (const bad of ['STO-C00AA11BB22CC33D', 'STO-C00AA11BB22CC33DG', 'STO-C' + '0'.repeat(33), 'STO-c00aa11bb22cc33dd']) assert.strictEqual((await b.call('GET /store/check/:id', null, {}, { params: { id: bad } })).status, 404, bad);
    assert.deepStrictEqual([o.channel, o.status, o.buyerId, o.buyerName, o.buyerPhone, o.totalKobo, o.paidKobo, o.paidBy, o.paidMethod, o.soldByUid, o.stockTaken, o.paidAt, o.deliveredAt, b.stock('p1'), b.stock('p2')],
      ['COUNTER', 'DELIVERED', '', 'Malam Garba', '08035550000', 11500000, 11500000, 'HAND', 'CASH', 'boss', true, b.now(), b.now(), 90, 2]);
    const rec = b.db._store.get(`store_payments/HAND-${id}-00aa11bb22cc33dd`);
    assert.deepStrictEqual([rec.byUid, rec.method, rec.amountKobo, rec.open], ['boss', 'CASH', 11500000, false]);
    const inv = (await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id } })).body.invoice;
    assert.deepStrictEqual([inv.number, inv.status, inv.buyer.name, inv.deliveryMethod, inv.subtotalKobo, inv.discountKobo, inv.totalKobo, inv.balanceKobo, inv.receipts.map((r) => [r.number, r.amountKobo, r.method])],
      ['INV-000001', 'PAID', 'Malam Garba', 'COUNTER', 11500000, 0, 11500000, 0, [['RCT-000001', 11500000, 'CASH']]]);
    // the same sale sent again (a second tap, a retry) is the same sale
    const again = await sell(Object.assign({}, sale, { customerName: 'Malam Garba' }));
    assert.deepStrictEqual([again.status, again.body.orderId, b.stock('p1'), b.db._store.get('store_counters/documents').invoice], [200, id, 90, 1]);
    // the stock's history and the books know of it: goods out at cost, money into cash, the sale as income
    const moves = [...b.db._store.entries()].filter(([k, v]) => k.startsWith('store_stock_moves/') && v.ref === id).map(([, v]) => [v.productId, v.kind, v.qty, v.byUid]).sort();
    assert.deepStrictEqual(moves, [['p1', 'SOLD', -10, 'boss'], ['p2', 'SOLD', -1, 'boss']]);
    const books = (await b.call('GET /api/admin/store/books', 'boss', {}, { query: {} })).body;
    assert.strictEqual(books.balanced, true);
    assert.deepStrictEqual(books.trial.filter((r) => [1000, 4000, 5000].includes(r.code)).map((r) => [r.code, r.debitKobo, r.creditKobo]), [[1000, 11500000, 0], [4000, 0, 11500000], [5000, 9000000, 0]]);
    // nobody's app shows it (it has no buyer), and a walk-in with no name is "Walk-in customer"
    assert.deepStrictEqual((await b.call('GET /api/store/orders', 'amina')).body.orders, []);
    const anon = await sell({ items: [{ productId: 'p2', qty: 1 }], method: 'POS', reference: 'POS-7781', key: '00aa11bb22cc33ee' });
    assert.strictEqual((await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id: anon.body.orderId } })).body.invoice.buyer.name, 'Walk-in customer');
    // A DISCOUNT: the manager's and the owner's - a sales officer cannot give one; never more than the goods
    const cheap = { items: [{ productId: 'p1', qty: 2 }], method: 'CASH', discountKobo: 200000, key: '00aa11bb22cc33ff' };
    const refused = await sell(cheap, 'u_sales', 'SALES');
    assert.deepStrictEqual([refused.status, refused.body.message, b.stock('p1')], [400, 'Only a manager or the owner can give a discount', 90]);
    assert.strictEqual((await sell(Object.assign({}, cheap, { discountKobo: 0 }), 'u_sales', 'SALES')).status, 200, 'without one, the sales officer sells');
    assert.match((await sell(Object.assign({}, cheap, { discountKobo: 2400001, key: '00aa11bb22cc3400' }), 'u_manager', 'MANAGER')).body.message, /cannot be more than the goods/);
    const less = await sell(Object.assign({}, cheap, { key: '00aa11bb22cc3401' }), 'u_manager', 'MANAGER');
    const lo = b.order(less.body.orderId);
    assert.deepStrictEqual([less.status, lo.subtotalKobo, lo.discountKobo, lo.discountByUid, lo.totalKobo, lo.paidKobo], [200, 2400000, 200000, 'u_manager', 2200000, 2200000]);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id: less.body.orderId } })).body.invoice.discountKobo, 200000);
    // those who do not sell cannot: the stock keeper, the accountant, support - and of course a buyer
    for (const role of ['INVENTORY', 'ACCOUNTANT', 'SUPPORT']) assert.strictEqual((await sell(Object.assign({}, cheap, { discountKobo: 0, key: '00aa11bb22cc3402' }), 'u_x', role)).status, 403, role);
    assert.strictEqual((await sell(Object.assign({}, cheap, { discountKobo: 0, key: '00aa11bb22cc3402' }), 'amina')).status, 403);
    // A MISTAKE AT THE TILL: the shop undoes the sale - goods back into stock, the money to hand back said, Paystack asked nothing
    const undo = await b.call('POST /api/admin/store/orders/:id/cancel', 'boss', { note: 'Rang up the wrong goods' }, { params: { id } });
    assert.deepStrictEqual([undo.status, undo.body.returnByHandKobo, b.order(id).status, b.stock('p1'), b.calls.refunds.length], [200, 11500000, 'CANCELLED', 96, 0]);
    // ...but an order made in the app and already delivered is still not cancelled this way
    const inApp = build({ 'store_products/p1': product({ stock: 5 }) });
    const appId = await checkout(inApp, [{ productId: 'p1', qty: 1 }]);
    await inApp.store.onPaid(paid(appId, 5000000));
    for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) await inApp.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id: appId } });
    assert.deepStrictEqual([(await inApp.call('POST /api/admin/store/orders/:id/cancel', 'boss', { note: 'The buyer changed their mind' }, { params: { id: appId } })).status, inApp.order(appId).status, inApp.calls.refunds.length], [400, 'DELIVERED', 0]);
  });
  it('STORE-38: buying with a second pair of eyes - a purchase order asked for, decided by someone else, and received against; an expense that waits for the owner', async () => {
    const ON = Object.assign({}, CREDIT_ON, { approvals: { purchaseOrders: true, expensesAboveKobo: 5000000 } });
    const b = build({ 'store_products/p1': product({ title: 'Rice', stock: 0, unit: 'bag' }), 'store_products/p2': product({ title: 'Sugar', stock: 0 }) }, { settings: ON });
    const as = (who, route, body, params) => b.call(route, who === 'boss' ? 'boss' : 'u_' + who.toLowerCase(), body || {}, Object.assign(params ? { params } : {}, who === 'boss' ? {} : { role: who }));
    const sid = (await as('boss', 'POST /api/admin/store/suppliers', { name: 'Kano Grains Ltd' })).body.id;
    const other = (await as('boss', 'POST /api/admin/store/suppliers', { name: 'Another Supplier' })).body.id;
    const po = (id) => b.db._store.get(`store_purchase_orders/${id}`);
    const want = { supplierId: sid, lines: [{ productId: 'p1', qty: 20, unitCostKobo: 900000 }], note: 'Stock for January', key: 'a1a1a1a1' };
    // ASKED FOR: nothing moves - no stock, nothing owed, no number yet
    const asked = await as('INVENTORY', 'POST /api/admin/store/purchase-orders', want);
    const id = asked.body.id;
    assert.deepStrictEqual([asked.status, po(id).state, po(id).number, po(id).requestedBy, po(id).totalKobo, po(id).lines[0].title, b.stock('p1')], [200, 'REQUESTED', undefined, 'u_inventory', 18000000, 'Rice', 0]);
    assert.strictEqual((await as('INVENTORY', 'POST /api/admin/store/purchase-orders', want)).body.id, id, 'the same request sent again is the same request');
    assert.strictEqual((await as('INVENTORY', 'POST /api/admin/store/purchase-orders', Object.assign({}, want, { lines: [], key: 'a2a2a2a2' }))).status, 400);
    // with the rule on, goods are not received without an approved order (by anyone but the owner) - and not against one still waiting
    const receive = (who, body) => as(who, 'POST /api/admin/store/purchases', Object.assign({ supplierId: sid, invoiceRef: 'KG-0091', lines: [{ productId: 'p1', qty: 18, unitCostKobo: 950000 }] }, body));
    assert.match((await receive('INVENTORY', { key: 'b1b1b1b1' })).body.message, /received against an approved purchase order/);
    assert.match((await receive('INVENTORY', { key: 'b1b1b1b1', orderId: id })).body.message, /Only an approved purchase order/);
    assert.strictEqual(b.stock('p1'), 0);
    // DECIDED BY SOMEONE ELSE: the stock keeper cannot decide at all; a manager cannot approve what they asked for themselves; a refusal says why
    assert.strictEqual((await as('INVENTORY', 'POST /api/admin/store/purchase-orders/:id/decide', { action: 'approve' }, { id })).status, 403);
    const own = (await as('MANAGER', 'POST /api/admin/store/purchase-orders', Object.assign({}, want, { key: 'c1c1c1c1' }))).body.id;
    assert.match((await as('MANAGER', 'POST /api/admin/store/purchase-orders/:id/decide', { action: 'approve' }, { id: own })).body.message, /someone else has to approve it/);
    assert.strictEqual((await as('MANAGER', 'POST /api/admin/store/purchase-orders/:id/decide', { action: 'reject', note: '' }, { id })).status, 400);
    assert.strictEqual((await as('MANAGER', 'POST /api/admin/store/purchase-orders/:id/decide', { action: 'approve' }, { id })).status, 200);
    assert.strictEqual((await as('MANAGER', 'POST /api/admin/store/purchase-orders/:id/decide', { action: 'approve' }, { id })).status, 200, 'said twice');
    assert.deepStrictEqual([po(id).state, po(id).number, po(id).decidedBy, b.db._store.get('store_counters/documents').po, b.stock('p1')], ['APPROVED', 'PO-000001', 'u_manager', 1, 0], 'approved: it has its number; still nothing has moved');
    assert.strictEqual((await as('boss', 'POST /api/admin/store/purchase-orders/:id/decide', { action: 'approve' }, { id: own })).status, 200, 'the owner approves the manager\'s');
    assert.strictEqual(po(own).number, 'PO-000002');
    // THE GOODS ARRIVE: received against the order - what actually came, at what it actually cost - once
    assert.match((await receive('INVENTORY', { key: 'b2b2b2b2', orderId: id, supplierId: other })).body.message, /for another supplier/);
    assert.match((await receive('INVENTORY', { key: 'b2b2b2b2', orderId: id, lines: [{ productId: 'p2', qty: 1, unitCostKobo: 1 }] })).body.message, /not on the purchase order/);
    const got = await receive('INVENTORY', { key: 'b3b3b3b3', orderId: id });
    const pur = b.db._store.get(`store_purchases/${got.body.id}`);
    assert.deepStrictEqual([got.status, po(id).state, po(id).purchaseId, pur.grnNo, pur.orderId, pur.orderNumber, pur.totalKobo, pur.byUid, b.stock('p1'), b.db._store.get('store_products/p1').costKobo],
      [200, 'RECEIVED', got.body.id, 'GRN-000001', id, 'PO-000001', 17100000, 'u_inventory', 18, 950000], '18 of the 20 came, at 9,500 each: that is what is in stock and what is owed');
    assert.strictEqual((await receive('INVENTORY', { key: 'b3b3b3b3', orderId: id })).body.id, got.body.id, 'the same entry again');
    assert.match((await receive('INVENTORY', { key: 'b4b4b4b4', orderId: id })).body.message, /already been received/);
    assert.strictEqual(b.stock('p1'), 18);
    // an approved order nothing came for can be cancelled, with the reason; the owner may still receive without an order
    assert.strictEqual((await as('MANAGER', 'POST /api/admin/store/purchase-orders/:id/decide', { action: 'cancel', note: 'Supplier has none' }, { id: own })).status, 200);
    assert.match((await receive('INVENTORY', { key: 'b5b5b5b5', orderId: own })).body.message, /Only an approved purchase order/);
    assert.strictEqual((await receive('boss', { key: 'b6b6b6b6', lines: [{ productId: 'p2', qty: 5, unitCostKobo: 400000 }] })).status, 200);
    assert.deepStrictEqual((await as('ACCOUNTANT', 'GET /api/admin/store/purchase-orders')).body.orders.map((o) => [o.number, o.state]).sort(), [['PO-000001', 'RECEIVED'], ['PO-000002', 'CANCELLED']]);

    // AN EXPENSE THAT WAITS: from 50,000 naira up, recorded by the accountant, it is not in the accounts until the owner approves it
    const spend = (who, body) => as(who, 'POST /api/admin/store/expenses', Object.assign({ kind: 'RENT', method: 'CASH', note: 'Shop rent' }, body));
    const booksOf = async () => { const r = await b.call('GET /api/admin/store/books', 'boss', {}, { query: {} }); return [r.body.balanced, r.body.trial.filter((x) => x.code >= 6000 && x.code < 7000).reduce((s, x) => s + x.debitKobo, 0)]; };
    const small = await spend('ACCOUNTANT', { amountKobo: 4999900, key: 'e1e1e1e1' });
    const big = await spend('ACCOUNTANT', { amountKobo: 5000000, key: 'e2e2e2e2' });
    const mine = await spend('boss', { amountKobo: 9000000, key: 'e3e3e3e3' });
    assert.deepStrictEqual([small.body.state, big.body.state, mine.body.state], ['APPROVED', 'PENDING', 'APPROVED'], 'under the limit, or the owner\'s own: at once');
    assert.deepStrictEqual(await booksOf(), [true, 13999900], 'the one that waits is not counted');
    assert.strictEqual((await as('ACCOUNTANT', 'POST /api/admin/store/expenses/:id/decide', { action: 'approve' }, { id: big.body.id })).status, 403, 'not by the one who recorded it - the owner\'s alone');
    assert.strictEqual((await as('MANAGER', 'POST /api/admin/store/expenses/:id/decide', { action: 'approve' }, { id: big.body.id })).status, 403);
    assert.strictEqual((await as('boss', 'POST /api/admin/store/expenses/:id/decide', { action: 'reject', note: '' }, { id: big.body.id })).status, 400);
    assert.strictEqual((await as('boss', 'POST /api/admin/store/expenses/:id/decide', { action: 'approve' }, { id: big.body.id })).status, 200);
    assert.deepStrictEqual(await booksOf(), [true, 18999900], 'approved: now it is');
    assert.strictEqual((await as('boss', 'POST /api/admin/store/expenses/:id/decide', { action: 'reject', note: 'No' }, { id: small.body.id })).status, 400, 'one that was never waiting is not decided');
    const no = await spend('ACCOUNTANT', { amountKobo: 7000000, key: 'e4e4e4e4' });
    await as('boss', 'POST /api/admin/store/expenses/:id/decide', { action: 'reject', note: 'Not agreed' }, { id: no.body.id });
    assert.deepStrictEqual([b.db._store.get(`store_expenses/${no.body.id}`).state, (await booksOf())[1], (await as('ACCOUNTANT', 'GET /api/admin/store/expenses')).body.expenses.map((e) => e.state).sort()], ['REJECTED', 18999900, ['APPROVED', 'APPROVED', 'APPROVED', 'REJECTED']]);
    // with neither rule set (as a shop starts), nothing waits and goods are received as before
    const plain = build({ 'store_products/p1': product({ stock: 0 }) }, { settings: CREDIT_ON });
    const s2 = (await plain.call('POST /api/admin/store/suppliers', 'boss', { name: 'Plain Supplier' })).body.id;
    assert.strictEqual((await plain.call('POST /api/admin/store/purchases', 'u_inventory', { supplierId: s2, lines: [{ productId: 'p1', qty: 1, unitCostKobo: 100 }], key: 'f1f1f1f1' }, { role: 'INVENTORY' })).status, 200);
    assert.strictEqual((await plain.call('POST /api/admin/store/expenses', 'u_accountant', { kind: 'RENT', method: 'CASH', note: 'Shop rent', amountKobo: 900000000, key: 'f2f2f2f2' }, { role: 'ACCOUNTANT' })).body.state, 'APPROVED');
    assert.deepStrictEqual(plain.store._.cleanSettings({}).approvals, { purchaseOrders: false, expensesAboveKobo: null });
  });
  it('STORE-39: a product\'s code, and the bank account against the bank\'s statement', async () => {
    const b = build({ 'store_products/p1': product({ title: 'Rice', stock: 50 }) }, { settings: CREDIT_ON });
    const boss = (route, body, extra) => b.call(route, 'boss', body || {}, extra);
    const base = { title: 'Sugar 50kg', priceKobo: 7800000, stock: 5, images: [], unit: 'bag', unitSize: 1, minQty: 1 };
    // A CODE: upper case as kept; only what a code may hold; one code, one product; never told to buyers' apps
    assert.match((await boss('POST /api/admin/store/products', Object.assign({}, base, { sku: 'bad code!' }))).body.message, /may hold only letters, digits/);
    const made = await boss('POST /api/admin/store/products', Object.assign({}, base, { sku: '6151234500012' }));
    assert.strictEqual(made.status, 200);
    assert.strictEqual(b.db._store.get(`store_products/${made.body.id}`).sku, '6151234500012');
    assert.match((await boss('POST /api/admin/store/products', Object.assign({}, base, { title: 'Other', sku: '6151234500012' }))).body.message, /Another product already has that code/);
    assert.strictEqual((await boss('PUT /api/admin/store/products/:id', Object.assign({}, base, { sku: 'sug-50' }), { params: { id: made.body.id } })).status, 200, 'its own product may be saved again, and its code changed');
    assert.strictEqual(b.db._store.get(`store_products/${made.body.id}`).sku, 'SUG-50');
    assert.match((await boss('PUT /api/admin/store/products/:id', Object.assign({}, product({ title: 'Rice' }), { sku: 'SUG-50' }), { params: { id: 'p1' } })).body.message, /Another product already has that code/);
    assert.strictEqual((await boss('POST /api/admin/store/products', Object.assign({}, base, { title: 'No code' }))).status, 200, 'a code is optional - any number of products may have none');
    assert.strictEqual((await boss('POST /api/admin/store/products', Object.assign({}, base, { title: 'No code either' }))).status, 200);
    assert.deepStrictEqual((await boss('GET /api/admin/store/products')).body.products.filter((p) => p.sku).map((p) => p.sku), ['SUG-50']);
    assert.ok(!JSON.stringify((await b.call('GET /api/store/products', 'amina', {}, { query: {} })).body).includes('SUG-50'));

    // THE BANK: what the books show moving through the bank account, each tickable as seen on the statement
    const s = build({ 'store_products/p1': product({ stock: 50, priceKobo: 5000000 }) }, { settings: CREDIT_ON });
    const own = (route, body, extra) => s.call(route, 'boss', body || {}, extra);
    await own('POST /api/admin/store/counter-sale', { items: [{ productId: 'p1', qty: 2 }], method: 'TRANSFER', reference: 'GTB-1', key: '00aa11bb22cc33dd' });   // 100,000 into the bank
    await own('POST /api/admin/store/counter-sale', { items: [{ productId: 'p1', qty: 1 }], method: 'CASH', key: '00aa11bb22cc33ee' });                         // 50,000 into the till: not the bank's
    await own('POST /api/admin/store/expenses', { kind: 'RENT', method: 'TRANSFER', reference: 'GTB-2', note: 'Shop rent', amountKobo: 3000000, key: 'e1e1e1e1' });   // 30,000 out of the bank
    const bank = async () => (await s.call('GET /api/admin/store/bank', 'boss', {}, { query: {} })).body;
    let now = await bank();
    assert.deepStrictEqual([now.bookKobo, now.seenKobo, now.notSeenInKobo, now.notSeenOutKobo, now.rows.map((r) => [r.inKobo, r.outKobo, r.seen]).sort((a, c) => c[0] - a[0])], [7000000, 0, 10000000, 3000000, [[10000000, 0, false], [0, 3000000, false]]]);
    const books = (await s.call('GET /api/admin/store/books', 'boss', {}, { query: {} })).body;
    assert.strictEqual(books.trial.find((r) => r.code === 1010).debitKobo - books.trial.find((r) => r.code === 1010).creditKobo, now.bookKobo, 'the same figure as the bank account in the books');
    // tick the money that came in: seen on the statement
    const inRow = now.rows.find((r) => r.inKobo > 0);
    assert.strictEqual((await own('POST /api/admin/store/bank/tick', { key: 'not-a-key', seen: true })).status, 400);
    assert.strictEqual((await own('POST /api/admin/store/bank/tick', { key: inRow.key, seen: true })).status, 200);
    now = await bank();
    assert.deepStrictEqual([now.bookKobo, now.seenKobo, now.notSeenInKobo, now.notSeenOutKobo, now.rows.find((r) => r.key === inRow.key).seen], [7000000, 10000000, 0, 3000000, true], 'a tick changes nothing in the books');
    await own('POST /api/admin/store/bank/tick', { key: inRow.key, seen: false });
    assert.strictEqual((await bank()).seenKobo, 0, 'and can be taken off');
    // two movements alike in everything still have a key each
    await own('POST /api/admin/store/funds', { kind: 'BANK_DEPOSIT', note: 'Cash to bank', amountKobo: 1000000, key: 'f1f1f1f1' });
    await own('POST /api/admin/store/funds', { kind: 'BANK_DEPOSIT', note: 'Cash to bank', amountKobo: 1000000, key: 'f2f2f2f2' });
    const keys = (await bank()).rows.map((r) => r.key);
    assert.strictEqual(new Set(keys).size, keys.length);
    // who: the accountant ticks; the manager reads; the sales officer sees none of it
    assert.strictEqual((await s.call('POST /api/admin/store/bank/tick', 'u_a', { key: inRow.key, seen: true }, { role: 'ACCOUNTANT' })).status, 200);
    assert.deepStrictEqual([(await s.call('GET /api/admin/store/bank', 'u_m', {}, { query: {}, role: 'MANAGER' })).status, (await s.call('POST /api/admin/store/bank/tick', 'u_m', { key: inRow.key, seen: false }, { role: 'MANAGER' })).status, (await s.call('GET /api/admin/store/bank', 'u_s', {}, { query: {}, role: 'SALES' })).status], [200, 403, 403]);
  });
  it('STORE-40: a discount code - worked out by the server, off the goods only, within the company\'s bounds, once per buyer, and counted when the order is sold', async () => {
    const b = build({ 'store_products/p1': product({ stock: 100, priceKobo: 5000000 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    const save = (body, uid = 'boss', extra) => b.call('POST /api/admin/store/coupons', uid, body, extra);
    const quote = (uid, items, coupon) => b.call('POST /api/store/quote', uid, { items, delivery: { method: 'PICKUP' }, coupon });
    const two = [{ productId: 'p1', qty: 2 }], one = [{ productId: 'p1', qty: 1 }];
    const buy = (uid, items, coupon, over) => b.call('POST /api/store/checkout', uid, Object.assign({ items, delivery: { method: 'PICKUP' }, name: 'Amina Bello', phone: '08031234567', coupon }, over), { email: uid + '@example.com' });
    const coupon = (code) => b.db._store.get(`store_coupons/${code}`);
    // the company makes a code: 10% off, goods of 60,000 or more, at most 8,000 off, three orders in all
    for (const bad of [{ code: 'X', kind: 'PERCENT', value: 10 }, { code: 'JAN10', kind: 'PERCENT', value: 95 }, { code: 'JAN10', kind: '', value: 10 }, { code: 'JAN10', kind: 'AMOUNT', value: 0 }, { code: 'JAN10', kind: 'PERCENT', value: 10, startsOn: '2027-02-01', endsOn: '2027-01-01' }]) assert.strictEqual((await save(bad)).status, 400, JSON.stringify(bad));
    assert.strictEqual((await save({ code: 'jan10', kind: 'PERCENT', value: 10, minSubtotalKobo: 6000000, maxDiscountKobo: 800000, maxUses: 3, note: 'January' })).status, 200);
    assert.deepStrictEqual([coupon('JAN10').value, coupon('JAN10').uses, coupon('JAN10').createdBy], [10, 0, 'boss']);
    assert.strictEqual((await save({ code: 'JAN10', kind: 'PERCENT', value: 10 }, 'u_sales', { role: 'SALES' })).status, 403, 'not a sales officer\'s to make');
    // PRICED: off the goods; the total comes down; what cannot be used is said and takes nothing off
    const q = (await quote('amina', two, 'jan10')).body;
    assert.deepStrictEqual([q.subtotalKobo, q.discountKobo, q.totalKobo, q.coupon, q.couponProblem], [10000000, 800000, 9200000, 'JAN10', ''], '10% of 100,000 is 10,000 - held to the 8,000 the company set');
    const small = (await quote('amina', one, 'JAN10')).body;
    assert.deepStrictEqual([small.discountKobo, small.totalKobo, /for orders of ₦60,000 or more/.test(small.couponProblem)], [0, 5000000, true]);
    assert.deepStrictEqual([(await quote('amina', two, 'NOPE99')).body.couponProblem, (await quote('amina', two, '')).body.couponProblem, (await quote('amina', two)).body.discountKobo], ['That discount code is not one of ours', '', 0]);
    // ORDERED: a code that cannot be used stops the order (it is not quietly dropped); a good one is on the order, and Paystack is asked for the discounted total
    assert.deepStrictEqual([(await buy('amina', one, 'JAN10')).status, (await buy('amina', two, 'NOPE99')).status], [400, 400]);
    assert.strictEqual((await buy('amina', two, 'JAN10', { expectTotalKobo: 10000000 })).status, 409, 'the app showed the undiscounted total');
    const made = await buy('amina', two, 'JAN10', { expectTotalKobo: 9200000 });
    const id = made.body.orderId, o = b.order(id);
    assert.deepStrictEqual([made.status, made.body.totalKobo, o.subtotalKobo, o.discountKobo, o.coupon, o.totalKobo, b.calls.paystack[b.calls.paystack.length - 1].body.amount, coupon('JAN10').uses], [200, 9200000, 10000000, 800000, 'JAN10', 9200000, 9200000, 0], 'not paid yet: nothing used up');
    // while that order is unpaid she cannot put the code on another
    assert.match((await quote('amina', two, 'JAN10')).body.couponProblem, /unpaid order with that discount code/);
    // paying less than the discounted total is not paying; the right amount sells it, and the code is used - once, however often it is told
    await b.store.onPaid(paid(id, 9200000)); await b.store.onPaid(paid(id, 9200000));
    assert.deepStrictEqual([b.order(id).status, coupon('JAN10').uses, b.db._store.get(`store_coupon_uses/${id}`).code, b.db._store.get(`store_coupon_uses/${id}`).buyerId], ['PAID', 1, 'JAN10', 'amina']);
    const inv = (await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id } })).body.invoice;
    assert.deepStrictEqual([inv.subtotalKobo, inv.discountKobo, inv.totalKobo, inv.paidKobo, inv.balanceKobo], [10000000, 800000, 9200000, 9200000, 0]);
    const books = (await b.call('GET /api/admin/store/books', 'boss', {}, { query: {} })).body;
    assert.deepStrictEqual([books.balanced, books.trial.find((r) => r.code === 4000).creditKobo], [true, 9200000], 'the sale is what was actually charged');
    // ONCE PER BUYER; another buyer may use it; and when the company's count is reached it is used up
    assert.strictEqual((await quote('amina', two, 'JAN10')).body.couponProblem, 'You have already used that discount code');
    for (const uid of ['musa', 'zainab']) { const r = await buy(uid, two, 'JAN10'); assert.strictEqual(r.status, 200, uid); await b.store.onPaid(paid(r.body.orderId, 9200000)); }
    assert.deepStrictEqual([coupon('JAN10').uses, (await quote('bala', two, 'JAN10')).body.couponProblem], [3, 'That discount code has been used up']);
    // changing a code keeps its count; switched off, or out of its days, it is not usable
    await save({ code: 'JAN10', kind: 'PERCENT', value: 10, maxUses: 10, active: false });
    assert.deepStrictEqual([coupon('JAN10').uses, (await quote('bala', two, 'JAN10')).body.couponProblem], [3, 'That discount code is not one of ours']);
    await save({ code: 'LATER', kind: 'AMOUNT', value: 500000, startsOn: '2099-01-01' });
    await save({ code: 'GONE', kind: 'AMOUNT', value: 500000, endsOn: '2020-01-01' });
    assert.deepStrictEqual([(await quote('bala', two, 'LATER')).body.couponProblem, (await quote('bala', two, 'GONE')).body.couponProblem], ['That discount code has not started yet', 'That discount code has ended']);
    // a fixed amount is never more than the goods, and never touches delivery; an unpaid order uses nothing
    await save({ code: 'BIG', kind: 'AMOUNT', value: 900000000 });
    const all = (await quote('bala', one, 'BIG')).body;
    assert.deepStrictEqual([all.discountKobo, all.totalKobo], [5000000, 0]);
    assert.match((await buy('bala', one, 'BIG')).body.message, /comes to nothing with that discount code/, 'and an order for nothing is not made in the app');
    await save({ code: 'FIVE', kind: 'AMOUNT', value: 500000 });
    const unpaid = await buy('bala', two, 'FIVE');
    b.tick(3 * 86400000); await b.store.sweep();
    assert.deepStrictEqual([b.order(unpaid.body.orderId).status, coupon('FIVE').uses, (await quote('bala', two, 'FIVE')).body.discountKobo], ['EXPIRED', 0, 500000], 'never paid for: the code is still hers to use');
    // on credit, the discounted total is what is owed
    const onTick = await buy('amina', two, 'FIVE', { pay: 'CREDIT' });
    assert.deepStrictEqual([onTick.status, b.order(onTick.body.orderId).totalKobo, b.db._store.get('store_buyers/amina').owedKobo, coupon('FIVE').uses], [200, 9500000, 9500000, 1]);
    // goods returned from a discounted order are worth what was paid for them
    const r = build({ 'store_products/p1': product({ stock: 100, priceKobo: 5000000 }) }, { settings: Object.assign({}, CREDIT_ON, { returns: { enabled: true, days: 7 } }), refundAnswers: ['processed'] });
    await r.call('POST /api/admin/store/coupons', 'boss', { code: 'TEN', kind: 'PERCENT', value: 10 });
    const rid = (await r.call('POST /api/store/checkout', 'amina', { items: two, delivery: { method: 'PICKUP' }, name: 'Amina Bello', phone: '08031234567', coupon: 'TEN' }, { email: 'a@example.com' })).body.orderId;
    await r.store.onPaid(paid(rid, 9000000));
    for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) await r.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id: rid } });
    await r.call('POST /api/store/orders/:id/return', 'amina', { items: [{ productId: 'p1', qty: 1 }], reason: 'DAMAGED', note: 'Cracked screen' }, { params: { id: rid } });
    assert.strictEqual(r.db._store.get(`store_returns/${r.order(rid).returnId}`).items[0].lineKobo, 4500000, 'one of two phones bought at 10% off: 45,000, not 50,000');
  });

  it('STORE-41: a pack with a run of sizes - its sizes and colours are on the product, shown to buyers, found by search, and in the phones\' catalogue', async () => {
    const b = build({}, { settings: CREDIT_ON });
    const base = { title: 'Men\'s sandals', priceKobo: 24000000, stock: 8, images: [], unit: 'bag', unitSize: 60, minQty: 1 };
    const made = await b.call('POST /api/admin/store/products', 'boss', Object.assign({}, base, { sizes: ' 36 - 41 ', colours: ['Black', ' Brown ', 'Black', ''] }));
    assert.strictEqual(made.status, 200);
    const kept = b.db._store.get(`store_products/${made.body.id}`);
    assert.deepStrictEqual([kept.sizes, kept.colours], ['36 - 41', ['Black', 'Brown']], 'tidied: no spaces around, no colour twice, none empty');
    // the same goods in another run of sizes is another product, with its own price and stock
    await b.call('POST /api/admin/store/products', 'boss', Object.assign({}, base, { title: 'Men\'s sandals (large)', sizes: '40 - 45', colours: 'Black, White', priceKobo: 27000000, stock: 3 }));
    await b.call('POST /api/admin/store/products', 'boss', Object.assign({}, base, { title: 'Sugar', unit: 'bag', unitSize: 1 }));
    assert.strictEqual((await b.call('POST /api/admin/store/products', 'boss', Object.assign({}, base, { colours: Array.from({ length: 13 }, (_, i) => 'C' + i) }))).status, 400);
    const list = (await b.call('GET /api/store/products', 'amina', {}, { query: {} })).body.products;
    const one = list.find((p) => p.id === made.body.id), big = list.find((p) => p.sizes === '40 - 45'), plain = list.find((p) => p.title === 'Sugar');
    assert.deepStrictEqual([one.sizes, one.colours, one.unitSize, one.priceKobo / one.unitSize, big.colours, big.stock, plain.sizes, plain.colours], ['36 - 41', ['Black', 'Brown'], 60, 400000, ['Black', 'White'], 3, '', []], '60 pairs in the bag: 4,000 naira a pair');
    // found by a size or a colour
    const find = async (q) => (await b.call('GET /api/store/products', 'amina', {}, { query: { q } })).body.products.map((p) => p.sizes).sort();
    assert.deepStrictEqual([await find('45'), await find('brown'), await find('black')], [['40 - 45'], ['36 - 41'], ['36 - 41', '40 - 45']]);
    // and in what the phones read
    await b.store._.publishCatalogue();
    assert.deepStrictEqual(JSON.parse(b.db._store.get('store_public/goods_0').json).filter((p) => p.sizes).map((p) => [p.sizes, p.colours.length]).sort(), [['36 - 41', 2], ['40 - 45', 2]]);
  });
  it('STORE-42: returns and refunds, in full - asked again or taken back by the buyer; the company chooses how the money goes back, with evidence; goods into stock only when fit; the books follow', async () => {
    const ON = Object.assign({}, SETTINGS, { returns: { enabled: true, days: 7 } });
    const docs = () => ({ 'store_products/p1': product({ stock: 20, costKobo: 3000000 }), 'store_buyers/amina': trader() });
    const status = (b, id, to) => b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id } });
    const deliver = async (b, id) => { for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) assert.strictEqual((await status(b, id, to)).status, 200, to); };
    const buyer = (b, id, what, body, uid = 'amina') => b.call(`POST /api/store/orders/:id/return${what}`, uid, body || {}, { params: { id } });
    const admin = (b, ret, what, body, who = 'boss', role) => b.call(`POST /api/admin/store/goods-returns/:id/${what}`, who, body || {}, Object.assign({ params: { id: ret } }, role ? { role } : {}));
    const ret = (b, id) => b.db._store.get(`store_returns/${id}`);
    const refunds = async (b, uid = 'amina') => (await b.call('GET /api/store/refunds', uid)).body.refunds;
    const kinds = async (b, uid = 'amina') => (await b.call('GET /api/store/notices', uid)).body.notices.map((n) => n.kind);
    const moves = (b) => [...b.db._store.entries()].filter(([k]) => k.startsWith('store_stock_moves/')).map(([, v]) => v);
    const acc = async (b) => { const books = (await b.call('GET /api/admin/store/books', 'boss')).body; assert.strictEqual(books.balanced, true); return (code) => { const r = books.trial.find((x) => x.code === code) || { debitKobo: 0, creditKobo: 0 }; return r.debitKobo - r.creditKobo; }; };
    const want = { items: [{ productId: 'p1', qty: 1 }], reason: 'WRONG_SIZE', note: 'These are size 40, I ordered 36', photos: [], videos: ['https://pub-x.r2.dev/store/return-videos/202612/v.mp4', 'https://pub-x.r2.dev/store/return-videos/202612/w.mp4', 'https://elsewhere.example/x.mp4'] };
    const g = build().guards;
    assert.deepStrictEqual([g['POST /api/store/return-video'], g['POST /api/store/orders/:id/return/cancel'], g['POST /api/store/orders/:id/return/sent'], g['GET /api/store/refunds']], [['payLimit', 'auth', 'rawVideo'], ['payLimit', 'auth'], ['payLimit', 'auth'], ['readLimit', 'auth']]);
    // NO ROUTE OF A BUYER'S gives money back or says that it was: the only ones that do are the company's
    assert.deepStrictEqual(Object.keys(g).filter((n) => /refund|received$/.test(n) && !n.includes('/api/admin/') && n.startsWith('POST')), ['POST /api/store/orders/:id/received']);

    // ---- a short video: what the bytes are decides; one is kept with a request
    const b = build(docs(), { settings: ON });
    const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(40)]);
    const up = await b.call('POST /api/store/return-video', 'amina', mp4);
    assert.deepStrictEqual([up.status, /^https:\/\/pub-x\.r2\.dev\/store\/return-videos\/\d{6}\/[0-9a-f]{32}\.mp4$/.test(up.body.url), b.calls.puts[0].type], [200, true, 'video/mp4']);
    assert.match((await b.call('POST /api/store/return-video', 'amina', Buffer.from('this is not a video at all'))).body.message, /MP4 or WebM/);
    assert.match((await b.call('POST /api/store/return-video', 'amina', Buffer.concat([mp4, Buffer.alloc(15 * 1024 * 1024)]))).body.message, /too big/);

    // ---- paid through Paystack; the buyer asks, takes it back, asks again
    const id = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    await b.store.onPaid(paid(id, 10000000)); await deliver(b, id);
    assert.match((await buyer(b, id, '/cancel')).body.message, /no return on this order/);
    assert.strictEqual((await buyer(b, id, '', want)).status, 200);
    const first = b.order(id).returnId;
    assert.deepStrictEqual([ret(b, first).reason, ret(b, first).videos, (await kinds(b)).filter((k) => k === 'RETURN_REQUESTED').length], ['WRONG_SIZE', ['https://pub-x.r2.dev/store/return-videos/202612/v.mp4'], 1]);
    assert.deepStrictEqual(await refunds(b), [], 'asking for a return is not a refund');
    assert.strictEqual((await buyer(b, id, '/cancel', {}, 'musa')).status, 404, 'only its own buyer');
    assert.match((await buyer(b, id, '/sent', { carrier: 'GIG' })).body.message, /has not been approved/);
    const off = await buyer(b, id, '/cancel');
    assert.deepStrictEqual([off.status, off.body.order.ret.status, off.body.order.returnBy > 0, ret(b, first).status, (await buyer(b, id, '/cancel')).status], [200, 'CANCELLED', true, 'CANCELLED', 200]);
    assert.match((await admin(b, first, 'decide', { action: 'approve' })).body.message, /already been dealt with/, 'a request that was taken back cannot be approved');
    assert.strictEqual((await buyer(b, id, '', want)).status, 200);
    const rid = b.order(id).returnId;
    assert.deepStrictEqual([rid !== first, b.order(id).returnTries, ret(b, rid).status], [true, 2, 'REQUESTED']);
    assert.match((await buyer(b, id, '', want)).body.message, /already been asked for/, 'never two at once for the same goods');

    // ---- only the company's people who handle money complete it: not the buyer, not support
    await admin(b, rid, 'decide', { action: 'approve' }, 'u_support', 'SUPPORT');
    assert.strictEqual(ret(b, rid).status, 'APPROVED', 'support answers a request');
    assert.match((await buyer(b, id, '/cancel')).body.message, /can no longer be cancelled here/, 'once answered, it is not the buyer\'s to take back');
    assert.strictEqual(ret(b, rid).status, 'APPROVED');
    const sentBack = await buyer(b, id, '/sent', { carrier: 'GIG Logistics', tracking: 'WB-123' });
    assert.deepStrictEqual([sentBack.status, sentBack.body.order.ret.sentBack, ret(b, rid).sentBack.tracking, (await buyer(b, id, '/sent', {})).status], [200, true, 'WB-123', 400]);
    for (const [who, role] of [['amina', undefined], ['u_support', 'SUPPORT'], ['u_sales', 'SALES']]) {
      assert.strictEqual((await admin(b, rid, 'received', { restock: true }, who, role)).status, 403, who);
      assert.strictEqual((await admin(b, rid, 'refunded', { method: 'CASH', confirmed: true, receivedBy: 'Amina' }, who, role)).status, 403, who);
    }
    assert.deepStrictEqual([ret(b, rid).status, b.stock('p1'), b.calls.refunds.length], ['APPROVED', 18, 0], 'and nothing moved');

    // ---- the company chooses to return it itself (a bank transfer), part of it, for goods not fit to sell again
    assert.match((await admin(b, rid, 'received', { refundBy: 'BANANA' })).body.message, /Choose how the money goes back/);
    assert.match((await admin(b, rid, 'received', { refundBy: 'HAND', refundKobo: 5000100 })).body.message, /No more than ₦50,000/);
    const got = await admin(b, rid, 'received', { restock: false, refundBy: 'HAND', refundKobo: 3000000, note: 'Worn, cannot be sold again' });
    assert.deepStrictEqual([got.status, got.body.way, got.body.handKobo, ret(b, rid).status, ret(b, rid).refundBy, b.calls.refunds.length, b.stock('p1')], [200, 'HAND', 3000000, 'REFUND_DUE', 'HAND', 0, 18], 'Paystack is not asked; unfit goods do not go back into stock');
    assert.deepStrictEqual(moves(b).filter((m) => m.kind.startsWith('RETURNED')).map((m) => [m.kind, m.qty, m.count, m.valueKobo, m.ref]), [['RETURNED_UNSELLABLE', 0, 1, 0, id]], 'written down apart');
    assert.strictEqual((await admin(b, rid, 'received', { restock: false, refundBy: 'HAND' })).status, 400, 'the same again gives back nothing more');
    // owed back, not yet given: the buyer sees it pending - and nothing of how the company will send it
    assert.deepStrictEqual(await refunds(b), [{ reference: rid, orderId: id, why: 'RETURN', amountKobo: 3000000, offDebtKobo: 0, status: 'PENDING', at: b.now(), askedAt: b.now() }]);
    let a = await acc(b);
    assert.deepStrictEqual([a(1020), a(1010), a(1000), a(2100), a(4900)], [10000000, 0, 0, -3000000, 3000000], 'owed back: not yet out of any account');
    // recording it: a person's word that it was done, to whom, and the evidence
    const good = { method: 'TRANSFER', reference: 'GTB-778', confirmed: true, bankName: 'GTBank', accountName: 'Amina Bello', accountNumber: '0123 456 789', note: 'Sent from the shop account', proof: 'https://pub-x.r2.dev/store/products/202612/slip.jpg' };
    for (const [over, words] of [[{ confirmed: false }, /Confirm that the money has really reached/], [{ method: 'POS' }, /bank transfer or in cash/], [{ bankName: '' }, /Write the bank and the name/], [{ accountNumber: '12345' }, /ten digits/],
      [{ paidOn: '2999-01-01' }, /not a day up to today/], [{ proof: 'https://elsewhere.example/slip.jpg' }, /uploaded from this page/], [{ reference: '' }, /reference/], [{ method: 'CASH' }, /person the cash was handed to/]]) {
      const r = await admin(b, rid, 'refunded', Object.assign({}, good, over)); assert.strictEqual(r.status, 400, JSON.stringify(over)); assert.match(r.body.message, words);
    }
    assert.strictEqual(ret(b, rid).status, 'REFUND_DUE');
    assert.strictEqual((await admin(b, rid, 'refunded', good)).status, 200);
    const given = Object.assign({}, ret(b, rid).given);
    assert.deepStrictEqual([ret(b, rid).status, given.method, given.bankName, given.accountName, given.accountLast4, given.reference, given.amountKobo, given.byUid, given.proof], ['REFUNDED', 'TRANSFER', 'GTBank', 'Amina Bello', '6789', 'GTB-778', 3000000, 'boss', good.proof]);
    assert.ok(![...b.db._store.values()].some((v) => JSON.stringify(v).includes('0123456789')), 'the whole account number is kept nowhere');
    b.tick(60000);
    assert.strictEqual((await admin(b, rid, 'refunded', Object.assign({}, good, { reference: 'OTHER-1' }))).status, 200, 'said twice');
    assert.deepStrictEqual(ret(b, rid).given, given, 'and recorded once');
    const mine = await refunds(b);
    assert.deepStrictEqual([mine.length, mine[0].status, mine[0].amountKobo, Object.keys(mine[0]).sort()], [1, 'REFUNDED', 3000000, ['amountKobo', 'askedAt', 'at', 'offDebtKobo', 'orderId', 'reference', 'status', 'why']], 'no bank, no method, nobody\'s name');
    assert.deepStrictEqual(await refunds(b, 'musa'), [], 'and only one\'s own');
    assert.deepStrictEqual((await kinds(b)).filter((k) => /^RETURN_/.test(k)).sort(), ['RETURN_APPROVED', 'RETURN_RECEIVED', 'RETURN_REFUNDED', 'RETURN_REQUESTED', 'RETURN_REQUESTED']);
    a = await acc(b);
    assert.deepStrictEqual([a(1020), a(1010), a(1000), a(2100), a(4900), a(1200), a(5000)], [10000000, -3000000, 0, 0, 3000000, -6000000, 6000000], 'out of the bank; the unfit goods come back into no account - what the two sold cost stays in cost of sales');

    // ---- paid in cash at the shop: given back in cash, the goods fit to sell
    const h = build(docs(), { settings: ON });
    const hid = await checkout(h, [{ productId: 'p1', qty: 1 }]);
    await h.call('POST /api/admin/store/orders/:id/paid-by-hand', 'boss', { amountKobo: 5000000, method: 'CASH', note: 'Cash at the shop', key: 'aaaaaaaa' }, { params: { id: hid } });
    await deliver(h, hid); await buyer(h, hid, '', Object.assign({}, want, { reason: 'NOT_WORKING' })); const hrid = h.order(hid).returnId;
    await admin(h, hrid, 'decide', { action: 'approve' });
    assert.match((await admin(h, hrid, 'received', { restock: true, refundBy: 'PAYSTACK' })).body.message, /not paid through Paystack/);
    assert.deepStrictEqual([h.stock('p1'), moves(h).filter((m) => m.kind === 'RETURNED').length], [19, 0], 'not in stock before they are back and accepted');
    assert.strictEqual((await admin(h, hrid, 'received', { restock: true })).status, 200);
    assert.deepStrictEqual([h.stock('p1'), moves(h).filter((m) => m.kind.startsWith('RETURNED')).map((m) => [m.kind, m.qty, m.valueKobo])], [20, [['RETURNED', 1, 3000000]]]);
    assert.strictEqual((await admin(h, hrid, 'refunded', { method: 'CASH', confirmed: true, receivedBy: 'Amina Bello', note: 'Signed for it' })).status, 200);
    const ha = await acc(h);
    assert.deepStrictEqual([ret(h, hrid).given.receivedBy, ha(1000), ha(1010), ha(2100), ha(4900), ha(5000)], ['Amina Bello', 0, 0, 0, 5000000, 0], 'out of the cash; the goods\' cost back in stock');

    // ---- Paystack says no: nothing is called refunded
    const f = build(docs(), { settings: ON, refundAnswers: ['failed'], refundRows: {} });
    const fid = await checkout(f, [{ productId: 'p1', qty: 1 }]);
    await f.store.onPaid(paid(fid, 5000000)); await deliver(f, fid); await buyer(f, fid, '', want); const frid = f.order(fid).returnId;
    await admin(f, frid, 'decide', { action: 'approve' }); await admin(f, frid, 'received', { restock: true });
    assert.deepStrictEqual([f.calls.refunds.length, ret(f, frid).status, f.order(fid).returnStatus, (await refunds(f)).map((r) => r.status), (await kinds(f)).includes('RETURN_REFUNDED')], [1, 'REFUNDING', 'REFUNDING', ['FAILED'], false]);

    // ---- refused, asked again: a few times, not for ever
    const t = build(docs(), { settings: ON });
    const tid = await checkout(t, [{ productId: 'p1', qty: 1 }]);
    await t.store.onPaid(paid(tid, 5000000)); await deliver(t, tid);
    for (let n = 1; n <= 3; n++) { assert.strictEqual((await buyer(t, tid, '', want)).status, 200, 'try ' + n); await admin(t, t.order(tid).returnId, 'decide', { action: 'reject', note: 'Not our goods' }); }
    assert.match((await buyer(t, tid, '', want)).body.message, /too many return requests/);
    assert.strictEqual((await t.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: tid } })).body.order.returnBy, 0);
  });

  it('STORE-43: complaints and support - a ticket with a number and its conversation; a report of an order; answered, given, settled and opened again by staff; nobody reads another\'s; nothing is deleted', async () => {
    const staff = { 'store_staff/u_support': { name: 'Sadiya', role: 'SUPPORT', active: true }, 'store_staff/u_sales': { name: 'Bala', role: 'SALES', active: true }, 'store_staff/u_gone': { name: 'Gone', role: 'SUPPORT', active: false } };
    const b = build(Object.assign({ 'store_products/p1': product({ stock: 20 }), 'store_buyers/amina': trader(), 'store_device_tokens/x': { uid: 'amina', token: 't'.repeat(30), lang: 'en' } }, staff), { push: () => 'ok' });
    const g = b.guards;
    assert.deepStrictEqual([g['POST /api/store/tickets'], g['GET /api/store/tickets/:id'], g['POST /api/store/support-file'], g['POST /api/admin/store/tickets/:id/reply'], g['POST /api/admin/store/tickets/:id/update'], g['POST /api/admin/store/tickets-file']],
      [['payLimit', 'auth'], ['readLimit', 'auth'], ['payLimit', 'auth', 'rawImage'], ['adminLimit', 'adminAuth', 'adminAudit'], ['adminLimit', 'adminAuth', 'adminAudit'], ['adminLimit', 'adminAuth', 'adminAudit', 'rawImage']]);
    assert.deepStrictEqual(Object.keys(g).filter((n) => n.startsWith('DELETE') && /ticket|care|notice/.test(n)), [], 'no route deletes a complaint');
    const open = (body, uid = 'amina') => b.call('POST /api/store/tickets', uid, body);
    const say = (id, body, uid = 'amina') => b.call('POST /api/store/tickets/:id/messages', uid, body, { params: { id } });
    const read = (id, uid = 'amina') => b.call('GET /api/store/tickets/:id', uid, {}, { params: { id } });
    const as = (role, route, body, extra) => b.call(route, role === 'OWNER' ? 'boss' : 'u_' + role.toLowerCase(), body || {}, Object.assign({}, extra, role === 'OWNER' ? {} : { role }));
    const update = (id, body, role = 'SUPPORT') => as(role, 'POST /api/admin/store/tickets/:id/update', body, { params: { id } });
    const reply = (id, body, role = 'SUPPORT') => as(role, 'POST /api/admin/store/tickets/:id/reply', body, { params: { id } });
    const tk = (id) => b.db._store.get(`store_tickets/${id}`);
    const msgs = (id) => [...b.db._store.entries()].filter(([k, v]) => k.startsWith('store_ticket_messages/') && v.ticketId === id).map(([, v]) => v).sort((x, y) => x.at - y.at);
    const oid = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(oid, 5000000));
    const unpaid = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    const theirs = await checkout(b, [{ productId: 'p1', qty: 1 }], PICKUP, 'musa');
    const base = { category: 'PAYMENT', subject: 'Charged twice', text: 'My bank shows two debits for one order.', key: 'k1', files: ['https://pub-x.r2.dev/store/support/202612/a.jpg', 'https://elsewhere.example/a.jpg'] };
    for (const [over, words, code] of [[{ category: 'GOSSIP' }, /what the complaint is about/], [{ subject: 'a' }, /short subject/], [{ text: 'short' }, /Describe the problem/], [{ dispute: true }, /what is wrong with the order/], [{ dispute: true, category: 'DAMAGED' }, /Choose the order/],
      [{ orderId: theirs }, /Order not found/, 404], [{ orderId: 'STO-NOPE' }, /Order not found/, 404], [{ dispute: true, category: 'NOT_RECEIVED', orderId: unpaid }, /paid for can be reported/]]) {
      const r = await open(Object.assign({}, base, over)); assert.strictEqual(r.status, code || 400, JSON.stringify(over)); assert.match(r.body.message, words);
    }
    // a complaint: numbered from one unbroken run; the same attempt sent twice opens one
    const one = await open(base), again = await open(base);
    assert.deepStrictEqual([one.status, one.body.ticket.id, one.body.ticket.status, one.body.ticket.kind, again.body.ticket.id, tk('TKT-000002')], [200, 'TKT-000001', 'OPEN', 'COMPLAINT', 'TKT-000001', undefined]);
    assert.deepStrictEqual([msgs('TKT-000001').map((m) => [m.from, m.text, m.files]), 'priority' in one.body.ticket, 'assignedTo' in one.body.ticket], [[['BUYER', base.text, ['https://pub-x.r2.dev/store/support/202612/a.jpg']]], false, false]);
    // a report of an order: needs the order; one open report for an order
    const rep = await open({ category: 'NOT_RECEIVED', subject: 'Nothing arrived', text: 'It says delivered but nothing came.', orderId: oid, dispute: true });
    assert.deepStrictEqual([rep.body.ticket.id, rep.body.ticket.kind, tk('TKT-000002').priority, b.order(oid).disputeId, b.order(oid).disputeOpen], ['TKT-000002', 'DISPUTE', 'HIGH', 'TKT-000002', true]);
    assert.match((await open({ category: 'DAMAGED', subject: 'Also broken', text: 'And the box was crushed.', orderId: oid, dispute: true })).body.message, /already reported this order/);
    const counters = b.db._store.get('store_counters/documents');
    assert.deepStrictEqual([counters.ticket, counters.invoice], [2, 1], 'the tickets\' numbers beside the invoices\', neither disturbing the other');
    // NOBODY ELSE'S: to another buyer it does not exist
    assert.deepStrictEqual([(await read('TKT-000001', 'musa')).status, (await say('TKT-000001', { text: 'Let me in' }, 'musa')).status, (await b.call('GET /api/store/tickets', 'musa')).body.tickets, (await read('../store_orders/x')).status], [404, 404, [], 404]);
    assert.strictEqual(msgs('TKT-000001').length, 1);
    // THE COMPANY: only roles that hold the work
    for (const [who, role] of [['amina', undefined], ['u_inventory', 'INVENTORY'], ['u_accountant', 'ACCOUNTANT']]) {
      assert.strictEqual((await b.call('GET /api/admin/store/tickets', who, {}, role ? { role } : {})).status, 403, who);
      assert.strictEqual((await b.call('POST /api/admin/store/tickets/:id/reply', who, { text: 'Hello' }, Object.assign({ params: { id: 'TKT-000001' } }, role ? { role } : {}))).status, 403, who);
    }
    assert.strictEqual((await reply('TKT-000001', { text: 'I can read but not answer' }, 'SALES')).status, 403, 'a sales officer reads, and does not answer');
    const list = (await as('SUPPORT', 'GET /api/admin/store/tickets')).body;
    assert.deepStrictEqual([list.total, list.tickets.map((t) => [t.id, t.unread, t.priority]).sort(), (await as('SUPPORT', 'GET /api/admin/store/care')).body.unanswered, (await as('SUPPORT', 'GET /api/admin/store/care')).body.disputesOpen], [2, [['TKT-000001', 1, 'NORMAL'], ['TKT-000002', 1, 'HIGH']], 2, 1]);
    assert.deepStrictEqual([(await as('SALES', 'GET /api/admin/store/tickets', {}, { query: { q: 'charged TWICE' } })).body.tickets.map((t) => t.id), (await as('SALES', 'GET /api/admin/store/tickets', {}, { query: { kind: 'DISPUTE' } })).body.tickets.map((t) => t.id), (await as('SALES', 'GET /api/admin/store/tickets', {}, { query: { from: '2020-01-01', to: '2020-12-31' } })).body.total], [['TKT-000001'], ['TKT-000002'], 0]);
    const seen = (await as('SUPPORT', 'GET /api/admin/store/tickets/:id', {}, { params: { id: 'TKT-000001' } })).body;
    assert.deepStrictEqual([seen.messages.length, seen.ticket.shopName, tk('TKT-000001').staffUnread, msgs('TKT-000001')[0].readAt > 0, seen.staff.map((x) => x.uid).sort()], [1, trader().shopName, 0, true, ['u_sales', 'u_support']]);
    // an answer: the buyer is told once, the ticket waits for them, whoever answered holds it
    b.calls.pushes.length = 0; b.tick(1000);
    assert.strictEqual((await reply('TKT-000001', { text: '' })).status, 400);
    assert.strictEqual((await reply('TKT-000001', { text: 'Please send the two debit alerts.', key: 'r1' })).status, 200);
    assert.strictEqual((await reply('TKT-000001', { text: 'Please send the two debit alerts.', key: 'r1' })).status, 200, 'sent twice');
    assert.deepStrictEqual([msgs('TKT-000001').length, tk('TKT-000001').status, tk('TKT-000001').assignedTo, tk('TKT-000001').assignedName, tk('TKT-000001').buyerUnread, b.calls.pushes.map((p) => p.kind)], [2, 'WAITING_FOR_CUSTOMER', 'u_support', 'Sadiya', 1, ['SUPPORT_REPLY']]);
    assert.deepStrictEqual([(await b.call('GET /api/store/tickets', 'amina')).body.unread, (await b.call('GET /api/store/notices', 'amina')).body.notices.filter((n) => n.kind === 'SUPPORT_REPLY').map((n) => n.ref)], [1, ['TKT-000001']]);
    const mine = (await read('TKT-000001')).body;
    assert.deepStrictEqual([mine.messages.map((m) => [m.from, m.by]), tk('TKT-000001').buyerUnread, (await b.call('GET /api/store/tickets', 'amina')).body.unread], [[['BUYER', ''], ['STAFF', '']], 0, 0], 'the company answers as one: no member of staff is named to a buyer');
    b.tick(1000);
    assert.strictEqual((await say('TKT-000001', { text: 'Here they are.', files: ['https://pub-x.r2.dev/store/support/202612/b.jpg'], key: 'm1' })).status, 200);
    assert.strictEqual((await say('TKT-000001', { text: 'Here they are.', key: 'm1' })).status, 200, 'sent twice');
    assert.deepStrictEqual([msgs('TKT-000001').length, tk('TKT-000001').status, tk('TKT-000001').staffUnread, (await say('TKT-000001', {})).status], [3, 'WAITING_FOR_ADMIN', 1, 400]);
    // priority, and whose it is
    assert.deepStrictEqual([(await update('TKT-000002', { priority: 'SOON' })).status, (await update('TKT-000002', { assignTo: 'u_gone' })).status, (await update('TKT-000002', { assignTo: 'nobody_at_all' })).status, (await update('TKT-000002', { status: 'OPEN' })).status], [400, 400, 400, 400]);
    const givenTo = await update('TKT-000002', { priority: 'URGENT', assignTo: 'u_sales', status: 'UNDER_REVIEW' });
    assert.deepStrictEqual([givenTo.status, givenTo.body.ticket.priority, givenTo.body.ticket.assignedName, givenTo.body.ticket.status, givenTo.body.ticket.history.length], [200, 'URGENT', 'Bala', 'UNDER_REVIEW', 4]);
    // settling a report says how, and what was decided - and promises nothing by itself
    assert.match((await update('TKT-000002', { status: 'RESOLVED' })).body.message, /how the complaint was settled/);
    assert.match((await update('TKT-000002', { status: 'RESOLVED', resolution: 'The courier found the parcel and delivered it.' })).body.message, /what was decided about the order/);
    b.tick(1000);
    const done = await update('TKT-000002', { status: 'RESOLVED', resolution: 'The courier found the parcel and delivered it.', outcome: 'NO_ACTION' });
    assert.deepStrictEqual([done.status, tk('TKT-000002').status, tk('TKT-000002').outcome, tk('TKT-000002').resolvedBy, b.order(oid).disputeOpen, b.order(oid).status, msgs('TKT-000002').map((m) => m.from), b.calls.refunds.length], [200, 'RESOLVED', 'NO_ACTION', 'u_support', false, 'PAID', ['BUYER', 'SYSTEM'], 0]);
    assert.strictEqual((await b.call('GET /api/store/notices', 'amina')).body.notices.filter((n) => n.kind === 'TICKET_RESOLVED').length, 1);
    assert.match((await reply('TKT-000002', { text: 'One more thing' })).body.message, /Open the ticket again/);
    // the buyer is not satisfied: writing in it opens it again
    b.tick(1000);
    assert.strictEqual((await say('TKT-000002', { text: 'It still has not come.' })).status, 200);
    assert.deepStrictEqual([tk('TKT-000002').status, b.order(oid).disputeOpen, tk('TKT-000002').history.slice(-1)[0].what], ['WAITING_FOR_ADMIN', true, 'Opened again by the buyer']);
    // closed: said how; the buyer cannot write in it; staff can open it again
    assert.match((await update('TKT-000002', { status: 'CLOSED' })).body.message, /how the complaint was settled/);
    assert.strictEqual((await update('TKT-000002', { status: 'CLOSED', resolution: 'Delivered on the second attempt, signed for.', outcome: 'NO_ACTION' }, 'OWNER')).status, 200);
    assert.match((await say('TKT-000002', { text: 'Hello?' })).body.message, /This complaint is closed/);
    assert.deepStrictEqual([(await update('TKT-000002', { status: 'WAITING_FOR_CUSTOMER' })).status, (await update('TKT-000002', { status: 'UNDER_REVIEW' })).status, tk('TKT-000002').status, b.order(oid).disputeOpen], [400, 200, 'UNDER_REVIEW', true]);
    // everything is still there: both tickets, every message, the whole of what was done
    assert.deepStrictEqual([[...b.db._store.keys()].filter((k) => k.startsWith('store_tickets/')).length, msgs('TKT-000002').length, tk('TKT-000002').history.length >= 8, (await as('SUPPORT', 'GET /api/admin/store/tickets', {}, { query: { status: 'ALL' } })).body.total], [2, 4, true, 2]);
    const hist = (await as('SUPPORT', 'GET /api/admin/store/customers/:id/history', {}, { params: { id: 'amina' } })).body;
    assert.deepStrictEqual([hist.buyer.uid, hist.orders.length, hist.tickets.length, (await as('SUPPORT', 'GET /api/admin/store/customers/:id/history', {}, { params: { id: '../x' } })).status], ['amina', 2, 2, 404]);
    // not without end: a handful open at once
    for (let n = 0; n < 3; n++) assert.strictEqual((await open(Object.assign({}, base, { key: 'more' + n, subject: 'Another ' + n }))).status, 200);
    assert.match((await open(Object.assign({}, base, { key: 'last' }))).body.message, /several complaints still open/);
  });

  it('STORE-44: where an order is, and what the buyer was told - stages and proof by staff alone; each thing told once, kept in the app in its language, read by its owner alone', async () => {
    const b = build({ 'store_products/p1': product({ stock: 20 }), 'store_buyers/amina': trader(), 'store_device_tokens/x': { uid: 'amina', token: 't'.repeat(30), lang: 'ha' }, 'store_alerts/boss': { at: 1 }, 'store_device_tokens/y': { uid: 'boss', token: 'b'.repeat(30), lang: 'en' } }, { push: () => 'ok' });
    assert.deepStrictEqual(b.guards['POST /api/admin/store/orders/:id/track'], ['adminLimit', 'adminAuth', 'adminAudit']);
    const id = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(id, 5000000));
    const track = (body, who = 'boss', role) => b.call('POST /api/admin/store/orders/:id/track', who, body, Object.assign({ params: { id } }, role ? { role } : {}));
    const status = (to, who = 'boss', role) => b.call('POST /api/admin/store/orders/:id/status', who, { status: to }, Object.assign({ params: { id } }, role ? { role } : {}));
    const order = async (uid = 'amina') => (await b.call('GET /api/store/orders/:id', uid, {}, { params: { id } })).body.order;
    const told = () => [...b.db._store.entries()].filter(([k]) => k.startsWith('store_notices/')).map(([, v]) => v);
    // NOT A BUYER, and not a role without the work: nothing about where an order is can be changed by them
    for (const [who, role] of [['amina', undefined], ['u_support', 'SUPPORT'], ['u_accountant', 'ACCOUNTANT']]) {
      assert.deepStrictEqual([(await status('PROCESSING', who, role)).status, (await track({ stage: 'PACKED' }, who, role)).status], [403, 403], who);
    }
    assert.strictEqual(b.order(id).status, 'PAID');
    assert.match((await track({ stage: 'PACKED' })).body.message, /being prepared can be marked packed/);
    assert.match((await track({ stage: 'FLYING' })).body.message, /packed or out for delivery/);
    assert.match((await track({})).body.message, /nothing to save/);
    await status('PROCESSING', 'u_sales', 'SALES');
    const eta = b.now() + 2 * 86400000;
    assert.match((await track({ etaAt: b.now() + 400 * 86400000 })).body.message, /not a day in the next three months/);
    assert.strictEqual((await track({ stage: 'PACKED', carrier: 'GIG Logistics', tracking: 'WB-9', etaAt: eta, note: 'Two cartons' }, 'u_sales', 'SALES')).status, 200);
    assert.strictEqual((await track({ stage: 'PACKED' })).status, 200, 'marked twice');
    let o = await order();
    assert.deepStrictEqual([o.status, o.stage, o.track, o.timeline.filter((x) => x.stage === 'PACKED').length, told().filter((n) => n.kind === 'ORDER_PACKED').length, b.calls.pushes.filter((p) => p.kind === 'ORDER_PACKED').length],
      ['PROCESSING', 'PACKED', { carrier: 'GIG Logistics', etaAt: eta, note: 'Two cartons', proof: '' }, 1, 1, 1], 'told once');
    assert.strictEqual((await order('musa')), undefined, 'another buyer cannot follow it');
    assert.match((await track({ stage: 'OUT_FOR_DELIVERY' })).body.message, /has been sent can be marked out for delivery/);
    assert.match((await track({ proof: 'https://pub-x.r2.dev/store/products/202612/handover.jpg' })).body.message, /for an order that has been delivered/);
    await status('READY_FOR_PICKUP'); await status('DELIVERED');
    assert.match((await track({ proof: 'https://elsewhere.example/handover.jpg' })).body.message, /uploaded from this page/);
    assert.strictEqual((await track({ proof: 'https://pub-x.r2.dev/store/products/202612/handover.jpg' })).status, 200);
    o = await order();
    assert.deepStrictEqual([o.status, o.stage, o.track.proof, b.order(id).track.proofBy], ['DELIVERED', '', 'https://pub-x.r2.dev/store/products/202612/handover.jpg', 'boss']);
    // WHAT WAS TOLD: the buyer's own, in the app's language, newest first; the company's people's alerts are not kept as a buyer's notices
    const ha = (await b.call('GET /api/store/notices', 'amina', {}, { lang: 'ha' })).body, en = (await b.call('GET /api/store/notices', 'amina')).body;
    assert.deepStrictEqual([ha.notices.map((n) => n.kind).sort(), ha.unread, ha.notices.find((n) => n.kind === 'ORDER_PACKED').title, en.notices.find((n) => n.kind === 'ORDER_PACKED').title, ha.notices.every((n) => n.orderId === id)],
      [['DELIVERED', 'ORDER_PACKED', 'PAID', 'PROCESSING', 'READY_FOR_PICKUP'], 5, 'An ɗaure odarka', 'Your order is packed', true]);
    assert.deepStrictEqual([told().every((n) => n.uid === 'amina'), b.calls.pushes.some((p) => p.kind === 'NEW_ORDER' && p.token === 'b'.repeat(30)), (await b.call('GET /api/store/notices', 'musa')).body], [true, true, { notices: [], unread: 0 }]);
    // the same event told again - a request repeated, a webhook sent twice - is kept and sent once; a different one is its own
    const before = [told().length, b.calls.pushes.length];
    await b.store._.tell('amina', 'SUPPORT_REPLY', { ref: 'TKT-000009' }, '', 'm-1'); await b.store._.tell('amina', 'SUPPORT_REPLY', { ref: 'TKT-000009' }, '', 'm-1'); await b.store._.tell('amina', 'SUPPORT_REPLY', { ref: 'TKT-000009' }, '', 'm-2');
    assert.deepStrictEqual([told().length - before[0], b.calls.pushes.length - before[1]], [2, 2]);
    for (const n of told().filter((x) => x.kind === 'SUPPORT_REPLY')) b.db._store.delete([...b.db._store.entries()].find(([, v]) => v === n)[0]);
    await b.call('POST /api/store/notices/read', 'musa');
    assert.strictEqual((await b.call('GET /api/store/notices', 'amina')).body.unread, 5, 'nobody marks another\'s read');
    await b.call('POST /api/store/notices/read', 'amina');
    assert.strictEqual((await b.call('GET /api/store/notices', 'amina')).body.unread, 0);
    // an account that is deleted takes what it was told with it
    await b.store.accountErase('amina');
    assert.strictEqual(told().length, 0);
  });
  it('STORE-45: several returns from one order - one thing at a time, never more than was bought or paid; each Paystack refund asked once under its own name; a failed or slow one is said once, to the right people', async () => {
    const ON = Object.assign({}, SETTINGS, { returns: { enabled: true, days: 7 } });
    const docs = () => ({ 'store_products/p1': product({ title: 'Shoes', priceKobo: 5000000, stock: 20, costKobo: 3000000 }), 'store_products/p2': product({ title: 'Shirt', priceKobo: 2000000, stock: 20, costKobo: 1000000 }), 'store_products/p3': product({ title: 'Watch', priceKobo: 3000000, stock: 20, costKobo: 2000000 }),
      'store_buyers/amina': trader(), 'store_device_tokens/x': { uid: 'amina', token: 't'.repeat(30), lang: 'en' }, 'store_alerts/boss': { at: 1 }, 'store_device_tokens/y': { uid: 'boss', token: 'b'.repeat(30), lang: 'en' } });
    const BASKET = [{ productId: 'p1', qty: 2 }, { productId: 'p2', qty: 1 }, { productId: 'p3', qty: 1 }];
    const status = (b, id, to) => b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id } });
    const deliver = async (b, id) => { for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) assert.strictEqual((await status(b, id, to)).status, 200, to); };
    const ask = (b, id, items) => b.call('POST /api/store/orders/:id/return', 'amina', { items, reason: 'WRONG_SIZE', note: 'These do not fit', photos: [] }, { params: { id } });
    const admin = (b, ret, what, body) => b.call(`POST /api/admin/store/goods-returns/:id/${what}`, 'boss', body || {}, { params: { id: ret } });
    const ret = (b, id) => b.db._store.get(`store_returns/${id}`);
    const pay = (b, id) => b.db._store.get(`store_payments/${id}`);
    const refunds = async (b) => (await b.call('GET /api/store/refunds', 'amina')).body.refunds;
    const seen = async (b, id) => (await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id } })).body.order;
    const kinds = (b, who) => b.calls.pushes.filter((p) => p.token === (who === 'boss' ? 'b' : 't').repeat(30)).map((p) => p.kind);
    const back = async (b, id, items, body) => { assert.strictEqual((await ask(b, id, items)).status, 200, JSON.stringify(items)); const rid = b.order(id).returnId; await admin(b, rid, 'decide', { action: 'approve' }); return [rid, await admin(b, rid, 'received', Object.assign({ restock: true }, body))]; };

    const rows = {};
    const b = build(docs(), { settings: ON, refundAnswers: ['processed', 'processed', 'failed', 'failed'], refundRows: rows, push: () => 'ok' });
    const id = await checkout(b, BASKET);
    await b.store.onPaid(paid(id, 15000000)); await deliver(b, id);
    // ---- the shoes only: their price back, the shirt and the watch untouched
    const [r1, got1] = await back(b, id, [{ productId: 'p1', qty: 1 }]);
    assert.deepStrictEqual([got1.body.way, got1.body.refundKobo, b.calls.refunds.map((x) => x.amount), ret(b, r1).status, b.order(id).status, b.order(id).paidKobo, b.order(id).totalKobo, b.order(id).returnedKobo, b.order(id).returnedQty, b.order(id).items.map((i) => i.qty), [b.stock('p1'), b.stock('p2'), b.stock('p3')]],
      ['PAYSTACK', 5000000, [5000000], 'REFUNDED', 'DELIVERED', 15000000, 15000000, 5000000, { p1: 1 }, [2, 1, 1], [19, 19, 19]]);
    const firstName = b.calls.refunds[0].reference;
    // ---- later, more of the same order: what is left of it, and no more
    assert.ok((await seen(b, id)).returnBy > 0, 'the rest of the order can still be asked about');
    assert.match((await ask(b, id, [{ productId: 'p1', qty: 2 }])).body.message, /more of something than you bought/, 'one pair has already come back');
    const [r2, got2] = await back(b, id, [{ productId: 'p1', qty: 1 }, { productId: 'p2', qty: 1 }]);
    assert.deepStrictEqual([r2 !== r1, got2.body.refundKobo, b.calls.refunds.map((x) => x.amount), b.calls.refunds[1].reference !== firstName, pay(b, id).refs, pay(b, id).returnedKobo, pay(b, id).open, ret(b, r2).status, ret(b, r1).status, b.order(id).returnedKobo, b.order(id).returnedQty],
      [true, 7000000, [5000000, 7000000], true, [firstName], 12000000, false, 'REFUNDED', 'REFUNDED', 12000000, { p1: 2, p2: 1 }], 'each asked of Paystack once, under its own name; the first name kept');
    assert.strictEqual((await admin(b, r2, 'received', { restock: true })).status, 400, 'the same again gives back nothing more');
    assert.match((await ask(b, id, [{ productId: 'p2', qty: 1 }])).body.message, /more of something than you bought/);
    // ---- the last of it: never more than is left of what was paid; another way than Paystack says why
    assert.strictEqual((await ask(b, id, [{ productId: 'p3', qty: 1 }])).status, 200);
    const r3 = b.order(id).returnId; await admin(b, r3, 'decide', { action: 'approve' });
    assert.match((await admin(b, r3, 'received', { restock: true, refundKobo: 3000001 })).body.message, /No more than ₦30,000/);
    assert.match((await admin(b, r3, 'received', { restock: true, refundBy: 'HAND' })).body.message, /why the money is not going back through Paystack/);
    // Paystack says no: nothing is called refunded; the buyer and the company's people are each told once
    b.calls.pushes.length = 0;
    await admin(b, r3, 'received', { restock: true });
    assert.deepStrictEqual([ret(b, r3).status, pay(b, id).state, pay(b, id).failedAt, pay(b, id).trail.map((t) => t.state), (await refunds(b)).map((r) => [r.reference, r.status]).sort(), kinds(b, 'boss'), kinds(b, 'amina')],
      ['REFUNDING', 'failed', b.now(), ['processed', 'processed', 'failed'], [[r3, 'FAILED'], [r2, 'REFUNDED'], [r1, 'REFUNDED']].sort(), ['REFUND_FAILED_ADMIN'], ['REFUND_FAILED']]);
    assert.ok(!JSON.stringify(await refunds(b)).includes('storerefund_'), 'nothing of the payment\'s inside is shown to the buyer');
    // asked again (by the clock, and by a person): a new name, never the failed one; nobody is told a second time that it failed
    b.tick(6 * 60000); await b.store.sweep();   // (fails again)
    assert.deepStrictEqual([b.calls.refunds.length, pay(b, id).state, kinds(b, 'boss'), kinds(b, 'amina')], [4, 'failed', ['REFUND_FAILED_ADMIN'], ['REFUND_FAILED']], 'failing a second time is not news a second time');
    b.tick(6 * 60000); await b.store.sweep();
    const names = b.calls.refunds.map((x) => x.reference);
    assert.deepStrictEqual([names.length, new Set(names).size, pay(b, id).state, pay(b, id).trail.map((t) => t.state), new Set(pay(b, id).trail.map((t) => t.reference)).size, (await refunds(b)).find((r) => r.reference === r3).status, kinds(b, 'boss'), kinds(b, 'amina')],
      [5, 5, 'pending', ['processed', 'processed', 'failed', 'failed', 'pending'], 5, 'PROCESSING', ['REFUND_FAILED_ADMIN'], ['REFUND_FAILED']]);
    assert.strictEqual((await b.call('POST /api/admin/store/returns/:ref/retry', 'boss', {}, { params: { ref: id } })).status, 200);
    assert.strictEqual(b.calls.refunds.length, 5, 'asking again while one is on its way asks Paystack about that one - it does not send the money twice');
    // still not arrived two days on: said once
    b.tick(49 * 3600000); await b.store.sweep(); await b.store.sweep();
    assert.deepStrictEqual([kinds(b, 'boss'), kinds(b, 'amina'), ret(b, r3).status], [['REFUND_FAILED_ADMIN', 'REFUND_SLOW_ADMIN'], ['REFUND_FAILED', 'REFUND_SLOW'], 'REFUNDING']);
    // it arrives
    rows[names[4]] = 'processed'; b.tick(6 * 60000); await b.store.sweep();
    assert.deepStrictEqual([ret(b, r3).status, b.order(id).returnedKobo, b.order(id).returnedQty, pay(b, id).returnedKobo, pay(b, id).open, (await seen(b, id)).returnBy, b.calls.refunds.length, kinds(b, 'amina').slice(-1)],
      ['REFUNDED', 15000000, { p1: 2, p2: 1, p3: 1 }, 15000000, false, 0, 5, ['RETURN_REFUNDED']], 'all of it back, exactly once; nothing is left to return');
    assert.match((await ask(b, id, [{ productId: 'p3', qty: 1 }])).body.message, /The time for returning goods from this order has passed/, 'nothing of it is left to return');
    // THE BOOKS: every entry balances; each return posted once; Paystack's account emptied by exactly what went back
    const journal = await b.store._.books.journal();
    for (const e of journal.entries) assert.strictEqual(e.lines.reduce((n, l) => n + l[1], 0), e.lines.reduce((n, l) => n + l[2], 0), `${e.memo} ${e.ref}`);
    const books = (await b.call('GET /api/admin/store/books', 'boss')).body, acc = (code) => { const r = books.trial.find((x) => x.code === code) || { debitKobo: 0, creditKobo: 0 }; return r.debitKobo - r.creditKobo; };
    assert.deepStrictEqual([books.balanced, acc(1020), acc(4900), acc(2100), acc(5000), journal.entries.filter((e) => /Goods returned/.test(e.memo)).map((e) => e.ref).sort()], [true, 0, 15000000, 0, 0, [r1, r2, r3].sort()]);
    assert.deepStrictEqual(ret(b, r3).log.map((l) => [l.what, l.by, l.from, l.to]), [['APPROVED', 'boss', 'REQUESTED', 'APPROVED'], ['RECEIVED', 'boss', 'APPROVED', 'REFUNDING']], 'who did what to it, from which state to which');

    // ---- a discount is shared over the goods; the delivery fee goes back once; by hand, never more than the order came to
    const d = build(docs(), { settings: ON });
    const did = await checkout(d, BASKET);
    await d.call('POST /api/admin/store/orders/:id/paid-by-hand', 'boss', { amountKobo: 15000000, method: 'CASH', note: 'Cash at the shop', key: 'aaaaaaaa' }, { params: { id: did } });
    await deliver(d, did);
    Object.assign(d.order(did), { discountKobo: 1500000, deliveryKobo: 500000, totalKobo: 14000000 });   // (as an order with a 10% code and a delivery fee is kept)
    assert.strictEqual((await ask(d, did, [{ productId: 'p1', qty: 1 }])).status, 200);
    const d1 = d.order(did).returnId;
    assert.deepStrictEqual(ret(d, d1).items.map((i) => [i.qty, i.lineKobo]), [[1, 4500000]], 'what was paid for the pair, not its list price');
    await admin(d, d1, 'decide', { action: 'approve' });
    assert.match((await admin(d, d1, 'received', { restock: true, refundKobo: 5000001 })).body.message, /No more than ₦50,000/);
    assert.strictEqual((await admin(d, d1, 'received', { restock: true, refundKobo: 5000000 })).status, 200, 'the goods and the delivery fee');
    await admin(d, d1, 'refunded', { method: 'CASH', confirmed: true, receivedBy: 'Amina Bello' });
    assert.deepStrictEqual([d.order(did).returnedKobo, d.order(did).returnDeliveryKobo], [5000000, 500000]);
    assert.strictEqual((await ask(d, did, [{ productId: 'p3', qty: 1 }])).status, 200);
    const d2 = d.order(did).returnId; await admin(d, d2, 'decide', { action: 'approve' });
    assert.match((await admin(d, d2, 'received', { restock: true, refundKobo: 2700001 })).body.message, /No more than ₦27,000/, 'the delivery fee is not given back a second time');
    Object.assign(d.order(did), { returnedKobo: 13000000 });   // (as if earlier returns had given back all but ₦10,000 of it)
    assert.match((await admin(d, d2, 'received', { restock: true })).body.message, /Only ₦10,000 of this order has not already been given back/);
  });

  it('STORE-46: support - how long a buyer has waited against the company\'s own targets, said once when it is too long, escalated by name and reason; a PDF taken for what it is and handed only to its ticket\'s people', async () => {
    const staff = { 'store_staff/u_support': { name: 'Sadiya', role: 'SUPPORT', active: true }, 'store_alerts/boss': { at: 1 }, 'store_device_tokens/y': { uid: 'boss', token: 'b'.repeat(30), lang: 'en' }, 'store_device_tokens/x': { uid: 'amina', token: 't'.repeat(30), lang: 'en' } };
    const b = build(Object.assign({ 'store_buyers/amina': trader() }, staff), { push: () => 'ok' });
    const H = 3600000;
    const as = (role, route, body, extra) => b.call(route, role === 'OWNER' ? 'boss' : 'u_' + role.toLowerCase(), body || {}, Object.assign({}, extra, role === 'OWNER' ? {} : { role }));
    const list = async (query) => (await as('SUPPORT', 'GET /api/admin/store/tickets', {}, { query: query || {} })).body.tickets;
    const update = (id, body, role = 'SUPPORT') => as(role, 'POST /api/admin/store/tickets/:id/update', body, { params: { id } });
    const tk = (id) => b.db._store.get(`store_tickets/${id}`);
    const bossTold = () => b.calls.pushes.filter((p) => p.token === 'b'.repeat(30)).map((p) => p.kind);
    // the targets are the company's: saved a section at a time; a number that is not hours leaves what was there
    assert.deepStrictEqual((await b.call('GET /api/admin/store/settings', 'boss')).body.settings.support, { urgentHours: 1, highHours: 2, normalHours: 24, lowHours: 48 });
    const saved = (await b.call('PUT /api/admin/store/settings', 'boss', { settings: { support: { highHours: 3, normalHours: 0, lowHours: 'soon' } } })).body.settings;
    assert.deepStrictEqual([saved.support, saved.storeName === SETTINGS.storeName], [{ urgentHours: 1, highHours: 3, normalHours: 24, lowHours: 48 }, true]);
    // ---- a PDF: what the bytes are decides; its address is told to nobody
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 65)]);
    assert.deepStrictEqual(b.guards['POST /api/store/support-doc'], ['payLimit', 'auth', 'rawDoc']);
    assert.match((await b.call('POST /api/store/support-doc', 'amina', Buffer.from('MZ\x90\x00 this is a program, renamed'))).body.message, /Send a PDF document/);
    assert.match((await b.call('POST /api/store/support-doc', 'amina', Buffer.concat([pdf, Buffer.alloc(5 * 1024 * 1024)]))).body.message, /too big/);
    const up = await b.call('POST /api/store/support-doc', 'amina', pdf);
    assert.deepStrictEqual([up.status, /^\d{6}\/[0-9a-f]{32}\.pdf$/.test(up.body.doc), Object.keys(up.body), b.calls.puts.slice(-1)[0].type], [200, true, ['doc'], 'application/pdf']);
    const t0 = b.now();
    const made = await b.call('POST /api/store/tickets', 'amina', { category: 'PAYMENT', subject: 'Charged twice', text: 'My bank statement is attached.', docs: [up.body.doc, '../../secrets.pdf', 'https://elsewhere.example/a.pdf'] });
    const id = made.body.ticket.id, mid = `${id}-0`;
    assert.deepStrictEqual(b.db._store.get(`store_ticket_messages/${mid}`).docs, [up.body.doc]);
    const mine = (await b.call('GET /api/store/tickets/:id', 'amina', {}, { params: { id } })).body;
    assert.deepStrictEqual([mine.messages[0].docs, JSON.stringify(mine).includes('support-docs'), JSON.stringify(mine).includes(up.body.doc)], [1, false, false], 'how many, never where');
    const doc = (uid, params, extra) => b.call(uid === 'amina' || uid === 'musa' ? 'GET /api/store/tickets/:id/messages/:mid/docs/:n' : 'GET /api/admin/store/tickets/:id/messages/:mid/docs/:n', uid, {}, Object.assign({ params: Object.assign({ id, mid, n: '0' }, params) }, extra));
    const got = await doc('amina');
    assert.deepStrictEqual([got.status, Buffer.isBuffer(got.body) && got.body.equals(pdf)], [200, true]);
    assert.deepStrictEqual([(await doc('musa')).status, (await doc('amina', { n: '1' })).status, (await doc('amina', { mid: 'TKT-000009-0' })).status, (await doc('amina', { mid: '../store_orders/x' })).status, (await doc('u_support', {}, { role: 'SUPPORT' })).status, (await doc('u_inventory', {}, { role: 'INVENTORY' })).status, (await doc('amina2')).status],
      [404, 404, 404, 404, 200, 403, 403], 'its own buyer and the staff who may read tickets - nobody else, and no other message\'s');
    // (another buyer's ticket has a document too: asking for it through one's own ticket gives nothing)
    const theirs = await b.call('POST /api/store/tickets', 'musa', { category: 'OTHER', subject: 'Something else', text: 'A document of my own.', docs: [(await b.call('POST /api/store/support-doc', 'musa', pdf)).body.doc] });
    assert.deepStrictEqual([(await doc('amina', { mid: `${theirs.body.ticket.id}-0` })).status, (await doc('musa', { id: theirs.body.ticket.id, mid: `${theirs.body.ticket.id}-0` })).status], [404, 200]);
    assert.strictEqual((await update(theirs.body.ticket.id, { status: 'RESOLVED', resolution: 'Seen, thank you.' })).status, 200);   // (settled: it plays no part in what follows)
    // ---- the company makes a bucket with no public address: new documents go there, and one kept before it is still found
    b.state.privateBucket = 'salog-private';
    const up3 = await b.call('POST /api/store/support-doc', 'amina', pdf);
    assert.ok(b.calls.puts.slice(-1)[0].url.startsWith('https://r2.example/salog-private/store/support-docs/'), b.calls.puts.slice(-1)[0].url);
    await b.call('POST /api/store/tickets/:id/messages', 'amina', { text: 'One more statement.', docs: [up3.body.doc], key: 'p1' }, { params: { id } });
    const newer = (await b.call('GET /api/store/tickets/:id', 'amina', {}, { params: { id } })).body.messages.slice(-1)[0];
    assert.deepStrictEqual([(await doc('amina', { mid: newer.id })).status, (await doc('amina')).status, (await doc('musa', { mid: newer.id })).status], [200, 200, 404]);
    // ---- waiting, against the target
    let row = (await list())[0];
    assert.deepStrictEqual([row.waitingSince, row.dueAt, row.overdue, row.firstResponseAt], [t0, t0 + 24 * H, false, 0]);
    b.tick(25 * H);
    row = (await list())[0];
    assert.deepStrictEqual([row.overdue, (await list({ overdue: '1' })).length, (await as('SUPPORT', 'GET /api/admin/store/care')).body.overdue, (await as('SUPPORT', 'GET /api/admin/store/care')).body.targets.highHours], [true, 1, 1, 3]);
    b.calls.pushes.length = 0;
    await b.store.sweep(); await b.store.sweep();
    assert.deepStrictEqual([bossTold(), tk(id).status], [['TICKET_OVERDUE'], 'WAITING_FOR_ADMIN'], 'said once; and waiting closes nothing');
    // an answer ends the wait; the buyer's next message starts a new one, counted from its FIRST unanswered message
    await as('SUPPORT', 'POST /api/admin/store/tickets/:id/reply', { text: 'We are checking with the bank.' }, { params: { id } });
    row = (await list())[0];
    assert.deepStrictEqual([row.waitingSince, row.overdue, row.firstResponseAt, b.calls.pushes.filter((p) => p.kind === 'SUPPORT_REPLY').map((p) => p.ref)], [0, false, b.now(), [id]], 'the notice names its ticket, for the phone to open');
    b.tick(H); const t1 = b.now();
    await b.call('POST /api/store/tickets/:id/messages', 'amina', { text: 'Any news?' }, { params: { id } });
    b.tick(H);
    await b.call('POST /api/store/tickets/:id/messages', 'amina', { text: 'Hello?' }, { params: { id } });
    assert.deepStrictEqual([(await list())[0].waitingSince, (await list())[0].overdue], [t1, false]);
    // escalating: by name, with the reason, both kept; the target is now the urgent one
    assert.match((await update(id, { escalate: true })).body.message, /why this ticket is being escalated/);
    assert.strictEqual((await update(id, { escalate: true, reason: 'The buyer was charged twice' }, 'SALES')).status, 403);
    b.calls.pushes.length = 0;
    const up2 = await update(id, { escalate: true, reason: 'The buyer was charged twice' });
    assert.deepStrictEqual([up2.status, up2.body.ticket.priority, up2.body.ticket.escalatedAt, tk(id).escalatedBy, up2.body.ticket.history.slice(-1)[0].what, up2.body.ticket.history.slice(-1)[0].by, up2.body.ticket.dueAt, up2.body.ticket.overdue, bossTold()],
      [200, 'URGENT', b.now(), 'u_support', 'Escalated by Sadiya, priority NORMAL -> URGENT: The buyer was charged twice', 'u_support', t1 + H, false, ['TICKET_ESCALATED']]);
    b.tick(60000);   // (an hour and a minute since the buyer's first unanswered message: past the urgent target)
    await b.store.sweep(); await b.store.sweep();
    assert.deepStrictEqual(bossTold(), ['TICKET_ESCALATED', 'TICKET_OVERDUE'], 'a new wait, said once');
    // what changed is written with what it was
    await update(id, { priority: 'LOW' }); await update(id, { status: 'UNDER_REVIEW' });
    assert.deepStrictEqual(tk(id).history.slice(-2).map((h) => h.what), ['Priority: URGENT -> LOW (Sadiya)', 'WAITING_FOR_ADMIN -> UNDER_REVIEW: Being looked into (Sadiya)']);
  });
  it('STORE-47: the accounts read every record however many; a closed month keeps its figures, takes no dated entry and shows what changed under it; an entry sent twice is one entry', async () => {
    const docs = { 'store_products/p1': product({ stock: 20, costKobo: 3000000 }) };
    for (let n = 0; n < 3200; n++) docs[`store_expenses/EXP-${String(n).padStart(8, '0')}-AAAAAAAA`] = { kind: 'OTHER', amountKobo: 100, method: 'CASH', reference: '', note: 'Small thing', at: Date.UTC(2025, 9, 5) + n, createdAt: 1, byUid: 'boss', voided: false, state: 'APPROVED' };
    const b = build(docs);   // (the tests' clock stands on 6 December 2025: October and November have ended)
    const boss = (route, body, extra) => b.call(route, 'boss', body || {}, extra);
    const books = (await boss('GET /api/admin/store/books')).body;
    const spent = books.profitAndLoss.expensesKobo;
    assert.deepStrictEqual([spent, books.balanced, books.notes.filter((n) => /do not include all/.test(n))], [320000, true, []], 'all 3200, not the first 3000');
    // the same entry sent twice (a second tap, a request repeated) is ONE entry
    const entry = { kind: 'OTHER', amountKobo: 500000, method: 'CASH', note: 'Generator fuel', date: '2025-12-01', key: 'abcdef0123456789' };
    const one = await boss('POST /api/admin/store/expenses', entry), two = await boss('POST /api/admin/store/expenses', entry), fund = { kind: 'CAPITAL', amountKobo: 900000, method: 'CASH', note: 'Capital paid in', date: '2025-12-01', key: 'abcdef0123456789' };
    await boss('POST /api/admin/store/funds', fund); await boss('POST /api/admin/store/funds', fund);
    const count = (pre) => [...b.db._store.keys()].filter((k) => k.startsWith(pre)).length;
    assert.deepStrictEqual([one.status, two.status, one.body.id === two.body.id, count('store_expenses/'), count('store_funds/')], [200, 200, true, 3201, 1]);
    // ---- closing October: the owner's alone; only a month that has ended
    const close = (m, who = 'boss', role) => b.call('POST /api/admin/store/periods/:id/close', who, { note: 'Month end' }, Object.assign({ params: { id: m } }, role ? { role } : {}));
    assert.deepStrictEqual([(await close('2025-10', 'u_accountant', 'ACCOUNTANT')).status, (await close('2025-10', 'u_manager', 'MANAGER')).status, (await close('2026-01')).status, (await close('October')).status], [403, 403, 400, 400]);
    const shut = await close('2025-10');
    assert.deepStrictEqual([shut.status, shut.body.period.closed, shut.body.period.closedBy, shut.body.period.driftKobo, shut.body.period.profitKobo, (await close('2025-10')).status], [200, true, 'boss', 0, -320000, 400]);
    assert.deepStrictEqual((await boss('GET /api/admin/store/books')).body.closedMonths, ['2025-10']);
    // nothing is dated into it, and nothing in it is voided
    const into = await boss('POST /api/admin/store/expenses', Object.assign({}, entry, { date: '2025-10-20', key: 'bbbbbbbbbbbbbbbb' }));
    const voided = await boss('POST /api/admin/store/expenses/:id/void', { note: 'Entered by mistake' }, { params: { id: 'EXP-00000007-AAAAAAAA' } });
    const bought = await boss('POST /api/admin/store/purchases', { supplierId: 'SUP-AAAAAAAA-AAAAAAAA', date: '2025-10-20', lines: [{ productId: 'p1', qty: 1, unitCostKobo: 100 }] });
    assert.deepStrictEqual([into.status, voided.status, bought.status, into.body.message, count('store_expenses/'), b.db._store.get('store_expenses/EXP-00000007-AAAAAAAA').voided], [400, 400, 400, 'The accounts of that month are closed. Date it in an open month, or ask the owner to open the month again.', 3201, false]);
    assert.strictEqual((await boss('POST /api/admin/store/expenses', Object.assign({}, entry, { date: '2025-11-20', key: 'cccccccccccccccc' }))).status, 200, 'an open month takes it');
    // a record of that month changed behind the accounts' back is SEEN: what it comes to now, against what was kept
    b.db._store.get('store_expenses/EXP-00000009-AAAAAAAA').amountKobo = 5100;
    b.tick(20000);
    const seen = (await b.call('GET /api/admin/store/periods', 'u_accountant', {}, { role: 'ACCOUNTANT' })).body.periods;
    assert.deepStrictEqual(seen.map((x) => [x.month, x.closed, x.driftKobo, x.profitKobo]), [['2025-10', true, 10000, -320000]], 'the kept figure stands; the difference is shown (both sides of the entry moved by 5,000 kobo)');
    // opened again only with a reason; then it takes entries, and is closed afresh
    const reopen = (body) => boss('POST /api/admin/store/periods/:id/reopen', body, { params: { id: '2025-10' } });
    assert.deepStrictEqual([(await reopen({})).status, (await reopen({ note: 'An October bill arrived late' })).status, (await reopen({ note: 'Again, to be sure' })).status], [400, 200, 400]);
    assert.strictEqual((await boss('POST /api/admin/store/expenses', Object.assign({}, entry, { date: '2025-10-20', key: 'bbbbbbbbbbbbbbbb' }))).status, 200);
    const again = await close('2025-10');
    assert.deepStrictEqual([again.body.period.profitKobo, b.db._store.get('store_periods/2025-10').history.map((h) => h.what)], [-320000 - 5000 - 500000, ['CLOSED', 'REOPENED', 'CLOSED']]);
  });

  it('STORE-48: a chargeback from Paystack - believed only when signed; written down, marked on its order, said when it opens and when it ends; no money back while it is open; what it cost is recorded by a person', async () => {
    const KEY = 'sk_test_shopkey';
    const ON = Object.assign({}, SETTINGS, { returns: { enabled: true, days: 7 } });
    const b = build({ 'store_products/p1': product({ stock: 20 }), 'store_buyers/amina': trader(), 'store_alerts/boss': { at: 1 }, 'store_device_tokens/y': { uid: 'boss', token: 'b'.repeat(30), lang: 'en' } }, { settings: ON, push: () => 'ok' });
    const id = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(id, 5000000));
    for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id } });
    const hook = (event, data, key = KEY) => { const raw = Buffer.from(JSON.stringify({ event, data })); return b.store.webhook(raw, realCrypto.createHmac('sha512', key).update(raw).digest('hex'), KEY); };
    const dispute = { id: 624, refund_amount: 5000000, status: 'awaiting-merchant-feedback', category: 'chargeback', due_at: '2026-12-20T10:00:00.000Z', transaction: { reference: id, amount: 5000000 } };
    const cb = () => b.db._store.get('store_chargebacks/624');
    const told = () => b.calls.pushes.map((p) => p.kind).filter((k) => /CHARGEBACK/.test(k));
    assert.deepStrictEqual([await hook('charge.dispute.create', dispute, 'sk_test_someone_else'), cb(), b.order(id).chargebackOpen], [401, undefined, undefined], 'unsigned: nothing happens');
    assert.deepStrictEqual([await hook('charge.dispute.create', Object.assign({}, dispute, { id: 625, transaction: { reference: 'T-not-the-shops', amount: 1 } })), b.db._store.get('store_chargebacks/625')], [200, undefined], 'not a payment of the shop\'s');
    assert.strictEqual(await hook('charge.dispute.create', dispute), 200);
    assert.strictEqual(await hook('charge.dispute.create', dispute), 200);
    for (let n = 0; n < 3; n++) assert.strictEqual(await hook('charge.dispute.remind', dispute), 200);
    assert.deepStrictEqual([cb().state, cb().orderId, cb().amountKobo, cb().dueAt, b.order(id).chargebackId, b.order(id).chargebackOpen, told()], ['OPEN', id, 5000000, Date.parse('2026-12-20T10:00:00.000Z'), '624', true, ['CHARGEBACK_OPENED']], 'said once, not at every reminder');
    // while the bank may be about to take it, nothing goes back on that order
    await b.call('POST /api/store/orders/:id/return', 'amina', { items: [{ productId: 'p1', qty: 1 }], reason: 'DAMAGED', note: 'The screen is cracked', photos: [] }, { params: { id } });
    const rid = b.order(id).returnId;
    await b.call('POST /api/admin/store/goods-returns/:id/decide', 'boss', { action: 'approve' }, { params: { id: rid } });
    const back = await b.call('POST /api/admin/store/goods-returns/:id/received', 'boss', { restock: true }, { params: { id: rid } });
    assert.deepStrictEqual([back.status, /disputing this order's payment/.test(back.body.message), b.calls.refunds.length, b.db._store.get(`store_returns/${rid}`).status], [400, true, 0, 'APPROVED']);
    // it ends at Paystack; a person records how
    assert.strictEqual(await hook('charge.dispute.resolve', Object.assign({}, dispute, { status: 'resolved', resolution: 'merchant-accepted' })), 200);
    assert.strictEqual(await hook('charge.dispute.remind', dispute), 200);
    assert.deepStrictEqual([cb().state, cb().paystackResolution, told(), cb().outcome], ['RESOLVED', 'merchant-accepted', ['CHARGEBACK_OPENED', 'CHARGEBACK_RESOLVED'], ''], 'a late reminder does not open it again');
    const outcome = (body, who = 'boss', role) => b.call('POST /api/admin/store/chargebacks/:id/outcome', who, body, Object.assign({ params: { id: '624' } }, role ? { role } : {}));
    const acc = async () => { const books = (await b.call('GET /api/admin/store/books', 'boss')).body; assert.strictEqual(books.balanced, true); return (code) => { const r = books.trial.find((x) => x.code === code) || { debitKobo: 0, creditKobo: 0 }; return r.debitKobo - r.creditKobo; }; };
    let a = await acc();
    assert.deepStrictEqual([a(1020), a(4950)], [5000000, 0], 'nothing is posted from Paystack\'s words alone');
    assert.deepStrictEqual([(await outcome({ outcome: 'LOST', note: 'Bank sided with the cardholder' }, 'u_support', 'SUPPORT')).status, (await outcome({ outcome: 'MAYBE', note: 'Not sure' })).status, (await outcome({ outcome: 'LOST' })).status], [403, 400, 400]);
    assert.strictEqual((await outcome({ outcome: 'LOST', note: 'Bank sided with the cardholder' }, 'u_accountant', 'ACCOUNTANT')).status, 200);
    a = await acc();
    assert.deepStrictEqual([a(1020), a(4950), cb().decidedBy, b.order(id).chargebackOpen, b.order(id).chargebackOutcome, (await b.call('GET /api/admin/store/chargebacks', 'boss')).body.chargebacks.map((c) => [c.id, c.state, c.outcome])], [0, 5000000, 'u_accountant', false, 'LOST', [['624', 'RESOLVED', 'LOST']]]);
  });

  it('STORE-49: who may move money - a second step at sign-in when the owner requires it, two people for a large hand-back, and evidence kept where only the server can fetch it', async () => {
    const ON = Object.assign({}, SETTINGS, { returns: { enabled: true, days: 7 } });
    let turnedOn = 0;
    const b = build({ 'store_products/p1': product({ stock: 20 }), 'store_buyers/amina': trader() }, { settings: ON, enableTotp: async () => { turnedOn++; } });
    const SECOND = { claims: { auth_time: 1, firebase: { sign_in_second_factor: 'totp' } } };
    const as = (who, route, body, extra) => b.call(route, who, body || {}, extra);
    const who = async (extra) => (await as('boss', 'GET /api/admin/store/who', {}, extra)).body;
    assert.deepStrictEqual([(await who()).secondStep, (await who()).require2fa, (await who(SECOND)).secondStep], [false, false, true]);
    // letting the project use authenticator codes: the owner's button, pressed by the owner
    assert.deepStrictEqual([(await as('u_manager', 'POST /api/admin/store/security/totp', {}, { role: 'MANAGER' })).status, (await as('boss', 'POST /api/admin/store/security/totp')).status, turnedOn], [403, 200, 1]);
    // requiring it of everyone: only by someone who has just used one themselves
    const require = (extra) => as('boss', 'PUT /api/admin/store/settings', { settings: { security: { require2fa: true, twoPeopleAboveKobo: 2000000 } } }, extra);
    assert.match((await require()).body.message, /Set up your own second step/);
    assert.deepStrictEqual([(await require(SECOND)).status, (await who()).require2fa], [200, true]);
    // now: a change that touches money or settings needs it - reading, and work that is not money, do not
    const pay = (extra) => as('u_accountant', 'POST /api/admin/store/expenses', { kind: 'OTHER', amountKobo: 100000, method: 'CASH', note: 'Paper for the printer', key: 'aaaaaaaaaaaaaaaa' }, Object.assign({ role: 'ACCOUNTANT' }, extra));
    const refused = await pay();
    assert.deepStrictEqual([refused.status, /second step/.test(refused.body.message), [...b.db._store.keys()].filter((k) => k.startsWith('store_expenses/')).length], [403, true, 0]);
    assert.deepStrictEqual([(await pay(SECOND)).status, (await as('u_accountant', 'GET /api/admin/store/books', {}, { role: 'ACCOUNTANT' })).status, (await as('boss', 'PUT /api/admin/store/settings', { settings: { closedNote: 'Back soon' } })).status, (await as('boss', 'PUT /api/admin/store/settings', { settings: { closedNote: 'Back soon' } }, SECOND)).status], [200, 200, 403, 200]);
    const tid = (await b.call('POST /api/store/tickets', 'amina', { category: 'OTHER', subject: 'A question', text: 'When do you open on Friday?' })).body.ticket.id;
    assert.strictEqual((await as('u_support', 'POST /api/admin/store/tickets/:id/reply', { text: 'At nine.' }, { role: 'SUPPORT', params: { id: tid } })).status, 200, 'answering a buyer is not moving money');
    // ---- two people for a large hand-back
    const id = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await as('boss', 'POST /api/admin/store/orders/:id/paid-by-hand', { amountKobo: 5000000, method: 'CASH', note: 'Cash at the shop', key: 'aaaaaaaa' }, Object.assign({ params: { id } }, SECOND));
    for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) await as('boss', 'POST /api/admin/store/orders/:id/status', { status: to }, { params: { id } });
    await b.call('POST /api/store/orders/:id/return', 'amina', { items: [{ productId: 'p1', qty: 1 }], reason: 'DAMAGED', note: 'The screen is cracked', photos: [] }, { params: { id } });
    const rid = b.order(id).returnId, at = { params: { id: rid } };
    await as('boss', 'POST /api/admin/store/goods-returns/:id/decide', { action: 'approve' }, at);
    assert.strictEqual((await as('boss', 'POST /api/admin/store/goods-returns/:id/received', { restock: true }, Object.assign({}, at, SECOND))).status, 200);
    const handed = { method: 'CASH', confirmed: true, receivedBy: 'Amina Bello' };
    const same = await as('boss', 'POST /api/admin/store/goods-returns/:id/refunded', handed, Object.assign({}, at, SECOND));
    assert.deepStrictEqual([same.status, /someone other than the person who completed the return/.test(same.body.message), b.db._store.get(`store_returns/${rid}`).status], [400, true, 'REFUND_DUE']);
    assert.strictEqual((await as('u_accountant', 'POST /api/admin/store/goods-returns/:id/refunded', handed, Object.assign({ role: 'ACCOUNTANT' }, at, SECOND))).status, 200);
    assert.deepStrictEqual([b.db._store.get(`store_returns/${rid}`).status, b.db._store.get(`store_returns/${rid}`).given.byUid, b.db._store.get(`store_returns/${rid}`).receivedBy], ['REFUNDED', 'u_accountant', 'boss']);

    // ---- EVIDENCE, once the company has a bucket with no public address
    const e = build({ 'store_products/p1': product({ stock: 20 }), 'store_buyers/amina': trader() }, { settings: ON, privateBucket: 'salog-private' });
    const jpeg = Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(64)]);
    const up = await e.call('POST /api/store/return-photo', 'amina', jpeg);
    assert.deepStrictEqual([up.status, up.body.url.startsWith('https://r2.example/salog-private/store/returns/'), e.calls.puts.slice(-1)[0].url.startsWith('https://r2.example/salog-private/store/returns/')], [200, true, true], 'put where there is no public address; the app is handed an address this server signed');
    const product1 = await e.call('POST /api/admin/store/image', 'boss', jpeg);
    assert.ok(product1.body.url.startsWith('https://pub-x.r2.dev/store/'), 'the shop\'s own pictures stay public: buyers must see them');
    const oid = await checkout(e, [{ productId: 'p1', qty: 1 }]);
    await e.store.onPaid(paid(oid, 5000000));
    for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) await e.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id: oid } });
    const asked = await e.call('POST /api/store/orders/:id/return', 'amina', { items: [{ productId: 'p1', qty: 1 }], reason: 'DAMAGED', note: 'The screen is cracked',
      photos: [up.body.url, 'https://pub-x.r2.dev/store/returns/202612/old.jpg', 'https://evil.example/salog-private/store/products/x.jpg', 'https://evil.example/other-bucket/store/returns/x.jpg', 'https://r2.example/salog-private/store/returns/../../secrets'] }, { params: { id: oid } });
    const kept = e.db._store.get(`store_returns/${e.order(oid).returnId}`).photos;
    assert.deepStrictEqual([asked.status, kept.length, /^r2key:store\/returns\/\d{6}\/[0-9a-f]{32}\.jpg$/.test(kept[0]), JSON.stringify(asked.body).includes('r2key')], [200, 1, true, false], 'its name is kept, not an address; nothing from elsewhere - and, now that there is a private bucket, no public address either');
    const shown = (await e.call('GET /api/admin/store/goods-returns', 'boss')).body.returns[0].photos;
    assert.deepStrictEqual([shown.length, shown[0].startsWith('https://r2.example/salog-private/store/returns/'), shown[0].includes('r2key')], [1, true, false], 'staff are handed a fresh signed address');
    const pic = await e.call('POST /api/store/support-file', 'amina', jpeg);
    const t2 = (await e.call('POST /api/store/tickets', 'amina', { category: 'DAMAGED', subject: 'Broken on arrival', text: 'The carton was crushed.', files: [pic.body.url] })).body.ticket.id;
    const msg = (await e.call('GET /api/store/tickets/:id', 'amina', {}, { params: { id: t2 } })).body.messages[0];
    assert.deepStrictEqual([e.db._store.get(`store_ticket_messages/${t2}-0`).files[0].startsWith('r2key:store/support/'), msg.files[0].startsWith('https://r2.example/salog-private/store/support/'), (await e.call('GET /api/store/tickets/:id', 'musa', {}, { params: { id: t2 } })).status], [true, true, 404]);
    e.state.privateBucket = '';
    assert.deepStrictEqual((await e.call('GET /api/store/tickets/:id', 'amina', {}, { params: { id: t2 } })).body.messages[0].files, [], 'without the bucket there is no address to hand out - never the bare name');
  });

  it('STORE-50: trouble is written down and said (once an hour a kind); the job says when it last ran; an erased account leaves no name on its complaints and returns; no open ticket drops out of sight', async () => {
    const docs = { 'store_buyers/amina': trader(), 'store_alerts/boss': { at: 1 }, 'store_device_tokens/y': { uid: 'boss', token: 'b'.repeat(30), lang: 'en' },
      'store_returns/RET-AAAAAAAA-0A1B2C3D': { orderId: 'STO-A', buyerId: 'amina', buyerName: 'Amina Bello', shopName: 'Bello Stores', buyerPhone: '08031234567', items: [], status: 'REFUNDED', createdAt: 5 },
      'store_notices/Nold': { uid: 'amina', kind: 'PAID', en: { title: 'a', body: 'b' }, ha: { title: 'a', body: 'b' }, read: true, at: 1765000000000 - 91 * 86400000 },
      'store_notices/Nunread': { uid: 'amina', kind: 'PAID', en: { title: 'a', body: 'b' }, ha: { title: 'a', body: 'b' }, read: false, at: 1765000000000 - 91 * 86400000 },
      'store_notices/Nnew': { uid: 'amina', kind: 'PAID', en: { title: 'a', body: 'b' }, ha: { title: 'a', body: 'b' }, read: true, at: 1765000000000 - 86400000 } };
    // 650 newer tickets, all settled - and one old one still waiting
    for (let n = 0; n < 650; n++) docs[`store_tickets/TKT-${String(n + 2).padStart(6, '0')}`] = { buyerId: 'musa', kind: 'COMPLAINT', category: 'OTHER', subject: 'Settled ' + n, status: 'RESOLVED', priority: 'NORMAL', createdAt: 1764000000000 + n, lastMessageAt: 1764000000000 + n, lastFrom: 'STAFF', resolvedAt: 1764000000000 + n };
    docs['store_tickets/TKT-000001'] = { buyerId: 'amina', buyerName: 'Amina Bello', shopName: 'Bello Stores', buyerPhone: '08031234567', kind: 'COMPLAINT', category: 'PAYMENT', subject: 'Still waiting', status: 'WAITING_FOR_ADMIN', priority: 'NORMAL', createdAt: 1700000000000, lastMessageAt: 1700000000000, waitingSince: 1700000000000, lastFrom: 'BUYER' };
    const b = build(docs, { push: () => 'ok' });
    const ops = async () => (await b.call('GET /api/admin/store/ops', 'boss')).body;
    assert.deepStrictEqual([(await ops()).late, (await ops()).sweepAt], [true, 0], 'never run: said');
    // the old open ticket is on the list, counted, and reminded about
    const list = (await b.call('GET /api/admin/store/tickets', 'boss')).body, care = (await b.call('GET /api/admin/store/care', 'boss')).body;
    assert.deepStrictEqual([list.tickets.map((t) => t.id), list.total, care.ticketsOpen, care.overdue], [['TKT-000001'], 1, 1, 1]);
    await b.store.sweep();
    const told = () => b.calls.pushes.map((p) => p.kind);
    assert.deepStrictEqual([told(), (await ops()).late, (await ops()).sweepAt, b.db._store.has('store_notices/Nold'), b.db._store.has('store_notices/Nunread'), b.db._store.has('store_notices/Nnew')], [['TICKET_OVERDUE'], false, b.now(), false, true, true], 'what was read three months ago goes; what was never read stays');
    b.tick(31 * 60000);
    assert.strictEqual((await ops()).late, true, 'half an hour without the job: said');
    // trouble: kept, and said once an hour for each kind
    b.calls.pushes.length = 0;
    await b.store._.trouble('scheduled job', new Error('Paystack did not answer')); await b.store._.trouble('scheduled job', new Error('again')); await b.store._.trouble('route checkout', new Error('boom'));
    assert.deepStrictEqual([told(), (await ops()).problems.map((p) => [p.where, p.what])], [['OPS_ALERT', 'OPS_ALERT'], [['route checkout', 'boom'], ['scheduled job', 'again'], ['scheduled job', 'Paystack did not answer']]]);
    b.tick(61 * 60000); await b.store._.trouble('scheduled job', new Error('still'));
    assert.strictEqual(told().length, 3);
    assert.strictEqual((await b.call('GET /api/admin/store/ops', 'u_sales', {}, { role: 'SALES' })).status, 403);
    // an account erased: its complaints and returns stay, without who it was
    await b.store.accountErase('amina');
    const t = b.db._store.get('store_tickets/TKT-000001'), r = b.db._store.get('store_returns/RET-AAAAAAAA-0A1B2C3D');
    assert.deepStrictEqual([t.buyerName, t.shopName, t.buyerPhone, t.erased, t.subject, r.buyerName, r.buyerPhone, r.erased, r.status, b.db._store.get('store_tickets/TKT-000002').erased], ['', '', '', true, 'Still waiting', '', '', true, 'REFUNDED', undefined]);
  });
  it('STORE-51: nothing is left behind by a limit - an erased account with more than five hundred records, and more than five thousand open tickets', async () => {
    const docs = { 'store_buyers/amina': trader() };
    for (let n = 0; n < 620; n++) docs[`store_tickets/TKT-${String(n + 1).padStart(6, '0')}`] = { buyerId: n % 31 === 0 ? 'musa' : 'amina', buyerName: 'A Name', shopName: 'A Shop', buyerPhone: '08031234567', kind: 'COMPLAINT', category: 'OTHER', subject: 'S' + n, status: 'RESOLVED', createdAt: 1000 + n, lastMessageAt: 1000 + n, lastFrom: 'STAFF' };
    for (let n = 0; n < 530; n++) docs[`store_returns/RET-${String(n).padStart(8, '0')}-0A1B2C3D`] = { orderId: 'STO-A', buyerId: 'amina', buyerName: 'A Name', shopName: 'A Shop', buyerPhone: '08031234567', items: [], status: 'REFUNDED', createdAt: n };
    for (let n = 0; n < 130; n++) docs[`store_device_tokens/d${n}`] = { uid: n % 13 === 0 ? 'musa' : 'amina', token: 't'.repeat(20) + n, lang: 'en', updatedAt: n };
    for (let n = 0; n < 700; n++) docs[`store_notices/N${n}`] = { uid: n % 50 === 0 ? 'musa' : 'amina', kind: 'PAID', en: { title: 'a', body: 'b' }, ha: { title: 'a', body: 'b' }, read: false, at: n };
    const b = build(docs);
    const all = (pre) => [...b.db._store.entries()].filter(([k]) => k.startsWith(pre)).map(([, v]) => v);
    await b.store.accountErase('amina');
    const named = (pre, who) => all(pre).filter((v) => v.buyerId === who && (v.buyerName || v.shopName || v.buyerPhone)).length;
    assert.deepStrictEqual([named('store_tickets/', 'amina'), named('store_returns/', 'amina'), all('store_tickets/').filter((v) => v.erased).length, all('store_returns/').filter((v) => v.erased).length, all('store_tickets/').length, all('store_returns/').length],
      [0, 0, 600, 530, 620, 530], 'every one of hers, none removed');
    assert.deepStrictEqual([named('store_tickets/', 'musa'), all('store_notices/').length, all('store_notices/').every((v) => v.uid === 'musa')], [20, 14, true], 'nobody else\'s touched');
    assert.deepStrictEqual([all('store_device_tokens/').length, all('store_device_tokens/').every((v) => v.uid === 'musa')], [10, true], 'every phone of hers forgotten (120 of them), nobody else\'s');
    // done again (after a failure half-way, say): nothing more to do, and nothing done twice
    const stamp = b.db._store.get('store_tickets/TKT-000002').erasedAt; b.tick(5000);
    await b.store.accountErase('amina');
    assert.strictEqual(b.db._store.get('store_tickets/TKT-000002').erasedAt, stamp);

    // ---- 5,200 open tickets: all on the list, all counted, the oldest found
    const many = {};
    for (let n = 0; n < 5200; n++) many[`store_tickets/TKT-${String(n + 1).padStart(6, '0')}`] = { buyerId: 'u' + (n % 40), kind: 'COMPLAINT', category: 'OTHER', subject: n === 0 ? 'The very first one' : 'Ticket ' + n, status: n % 2 ? 'OPEN' : 'WAITING_FOR_CUSTOMER', priority: 'NORMAL', createdAt: 1000 + n, lastMessageAt: 1000 + n, lastFrom: 'STAFF' };
    const t = build(many);
    const list = (await t.call('GET /api/admin/store/tickets', 'boss')).body, care = (await t.call('GET /api/admin/store/care', 'boss')).body;
    assert.deepStrictEqual([list.total, list.tickets.length, list.more, care.ticketsOpen, (await t.call('GET /api/admin/store/tickets', 'boss', {}, { query: { q: 'very first' } })).body.tickets.map((x) => x.id), (await t.call('GET /api/admin/store/tickets', 'boss', {}, { query: { page: '50' } })).body.tickets.length],
      [5200, 30, true, 5200, ['TKT-000001'], 30]);
  });

  it('STORE-52: evidence stored before the private bucket - counted, moved a few at a time and only when the copy is proved the same, public copies left until purged; nothing is lost when anything fails', async () => {
    const PUB = 'https://pub-x.r2.dev/', jpeg = (n) => Buffer.concat([Buffer.from([0xFF, 0xD8, 0xFF, 0xE0]), Buffer.alloc(40, n)]), mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from('ftypmp42'), Buffer.alloc(40)]);
    const docs = {
      // an ordinary picture of a product: public, as it must be - no record of evidence names it
      'store_products/p9': product({ title: 'Phone', images: [PUB + 'store/products/202611/phone.jpg'], thumbs: [PUB + 'store/products/202611/phone-small.jpg'] }),
      'store_returns/RET-AAAAAAAA-0A1B2C3D': { orderId: 'STO-A', buyerId: 'amina', items: [], status: 'REFUNDED', createdAt: 5, photos: [PUB + 'store/returns/202611/a.jpg', PUB + 'store/returns/202611/gone.jpg'], videos: [PUB + 'store/return-videos/202611/v.mp4'],
        given: { method: 'TRANSFER', proof: PUB + 'store/products/202611/slip.jpg', amountKobo: 1 } },
      'store_ticket_messages/TKT-000001-0': { ticketId: 'TKT-000001', buyerId: 'amina', from: 'BUYER', text: 'See the picture', files: [PUB + 'store/support/202611/b.jpg', PUB + 'store/support/202611/notapicture.jpg'], at: 5 },
      'store_orders/STO-A': { buyerId: 'amina', status: 'DELIVERED', items: [], track: { carrier: 'GIG', proof: PUB + 'store/proofs/202611/handover.jpg' } },
      'store_ticket_messages/TKT-000001-1': { ticketId: 'TKT-000001', buyerId: 'amina', from: 'BUYER', text: 'A newer one', files: ['r2key:store/support/202612/new.jpg'], at: 6 },
    };
    const b = build(docs);
    Object.assign(b.calls.stored, { [PUB + 'store/returns/202611/a.jpg']: jpeg(1), [PUB + 'store/return-videos/202611/v.mp4']: mp4, [PUB + 'store/support/202611/b.jpg']: jpeg(2), [PUB + 'store/support/202611/notapicture.jpg']: Buffer.from('<html>hello</html>'), [PUB + 'store/proofs/202611/handover.jpg']: jpeg(3),
      [PUB + 'store/products/202611/slip.jpg']: jpeg(4), [PUB + 'store/products/202611/phone.jpg']: jpeg(5), [PUB + 'store/products/202611/phone-small.jpg']: jpeg(6) });
    const boss = (route, body, extra) => b.call(route, 'boss', body || {}, extra);
    const before = JSON.stringify([...b.db._store.entries()].filter(([k]) => /^store_(returns|ticket_messages|orders)\//.test(k)));
    for (const route of ['GET /api/admin/store/evidence', 'POST /api/admin/store/evidence/move', 'POST /api/admin/store/evidence/purge']) assert.strictEqual((await b.call(route, 'u_manager', {}, { role: 'MANAGER' })).status, 403, route + ': the owner\'s alone');
    assert.deepStrictEqual((await boss('GET /api/admin/store/evidence')).body, { toMove: 7, alreadyPrivate: 1, elsewhere: 0, privateBucket: false }, 'the transfer slip is counted although it sits among the product pictures: the record uses it as a proof');
    assert.match((await boss('POST /api/admin/store/evidence/move')).body.message, /no private bucket/);
    assert.strictEqual(JSON.stringify([...b.db._store.entries()].filter(([k]) => /^store_(returns|ticket_messages|orders)\//.test(k))), before, 'looking, and failing to start, change nothing');
    b.state.privateBucket = 'salog-private';
    // a copy that does not come back the same: the record is left exactly as it was
    b.state.corruptPrivate = true;
    const bad = (await boss('POST /api/admin/store/evidence/move', { limit: 1 })).body;
    assert.deepStrictEqual([bad.moved, bad.failed.map((f) => f.why), b.db._store.get('store_returns/RET-AAAAAAAA-0A1B2C3D').photos[0]], [0, ['the private copy did not come back the same'], PUB + 'store/returns/202611/a.jpg']);
    b.state.corruptPrivate = false;
    // a few at a time
    const first = (await boss('POST /api/admin/store/evidence/move', { limit: 2 })).body;
    assert.deepStrictEqual([first.moved, first.failed.map((f) => f.why), first.left], [1, ['it could not be read at its public address'], 6]);
    const rest = (await boss('POST /api/admin/store/evidence/move', { limit: 50 })).body;
    const ret = b.db._store.get('store_returns/RET-AAAAAAAA-0A1B2C3D'), msg = b.db._store.get('store_ticket_messages/TKT-000001-0'), order = b.db._store.get('store_orders/STO-A');
    assert.deepStrictEqual([rest.moved, rest.failed.map((f) => f.why).sort(), rest.left], [4, ['it could not be read at its public address', 'it is not a picture or a video this tool can move'], 2]);
    assert.deepStrictEqual([ret.photos, ret.videos, ret.given.proof, ret.given.method, ret.status, msg.files, msg.text, order.track, (await boss('GET /api/admin/store/evidence')).body],
      [['r2key:store/returns/202611/a.jpg', PUB + 'store/returns/202611/gone.jpg'], ['r2key:store/return-videos/202611/v.mp4'], 'r2key:store/products/202611/slip.jpg', 'TRANSFER', 'REFUNDED',
        ['r2key:store/support/202611/b.jpg', PUB + 'store/support/202611/notapicture.jpg'], 'See the picture', { carrier: 'GIG', proof: 'r2key:store/proofs/202611/handover.jpg' }, { toMove: 2, alreadyPrivate: 6, elsewhere: 0, privateBucket: true }],
      'only the address changed, and only where the copy was proved; what could not be moved stands as it was');
    // the private copy is the same bytes; the public copy is still there; each move is written down
    const moves = [...b.db._store.entries()].filter(([k]) => k.startsWith('store_evidence_moves/')).map(([, v]) => v);
    assert.deepStrictEqual([b.calls.stored['https://r2.example/salog-private/store/returns/202611/a.jpg'].equals(jpeg(1)), !!b.calls.stored[PUB + 'store/returns/202611/a.jpg'], moves.length, moves.every((m) => m.by === 'boss' && m.purgedAt === 0 && /^[0-9a-f]{64}$/.test(m.sha256)), b.calls.deleted], [true, true, 5, true, []]);
    // THE PAYMENT PROOF: copied, the same size and SHA-256 as the public one, the record changed after that; its public copy still there
    const slip = moves.find((m) => m.key === 'store/products/202611/slip.jpg'), copy = b.calls.stored['https://r2.example/salog-private/store/products/202611/slip.jpg'];
    assert.deepStrictEqual([slip.proof, slip.doc, slip.bytes, slip.sha256, copy.equals(jpeg(4)), !!b.calls.stored[PUB + 'store/products/202611/slip.jpg']],
      [true, 'store_returns/RET-AAAAAAAA-0A1B2C3D', jpeg(4).length, realCrypto.createHash('sha256').update(jpeg(4)).digest('hex'), true, true]);
    assert.ok((await boss('GET /api/admin/store/goods-returns', {}, { query: { status: 'ALL' } })).body.returns[0].given.proof.startsWith('https://r2.example/salog-private/store/products/202611/slip.jpg'), 'staff still see the proof, through a signed address');
    // ORDINARY PRODUCT PICTURES: not counted, not copied, not logged, not changed
    const untouched = () => [b.db._store.get('store_products/p9').images, b.db._store.get('store_products/p9').thumbs, !!b.calls.stored[PUB + 'store/products/202611/phone.jpg'], !!b.calls.stored['https://r2.example/salog-private/store/products/202611/phone.jpg'], moves.some((m) => /phone/.test(m.key))];
    assert.deepStrictEqual(untouched(), [[PUB + 'store/products/202611/phone.jpg'], [PUB + 'store/products/202611/phone-small.jpg'], true, false, false]);
    // and staff are shown it through an address this server signs
    assert.ok((await boss('GET /api/admin/store/goods-returns', {}, { query: { status: 'ALL' } })).body.returns[0].photos[0].startsWith('https://r2.example/salog-private/store/returns/202611/a.jpg'));
    // ---- removing the public copies: asked for in a word, not before a week, and only what is still proved
    assert.match((await boss('POST /api/admin/store/evidence/purge', {})).body.message, /confirm: DELETE/);
    assert.deepStrictEqual([(await boss('POST /api/admin/store/evidence/purge', { confirm: 'DELETE' })).body.removed, b.calls.deleted], [0, []], 'too soon');
    b.tick(8 * 86400000);
    delete b.calls.stored['https://r2.example/salog-private/store/support/202611/b.jpg'];                 // (a private copy that has since gone missing)
    b.db._store.get('store_orders/STO-A').track.proof = PUB + 'store/proofs/202611/handover.jpg';          // (a record put back to its public address)
    const purged = (await boss('POST /api/admin/store/evidence/purge', { confirm: 'DELETE', limit: 50 })).body;
    assert.deepStrictEqual([purged.removed, purged.kept.map((k) => k.why).sort(), b.calls.deleted.sort()],
      [3, ['a record still uses the public address', 'the private copy is not there, or not the same'], ['https://r2.example/store/products/202611/slip.jpg', 'https://r2.example/store/return-videos/202611/v.mp4', 'https://r2.example/store/returns/202611/a.jpg']],
      'the proof\'s public copy goes only now: a week on, its private copy read again and found the same');
    assert.deepStrictEqual([untouched().slice(0, 4), b.calls.deleted.some((u) => /phone/.test(u))], [[[PUB + 'store/products/202611/phone.jpg'], [PUB + 'store/products/202611/phone-small.jpg'], true, false], false], 'the product\'s pictures are public still');
    assert.strictEqual((await boss('POST /api/admin/store/evidence/purge', { confirm: 'DELETE', limit: 50 })).body.removed, 0, 'what was removed is not removed again');

    // ---- a proof that is ALSO a product's picture (the same file used both ways): it is copied for the record, and its public copy is never removed
    const both = PUB + 'store/products/202611/shared.jpg';
    const c = build({ 'store_products/p9': product({ images: [both] }), 'store_orders/STO-B': { buyerId: 'amina', status: 'DELIVERED', items: [], track: { proof: both } } }, { privateBucket: 'salog-private' });
    c.calls.stored[both] = jpeg(7);
    assert.deepStrictEqual([(await c.call('POST /api/admin/store/evidence/move', 'boss', {})).body.moved, c.db._store.get('store_orders/STO-B').track.proof, c.db._store.get('store_products/p9').images], [1, 'r2key:store/products/202611/shared.jpg', [both]]);
    c.tick(8 * 86400000);
    const kept = (await c.call('POST /api/admin/store/evidence/purge', 'boss', { confirm: 'DELETE' })).body;
    assert.deepStrictEqual([kept.removed, kept.kept.map((k) => k.why), c.calls.deleted, !!c.calls.stored[both]], [0, ['a product still shows this picture'], [], true]);

    // ---- ONE FILE NAMED BY TWO RECORDS (one slip, the proof of two refunds; and the same picture on a third record of another kind):
    // its public copy is not removed while ANY of them still names the public address - whichever record's move is being looked at
    const shared = PUB + 'store/proofs/202611/one-slip.jpg';
    const ret2 = (n) => ({ orderId: 'STO-' + n, buyerId: 'amina', items: [], status: 'REFUNDED', createdAt: n, photos: [], videos: [], given: { method: 'TRANSFER', proof: shared, amountKobo: 1 } });
    const d = build({ 'store_returns/RET-AAAAAAAA-0A1B2C3D': ret2(1), 'store_returns/RET-BBBBBBBB-0A1B2C3D': ret2(2), 'store_ticket_messages/TKT-000009-0': { ticketId: 'TKT-000009', buyerId: 'amina', from: 'STAFF', text: 'Here is the slip', files: [shared], at: 3 } }, { privateBucket: 'salog-private' });
    d.calls.stored[shared] = jpeg(8);
    const own = (route, body) => d.call(route, 'boss', body || {});
    const proofOf = (id) => d.db._store.get(`store_returns/${id}`).given.proof, PRIV = 'r2key:store/proofs/202611/one-slip.jpg';
    assert.deepStrictEqual([(await own('POST /api/admin/store/evidence/move', { limit: 1 })).body.moved, proofOf('RET-AAAAAAAA-0A1B2C3D'), proofOf('RET-BBBBBBBB-0A1B2C3D'), d.db._store.get('store_ticket_messages/TKT-000009-0').files], [1, PRIV, shared, [shared]], 'the first record is moved; the other two still show the public copy');
    const logs = () => [...d.db._store.entries()].filter(([k]) => k.startsWith('store_evidence_moves/')).map(([, v]) => v);
    const purge = async () => (await own('POST /api/admin/store/evidence/purge', { confirm: 'DELETE' })).body;
    d.tick(8 * 86400000);
    let out = await purge();
    assert.deepStrictEqual([out.removed, out.kept.map((k) => k.why), d.calls.deleteAsked, logs().map((l) => l.purgedAt), !!d.calls.stored[shared]], [0, ['a record still uses the public address'], [], [0], true], 'a week has passed and the first record is private - and nothing is removed, and no move is marked done');
    // a new record cannot come to name the public address in the meantime: sent in, it is not kept
    assert.deepStrictEqual((await d.call('POST /api/store/tickets', 'amina', { category: 'OTHER', subject: 'The same picture', text: 'Sending the old address again.', files: [shared] })).status, 200);
    assert.deepStrictEqual(d.db._store.get('store_ticket_messages/TKT-000001-0').files, [], 'so nothing starts using the public copy while it waits to be removed');
    // the other two are moved; the week is counted from the LAST of the three
    assert.strictEqual((await own('POST /api/admin/store/evidence/move', { limit: 5 })).body.moved, 2);
    assert.deepStrictEqual([proofOf('RET-BBBBBBBB-0A1B2C3D'), d.db._store.get('store_ticket_messages/TKT-000009-0').files, logs().length], [PRIV, [PRIV], 3]);
    out = await purge();
    assert.deepStrictEqual([out.removed, d.calls.deleteAsked, logs().map((l) => l.purgedAt)], [0, [], [0, 0, 0]], 'every record is private now, but two of the moves are an hour old: not yet');
    d.tick(8 * 86400000);
    // removing fails: no move is marked, and it is tried again
    d.state.deleteFails = true;
    out = await purge();
    assert.deepStrictEqual([out.removed, out.kept.map((k) => k.why), d.calls.deleteAsked.length, d.calls.deleted, logs().map((l) => l.purgedAt)], [0, ['the public copy could not be removed'], 1, [], [0, 0, 0]]);
    d.state.deleteFails = false;
    // removed ONCE, and all three moves marked together
    out = await purge();
    const marks = logs().map((l) => l.purgedAt);
    assert.deepStrictEqual([out.removed, out.kept, d.calls.deleted, marks.every((x) => x === d.now()), marks.length], [1, [], ['https://r2.example/store/proofs/202611/one-slip.jpg'], true, 3], 'one file, three moves: one removal');
    // asked again: nothing is asked of the storage
    out = await purge(); out = await purge();
    assert.deepStrictEqual([out.removed, d.calls.deleted.length, d.calls.deleteAsked.length], [0, 1, 2], 'exactly one successful removal, ever');
    // a move of that file whose mark did not get written: marked, without removing anything again
    d.db._store.get([...d.db._store.keys()].find((k) => k.startsWith('store_evidence_moves/'))).purgedAt = 0;
    out = await purge();
    assert.deepStrictEqual([out.removed, d.calls.deleteAsked.length, logs().every((l) => l.purgedAt > 0)], [0, 2, true]);
    assert.ok((await d.call('GET /api/admin/store/goods-returns', 'boss', {}, { query: { status: 'ALL' } })).body.returns.every((r) => r.given.proof.startsWith('https://r2.example/salog-private/store/proofs/202611/one-slip.jpg')), 'and every record still shows its proof, from the private copy');
  });

  it('STORE-53: the second step, across every route - with it required, no change that moves money gets through without it, for the owner or anyone; reading never needs it; nobody is shut out for good', async () => {
    const ON = Object.assign({}, SETTINGS, { security: { require2fa: true, twoPeopleAboveKobo: null } });
    const b = build({ 'store_products/p1': product({ stock: 5 }) }, { settings: ON });
    const SECOND = { auth_time: 1, firebase: { sign_in_second_factor: 'totp' } };
    const { permOf, SECOND_STEP } = b.store._;
    const params = { id: 'x', uid: 'x', ref: 'x', mid: 'x', n: '0' };
    const routes = Object.keys(b.guards).filter((r) => r.includes('/api/admin/store/'));
    const needs = (route) => { const [method, path] = route.split(' '); return method !== 'GET' && SECOND_STEP.includes(permOf(method, path)); };
    const blocked = (r) => r.status === 403 && /second step/.test(String(r.body && r.body.message));
    assert.deepStrictEqual(['payments', 'books', 'settings', 'credit', 'purchases', 'purchases.approve', 'stock', 'promos', 'goods', 'counter', 'orders.cancel', 'owner'].filter((x) => !SECOND_STEP.includes(x)), []);
    const guarded = routes.filter(needs).map((r) => r.replace('/api/admin/store', '')).sort();
    for (const must of ['POST /goods-returns/:id/received', 'POST /goods-returns/:id/refunded', 'POST /orders/:id/settle', 'POST /buyers/:uid/receive', 'POST /orders/:id/paid-by-hand', 'POST /orders/:id/refund-retry', 'POST /returns/:ref/retry', 'POST /orders/:id/cancel', 'POST /counter-sale', 'POST /expenses', 'POST /funds', 'POST /purchases', 'POST /purchases/:id/pay',
      'POST /buyers/:uid/credit', 'POST /chargebacks/:id/outcome', 'POST /periods/:id/close', 'POST /periods/:id/reopen', 'POST /coupons', 'POST /products', 'PUT /products/:id', 'POST /products/:id/stock', 'PUT /settings', 'POST /staff', 'DELETE /staff/:uid', 'POST /evidence/move', 'POST /evidence/purge']) assert.ok(guarded.includes(must), must + ' is a financial change');
    for (const route of routes) {
      const without = await b.call(route, 'boss', {}, { params }), withIt = await b.call(route, 'boss', {}, { params, claims: SECOND });
      assert.strictEqual(blocked(without), needs(route), route + ' without a second step');
      assert.strictEqual(blocked(withIt), false, route + ' with one');
      if (route.startsWith('GET ')) assert.notStrictEqual(without.status, 403, route + ': reading is never held back');
    }
    // staff: the same - a role's own work, when it is money, needs it; with it, the role's permissions are what they were
    const exp = { kind: 'OTHER', amountKobo: 100000, method: 'CASH', note: 'Paper for the printer', key: 'aaaaaaaaaaaaaaaa' };
    const acct = (extra) => b.call('POST /api/admin/store/expenses', 'u_accountant', exp, Object.assign({ role: 'ACCOUNTANT' }, extra));
    assert.deepStrictEqual([blocked(await acct()), (await acct({ claims: SECOND })).status, (await b.call('POST /api/admin/store/products', 'u_accountant', {}, { role: 'ACCOUNTANT', claims: SECOND })).body.message, (await b.call('GET /api/admin/store/books', 'u_accountant', {}, { role: 'ACCOUNTANT' })).status],
      [true, 200, 'Your role does not allow this', 200], 'a second step adds nothing to what a role may do');
    // NOBODY IS SHUT OUT FOR GOOD: without the step one can still sign in, read everything, see that it is required (and so set
    // one up - that is between the browser and Firebase, and no route here stands in its way); it is switched off only by someone who has it
    const who = (await b.call('GET /api/admin/store/who', 'boss')).body;
    assert.deepStrictEqual([who.require2fa, who.secondStep, (await b.call('GET /api/admin/store/settings', 'boss')).status], [true, false, 200]);
    const off = { settings: { security: { require2fa: false } } };
    assert.deepStrictEqual([blocked(await b.call('PUT /api/admin/store/settings', 'boss', off)), (await b.call('PUT /api/admin/store/settings', 'boss', off, { claims: SECOND })).status, blocked(await acct({ key: 'bbbbbbbbbbbbbbbb' }))], [true, 200, false]);
  });
  it('STORE-54: a debt stays with its account - an account that owes the shop cannot be deleted, is told how much, and can once the last kobo is paid; nothing of the debt is touched by asking', async () => {
    const docs = () => ({ 'store_products/p1': product({ priceKobo: 15000000, stock: 20 }), 'store_buyers/amina': trader(), 'store_buyers/musa': trader({ shopName: 'Musa and Sons' }) });
    const b = build(docs(), { settings: CREDIT_ON });
    const may = (uid, lang) => b.store.accountBlock(uid, lang);
    const buyer = (uid) => b.db._store.get(`store_buyers/${uid}`);
    // NOTHING OWED: the account may go, as before - and an order merely waiting to be paid for is not a debt
    assert.strictEqual(await may('amina'), '');
    const unpaid = await checkout(b, [{ productId: 'p1', qty: 1 }], PICKUP, 'musa');
    assert.deepStrictEqual([b.order(unpaid).status, (await b.store._.debtOf('musa')).owedKobo, await may('musa')], ['AWAITING_PAYMENT', 0, '']);
    // (she was told she may go, and did not: the account is an ordinary one again)
    assert.deepStrictEqual([buyer('amina').deleting.at, await b.store.accountKeep('amina'), buyer('amina').deleting, await b.store.accountKeep('amina')], [b.now(), true, null, false]);
    // ₦150,000 TAKEN ON CREDIT: the account stays, and is told the figure
    const taken = await onCredit(b, [{ productId: 'p1', qty: 1 }]);
    const id = taken.body.orderId;
    assert.deepStrictEqual([taken.status, b.order(id).creditState, buyer('amina').owedKobo, (await b.store._.debtOf('amina')).owedKobo], [200, 'OWED', 15000000, 15000000]);
    assert.deepStrictEqual([await may('amina'), await may('amina', 'ha')], ['You still owe ₦150,000 on Salog Store. Pay it in full first, then delete your account.', 'Har yanzu ana bin ka ₦150,000 a Salog Store. Ka biya duka tukuna, sannan ka goge asusunka.']);
    // asking changed nothing: the order, the debt, the invoice and the trader's record are as they were, and the account still sees them
    const inv = async () => (await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id } })).body.invoice;
    assert.deepStrictEqual([b.order(id).creditState, b.order(id).totalKobo, buyer('amina').owedKobo, buyer('amina').deleting, (await inv()).balanceKobo, (await b.call('GET /api/store/orders', 'amina')).body.orders.length], ['OWED', 15000000, 15000000, null, 15000000, 1]);   // (a refused asking marks nothing)
    // ₦50,000 PAID: ₦100,000 is left, and the account still stays
    const settle = (amountKobo, key) => b.call('POST /api/admin/store/orders/:id/settle', 'admin', { method: 'CASH', amountKobo, note: 'Paid at the shop', key }, { params: { id } });
    assert.strictEqual((await settle(5000000, 'aaaaaaaa')).status, 200);
    assert.deepStrictEqual([b.order(id).creditPaidKobo, buyer('amina').owedKobo, (await b.store._.debtOf('amina')).owedKobo, await may('amina'), (await inv()).balanceKobo, (await inv()).receipts.length],
      [5000000, 10000000, 10000000, 'You still owe ₦100,000 on Salog Store. Pay it in full first, then delete your account.', 10000000, 1]);
    // someone else's debt is nobody's business but theirs: another account is not held back by it, and cannot touch it
    assert.deepStrictEqual([await may('musa') === '' || /on its way/.test(await may('musa')), (await b.call('GET /api/store/orders/:id', 'musa', {}, { params: { id } })).status, (await b.call('POST /api/store/orders/:id/cancel', 'musa', {}, { params: { id } })).status, b.order(id).creditState, buyer('amina').owedKobo], [true, 404, 404, 'OWED', 10000000]);
    // the shop's side of a deletion that somehow went ahead: a record that says money is owed is not removed, and it is said
    assert.deepStrictEqual([await b.store.accountErase('amina'), buyer('amina').owedKobo, b.order(id).creditState, b.order(id).buyerId, b.db._store.get('store_ops/state').problems.slice(-1)[0].where], ['DEBT', 10000000, 'OWED', 'amina', 'account erase with a debt']);
    // PAID IN FULL: now it may go
    assert.strictEqual((await settle(10000000, 'bbbbbbbb')).status, 200);
    assert.deepStrictEqual([b.order(id).creditState, buyer('amina').owedKobo, (await b.store._.debtOf('amina')).owedKobo], ['SETTLED', 0, 0]);
    for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id } });
    assert.strictEqual(await may('amina'), '');
    // ...and from that answer on it can take nothing on credit: "nothing is owed" stays true until it is gone
    const again = await onCredit(b, [{ productId: 'p1', qty: 1 }]);
    assert.deepStrictEqual([again.status, /being deleted/.test(again.body.message), buyer('amina').owedKobo, [...b.db._store.keys()].filter((k) => k.startsWith('store_orders/')).length], [400, true, 0, 2]);
    // gone: the trader's record is removed; the order, its payments and its invoice number are kept as they were
    const kept = JSON.stringify([b.order(id).totalKobo, b.order(id).creditPayments, b.order(id).invoiceNo, b.order(id).creditState]);
    await b.store.accountErase('amina');
    assert.deepStrictEqual([buyer('amina'), JSON.stringify([b.order(id).totalKobo, b.order(id).creditPayments, b.order(id).invoiceNo, b.order(id).creditState]), b.order(id).creditPayments.length], [undefined, kept, 2]);
    // a debt on an old order, behind hundreds of newer ones, is found; and a running total with no order to show for it still holds the account
    const old = { 'store_buyers/amina': trader({ owedKobo: 0 }), 'store_orders/STO-9999-OLD0000000': { buyerId: 'amina', status: 'DELIVERED', pay: 'CREDIT', creditState: 'OWED', totalKobo: 2500000, creditPaidKobo: 0, createdAt: 1 } };
    for (let n = 0; n < 520; n++) old[`store_orders/STO-9${String(n).padStart(3, '0')}-NEW0000000`] = { buyerId: 'amina', status: 'DELIVERED', pay: 'PAYSTACK', totalKobo: 100, createdAt: 1000 + n };
    assert.strictEqual(await build(old, { settings: CREDIT_ON }).store.accountBlock('amina'), 'You still owe ₦25,000 on Salog Store. Pay it in full first, then delete your account.');
    assert.strictEqual(await build({ 'store_buyers/amina': trader({ owedKobo: 700000 }) }, { settings: CREDIT_ON }).store.accountBlock('amina'), 'You still owe ₦7,000 on Salog Store. Pay it in full first, then delete your account.');
    // THE DOOR ITSELF: the route that deletes an account asks the shop first, refuses on its answer, and deletes only the caller's own account
    const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'index.js'), 'utf8');
    const route = src.slice(src.indexOf("app.post('/api/account/delete'")), ask = route.indexOf('storeHooks.accountBlock(uid'), refuse = route.indexOf('if (shopSays) return fail(res, 409, shopSays);'), erase = route.indexOf('storeHooks.accountErase(uid)');
    assert.ok(ask > 0 && refuse > ask && erase > refuse, 'asked, refused on the answer, and only then anything removed');
    assert.match(route.slice(0, ask), /const uid = req\.uid;/, 'whose account: the signed-in caller\'s, never a name sent in');
  });
  it('STORE-55: the last check before an account goes is the whole check; "being deleted" is a state, not a quarter of an hour; a purchase on credit and a deletion cannot cross; done twice, it is done once', async () => {
    const all = (b, pre) => [...b.db._store.entries()].filter(([k]) => k.startsWith(pre));
    // ---- THE RECORDS DISAGREE: an order on credit is still owed, but the trader's running total says nothing is.
    // Called directly, the shop's part of a deletion removes and changes NOTHING - and says so.
    const seed = () => ({ 'store_products/p1': product({ priceKobo: 15000000, stock: 20 }), 'store_buyers/amina': trader({ owedKobo: 0 }),
      'store_orders/STO-AAAA-0123456789': { buyerId: 'amina', status: 'DELIVERED', pay: 'CREDIT', creditState: 'OWED', totalKobo: 15000000, creditPaidKobo: 5000000, creditPayments: [{ amountKobo: 5000000, by: 'ADMIN', at: 1 }], invoiceNo: 'INV-000001', createdAt: 1 },
      'store_orders/STO-BBBB-0123456789': { buyerId: 'amina', status: 'AWAITING_PAYMENT', pay: 'PAYSTACK', totalKobo: 100, createdAt: 2 },
      'store_notices/N1': { uid: 'amina', kind: 'PAID', en: { title: 'a', body: 'b' }, ha: { title: 'a', body: 'b' }, read: false, at: 1 }, 'store_device_tokens/d1': { uid: 'amina', token: 't'.repeat(30), lang: 'en' },
      'store_tickets/TKT-000001': { buyerId: 'amina', buyerName: 'Amina Bello', shopName: 'Bello Stores', buyerPhone: '08031234567', kind: 'COMPLAINT', category: 'OTHER', subject: 'S', status: 'RESOLVED', createdAt: 1 },
      'store_alerts/boss': { at: 1 }, 'store_device_tokens/y': { uid: 'boss', token: 'b'.repeat(30), lang: 'en' } });
    const b = build(seed(), { settings: CREDIT_ON, push: () => 'ok' });
    const before = JSON.stringify(all(b, 'store_').filter(([k]) => !k.startsWith('store_ops/') && !k.startsWith('store_settings/')));
    assert.strictEqual((await b.store._.debtOf('amina')).owedKobo, 10000000, 'what the order says is left: 150,000 less the 50,000 paid');
    assert.strictEqual(await b.store.accountErase('amina'), 'DEBT');
    assert.strictEqual(JSON.stringify(all(b, 'store_').filter(([k]) => !k.startsWith('store_ops/') && !k.startsWith('store_settings/'))), before, 'the trader\'s record, both orders, the payment on it, the notice, the phone and the complaint: all exactly as they were');
    assert.deepStrictEqual([b.db._store.get('store_ops/state').problems.map((x) => x.where), b.calls.pushes.map((x) => x.kind)], [['account erase with a debt'], ['OPS_ALERT']], 'written down, and said to the company\'s people');
    assert.match(await b.store.accountBlock('amina'), /^You still owe ₦100,000 on Salog Store\./, 'and the question before it says the same');

    // ---- "BEING DELETED" DOES NOT RUN OUT while a deletion could still be running
    const c = build({ 'store_products/p1': product({ priceKobo: 1000000, stock: 20 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    const buy = () => onCredit(c, [{ productId: 'p1', qty: 1 }]);
    const buyer = () => c.db._store.get('store_buyers/amina');
    assert.strictEqual(await c.store.accountBlock('amina'), '');
    for (const wait of [16 * 60000, 2 * 3600000, 20 * 3600000]) { c.tick(wait); const r = await buy(); assert.deepStrictEqual([r.status, /being deleted/.test(r.body.message), buyer().owedKobo], [400, true, 0], `still shut ${Math.round(wait / 60000)} minutes further on`); }
    // the deletion is called off (the route does this wherever it stops short): an ordinary account again, at once
    assert.deepStrictEqual([await c.store.accountKeep('amina'), (await buy()).status, buyer().owedKobo, buyer().deleting], [true, 200, 1000000, null]);
    // the server died in the middle and nobody called it off: a day later the state belongs to no deletion, and the next purchase clears it
    const dead = build({ 'store_products/p1': product({ priceKobo: 1000000, stock: 20 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    await dead.store.accountBlock('amina'); dead.tick(23 * 3600000);
    assert.strictEqual((await onCredit(dead, [{ productId: 'p1', qty: 1 }])).status, 400, 'not yet');
    dead.tick(2 * 3600000);
    assert.deepStrictEqual([(await onCredit(dead, [{ productId: 'p1', qty: 1 }])).status, dead.db._store.get('store_buyers/amina').deleting, dead.db._store.get('store_buyers/amina').owedKobo], [200, null, 1000000]);
    // ...and a deletion begun before that purchase, coming back to finish, finds the debt and stops
    assert.deepStrictEqual([await dead.store.accountErase('amina'), dead.db._store.has('store_buyers/amina')], ['DEBT', true]);

    // ---- THE RACE: a purchase on credit lands AFTER the orders were read and BEFORE the record is removed.
    // (Done here by letting it land the instant that reading ends - as the database could order two requests.)
    const r = build({ 'store_products/p1': product({ priceKobo: 1000000, stock: 20 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    assert.strictEqual(await r.store.accountBlock('amina'), '');
    const doc = r.db.doc.bind(r.db); let landed = false;
    r.db.doc = (path) => { const ref = doc(path); if (path !== 'store_buyers/amina') return ref; const get = ref.get.bind(ref);
      ref.get = async () => { const got = await get(), was = got.data(), snap = { exists: got.exists, id: got.id, data: () => was };   // (what was read is what was there then)
        if (!landed) { landed = true;   // the reading of the whole debt has just ended, clean; now the purchase commits
        r.db._store.set('store_buyers/amina', Object.assign({}, r.db._store.get('store_buyers/amina'), { owedKobo: 1000000 }));   // (a new version of the record: what was just read stays as it was read)
        r.db._store.set('store_orders/STO-RACE-0123456789', { buyerId: 'amina', status: 'PAID', pay: 'CREDIT', creditState: 'OWED', totalKobo: 1000000, creditPaidKobo: 0, createdAt: 5 }); } return snap; };
      return ref; };
    assert.deepStrictEqual([await r.store.accountErase('amina'), landed, r.db._store.has('store_buyers/amina'), r.db._store.get('store_buyers/amina').owedKobo, r.db._store.get('store_orders/STO-RACE-0123456789').creditState, r.db._store.get('store_buyers/amina').deleting],
      ['DEBT', true, true, 1000000, 'OWED', null], 'the removal read the record again in its own transaction, saw the debt, and removed nothing');
    // the other order of events: the record is gone first - then there is nothing to buy on credit with
    const g = build({ 'store_products/p1': product({ priceKobo: 1000000, stock: 20 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    await g.store.accountBlock('amina');
    assert.deepStrictEqual([await g.store.accountErase('amina'), g.db._store.has('store_buyers/amina'), (await onCredit(g, [{ productId: 'p1', qty: 1 }])).status, all(g, 'store_orders/').length], [undefined, false, 400, 0]);

    // ---- DONE TWICE (a retry after a fault half-way): the second time finds the record already gone, carries on, and changes nothing more
    const t = build({ 'store_buyers/amina': trader(), 'store_orders/STO-CCCC-0123456789': { buyerId: 'amina', status: 'AWAITING_PAYMENT', pay: 'PAYSTACK', totalKobo: 100, createdAt: 2 },
      'store_orders/STO-DDDD-0123456789': { buyerId: 'amina', status: 'DELIVERED', pay: 'CREDIT', creditState: 'SETTLED', totalKobo: 500, creditPaidKobo: 500, invoiceNo: 'INV-000002', createdAt: 1 },
      'store_notices/N1': { uid: 'amina', kind: 'PAID', en: { title: 'a', body: 'b' }, ha: { title: 'a', body: 'b' }, read: false, at: 1 } }, { settings: CREDIT_ON });
    assert.strictEqual(await t.store.accountBlock('amina'), '');
    assert.strictEqual(await t.store.accountErase('amina'), undefined);
    const once = JSON.stringify(all(t, 'store_'));
    assert.deepStrictEqual([t.db._store.has('store_buyers/amina'), t.order('STO-CCCC-0123456789').status, t.order('STO-DDDD-0123456789').creditState, t.order('STO-DDDD-0123456789').invoiceNo, all(t, 'store_notices/').length], [false, 'CANCELLED', 'SETTLED', 'INV-000002', 0]);
    t.tick(60000);
    assert.deepStrictEqual([await t.store.accountErase('amina'), JSON.stringify(all(t, 'store_')), t.db._store.has('store_ops/state')], [undefined, once, false], 'nothing more, and nothing reported');
  });
  it('STORE-56: a deletion that stops after the shop has done its part loses nothing - the trader\'s record is set aside, put back when the deletion stops, destroyed when it finishes, and found again if nobody said either', async () => {
    const seed = () => ({ 'store_products/p1': product({ priceKobo: 1000000, stock: 20 }), 'store_buyers/amina': trader({ creditLimitKobo: 7500000, market: 'Kantin Kwari' }) });
    const start = async (b) => { assert.strictEqual(await b.store.accountBlock('amina'), ''); assert.strictEqual(await b.store.accountErase('amina'), undefined); };
    const live = (b) => b.db._store.get('store_buyers/amina'), aside = (b) => b.db._store.get('store_buyers_gone/amina');
    const credit = (b) => onCredit(b, [{ productId: 'p1', qty: 1 }]);
    // the shop's part done: the record is not live, and not lost
    const b = build(seed(), { settings: CREDIT_ON }), was = Object.assign({}, live(b));
    await start(b);
    assert.deepStrictEqual([live(b), aside(b).creditState, aside(b).creditLimitKobo, aside(b).goneAt, (await credit(b)).status], [undefined, 'APPROVED', 7500000, b.now(), 400]);
    // THE DELETION STOPPED (the route says so): the record is back exactly as it was, an ordinary account, and it buys on credit at once
    assert.strictEqual(await b.store.accountKeep('amina'), true);
    const back = Object.assign({}, live(b)); delete back.updatedAt; delete back.deleting;
    assert.deepStrictEqual([back, live(b).deleting, aside(b), await b.store.accountKeep('amina'), (await credit(b)).status, live(b).owedKobo], [was, null, undefined, false, 200, 1000000]);
    // THE DELETION FINISHED: nothing of the trader is kept anywhere
    const f = build(seed(), { settings: CREDIT_ON });
    await start(f); await f.store.accountGone('amina');
    assert.deepStrictEqual([live(f), aside(f), await f.store.accountKeep('amina'), await f.store.accountHeal('amina')], [undefined, undefined, false, false]);
    // NOBODY SAID EITHER (the server died; putting it back failed): the account's own next visit puts it back -
    // not in the first quarter of an hour, and still marked as being deleted, so that a deletion still running cannot be overtaken by a debt
    const h = build(seed(), { settings: CREDIT_ON });
    await start(h);
    h.tick(14 * 60000);
    assert.deepStrictEqual([(await h.call('GET /api/store/me', 'amina')).status, live(h)], [200, undefined], 'too soon: a deletion may still be finishing');
    h.tick(2 * 60000);
    const me = (await h.call('GET /api/store/me', 'amina')).body;
    assert.deepStrictEqual([me.profile.shopName, live(h).creditState, live(h).creditLimitKobo, live(h).deleting.at === h.now(), aside(h), (await credit(h)).status, live(h).owedKobo], ['Bello Stores', 'APPROVED', 7500000, true, undefined, 400, 0], 'back, with its credit as it was allowed - and shut to credit until the mark is a day old');
    h.tick(24 * 3600000);
    assert.deepStrictEqual([(await credit(h)).status, live(h).deleting, live(h).owedKobo], [200, null, 1000000]);
    // ...and if that deletion WAS still running and now finishes: the record that had come back goes with it
    const late = build(seed(), { settings: CREDIT_ON });
    await start(late); late.tick(16 * 60000); await late.call('GET /api/store/me', 'amina');
    assert.ok(live(late) && live(late).deleting);
    await late.store.accountGone('amina');
    assert.deepStrictEqual([live(late), aside(late)], [undefined, undefined]);
    // a record that shows a debt is never destroyed by "it is gone" either: kept, and reported
    const owing = build({ 'store_buyers/amina': trader({ owedKobo: 300000 }) }, { settings: CREDIT_ON });
    await owing.store.accountGone('amina');
    assert.deepStrictEqual([live(owing).owedKobo, owing.db._store.get('store_ops/state').problems.map((x) => x.where)], [300000, ['account gone with a debt']]);
    // TIME ALONE DESTROYS NOTHING. The deletion stopped, nobody said so, and the sign-in service cannot be asked
    // (no answer; or it fails): the job runs every day and the trader comes back on the eighth day - and a year later - to everything
    for (const [name, accountExists] of [['cannot be asked', undefined], ['fails', async () => { throw Object.assign(new Error('auth is down'), { code: 'auth/internal-error' }); }], ['answers nothing', async () => undefined], ['answers for somebody else', async () => ({ uid: 'bala' })]]) {
      const w = build(seed(), { settings: CREDIT_ON, accountLookup: accountExists });
      await start(w);
      for (let day = 0; day < 8; day++) { w.tick(86400000); await w.store.sweep(); }
      assert.deepStrictEqual([aside(w).creditState, aside(w).creditLimitKobo, live(w)], ['APPROVED', 7500000, undefined], name + ': eight days, still set aside');
      w.tick(365 * 86400000); await w.store.sweep();
      const me = (await w.call('GET /api/store/me', 'amina')).body;
      assert.deepStrictEqual([me.profile.shopName, live(w).creditState, live(w).creditLimitKobo, aside(w)], ['Bello Stores', 'APPROVED', 7500000, undefined], name + ': back, shop and credit');
      // set aside for more than a year - and STILL nothing on credit the moment it is back: the mark is of now, not of then
      const atOnce = await credit(w);
      assert.deepStrictEqual([atOnce.status, live(w).deleting.at, live(w).owedKobo, [...w.db._store.keys()].filter((k) => k.startsWith('store_orders/')).length], [400, w.now(), 0, 0], name + ': nothing on credit at once');
      w.tick(24 * 3600000 - 60000);
      assert.deepStrictEqual([(await credit(w)).status, live(w).owedKobo], [400, 0], name + ': nor a minute before the day is out');
      w.tick(2 * 60000);
      assert.deepStrictEqual([(await credit(w)).status, live(w).deleting, live(w).owedKobo], [200, null, 1000000], name + ': and buys on credit again after a day with no new deletion');
    }
    // the very first thing the returning account does is a credit checkout (no other visit before it): refused all the same
    const first = build(seed(), { settings: CREDIT_ON });
    await start(first); first.tick(400 * 86400000);
    assert.deepStrictEqual([(await credit(first)).status, live(first).creditState, live(first).deleting.at, live(first).owedKobo, aside(first)], [400, 'APPROVED', first.now(), 0, undefined]);
    first.tick(24 * 3600000 + 60000);
    assert.deepStrictEqual([(await credit(first)).status, live(first).owedKobo], [200, 1000000]);
    // the service says the account STILL EXISTS: the job itself puts the record back (not on the first day, while a deletion may be running)
    const asked = [];
    const s = build(seed(), { settings: CREDIT_ON, accountLookup: async (uid) => { asked.push(uid); return { uid }; } });
    await start(s); s.tick(23 * 3600000); await s.store.sweep();
    assert.deepStrictEqual([asked, live(s), !!aside(s)], [[], undefined, true], 'not asked on the first day');
    s.tick(2 * 3600000); await s.store.sweep();
    assert.deepStrictEqual([asked, live(s).creditState, live(s).creditLimitKobo, live(s).deleting.at, aside(s)], [['amina'], 'APPROVED', 7500000, s.now(), undefined]);
    // put back by the job a day after the deletion began: the old mark would be over by now - nothing on credit at once, all the same
    assert.deepStrictEqual([(await credit(s)).status, live(s).owedKobo], [400, 0], 'put back by the job: nothing on credit at once');
    s.tick(23 * 3600000);
    assert.deepStrictEqual([(await credit(s)).status, live(s).owedKobo], [400, 0]);
    s.tick(2 * 3600000);
    assert.deepStrictEqual([(await credit(s)).status, live(s).deleting, live(s).owedKobo], [200, null, 1000000], 'a day after coming back, with no new deletion');
    // ...and a NEW deletion asked for in that day starts a new one (the debt check, the mark) as for any account
    const again = build(seed(), { settings: CREDIT_ON, accountLookup: async (uid) => ({ uid }) });
    await start(again); again.tick(25 * 3600000); await again.store.sweep();
    again.tick(3600000);
    assert.deepStrictEqual([await again.store.accountBlock('amina'), live(again).deleting.at, await again.store.accountErase('amina'), live(again), aside(again).creditState], ['', again.now(), undefined, undefined, 'APPROVED']);
    // only the service saying the account is GONE destroys what was set aside
    const g = build(seed(), { settings: CREDIT_ON, accountLookup: async () => { throw Object.assign(new Error('no user'), { code: 'auth/user-not-found' }); } });
    await start(g); g.tick(23 * 3600000); await g.store.sweep();
    assert.ok(aside(g), 'not on the first day');
    g.tick(2 * 3600000); await g.store.sweep();
    assert.deepStrictEqual([aside(g), live(g)], [undefined, undefined]);
    // the debt protection is as it was: an account that owes is never set aside at all
    const d = build({ 'store_buyers/amina': trader({ owedKobo: 500000 }) }, { settings: CREDIT_ON });
    assert.deepStrictEqual([await d.store.accountErase('amina'), aside(d), live(d).owedKobo], ['DEBT', undefined, 500000]);
  });
  it('STORE-57: the shop\'s day, month and year are Nigeria\'s - what happens in the first hour after midnight in Lagos belongs to the day that has just begun, in the accounts, in a closed month and in a coupon\'s days', async () => {
    // Two expenses an hour apart across midnight in Lagos between October and November 2025 (which is 23:00 UTC on 31 October),
    // and one recorded long ago, when a day was stamped with midnight UTC (one o'clock in Lagos, the same day).
    const novFirstLagos = Date.UTC(2025, 9, 31, 23, 0, 0);
    const exp = (at, amountKobo) => ({ kind: 'OTHER', amountKobo, method: 'CASH', reference: '', note: 'x', at, createdAt: 1, byUid: 'boss', voided: false, state: 'APPROVED' });
    const b = build({ 'store_products/p1': product({ stock: 5 }),
      'store_expenses/EXP-00000001-AAAAAAAA': exp(novFirstLagos - 30 * 60000, 1000),    // 11:30 at night, 31 October, in Lagos
      'store_expenses/EXP-00000002-AAAAAAAA': exp(novFirstLagos + 30 * 60000, 20000),   // half past midnight, 1 November, in Lagos (still 31 October in UTC)
      'store_expenses/EXP-00000003-AAAAAAAA': exp(Date.UTC(2025, 9, 1), 300000) });     // an old record: "1 October", stamped midnight UTC
    const boss = (route, body, extra) => b.call(route, 'boss', body || {}, extra);
    const spent = async (from, to) => (await boss('GET /api/admin/store/books', {}, { query: { from, to } })).body.profitAndLoss.expensesKobo;
    assert.deepStrictEqual([await spent('2025-10-01', '2025-10-31'), await spent('2025-11-01', '2025-11-30'), await spent('2025-10-31', '2025-10-31'), await spent('2025-11-01', '2025-11-01'), await spent('2025-09-01', '2025-09-30')],
      [301000, 20000, 1000, 20000, 0], 'October has the old record and the one before midnight; November the one after');
    // closing October takes the two that are October's - and November's first half-hour stays open
    const closed = await boss('POST /api/admin/store/periods/:id/close', { note: 'Month end' }, { params: { id: '2025-10' } });
    assert.deepStrictEqual([closed.status, closed.body.period.profitKobo], [200, -301000], 'October\'s loss is its two expenses - not November\'s first half-hour');
    const add = (date) => boss('POST /api/admin/store/expenses', { kind: 'OTHER', amountKobo: 5000, method: 'CASH', note: 'Late entry', date, key: 'k-' + date });
    const refusedOct = await add('2025-10-31'), okNov = await add('2025-11-01');
    assert.deepStrictEqual([refusedOct.status, okNov.status], [400, 200], 'a day of the closed month is shut; the first day of the next is not');
    const made = [...b.db._store.entries()].find(([k, v]) => k.startsWith('store_expenses/') && v.note === 'Late entry')[1];
    assert.strictEqual(made.at, novFirstLagos, 'a chosen day begins at midnight in Lagos');
    // the year, when no first day is given, begins at midnight in Lagos on 1 January: an expense at half past midnight that day is this year's
    const y = build({ 'store_expenses/EXP-00000004-AAAAAAAA': exp(Date.UTC(2024, 11, 31, 23, 30), 7000), 'store_expenses/EXP-00000005-AAAAAAAA': exp(Date.UTC(2024, 11, 31, 22, 30), 900) });
    assert.strictEqual((await y.call('GET /api/admin/store/books', 'boss', {})).body.profitAndLoss.expensesKobo, 7000);
    // a coupon's days are Lagos days: it begins at midnight there on its first day and lasts to the end of its last
    await boss('POST /api/admin/store/coupons', { code: 'LAGOS5', kind: 'PERCENT', value: 5, startsOn: '2025-12-10', endsOn: '2025-12-11', active: true });
    const c = b.db._store.get('store_coupons/LAGOS5');
    assert.deepStrictEqual([c.startsAt, c.endsAt], [Date.UTC(2025, 11, 9, 23), Date.UTC(2025, 11, 11, 23)]);
  });
  it('STORE-58: under every paper the admin page shows, the person chooses - a picture, or print / PDF - and the picture is made on the page itself, with nothing sent anywhere', () => {
    const html = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'store-admin.html'), 'utf8');
    assert.strictEqual((html.match(/,paperButtons\(/g) || []).length, 6, 'the invoice, the credit note, the sample invoice, the purchase paper, a customer\'s statement and the receipt of a payment towards all they owe');
    assert.ok(!/,printButton\);/.test(html), 'no paper is left with print alone');
    const made = html.slice(html.indexOf('async function paperPicture('), html.indexOf('const paperButtons='));
    assert.ok(/download:\(name\|\|'salog-store'\)\+'\.png'/.test(made) && /toDataURL\('image\/png'\)/.test(made));
    assert.ok(!/fetch\(|createObjectURL|blob:/.test(made), 'made in the browser: no request, no blob: address (the page\'s own rules refuse those)');
    // and the app: the same choice, the picture made from the PDF that was just drawn
    const kt = (f) => require('fs').readFileSync(require('path').join(__dirname, '..', '..', '..', 'storecore', 'src', 'main', 'java', 'com', 'salog', 'store', f), 'utf8');
    assert.ok(/fun picture\(pdf: File\): File/.test(kt('Papers.kt')) && /setType\(kindOf\(file\)\)/.test(kt('Papers.kt')));
    assert.ok(/if \(picture\) Papers\.picture\(pdf\) else pdf/.test(kt('ui/PaperScreens.kt')) && /CreateDocument\("image\/png"\)/.test(kt('ui/PaperScreens.kt')));
    assert.strictEqual((kt('Papers.kt').match(/const val WHITE/g) || []).length, 1);
  });
  it('STORE-59: a paper carries where it can be checked, as a QR code, and the company\'s seal - and the page the code leads to says what the paper should say, to anyone, and nothing more', async () => {
    const { qrRows } = require('../../qr');
    const b = build({ 'store_products/p1': product({ stock: 50 }), 'store_buyers/amina': trader({ shopName: 'Bello <b>Stores</b> & Sons' }) },
      { settings: Object.assign({}, CREDIT_ON, { invoice: { legalName: 'Salog Technologies and Commerce Limited', address: '24 Wambai Road, Kano', taxId: '', footer: '' },
        profile: { seal: 'https://pub-x.r2.dev/store/seal-1.png', officer: 'A. Bello' } }) });
    const unpaid = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    const id = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    await b.store.onPaid(paid(id, 10000000));
    const inv = (await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id } })).body.invoice;
    // the address is the order's own name on the shop's server; the code is that address, square, in 0 and 1
    assert.deepStrictEqual([inv.verifyUrl, inv.qr, inv.seller.seal], ['https://api.salogapp.com/store/check/' + id, qrRows('https://api.salogapp.com/store/check/' + id), 'https://pub-x.r2.dev/store/seal-1.png']);
    assert.ok(inv.qr.length >= 21 && inv.qr.every((r) => r.length === inv.qr.length && /^[01]+$/.test(r)));
    assert.deepStrictEqual((await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id } })).body.invoice.qr, inv.qr, 'the company prints the same code');
    // THE PAGE: no sign-in. It says whose paper it is, its number, the customer's name, what it came to and what is paid
    const page = await b.call('GET /store/check/:id', null, {}, { params: { id } });
    assert.strictEqual(page.status, 200);
    for (const word of ['Genuine', 'Salog Technologies and Commerce Limited', inv.number, '₦100,000', 'Paid in full', 'Be••• &lt;b••• &amp; So••']) assert.ok(page.body.includes(word), word);
    // the customer's name only as far as needed to compare it with the paper
    assert.ok(!page.body.includes('Bello') && !page.body.includes('Sons'));
    // ...as text: what a customer named their shop cannot become part of the page
    assert.ok(!page.body.includes('<b>Stores</b>'));
    // ...and nothing the paper's holder has no need of: no telephone, no address, no goods, no way into the app
    for (const secret of ['08031234567', 'Shago 14', 'Kasuwar Singer', 'Rice', 'salogstore://', id]) assert.ok(!page.body.includes(secret), secret);
    // not an order's name, an order that was never invoiced, a name of the wrong shape: one answer for all - "not known"
    const answers = [];
    for (const other of [unpaid, 'STO-AAAAAAA-0000000000', 'STO-x', '../../etc/passwd', '<script>alert(1)</script>', '']) {
      const r = await b.call('GET /store/check/:id', null, {}, { params: { id: other } });
      answers.push(r.status + ':' + r.body);
      assert.ok(!r.body.includes('<script>alert'), 'the name asked for is never written back');
    }
    assert.deepStrictEqual([new Set(answers).size, answers[0].startsWith('404:'), /Not known/.test(answers[0])], [1, true, true]);
    // part paid, on credit: the page says so, and what is still owed
    const c = build({ 'store_products/p1': product({ priceKobo: 1000000, stock: 20 }), 'store_buyers/amina': trader({ creditLimitKobo: 7500000 }) }, { settings: CREDIT_ON });
    const owed = (await onCredit(c, [{ productId: 'p1', qty: 2 }])).body.orderId;
    await c.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: owed } });
    const owing = (await c.call('GET /store/check/:id', null, {}, { params: { id: owed } })).body;
    assert.ok(/Not yet paid/.test(owing) && /Balance due/.test(owing) && owing.includes('₦20,000'));
    // THE SEAL AND THE LOGO AS DATA, for the admin page's picture of a paper (a browser may not copy them from the file server):
    // only the two saved in the settings, only the shop's own uploads, only real pictures - and only when asked for
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
    b.calls.stored['https://pub-x.r2.dev/store/seal-1.png'] = png;
    const asked = (await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id }, query: { pictures: '1' } })).body;
    assert.deepStrictEqual([asked.invoice.number, asked.pictures], [inv.number, { 'https://pub-x.r2.dev/store/seal-1.png': 'data:image/png;base64,' + png.toString('base64') }]);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/settings', 'boss', {}, { query: { pictures: '1' } })).body.pictures, asked.pictures, 'for the other papers: with the settings');
    assert.deepStrictEqual([Object.keys((await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id } })).body), Object.keys((await b.call('GET /api/admin/store/settings', 'boss', {})).body)], [['invoice', 'rollMm', 'printAs', 'mail'], ['settings', 'countries']], 'not unless asked for');
    assert.strictEqual((await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id }, query: { pictures: '1' } })).body.pictures, undefined, 'the buyer\'s route hands over no such thing');
    // not a picture at its address (an error page; a file too large), or an address that is not the shop's own upload: left out, nothing else fetched
    const odd = build({ 'store_buyers/amina': trader() }, { settings: Object.assign({}, CREDIT_ON, { profile: { logo: 'https://pub-x.r2.dev/store/logo-1.png', seal: 'https://pub-x.r2.dev/store/seal-2.png' } }) });
    odd.calls.stored['https://pub-x.r2.dev/store/logo-1.png'] = Buffer.from('<html>Not found</html>');
    odd.calls.stored['https://pub-x.r2.dev/store/seal-2.png'] = Buffer.concat([png, Buffer.alloc(2 * 1024 * 1024)]);
    assert.deepStrictEqual((await odd.call('GET /api/admin/store/settings', 'boss', {}, { query: { pictures: '1' } })).body.pictures, {});
    const far = build({ 'store_buyers/amina': trader(), 'store_settings/main': { profile: { logo: 'https://elsewhere.example/logo.png', seal: 'https://pub-x.r2.dev/private/x.png' } } }, {});
    assert.deepStrictEqual([(await far.call('GET /api/admin/store/settings', 'boss', {}, { query: { pictures: '1' } })).body.pictures, far.calls.gets], [{}, []]);
    // looking changes nothing
    const before = JSON.stringify([...b.db._store.entries()]);
    await b.call('GET /store/check/:id', null, {}, { params: { id } }); await b.call('GET /store/check/:id', null, {}, { params: { id: unpaid } });
    assert.strictEqual(JSON.stringify([...b.db._store.entries()]), before);
  });
  it('STORE-60: one invoice says the same thing wherever it is read - its date does not move when a debt is settled, a day is Nigeria\'s and written one way, and money with kobo keeps both digits', async () => {
    // 6 December 2025, 05:46 UTC when the clock starts. Taken on credit at half past midnight on the 7th in Lagos (23:36 UTC on the 6th).
    const b = build({ 'store_products/p1': product({ priceKobo: 1234550, stock: 20 }), 'store_buyers/amina': trader({ creditLimitKobo: 7500000 }) }, { settings: CREDIT_ON });
    b.tick(17 * 3600000 + 50 * 60000);
    const id = (await onCredit(b, [{ productId: 'p1', qty: 1 }])).body.orderId;
    const inv = async () => (await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id } })).body.invoice;
    const page = async () => (await b.call('GET /store/check/:id', null, {}, { params: { id } })).body;
    const taken = (await inv()).date;
    // on credit: an INVOICE - it asks for payment - and it stays one when the last of the debt is paid
    assert.strictEqual((await inv()).title, 'INVOICE');
    assert.deepStrictEqual([taken, new Date(taken).toISOString().slice(0, 10)], [b.now(), '2025-12-06']);
    // the page a paper is checked on writes that day as it is in Nigeria, with both digits - as the papers do
    assert.ok((await page()).includes('<b>07 Dec 2025</b>'), 'the 7th in Lagos, though still the 6th in UTC');
    // ...and money with kobo with both digits: 12,345.50 - not "12,345.5"
    assert.ok((await page()).includes('₦12,345.50') && !/₦12,345\.5</.test(await page()));
    // five days later the whole debt is paid: the invoice is PAID, the receipt carries that day - and the invoice's own date is the day the goods were taken
    b.tick(5 * 86400000);
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/settle', 'admin', { note: 'cash at the shop', method: 'CASH' }, { params: { id } })).status, 200);
    const after = await inv();
    assert.deepStrictEqual([after.status, after.title, after.date, after.receipts.length, after.receipts[0].at > taken], ['PAID', 'INVOICE', taken, 1, true]);
    assert.ok((await page()).includes('<b>07 Dec 2025</b>') && (await page()).includes('Paid in full'));
    // paid for at once: the day it was paid (which is when the invoice came to be)
    const c = build({ 'store_products/p1': product({ stock: 20 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    const now = await checkout(c, [{ productId: 'p1', qty: 2 }]);
    c.tick(3 * 3600000);
    await c.store.onPaid(paid(now, 10000000));
    const sold = (await c.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: now } })).body.invoice;
    // ...and paid in full when sold, the paper is the buyer's proof of having paid: a SALES RECEIPT
    assert.deepStrictEqual([sold.date, sold.title, sold.status], [c.now(), 'SALES RECEIPT', 'PAID']);
    // undone, it is an invoice again, marked cancelled
    assert.strictEqual((await c.call('POST /api/store/orders/:id/cancel', 'amina', {}, { params: { id: now } })).status, 200);
    const undone = (await c.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: now } })).body.invoice;
    assert.deepStrictEqual([undone.title, undone.status], ['INVOICE', 'CANCELLED']);
    // whole naira stay whole
    assert.ok((await c.call('GET /store/check/:id', null, {}, { params: { id: now } })).body.includes('<b>₦100,000</b>'));
  });
  it('STORE-61: an invoice keeps who issued it - when the company later changes its officer, its name, its address, its seal or its words, the invoices already issued say what they said', async () => {
    const then = { invoice: { legalName: 'Salog Store Limited', address: '24 Wambai Road, Kano', taxId: '111', footer: 'Thank you.', returnPolicy: 'Returns within 7 days.', payInstructions: 'Pay into GTBank 0123456789.' },
      profile: { rcNo: 'RC 100', officer: 'Amina Bello', seal: 'https://pub-x.r2.dev/store/seal-1.png', logo: 'https://pub-x.r2.dev/store/logo-1.png' } };
    const b = build({ 'store_products/p1': product({ priceKobo: 1000000, stock: 50 }), 'store_buyers/amina': trader({ creditLimitKobo: 9000000 }) }, { settings: Object.assign({}, CREDIT_ON, then) });
    const put = (settings) => b.call('PUT /api/admin/store/settings', 'boss', { settings });
    const inv = async (id, who = 'amina') => (await b.call(who === 'amina' ? 'GET /api/store/orders/:id/invoice' : 'GET /api/admin/store/orders/:id/invoice', who, {}, { params: { id } })).body.invoice;
    const says = (v) => [v.seller.legalName, v.seller.address, v.seller.rcNo, v.seller.taxId, v.seller.seal, v.seller.logo, v.officer, v.returnPolicy, v.footer];
    const WAS = ['Salog Store Limited', '24 Wambai Road, Kano', 'RC 100', '111', 'https://pub-x.r2.dev/store/seal-1.png', 'https://pub-x.r2.dev/store/logo-1.png', 'Amina Bello', 'Returns within 7 days.', 'Thank you.'];
    // one bought and paid for, one taken on credit and still owed: both issued under the first officer
    const first = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(first, 1000000));
    const owed = (await onCredit(b, [{ productId: 'p1', qty: 2 }])).body.orderId;
    assert.deepStrictEqual([says(await inv(first)), says(await inv(owed))], [WAS, WAS]);
    // kept on the order itself, with its number, the moment it was issued - before anyone asked to see it
    const made = b.db._store.get('store_orders/' + first).paper;
    assert.deepStrictEqual([made.officer, made.seller.legalName, made.at > 0], ['Amina Bello', 'Salog Store Limited', true]);

    // A YEAR LATER the company has a new officer, a new name and address, a new seal, new words
    b.tick(365 * 86400000);
    assert.strictEqual((await put({ invoice: { legalName: 'Salog Technologies and Commerce Limited', address: '5 Zoo Road, Kano', taxId: '999', footer: 'See you again.', returnPolicy: 'No returns.', payInstructions: 'Pay into Zenith 9876543210.' },
      profile: { rcNo: 'RC 200', officer: 'Musa Sani', seal: 'https://pub-x.r2.dev/store/seal-2.png', logo: 'https://pub-x.r2.dev/store/logo-2.png' } })).status, 200);
    // the old invoices: as they were - to the buyer, to the company, and on the page a paper is checked on
    assert.deepStrictEqual([says(await inv(first)), says(await inv(owed)), says(await inv(first, 'boss'))], [WAS, WAS, WAS]);
    const page = (await b.call('GET /store/check/:id', null, {}, { params: { id: first } })).body;
    assert.ok(page.includes('issued by Salog Store Limited') && !page.includes('Salog Technologies'));
    // ...but HOW TO PAY what is still owed is today's: money must go to the account that is right now
    assert.strictEqual((await inv(owed)).payInstructions, 'Pay into Zenith 9876543210.');
    // an invoice issued now carries the new officer and the new company
    const later = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(later, 1000000));
    assert.deepStrictEqual(says(await inv(later)), ['Salog Technologies and Commerce Limited', '5 Zoo Road, Kano', 'RC 200', '999', 'https://pub-x.r2.dev/store/seal-2.png', 'https://pub-x.r2.dev/store/logo-2.png', 'Musa Sani', 'No returns.', 'See you again.']);
    // paying off the old debt gives it receipts and marks it paid - and changes nothing of who issued it
    const issuedAt = b.db._store.get('store_orders/' + owed).paper.at;
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/settle', 'admin', { note: 'cash at the shop', method: 'CASH' }, { params: { id: owed } })).status, 200);
    const settled = await inv(owed);
    assert.deepStrictEqual([settled.status, settled.receipts.length, says(settled), b.db._store.get('store_orders/' + owed).paper.at], ['PAID', 1, WAS, issuedAt]);
    // the picture of an OLD invoice from the admin page is given the seal and logo it was issued with, not only today's
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
    for (const n of ['seal-1', 'seal-2', 'logo-1', 'logo-2']) b.calls.stored[`https://pub-x.r2.dev/store/${n}.png`] = png;
    const pics = (await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id: first }, query: { pictures: '1' } })).body.pictures;
    assert.deepStrictEqual(Object.keys(pics).sort(), ['logo-1', 'logo-2', 'seal-1', 'seal-2'].map((n) => `https://pub-x.r2.dev/store/${n}.png`).sort());

    // AN INVOICE ISSUED BEFORE THIS WAS KEPT (it has its number, and no record of who issued it): it takes what the
    // company is the first time it is asked for - and keeps that from then on
    const old = build({ 'store_products/p1': product({ stock: 5 }), 'store_buyers/amina': trader(),
      'store_orders/STO-OLD0001-AAAAAAAAAA': { buyerId: 'amina', status: 'DELIVERED', pay: 'PAYSTACK', totalKobo: 5000000, subtotalKobo: 5000000, deliveryKobo: 0, method: 'PICKUP', items: [{ productId: 'p1', title: 'Rice', unit: 'bag', qty: 1, unitPriceKobo: 5000000, lineKobo: 5000000 }], name: 'Amina Bello', phone: '08031234567', invoiceNo: 'INV-000004', receiptNo: 'RCT-000004', paidAt: 1764000000000, createdAt: 1764000000000 } },
      { settings: Object.assign({}, CREDIT_ON, then) });
    const oldInv = async () => (await old.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: 'STO-OLD0001-AAAAAAAAAA' } })).body.invoice;
    // the page a paper is checked on is open to anyone: looking there records nothing
    await old.call('GET /store/check/:id', null, {}, { params: { id: 'STO-OLD0001-AAAAAAAAAA' } });
    assert.strictEqual(old.db._store.get('store_orders/STO-OLD0001-AAAAAAAAAA').paper, undefined);
    const two = await Promise.all([oldInv(), oldInv()]);   // asked for twice at once: kept once
    assert.deepStrictEqual([says(two[0]), says(two[1]), two[0].number, old.db._store.get('store_counters/documents')], [WAS, WAS, 'INV-000004', undefined], 'its number is its own; no new number was given');
    const keptAt = old.db._store.get('store_orders/STO-OLD0001-AAAAAAAAAA').paper.at;
    old.tick(86400000);
    await old.call('PUT /api/admin/store/settings', 'boss', { settings: { profile: { officer: 'Musa Sani' }, invoice: { legalName: 'Another Name Limited' } } });
    assert.deepStrictEqual([says(await oldInv()), old.db._store.get('store_orders/STO-OLD0001-AAAAAAAAAA').paper.at], [WAS, keptAt]);
    // a record that is not one (damaged, or of another shape) is not trusted: the invoice is drawn from the settings, and a proper record is made
    const odd = build({ 'store_buyers/amina': trader(), 'store_orders/STO-ODD0001-AAAAAAAAAA': { buyerId: 'amina', status: 'DELIVERED', pay: 'PAYSTACK', totalKobo: 5000000, subtotalKobo: 5000000, deliveryKobo: 0, method: 'PICKUP', items: [{ productId: 'p1', title: 'Rice', unit: 'bag', qty: 1, unitPriceKobo: 5000000, lineKobo: 5000000 }], name: 'Amina Bello', phone: '08031234567', invoiceNo: 'INV-000009', receiptNo: 'RCT-000009', paidAt: 1764000000000, createdAt: 1764000000000, paper: 'Amina' } }, { settings: Object.assign({}, CREDIT_ON, then) });
    assert.deepStrictEqual(says((await odd.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: 'STO-ODD0001-AAAAAAAAAA' } })).body.invoice), WAS);
    assert.strictEqual(odd.db._store.get('store_orders/STO-ODD0001-AAAAAAAAAA').paper.officer, 'Amina Bello');
  });

  it('STORE-62: a credit note - goods taken back get a paper with a number of its own, given once; it says what came back, what it was worth and what became of the money; the invoice names it; anyone handed it can check it', async () => {
    const ON = Object.assign({}, CREDIT_ON, { returns: { enabled: true, days: 7 }, invoice: { legalName: 'Salog Store Limited', footer: 'Thank you.' }, profile: { officer: 'Amina Bello' } });
    const b = build({ 'store_products/p1': product({ title: 'Rice 50kg', stock: 20 }), 'store_buyers/amina': trader(), 'store_buyers/zainab': trader() }, { settings: ON });
    const counter = () => { const c = Object.assign({}, b.db._store.get('store_counters/documents')); delete c.updatedAt; return c; };
    const deliver = async (id) => { for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id } })).status, 200, to); };
    const sendBack = async (id, qty = 1) => {
      assert.strictEqual((await b.call('POST /api/store/orders/:id/return', 'amina', { items: [{ productId: 'p1', qty }], reason: 'DAMAGED', note: 'The bag is torn', photos: [] }, { params: { id } })).status, 200);
      const rid = b.order(id).returnId;
      assert.strictEqual((await b.call('POST /api/admin/store/goods-returns/:id/decide', 'boss', { action: 'approve' }, { params: { id: rid } })).status, 200);
      return rid;
    };
    const note = async (rid, who = 'boss') => b.call(who === 'boss' ? 'GET /api/admin/store/goods-returns/:id/credit-note' : 'GET /api/store/returns/:id/credit-note', who, {}, { params: { id: rid } });
    const inv = async (id) => (await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id } })).body.invoice;

    // bought for 100,000 naira and paid in cash; one of the two bags comes back
    const id = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/paid-by-hand', 'boss', { amountKobo: 10000000, method: 'CASH', note: 'Cash at the shop', key: 'aaaaaaaa' }, { params: { id } })).status, 200);
    await deliver(id);
    assert.deepStrictEqual([(await inv(id)).words, (await inv(id)).kind, (await inv(id)).creditNotes], ['One hundred thousand naira only', 'INVOICE', []], 'the total in words, beside its figures');
    const rid = await sendBack(id);
    // NOT BEFORE THE GOODS ARE BACK: an approved return has no credit note, and asking for one gives it no number
    assert.deepStrictEqual([(await note(rid)).status, (await note(rid, 'amina')).status, b.db._store.get(`store_returns/${rid}`).noteNo, counter().note], [400, 400, undefined, undefined]);
    assert.strictEqual((await b.call('POST /api/admin/store/goods-returns/:id/received', 'boss', { restock: true }, { params: { id: rid } })).status, 200);
    const r = () => b.db._store.get(`store_returns/${rid}`);
    assert.deepStrictEqual([r().status, r().noteNo, r().paper.officer, counter()], ['REFUND_DUE', 'CN-000001', 'Amina Bello', { invoice: 1, receipt: 1, note: 1 }], 'numbered when the goods came back; the other counts untouched');
    const v = (await note(rid)).body.invoice;
    assert.deepStrictEqual([v.kind, v.title, v.number, v.against, v.orderId, v.returnId, v.date, v.status], ['CREDIT_NOTE', 'CREDIT NOTE', 'CN-000001', 'INV-000001', id, rid, r().receivedAt, 'REFUND_DUE']);
    assert.deepStrictEqual([v.lines, v.subtotalKobo, v.discountKobo, v.deliveryKobo, v.totalKobo, v.words, v.reason], [[{ title: 'Rice 50kg', qty: 1, unit: 'piece', unitPriceKobo: 5000000, lineKobo: 5000000 }], 5000000, 0, 0, 5000000, 'Fifty thousand naira only', 'Damaged goods']);
    assert.deepStrictEqual([v.settled, v.seller.legalName, v.officer, v.footer, v.buyer.shopName, v.receipts, v.balanceKobo], [[{ label: 'To be refunded by the company', amountKobo: 5000000 }], 'Salog Store Limited', 'Amina Bello', 'Thank you.', 'Bello Stores', [], 0]);
    assert.ok(v.verifyUrl.endsWith('/store/check/' + rid) && v.qr.length >= 21 && v.qr.every((row) => row.length === v.qr.length && /^[01]+$/.test(row)), 'a code that leads to where it is checked');
    // the invoice names it; the order's own view carries its number for the app
    assert.deepStrictEqual([(await inv(id)).creditNotes, (await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id } })).body.order.ret.noteNo], [[{ number: 'CN-000001', at: r().receivedAt, amountKobo: 5000000 }], 'CN-000001']);
    // IT IS THE BUYER'S ALONE: another trader, and a name that is no return's, are told the same nothing
    assert.deepStrictEqual([(await note(rid, 'amina')).body.invoice.number, (await note(rid, 'zainab')).status, (await note('RET-NOPE', 'amina')).status, (await note('RET-ABCDEFGH-0123ABCD', 'amina')).status, (await note('RET-ABCDEFGH-0123ABCD')).status], ['CN-000001', 404, 404, 404, 404]);
    // GIVEN ONCE: asked for again and again, and after the money has gone back, it is the same number - and now says the money went
    assert.strictEqual((await b.call('POST /api/admin/store/goods-returns/:id/refunded', 'boss', { method: 'CASH', receivedBy: 'Amina Bello', note: 'Handed over at the shop', confirmed: true }, { params: { id: rid } })).status, 200);
    const after = (await note(rid)).body.invoice;
    assert.deepStrictEqual([after.number, after.status, after.settled, counter()], ['CN-000001', 'REFUNDED', [{ label: 'Refunded by the company', amountKobo: 5000000 }], { invoice: 1, receipt: 1, note: 1 }]);
    // IT KEEPS WHO ISSUED IT, as an invoice does
    assert.strictEqual((await b.call('PUT /api/admin/store/settings', 'boss', { settings: { profile: { officer: 'Someone Else' }, invoice: { legalName: 'Renamed Limited' } } })).status, 200);
    assert.deepStrictEqual([(await note(rid)).body.invoice.officer, (await note(rid)).body.invoice.seller.legalName], ['Amina Bello', 'Salog Store Limited']);
    // the page its code leads to: open to anyone, says what the note says - and no phone number, no goods
    const page = await b.call('GET /store/check/:id', null, {}, { params: { id: rid } });
    assert.strictEqual(page.status, 200);
    for (const must of ['Genuine', 'Credit note number', 'CN-000001', 'Against invoice', 'INV-000001', 'Be••• St•••', '₦50,000', 'Refunded']) assert.ok(String(page.body).includes(must), must);
    for (const not of ['08031234567', 'Rice 50kg', 'Invoice number']) assert.ok(!String(page.body).includes(not), not);
    assert.strictEqual((await b.call('GET /store/check/:id', null, {}, { params: { id: 'RET-ABCDEFGH-0123ABCD' } })).status, 404);

    // ON CREDIT: what comes back is taken off the debt - the note says so, and is the next number; a later invoice does not disturb the count
    const onTick = (await onCredit(b, [{ productId: 'p1', qty: 2 }])).body.orderId;
    await deliver(onTick);
    const rid2 = await sendBack(onTick);
    assert.strictEqual((await b.call('POST /api/admin/store/goods-returns/:id/received', 'boss', { restock: false }, { params: { id: rid2 } })).status, 200);
    const second = (await note(rid2)).body.invoice;
    assert.deepStrictEqual([second.number, second.status, second.settled, second.against, second.officer, counter().note], ['CN-000002', 'CREDITED', [{ label: 'Taken off what is owed', amountKobo: 5000000 }], 'INV-000002', 'Someone Else', 2]);
    const third = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(third, 5000000));
    assert.deepStrictEqual([(await inv(third)).number, counter().note, counter().invoice], ['INV-000003', 2, 3], 'numbering an invoice keeps the count of credit notes');
    // NOTHING GIVEN BACK, NO NOTE: goods taken back for nothing get no number
    await deliver(third);
    assert.strictEqual((await b.call('POST /api/store/orders/:id/return', 'amina', { items: [{ productId: 'p1', qty: 1 }], reason: 'CHANGED_MIND', note: 'No longer needed', photos: [] }, { params: { id: third } })).status, 200);
    const rid3 = b.order(third).returnId;
    await b.call('POST /api/admin/store/goods-returns/:id/decide', 'boss', { action: 'approve' }, { params: { id: rid3 } });
    assert.strictEqual((await b.call('POST /api/admin/store/goods-returns/:id/received', 'boss', { restock: true, refundKobo: 0 }, { params: { id: rid3 } })).status, 200);
    assert.deepStrictEqual([(await note(rid3)).status, b.db._store.get(`store_returns/${rid3}`).noteNo, counter().note], [400, undefined, 2]);
  });

  it('STORE-63: a paper by e-mail - sent only when the server has an e-mail service, only to a real address, and what a customer typed is text in it, never markup; the small receipt\'s width is the company\'s setting', async () => {
    const ON = Object.assign({}, SETTINGS, { returns: { enabled: true, days: 7 }, invoice: { legalName: 'Salog Store Limited' } });
    const docs = () => ({ 'store_products/p1': product({ title: 'Rice <b>50kg</b> & beans', stock: 20 }), 'store_buyers/amina': trader() });
    const sale = async (b) => { const id = await checkout(b, [{ productId: 'p1', qty: 2 }]); await b.store.onPaid(paid(id, 10000000)); return id; };
    const send = (b, id, body, who = 'boss', role) => b.call('POST /api/admin/store/orders/:id/email', who, body, Object.assign({ params: { id } }, role ? { role } : {}));
    // NOT SET UP: it says so, and the admin page is told so with the invoice (mail: false)
    const off = build(docs(), { settings: ON });
    const idOff = await sale(off);
    const refused = await send(off, idOff, { to: 'buyer@example.com' });
    assert.deepStrictEqual([refused.status, /not set up/.test(refused.body.message), (await off.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id: idOff } })).body.mail], [400, true, false]);
    // SET UP
    const sent = []; let answer = { ok: true };
    const b = build(docs(), { settings: ON, mail: async (m) => { sent.push(m); return answer; } });
    const id = await sale(b);
    assert.deepStrictEqual(b.guards['POST /api/admin/store/orders/:id/email'], ['adminLimit', 'adminAuth', 'adminAudit'], 'the company\'s alone, and every use is logged');
    const got = await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id } });
    assert.deepStrictEqual([got.body.mail, got.body.rollMm, got.body.printAs], [true, 80, 'PAGE']);
    for (const bad of ['', 'not-an-address', 'a@b', 'two@example.com, three@example.com', 'x@example.com\nBcc: y@example.com']) assert.strictEqual((await send(b, id, { to: bad })).status, 400, bad);
    assert.strictEqual(sent.length, 0, 'nothing went anywhere');
    const ok = await send(b, id, { to: ' Buyer@Example.com ' });
    assert.deepStrictEqual([ok.status, ok.body.number, sent.length, sent[0].to, sent[0].subject, sent[0].name], [200, 'INV-000001', 1, 'buyer@example.com', 'Sales receipt INV-000001 from Salog Store Limited', 'Salog Store Limited']);
    assert.ok(sent[0].html.includes('Rice &lt;b&gt;50kg&lt;/b&gt; &amp; beans') && !sent[0].html.includes('<b>50kg</b>'), 'a product\'s name is text');
    for (const must of ['INV-000001', '₦100,000', 'One hundred thousand naira only', '/store/check/' + id, 'Bello Stores']) assert.ok(sent[0].html.includes(must) && (must === 'Bello Stores' || sent[0].text.includes(must)), must);
    // the service refuses: the admin is told, plainly
    answer = { ok: false, why: 'the e-mail service answered 401' };
    const failed = await send(b, id, { to: 'buyer@example.com' });
    assert.deepStrictEqual([failed.status, /was not sent: the e-mail service answered 401/.test(failed.body.message)], [502, true]);
    answer = { ok: true };
    // an order with no invoice has nothing to send; a role that does not work the orders is shut out
    const unpaid = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    assert.deepStrictEqual([(await send(b, unpaid, { to: 'buyer@example.com' })).status, (await send(b, 'STO-NOPE', { to: 'buyer@example.com' })).status, (await send(b, id, { to: 'buyer@example.com' }, 'u_stock', 'INVENTORY')).status, (await send(b, id, { to: 'buyer@example.com' }, 'u_sales', 'SALES')).status], [400, 404, 403, 200]);
    // A CREDIT NOTE goes the same way - and only as a paper of the order it belongs to
    for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id } });
    await b.call('POST /api/store/orders/:id/return', 'amina', { items: [{ productId: 'p1', qty: 1 }], reason: 'WRONG_ITEM', note: 'Not what was ordered', photos: [] }, { params: { id } });
    const rid = b.order(id).returnId;
    await b.call('POST /api/admin/store/goods-returns/:id/decide', 'boss', { action: 'approve' }, { params: { id: rid } });
    assert.strictEqual((await send(b, id, { to: 'buyer@example.com', returnId: rid })).status, 400, 'no credit note before the goods are back');
    assert.strictEqual((await b.call('POST /api/admin/store/goods-returns/:id/received', 'boss', { restock: true, refundBy: 'HAND', note: 'Returned in cash at the shop' }, { params: { id: rid } })).status, 200);
    sent.length = 0;
    const cn = await send(b, id, { to: 'buyer@example.com', returnId: rid });
    assert.deepStrictEqual([cn.status, cn.body.number, sent[0].subject, sent[0].html.includes('Total credit'), sent[0].html.includes('To be refunded by the company'), sent[0].html.includes('Balance due')], [200, 'CN-000001', 'Credit note CN-000001 from Salog Store Limited', true, true, false]);
    assert.deepStrictEqual([(await send(b, unpaid, { to: 'buyer@example.com', returnId: rid })).status, (await send(b, id, { to: 'buyer@example.com', returnId: 'RET-NOPE' })).status], [404, 404]);
    // THE SMALL RECEIPT'S WIDTH: whatever the company's printer takes, from 40 to 120 mm - 80 when it has not said, or said nonsense.
    // WHICH PAPER A SALE OPENS ON: the full page unless the company chose the small receipt.
    const clean = b.store._.cleanSettings;
    assert.deepStrictEqual([undefined, 58, '58', 76, 110, 40, 120, 39, 121, 57.5, 'wide', -80].map((mm) => clean({ invoice: { rollMm: mm } }).invoice.rollMm), [80, 58, 58, 76, 110, 40, 120, 80, 80, 80, 80, 80]);
    assert.deepStrictEqual([undefined, 'ROLL', 'PAGE', 'roll', 'A4', true].map((p) => clean({ invoice: { printAs: p } }).invoice.printAs), ['PAGE', 'ROLL', 'PAGE', 'PAGE', 'PAGE', 'PAGE']);
  });

  it('STORE-64: a cancelled invoice is answered by a credit note for the whole of it - once, only where there was an invoice; it says what became of the money, as far as the shop knows; a receipt says its own number; the statement names the note; old returns are numbered in order of time', async () => {
    const ON = Object.assign({}, CREDIT_ON, { returns: { enabled: true, days: 7 }, invoice: { legalName: 'Salog Store Limited' }, profile: { officer: 'Amina Bello' } });
    const b = build({ 'store_products/p1': product({ title: 'Rice 50kg', stock: 50 }), 'store_buyers/amina': trader(), 'store_buyers/zainab': trader() }, { settings: ON });
    const counter = () => b.db._store.get('store_counters/documents') || {};
    const adminNote = (id) => b.call('GET /api/admin/store/orders/:id/credit-note', 'boss', {}, { params: { id } });
    const myNote = (id, who = 'amina') => b.call('GET /api/store/orders/:id/credit-note', who, {}, { params: { id } });
    const inv = async (id) => (await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id } })).body.invoice;
    const view = async (id) => (await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id } })).body.order;

    // NEVER SOLD, NOTHING TO CANCEL: an order cancelled before it was paid for had no invoice - and gets no credit note, no number
    const never = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    assert.strictEqual((await b.call('POST /api/store/orders/:id/cancel', 'amina', {}, { params: { id: never } })).status, 200);
    assert.deepStrictEqual([(await adminNote(never)).status, (await myNote(never)).status, counter().note, (await view(never)).cancelNote], [400, 400, undefined, false]);

    // PAID THROUGH PAYSTACK, one payment: the paper is that payment's receipt and says its number first
    const id = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    await b.store.onPaid(paid(id, 10000000));
    const before = await inv(id);
    assert.deepStrictEqual([before.title, before.number, before.receiptNo, before.receipts.length, (await view(id)).cancelNote, (await adminNote(id)).status], ['SALES RECEIPT', 'INV-000001', 'RCT-000001', 1, false, 400]);
    // the buyer changes their mind: the invoice is answered by its credit note, there and then
    assert.strictEqual((await b.call('POST /api/store/orders/:id/cancel', 'amina', {}, { params: { id } })).status, 200);
    assert.deepStrictEqual([b.order(id).status, b.order(id).cancelNote.no, b.order(id).cancelNote.paper.officer, counter().note, counter().invoice, counter().receipt], ['REFUND_PENDING', 'CN-000001', 'Amina Bello', 1, 1, 1]);
    const v = (await adminNote(id)).body.invoice;
    assert.deepStrictEqual([v.kind, v.title, v.number, v.against, v.returnId, v.date, v.status, v.totalKobo, v.words, v.sumLabels, v.receipts, v.receiptNo, v.reason],
      ['CREDIT_NOTE', 'CREDIT NOTE', 'CN-000001', 'INV-000001', '', b.order(id).cancelNote.at, 'REFUNDING', 10000000, 'One hundred thousand naira only', ['Goods', 'Discount', 'Delivery'], [], '', 'Order cancelled']);
    assert.deepStrictEqual([v.settled, v.lines.length, v.subtotalKobo, v.paidKobo, v.balanceKobo, v.payInstructions], [[{ label: 'Being refunded through Paystack', amountKobo: 10000000 }], 1, 10000000, 0, 0, '']);
    // the cancelled invoice names it; so do the order's own view and the page its code leads to; and it is the buyer's alone
    const cancelled = await inv(id);
    assert.deepStrictEqual([cancelled.status, cancelled.receiptNo, cancelled.creditNotes, (await view(id)).cancelNote, (await view(id)).creditNotes], ['CANCELLED', '', [{ number: 'CN-000001', at: v.date, amountKobo: 10000000 }], true, [{ number: 'CN-000001', returnId: '' }]]);
    assert.deepStrictEqual([(await myNote(id)).body.invoice.number, (await myNote(id, 'zainab')).status, (await myNote('STO-NOPE')).status], ['CN-000001', 404, 404]);
    const page = String((await b.call('GET /store/check/:id', null, {}, { params: { id } })).body);
    assert.ok(page.includes('Cancelled by credit note') && page.includes('CN-000001') && page.includes('INV-000001'));
    // GIVEN ONCE; and when Paystack has sent the money back, the same note says so
    b.order(id).status = 'REFUNDED';
    const done = (await adminNote(id)).body.invoice;
    assert.deepStrictEqual([done.number, done.status, done.settled[0].label, counter().note, b.order(id).creditNotes.length], ['CN-000001', 'REFUNDED', 'Refunded through Paystack', 1, 1]);
    // it keeps who issued it
    await b.call('PUT /api/admin/store/settings', 'boss', { settings: { profile: { officer: 'Someone Else' } } });
    assert.strictEqual((await adminNote(id)).body.invoice.officer, 'Amina Bello');

    // PAID TO THE COMPANY BY HAND and cancelled by it: the shop does not know when the money is handed back - the note says whose it is to return, no more
    const hand = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.call('POST /api/admin/store/orders/:id/paid-by-hand', 'boss', { amountKobo: 5000000, method: 'CASH', note: 'Cash at the shop', key: 'bbbbbbbb' }, { params: { id: hand } });
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/cancel', 'boss', { note: 'Out of stock after all' }, { params: { id: hand } })).status, 200);
    const h = (await adminNote(hand)).body.invoice;
    assert.deepStrictEqual([h.number, h.status, h.settled, h.reason, h.against], ['CN-000002', 'VOIDED', [{ label: 'Amount paid, for the company to return', amountKobo: 5000000 }], 'Out of stock after all', 'INV-000002']);

    // ON CREDIT, nothing paid: the whole of it comes off what is owed
    const tick = (await onCredit(b, [{ productId: 'p1', qty: 2 }])).body.orderId;
    assert.deepStrictEqual([(await inv(tick)).receiptNo, (await inv(tick)).title], ['', 'INVOICE'], 'an invoice on credit is no receipt');
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/cancel', 'boss', { note: 'Ordered by mistake' }, { params: { id: tick } })).status, 200);
    const t = (await adminNote(tick)).body.invoice;
    assert.deepStrictEqual([t.number, t.status, t.settled], ['CN-000003', 'CREDITED', [{ label: 'Taken off what is owed', amountKobo: 10000000 }]]);

    // THE STATEMENT NAMES THE NOTE of goods returned from an order on credit
    const deliver = async (oid) => { for (const to of ['PROCESSING', 'READY_FOR_PICKUP', 'DELIVERED']) await b.call('POST /api/admin/store/orders/:id/status', 'boss', { status: to }, { params: { id: oid } }); };
    const giveBack = async (oid) => {
      await b.call('POST /api/store/orders/:id/return', 'amina', { items: [{ productId: 'p1', qty: 1 }], reason: 'DAMAGED', note: 'The bag is torn', photos: [] }, { params: { id: oid } });
      const rid = b.order(oid).returnId;
      await b.call('POST /api/admin/store/goods-returns/:id/decide', 'boss', { action: 'approve' }, { params: { id: rid } });
      assert.strictEqual((await b.call('POST /api/admin/store/goods-returns/:id/received', 'boss', { restock: true }, { params: { id: rid } })).status, 200);
      return rid;
    };
    const owed = (await onCredit(b, [{ productId: 'p1', qty: 2 }])).body.orderId;
    await deliver(owed);
    const rid1 = await giveBack(owed);
    const rows = (await b.call('GET /api/store/statement', 'amina')).body.statement.rows.filter((r) => r.orderId === owed);
    assert.deepStrictEqual(rows.map((r) => [r.kind, r.number, r.amountKobo]), [['INVOICE', 'INV-000004', 10000000], ['RETURN', 'CN-000004', 5000000]]);

    // RETURNS FROM BEFORE CREDIT NOTES HAD NUMBERS: asked for in any order, they are numbered oldest first
    b.tick(3600000);
    const owed2 = (await onCredit(b, [{ productId: 'p1', qty: 2 }])).body.orderId;
    await deliver(owed2);
    const rid2 = await giveBack(owed2);
    const strip = (rid, oid) => { const r = b.db._store.get(`store_returns/${rid}`); delete r.noteNo; delete r.paper; b.order(oid).creditNotes = []; b.order(oid).creditPayments = b.order(oid).creditPayments.map((p) => { const q = Object.assign({}, p); delete q.note; return q; }); };
    strip(rid1, owed); strip(rid2, owed2); b.db._store.get('store_counters/documents').note = 3;
    const note = (rid) => b.call('GET /api/admin/store/goods-returns/:id/credit-note', 'boss', {}, { params: { id: rid } });
    assert.deepStrictEqual([(await note(rid2)).body.invoice.number, b.db._store.get(`store_returns/${rid1}`).noteNo, (await note(rid1)).body.invoice.number, counter().note], ['CN-000005', 'CN-000004', 'CN-000004', 5], 'the later one was asked for first - the earlier one still has the earlier number');
    // A SECOND LOT of goods from the same order: its note names ITS row of the account, and leaves the first row's name alone
    await giveBack(owed2);
    assert.deepStrictEqual((await b.call('GET /api/store/statement', 'amina')).body.statement.rows.filter((r) => r.orderId === owed2).map((r) => [r.kind, r.number]), [['INVOICE', 'INV-000005'], ['RETURN', 'CN-000005'], ['RETURN', 'CN-000006']]);
    assert.deepStrictEqual((await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: owed2 } })).body.order.creditNotes.map((n) => n.number), ['CN-000005', 'CN-000006'], 'every note of the order, for the app to open');
  });

  it('STORE-65: goods taken at the counter on credit - by a trader of the app or a customer of the shop alone; every guard of credit in the app holds here too; only a manager or the owner gives it; part may be paid at once; the customer is told, and the statement shows it', async () => {
    const ON = Object.assign({}, CREDIT_ON, { invoice: { legalName: 'Salog Store Limited' } });
    const b = build({ 'store_products/p1': product({ title: 'Rice 50kg', stock: 50 }), 'store_buyers/amina': trader() }, { settings: ON });
    const D = 86400000, MGR = { role: 'MANAGER' };
    const make = (body, uid = 'boss', o = {}) => b.call('POST /api/admin/store/shop-customers', uid, body, o);
    const sell = (body, uid = 'boss', o = {}) => b.call('POST /api/admin/store/counter-sale', uid, Object.assign({ items: [{ productId: 'p1', qty: 2 }], pay: 'CREDIT' }, body), o);
    const keyOf = (n) => String(n).padStart(16, '0');
    assert.deepStrictEqual([b.guards['POST /api/admin/store/shop-customers'], b.guards['POST /api/admin/store/shop-customers/:uid'], b.guards['GET /api/admin/store/buyers/:uid/statement']],
      [['adminLimit', 'adminAuth', 'adminAudit'], ['adminLimit', 'adminAuth', 'adminAudit'], ['adminLimit', 'adminAuth']]);

    // A CUSTOMER OF THE SHOP ALONE is made by those who give credit - with a name, a phone number, a limit and days to pay
    const garba = { name: 'Malam Garba Sani', shopName: 'Garba & Sons', phone: '0705 111 2222', market: 'Kurmi', state: 'Kano', address: 'Shop 4, Kurmi Market', limitKobo: 30000000, termDays: 10, key: 'a'.repeat(16) };
    assert.deepStrictEqual([(await make(Object.assign({}, garba, { name: '' }))).status, (await make(Object.assign({}, garba, { phone: '123' }))).status, (await make(Object.assign({}, garba, { limitKobo: 0 }))).status, (await make(Object.assign({}, garba, { termDays: 91 }))).status], [400, 400, 400, 400]);
    assert.strictEqual((await make(garba, 'u_sales', { role: 'SALES' })).status, 403, 'not the till\'s to give');
    // one record a phone number: a trader's in the app, written another way, is refused
    const clash = await make(Object.assign({}, garba, { phone: '+234 803 123 4567', key: 'b'.repeat(16) }));
    assert.deepStrictEqual([clash.status, /already a trader's in the app: Bello Stores/.test(clash.body.message)], [409, true]);
    const made = await make(garba, 'u_m', MGR);
    const g0 = made.body.customer, gid = g0.uid;
    // MADE BY THE MANAGER, IT WAITS FOR THE OWNER (the security rule; 0: every one): a request, not credit - nobody else may answer it
    assert.deepStrictEqual([made.status, made.body.waiting, g0.credit.state, /waiting for the owner/.test(g0.creditMessage)], [200, true, 'REQUESTED', true]);
    const approveG = (uid, o) => b.call('POST /api/admin/store/buyers/:uid/credit', uid, { action: 'approve', limitKobo: 30000000, termDays: 10 }, Object.assign({ params: { uid: gid } }, o));
    assert.deepStrictEqual([(await approveG('u_m', MGR)).status, (await b.call('POST /api/admin/store/counter-quote', 'u_m', { items: [{ productId: 'p1', qty: 1 }], pay: 'CREDIT', buyerId: gid }, MGR)).body.problems], [403, ['This customer has not been allowed credit']]);
    assert.strictEqual((await approveG('boss')).status, 200, 'the owner allows it');
    const g = (await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { phone: '07051112222' } })).body.buyers[0];
    assert.deepStrictEqual([/^SHOP-[0-9A-F]{20}$/.test(gid), g.offline, g.name, g.profile.phone, g.profile.shopName, g.credit.state, g.credit.limitKobo, g.credit.termDays, g.address], [true, true, 'Malam Garba Sani', '07051112222', 'Garba & Sons', 'APPROVED', 30000000, 10, 'Shop 4, Kurmi Market']);
    // the owner may let the manager give small limits alone: below the line set, no wait; at or above it, the owner's again
    // (the same name again, on other numbers: made only once the company says it is someone else - STORE-99)
    await b.call('PUT /api/admin/store/settings', 'boss', { settings: { security: { ownerCreditAboveKobo: 50000000 } } });
    const small = await make(Object.assign({}, garba, { phone: '07060000001', key: 'e'.repeat(16), confirmNew: true }), 'u_m', MGR);
    const big = await make(Object.assign({}, garba, { phone: '07060000002', key: 'f'.repeat(16), limitKobo: 50000000, confirmNew: true }), 'u_m', MGR);
    assert.deepStrictEqual([small.body.waiting, small.body.customer.credit.state, big.body.waiting, big.body.customer.credit.state], [false, 'APPROVED', true, 'REQUESTED']);
    assert.strictEqual((await b.call('POST /api/admin/store/buyers/:uid/credit', 'u_m', { action: 'approve', limitKobo: 60000000, termDays: 10 }, { params: { uid: small.body.customer.uid }, role: 'MANAGER' })).status, 403, 'nor raised past it');
    // and only the owner sets that line (the settings are the owner's)
    assert.strictEqual((await b.call('PUT /api/admin/store/settings', 'u_m', { settings: { security: { ownerCreditAboveKobo: null } } }, MGR)).status, 403);
    assert.deepStrictEqual(b.store._.cleanSettings({}).security.ownerCreditAboveKobo, 0);
    assert.deepStrictEqual(b.store._.cleanSettings({ security: { ownerCreditAboveKobo: null } }).security.ownerCreditAboveKobo, null);
    assert.deepStrictEqual([(await make(garba)).body.customer.uid, b.db._store.get('store_shop_phones/07051112222').uid], [gid, gid], 'sent twice, one customer; the number is held');
    assert.strictEqual((await make(Object.assign({}, garba, { key: 'c'.repeat(16), phone: '2347051112222' }))).status, 409, 'nor a second shop customer with that number');
    // found by phone, as any trader is
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { phone: '07051112222' } })).body.buyers.map((x) => [x.uid, x.offline]), [[gid, true]]);

    // THE QUOTE says how their credit stands before anything is sold
    const q = (await b.call('POST /api/admin/store/counter-quote', 'u_m', { items: [{ productId: 'p1', qty: 2 }], pay: 'CREDIT', buyerId: gid }, MGR)).body;
    assert.deepStrictEqual([q.totalKobo, q.problems, q.credit.availableKobo, q.credit.termDays, q.credit.offline], [10000000, [], 30000000, 10, true]);
    assert.deepStrictEqual((await b.call('POST /api/admin/store/counter-quote', 'u_m', { items: [{ productId: 'p1', qty: 7 }], pay: 'CREDIT', buyerId: gid }, MGR)).body.problems, ['This is more than the credit this customer has left (₦300,000)']);
    assert.deepStrictEqual((await b.call('POST /api/admin/store/counter-quote', 'u_sales', { items: [{ productId: 'p1', qty: 1 }], pay: 'CREDIT', buyerId: gid }, { role: 'SALES' })).body.problems, ['Only a manager or the owner can sell on credit at the counter']);

    // NOT THE TILL'S ALONE; not without a customer; not more than they have left
    assert.strictEqual((await sell({ buyerId: gid, key: keyOf(1) }, 'u_sales', { role: 'SALES' })).status, 403);
    assert.deepStrictEqual([(await sell({ key: keyOf(1) })).status, (await sell({ buyerId: 'SHOP-00000000000000000000', key: keyOf(1) })).status, (await sell({ buyerId: gid, key: keyOf(1), items: [{ productId: 'p1', qty: 7 }] })).status], [400, 404, 400]);
    assert.strictEqual(b.stock('p1'), 50, 'nothing left the shelf');
    // SOLD ON CREDIT: handed over now, owed until paid, within their days, added to what they owe - in one go
    const at = b.now();
    const sold = await sell({ buyerId: gid, key: keyOf(1), collectedBy: 'His son Musa', expectTotalKobo: 10000000 }, 'u_m', MGR);
    const id = sold.body.orderId, o = b.order(id);
    assert.deepStrictEqual([sold.status, id, sold.body.onCredit, o.channel, o.status, o.pay, o.creditState, o.creditDueAt, o.buyerId, o.soldByUid, o.collectedBy, o.shopName, o.buyerName, o.buyerPhone],
      [200, 'STO-C0000000000000001', true, 'COUNTER', 'DELIVERED', 'CREDIT', 'OWED', at + 10 * D, gid, 'u_m', 'His son Musa', 'Garba & Sons', 'Malam Garba Sani', '07051112222']);
    assert.deepStrictEqual([b.stock('p1'), b.db._store.get(`store_buyers/${gid}`).owedKobo], [48, 10000000]);
    // sent twice: one sale, counted once
    assert.deepStrictEqual([(await sell({ buyerId: gid, key: keyOf(1) }, 'u_m', MGR)).body.orderId, b.stock('p1'), b.db._store.get(`store_buyers/${gid}`).owedKobo], [id, 48, 10000000]);
    // its invoice: on credit, made out to them, the whole of it still to pay - and nobody to tell in an app they do not have
    const inv = (await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id } })).body.invoice;
    assert.deepStrictEqual([inv.number, inv.title, inv.onCredit, inv.status, inv.balanceKobo, inv.dueAt, inv.buyer.shopName, inv.buyer.name, inv.buyer.address], ['INV-000001', 'INVOICE', true, 'UNPAID', 10000000, at + 10 * D, 'Garba & Sons', 'Malam Garba Sani', 'Shop 4, Kurmi Market, Kano']);
    assert.strictEqual([...b.db._store.entries()].filter(([k, v]) => k.startsWith('store_notices/') && v.uid === gid).length, 0);

    // PART PAID THERE AND THEN: how it came is asked; it is the first payment, with its own receipt; only the rest is owed
    assert.match((await sell({ buyerId: gid, key: keyOf(2), paidNowKobo: 3000000 }, 'u_m', MGR)).body.message, /Choose how the payment was received/);
    assert.match((await sell({ buyerId: gid, key: keyOf(2), paidNowKobo: 10000000, method: 'CASH' }, 'u_m', MGR)).body.message, /All of it is being paid now/);
    const part = await sell({ buyerId: gid, key: keyOf(2), paidNowKobo: 3000000, method: 'CASH' }, 'u_m', MGR);
    const pid = part.body.orderId, pinv = (await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id: pid } })).body.invoice;
    assert.deepStrictEqual([part.status, b.order(pid).creditPaidKobo, pinv.status, pinv.paidKobo, pinv.balanceKobo, pinv.receipts.map((r) => [r.number, r.amountKobo]), b.db._store.get(`store_buyers/${gid}`).owedKobo],
      [200, 3000000, 'PART_PAID', 3000000, 7000000, [['RCT-000001', 3000000]], 17000000]);
    // the limit counts what is owed after what is paid now: ₦130,000 left - ₦150,000 with ₦20,000 paid fits, ₦150,000 with nothing does not
    assert.strictEqual((await sell({ buyerId: gid, key: keyOf(3), items: [{ productId: 'p1', qty: 3 }] }, 'u_m', MGR)).status, 400);
    assert.strictEqual((await sell({ buyerId: gid, key: keyOf(3), items: [{ productId: 'p1', qty: 3 }], paidNowKobo: 2000000, method: 'TRANSFER', reference: 'GTB-1234' }, 'u_m', MGR)).status, 200);
    assert.strictEqual(b.db._store.get(`store_buyers/${gid}`).owedKobo, 30000000, 'up to the limit, and no further');

    // A PAYMENT LATER is recorded as on any order on credit; the statement - for the company to print - shows it all
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/settle', 'boss', { amountKobo: 10000000, method: 'CASH', note: 'Paid at the shop', key: 'dddddddd' }, { params: { id } })).status, 200);
    const st = (await b.call('GET /api/admin/store/buyers/:uid/statement', 'boss', {}, { params: { uid: gid } })).body.statement;
    assert.deepStrictEqual([st.owedKobo, st.buyer.name, st.buyer.shopName, st.limitKobo, st.termDays, st.rows.map((r) => r.kind)], [20000000, 'Malam Garba Sani', 'Garba & Sons', 30000000, 10, ['INVOICE', 'INVOICE', 'INVOICE', 'PAYMENT', 'PAYMENT', 'PAYMENT']], '(all made in the same moment: at one moment an invoice comes before what was paid on it)');
    assert.deepStrictEqual([(await b.call('GET /api/admin/store/buyers/:uid/statement', 'boss', {}, { params: { uid: 'SHOP-00000000000000000000' } })).status, (await b.call('GET /api/admin/store/buyers/:uid/statement', 'u_x', {}, { params: { uid: gid }, role: 'INVENTORY' })).status], [404, 403]);

    // OVERDUE: nothing more on credit until it is paid
    b.tick(11 * D);
    const late = await sell({ buyerId: gid, key: keyOf(4), items: [{ productId: 'p1', qty: 1 }] }, 'u_m', MGR);
    assert.deepStrictEqual([late.status, /overdue/.test(late.body.message)], [400, true]);

    // A TRADER OF THE APP takes goods at the counter on credit: it is on their account, and they are told at once
    const tid = (await sell({ buyerId: 'amina', key: keyOf(5), items: [{ productId: 'p1', qty: 1 }] })).body.orderId;
    const told = [...b.db._store.values()].filter((v) => v && v.uid === 'amina' && v.kind === 'COUNTER_CREDIT');
    assert.deepStrictEqual([b.order(tid).buyerId, b.db._store.get('store_buyers/amina').owedKobo, told.length, /₦50,000 has been added to what you owe, to be paid within 14 days/.test(told[0].en.body)], ['amina', 5000000, 1, true]);
    assert.ok((await b.call('GET /api/store/orders', 'amina')).body.orders.some((x) => x.id === tid), 'in their app');
    assert.ok((await b.call('GET /api/store/statement', 'amina')).body.statement.rows.some((r) => r.orderId === tid));
    // CANCELLED by the company (a mistake at the till): taken off what they owe
    const shelf = b.stock('p1');
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/cancel', 'boss', { note: 'Wrong customer chosen' }, { params: { id: tid } })).status, 200);
    assert.deepStrictEqual([b.order(tid).creditState, b.db._store.get('store_buyers/amina').owedKobo, b.stock('p1')], ['VOID', 0, shelf + 1], 'owed no more, and the goods back on the shelf');
    // CREDIT SWITCHED OFF in the settings: not at the counter either
    await b.call('PUT /api/admin/store/settings', 'boss', { settings: { credit: { enabled: false } } });
    assert.match((await sell({ buyerId: 'amina', key: keyOf(6), items: [{ productId: 'p1', qty: 1 }] })).body.message, /switched off/);

    // A SHOP CUSTOMER'S DETAILS, corrected - the number moves with them, and cannot be taken from another
    const edit = (uid, body) => b.call('POST /api/admin/store/shop-customers/:uid', 'boss', Object.assign({}, garba, body), { params: { uid } });
    assert.deepStrictEqual([(await edit(gid, { phone: '08031234567' })).status, (await edit('amina', { phone: '07059999999' })).status], [409, 404]);
    const moved = await edit(gid, { phone: '0705 999 9999', name: 'Garba Sani' });
    assert.deepStrictEqual([moved.status, moved.body.customer.profile.phone, moved.body.customer.name, b.db._store.get('store_shop_phones/07059999999').uid, b.db._store.has('store_shop_phones/07051112222'), b.db._store.get(`store_buyers/${gid}`).owedKobo],
      [200, '07059999999', 'Garba Sani', gid, false, 20000000]);
  });

  it('STORE-66: at the same moment - two sales on credit to one customer cannot both pass their limit, and two customers made with one phone number cannot both have it', async () => {
    const ON = Object.assign({}, CREDIT_ON);
    const b = build({ 'store_products/p1': product({ title: 'Rice 50kg', stock: 50 }), 'store_buyers/SHOP-0123456789ABCDEF0123': { offline: true, name: 'Malam Garba', phone: '07051112222', creditState: 'APPROVED', creditLimitKobo: 15000000, creditTermDays: 10, owedKobo: 0 } }, { settings: ON });
    const sell = (n) => b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 2 }], pay: 'CREDIT', buyerId: 'SHOP-0123456789ABCDEF0123', key: String(n).padStart(16, '0') });
    const both = await Promise.all([sell(1), sell(2)]);
    assert.deepStrictEqual([both.map((r) => r.status).sort(), b.db._store.get('store_buyers/SHOP-0123456789ABCDEF0123').owedKobo, b.stock('p1')], [[200, 400], 10000000, 48], 'one of them, and only one');
    const make = (k) => b.call('POST /api/admin/store/shop-customers', 'boss', { name: 'Hauwa Ali', phone: '08099990000', limitKobo: 5000000, termDays: 7, key: k.repeat(16) });
    const two = await Promise.all([make('a'), make('b')]);
    assert.deepStrictEqual([two.map((r) => r.status).sort(), [...b.db._store.values()].filter((v) => v && v.offline === true && v.phone === '08099990000').length], [[200, 409], 1]);
  });

  it('STORE-67: one person, two records - a shop customer who later opens the app: their numbers are all held, the app account cannot be given a second limit, the company is shown who may be the same person, and joins the two by hand', async () => {
    const ON = Object.assign({}, CREDIT_ON, { invoice: { legalName: 'Salog Store Limited' } });
    const b = build({ 'store_products/p1': product({ title: 'Rice 50kg', stock: 50 }),
      'store_buyers/garbaApp': trader({ shopName: 'Garba & Sons', phone: '+2348060001111', creditState: 'REQUESTED', creditLimitKobo: 0 }),
      'store_buyers/otherNum': trader({ shopName: 'Garba and Sons Ventures', phone: '09011112222', creditState: 'NONE', creditLimitKobo: 0 }),
      'store_buyers/stranger': trader({ shopName: 'Hauwa Provisions', phone: '09099990000', creditState: 'NONE', creditLimitKobo: 0 }) }, { settings: ON });
    const make = (body, k) => b.call('POST /api/admin/store/shop-customers', 'boss', Object.assign({ name: 'Malam Garba Sani', shopName: 'Garba and Sons', phone: '07051112222', limitKobo: 30000000, termDays: 10, key: k.repeat(16) }, body));
    const approve = (uid) => b.call('POST /api/admin/store/buyers/:uid/credit', 'boss', { action: 'approve', limitKobo: 20000000, termDays: 14 }, { params: { uid } });
    const alike = (uid, q) => b.call('GET /api/admin/store/buyers/:uid/alike', 'boss', {}, Object.assign({ params: { uid } }, q ? { query: { q } } : {}));
    const join = (uid, body, who = 'boss', o = {}) => b.call('POST /api/admin/store/buyers/:uid/join', who, Object.assign({ limitKobo: 40000000, termDays: 14, confirm: true }, body), Object.assign({ params: { uid } }, o));
    assert.deepStrictEqual([b.guards['POST /api/admin/store/buyers/:uid/join'], b.guards['GET /api/admin/store/buyers/:uid/alike']], [['adminLimit', 'adminAuth', 'adminAudit'], ['adminLimit', 'adminAuth']]);

    // MORE THAN ONE NUMBER: up to three, each a real number, each held
    assert.deepStrictEqual([(await make({ otherPhones: 'not a number' }, 'a')).status, (await make({ otherPhones: '07011111111, 07022222222, 07033333333' }, 'a')).status], [400, 400]);
    // a second number already an app trader's (written another way) is refused, as the first would be
    assert.match((await make({ otherPhones: '0806 000 1111' }, 'a')).body.message, /The number 08060001111 is already a trader's in the app: Garba & Sons. Use that record, or join the two/);
    const g = (await make({ otherPhones: '0707 777 7777\n07051112222' }, 'a')).body.customer;
    assert.deepStrictEqual([g.profile.phone, g.otherPhones, b.db._store.get('store_shop_phones/07077777777').uid], ['07051112222', ['07077777777'], g.uid], 'the same number twice is one number');
    assert.match((await make({ phone: '07099999999', otherPhones: '07077777777' }, 'b')).body.message, /The number 07077777777 is already a shop customer's: Garba and Sons/);
    // they take goods on credit at the shop, and pay part
    const sold = await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 2 }], pay: 'CREDIT', buyerId: g.uid, paidNowKobo: 2000000, method: 'CASH', key: '1'.repeat(16) });
    const id = sold.body.orderId, number = b.order(id).invoiceNo;
    assert.deepStrictEqual([sold.status, b.db._store.get(`store_buyers/${g.uid}`).owedKobo], [200, 8000000]);

    // LATER THEY OPEN THE APP with the shop's second number, and ask for credit: NOT A SECOND LIMIT
    b.db._store.get('store_buyers/garbaApp').phone = '07077777777';
    const refused = await approve('garbaApp');
    assert.deepStrictEqual([refused.status, /The number 07077777777 belongs to a shop customer. If this is the same person, join the two records/.test(refused.body.message), b.db._store.get('store_buyers/garbaApp').creditState], [400, true, 'REQUESTED']);
    // WHO MAY BE THE SAME PERSON: by a number first, then by a name alike (never by the common words of a shop's name)
    assert.deepStrictEqual((await alike('garbaApp')).body.alike.map((x) => [x.uid, x.why]), [[g.uid, 'NUMBER']]);
    const byName = (await alike('otherNum')).body.alike;
    assert.deepStrictEqual(byName.map((x) => [x.uid, x.why, x.alike]), [[g.uid, 'NAME', ['garba']]], 'another number, the same name: shown, for the company to judge');
    assert.deepStrictEqual([(await alike('stranger')).body.alike, (await alike('stranger', '0705 111 2222')).body.alike.map((x) => x.uid), (await alike('stranger', 'garba')).body.alike.map((x) => x.uid), (await alike('stranger', 'Sons Ventures')).body.alike], [[], [g.uid], [g.uid], []]);
    assert.strictEqual((await approve('otherNum')).status, 200, 'another number is not blocked: the company judges by what it is shown');
    assert.strictEqual((await alike(g.uid)).status, 404);

    // JOINED - BY HAND, by those who give credit, the same person confirmed
    assert.deepStrictEqual([(await join('garbaApp', { shopUid: g.uid, confirm: false })).status, (await join('garbaApp', { shopUid: g.uid }, 'u_sales', { role: 'SALES' })).status, (await join('garbaApp', { shopUid: 'SHOP-00000000000000000000' })).status,
      (await join(g.uid, { shopUid: g.uid })).status, (await join('garbaApp', { shopUid: g.uid, limitKobo: 0 })).status], [400, 403, 404, 404, 400]);
    const joined = await join('garbaApp', { shopUid: g.uid });
    const A = b.db._store.get('store_buyers/garbaApp'), S = b.db._store.get(`store_buyers/${g.uid}`);
    assert.deepStrictEqual([joined.status, joined.body.orders, b.order(id).buyerId, b.order(id).joinedFrom, A.owedKobo, A.creditState, A.creditLimitKobo, A.creditTermDays, A.otherPhones],
      [200, 1, 'garbaApp', g.uid, 8000000, 'APPROVED', 40000000, 14, ['07051112222']]);
    assert.deepStrictEqual([S.joinedTo, S.owedKobo, S.creditState, b.db._store.get('store_shop_phones/07051112222').uid, b.db._store.get('store_shop_phones/07077777777').uid], ['garbaApp', 0, 'NONE', 'garbaApp', 'garbaApp']);
    const pay = [...b.db._store.entries()].find(([k, v]) => k.startsWith('store_payments/') && v.orderId === id)[1];
    assert.strictEqual(pay.buyerId, 'garbaApp', 'what was paid moves with it');
    // the paper already given is the same paper
    const inv = (await b.call('GET /api/admin/store/orders/:id/invoice', 'boss', {}, { params: { id } })).body.invoice;
    assert.deepStrictEqual([inv.number, inv.buyer.shopName, inv.buyer.name, inv.balanceKobo], [number, 'Garba and Sons', 'Malam Garba Sani', 8000000]);
    // now they see it all in the app, and are told
    assert.ok((await b.call('GET /api/store/orders', 'garbaApp')).body.orders.some((x) => x.id === id));
    assert.deepStrictEqual((await b.call('GET /api/store/statement', 'garbaApp')).body.statement.owedKobo, 8000000);
    assert.ok([...b.db._store.values()].some((v) => v && v.uid === 'garbaApp' && v.kind === 'ACCOUNT_JOINED' && /₦80,000 of it is added/.test(v.en.body)));
    // ONCE: the shop record is closed - no second join, no sale, no edit; the app account sells on its own credit
    assert.deepStrictEqual([(await join('garbaApp', { shopUid: g.uid })).status, (await join('otherNum', { shopUid: g.uid })).status], [409, 409]);
    assert.deepStrictEqual((await alike('otherNum')).body.alike, [], 'a joined record is nobody else\'s to join');
    assert.match((await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 1 }], pay: 'CREDIT', buyerId: g.uid, key: '2'.repeat(16) })).body.message, /joined to an app account/);
    assert.strictEqual((await b.call('POST /api/admin/store/shop-customers/:uid', 'boss', { name: 'X Y', phone: '07051112222' }, { params: { uid: g.uid } })).status, 400);
    assert.strictEqual((await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 1 }], pay: 'CREDIT', buyerId: 'garbaApp', key: '3'.repeat(16) })).status, 200);
    assert.strictEqual(b.db._store.get('store_buyers/garbaApp').owedKobo, 13000000);
    // their numbers are theirs now: credit can be changed again, and no shop customer can be made with them
    assert.strictEqual((await approve('garbaApp')).status, 200);
    assert.match((await make({ phone: '07051112222' }, 'c')).body.message, /already a trader's in the app/);
  });

  it('STORE-68: joining while the shop record changes leaves nothing behind; an app trader cannot take a number the shop holds for another, and a number is kept in one form; a manager may join but not give more credit by it; a joined record is given no credit', async () => {
    const SHOP = 'SHOP-0123456789ABCDEF0123';
    const b = build({ 'store_products/p1': product({ title: 'Rice 50kg', stock: 50 }),
      [`store_buyers/${SHOP}`]: { offline: true, name: 'Malam Garba', phone: '07051112222', creditState: 'APPROVED', creditLimitKobo: 30000000, creditTermDays: 10, owedKobo: 0, updatedAt: 1 },
      'store_shop_phones/07051112222': { uid: SHOP },
      'store_buyers/garbaApp': trader({ shopName: 'Garba & Sons', phone: '08060001111', creditState: 'REQUESTED', creditLimitKobo: 0 }) }, { settings: Object.assign({}, CREDIT_ON) });
    const sell = (k) => b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 1 }], pay: 'CREDIT', buyerId: SHOP, key: String(k).repeat(16) });
    const first = (await sell(1)).body.orderId;
    // A SALE LANDS ON THE SHOP RECORD WHILE THE JOIN IS UNDER WAY (after it gathered the orders, before it wrote): it is gathered again, and nothing is left behind
    let late = null;
    b.db.onRead = async (p, attempt) => { if (p === 'store_buyers/garbaApp' && !late) { late = 'pending'; late = (await sell(2)).body.orderId; } };
    const joined = await b.call('POST /api/admin/store/buyers/:uid/join', 'boss', { shopUid: SHOP, limitKobo: 30000000, termDays: 10, confirm: true }, { params: { uid: 'garbaApp' } });
    b.db.onRead = null;
    assert.deepStrictEqual([joined.status, joined.body.orders, b.order(first).buyerId, b.order(late).buyerId, b.db._store.get('store_buyers/garbaApp').owedKobo, b.db._store.get(`store_buyers/${SHOP}`).owedKobo],
      [200, 2, 'garbaApp', 'garbaApp', 10000000, 0], 'both sales moved, and what is owed for both');
    // a joined record is given no credit again
    assert.match((await b.call('POST /api/admin/store/buyers/:uid/credit', 'boss', { action: 'approve', limitKobo: 1000000, termDays: 7 }, { params: { uid: SHOP } })).body.message, /joined to an app account/);

    // AN APP TRADER CANNOT TAKE A NUMBER THE SHOP HOLDS FOR ANOTHER - however it is written; their own stays theirs
    const me = (uid, phone) => b.call('PUT /api/store/me', uid, { shopName: 'Musa Stores', market: 'Kurmi', state: 'Kano', phone });
    b.db._store.set('store_buyers/SHOP-AAAAAAAAAAAAAAAAAAAA', { offline: true, name: 'Hauwa', phone: '07099990000', creditState: 'APPROVED', creditLimitKobo: 5000000, owedKobo: 0 });
    b.db._store.set('store_shop_phones/07099990000', { uid: 'SHOP-AAAAAAAAAAAAAAAAAAAA' });
    for (const typed of ['07099990000', '+234 709 999 0000', '7099990000']) {
      const r = await me('musa', typed);
      // (the number is not given; the shop is asked to join them, if it is the same person - STORE-99)
      assert.deepStrictEqual([r.status, /The shop has been told/.test(r.body.message), b.db._store.get('store_buyers/musa').phone !== '07099990000'], [409, true, true], typed);
    }
    assert.strictEqual((await me('garbaApp', '0705 111 2222')).status, 200, 'a number held for oneself (joined) may be written');
    // KEPT IN ONE FORM, whichever way it was typed - so the shop's checks find it
    for (const [typed, kept] of [['+2348031234567', '08031234567'], ['234 803 123 4567', '08031234567'], ['8031234567', '08031234567'], ['0803-123-4567', '08031234567']]) {
      assert.strictEqual((await me('musa', typed)).status, 200, typed);
      assert.strictEqual(b.db._store.get('store_buyers/musa').phone, kept, typed);
    }
    assert.strictEqual((await me('musa', '12345')).status, 400);
    // a number saved before it was kept in one form ("8031234567") is still found
    b.db._store.set('store_buyers/oldOne', trader({ shopName: 'Old Form Stores', phone: '7051119999', creditState: 'NONE', creditLimitKobo: 0 }));
    assert.match((await b.call('POST /api/admin/store/shop-customers', 'boss', { name: 'Someone', phone: '07051119999', limitKobo: 100000, termDays: 7, key: '9'.repeat(16) })).body.message, /Old Form Stores/);

    // A MANAGER MAY JOIN - but not give more credit by it than either record had
    const SHOP2 = 'SHOP-BBBBBBBBBBBBBBBBBBBB';
    b.db._store.set(`store_buyers/${SHOP2}`, { offline: true, name: 'Idris', phone: '07012345678', creditState: 'REQUESTED', creditLimitKobo: 90000000, owedKobo: 0 });
    b.db._store.set('store_buyers/idrisApp', trader({ shopName: 'Idris Ventures', phone: '09012345678', creditState: 'APPROVED', creditLimitKobo: 20000000, owedKobo: 0 }));
    const mJoin = (limitKobo) => b.call('POST /api/admin/store/buyers/:uid/join', 'u_m', { shopUid: SHOP2, limitKobo, termDays: 10, confirm: true }, { params: { uid: 'idrisApp' }, role: 'MANAGER' });
    const over = await mJoin(90000000);
    assert.deepStrictEqual([over.status, /Only the owner can give more credit by joining than either record already had \(₦200,000\)/.test(over.body.message)], [403, true], 'a shop record still waiting for the owner brings no credit');
    assert.strictEqual((await mJoin(20000000)).status, 200);
  });

  it('STORE-69: goods brought back to the shop - from a walk-in sale, a shop customer\'s credit, anyone - are taken down by the company and then go the way of any return; past the days allowed, the owner\'s alone', async () => {
    const SHOP = 'SHOP-0123456789ABCDEF0123';
    const ON = Object.assign({}, CREDIT_ON, { returns: { enabled: false, days: 7 }, invoice: { legalName: 'Salog Store Limited' } });
    const b = build({ 'store_products/p1': product({ title: 'Rice 50kg', stock: 50 }),
      [`store_buyers/${SHOP}`]: { offline: true, name: 'Malam Garba', phone: '07051112222', creditState: 'APPROVED', creditLimitKobo: 30000000, creditTermDays: 10, owedKobo: 0, updatedAt: 1 } }, { settings: ON });
    const back = (id, body, who = 'boss', o = {}) => b.call('POST /api/admin/store/orders/:id/take-back', who, Object.assign({ items: [{ productId: 'p1', qty: 1 }], reason: 'DAMAGED', note: 'Bag torn at the seam' }, body), Object.assign({ params: { id } }, o));
    const ret = (rid) => b.db._store.get(`store_returns/${rid}`);
    const done = (rid, route, body) => b.call(`POST /api/admin/store/goods-returns/:id/${route}`, 'boss', body, { params: { id: rid } });
    assert.deepStrictEqual(b.guards['POST /api/admin/store/orders/:id/take-back'], ['adminLimit', 'adminAuth', 'adminAudit']);

    // A WALK-IN SALE, paid in cash; one bag brought back - even with returns switched off in the app (the shop itself takes it)
    const sale = await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 2 }], method: 'CASH', key: 'a'.repeat(16) });
    const id = sale.body.orderId;
    assert.deepStrictEqual([(await back(id, { reason: 'NONSENSE' })).status, (await back(id, { note: '' })).status, (await back(id, { items: [{ productId: 'p1', qty: 3 }] })).status, (await back(id, { items: [] })).status], [400, 400, 400, 400]);
    assert.strictEqual((await back(id, {}, 'u_sales', { role: 'SALES' })).status, 403, 'the sales officer does not take goods back');
    const taken = await back(id, { key: 'b'.repeat(16) });
    const rid = taken.body.ret.id;
    assert.deepStrictEqual([taken.status, rid, ret(rid).status, ret(rid).atShop, ret(rid).paidHow, ret(rid).items.map((x) => [x.qty, x.lineKobo]), b.order(id).returnStatus], [200, 'RET-SBBBBBBBB-BBBBBBBB', 'APPROVED', true, 'HAND', [[1, 5000000]], 'APPROVED']);
    assert.strictEqual((await back(id, { key: 'b'.repeat(16) })).body.ret.id, rid, 'sent twice, one return');
    assert.match((await back(id, { key: 'c'.repeat(16) })).body.message, /A return is already open on this order/);
    // then as any return: taken in, money handed back, a credit note
    assert.deepStrictEqual([(await done(rid, 'received', { restock: true })).body.way, ret(rid).status, b.stock('p1')], ['HAND', 'REFUND_DUE', 49]);
    assert.strictEqual((await done(rid, 'refunded', { method: 'CASH', confirmed: true, receivedBy: 'The customer' })).status, 200);
    assert.deepStrictEqual([ret(rid).status, ret(rid).noteNo], ['REFUNDED', 'CN-000001']);
    // the other bag can be brought back later; there is no third
    const r2 = (await back(id, { key: 'd'.repeat(16) })).body.ret.id;
    await done(r2, 'received', { restock: true });
    assert.match((await back(id, { key: 'e'.repeat(16) })).body.message, /A return is already open|more of something than was bought/);

    // A SHOP CUSTOMER'S CREDIT: what comes back is taken off what they owe
    const cid = (await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 2 }], pay: 'CREDIT', buyerId: SHOP, key: 'f'.repeat(16) })).body.orderId;
    const cr = (await back(cid, { reason: 'WRONG_ITEM', note: 'Wanted the 25kg', key: '1'.repeat(16) })).body.ret.id;
    assert.deepStrictEqual([ret(cr).paidHow, ret(cr).buyerId], ['CREDIT', SHOP]);
    await done(cr, 'received', { restock: true });
    assert.deepStrictEqual([ret(cr).status, b.db._store.get(`store_buyers/${SHOP}`).owedKobo], ['REFUNDED', 5000000]);

    // PAST THE DAYS ALLOWED: the manager is refused; the owner may still take them back
    const old = (await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 1 }], method: 'CASH', key: '2'.repeat(16) })).body.orderId;
    b.tick(8 * 86400000);
    assert.match((await back(old, { key: '3'.repeat(16) }, 'u_m', { role: 'MANAGER' })).body.message, /Only the owner can take them back now/);
    assert.strictEqual((await back(old, { key: '3'.repeat(16) })).status, 200);
    // only goods that were handed over
    const unpaid = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    assert.match((await back(unpaid, { key: '4'.repeat(16) })).body.message, /Only goods that were handed over/);
    assert.strictEqual((await back('STO-NOPE', {})).status, 404);
  });

  it('STORE-70: the money of a cancelled order paid by hand is recorded as handed back - once, by someone other than whoever cancelled it when it is large; the books and the credit note then say it went', async () => {
    const b = build({ 'store_products/p1': product({ title: 'Rice 50kg', stock: 50 }), 'store_buyers/amina': trader() }, { settings: Object.assign({}, SETTINGS, { security: { require2fa: false, twoPeopleAboveKobo: 1000000 } }) });
    const acc = async () => { const books = (await b.call('GET /api/admin/store/books', 'boss')).body; assert.strictEqual(books.balanced, true); return { a: (code) => { const r = books.trial.find((x) => x.code === code) || { debitKobo: 0, creditKobo: 0 }; return r.debitKobo - r.creditKobo; }, notes: books.notes || [] }; };
    const hand = (who, body, o = {}) => b.call('POST /api/admin/store/orders/:id/handed-back', who, Object.assign({ method: 'CASH', receivedBy: 'Amina Bello', confirmed: true }, body), Object.assign({ params: { id } }, o));
    const id = await checkout(b, [{ productId: 'p1', qty: 2 }]);
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/paid-by-hand', 'boss', { amountKobo: 10000000, method: 'CASH', note: 'Cash at the shop', key: 'aaaaaaaa' }, { params: { id } })).status, 200);
    assert.strictEqual((await hand('boss', {})).status, 400, 'not cancelled: nothing to hand back');
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/cancel', 'u_m', { note: 'Out of stock after all' }, { params: { id }, role: 'MANAGER' })).status, 200);
    let books = await acc();
    assert.deepStrictEqual([books.a(2100), books.notes.some((n) => /not yet recorded as handed back/.test(n))], [-10000000, true], 'owed back, and said so');
    assert.deepStrictEqual([(await hand('boss', { confirmed: false })).status, (await hand('boss', { method: '' })).status, (await hand('u_sales', {}, { role: 'SALES' })).status], [400, 400, 403]);
    assert.match((await hand('u_m', {}, { role: 'MANAGER' })).body.message, /someone other than the person who cancelled the order/);
    assert.strictEqual((await hand('boss', {})).status, 200);
    assert.deepStrictEqual([b.order(id).handedBack.amountKobo, b.order(id).handedBack.byUid, (await hand('boss', { method: 'TRANSFER', reference: 'GTB-0001' })).status, b.order(id).handedBack.method], [10000000, 'boss', 200, 'CASH'], 'said twice, recorded once');
    assert.strictEqual(b.order(id).handedBackAt, b.order(id).handedBack.at, 'its time, by which the day\'s tills find it');
    books = await acc();
    assert.deepStrictEqual([books.a(2100), books.notes.some((n) => /not yet recorded as handed back/.test(n))], [0, false], 'owed no more');
    const cn = (await b.call('GET /api/admin/store/orders/:id/credit-note', 'boss', {}, { params: { id } })).body.invoice;
    assert.deepStrictEqual([cn.status, cn.settled], ['REFUNDED', [{ label: 'Refunded by the company', amountKobo: 10000000 }]]);
  });

  it('STORE-71: the till closed at the end of the day - what each person took in by hand, less what they handed back, by way of paying, against what they counted; once a day, a gap only with a reason', async () => {
    const DAY = 86400000, now = 1765000000000;   // 2025-12-06, 06:46 in Lagos
    const b = build({ 'store_products/p1': product({ title: 'Rice 50kg', stock: 100 }),
      'store_orders/old': { status: 'CANCELLED', buyerId: '', totalKobo: 300000, handedBackAt: now + 1000, handedBack: { at: now + 1000, byUid: 'u_s', amountKobo: 300000, method: 'CASH' } },
      'store_orders/other': { status: 'CANCELLED', buyerId: '', totalKobo: 900000, handedBackAt: now - DAY, handedBack: { at: now - DAY, byUid: 'u_s', amountKobo: 900000, method: 'CASH' } },
      // a return's money handed back by transfer the same day; a payment through Paystack is no money in anyone's hand
      'store_returns/RET-A1B2C3-0000aaaa': { status: 'REFUNDED', refundedAt: now + 2000, given: { at: now + 2000, byUid: 'u_s', amountKobo: 100000, method: 'TRANSFER' } },
      'store_payments/PAY-x': { by: 'PAYSTACK', byUid: 'u_s', at: now, amountKobo: 777, method: 'CASH' },
      'store_payments/HAND-boss': { by: 'ADMIN', byUid: 'boss', at: now, amountKobo: 5000, method: 'CASH' } });
    const sell = (body) => b.call('POST /api/admin/store/counter-sale', 'u_s', Object.assign({ items: [{ productId: 'p1', qty: 1 }] }, body), { role: 'SALES' });
    assert.strictEqual((await sell({ method: 'CASH', key: '00aa11bb22cc33d1' })).status, 200);
    assert.strictEqual((await sell({ method: 'CASH', key: '00aa11bb22cc33d2' })).status, 200);
    assert.strictEqual((await sell({ method: 'TRANSFER', reference: 'GTB-7', key: '00aa11bb22cc33d3' })).status, 200);
    const one = b.order('STO-C00AA11BB22CC33D1').totalKobo;
    // ONE'S OWN, NOT YET CLOSED: how many, but not how much - counted blind
    const mine = (await b.call('GET /api/admin/store/till', 'u_s', {}, { role: 'SALES' })).body.till;
    assert.deepStrictEqual([mine.day, mine.blind, mine.in, mine.out, mine.expected, mine.sales, mine.handBacks, mine.closed], ['2025-12-06', true, null, null, null, 3, 2, null]);
    // only one's own - unless one handles money, who sees the amounts
    assert.strictEqual((await b.call('GET /api/admin/store/till', 'u_s2', {}, { role: 'SALES', query: { uid: 'u_s' } })).status, 403);
    const seen = (await b.call('GET /api/admin/store/till', 'u_a', {}, { role: 'ACCOUNTANT', query: { uid: 'u_s' } })).body.till;
    assert.deepStrictEqual([seen.in, seen.out, seen.expected, seen.blind], [{ CASH: 2 * one, TRANSFER: one, POS: 0 }, { CASH: 300000, TRANSFER: 100000, POS: 0 }, { CASH: 2 * one - 300000, TRANSFER: one - 100000, POS: 0 }, undefined], 'the day before is not this day');
    const close = (body) => b.call('POST /api/admin/store/till/close', 'u_s', Object.assign({ day: '2025-12-06' }, body), { role: 'SALES' });
    assert.strictEqual((await close({ day: '2025-12-09' })).status, 400, 'not a day still to come');
    assert.strictEqual((await close({ counted: { CASH: -1 }, note: 'Counted twice' })).status, 400);
    const off = await close({ counted: { CASH: 2 * one - 300000 - 50000, TRANSFER: one } });
    assert.match(off.body.message, /Count again, and if it still does not match, say why in the note/);
    assert.ok(!JSON.stringify(off.body).includes(String(2 * one - 300000)) && !('difference' in off.body), 'not by how much, nor what was expected');
    const shut = await close({ counted: { CASH: 2 * one - 300000 - 50000, TRANSFER: one - 100000 }, note: 'Gave change twice' });
    assert.deepStrictEqual([shut.status, shut.body.difference], [200, { CASH: -50000, TRANSFER: 0, POS: 0 }]);
    assert.strictEqual((await close({ counted: { CASH: 2 * one - 300000, TRANSFER: one - 100000 } })).status, 409, 'once a day, not changed afterwards');
    assert.strictEqual(b.db._store.get('store_tills/2025-12-06_u_s').note, 'Gave change twice');
    // every till of the day, for those who handle money; not for the sales officer
    assert.strictEqual((await b.call('GET /api/admin/store/tills', 'u_s', {}, { role: 'SALES' })).status, 403);
    const all = (await b.call('GET /api/admin/store/tills', 'boss', {}, { query: { day: '2025-12-06' } })).body.tills;
    assert.deepStrictEqual(all.map((t) => [t.uid, t.closed && t.closed.difference.CASH, t.afterClose, t.blind, t.expected && t.expected.CASH]), [['boss', null, undefined, true, null], ['u_s', -50000, { CASH: 0, TRANSFER: 0, POS: 0 }, undefined, 2 * one - 300000]], 'one\'s own, still open, blind here too');
    // CLOSED AT MIDDAY, AND THEN SELLING ON: what came after the closing is shown beside it, not hidden by "matched"
    b.tick(3600000);
    assert.strictEqual((await sell({ method: 'POS', reference: 'POS-88', key: '00aa11bb22cc33d4' })).status, 200);
    const later = (await b.call('GET /api/admin/store/till', 'u_s', {}, { role: 'SALES' })).body.till;
    assert.deepStrictEqual([later.afterClose, later.closed.expected.POS, later.blind], [{ CASH: 0, TRANSFER: 0, POS: one }, 0, undefined], 'one\'s own, once closed, in full');
    // the day is read by its time: older records of every kind, however many, do not push today's out
    for (let i = 0; i < 30; i++) b.db._store.set(`store_payments/OLD-${String(i).padStart(3, '0')}`, { by: 'ADMIN', byUid: 'u_s', at: now - 3 * DAY, amountKobo: 1, method: 'CASH' });
    assert.deepStrictEqual((await b.call('GET /api/admin/store/till', 'u_a', {}, { role: 'ACCOUNTANT', query: { uid: 'u_s' } })).body.till.in, { CASH: 2 * one, TRANSFER: one, POS: one });
  });

  it('STORE-72: debt by age - what is owed on credit, by how long past its day, customer by customer, the longest late first', async () => {
    const DAY = 86400000, now = 1765000000000;
    const o = (buyerId, dueIn, more) => Object.assign({ buyerId, status: 'DELIVERED', pay: 'CREDIT', creditState: 'OWED', totalKobo: 1000000, creditDueAt: now + dueIn * DAY, createdAt: now - 100 * DAY }, more);
    const b = build({ 'store_buyers/amina': trader({ name: 'Amina Bello' }), 'store_buyers/garba': trader({ name: 'Garba Musa' }),
      'store_orders/a': o('amina', 5), 'store_orders/b': o('amina', -10, { creditPaidKobo: 400000 }), 'store_orders/c': o('garba', -45), 'store_orders/d': o('garba', -95),
      'store_orders/e': o('garba', -200, { creditState: 'SETTLED', creditPaidKobo: 1000000 }),
      'store_orders/f': o('garba', -50, { pay: 'PAYSTACK' }), 'store_orders/g': o('amina', -31), 'store_orders/h': o('amina', -30) });   // (f: not credit; g: 31 days late, h: 30)
    const r = (await b.call('GET /api/admin/store/credit-ageing', 'boss')).body;
    assert.deepStrictEqual(r.total, { NOT_DUE: 1000000, D1_30: 1600000, D31_60: 2000000, D61_90: 0, D90_PLUS: 1000000 });
    assert.deepStrictEqual(r.customers.map((c) => [c.uid, c.name, c.owedKobo, c.orders]), [['garba', 'Garba Musa', 2000000, 2], ['amina', 'Amina Bello', 3600000, 4]]);
    assert.strictEqual((await b.call('GET /api/admin/store/credit-ageing', 'u_i', {}, { role: 'INVENTORY' })).status, 403);
  });

  it('STORE-74: the same press sent again - a checkout key gives back the order already made, never a second one; a try that made nothing lets go of its key', async () => {
    const b = build({ 'store_products/p1': product({ priceKobo: 5000000, stock: 10 }), 'store_buyers/amina': trader({ creditLimitKobo: 25000000 }) }, { settings: CREDIT_ON });
    const go = (key, more) => b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 2 }], delivery: PICKUP, key }, BUYER, more));
    const orders = () => [...b.db._store.keys()].filter((k) => k.startsWith('store_orders/')).length;
    // ON CREDIT: the answer was lost, the buyer pressed again - one order, one debt, the goods taken once
    const k1 = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
    const first = await go(k1, { pay: 'CREDIT' }), again = await go(k1.toUpperCase(), { pay: 'CREDIT' });
    assert.deepStrictEqual([first.status, again.status, again.body.orderId, again.body.onCredit, again.body.again], [200, 200, first.body.orderId, true, true]);
    assert.deepStrictEqual([orders(), b.db._store.get('store_buyers/amina').owedKobo, b.db._store.get('store_products/p1').stock], [1, 10000000, 8]);
    // a new try (a new key) is a new order
    assert.notStrictEqual((await go('ffffffffffffffff', { pay: 'CREDIT' })).body.orderId, first.body.orderId);
    assert.strictEqual(orders(), 2);
    // PAY NOW: the same order and the same way to pay; Paystack is asked once
    const asked = () => b.calls.paystack.filter((c) => c.path === '/transaction/initialize').length;
    const p1 = await go('0123456789abcdef'), p2 = await go('0123456789abcdef');
    assert.deepStrictEqual([p2.status, p2.body.orderId, p2.body.authorizationUrl, asked(), orders()], [200, p1.body.orderId, p1.body.authorizationUrl, 1, 3]);
    // someone else's press with the same key is their own
    const amaka = await b.call('POST /api/store/checkout', 'amaka', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, key: '0123456789abcdef' }, BUYER));
    assert.notStrictEqual(amaka.body.orderId, p1.body.orderId);
    // a try refused (over the limit) made nothing: the same key may then make the order
    const big = 'abcdefabcdefabcdef';
    const over = await go(big, { pay: 'CREDIT', items: [{ productId: 'p1', qty: 2 }] }); assert.match(String(over.body.message), /more than the credit you have left/, JSON.stringify(over));
    const ok = await go(big, { pay: 'CREDIT', items: [{ productId: 'p1', qty: 1 }] });
    assert.deepStrictEqual([ok.status, ok.body.again], [200, undefined]);
    // asked again long after, the order made is still the one given back
    b.tick(120000);
    assert.deepStrictEqual([(await go(k1, { pay: 'CREDIT' })).body.orderId, orders()], [first.body.orderId, 5]);
    // a claim whose order never came (the server stopped half-way): waited for at first, taken again after a minute
    const hash = require('crypto').createHash('sha256').update('amina:9999999999999999').digest('hex');
    b.db._store.set(`store_checkout_keys/${hash}`, { uid: 'amina', orderId: 'STO-GONE-0000000000', at: b.now() });
    assert.match((await go('9999999999999999')).body.message, /still being made/);
    b.tick(61000);
    assert.strictEqual((await go('9999999999999999')).status, 200);
    // no key (an older app): as before
    assert.strictEqual((await go(undefined)).status, 200);
  });

  it('STORE-75: lists that grow are read whole or by time - the newest activity, every debt, every shop record; the accounts read once for reports asked together', async () => {
    const DAY = 86400000, now = 1765000000000, docs = { 'store_buyers/amina': trader() };
    // 1,600 old lines of a member of staff, and their latest three last in the order of names
    for (let i = 0; i < 1600; i++) docs[`admin_logs/a${String(i).padStart(5, '0')}`] = { uid: 'u_m', method: 'POST', path: '/api/admin/store/products', at: now - 100 * DAY + i };
    for (let i = 0; i < 3; i++) docs[`admin_logs/znew${i}`] = { uid: 'u_m', method: 'POST', path: '/api/admin/store/orders/STO-1/paid-by-hand', at: now - i };
    // 1,200 orders owed on credit
    for (let i = 0; i < 1200; i++) docs[`store_orders/OW${String(i).padStart(5, '0')}`] = { buyerId: 'amina', status: 'DELIVERED', pay: 'CREDIT', creditState: 'OWED', totalKobo: 100, creditDueAt: now + DAY };
    // 1,100 shop records, the one asked for named last
    for (let i = 0; i < 1100; i++) docs[`store_buyers/SHOP-${String(i).padStart(20, '0')}`] = { offline: true, name: 'Customer ' + i, phone: '0701' + String(i).padStart(7, '0') };
    docs['store_buyers/SHOP-FFFFFFFFFFFFFFFFFFFF'] = { offline: true, name: 'Zainab Kabir', phone: '07099998888' };
    const b = build(docs);
    const log = (await b.call('GET /api/admin/store/activity', 'boss', {}, { query: { uid: 'u_m' } })).body.activity;
    assert.deepStrictEqual(log.slice(0, 3).map((l) => l.at), [now, now - 1, now - 2], 'the latest first, however many came before');
    const sum = (await b.call('GET /api/admin/store/summary', 'boss')).body;
    assert.deepStrictEqual([sum.owed.count, sum.owed.kobo], [1200, 120000], 'every debt counted');
    const ages = (await b.call('GET /api/admin/store/credit-ageing', 'boss')).body;
    assert.strictEqual(ages.total.NOT_DUE, 120000);
    for (const q of ['Zainab', '07099998888', 'FFFF-FFFF']) {
      const found = (await b.call('GET /api/admin/store/buyers/:uid/alike', 'boss', {}, { params: { uid: 'amina' }, query: { q } })).body.alike;
      assert.deepStrictEqual(found.map((x) => x.uid), ['SHOP-FFFFFFFFFFFFFFFFFFFF'], q);
    }
    // two reports asked for together read the records once between them
    const orig = b.db.collection; let reads = 0;
    b.db.collection = (name) => { if (name === 'store_orders') reads += 1; return orig(name); };
    const [x, y] = await Promise.all([b.call('GET /api/admin/store/books', 'boss'), b.call('GET /api/admin/store/bank', 'boss')]);
    const together = reads; reads = 0;
    await b.call('GET /api/admin/store/books', 'boss'); await b.call('GET /api/admin/store/bank', 'boss');
    b.db.collection = orig;
    assert.deepStrictEqual([x.status, y.status], [200, 200]);
    assert.ok(together < reads, `read together ${together} times, one after the other ${reads}`);
  });

  it('STORE-76: the two apps together - a dispute that comes through the marketplace\'s notices is the shop\'s; the shop\'s notices reach the phones where it is used inside Salog', async () => {
    const b = build({ 'store_products/p1': product({ stock: 20 }), 'store_buyers/amina': trader(),
      // the Salog Store app, in Hausa; Salog with the shop's notices; an older Salog that cannot show them; someone else's Salog
      'store_device_tokens/s1': { uid: 'amina', token: 'store-app-'.padEnd(40, 'x'), lang: 'ha' },
      'device_tokens/d1': { uid: 'amina', token: 'salog-new-'.padEnd(40, 'x'), storeNotices: true },
      'device_tokens/d2': { uid: 'amina', token: 'salog-old-'.padEnd(40, 'x') },
      'device_tokens/d3': { uid: 'amaka', token: 'salog-amaka-'.padEnd(40, 'x'), storeNotices: true } }, { push: () => 'ok' });
    const id = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(id, 5000000));
    const paidTold = b.calls.pushes.filter((p) => p.order_id === id && p.kind === 'PAID');
    assert.deepStrictEqual(paidTold.map((p) => [p.token.slice(0, 10), p.app || '', p.type]).sort(), [['salog-new-', 'salog', 'store'], ['store-app-', '', 'store']]);
    assert.notStrictEqual(paidTold.find((p) => p.app === 'salog').title, paidTold.find((p) => !p.app).title, 'Salog\'s in English, the shop\'s app in its own language');
    // ONE PAYSTACK ACCOUNT: a dispute of the shop's payment, handed over by the marketplace's notices
    const dispute = { id: 9001, refund_amount: 5000000, transaction: { reference: id, amount: 5000000 } };
    assert.strictEqual(await b.store.onDisputeEvent('charge.dispute.create', dispute), true);
    assert.deepStrictEqual([b.order(id).chargebackOpen, b.db._store.get('store_chargebacks/9001').state], [true, 'OPEN']);
    assert.strictEqual(await b.store.onDisputeEvent('charge.dispute.resolve', dispute), true);
    assert.strictEqual(b.order(id).chargebackOpen, false);
    // not the shop's: left for the marketplace
    assert.strictEqual(await b.store.onDisputeEvent('charge.dispute.create', { id: 9002, transaction: { reference: 'ORD-77', amount: 1 } }), false);
    assert.strictEqual(await b.store.onDisputeEvent('charge.something', dispute), false);
  });

  it('STORE-95: the person behind the shop - their own name kept with their details (an older app that sends none changes nothing), joined in from a shop record, and one limit for two app accounts with one number', async () => {
    const b = build({ 'store_buyers/amina': trader({ creditState: 'NONE' }), 'store_buyers/twin': trader({ phone: '2348031234567', creditState: 'APPROVED' }), 'store_buyers/new1': { shopName: 'New One', phone: '08070000001' } });
    const save = (uid, body) => b.call('PUT /api/store/me', uid, Object.assign({ shopName: 'Bello Stores', phone: '08031234567' }, body));
    assert.strictEqual((await save('amina', { name: 'A' })).body.message, 'Write your name');
    assert.strictEqual((await save('amina', { name: '  Amina Bello ' })).body.profile.name, 'Amina Bello');
    assert.strictEqual((await save('amina', {})).body.profile.name, 'Amina Bello', 'an app from before sends no name: kept');
    assert.strictEqual((await b.call('GET /api/store/me', 'amina')).body.profile.name, 'Amina Bello');
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { q: 'amina bel' } })).body.buyers.map((x) => x.uid), ['amina'], 'found by her own name');
    // the same number, written another way, on another app account that already has credit: no second limit
    const give = (uid) => b.call('POST /api/admin/store/buyers/:uid/credit', 'boss', { action: 'approve', limitKobo: 5000000, termDays: 7 }, { params: { uid } });
    const twice = await give('amina');
    assert.strictEqual(twice.status, 400);
    assert.match(twice.body.message, /also given by another app account/);
    b.db._store.get('store_buyers/twin').creditState = 'REFUSED';
    assert.strictEqual((await give('amina')).status, 200, 'the other has no credit and owes nothing: fine');
    // joined: what the app account had not written comes from the shop record
    const made = await b.call('POST /api/admin/store/shop-customers', 'boss', { name: 'Garba Musa', shopName: 'Garba Textiles', phone: '08099990000', market: 'Singer', address: 'Shop 4', limitKobo: 5000000, termDays: 7, key: 'c'.repeat(16) });
    const joined = await b.call('POST /api/admin/store/buyers/:uid/join', 'boss', { shopUid: made.body.customer.uid, limitKobo: 5000000, termDays: 7, confirm: true }, { params: { uid: 'new1' } });
    assert.strictEqual(joined.status, 200, JSON.stringify(joined.body));
    const n = b.db._store.get('store_buyers/new1');
    assert.deepStrictEqual([n.name, n.shopName, n.market, n.address], ['Garba Musa', 'New One', 'Singer', 'Shop 4'], 'filled where empty, never written over');
  });

  it('STORE-96: who the trader is, kept right - mobile numbers in one form (any country\'s with its code, since STORE-103), the name offered from Salog, what is written at checkout kept, a number freed when its record is gone, and changes by a trader who owes told and kept', async () => {
    const b = build({ 'users/new1': { fullName: 'Musa Danjuma' }, 'store_products/p1': product({ stock: 50 }), 'store_buyers/amina': trader({ name: 'Amina Bello', owedKobo: 500000, email: 'a@example.com' }),
      'store_shop_phones/08055550000': { uid: 'SHOP-GONE0000000000000000', at: 1 }, 'store_alerts/boss': { at: 1 }, 'store_device_tokens/y': { uid: 'boss', token: 'b'.repeat(30), lang: 'en' } }, { push: () => 'ok' });
    const save = (uid, body) => b.call('PUT /api/store/me', uid, Object.assign({ name: 'Amina Bello', shopName: 'Bello Stores', phone: '08031234567' }, body));
    // numbers: a foreign or broken one is refused, not cut down; +234 and spaces are fine
    for (const bad of ['441234567890', '01234567890', '0803123456', '+0 123', '+44 12']) assert.strictEqual((await save('new1', { phone: bad })).status, 400, bad);
    assert.strictEqual((await save('new1', { phone: '+234 803 765 4321' })).body.profile.phone, '08037654321');
    assert.match((await b.call('POST /api/admin/store/shop-customers', 'boss', { name: 'Hauwa', phone: '08099990000', otherPhones: '447700900123', key: 'd'.repeat(16) })).body.message, /not a mobile number/);
    // the name on the Salog account, offered to someone who has not written one
    const c = build({ 'users/new2': { fullName: 'Musa Danjuma' } });
    assert.strictEqual((await c.call('GET /api/store/me', 'new2')).body.profile.name, 'Musa Danjuma');
    // a number held for a record deleted since is free again
    assert.strictEqual((await save('new1', { phone: '08055550000' })).status, 200);
    assert.strictEqual(b.db._store.has('store_shop_phones/08055550000'), false);
    // a trader who owes changes their number: what it was is kept, and the company is told
    await save('amina', { phone: '08130000000' });
    assert.deepStrictEqual(b.db._store.get('store_buyers/amina').profileWas.map((x) => x.phone), ['08031234567']);
    const told = b.calls.pushes.filter((p) => p.kind === 'TRADER_DETAILS_CHANGED');
    assert.strictEqual(told.length, 1);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { q: 'amina' } })).body.buyers.find((x) => x.uid === 'amina').profileWas.map((x) => x.phone), ['08031234567'], 'the company sees it');
    await save('amina', { phone: '08130000000', market: 'Singer' });
    assert.strictEqual(b.calls.pushes.filter((p) => p.kind === 'TRADER_DETAILS_CHANGED').length, 1, 'only a name or number change is told');
    // checkout: a mobile number is needed; the first buyer's name and number go onto their record, never over what is there
    const d = build({ 'store_products/p1': product({ stock: 50 }), 'store_buyers/seen': trader({ name: 'Old Name', phone: '08031111111' }), 'store_shop_phones/08022222222': { uid: 'SHOP-HELD00000000000000000', at: 1 }, 'store_buyers/SHOP-HELD00000000000000000': { offline: true, name: 'Held', phone: '08022222222' } }, { paystack: () => ({ ok: true, json: { data: { authorization_url: 'https://pay', access_code: 'x' } } }) });
    const buy = (uid, name, phone) => d.call('POST /api/store/checkout', uid, { items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, name, phone }, { email: 'x@example.com' });
    assert.strictEqual((await buy('first', 'Zainab Umar', '1 555 123 4567')).status, 400, 'another country\'s, without its +: refused');
    assert.strictEqual((await buy('first', 'Zainab Umar', '0703 000 1111')).status, 200);
    assert.deepStrictEqual([d.db._store.get('store_buyers/first').name, d.db._store.get('store_buyers/first').phone], ['Zainab Umar', '07030001111']);
    await buy('seen', 'Someone Else', '08099999999');
    assert.deepStrictEqual([d.db._store.get('store_buyers/seen').name, d.db._store.get('store_buyers/seen').phone], ['Old Name', '08031111111'], 'never over what is there');
    await buy('third', 'Third One', '08022222222');
    assert.strictEqual(d.db._store.get('store_buyers/third').phone, undefined, 'not a number held for a shop customer');
  });

  it('STORE-97: names written right - one clean line, letters needed, Hausa letters matched; nothing kept for an account being deleted; and the app told whether the shop has the details or only offers them', async () => {
    const b = build({ 'users/amina': { fullName: 'Amina From Salog' }, 'store_products/p1': product({ stock: 5 }),
      'store_buyers/SHOP-AAAA0000000000000000': { offline: true, name: 'Danjuma Saadu', shopName: 'Saadu Textiles', phone: '08070001234', creditState: 'APPROVED' },
      'store_shop_phones/08070001234': { uid: 'SHOP-AAAA0000000000000000', at: 1 } });
    const save = (uid, body) => b.call('PUT /api/store/me', uid, Object.assign({ shopName: 'Bello Stores', phone: '08031234567' }, body));
    // only offered: the name from Salog is shown, but the shop does not have it yet
    const first = (await b.call('GET /api/store/me', 'amina')).body;
    assert.deepStrictEqual([first.profile.name, first.detailsSaved], ['Amina From Salog', false]);
    // one clean line: line breaks, hidden and reversing characters and runs of spaces go
    const r = await save('amina', { name: 'Amina\n\u202eBello\u200b  ', shopName: ' Bello\tStores ', market: 'Kantin\r\nKwari' });
    assert.deepStrictEqual([r.body.profile.name, r.body.profile.shopName, r.body.profile.market], ['Amina Bello', 'Bello Stores', 'Kantin Kwari']);
    assert.strictEqual((await b.call('GET /api/store/me', 'amina')).body.detailsSaved, true);
    // found by the new name at once - not a minute later, when the list of names is read again
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { q: 'saadu' } })).body.buyers.map((x) => x.uid), ['SHOP-AAAA0000000000000000']);
    await save('amina', { name: 'Zulai Garba' });
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { q: 'zulai' } })).body.buyers.map((x) => x.uid), ['amina']);
    // a name has letters - any language's, Hausa's included
    for (const bad of ['12345', '!!', '\u200b\u200b', 'A1']) assert.strictEqual((await save('amina', { name: bad })).body.message, 'Write your name', JSON.stringify(bad));
    assert.strictEqual((await save('amina', { name: "Ɗanjuma Sa'adu" })).body.profile.name, "Ɗanjuma Sa'adu");
    assert.match((await b.call('POST /api/admin/store/shop-customers', 'boss', { name: '0803', phone: '08099990000', limitKobo: 100000, termDays: 7, key: 'e'.repeat(16) })).body.message, /customer's name/);
    // ...and found alike by them: "Ɗanjuma Sa'adu" in the app is "Danjuma Saadu" at the shop (another number: by the name)
    const alike = (await b.call('GET /api/admin/store/buyers/:uid/alike', 'boss', {}, { params: { uid: 'amina' } })).body.alike;
    assert.deepStrictEqual(alike.map((x) => x.uid), ['SHOP-AAAA0000000000000000']);
    // checkout: the same rule
    assert.strictEqual((await b.call('POST /api/store/checkout', 'amina', { items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, name: '1234', phone: '08031234567' })).body.message, 'Write your name');
    // AN ACCOUNT BEING DELETED: the shop's part done, the app still open - nothing new is kept for it
    const d = build({ 'store_products/p1': product({ stock: 0 }), 'store_buyers/gone': trader({}) });
    assert.strictEqual(await d.store.accountBlock('gone'), ''); await d.store.accountErase('gone');
    const tried = [await d.call('PUT /api/store/me', 'gone', { name: 'Gone Person', shopName: 'X Shop', phone: '08031234567' }),
      await d.call('POST /api/store/saved', 'gone', { productId: 'p1' }), await d.call('POST /api/store/products/:id/wait', 'gone', {}, { params: { id: 'p1' } })];
    assert.deepStrictEqual(tried.map((x) => x.status), [409, 409, 409]);
    assert.deepStrictEqual([d.db._store.has('store_buyers/gone'), d.db._store.has('store_saved/gone'), d.db._store.has('store_stock_waits/p1__gone')], [false, false, false]);
    assert.ok(d.db._store.has('store_buyers_gone/gone'), 'the record set aside is untouched');
    assert.strictEqual((await d.call('POST /api/store/saved', 'gone', { productId: 'p1', on: false })).status, 200, 'taking away is always allowed');
  });

  it('STORE-98: no way round one person, one limit - joining keeps a hold and is refused beside another account with credit on the number; a trader with credit cannot move onto such a number; told once in six hours; a number of a deleted record does not stand in the way', async () => {
    const shop = (over) => Object.assign({ offline: true, name: 'Garba Musa', phone: '08099990000', creditState: 'APPROVED', creditLimitKobo: 5000000, creditTermDays: 7, owedKobo: 0 }, over);
    // a hold on the app account stays a hold after joining (the owner joins, with any limit)
    const b = build({ 'store_buyers/app1': trader({ phone: '08011110000', creditState: 'SUSPENDED' }), 'store_buyers/SHOP-B000000000000000000A': shop(), 'store_shop_phones/08099990000': { uid: 'SHOP-B000000000000000000A', at: 1 } });
    const join = (bb, uid, shopUid) => bb.call('POST /api/admin/store/buyers/:uid/join', 'boss', { shopUid, limitKobo: 5000000, termDays: 7, confirm: true }, { params: { uid } });
    assert.strictEqual((await join(b, 'app1', 'SHOP-B000000000000000000A')).body.onHold, true, 'and the company is told so');
    assert.strictEqual(b.db._store.get('store_buyers/app1').creditState, 'SUSPENDED');
    // ...and a hold on the shop record too
    const c = build({ 'store_buyers/app1': trader({ phone: '08011110000', creditState: 'APPROVED' }), 'store_buyers/SHOP-B000000000000000000A': shop({ creditState: 'SUSPENDED' }), 'store_shop_phones/08099990000': { uid: 'SHOP-B000000000000000000A', at: 1 } });
    await join(c, 'app1', 'SHOP-B000000000000000000A');
    assert.strictEqual(c.db._store.get('store_buyers/app1').creditState, 'SUSPENDED');
    // another app account with the shop record's number already has credit: no join that would make a second limit
    const d = build({ 'store_buyers/app1': trader({ phone: '08011110000', creditState: 'NONE' }), 'store_buyers/app2': trader({ phone: '2348099990000', creditState: 'APPROVED' }),
      'store_buyers/SHOP-B000000000000000000A': shop(), 'store_shop_phones/08099990000': { uid: 'SHOP-B000000000000000000A', at: 1 } });
    const refused = await join(d, 'app1', 'SHOP-B000000000000000000A');
    assert.strictEqual(refused.status, 409);
    assert.match(refused.body.message, /another app account/);
    assert.strictEqual(d.db._store.get('store_buyers/SHOP-B000000000000000000A').joinedTo, undefined, 'nothing joined');
    // a trader with credit cannot move onto the number of another account that has credit; one without credit may
    const e = build({ 'store_buyers/app1': trader({ phone: '08011110000', creditState: 'APPROVED' }), 'store_buyers/app2': trader({ phone: '08022220000', creditState: 'APPROVED' }), 'store_buyers/app3': trader({ phone: '08033330000', creditState: 'NONE' }),
      'store_alerts/boss': { at: 1 }, 'store_device_tokens/y': { uid: 'boss', token: 'b'.repeat(30), lang: 'en' } }, { push: () => 'ok' });
    const save = (uid, phone, name = 'Bello Musa') => e.call('PUT /api/store/me', uid, { name, shopName: 'Bello Stores', phone });
    assert.strictEqual((await save('app1', '08022220000')).status, 409);
    assert.strictEqual(e.db._store.get('store_buyers/app1').phone, '08011110000');
    assert.strictEqual((await save('app3', '08022220000')).status, 200, 'no credit of its own: may (and is then not given any beside the other)');
    // changed three times in an hour: each kept, the company told once
    await save('app1', '08044440000'); await save('app1', '08055550000'); await save('app1', '08055550000', 'Bello M');
    assert.strictEqual(e.db._store.get('store_buyers/app1').profileWas.length, 3);
    assert.strictEqual(e.calls.pushes.filter((p) => p.kind === 'TRADER_DETAILS_CHANGED').length, 1);
    e.tick(6 * 3600000 + 1); await save('app1', '08066660000');
    assert.strictEqual(e.calls.pushes.filter((p) => p.kind === 'TRADER_DETAILS_CHANGED').length, 2, 'six hours on: told again');
    // a number held for a record since deleted does not stop credit being given
    const f = build({ 'store_buyers/app1': trader({ phone: '08077770000', creditState: 'REQUESTED' }), 'store_shop_phones/08077770000': { uid: 'SHOP-DEAD000000000000000A', at: 1 } });
    assert.strictEqual((await f.call('POST /api/admin/store/buyers/:uid/credit', 'boss', { action: 'approve', limitKobo: 100000, termDays: 7 }, { params: { uid: 'app1' } })).status, 200);    // the number written with both 234 and 0, as people do: the same rule as the app's (StoreAnswersTest)
    assert.strictEqual((await f.call('PUT /api/store/me', 'app1', { name: 'Bello Musa', shopName: 'Bello Stores', phone: '+234 0803 765 4321' })).body.profile.phone, '08037654321');
  });

  it('STORE-99: one person, one record - a shop customer who opens the app asks to be joined and is, receipts and all; an app trader who comes to the counter is found, not made again or sold to as a stranger', async () => {
    const S = 'SHOP-C0DE1234000000000000';
    const b = build({ 'store_products/p1': product({ stock: 50 }),
      [`store_buyers/${S}`]: { offline: true, name: 'Hauwa Ali', shopName: 'Hauwa Fabrics', phone: '08099990000', creditState: 'APPROVED', creditLimitKobo: 5000000, creditTermDays: 7, owedKobo: 200000 },
      'store_shop_phones/08099990000': { uid: S, at: 1 },
      'store_debt_receipts/STO-DEBT-00000000000000A1': { buyerId: S, no: 'RCT-1', at: 5, amountKobo: 100000, afterKobo: 200000, by: 'HAND' },
      'store_buyers/musa': trader({ name: 'Musa Garba', shopName: 'Garba Textiles', phone: '08031112222', creditState: 'NONE' }),
      'store_alerts/boss': { at: 1 }, 'store_device_tokens/y': { uid: 'boss', token: 'b'.repeat(30), lang: 'en' } }, { push: () => 'ok' });
    // SHOP FIRST, THEN THE APP: Hauwa opens the app and gives her number
    const mine = (body) => b.call('PUT /api/store/me', 'hauwa', Object.assign({ name: 'Hauwa Ali', shopName: 'Hauwa Fabrics', phone: '0809 999 0000' }, body));
    const asked = await mine({});
    assert.strictEqual(asked.status, 409);
    assert.match(asked.body.message, /The shop has been told/);
    const h = b.db._store.get('store_buyers/hauwa');
    assert.deepStrictEqual([h.name, h.phone, h.joinAsk.shopUid], ['Hauwa Ali', undefined, S], 'her details kept, the number not given to the account');
    assert.strictEqual((await b.call('GET /api/store/me', 'hauwa')).body.joinAsked, true, 'the app says she is waiting for the shop');
    await mine({});
    assert.strictEqual(b.calls.pushes.filter((p) => p.kind === 'JOIN_ASKED').length, 1, 'the shop told once, not at every try');
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { joinAsk: '1' } })).body.buyers.map((x) => [x.uid, x.joinAsk.shopUid]), [['hauwa', S]]);
    // the shop joins them: her receipts from her shop days come along, and the ask is done with
    assert.strictEqual((await b.call('POST /api/admin/store/buyers/:uid/join', 'boss', { shopUid: S, limitKobo: 5000000, termDays: 7, confirm: true }, { params: { uid: 'hauwa' } })).status, 200);
    assert.deepStrictEqual((await b.call('GET /api/store/debt-receipts', 'hauwa')).body.receipts.map((r) => r.number), ['RCT-1']);
    assert.strictEqual((await b.call('GET /api/store/debt-receipts/:id', 'hauwa', {}, { params: { id: 'STO-DEBT-00000000000000A1' } })).status, 200);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { joinAsk: '1' } })).body.buyers, []);
    assert.strictEqual((await b.call('GET /api/store/me', 'hauwa')).body.joinAsked, false);
    // found by the old number or by the account code on her old statement: her app account, not the closed record
    for (const q of ['08099990000', 'C0DE-1234', 'c0de1234']) assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { q } })).body.buyers.map((x) => x.uid), ['hauwa'], q);
    // an ask that was not the same person: put aside
    const n = build({ [`store_buyers/${S}`]: { offline: true, name: 'Hauwa Ali', phone: '08099990000', creditState: 'APPROVED' }, 'store_shop_phones/08099990000': { uid: S, at: 1 } });
    await n.call('PUT /api/store/me', 'other', { name: 'Other Person', shopName: 'Other Shop', phone: '08099990000' });
    assert.strictEqual((await n.call('POST /api/admin/store/buyers/:uid/join-ask', 'boss', { dismiss: true }, { params: { uid: 'other' } })).status, 200);
    assert.deepStrictEqual([(await n.call('GET /api/admin/store/buyers', 'boss', {}, { query: { joinAsk: '1' } })).body.buyers, n.db._store.get('store_buyers/other').joinAskDismissed.shopUid], [[], S]);
    // THE APP FIRST, THEN THE SHOP: Musa comes to the counter and pays; the cashier types his number but does not find him first
    const sale = (extra) => b.call('POST /api/admin/store/counter-sale', 'boss', Object.assign({ items: [{ productId: 'p1', qty: 1 }], method: 'CASH', customerName: 'Musa', customerPhone: '0803 111 2222', key: 'a'.repeat(15) + String(Object.keys(extra || {}).length) }, extra));
    const which = await sale();
    assert.deepStrictEqual([which.status, which.body.customer.uid], [409, 'musa'], 'asked, not guessed');
    const onHis = await sale({ buyerId: 'musa' });
    assert.strictEqual(b.order(onHis.body.orderId).buyerId, 'musa', 'on his account: he sees it in the app');
    const walk = await sale({ walkIn: true, key: 'b'.repeat(16) });
    assert.strictEqual(b.order(walk.body.orderId).buyerId, '', 'or, said so, a walk-in sale');
    // ...nor is he made again as a shop customer under another number: someone by that name is shown first
    const make = (extra) => b.call('POST /api/admin/store/shop-customers', 'boss', Object.assign({ name: 'Musa Garba', shopName: 'Garba Textiles', phone: '08077776666', limitKobo: 100000, termDays: 7, key: 'c'.repeat(16) }, extra));
    const alike = await make({});
    assert.deepStrictEqual([alike.status, alike.body.alike.map((x) => x.uid)], [409, ['musa']]);
    assert.strictEqual((await make({ confirmNew: true })).status, 200, 'someone else, said so: made');
  });

  it('STORE-100: the whole life of one person - a name like a shop customer\'s is put to the company; walk-in sales with their number put on their account by hand; and when the account is deleted, the joined shop record forgets them too', async () => {
    const S = 'SHOP-D00D0000000000000000';
    const b = build({ [`store_buyers/${S}`]: { offline: true, name: 'Hauwa Ali', shopName: 'Hauwa Fabrics', phone: '08099990000', otherPhones: ['08099990001'], address: 'Shop 4', creditState: 'APPROVED', owedKobo: 0 },
      'store_shop_phones/08099990000': { uid: S, at: 1 }, 'store_shop_phones/08099990001': { uid: S, at: 1 },
      'store_buyers/musa': trader({ name: 'Musa Garba', phone: '08031112222' }),
      'store_orders/STO-CAAAA': { channel: 'COUNTER', buyerId: '', buyerName: 'Musa', buyerPhone: '+2348031112222', totalKobo: 5000, createdAt: 10, status: 'DELIVERED' },
      'store_payments/HAND-STO-CAAAA-k': { orderId: 'STO-CAAAA', buyerId: '', amountKobo: 5000 },
      'store_orders/STO-CBBBB': { channel: 'COUNTER', buyerId: '', buyerName: 'Other', buyerPhone: '08055550000', totalKobo: 3000, createdAt: 11, status: 'DELIVERED' },
      'store_orders/STO-CCCCC': { channel: 'COUNTER', buyerId: 'someone', buyerPhone: '08031112222', totalKobo: 1000, createdAt: 12, status: 'DELIVERED' } });
    // A NAME LIKE A SHOP CUSTOMER'S, under another number: put to the company (no push), put aside once and not again
    const save = () => b.call('PUT /api/store/me', 'hauwa2', { name: 'Hauwa Ali', shopName: 'Hauwa Fabrics', phone: '08122223333' });
    assert.strictEqual((await save()).status, 200);
    assert.deepStrictEqual(b.db._store.get('store_buyers/hauwa2').maybeSame.shopUids, [S]);
    const list = async () => (await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { joinAsk: '1' } })).body.buyers.map((x) => x.uid);
    assert.deepStrictEqual(await list(), ['hauwa2']);
    await b.call('POST /api/admin/store/buyers/:uid/join-ask', 'boss', { dismiss: true }, { params: { uid: 'hauwa2' } });
    await save();
    assert.deepStrictEqual([await list(), b.db._store.get('store_buyers/hauwa2').notSameAs], [[], [S]], 'not put again');
    // WALK-IN SALES WITH HIS NUMBER: listed, and put on his account - only his, only walk-ins
    const found = (await b.call('GET /api/admin/store/buyers/:uid/walk-ins', 'boss', {}, { params: { uid: 'musa' } })).body.sales.map((x) => x.id);
    assert.deepStrictEqual(found, ['STO-CAAAA']);
    assert.strictEqual((await b.call('POST /api/admin/store/buyers/:uid/walk-ins', 'boss', { orderIds: ['STO-CBBBB', 'STO-CCCCC'] }, { params: { uid: 'musa' } })).status, 400, 'not another\'s number, not someone\'s sale');
    assert.strictEqual((await b.call('POST /api/admin/store/buyers/:uid/walk-ins', 'boss', { orderIds: ['STO-CAAAA'] }, { params: { uid: 'musa' } })).body.moved, 1);
    assert.deepStrictEqual([b.order('STO-CAAAA').buyerId, b.db._store.get('store_payments/HAND-STO-CAAAA-k').buyerId, b.order('STO-CAAAA').buyerName], ['musa', 'musa', 'Musa'], 'his now; the paper keeps the name written then');
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers/:uid/walk-ins', 'boss', {}, { params: { uid: 'musa' } })).body.sales, []);
    // JOINED, THEN THE ACCOUNT DELETED: the closed shop record keeps nothing of who they were; their numbers are let go
    assert.strictEqual((await b.call('POST /api/admin/store/buyers/:uid/join', 'boss', { shopUid: S, limitKobo: 100000, termDays: 7, confirm: true }, { params: { uid: 'hauwa2' } })).status, 200);
    assert.strictEqual(await b.store.accountBlock('hauwa2'), ''); await b.store.accountErase('hauwa2'); await b.store.accountGone('hauwa2');
    const closed = b.db._store.get(`store_buyers/${S}`);
    assert.deepStrictEqual([closed.name, closed.shopName, closed.phone, closed.otherPhones, closed.address, closed.erased, closed.joinedTo], ['', '', '', [], '', true, 'hauwa2']);
    assert.deepStrictEqual([b.db._store.has('store_shop_phones/08099990000'), b.db._store.has('store_shop_phones/08099990001')], [false, false]);
  });

  it('STORE-102: "download my data" - everything the shop keeps about one person, as one file: theirs only, nothing of the company\'s own, no secrets; and the owner can give it to a customer who has no app', async () => {
    const b = build({
      'store_buyers/amina': trader({ name: 'Amina Bello', email: 'amina@example.com', creditTermsVersion: 'abc123abc123', creditTermsAt: 7, creditNote: 'internal: checked her twice', creditDecidedBy: 'boss' }),
      'store_credit_terms/abc123abc123': { text: 'Pay within 14 days.' },
      'store_orders/STO-A1': { buyerId: 'amina', status: 'DELIVERED', items: [], totalKobo: 5000, createdAt: 5, soldByUid: 'cashier1' },
      'store_orders/STO-B1': { buyerId: 'bello', status: 'DELIVERED', items: [], totalKobo: 9000, createdAt: 6 },
      'store_payments/P1': { orderId: 'STO-A1', buyerId: 'amina', amountKobo: 5000, method: 'CASH', by: 'ADMIN', byUid: 'cashier1', at: 5 },
      'store_debt_receipts/STO-DEBT-0000000000000001': { buyerId: 'amina', no: 'RCT-9', at: 8, amountKobo: 2000, afterKobo: 0 },
      'store_returns/RET-1': { orderId: 'STO-A1', buyerId: 'amina', status: 'REQUESTED', reason: 'Torn', createdAt: 9 },
      'store_tickets/TKT-000001': { buyerId: 'amina', number: 'TKT-000001', subject: 'Late', status: 'OPEN', createdAt: 10, assignedName: 'Staff Sani' },
      'store_ticket_messages/TKT-000001-0': { ticketId: 'TKT-000001', buyerId: 'amina', from: 'BUYER', text: 'Where is it?', at: 10 },
      'store_ticket_messages/TKT-000001-1': { ticketId: 'TKT-000001', buyerId: 'amina', from: 'STAFF', byName: 'Staff Sani', text: 'On its way', at: 11 },
      'store_notices/N1': { uid: 'amina', kind: 'ORDER_SHIPPED', en: 'Your order is on its way', at: 12 },
      'store_stock_waits/p9__amina': { uid: 'amina', productId: 'p9', at: 13 }, 'store_saved/amina': { ids: ['p1', 'p2'] },
      'store_device_tokens/t1': { uid: 'amina', token: 'secret-token-'.repeat(3), lang: 'en' } });
    const r = await b.call('GET /api/store/my-data', 'amina');
    assert.strictEqual(r.status, 200);
    const d = r.body;
    assert.deepStrictEqual([d.account.name, d.account.phone, d.account.email, d.creditTermsAccepted.text], ['Amina Bello', '08031234567', 'amina@example.com', 'Pay within 14 days.']);
    assert.deepStrictEqual([d.orders.map((o) => o.id), d.payments.map((p) => p.id), d.debtPaymentReceipts.map((x) => x.no), d.returns.map((x) => x.id)], [['STO-A1'], ['P1'], ['RCT-9'], ['RET-1']], 'theirs only');
    assert.deepStrictEqual(d.complaints[0].messages, [{ from: 'YOU', text: 'Where is it?', at: 10 }, { from: 'SHOP', text: 'On its way', at: 11 }]);
    assert.deepStrictEqual([d.savedForLater, d.askedToBeToldWhenBack, d.noticesSent.map((n) => n.text)], [['p1', 'p2'], ['p9'], ['Your order is on its way']]);
    const text = JSON.stringify(d);
    for (const hidden of ['secret-token', 'internal: checked', 'Staff Sani', 'cashier1', 'bello', 'creditDecidedBy']) assert.ok(!text.includes(hidden), `nothing of the company's own or of others: ${hidden}`);
    // one who has bought nothing gets an empty file, not an error
    assert.deepStrictEqual((await b.call('GET /api/store/my-data', 'nobody')).body.orders, []);
    // the owner gives it to a customer who has no app; not other staff
    assert.strictEqual((await b.call('GET /api/admin/store/buyers/:uid/data', 'u_m', {}, { params: { uid: 'amina' }, role: 'MANAGER' })).status, 403);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers/:uid/data', 'boss', {}, { params: { uid: 'amina' } })).body.orders.map((o) => o.id), ['STO-A1']);
  });

  it('STORE-101: a person\'s data everywhere - an address in one clean line, a number kept in one form on orders, the email kept fresh, a stale ask not shown, and a customer of the shop forgotten at their asking', async () => {
    const b = build({ 'store_products/p1': product({ stock: 50 }), 'store_buyers/amina': trader({ name: 'Amina Bello', email: 'old@example.com' }) }, { paystack: () => ({ ok: true, json: { data: { authorization_url: 'https://pay', access_code: 'x' } } }) });
    // the address goes on papers and to the courier: one clean line
    const r = await b.call('POST /api/store/checkout', 'amina', { items: [{ productId: 'p1', qty: 1 }], delivery: { method: 'COMPANY', state: 'Kano', city: 'Kano\n', address: '5 Ibrahim\r\n\u202eTaiwo  Road\u200b' }, name: 'Amina Bello', phone: '+234 0803 123 4567' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const o = b.order(r.body.orderId);
    assert.deepStrictEqual([o.delivery.address, o.delivery.city, o.buyerPhone], ['5 Ibrahim Taiwo Road', 'Kano', '08031234567'], 'and the number in the one form every search uses');
    // the email the company finds them by is the account's as it is now
    assert.strictEqual(b.db._store.get('store_buyers/amina').email, 'amina@example.com');
    b.db._store.get('store_buyers/amina').email = 'older@example.com';
    await b.call('GET /api/store/me', 'amina');
    assert.strictEqual(b.db._store.get('store_buyers/amina').email, 'amina@example.com');
    // a walk-in sale with a number: kept in the same one form
    const w = await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 1 }], method: 'CASH', customerName: 'Walk In', customerPhone: '234 0805 000 1111', walkIn: true, key: 'd'.repeat(16) });
    assert.strictEqual(b.order(w.body.orderId).buyerPhone, '08050001111');
    // AN ASK ABOUT A SHOP RECORD JOINED TO SOMEONE ELSE since: nothing left to join, not shown
    const S = 'SHOP-E0000000000000000000';
    const c = build({ [`store_buyers/${S}`]: { offline: true, name: 'Zainab Umar', phone: '08066660000', creditState: 'APPROVED', owedKobo: 0 }, 'store_shop_phones/08066660000': { uid: S, at: 1 }, 'store_buyers/first': trader({ phone: '08011110000', creditState: 'NONE' }) });
    await c.call('PUT /api/store/me', 'asker', { name: 'Zainab Umar', shopName: 'Zainab Wears', phone: '08066660000' });
    await c.call('POST /api/admin/store/buyers/:uid/join', 'boss', { shopUid: S, limitKobo: 100000, termDays: 7, confirm: true }, { params: { uid: 'first' } });
    assert.deepStrictEqual((await c.call('GET /api/admin/store/buyers', 'boss', {}, { query: { joinAsk: '1' } })).body.buyers.map((x) => x.uid), []);
    // FORGOTTEN AT THEIR ASKING: the owner only, only when nothing is owed; who they were goes, the record stays for the books
    const F = 'SHOP-F0000000000000000000';
    const d = build({ [`store_buyers/${F}`]: { offline: true, name: 'Kabiru Sani', shopName: 'Kabiru Stores', phone: '08077770000', otherPhones: ['08077770001'], address: 'Shop 9', creditState: 'APPROVED', owedKobo: 50000 },
      'store_shop_phones/08077770000': { uid: F, at: 1 }, 'store_shop_phones/08077770001': { uid: F, at: 1 }, 'store_products/p1': product({ stock: 5 }) });
    const forget = (role) => d.call('POST /api/admin/store/shop-customers/:uid/forget', role === 'MANAGER' ? 'u_m' : 'boss', { confirm: true }, Object.assign({ params: { uid: F } }, role ? { role } : {}));
    assert.strictEqual((await forget('MANAGER')).status, 403, 'the owner\'s to do');
    assert.match((await forget()).body.message, /still owes/);
    d.db._store.get(`store_buyers/${F}`).owedKobo = 0;
    assert.strictEqual((await forget()).status, 200);
    const x = d.db._store.get(`store_buyers/${F}`);
    assert.deepStrictEqual([x.name, x.shopName, x.phone, x.otherPhones, x.address, x.creditState, x.erased], ['', '', '', [], '', 'NONE', true]);
    assert.deepStrictEqual([d.db._store.has('store_shop_phones/08077770000'), d.db._store.has('store_shop_phones/08077770001')], [false, false]);
    assert.deepStrictEqual((await d.call('GET /api/admin/store/buyers', 'boss', {}, { query: { q: 'kabiru' } })).body.buyers, [], 'not found by the name any more');
    assert.strictEqual((await d.call('POST /api/admin/store/shop-customers/:uid', 'boss', { name: 'Kabiru Sani', phone: '08077770000' }, { params: { uid: F } })).status, 400, 'nor filled in again');
    assert.match((await d.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 1 }], method: 'CASH', buyerId: F, key: 'e'.repeat(16) })).body.message, /forgotten/);
    assert.strictEqual((await d.call('POST /api/admin/store/shop-customers', 'boss', { name: 'Kabiru Sani', phone: '08077770000', limitKobo: 100000, termDays: 7, key: 'f'.repeat(16) })).status, 200, 'his number free for a new record if he comes back');
  });

  it('STORE-103: people of other countries - their number kept as +code, found by it however written, held for one person, and known at the counter like any other', async () => {
    const S = 'SHOP-AB00000000000000000A';
    const b = build({ 'store_products/p1': product({ stock: 50 }) }, { paystack: () => ({ ok: true, json: { data: { authorization_url: 'https://pay', access_code: 'x' } } }) });
    // a trader in London gives her number with its code
    const r = await b.call('PUT /api/store/me', 'fatima', { name: 'Fatima Sani', shopName: 'Fatima Imports', phone: '+44 7700 900123' });
    assert.deepStrictEqual([r.status, r.body.profile.phone], [200, '+447700900123']);
    assert.strictEqual((await b.call('PUT /api/store/me', 'fatima', { name: 'Fatima Sani', shopName: 'Fatima Imports', phone: '7700 900123' })).status, 400, 'without its code: refused, not taken for a Nigerian number');
    // found by it, written with + or 00
    for (const q of ['+44 7700 900123', '0044 7700 900123']) assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { q } })).body.buyers.map((x) => x.uid), ['fatima'], q);
    // a customer of the shop from Niger: the number held for her, as any
    const made = await b.call('POST /api/admin/store/shop-customers', 'boss', { name: 'Aisha Moussa', phone: '+227 90 12 34 56', otherPhones: '0803 111 2222', limitKobo: 100000, termDays: 7, key: 'a'.repeat(16) });
    assert.strictEqual(made.status, 200, JSON.stringify(made.body));
    assert.deepStrictEqual([made.body.customer.profile.phone, b.db._store.get('store_shop_phones/+22790123456').uid], ['+22790123456', made.body.customer.uid]);
    assert.strictEqual((await b.call('POST /api/admin/store/shop-customers', 'boss', { name: 'Someone Else', phone: '00227 90123456', limitKobo: 100000, termDays: 7, key: 'b'.repeat(16) })).status, 409, 'the same number, written another way: held');
    // she opens the app with it: asked to be joined, as anyone
    assert.match((await b.call('PUT /api/store/me', 'aisha', { name: 'Aisha Moussa', shopName: 'Aisha Shop', phone: '+22790123456' })).body.message, /The shop has been told/);
    // at the counter, a number the shop knows - even one of another country
    const sale = await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 1 }], method: 'CASH', customerPhone: '+44 7700 900123', key: 'c'.repeat(16) });
    assert.deepStrictEqual([sale.status, sale.body.customer && sale.body.customer.uid], [409, 'fatima']);
    // checkout: her number on the order in its one form
    const o = await b.call('POST /api/store/checkout', 'fatima', { items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, name: 'Fatima Sani', phone: '0044 7700 900123' });
    assert.strictEqual(b.order(o.body.orderId).buyerPhone, '+447700900123');
  });

  it('STORE-107: what is sent is checked before anything is done with it - a field named "toString" breaks nothing, an object where text is asked is no text, and no amount is past what a computer holds exactly (the audit of 22 Dec 2026)', async () => {
    const b = build({ 'store_products/p1': product({ stock: 5 }) });
    const odd = { toString: 'x', valueOf: 'y' };   // (JSON can carry such a field; an address too: ?q[toString]=x)
    const order = (extra) => b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP }, BUYER, extra));
    assert.ok((await b.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p1', qty: 1 }], delivery: odd })).status < 500);
    assert.strictEqual((await b.call('GET /api/store/products', 'amina', {}, { query: { q: odd, category: ['Phones', 'x'], sort: odd } })).status, 200);
    assert.strictEqual((await b.call('GET /api/admin/store/buyers/:uid/receive-preview', 'boss', {}, { params: { uid: 'amina' }, query: { amountKobo: odd } })).status < 500, true, 'it used to throw where nothing caught it: no answer at all');
    for (const name of [odd, { a: 1 }, true, ['Amina', 'Bello']]) assert.deepStrictEqual([(await order({ name })).status, (await order({ name })).body.message], [400, 'Write your name'], JSON.stringify(name));
    assert.strictEqual((await order({ delivery: { method: 'PICKUP', address: { a: 1 } } })).status, 200);
    assert.ok(!JSON.stringify([...b.db._store.values()]).includes('[object Object]'), 'nothing kept as "[object Object]"');
    // the company's page: a product's stock past what a product may hold, a code's limits past exact, a day that is no day
    const saveP = (extra) => b.call('PUT /api/admin/store/products/:id', 'boss', Object.assign({ title: 'Phone', priceKobo: 5000000, stock: 4, category: 'Phones' }, extra), { params: { id: 'p1' } });
    const was = b.stock('p1');
    assert.deepStrictEqual([(await saveP({ stockDelta: 1e21 })).status, b.stock('p1')], [400, was]);
    assert.deepStrictEqual([(await saveP({ stockDelta: 1000000 })).status, b.stock('p1')], [400, was], 'no more than a million in stock');
    assert.deepStrictEqual([(await saveP({ stockDelta: 3 })).status, b.stock('p1')], [200, was + 3]);
    assert.strictEqual((await saveP({ title: { a: 1 } })).status, 400);
    const coupon = (extra) => b.call('POST /api/admin/store/coupons', 'boss', Object.assign({ code: 'JAN10', kind: 'PERCENT', value: 10 }, extra));
    for (const bad of [{ minSubtotalKobo: 1e21 }, { maxDiscountKobo: 1e21 }, { maxUses: 1e21 }, { startsOn: '2026-13-45' }, { endsOn: '2026-02-30x' }])
      assert.strictEqual((await coupon(bad)).status, 400, JSON.stringify(bad));
    assert.strictEqual((await coupon({ startsOn: '2026-02-31' })).status, 400, 'a day that is no day');
    assert.strictEqual((await coupon({ note: { a: 1 }, startsOn: '2026-01-01', endsOn: '2026-01-31' })).status, 200);
    assert.strictEqual(b.db._store.get('store_coupons/JAN10').note, '', 'an object for a note is no note');
    assert.strictEqual((await b.call('POST /api/admin/store/till/close', 'boss', { day: '2025-12-06', counted: { CASH: 1e21 } })).status, 400);
    for (const day of ['2025-02-31', '2025-13-45']) assert.deepStrictEqual([(await b.call('POST /api/admin/store/till/close', 'boss', { day, counted: { CASH: 0 } })).body.message], ['Choose the day to close'], day);
    assert.ok(![...b.db._store.keys()].some((k) => k.startsWith('store_tills/')), 'no till closed for a day that is no day');
    // the company's page reads an amount as people write it ("₦1,500", "N1500", "1 500"), and nothing that is none
    const page = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'store-admin.html'), 'utf8');
    const toKobo = new Function(page.split('\n').find((l) => l.startsWith('const toKobo=')) + '; return toKobo;')();
    assert.deepStrictEqual(['1,500', '₦1,500', 'N1500', '1 500', '12.5', '0.29', 'abc', '', ' ', 'N', '1.2.3'].map(toKobo), [150000, 150000, 150000, 150000, 1250, 29, NaN, NaN, NaN, NaN, NaN]);
  });

  it('STORE-106: the country the buyer lives in - the one chosen at sign-up, or their number\'s, or Nigeria - is told to the app (which starts delivery there)', async () => {
    const b = build({ 'users/gb1/private/profile': { phone: '+447700900123', country: 'GB' }, 'users/old1/private/profile': { phone: '+33612345678' }, 'users/ng1/private/profile': { phone: '08031234567', country: 'GH' } });
    const country = async (uid) => (await b.call('GET /api/store/me', uid)).body.country;
    assert.deepStrictEqual([await country('gb1'), await country('old1'), await country('ng1'), await country('nobody')], ['GB', 'FR', 'GH', 'NG']);
    // changed with the shop's details: kept with the account's own (one country for the person); one not on the list refused,
    // and nothing of the rest saved then; an app from before sends none, and it is left as it is
    const save = (uid, extra) => b.call('PUT /api/store/me', uid, Object.assign({ name: 'Grace Okafor', shopName: 'Grace Wholesale', market: 'Peckham', state: '', phone: '+44 7400 123456' }, extra));
    assert.strictEqual((await save('gb1', { country: 'IE' })).status, 200);
    assert.deepStrictEqual([b.db._store.get('users/gb1/private/profile').country, await country('gb1'), b.db._store.get('users/gb1/private/profile').phone], ['IE', 'IE', '+447700900123'], 'the number given at sign-up is not touched');
    const bad = await save('gb1', { country: 'ZZ', shopName: 'Another Name' });
    assert.deepStrictEqual([bad.status, bad.body.message, b.db._store.get('store_buyers/gb1').shopName], [400, 'Please choose your country.', 'Grace Wholesale']);
    assert.strictEqual((await b.call('PUT /api/store/me', 'gb1', { name: 'Grace Okafor', shopName: 'Grace Wholesale', phone: '+44 7400 123456', country: 'ZZ' }, { lang: 'fr' })).body.message, 'Choisissez votre pays.', 'said in the app\'s language');
    assert.strictEqual((await save('gb1', {})).status, 200);
    assert.strictEqual(await country('gb1'), 'IE', 'an app from before leaves it');
    // ...and it is in "download my data"
    const mine = (await b.call('GET /api/store/my-data', 'gb1')).body.account;
    assert.deepStrictEqual([mine.country, mine.countryName], ['IE', 'Ireland']);
  });

  it('STORE-104: delivery outside Nigeria - only the countries the company chose, each with its fee and time; a buyer abroad orders, pays the fee, and the papers say the country', async () => {
    const b = build({ 'store_products/p1': product({ stock: 50, weightKg: 2 }), 'store_buyers/fatima': trader({ name: 'Fatima Sani', phone: '+447700900123' }) }, { paystack: () => ({ ok: true, json: { data: { authorization_url: 'https://pay', access_code: 'x' } } }) });
    // the owner chooses: Niger and the UK; Nigeria itself, a made-up code and a second Niger are left out
    const put = await b.call('PUT /api/admin/store/settings', 'boss', { settings: { abroad: { enabled: true, note: 'By DHL', includedKg: 1, perKgKobo: 200000, countries: [
      { code: 'ne', feeKobo: 1500000, days: '5-7 days' }, { code: 'GB', feeKobo: 4500000, days: '7-10 days' }, { code: 'NG', feeKobo: 1 }, { code: 'ZZ', feeKobo: 1 }, { code: 'NE', feeKobo: 9 }] } } });
    assert.strictEqual(put.status, 200, JSON.stringify(put.body));
    const admin = (await b.call('GET /api/admin/store/settings', 'boss')).body;
    assert.deepStrictEqual([admin.settings.abroad.countries.map((c) => c.code), admin.countries.NE, admin.countries.GB], [['NE', 'GB'], 'Niger', 'United Kingdom']);
    const config = (await b.call('GET /api/store/config', 'fatima')).body;
    assert.ok(config.methods.includes('ABROAD'));
    assert.deepStrictEqual(config.abroad.countries, [{ code: 'NE', name: 'Niger', feeKobo: 1500000, days: '5-7 days' }, { code: 'GB', name: 'United Kingdom', feeKobo: 4500000, days: '7-10 days' }]);
    // ordering to London: the fee, and 2 kilos more than the 1 included at ₦2,000 each (the product weighs 2 kg, two of them: 4 kg)
    const to = (country, extra) => b.call('POST /api/store/checkout', 'fatima', Object.assign({ items: [{ productId: 'p1', qty: 2 }], delivery: { method: 'ABROAD', country, state: 'Greater London', city: 'London', address: '10 Baker Street' }, name: 'Fatima Sani', phone: '+44 7700 900123' }, extra));
    const r = await to('gb');
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const o = b.order(r.body.orderId);
    assert.deepStrictEqual([o.deliveryKobo, o.delivery.country, o.delivery.countryName, o.delivery.city], [4500000 + 3 * 200000, 'GB', 'United Kingdom', 'London']);
    Object.assign(o, { status: 'PAID', paidAt: b.now(), paidKobo: o.totalKobo });
    const inv = await b.call('GET /api/store/orders/:id/invoice', 'fatima', {}, { params: { id: r.body.orderId } });
    assert.match(inv.body.invoice.buyer.address, /London, Greater London, United Kingdom$/, JSON.stringify(inv.body));
    // a country not chosen, or none: refused, in the buyer's words
    assert.match((await to('FR')).body.message, /do not deliver to that country/);
    assert.match((await to('')).body.message, /Choose the country/);
    // switched off: not offered at all
    await b.call('PUT /api/admin/store/settings', 'boss', { settings: { abroad: { enabled: false, countries: [{ code: 'NE', feeKobo: 1 }] } } });
    assert.ok(!(await b.call('GET /api/store/config', 'fatima')).body.methods.includes('ABROAD'));
    assert.strictEqual((await to('NE')).status, 400);
  });

  it('STORE-105: the app\'s other four languages - a refusal, a notice on the phone and in the app, the page after paying and why an account cannot go yet, each in French, Arabic, Yoruba or Igbo', async () => {
    const b = build({ 'store_products/p1': product({ stock: 1 }) }, { push: () => 'ok' });
    // a refusal, plain and with something in it
    const named = async (lang) => (await b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP }, BUYER, { name: '' }), { lang })).body.message;
    assert.deepStrictEqual([await named('fr'), await named('ar'), await named('yo'), await named('ig'), await named('de')], ['Écrivez votre nom', 'اكتب اسمك', 'Kọ orúkọ rẹ', 'Dee aha gị', 'Write your name']);
    const q = await b.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p1', qty: 3 }], delivery: PICKUP }, { lang: 'ig' });
    assert.deepStrictEqual(q.body.problems, ['Naanị 1 nke "Phone" fọdụrụ.'], 'what was caught is put back');
    assert.strictEqual(q.body.quote ? q.body.quote.totalKobo : q.body.totalKobo, (await b.call('POST /api/store/quote', 'amina', { items: [{ productId: 'p1', qty: 3 }], delivery: PICKUP })).body.totalKobo, 'the figures are untouched');
    // a phone registered in Yoruba is written to in Yoruba; the app is shown each notice in the language it asks in
    assert.strictEqual((await b.call('POST /api/store/device', 'amina', { token: 'phone-token-of-amina-0000009', lang: 'yo' })).status, 200);
    assert.strictEqual([...b.db._store.values()].find((d) => d.token === 'phone-token-of-amina-0000009').lang, 'yo');
    b.db._store.set('store_products/p1', product({ stock: 5 }));
    const id = await checkout(b, [{ productId: 'p1', qty: 1 }]);
    await b.store.onPaid(paid(id, 5000000));
    assert.deepStrictEqual(b.calls.pushes.filter((p) => p.kind === 'PAID').map((p) => p.title), ['A ti gba owó rẹ']);
    const shown = async (lang) => (await b.call('GET /api/store/notices', 'amina', {}, { lang })).body.notices.find((n) => n.kind === 'PAID').title;
    assert.deepStrictEqual([await shown('fr'), await shown('ar'), await shown('yo'), await shown('ig'), await shown('ha'), await shown(undefined)], ['Paiement reçu', 'تم استلام الدفعة', 'A ti gba owó rẹ', 'Anatala ego', 'An karɓi biyanka', 'Payment received']);
    const kept = [...b.db._store.entries()].find(([k, d]) => k.startsWith('store_notices/') && d.kind === 'PAID');
    b.db._store.set(kept[0], { uid: 'amina', kind: 'PAID', orderId: id, en: { title: 'Payment received', body: 'x' }, ha: { title: 'An karɓi biyanka', body: 'x' }, read: false, at: 1 });
    assert.strictEqual(await shown('ar'), 'Payment received', 'one kept before has only English and Hausa: English');
    // the page a payment comes back to, and the address Paystack is given for it
    const page = b.store._.paidPage;
    assert.match(page({ app: 'store', lang: 'ar', reference: 'STO-MIZ3K9QA-0A1B2C3D4E' }), /<html lang="ar" dir="rtl">[\s\S]*ارجع إلى Salog Store[\s\S]*>افتح Salog Store<\/a>/);
    assert.match(page({ app: 'salog', lang: 'fr' }), /<html lang="fr">[\s\S]*Retourner à Salog</);
    assert.match(page({ app: 'store', lang: 'de' }), /<html lang="en">[\s\S]*Go back to Salog Store/);
    // why the account cannot be deleted yet, said in the app's language (POST /api/account/delete asks the shop)
    const owing = build({ 'store_buyers/amina': trader({ owedKobo: 700000 }) }, { settings: CREDIT_ON });
    assert.deepStrictEqual([await owing.store.accountBlock('amina', 'yo'), await owing.store.accountBlock('amina', 'fr')], ['O ṣì jẹ ₦7,000 lórí Salog Store. Kọ́kọ́ san gbogbo rẹ̀, lẹ́yìn náà pa àkáǹtì rẹ rẹ́.', 'Vous devez encore ₦7,000 sur Salog Store. Payez d\'abord la totalité, puis supprimez votre compte.']);
    assert.strictEqual(await build({}).store.accountBlock('amina', 'ar'), '', 'nothing in the way: nothing said');
  });

  it('STORE-90: "tell me when it is back" - asked, told once by the sweep when it can be bought, then forgotten; the company counts the askers', async () => {
    const b = build({ 'store_products/p1': product({ stock: 0, minQty: 1 }), 'store_products/off': product({ stock: 0, active: false }), 'store_buyers/amina': trader(), 'store_buyers/bello': trader() }, { push: () => 'ok' });
    const ask = (uid, id, on) => b.call('POST /api/store/products/:id/wait', uid, on === undefined ? {} : { on }, { params: { id } });
    assert.deepStrictEqual([(await ask('amina', 'p1')).body.waiting, (await ask('bello', 'p1')).body.waiting], [true, true]);
    assert.strictEqual((await ask('amina', 'off')).status, 404, 'not for a product taken off sale');
    assert.strictEqual((await b.call('GET /api/store/products/:id', 'amina', {}, { params: { id: 'p1' } })).body.waiting, true);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/stock-waits', 'boss')).body.counts, { p1: 2 });
    assert.strictEqual((await ask('bello', 'p1', false)).body.waiting, false, 'let go of');
    await b.store.sweep();
    assert.strictEqual([...b.db._store.keys()].filter((k) => k.startsWith('store_notices/')).length, 0, 'nothing said while it is still sold out');
    b.db._store.get('store_products/p1').stock = 30; b.tick(60000);
    await b.store.sweep();
    const told = [...b.db._store.entries()].filter(([k, v]) => k.startsWith('store_notices/') && v.kind === 'BACK_IN_STOCK');
    assert.deepStrictEqual(told.map(([, v]) => [v.uid, v.ref]), [['amina', 'p1']], 'the one still asking, once, with the product to open');
    assert.strictEqual(b.db._store.has('store_stock_waits/p1__amina'), false, 'and the ask is forgotten');
    b.tick(60000); await b.store.sweep();
    assert.strictEqual([...b.db._store.entries()].filter(([k, v]) => k.startsWith('store_notices/') && v.kind === 'BACK_IN_STOCK').length, 1, 'not told twice');
  });

  it('STORE-91: saved for later - kept in order, newest first, at most once each, only what is on sale shown; and gone with the account', async () => {
    const b = build({ 'store_products/p1': product({ title: 'Rice' }), 'store_products/p2': product({ title: 'Salt' }), 'store_products/off': product({ active: false }), 'store_buyers/amina': trader() });
    const save = (id, on) => b.call('POST /api/store/saved', 'amina', on === undefined ? { productId: id } : { productId: id, on });
    for (const id of ['p1', 'p2', 'p1', 'off']) assert.strictEqual((await save(id)).status, 200);
    assert.deepStrictEqual((await b.call('GET /api/store/saved', 'amina')).body.products.map((p) => p.id), ['p1', 'p2'], 'newest first, once each; one taken off sale not shown');
    assert.strictEqual((await b.call('GET /api/store/products/:id', 'amina', {}, { params: { id: 'p2' } })).body.saved, true);
    await save('p1', false);
    assert.deepStrictEqual((await b.call('GET /api/store/saved', 'amina')).body.products.map((p) => p.id), ['p2']);
    assert.strictEqual((await save('../x')).status, 404);
    await b.call('POST /api/store/products/:id/wait', 'amina', {}, { params: { id: 'p2' } });
    await b.store.accountErase('amina');
    assert.deepStrictEqual([b.db._store.has('store_saved/amina'), b.db._store.has('store_stock_waits/p2__amina')], [false, false]);
  });

  it('STORE-92: running low - the company is told once when a product runs low or out, and again only after it was stocked up', async () => {
    const b = build({ 'store_products/p1': product({ title: 'Rice', stock: 100, minQty: 2 }), 'store_alerts/boss': { at: 1 }, 'store_device_tokens/y': { uid: 'boss', token: 'b'.repeat(30), lang: 'en' } }, { push: () => 'ok' });
    const lows = () => b.calls.pushes.filter((p) => p.kind === 'LOW_STOCK').length;
    await b.store.sweep();
    assert.strictEqual(lows(), 0, 'plenty: nothing said');
    b.db._store.get('store_products/p1').stock = 5; b.tick(60000); await b.store.sweep();
    assert.strictEqual(lows(), 1, 'fewer than three times the least order: said');
    b.db._store.get('store_products/p1').stock = 1; b.tick(60000); await b.store.sweep();
    assert.strictEqual(lows(), 1, 'running out further is not said again');
    b.db._store.get('store_products/p1').stock = 50; b.tick(60000); await b.store.sweep();
    assert.strictEqual(b.db._store.get('store_products/p1').lowToldAt, null, 'stocked up: ready to say it again');
    b.db._store.get('store_products/p1').stock = 3; b.tick(60000); await b.store.sweep();
    assert.strictEqual(lows(), 2);
  });

  it('STORE-93: the credit terms - when the company wrote some, credit is asked for only by accepting that very version, and it is kept', async () => {
    const terms = 'Pay each order by its due date.';
    const b = build({ 'store_buyers/amina': trader({ creditState: 'NONE' }) }, { settings: Object.assign({}, SETTINGS, { credit: { enabled: true, terms } }) });
    const config = (await b.call('GET /api/store/config', 'amina')).body;
    assert.strictEqual(config.creditTerms, terms);
    assert.match(config.creditTermsVersion, /^[0-9a-f]{12}$/);
    const ask = (body) => b.call('POST /api/store/credit/request', 'amina', body);
    assert.match((await ask({ message: 'Please' })).body.message, /credit terms/, 'not without accepting');
    assert.strictEqual((await ask({ termsVersion: 'aaaaaaaaaaaa' })).status, 400, 'nor an older or made-up version');
    assert.strictEqual((await ask({ termsVersion: config.creditTermsVersion })).status, 200);
    const a = b.db._store.get('store_buyers/amina');
    assert.deepStrictEqual([a.creditState, a.creditTermsVersion], ['REQUESTED', config.creditTermsVersion]);
    assert.strictEqual(b.db._store.get(`store_credit_terms/${config.creditTermsVersion}`).text, terms, 'the words accepted are kept');
    // no terms written: asked as before
    const c = build({ 'store_buyers/amina': trader({ creditState: 'NONE' }) }, { settings: Object.assign({}, SETTINGS, { credit: { enabled: true } }) });
    assert.deepStrictEqual([(await c.call('GET /api/store/config', 'amina')).body.creditTermsVersion, (await c.call('POST /api/store/credit/request', 'amina', {})).status], ['', 200]);
  });

  it('STORE-94: paying when collecting - only for collection, only when offered; held, then paid at the counter; the app is told how stock is shown', async () => {
    const offered = Object.assign({}, SETTINGS, { pickup: Object.assign({}, SETTINGS.pickup, { payLater: true, holdHours: 24 }), stockShow: 'FEW' });
    const b = build({ 'store_products/p1': product({ stock: 10 }), 'store_buyers/amina': trader() }, { settings: offered });
    assert.strictEqual((await b.call('GET /api/store/config', 'amina')).body.stockShow, 'FEW');
    assert.deepStrictEqual((await b.call('GET /api/store/config', 'amina')).body.pickup.payLater, true);
    const buy = (body) => b.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, pay: 'AT_PICKUP' }, BUYER, body), { email: 'a@example.com' });
    const r = await buy({});
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual([r.body.payAtPickup, r.body.authorizationUrl], [true, ''], 'no payment page');
    const o = b.order(r.body.orderId);
    assert.deepStrictEqual([o.status, o.payAtPickup, o.payBy - o.createdAt], ['AWAITING_PAYMENT', true, 24 * 3600000]);
    assert.strictEqual(b.stock('p1'), 10, 'goods are not set aside until it is paid');
    assert.strictEqual((await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: r.body.orderId } })).body.order.payAtPickup, true);
    const paidThere = await b.call('POST /api/admin/store/orders/:id/paid-by-hand', 'boss', { amountKobo: o.totalKobo, method: 'CASH', note: 'Paid when collected', key: 'bbbbbbbb' }, { params: { id: r.body.orderId } });
    assert.strictEqual(paidThere.status, 200, JSON.stringify(paidThere.body));
    assert.strictEqual(b.order(r.body.orderId).status, 'PAID');
    assert.strictEqual(b.stock('p1'), 9, 'paid: the goods are taken from stock then');
    // not for delivery; not when the company does not offer it
    assert.match((await buy({ delivery: { method: 'COMPANY', state: 'Kano', address: '1 Road' } })).body.message || '', /collect/);
    const c = build({ 'store_products/p1': product({ stock: 10 }), 'store_buyers/amina': trader() });
    assert.match((await c.call('POST /api/store/checkout', 'amina', Object.assign({ items: [{ productId: 'p1', qty: 1 }], delivery: PICKUP, pay: 'AT_PICKUP' }, BUYER), { email: 'a@example.com' })).body.message, /not offered/);
  });

  it('STORE-89: a chargeback on one payment spread over several orders is marked on every order it paid, and its outcome on each', async () => {
    const b = build({ 'store_orders/STO-A1': { buyerId: 'amina', status: 'DELIVERED', totalKobo: 100000 }, 'store_orders/STO-B2': { buyerId: 'amina', status: 'DELIVERED', totalKobo: 200000 },
      'store_orders/STO-C3': { buyerId: 'amina', status: 'DELIVERED', totalKobo: 300000 },
      'store_payments/STO-DEBT-0123456789ABCDEF': { debt: true, parts: [{ orderId: 'STO-A1', amountKobo: 100000 }, { orderId: 'STO-B2', amountKobo: 50000 }, { orderId: 'STO-A1', amountKobo: 1 }] } });
    const dispute = { id: 9101, refund_amount: 150001, transaction: { reference: 'STO-DEBT-0123456789ABCDEF', amount: 150001 } };
    assert.strictEqual(await b.store.onDisputeEvent('charge.dispute.create', dispute), true);
    assert.deepStrictEqual(['STO-A1', 'STO-B2', 'STO-C3'].map((o) => b.order(o).chargebackOpen === true), [true, true, false], 'every order it paid, and no other');
    const cb = b.db._store.get('store_chargebacks/9101');
    assert.deepStrictEqual([cb.orderId, cb.orderIds], ['STO-A1', ['STO-A1', 'STO-B2']]);
    const listed = (await b.call('GET /api/admin/store/chargebacks', 'boss')).body.chargebacks.find((c) => c.id === '9101');
    assert.deepStrictEqual(listed.orderIds, ['STO-A1', 'STO-B2']);
    const r = await b.call('POST /api/admin/store/chargebacks/:id/outcome', 'boss', { outcome: 'WON', note: 'Paystack decided for us' }, { params: { id: '9101' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual(['STO-A1', 'STO-B2'].map((o) => [b.order(o).chargebackOpen, b.order(o).chargebackOutcome]), [[false, 'WON'], [false, 'WON']]);
    // one recorded before this change (its order alone, no list) still reads, and is decided, as before
    b.db._store.set('store_chargebacks/old1', { orderId: 'STO-C3', reference: 'STO-C3', state: 'OPEN', at: 1, outcome: '' });
    assert.strictEqual((await b.call('POST /api/admin/store/chargebacks/:id/outcome', 'boss', { outcome: 'LOST', note: 'The bank took it' }, { params: { id: 'old1' } })).status, 200);
    assert.strictEqual(b.order('STO-C3').chargebackOutcome, 'LOST');
  });

  it('STORE-77: the sweep keeps its house by age, and reads every debt at most once an hour', async () => {
    const DAY = 86400000, now = 1765000000000, docs = {};
    for (let i = 0; i < 350; i++) docs[`store_notices/A${String(i).padStart(4, '0')}`] = { uid: 'amina', read: true, at: now - DAY };   // young, read
    docs['store_notices/Zold'] = { uid: 'amina', read: true, at: now - 100 * DAY };
    docs['store_notices/Zunread'] = { uid: 'amina', read: false, at: now - 100 * DAY };
    docs['store_checkout_keys/old'] = { uid: 'amina', orderId: 'STO-1', at: now - 8 * DAY };
    docs['store_checkout_keys/new'] = { uid: 'amina', orderId: 'STO-2', at: now - DAY };
    const b = build(docs, { push: () => 'ok' });
    const orig = b.db.collection; let owedReads = 0;
    b.db.collection = (name) => { const q = orig(name); if (name !== 'store_orders') return q; const w = q.where; q.where = (f, op, v) => { if (f === 'creditState') owedReads += 1; return w(f, op, v); }; return q; };
    await b.store.sweep();
    const first = owedReads;
    await b.store.sweep();
    assert.strictEqual(owedReads, first, 'not again within the hour');
    b.tick(3600000); await b.store.sweep();
    assert.ok(owedReads > first, 'again after it');
    b.db.collection = orig;
    assert.deepStrictEqual(['Zold', 'Zunread', 'A0000'].map((k) => b.db._store.has(`store_notices/${k}`)), [false, true, true], 'the old read one goes, however many young ones there are; unread stay');
    assert.deepStrictEqual(['old', 'new'].map((k) => b.db._store.has(`store_checkout_keys/${k}`)), [false, true]);
  });

  it('STORE-78: the number given when the account was made is offered to the shop - filled in, not saved, until the buyer saves it', async () => {
    const b = build({ 'users/amina/private/profile': { phone: '08031234567', bankName: 'GTB' }, 'users/bello/private/profile': { phone: '08051112222' }, 'store_buyers/bello': trader({ phone: '07099990000' }) });
    const me = (await b.call('GET /api/store/me', 'amina')).body;
    assert.strictEqual(me.profile.phone, '08031234567');
    assert.ok(!b.db._store.has('store_buyers/amina'), 'nothing written by reading');
    assert.strictEqual((await b.call('GET /api/store/me', 'bello')).body.profile.phone, '07099990000', 'the shop\'s own number first');
    assert.strictEqual((await b.call('GET /api/store/me', 'nobody')).body.profile.phone, '');
  });

  it('STORE-79: "Pay what I owe" - every order still owed on credit, however old, the one due first at the top; nobody else\'s', async () => {
    const DAY = 86400000, now = 1765000000000, docs = { 'store_buyers/amina': trader() };
    const o = (buyerId, dueIn, more) => Object.assign({ buyerId, status: 'DELIVERED', pay: 'CREDIT', creditState: 'OWED', totalKobo: 1000000, creditDueAt: now + dueIn * DAY, createdAt: now - 300 * DAY, items: [] }, more);
    // sixty newer orders paid at once: the old debt is past the last fifty
    for (let i = 0; i < 60; i++) docs[`store_orders/NEW${String(i).padStart(2, '0')}`] = { buyerId: 'amina', status: 'DELIVERED', pay: 'PAYSTACK', totalKobo: 1000, createdAt: now - i, items: [] };
    Object.assign(docs, { 'store_orders/OLD': o('amina', -40, { creditPaidKobo: 250000 }), 'store_orders/SOON': o('amina', 5), 'store_orders/PAIDUP': o('amina', -1, { creditState: 'SETTLED', creditPaidKobo: 1000000 }), 'store_orders/OTHER': o('bello', -2) });
    const b = build(docs);
    assert.ok(!(await b.call('GET /api/store/orders', 'amina')).body.orders.some((x) => x.id === 'OLD'), 'the list of orders ends before it');
    const r = (await b.call('GET /api/store/owed', 'amina')).body;
    assert.deepStrictEqual([r.orders.map((x) => [x.id, x.creditRemainingKobo]), r.owedKobo], [[['OLD', 750000], ['SOON', 1000000]], 1750000]);
    assert.deepStrictEqual((await b.call('GET /api/store/owed', 'carol')).body, { orders: [], owedKobo: 0, minPartKobo: 0 });
  });

  // three debts of 1,000, 2,000 and 3,000 naira, due in that order (the 3,000 one was taken first, and is due last)
  const DAY = 86400000, T0 = 1765000000000;
  const debt = (kobo, dueIn, over) => Object.assign({ buyerId: 'amina', status: 'DELIVERED', pay: 'CREDIT', creditState: 'OWED', totalKobo: kobo, creditPaidKobo: 0, creditPayments: [], creditDueAt: T0 + dueIn * DAY, createdAt: T0 - 30 * DAY, items: [] }, over);
  const threeDebts = (over) => Object.assign({ 'store_buyers/amina': trader({ owedKobo: 600000 }), 'store_orders/STO-A-000000000A': debt(100000, -2), 'store_orders/STO-A-000000000B': debt(200000, 3),
    'store_orders/STO-A-000000000C': debt(300000, 9, { createdAt: T0 - 60 * DAY }) }, over);

  it('STORE-80: "Pay what I owe" - ONE payment, all or a part; spread when it arrives over what is due first; counted once; the rest given back', async () => {
    const b = build(threeDebts(), { settings: CREDIT_ON, now: T0 });
    const pay = (body, uid = 'amina') => b.call('POST /api/store/owed/pay', uid, body || {});
    const o = (x) => b.order('STO-A-000000000' + x), owed = () => b.db._store.get('store_buyers/amina').owedKobo;
    assert.deepStrictEqual((await b.call('GET /api/store/owed', 'amina')).body.minPartKobo, 100000);
    // what may be asked: a whole amount, at least the shop's least part, never more than all that is owed
    for (const amountKobo of [0, -1, 1.5, 'x', 99999, 600001]) assert.strictEqual((await pay({ amountKobo })).status, 400, String(amountKobo));
    assert.strictEqual((await pay({}, 'musa')).status, 400, 'someone who owes nothing');
    const all = await pay({});
    assert.deepStrictEqual([all.status, /^STO-DEBT-[0-9A-F]{16}$/.test(all.body.reference), b.calls.paystack[0].body.amount, all.body.owedKobo], [200, true, 600000, 600000]);
    assert.deepStrictEqual(b.db._store.get('store_debt_starts/' + all.body.reference).buyerId, 'amina', 'whose it is, written before Paystack is asked');
    assert.deepStrictEqual([o('A').creditPaidKobo, owed()], [0, 600000], 'starting a payment counts nothing');
    // 2,500 naira: the 1,000 (overdue) is cleared, 1,500 goes on the 2,000, the 3,000 is not touched
    const ref = (await pay({ amountKobo: 250000 })).body.reference;
    assert.strictEqual(await b.store.onPaid({ reference: ref, amount: 250000, currency: 'NGN' }), true);
    await b.store.onPaid({ reference: ref, amount: 250000, currency: 'NGN' });   // told twice
    assert.deepStrictEqual([o('A').creditState, o('A').creditPaidKobo, o('B').creditState, o('B').creditPaidKobo, o('C').creditPaidKobo, owed()], ['SETTLED', 100000, 'OWED', 150000, 0, 350000]);
    assert.deepStrictEqual([o('A').creditPayments.length, o('A').creditPayments[0].of, o('B').creditPayments[0].amountKobo], [1, ref, 150000]);
    const rec = b.db._store.get('store_payments/' + ref);
    assert.deepStrictEqual([rec.parts, rec.spreadKobo, rec.returnKobo, rec.open, b.calls.refunds.length], [[{ orderId: 'STO-A-000000000A', amountKobo: 100000 }, { orderId: 'STO-A-000000000B', amountKobo: 150000 }], 250000, 0, false, 0]);
    // each part has a record of its own on its order, as a payment made on it alone
    const parts = [...b.db._store.entries()].filter(([k, v]) => k.startsWith('store_payments/') && v.paystackRef === ref).map(([, v]) => [v.orderId, v.appliedKobo, v.by]);
    assert.deepStrictEqual(parts.sort(), [['STO-A-000000000A', 100000, 'PAYSTACK'], ['STO-A-000000000B', 150000, 'PAYSTACK']]);
    assert.ok(o('A').creditPayments[0].no, 'a receipt number');
    // the app asking after it: only its own payment, and how it was spread
    const seen = await b.call('POST /api/store/owed/verify', 'amina', { reference: ref });
    assert.deepStrictEqual([seen.body.paid, seen.body.parts.length, seen.body.amountKobo], [true, 2, 250000]);
    assert.strictEqual((await b.call('POST /api/store/owed/verify', 'musa', { reference: ref })).status, 404, 'not someone else\'s');
    // the shop took 1,000 naira on the 2,000 one by hand while a payment of 3,500 (all that WAS owed) was on its way:
    // it pays what is owed now, and the 1,000 it brings beyond that goes back
    const ref2 = (await pay({})).body.reference;
    assert.strictEqual((await b.call('POST /api/admin/store/orders/:id/settle', 'admin', { amountKobo: 50000, note: 'cash at the shop', method: 'CASH' }, { params: { id: 'STO-A-000000000B' } })).status, 200);
    await b.store.onPaid({ reference: ref2, amount: 350000, currency: 'NGN' });
    assert.deepStrictEqual([o('B').creditState, o('C').creditState, owed()], ['SETTLED', 'SETTLED', 0]);
    assert.deepStrictEqual([b.calls.refunds.length, b.calls.refunds[0].transaction, b.calls.refunds[0].amount, b.db._store.get('store_payments/' + ref2).returnKobo], [1, ref2, 50000, 50000]);
    assert.strictEqual(await b.store.knowsPayment(ref2), true, 'the reconciliation knows it');
    // a payment under such a name that nobody started here: none of it is counted, all of it goes back
    await b.store.onPaid({ reference: 'STO-DEBT-0000000000000000', amount: 1000, currency: 'NGN' });
    assert.deepStrictEqual([b.calls.refunds.length, b.calls.refunds[1].amount], [2, 1000]);
    assert.strictEqual((await pay({})).status, 400, 'nothing left to pay');
  });

  it('STORE-81: a part of a payment towards everything owed is given back out of THAT payment when its order is cancelled', async () => {
    const b = build(threeDebts({ 'store_orders/STO-A-000000000B': debt(200000, 3, { status: 'PAID' }) }), { settings: CREDIT_ON, now: T0 });
    const ref = (await b.call('POST /api/store/owed/pay', 'amina', { amountKobo: 250000 })).body.reference;
    await b.store.onPaid({ reference: ref, amount: 250000, currency: 'NGN' });
    const r = await b.call('POST /api/admin/store/orders/:id/cancel', 'admin', { note: 'out of stock' }, { params: { id: 'STO-A-000000000B' } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.deepStrictEqual([b.calls.refunds.length, b.calls.refunds[0].transaction, b.calls.refunds[0].amount], [1, ref, 150000], 'Paystack is asked to give back 1,500 of the 2,500 payment');
    assert.deepStrictEqual([b.order('STO-A-000000000A').creditState, b.db._store.get('store_buyers/amina').owedKobo], ['SETTLED', 300000]);
    assert.strictEqual(await b.store.onRefundEvent({ transaction_reference: ref }), true, 'Paystack\'s word about it is heard');
  });

  it('STORE-82: the shop receives one payment towards everything a trader owes - seen before it is saved, spread as in the app, counted once', async () => {
    const b = build(threeDebts(), { settings: CREDIT_ON, now: T0 });
    const receive = (body, extra) => b.call('POST /api/admin/store/buyers/:uid/receive', 'admin', body, Object.assign({ params: { uid: 'amina' } }, extra));
    const seen = await b.call('GET /api/admin/store/buyers/:uid/receive-preview', 'admin', {}, { params: { uid: 'amina' }, query: { amountKobo: '150000' } });
    assert.deepStrictEqual(seen.body, { owedKobo: 600000, leftKobo: 0, parts: [{ orderId: 'STO-A-000000000A', invoiceNo: '', goods: '', amountKobo: 100000, settles: true, remainingKobo: 0 }, { orderId: 'STO-A-000000000B', invoiceNo: '', goods: '', amountKobo: 50000, settles: false, remainingKobo: 150000 }] });
    assert.strictEqual(b.order('STO-A-000000000A').creditPaidKobo, 0, 'seeing it writes nothing');
    assert.strictEqual((await b.call('GET /api/admin/store/buyers/:uid/receive-preview', 'admin', {}, { params: { uid: 'amina' }, query: { amountKobo: '600001' } })).status, 400, 'more than is owed');
    assert.ok(!b.guards['GET /api/admin/store/buyers/:uid/receive-preview'].includes('adminAudit'), 'seeing the spread, asked as the amount is typed, is not put in the admin log');
    const body = { amountKobo: 150000, method: 'TRANSFER', reference: 'GTB-778', note: 'Brought by his son', key: 'abcdef0123456789' };
    for (const bad of [{ note: '' }, { method: 'GOLD' }, { reference: '' }, { key: 'x' }, { amountKobo: 600001 }]) assert.strictEqual((await receive(Object.assign({}, body, bad))).status, 400, JSON.stringify(bad));
    assert.strictEqual((await receive(body)).status, 200);
    assert.strictEqual((await receive(body)).status, 200, 'sent twice');
    const o = (x) => b.order('STO-A-000000000' + x);
    assert.deepStrictEqual([o('A').creditState, o('B').creditPaidKobo, o('C').creditPaidKobo, b.db._store.get('store_buyers/amina').owedKobo], ['SETTLED', 50000, 0, 450000]);
    assert.deepStrictEqual([o('A').creditPayments[0].method, o('A').creditPayments[0].reference, o('A').creditPayments.length, o('B').creditPayments.length], ['TRANSFER', 'GTB-778', 1, 1]);
    // the till of the person who took it (as one who handles money sees it): the whole 1,500, once
    const till = (await b.call('GET /api/admin/store/till', 'u_a', {}, { role: 'ACCOUNTANT', query: { uid: 'admin' } })).body.till;
    assert.deepStrictEqual([till.in.TRANSFER, till.payments], [150000, 2]);
    // (and it is in the admin log, as every change of money is)
    assert.strictEqual(b.guards['POST /api/admin/store/buyers/:uid/receive'].includes('adminAudit'), true);
  });

  it('STORE-83: ONE receipt for one payment towards everything owed - one number, what each order owed, paid and has left; in the statement as one line', async () => {
    const b = build(threeDebts(), { settings: CREDIT_ON, now: T0 });
    const ref = (await b.call('POST /api/store/owed/pay', 'amina', { amountKobo: 250000 })).body.reference;
    await b.store.onPaid({ reference: ref, amount: 250000, currency: 'NGN' });
    assert.strictEqual((await b.call('POST /api/store/owed/verify', 'amina', { reference: ref })).body.receiptId, ref);
    const got = await b.call('GET /api/store/debt-receipts/:id', 'amina', {}, { params: { id: ref } });
    assert.strictEqual(got.status, 200, JSON.stringify(got.body));
    const r = got.body.receipt;
    assert.deepStrictEqual([r.kind, /^RCT-\d{6}$/.test(r.number), r.by, r.amountKobo, r.beforeKobo, r.afterKobo, r.returnKobo], ['DEBT_RECEIPT', true, 'PAYSTACK', 250000, 600000, 350000, 0]);
    // every order owed, in the order the money went - the one it did not reach too
    assert.deepStrictEqual(r.rows.map((x) => [x.orderId, x.beforeKobo, x.paidKobo, x.afterKobo]), [['STO-A-000000000A', 100000, 100000, 0], ['STO-A-000000000B', 200000, 150000, 50000], ['STO-A-000000000C', 300000, 0, 300000]]);
    assert.ok(r.rows[0].invoiceNo && r.rows[1].invoiceNo, 'each order named by its invoice');
    assert.ok(r.verifyUrl.endsWith('/store/check/' + ref) && r.qr.length > 0);
    // the parts on the orders carry THAT number, and no other: one payment, one receipt
    for (const x of ['A', 'B']) {
      const inv = (await b.call('GET /api/store/orders/:id/invoice', 'amina', {}, { params: { id: 'STO-A-000000000' + x } })).body.invoice;
      assert.deepStrictEqual(inv.receipts.map((p) => p.number), [r.number]);
    }
    assert.deepStrictEqual([r.number, b.db._store.get('store_counters/documents').receipt], ['RCT-000001', 1], 'only one receipt number was used: none given to the parts and then taken back');
    // the statement: one line for the payment, under that number
    const st = (await b.call('GET /api/store/statement', 'amina')).body.statement;
    assert.deepStrictEqual(st.rows.filter((x) => x.kind === 'PAYMENT').map((x) => [x.number, x.amountKobo]), [[r.number, 250000]]);
    assert.strictEqual(st.owedKobo, 350000);
    // mine, listed; nobody else's
    assert.deepStrictEqual((await b.call('GET /api/store/debt-receipts', 'amina')).body.receipts.map((x) => [x.id, x.number, x.amountKobo]), [[ref, r.number, 250000]]);
    assert.strictEqual((await b.call('GET /api/store/debt-receipts/:id', 'musa', {}, { params: { id: ref } })).status, 404);
    // its QR code: the shop's own page says what it should say
    const page = await b.call('GET /store/check/:id', null, {}, { params: { id: ref } });
    assert.ok(page.status === 200 && page.body.includes('Payment received') && page.body.includes(r.number) && page.body.includes('₦2,500'), String(page.body).slice(0, 300));
    // taken at the shop: the same paper, with how it came; sent twice, one receipt
    const body = { amountKobo: 150000, method: 'POS', reference: 'POS-1182', note: 'At the counter', key: '0123456789abcdef' };
    const first = (await b.call('POST /api/admin/store/buyers/:uid/receive', 'admin', body, { params: { uid: 'amina' } })).body;
    const again = (await b.call('POST /api/admin/store/buyers/:uid/receive', 'admin', body, { params: { uid: 'amina' } })).body;
    assert.strictEqual(again.receiptId, first.receiptId);
    const h = (await b.call('GET /api/admin/store/debt-receipts/:id', 'admin', {}, { params: { id: first.receiptId } })).body.receipt;
    assert.deepStrictEqual([h.by, h.method, h.reference, h.amountKobo, h.beforeKobo, h.afterKobo, h.rows.map((x) => x.paidKobo)], ['HAND', 'POS', 'POS-1182', 150000, 350000, 200000, [50000, 100000]]);
    assert.notStrictEqual(h.number, r.number);
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers/:uid/debt-receipts', 'admin', {}, { params: { uid: 'amina' } })).body.receipts.length, 2);
  });

  it('STORE-84: whatever happens, in whatever order - payments of everything owed, at the shop and in the app, on one order, told twice, too much, orders cancelled - the books of a debt agree', async () => {
    // forty made-up days of one trader, each the same every run (a fixed seed): after every step, what the trader is
    // said to owe is what their orders have left; each order's payments are exactly its payment records; no receipt
    // number is given twice
    const next = (seed) => { let x = seed; return () => { x = (x * 1103515245 + 12345) % 2147483648; return x / 2147483648; }; };
    let receipts = 0, refunds = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const r = next(seed), docs = { 'store_buyers/amina': trader({ creditLimitKobo: 90000000, owedKobo: 0 }) }, ids = [];
      let owed = 0;
      for (let i = 0, n = 1 + Math.floor(r() * 5); i < n; i++) {
        const id = 'STO-A-00000000' + (10 + i), t = (1 + Math.floor(r() * 50)) * 10000; owed += t; ids.push(id);
        docs['store_orders/' + id] = debt(t, Math.floor(r() * 20 - 5), { status: r() < 0.5 ? 'PAID' : 'DELIVERED', createdAt: T0 - i * DAY, items: [{ title: 'Rice', qty: 1, unit: 'bag' }] });
      }
      docs['store_buyers/amina'].owedKobo = owed;
      const b = build(docs, { settings: CREDIT_ON, now: T0 });
      const left = () => ids.reduce((t, id) => { const o = b.order(id); return t + (o.creditState === 'OWED' ? o.totalKobo - (o.creditPaidKobo || 0) : 0); }, 0);
      for (let step = 0; step < 8; step++) {
        const x = r(), now = left(), pick = ids[Math.floor(r() * ids.length)];
        if (x < 0.35 && now > 0) {
          const amt = r() < 0.4 ? undefined : Math.max(1, Math.floor(r() * now * 1.2));
          const s = await b.call('POST /api/store/owed/pay', 'amina', amt === undefined ? {} : { amountKobo: amt });
          if (s.status === 200) { const paid = r() < 0.2 ? s.body.totalKobo + 5000 : s.body.totalKobo; await b.store.onPaid({ reference: s.body.reference, amount: paid, currency: 'NGN' }); if (r() < 0.3) await b.store.onPaid({ reference: s.body.reference, amount: paid, currency: 'NGN' }); }
        } else if (x < 0.6 && now > 0) {
          await b.call('POST /api/admin/store/buyers/:uid/receive', 'admin', { amountKobo: Math.max(1, Math.floor(r() * now)), method: 'CASH', note: 'cash in', key: (seed * 100 + step).toString(16).padStart(8, '0') }, { params: { uid: 'amina' } });
        } else if (x < 0.75) await b.call('POST /api/admin/store/orders/:id/cancel', 'admin', { note: 'gone now' }, { params: { id: pick } });
        else if (x < 0.9) { const s = await b.call('POST /api/store/orders/:id/repay', 'amina', {}, { params: { id: pick } }); if (s.status === 200) await b.store.onPaid({ reference: s.body.reference, amount: s.body.totalKobo, currency: 'NGN' }); }
        else await b.call('POST /api/admin/store/orders/:id/settle', 'admin', { note: 'cash at the shop', method: 'CASH' }, { params: { id: pick } });
        const where = `seed ${seed}, step ${step}`;
        assert.strictEqual(b.db._store.get('store_buyers/amina').owedKobo, left(), where + ': what the trader owes');
        const all = [...b.db._store.entries()];
        for (const id of ids) {
          const o = b.order(id);
          if (o.creditState === 'VOID') continue;
          assert.strictEqual(all.filter(([k, v]) => k.startsWith('store_payments/') && v.orderId === id).reduce((t, [, v]) => t + (v.appliedKobo || 0), 0), o.creditPaidKobo || 0, where + ': ' + id);
          assert.strictEqual((o.creditPayments || []).reduce((t, p) => t + p.amountKobo, 0), o.creditPaidKobo || 0, where + ': ' + id + ' lines');
        }
        const nos = [];
        all.forEach(([k, v]) => { if (k.startsWith('store_debt_receipts/') && v.no) nos.push(v.no); if (k.startsWith('store_orders/')) (v.creditPayments || []).forEach((p) => { if (p.no && !p.of) nos.push(p.no); }); });
        assert.strictEqual(new Set(nos).size, nos.length, where + ': receipt numbers ' + nos);
      }
      receipts += [...b.db._store.keys()].filter((k) => k.startsWith('store_debt_receipts/')).length; refunds += b.calls.refunds.length;
    }
    assert.ok(receipts > 30 && refunds > 10, `the days did happen: ${receipts} receipts, ${refunds} refunds`);
  });

  it('STORE-85: a trader of the app buying at the counter and paying there - the sale goes on their account, they are told; without them, a sale is the shop\'s own', async () => {
    const b = build({ 'store_products/p1': product({ title: 'Rice', priceKobo: 1200000, stock: 50, unit: 'bag', minQty: 1 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    const sell = (body) => b.call('POST /api/admin/store/counter-sale', 'boss', Object.assign({ items: [{ productId: 'p1', qty: 2 }], method: 'CASH' }, body));
    assert.strictEqual((await sell({ buyerId: 'nobody', key: '00aa11bb22cc33d1' })).status, 400, 'nobody by that name');
    assert.strictEqual((await sell({ buyerId: '../x', key: '00aa11bb22cc33d2' })).status, 400);
    assert.strictEqual(b.stock('p1'), 50, 'nothing sold to nobody');
    const r = await sell({ buyerId: 'amina', key: '00aa11bb22cc33d3' });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const o = b.order(r.body.orderId);
    assert.deepStrictEqual([o.buyerId, o.channel, o.status, o.paidBy, o.pay === 'CREDIT', !!o.invoiceNo], ['amina', 'COUNTER', 'DELIVERED', 'HAND', false, true]);
    assert.strictEqual(o.shopName, trader().shopName);
    const mine = (await b.call('GET /api/store/orders', 'amina')).body.orders.find((x) => x.id === r.body.orderId);
    assert.ok(mine, 'in the trader\'s own orders in the app');
    assert.strictEqual(mine.channel, 'COUNTER', 'the app is told it was bought at the shop (no journey to show)');
    const told = [...b.db._store.entries()].filter(([k, v]) => k.startsWith('store_notices/') && v.uid === 'amina' && v.kind === 'COUNTER_SOLD');
    assert.strictEqual(told.length, 1, 'told once');
    assert.strictEqual(b.db._store.get('store_buyers/amina').owedKobo || 0, 0, 'paid there: nothing owed');
    // without a trader: as before - the shop's own, with a name if given
    const own = b.order((await sell({ customerName: 'Malam Garba', key: '00aa11bb22cc33d4' })).body.orderId);
    assert.deepStrictEqual([own.buyerId, own.buyerName], ['', 'Malam Garba']);
    // a shop record joined to an app account is not sold to: the account is
    b.db._store.set('store_buyers/SHOP-0123456789ABCDEF0123', { offline: true, name: 'Joined', joinedTo: 'amina' });
    const j = await sell({ buyerId: 'SHOP-0123456789ABCDEF0123', key: '00aa11bb22cc33d5' });
    assert.strictEqual(j.status, 400); assert.match(j.body.error, /joined/);
    assert.strictEqual(b.stock('p1'), 46, 'two sales only');
  });

  it('STORE-88: the shop on the web - a page for each product for sale, with its prices; nothing switched off, nothing private; in the sitemap', async () => {
    const b = build({
      'store_products/rice': product({ title: 'Rice 50kg <b>', priceKobo: 5000000, compareAtKobo: 5500000, stock: 40, unit: 'bag', minQty: 2, category: 'Food', description: 'Long grain.\nFrom Kano.',
        tiers: [{ minQty: 10, priceKobo: 4800000 }], images: ['https://img.example.com/rice.jpg', 'javascript:alert(1)'], costKobo: 4000000, createdAt: 1764000000000 }),
      'store_products/salt': product({ title: 'Salt', priceKobo: 50000, stock: 0, unit: 'carton', unitSize: 24, category: 'Food', createdAt: 1764000001000 }),
      'store_products/off': product({ title: 'Hidden thing', priceKobo: 1000, stock: 5, active: false }),
      'store_products/free': product({ title: 'No price yet', priceKobo: 0, stock: 5 }),
    }, { settings: Object.assign({}, SETTINGS, { storeName: 'Salog Store', categories: ['Food', 'Cloth'] }) });
    const page = async (route, params, query) => { const r = await b.call(route, '', {}, { params, query }); return { status: r.status, html: String(r.body || r.text || '') }; };
    const rice = await page('GET /shop/p/:id', { id: 'rice' }, {});
    assert.strictEqual(rice.status, 200);
    for (const want of ['₦50,000 a bag', '₦55,000', '10 bags or more', '₦48,000 a bag', 'Least order: 2 bags', 'In stock', 'intent://product/rice#Intent;scheme=salogstore;package=com.salog.store;end',
      'Rice 50kg &lt;b&gt;', 'https://img.example.com/rice.jpg', '"@type":"Product"', '"priceCurrency":"NGN"', '"price":"50000.00"', 'InStock', 'rel="canonical" href="https://api.salogapp.com/shop/p/rice"'])
      assert.ok(rice.html.includes(want), want);
    for (const never of ['javascript:', 'noindex', ' 40 ']) assert.ok(!rice.html.includes(never), never + ': no bad picture, the page may be indexed, how many are in stock is not said');
    assert.ok(!rice.html.includes('Rice 50kg <b>'), 'the title is escaped');
    assert.ok(!/costKobo|4,?000,?000|₦40,000/.test(rice.html), 'the cost price is never shown');
    const ha = await page('GET /shop/p/:id', { id: 'rice' }, { lang: 'ha' });
    for (const want of ['₦50,000 kowane buhu', 'buhu 10 ko fiye', 'Mafi ƙarancin oda: buhu 2', 'Akwai shi', 'Saya a manhajar Salog Store', 'lang="ha"']) assert.ok(ha.html.includes(want), want);
    const salt = await page('GET /shop/p/:id', { id: 'salt' }, {});
    assert.ok(salt.html.includes('Sold out for now') && salt.html.includes('OutOfStock') && salt.html.includes('One carton holds 24'));
    for (const id of ['off', 'free', 'nothing', '../x']) assert.strictEqual((await page('GET /shop/p/:id', { id }, {})).status, 404, id);
    const list = await page('GET /shop', {}, {});
    assert.strictEqual(list.status, 200);
    assert.ok(list.html.includes('/shop/p/rice') && list.html.includes('/shop/p/salt') && !list.html.includes('/shop/p/off') && !list.html.includes('/shop/p/free'));
    assert.ok(list.html.includes('Less for more: from ₦48,000') && list.html.includes('Sold out'));
    assert.ok(list.html.includes('shop?c=Food') && !list.html.includes('shop?c=Cloth'), 'a category with nothing in it is not offered');
    const food = (await page('GET /shop', {}, { c: 'food', lang: 'ha' })).html;
    assert.ok(food.includes('<h1>Food</h1>') && food.includes('Kaya 2 a Food'), 'a category, in Hausa');
    const paths = (await b.store.shopPaths()).map((x) => x.path);
    assert.deepStrictEqual(paths.sort(), ['/shop', '/shop/p/rice', '/shop/p/salt', '/shop?c=Food']);
  });

  it('STORE-87: what the app reads (an order on credit, an order bought at the counter, the trader\'s own details) has the shape of the copy the app\'s own test reads', async () => {
    // THE APP AND THE SERVER, HELD TO ONE ANSWER. storecore's StoreAnswersTest reads a copy of these answers
    // (storecore/src/test/resources/contract/store-answers.json) the way the app reads them. Here the server's live
    // answers must have that copy's shape - the same names, holding the same kinds of thing - so that a field renamed
    // or dropped here fails until the copy, and so the app's test, are made again: WRITE_CONTRACT=1 npm test.
    const fs = require('fs'), path = require('path');
    const where = path.join(__dirname, '..', '..', '..', 'storecore', 'src', 'test', 'resources', 'contract', 'store-answers.json');
    const b = build({ 'store_products/p1': product({ title: 'Rice', priceKobo: 1200000, stock: 50, unit: 'bag', minQty: 1 }), 'store_buyers/amina': trader() }, { settings: CREDIT_ON });
    const credit = await onCredit(b, [{ productId: 'p1', qty: 2 }]);
    assert.strictEqual(credit.status, 200, JSON.stringify(credit.body));
    await b.call('POST /api/store/orders/:id/repay', 'amina', { amountKobo: 1000000 }, { params: { id: credit.body.orderId } });
    const counter = await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 1 }], method: 'CASH', buyerId: 'amina', key: '00aa11bb22cc33e1' });
    assert.strictEqual(counter.status, 200, JSON.stringify(counter.body));
    const live = {
      creditOrder: (await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: credit.body.orderId } })).body.order,
      counterOrder: (await b.call('GET /api/store/orders/:id', 'amina', {}, { params: { id: counter.body.orderId } })).body.order,
      me: (await b.call('GET /api/store/me', 'amina')).body,
    };
    assert.strictEqual(live.counterOrder.channel, 'COUNTER');
    assert.strictEqual(live.creditOrder.pay, 'CREDIT');
    if (process.env.WRITE_CONTRACT) { fs.mkdirSync(path.dirname(where), { recursive: true }); fs.writeFileSync(where, JSON.stringify(live, null, 2) + '\n'); }
    // a shape: each name and the kind of thing it holds; a list by its first entry (an empty list matches any)
    const shape = (v) => Array.isArray(v) ? (v.length ? [shape(v[0])] : []) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, shape(v[k])])) : v === null ? 'null' : typeof v;
    const same = (a, c, at) => {
      if (Array.isArray(a) && Array.isArray(c)) { if (a.length && c.length) same(a[0], c[0], at + '[0]'); return; }
      if (a && c && typeof a === 'object' && typeof c === 'object') {
        assert.deepStrictEqual(Object.keys(a).sort(), Object.keys(c).sort(), `the names in ${at} - remake the app's copy: WRITE_CONTRACT=1 npm test`);
        for (const k of Object.keys(a)) same(a[k], c[k], `${at}.${k}`);
        return;
      }
      assert.deepStrictEqual(a, c, `what ${at} holds`);
    };
    same(shape(live), shape(JSON.parse(fs.readFileSync(where, 'utf8'))), 'answers');
  });

  it('STORE-86: a customer is found by a phone number (any of theirs), an email, or words of their name or shop - not by a joined record', async () => {
    const b = build({
      'store_buyers/amina': trader({ name: 'Amina Ɗanjuma', email: 'amina@example.com' }),
      'store_buyers/musa': trader({ name: 'Musa Ibrahim', shopName: 'Musa Textiles', phone: '+2348051112222', email: 'musa@example.com' }),
      'store_buyers/SHOP-0123456789ABCDEF0123': { offline: true, name: 'Malam Garba', shopName: 'Garba Provisions', phone: '07051112222', otherPhones: ['09012345678'], creditState: 'NONE' },
      'store_shop_phones/09012345678': { uid: 'SHOP-0123456789ABCDEF0123' },
      'store_buyers/SHOP-FEDCBA98765432100000': { offline: true, name: 'Musa Joined', joinedTo: 'musa', phone: '07000000000' },
    });
    const find = async (q) => { const r = await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { q } }); return r.status === 200 ? r.body.buyers.map((x) => x.uid).sort() : r.status; };
    assert.deepStrictEqual(await find('0805 111 2222'), ['musa'], 'a number however written');
    assert.deepStrictEqual(await find('2348031234567'), ['amina']);
    assert.deepStrictEqual(await find('09012345678'), ['SHOP-0123456789ABCDEF0123'], 'a shop customer\'s other number');
    assert.deepStrictEqual(await find('Amina@Example.com'), ['amina'], 'an email, any case');
    assert.deepStrictEqual(await find('musa'), ['musa'], 'a name - the joined record is not found');
    assert.deepStrictEqual(await find('mus tex'), ['musa'], 'the starts of words of the name and the shop');
    assert.deepStrictEqual(await find('danjuma'), ['amina'], 'Ɗ found as D');
    assert.deepStrictEqual(await find('garba prov'), ['SHOP-0123456789ABCDEF0123']);
    assert.deepStrictEqual(await find('bello'), ['amina'], 'Bello Stores is amina\'s shop alone');
    assert.deepStrictEqual(await find('zainab'), []);
    assert.strictEqual(await find('0803'), 400, 'half a number');
    assert.strictEqual(await find('a'), 400, 'one letter');
    // the old way still answers
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers', 'boss', {}, { query: { phone: '08031234567' } })).body.buyers.map((x) => x.uid), ['amina']);
    // a name given just now is found by its words within a minute
    b.db._store.set('store_buyers/zainab', trader({ name: 'Zainab Sani', shopName: 'Zee Fabrics', phone: '08099998888' }));
    assert.deepStrictEqual(await find('08099998888'), ['zainab'], 'by number at once');
    b.tick(61000);
    assert.deepStrictEqual(await find('zainab'), ['zainab'], 'by words after the minute');
  });

  it('STORE-73: a member of staff\'s activity says the sums and whether it was done; a shop customer\'s account code finds their record; the day in one line to the owner, once, from 8 in the evening', async () => {
    const DAY = 86400000, now = 1765000000000;   // 06:46 in Lagos
    const b = build({ 'store_products/p1': product({ title: 'Rice 50kg', stock: 50 }), 'store_buyers/amina': trader({ creditState: 'NONE', creditLimitKobo: 0 }),
      'store_buyers/SHOP-0123456789ABCDEF0123': { offline: true, name: 'Malam Garba', shopName: 'Garba Provisions', phone: '07051112222', creditState: 'APPROVED', creditLimitKobo: 15000000, creditTermDays: 14, owedKobo: 0 },
      'store_buyers/SHOP-FEDCBA98765432100000': { offline: true, name: 'Hauwa', phone: '07099990000', creditState: 'APPROVED', creditLimitKobo: 5000000, owedKobo: 0 },
      'admin_logs/l1': { uid: 'u_m', method: 'POST', path: '/api/admin/store/orders/STO-1/paid-by-hand', target: 'STO-1', note: 'Cash', at: now - 10, sums: { amountKobo: 5000000 }, status: 200 },
      'admin_logs/l2': { uid: 'u_m', method: 'POST', path: '/api/admin/store/buyers/amina/credit', at: now - 5, status: 403 },
      'admin_logs/l3': { uid: 'u_m', method: 'POST', path: '/api/admin/posts/1', at: now } }, { push: () => 'ok', settings: CREDIT_ON });
    // ACTIVITY: the owner reads what was asked, how much, and whether it was done (the shop's lines alone)
    const log = (await b.call('GET /api/admin/store/activity', 'boss', {}, { query: { uid: 'u_m' } })).body.activity;
    assert.deepStrictEqual(log.map((l) => [l.path, l.target, l.sums, l.status]), [['/api/admin/store/buyers/amina/credit', '', {}, 403], ['/api/admin/store/orders/STO-1/paid-by-hand', 'STO-1', { amountKobo: 5000000 }, 200]]);
    // ACCOUNT CODE: on a shop customer's statement; it finds that record and no other, written either way
    const st = (await b.call('GET /api/admin/store/buyers/:uid/statement', 'boss', {}, { params: { uid: 'SHOP-0123456789ABCDEF0123' } })).body.statement;
    assert.strictEqual(st.accountCode, '0123-4567');
    assert.strictEqual((await b.call('GET /api/admin/store/buyers/:uid/statement', 'boss', {}, { params: { uid: 'amina' } })).body.statement.accountCode, '', 'an app trader has none');
    for (const q of ['0123-4567', '01234567', '0123-4567'.toLowerCase()]) {
      const found = (await b.call('GET /api/admin/store/buyers/:uid/alike', 'boss', {}, { params: { uid: 'amina' }, query: { q } })).body.alike;
      assert.deepStrictEqual(found.map((x) => [x.uid, x.why, x.code]), [['SHOP-0123456789ABCDEF0123', 'CODE', '0123-4567']], q);
    }
    assert.deepStrictEqual((await b.call('GET /api/admin/store/buyers/:uid/alike', 'boss', {}, { params: { uid: 'amina' }, query: { q: '0123-4568' } })).body.alike, []);
    // THE DAY IN ONE LINE: to whoever asked to be told; not before 8 in the evening, and once a day
    await b.call('POST /api/store/device', 'boss', { token: 'phone-token-of-the-boss-0001', lang: 'en' });
    await b.call('POST /api/admin/store/alerts', 'boss', { on: true });
    await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 1 }], method: 'CASH', key: '1'.repeat(16) });
    assert.strictEqual((await b.call('POST /api/admin/store/counter-sale', 'boss', { items: [{ productId: 'p1', qty: 2 }], pay: 'CREDIT', buyerId: 'SHOP-0123456789ABCDEF0123', collectedBy: 'Malam Garba', key: '2'.repeat(16) })).status, 200, 'owed, not yet due: not late');
    const one = b.order('STO-C' + '1'.repeat(16)).totalKobo;
    b.db._store.set('store_payments/PAY-1', { by: 'PAYSTACK', at: now + 1000, amountKobo: 900000, appliedKobo: 700000 });
    b.db._store.set('store_payments/PAY-old', { by: 'PAYSTACK', at: now - DAY, amountKobo: 1, appliedKobo: 1 });
    b.db._store.set('store_payments/PAY-next', { by: 'PAYSTACK', at: now + DAY, amountKobo: 1, appliedKobo: 1 });   // (the next day's)
    b.db._store.set('store_orders/late', { buyerId: 'amina', status: 'DELIVERED', pay: 'CREDIT', creditState: 'OWED', totalKobo: 400000, creditDueAt: now - DAY });
    b.db._store.set('store_tills/2025-12-06_u_s', { day: '2025-12-06', uid: 'u_s', difference: { CASH: -500, TRANSFER: 0, POS: 0 } });
    const said = () => b.calls.pushes.filter((p) => p.kind === 'DAY_SUMMARY');
    await b.store.sweep();
    assert.strictEqual(said().length, 0, 'not in the morning');
    b.tick(13 * 3600000 + 20 * 60000);   // 20:06 in Lagos
    await b.store.sweep(); await b.store.sweep();
    const naira = (k) => '₦' + (k / 100).toLocaleString('en-NG');
    assert.deepStrictEqual(said().map((p) => [p.token, p.title, p.body]), [['phone-token-of-the-boss-0001', 'The day at the shop',
      `2025-12-06, up to 8 pm: ${naira(one + 700000)} received (${naira(one)} by hand, ₦7,000 in the app). Sales at the counter: 1. Past its day on credit: ₦4,000. 1 till(s) closed with a gap.`]], 'once');
    b.tick(DAY); await b.store.sweep();
    assert.strictEqual(said().length, 2, 'and again the next evening');
  });
});
