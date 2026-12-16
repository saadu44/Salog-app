'use strict';
// The shop's own Paystack account, 10 December 2026.
//
// The marketplace's Paystack account holds money that is the sellers' until an order is delivered; what
// the company's own shop sells is the company's. With STORE_PAYSTACK_SECRET_KEY set on the server, all
// the shop does at Paystack goes to a second account, and that account's notices come to their own
// address. These tests run the REAL code: store.webhook as it is, and - lifted out of index.js by its
// text - the lines that decide which account the shop is given, the Paystack caller, and the refund
// helpers. MOCKED: Firestore, the network (fetch) and the rest of the server around those lines.
// The keys below are made up for the tests; no real key is read anywhere here.
//
//   SHOPPAY-1  a notice is believed only with the signature the shop's own key makes of it
//   SHOPPAY-2  a believed notice does what the marketplace's webhook would have handed the shop
//   SHOPPAY-3  with a key of its own, everything the shop asks Paystack is asked with that key
//   SHOPPAY-4  ...the marketplace's webhook leaves a shop payment alone, and its money pages count none of the shop's
//   SHOPPAY-5  no key, a malformed one, or the marketplace's own: the shop stays on the marketplace's account
//   SHOPPAY-6  the address for the shop's notices: registered before the JSON reader, absent until there is a key
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { makeMockFirestore } = require('../support/mockFirestore');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');
const { createStore } = require('../../store');

const SHOP_KEY = 'sk_test_shopsownaccount0001';
const MARKET_KEY = 'sk_test_marketplaceaccount1';
const sign = (key, body) => crypto.createHmac('sha512', key).update(body).digest('hex');

function shop(docs = {}) {
  const db = makeMockFirestore(Object.assign({ 'store_settings/main': { storeName: 'Salog Store', open: true, categories: [], payWindowHours: 24, pickup: { enabled: true, address: 'x' } } }, docs));
  const refunds = [];
  const store = createStore({
    db, crypto, nowMs: () => 1765000000000, clip: (v, n) => String(v == null ? '' : v).trim().slice(0, n),
    fail: (res, code, msg) => res.status(code).json({ error: msg }), log: { error: () => {} },
    paystack: async () => ({ ok: false, json: {} }),
    askForRefund: async (body) => { refunds.push(body); return 'pending'; },
    verifyRefundByReference: async (reference) => { refunds.push({ lookedUp: reference }); return docs.paystackSays ? { status: docs.paystackSays } : null; }, refundRowState: (row) => (row && row.status) || '',
    quoteGiglDelivery: async () => ({ ok: false }), listInOrder: async () => [], r2Config: () => null, presign: () => '',
  });
  return { db, store, refunds, order: (id) => db._store.get(`store_orders/${id}`) };
}
const ORDER = { buyerId: 'amina', status: 'AWAITING_PAYMENT', pay: 'PAYSTACK', totalKobo: 5000000, items: [{ productId: 'p1', qty: 1, unitPriceKobo: 5000000, title: 'Phone' }], createdAt: 1765000000000, payBy: 1765000000000 + 3600000 };
const PRODUCT = { title: 'Phone', priceKobo: 5000000, stock: 5, active: true };

// The lines of index.js that decide which Paystack account the shop is given, run with stand-ins
// around them. `env` is what the server's environment holds.
function wiring(env) {
  const src = extractBetween(readIndexSource(), 'const STORE_PAYSTACK_SECRET_KEY = ', "store.register(app, {", INDEX_JS_PATH);
  const asked = [], logs = [];
  const storeHooks = { paid: async () => false, refund: async () => false, knowsPayment: async () => null, moneyBack: async () => ({ kobo: 0, count: 0 }), webhook: null };
  const fakeStore = {
    onPaid: async () => 'the shop took it', onRefundEvent: async () => 'the shop took it', accountBlock: async () => '', accountErase: async () => {},
    knowsPayment: async () => true, moneyOnItsWayBack: async () => ({ kobo: 700, count: 1 }),
    webhook: async (raw, sig, key) => { fakeStore.webhookArgs = [raw, sig, key]; return 200; },
  };
  let given = null;
  const paystack = async (method, path) => { asked.push(['marketplace', method, path]); return { ok: true }; };
  const paystackWithKey = async (key, method, path) => { asked.push([key, method, path]); return { ok: true }; };
  const askForRefund = async (body, call) => { await call('POST', '/refund'); return 'pending'; };
  const verifyRefundByReference = async (reference, call) => { await call('GET', '/refund?reference=' + reference); return null; };
  const fn = new Function('process', 'console', 'require', 'storeHooks', 'paystack', 'paystackWithKey', 'askForRefund', 'verifyRefundByReference',
    'db', 'refundRowState', 'quoteGiglDelivery', 'listInOrder', 'r2Config', 'r2PrivateConfig', 'presign', 'crypto', 'nowMs', 'clip', 'fail',
    src + '\nreturn { shopHasOwnPaystack };');
  const out = fn({ env }, { log: (m) => logs.push(m), error: (m) => logs.push(m) }, () => ({ createStore: (deps) => { given = deps; return fakeStore; }, createMailer: () => null }),
    storeHooks, paystack, paystackWithKey, askForRefund, verifyRefundByReference);
  return { own: out.shopHasOwnPaystack, storeHooks, given, asked, logs, fakeStore };
}

describe('The shop\'s own Paystack account', () => {
  it('SHOPPAY-1: a notice is believed only with the signature the shop\'s own key makes of it', async () => {
    const b = shop({ 'store_orders/STO-A-0000000001': ORDER, 'store_products/p1': PRODUCT });
    const body = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference: 'STO-A-0000000001', amount: 5000000, currency: 'NGN' } }));
    assert.strictEqual(await b.store.webhook(body, sign(MARKET_KEY, body), SHOP_KEY), 401, 'signed with the marketplace\'s key');
    assert.strictEqual(await b.store.webhook(body, '', SHOP_KEY), 401, 'no signature');
    assert.strictEqual(await b.store.webhook(body, sign(SHOP_KEY, body).slice(0, -1) + 'x', SHOP_KEY), 401);
    assert.strictEqual(await b.store.webhook(Buffer.from(body.toString().replace('5000000', '5000001')), sign(SHOP_KEY, body), SHOP_KEY), 401, 'the body was changed after signing');
    assert.strictEqual(await b.store.webhook(body, sign('', body), ''), 503, 'no key to check against: nothing is believed');
    assert.strictEqual(await b.store.webhook(JSON.parse(body.toString()), sign(SHOP_KEY, body), SHOP_KEY), 400, 'a body already parsed cannot be checked');
    assert.strictEqual(b.order('STO-A-0000000001').status, 'AWAITING_PAYMENT', 'none of those paid the order');
    const junk = Buffer.from('not json');
    assert.strictEqual(await b.store.webhook(junk, sign(SHOP_KEY, junk), SHOP_KEY), 400);
  });

  it('SHOPPAY-2: a believed notice does what the marketplace\'s webhook would have handed the shop', async () => {
    const b = shop({ 'store_orders/STO-A-0000000001': ORDER, 'store_products/p1': PRODUCT });
    const body = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference: 'STO-A-0000000001', amount: 5000000, currency: 'NGN' } }));
    assert.strictEqual(await b.store.webhook(body, sign(SHOP_KEY, body), SHOP_KEY), 200);
    assert.deepStrictEqual([b.order('STO-A-0000000001').status, b.db._store.get('store_products/p1').stock], ['PAID', 4]);
    assert.strictEqual(await b.store.webhook(body, sign(SHOP_KEY, body), SHOP_KEY), 200, 'told twice');
    assert.strictEqual(b.db._store.get('store_products/p1').stock, 4, '...the goods leave stock once');
    // a notice about something that is not the shop's is acknowledged and nothing is done
    const other = Buffer.from(JSON.stringify({ event: 'charge.success', data: { reference: 'ORD-123', amount: 100, currency: 'NGN' } }));
    assert.strictEqual(await b.store.webhook(other, sign(SHOP_KEY, other), SHOP_KEY), 200);
    const transfer = Buffer.from(JSON.stringify({ event: 'transfer.success', data: { reference: 'STO-A-0000000001' } }));
    assert.strictEqual(await b.store.webhook(transfer, sign(SHOP_KEY, transfer), SHOP_KEY), 200);
    // a refund notice is the cue to ask Paystack about the refund the order is following (the notice
    // itself is not taken at its word), and what Paystack then says is written
    const name = 'storerefund_STO-B-0000000002_00000000000000aa';
    const r = shop({ paystackSays: 'processed', 'store_orders/STO-B-0000000002': Object.assign({}, ORDER, { status: 'REFUND_PENDING', paidAt: 1, paidKobo: 5000000, refund: { reference: name, state: 'pending', reason: 'out_of_stock', attempts: 1, askedAt: 1 } }) });
    const done = Buffer.from(JSON.stringify({ event: 'refund.processed', data: { transaction_reference: 'STO-B-0000000002', refund_reference: name, status: 'processed' } }));
    assert.strictEqual(await r.store.webhook(done, sign(SHOP_KEY, done), SHOP_KEY), 200);
    assert.deepStrictEqual(r.refunds, [{ lookedUp: name }]);
    assert.strictEqual(r.order('STO-B-0000000002').status, 'REFUNDED');
  });

  it('SHOPPAY-3: with a key of its own, everything the shop asks Paystack is asked with that key', async () => {
    const w = wiring({ STORE_PAYSTACK_SECRET_KEY: `  ${SHOP_KEY}\n`, PAYSTACK_SECRET_KEY: MARKET_KEY });
    assert.strictEqual(w.own, true);
    await w.given.paystack('POST', '/transaction/initialize');
    await w.given.paystack('GET', '/transaction/verify/STO-1');
    await w.given.askForRefund({ reference: 'r1' });
    await w.given.verifyRefundByReference('r1');
    assert.deepStrictEqual(w.asked.map((a) => a[0]), [SHOP_KEY, SHOP_KEY, SHOP_KEY, SHOP_KEY], 'never the marketplace\'s account');
    assert.ok(w.logs.every((l) => !String(l).includes(SHOP_KEY)), 'the key is not written to the log');
    assert.ok(w.logs.some((l) => /its own \(TEST\)/.test(l)), 'the log says which account, not which key');
    assert.ok(wiring({ STORE_PAYSTACK_SECRET_KEY: 'sk_live_abc123', PAYSTACK_SECRET_KEY: MARKET_KEY }).logs.some((l) => /its own \(LIVE\)/.test(l)));
    // the notices: the shop's own key is what they are checked against
    assert.strictEqual(await w.storeHooks.webhook(Buffer.from('{}'), 'sig'), 200);
    assert.deepStrictEqual([w.fakeStore.webhookArgs[1], w.fakeStore.webhookArgs[2]], ['sig', SHOP_KEY]);
  });

  it('SHOPPAY-4: ...the marketplace\'s webhook leaves a shop payment alone, and its money pages count none of the shop\'s', async () => {
    const w = wiring({ STORE_PAYSTACK_SECRET_KEY: SHOP_KEY, PAYSTACK_SECRET_KEY: MARKET_KEY });
    // a payment named as the shop's, arriving in the MARKETPLACE's account: claimed (so the marketplace
    // does not treat it as one of its orders) but not acted on by the shop, which could not refund it
    assert.strictEqual(await w.storeHooks.paid({ reference: 'STO-A-0000000001', amount: 100 }), true);
    assert.strictEqual(await w.storeHooks.refund({ transaction_reference: 'STO-A-0000000001' }), true);
    assert.strictEqual(await w.storeHooks.refund({ transaction: { reference: 'STO-A-0000000001' } }), true);
    assert.ok(w.logs.filter((l) => /arrived in the marketplace's account/.test(l)).length === 3);
    // the marketplace's own payments pass straight through to the marketplace
    assert.strictEqual(await w.storeHooks.paid({ reference: 'ORD-77', amount: 100 }), false);
    assert.strictEqual(await w.storeHooks.refund({ transaction_reference: 'ORD-77' }), false);
    assert.strictEqual(await w.storeHooks.paid(null), false);
    // what the shop is giving back leaves the shop's account: "money owed" from the marketplace's counts none
    assert.deepStrictEqual(await w.storeHooks.moneyBack(), { kobo: 0, count: 0 });
    assert.strictEqual(await w.storeHooks.knowsPayment('STO-A-0000000001'), true, 'the reconciliation report still asks the shop');
  });

  it('SHOPPAY-5: no key, a malformed one, or the marketplace\'s own - the shop stays on the marketplace\'s account', async () => {
    for (const env of [{ PAYSTACK_SECRET_KEY: MARKET_KEY }, { STORE_PAYSTACK_SECRET_KEY: '', PAYSTACK_SECRET_KEY: MARKET_KEY }, { STORE_PAYSTACK_SECRET_KEY: 'pk_test_apublickey', PAYSTACK_SECRET_KEY: MARKET_KEY },
      { STORE_PAYSTACK_SECRET_KEY: 'sk_test_with space', PAYSTACK_SECRET_KEY: MARKET_KEY }, { STORE_PAYSTACK_SECRET_KEY: MARKET_KEY, PAYSTACK_SECRET_KEY: MARKET_KEY }]) {
      const w = wiring(env);
      assert.strictEqual(w.own, false, JSON.stringify(Object.keys(env)));
      await w.given.paystack('POST', '/transaction/initialize');
      await w.given.askForRefund({ reference: 'r1' });
      await w.given.verifyRefundByReference('r1');
      assert.deepStrictEqual(w.asked.map((a) => a[0]), ['marketplace', 'marketplace', 'marketplace']);
      assert.strictEqual(await w.storeHooks.paid({ reference: 'STO-A-0000000001' }), 'the shop took it', 'the one webhook hands the shop its payments, as before');
      assert.strictEqual(await w.storeHooks.refund({}), 'the shop took it');
      assert.deepStrictEqual(await w.storeHooks.moneyBack(), { kobo: 700, count: 1 }, 'one account: the shop\'s refunds are counted');
      assert.strictEqual(w.storeHooks.webhook, null, 'the second address stays shut');
      const said = w.logs.join('\n');
      assert.ok(!said.includes(MARKET_KEY) && !said.includes('pk_test_apublickey') && !said.includes('with space'), 'whatever was in the variable is not written to the log');
      if (env.STORE_PAYSTACK_SECRET_KEY) assert.ok(/is set but is not a Paystack secret key of its own/.test(said), 'a variable that is set and unusable is said so, loudly');
    }
  });

  it('SHOPPAY-7: the real refund helpers ask the account they are told to - the request, and the look-up after "already asked"', async () => {
    const source = readIndexSource();
    const code = [
      extractBetween(source, 'async function paystackWithKey', "\n// Paystack's own documented refund object has FIVE", INDEX_JS_PATH),
      extractBetween(source, 'async function askForRefund', '\n// Writes down what Paystack said about the refund of a payment that never became an order', INDEX_JS_PATH),
      extractBetween(source, 'async function verifyRefundByReference', '\n\n// Every caller below learns a partial-item-refund', INDEX_JS_PATH),
    ].join('\n');
    const sent = [];
    const name = 'storerefund_STO-A-0000000001_00000000000000aa';
    // Paystack, as seen from the network: the refund request is answered "already asked" (409), and
    // the look-up then finds the refund
    const fetch = async (url, init) => {
      sent.push([init.method, url.replace('https://api.paystack.co', ''), init.headers.Authorization]);
      if (init.method === 'POST') return { ok: false, status: 409, json: async () => ({ status: false, message: 'Duplicate' }) };
      return { ok: true, status: 200, json: async () => ({ status: true, data: [{ refund_reference: name, status: 'processed' }] }) };
    };
    const marketplace = async (method, path) => { sent.push([method, path, 'THE MARKETPLACE\'S ACCOUNT']); return { ok: false, httpStatus: 500, json: {} }; };
    const h = new Function('fetch', 'paystack', 'PAYSTACK_TIMEOUT_MS', 'console', 'refundRowState', 'refundStateOf',
      code + '\nreturn { paystackWithKey, askForRefund, verifyRefundByReference };')(fetch, marketplace, 30000, { error: () => {} }, (row) => (row && row.status) || '', () => 'asked');
    const shopCall = (method, path, body) => h.paystackWithKey(SHOP_KEY, method, path, body);
    assert.strictEqual(await h.askForRefund({ transaction: 'STO-A-0000000001', reference: name, amount: 100 }, shopCall), 'processed');
    assert.deepStrictEqual(sent, [['POST', '/refund', `Bearer ${SHOP_KEY}`], ['GET', `/refund?reference=${name}`, `Bearer ${SHOP_KEY}`]], 'both asked of the shop\'s account');
    sent.length = 0;
    assert.deepStrictEqual(await h.verifyRefundByReference(name, shopCall), { refund_reference: name, status: 'processed' });
    assert.deepStrictEqual(sent.map((x) => x[2]), [`Bearer ${SHOP_KEY}`]);
    // ...and told nothing, they ask the marketplace's, as every caller in the marketplace relies on
    sent.length = 0;
    await h.askForRefund({ reference: 'itemrefund_x_0000000000000000' });
    await h.verifyRefundByReference('itemrefund_x_0000000000000000');
    assert.deepStrictEqual(sent.map((x) => x[2]), ['THE MARKETPLACE\'S ACCOUNT', 'THE MARKETPLACE\'S ACCOUNT']);
  });

  it('SHOPPAY-6: the address for the shop\'s notices - registered before the JSON reader, absent until there is a key', async () => {
    const source = readIndexSource();
    const at = source.indexOf("app.post('/api/paystack/store-webhook', express.raw(");
    assert.ok(at > 0 && at < source.indexOf('app.use(express.json('), 'the raw body must reach the signature check unparsed');
    assert.strictEqual(source.split("'/api/paystack/store-webhook'").length, 2, 'registered once');
    const route = extractBetween(source, "app.post('/api/paystack/store-webhook', express.raw(", '\n// 1. PAYSTACK WEBHOOK', INDEX_JS_PATH);
    const run = async (storeHooks) => {
      let handler; const sent = [];
      new Function('app', 'express', 'storeHooks', 'console', route)({ post: (p, raw, h) => { handler = h; } }, { raw: () => 'raw' }, storeHooks, { error: () => {} });
      await handler({ body: Buffer.from('{}'), get: (h) => (h === 'x-paystack-signature' ? 'the-signature' : undefined) }, { sendStatus: (s) => sent.push(s) });
      return sent;
    };
    assert.deepStrictEqual(await run({ webhook: null }), [404]);
    let got;
    assert.deepStrictEqual(await run({ webhook: async (raw, sig) => { got = [Buffer.isBuffer(raw), sig]; return 401; } }), [401]);
    assert.deepStrictEqual(got, [true, 'the-signature']);
    assert.deepStrictEqual(await run({ webhook: async () => { throw new Error('boom'); } }), [500]);
    // the key itself: read from the server's environment only - no admin page, route or record carries it
    assert.strictEqual(source.split('process.env.STORE_PAYSTACK_SECRET_KEY').length, 2, 'read in one place');
    for (const f of ['store.js', 'store-admin.html', 'admin.html']) assert.ok(!require('fs').readFileSync(require('path').join(__dirname, '..', '..', f), 'utf8').includes('STORE_PAYSTACK_SECRET_KEY') || f === 'store.js', f);
  });
});
