'use strict';
// The marketplace routes over the server's one index of listings (MARKETPLACE CATALOG in index.js,
// functions/catalog.js): filled from Firestore by one live query, who-may-sell looked up per record,
// handed out a page at a time - and never a list nobody checked.
//
// These run the REAL routes and functions (../support/marketModule.js). MOCKED: Firestore is the
// stand-in (orders as real Firestore does; its live query sends the first snapshot, and the test
// sends the rest). Nothing here talks to a real database.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildMarketModule } = require('../support/marketModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq } = require('../support/httpHarness');

const T0 = 1764000000000;
const pid = (n) => `prod_${T0 + n * 1000}`;
const item = (n, over) => Object.assign({ title: `Blue kettle ${n}`, category: 'Home', priceNgn: 1000 + n, stock: 5, sellerId: 's' + (n % 7), sellerName: 'Shop ' + (n % 7), rating: 0, soldCount: 0, createdAt: T0 + n * 1000, isActive: true }, over);
function world(n, over = () => ({}), extra = {}) {
  const docs = {};
  for (let i = 0; i < n; i++) docs[`products/${pid(i)}`] = item(i, over(i));
  const db = makeMockFirestore(Object.assign(docs, extra)); db.realOrder = true;
  return db;
}
function res() {
  const r = { _status: 200, _body: null, _headers: {} };
  r.status = (c) => { r._status = c; return r; }; r.json = (b) => { r._body = b; return r; }; r.set = (k, v) => { r._headers[k] = v; return r; };
  return r;
}
const call = async (route, req) => { const r = res(); await route(req, r); return r; };
const post = (uid, body) => makeReq(uid, body);
const get = (uid, query, params) => makeReq(uid, {}, { query: query || {}, params: params || {} });
const ids = (r) => r._body.items.map((x) => x.id);
const quiet = async (body) => { const e = console.error, w = console.warn; console.error = () => {}; console.warn = () => {}; try { return await body(); } finally { console.error = e; console.warn = w; } };

describe('The marketplace routes: what is handed out', () => {
  it('MARKET-1: nothing is read until the first request; it then fills from ONE live query, newest first, and answers a page of 30 with a cursor that carries on - no listing twice, none missing', async () => {
    const db = world(70), m = buildMarketModule(db);
    assert.strictEqual(db.liveQueries.length, 0, 'loading the server reads nothing');
    const all = []; let cursor, pages = 0;
    do { const r = await call(m.browse, post('buyer', { cursor })); assert.strictEqual(r._status, 200); all.push(...ids(r)); cursor = r._body.next; pages++; } while (cursor);
    assert.deepStrictEqual([pages, all.length, new Set(all).size], [3, 70, 70]);
    assert.strictEqual(db.liveQueries.length, 1, 'one live query, however many requests');
    assert.deepStrictEqual(db._store.get('market_state/fills_' + new Date().toISOString().slice(0, 10)).fills, 1, 'the full read is counted in the database');
    assert.ok(m.metrics.some((x) => x.catalogFills === 1 && x.catalogDocsRead === 70));
  });
  it('MARKET-2: a banned seller, one whose selling is switched off and a Page whose owner is banned are in no list; a paused listing is in no visitor\'s list', async () => {
    const db = world(14, (i) => (i === 13 ? { sellerId: 'pgowner', isPageShop: true, pageId: 'pg1' } : i === 12 ? { isActive: false } : {}), {
      'users/s1': { banned: true }, 'users/s2': { sellingDisabled: true }, 'pages/pg1': { ownerId: 'pgowner', ownerBanned: true } });
    const m = buildMarketModule(db);
    const shown = ids(await call(m.browse, post('buyer', {})));
    assert.ok(shown.every((id) => !['s1', 's2'].includes(db._store.get('products/' + id).sellerId)));
    assert.ok(!shown.includes(pid(13)) && !shown.includes(pid(12)));
    assert.strictEqual(shown.length, 14 - 2 - 2 - 2, 's1 has 2, s2 has 2, the Page 1, the paused one 1');
    const found = ids(await call(m.search, post('buyer', { q: 'kettle' })));
    assert.deepStrictEqual(found.sort(), shown.slice().sort(), 'search hides the same');
  });
  it('LISTING-1: one listing: shown; hidden when its seller may not sell, its Page\'s owner is banned, it is paused, waiting for the admin, or its seller is blocked; unknown when it is not there; a bad id is refused', async () => {
    const db = world(6, (i) => (i === 1 ? { sellerId: 'banned1' } : i === 2 ? { sellerId: 'pgowner', isPageShop: true, pageId: 'pg1' } : i === 3 ? { isActive: false }
      : i === 4 ? { reviewState: 'pending' } : i === 5 ? { sellerId: 'blocker' } : { sellerId: 'good' }), {
      'users/banned1': { banned: true }, 'pages/pg1': { ownerId: 'pgowner', ownerBanned: true }, 'users/blocker/private/blocks': { ids: ['buyer'] },
      'users/buyer2/private/blocks': { ids: ['good'] } });
    const m = buildMarketModule(db);
    const one = async (n, id, who = 'buyer') => (await call(m.listing, get(who, {}, { id: id || pid(n) })));
    assert.deepStrictEqual((await one(0))._body, { state: 'shown', sellerTrusted: false });
    for (const n of [1, 2, 3, 4, 5]) assert.strictEqual((await one(n))._body.state, 'hidden', 'listing ' + n);
    assert.strictEqual((await one(5, null, 'someone'))._body.state, 'shown', 'the seller blocked the buyer only');
    assert.strictEqual((await one(0, null, 'buyer2'))._body.state, 'hidden', 'a seller I blocked');
    assert.strictEqual((await one(0, 'prod_' + (T0 + 999000)))._body.state, 'unknown');
    assert.strictEqual((await one(0, 'bad/id'))._status, 400);
  });
  it('MARKET-3: the people I blocked, and the people who blocked me, are left out - for me only', async () => {
    const db = world(14, () => ({}), { 'users/me/private/blocks': { ids: ['s1'] }, 'users/s2/private/blocks': { ids: ['me'] } });
    const m = buildMarketModule(db);
    const sellers = (r) => new Set(r._body.items.map((x) => x.sellerId));
    const mine = sellers(await call(m.browse, post('me', {})));
    assert.ok(!mine.has('s1') && !mine.has('s2') && mine.has('s3'));
    const theirs = sellers(await call(m.browse, post('someone', {})));
    assert.ok(theirs.has('s1') && theirs.has('s2'));
    assert.ok(!sellers(await call(m.seller, get('me', {}, { id: 's2' }))).has('s2'), 'nor in their shop');
  });
  it('MARKET-3b: the people I blocked are left out BEFORE the page is cut, so my page is still a full one', async () => {
    const db = world(70, () => ({}), { 'users/me/private/blocks': { ids: ['s1', 's2'] } }), m = buildMarketModule(db);
    const r = await call(m.browse, post('me', {}));
    assert.strictEqual(r._body.items.length, 30);
    assert.ok(r._body.items.every((x) => x.sellerId !== 's1' && x.sellerId !== 's2'));
  });
  it('MARKET-4: the first page leans towards what I look at (my interest profile); later pages keep that order even after my interests change', async () => {
    // 50 Fashion and 50 Home: the first page is 30 of the Fashion ones, so page 2 still has 20 to come
    const db = world(100, (i) => ({ category: i % 2 ? 'Fashion' : 'Home', sellerId: 's' + i }), { 'users/me/interest_profile/profile': { productCats: { fashion: 80 } } });
    const m = buildMarketModule(db);
    const p1 = await call(m.browse, post('me', { seed: 'x' }));
    assert.ok(p1._body.items.slice(0, 20).every((x) => x.category === 'Fashion'));
    db._store.set('users/me/interest_profile/profile', { productCats: { home: 80 } });
    const p2 = await call(m.browse, post('me', { seed: 'x', cursor: p1._body.next }));
    assert.ok(p2._body.items.slice(0, 10).every((x) => x.category === 'Fashion'), 'page 2 carries on in the first page\'s order');
    const fresh = await call(m.browse, post('me', { seed: 'x' }));
    assert.strictEqual(fresh._body.items[0].category, 'Home', 'a new visit uses the new interests');
  });
  it('MARKET-5: by category and kind of shop; search with words; the categories that have something; a bad cursor or one of another request is refused with words for it', async () => {
    const db = world(20, (i) => ({ category: i < 5 ? 'Phones' : 'Home', title: i === 3 ? 'Samsung Galaxy' : 'Blue kettle', isPageShop: i === 7, pageId: i === 7 ? 'pg2' : null }), { 'pages/pg2': { ownerId: 's0' } });
    const m = buildMarketModule(db);
    assert.strictEqual((await call(m.browse, post('b', { category: 'phones' })))._body.items.length, 5);
    assert.deepStrictEqual(ids(await call(m.browse, post('b', { shop: 'pages' }))), [pid(7)]);
    assert.deepStrictEqual(ids(await call(m.search, post('b', { q: 'sams' }))), [pid(3)]);
    assert.deepStrictEqual((await call(m.categories, get('b')))._body.categories, [{ name: 'Home', count: 15 }, { name: 'Phones', count: 5 }]);
    const bad = await call(m.browse, post('b', { cursor: 'nonsense' }));
    assert.deepStrictEqual([bad._status, bad._body.message], [400, 'This list has changed. Please start again from the top.']);
    const p1 = await call(m.browse, post('b', { limit: 5 }));
    assert.strictEqual((await call(m.browse, post('somebody-else', { cursor: p1._body.next })))._status, 400, 'another person\'s cursor');
    assert.strictEqual((await call(m.search, post('b', { q: 'kettle', cursor: p1._body.next })))._status, 400, 'a browse cursor in a search');
  });
});

describe('The marketplace routes: a shop, and my own listings', () => {
  const shopWorld = () => world(6, (i) => ({ sellerId: i < 4 ? 'ada' : 'pgowner', isActive: i !== 1, isPageShop: i >= 4, pageId: i >= 4 ? 'pg1' : null }), {
    'pages/pg1': { ownerId: 'pgowner' }, 'pages/pg1/team/roster': { adminIds: ['pgadmin'], editorIds: ['pgeditor'] } });

  it('SHOPROUTE-1: a person\'s shop, as visitors see it: no paused listing, newest first, how many; a Page\'s shop likewise; an id that is not one is refused', async () => {
    const m = buildMarketModule(shopWorld());
    const r = await call(m.seller, get('visitor', {}, { id: 'ada' }));
    assert.deepStrictEqual([ids(r), r._body.total], [[pid(3), pid(2), pid(0)], 3]);
    assert.deepStrictEqual(ids(await call(m.page, get('visitor', {}, { id: 'pg1' }))), [pid(5), pid(4)]);
    assert.strictEqual((await call(m.seller, get('visitor', {}, { id: 'a/b' })))._status, 400);
  });
  it('MINE-1: my own listings, paused ones too - and nothing in the request can make them someone else\'s', async () => {
    const m = buildMarketModule(shopWorld());
    assert.deepStrictEqual(ids(await call(m.mine, get('ada'))), [pid(3), pid(2), pid(1), pid(0)]);
    assert.deepStrictEqual(ids(await call(m.mine, get('visitor', { sellerId: 'ada', seller: 'ada' }, { id: 'ada' }))), [], 'asking as ada does not make anyone ada');
  });
  it('MINE-2: a Page\'s listings, paused too, only for its owner and admins - not its editors, not anyone else; an id that is not one is refused', async () => {
    const db = shopWorld(); db._store.set('products/' + pid(4), Object.assign(db._store.get('products/' + pid(4)), { isActive: false }));
    const m = buildMarketModule(db);
    for (const who of ['pgowner', 'pgadmin']) assert.deepStrictEqual(ids(await call(m.mine, get(who, { page: 'pg1' }))), [pid(5), pid(4)], who);
    for (const who of ['pgeditor', 'stranger', 'ada']) assert.strictEqual((await call(m.mine, get(who, { page: 'pg1' })))._status, 403, who);
    assert.strictEqual((await call(m.mine, get('pgowner', { page: 'no-such-page' })))._status, 403);
    assert.strictEqual((await call(m.mine, get('pgowner', { page: 'a/b' })))._status, 400);
  });
});

describe('The marketplace routes: when the index cannot answer, nothing unchecked is handed out', () => {
  it('UNREADY-1: who-may-sell cannot be read -> 503 with Retry-After, no list; once it can be read, the list', async () => {
    const db = world(10), realGetAll = db.getAll; let down = true;
    db.getAll = async (...a) => { if (down) throw new Error('UNAVAILABLE'); return realGetAll(...a); };
    const m = buildMarketModule(db);
    const r = await quiet(() => call(m.browse, post('buyer', {})));
    assert.deepStrictEqual([r._status, r._headers['Retry-After'], r._body.items], [503, '15', undefined]);
    for (const route of [m.search, m.categories, m.seller, m.mine]) assert.strictEqual((await quiet(() => call(route, makeReq('buyer', { q: 'kettle' }, { query: {}, params: { id: 's1' } }))))._status, 503);
    down = false;
    await new Promise((done) => setTimeout(done, 5200));   // the look-up is tried again after 5 seconds
    assert.strictEqual(ids(await call(m.browse, post('buyer', {}))).length, 10);
  });
  it('UNREADY-2: the day\'s limit on full reads is reached (in the database, so a restart does not reset it) -> 503, and the listings are not read at all', async () => {
    const day = new Date().toISOString().slice(0, 10);
    const db = world(10, () => ({}), { ['market_state/fills_' + day]: { fills: 48 } }), m = buildMarketModule(db);
    const r = await quiet(() => call(m.browse, post('buyer', {})));
    assert.strictEqual(r._status, 503);
    assert.strictEqual(db.liveQueries.length, 0, 'no live query was started');
    const a = await call(m.adminMarket, get('admin'));
    assert.deepStrictEqual([a._body.usable, a._body.why, a._body.fullReadsToday, a._body.fullReadsPerDayMost], [false, 'paused: the limit on full reads in a day is reached', 48, 48]);
  });
  it('UNREADY-3: restarts are counted: each new server that fills adds one to the day\'s count, and the one past the limit does not fill', async () => {
    const db = world(5), day = new Date().toISOString().slice(0, 10);
    db._store.set('market_state/fills_' + day, { fills: 46 });
    for (const expected of [200, 200, 503]) assert.strictEqual((await quiet(() => call(buildMarketModule(db).browse, post('buyer', {}))))._status, expected);
    assert.deepStrictEqual([db._store.get('market_state/fills_' + day).fills, db.liveQueries.length], [48, 2]);
  });
  it('UNREADY-4: the live query fails before its first snapshot -> 503 within the wait, not a request that hangs', async () => {
    const db = world(5), m = buildMarketModule(db);
    const realCollection = db.collection;
    db.collection = (name) => { const q = realCollection(name); if (name !== 'products') return q; const chain = new Proxy(q, { get: (t, k) => (k === 'onSnapshot' ? (next, fail) => { setImmediate(() => fail(new Error('PERMISSION_DENIED'))); return () => {}; } : typeof t[k] === 'function' ? (...a) => { t[k](...a); return chain; } : t[k]) }); return chain; };
    const started = Date.now();
    const r = await quiet(() => call(m.browse, post('buyer', {})));
    assert.strictEqual(r._status, 503);
    assert.ok(Date.now() - started < 2000, 'answered in ' + (Date.now() - started) + ' ms');
  });
});

describe('The marketplace routes: the admin changes who may sell', () => {
  it('ADMINCHANGE-1: banned on this server -> out of every list at once, and the number the other servers watch goes up; restored -> back once their record has been read', async () => {
    const db = world(14), m = buildMarketModule(db);
    const has = async (seller) => (await call(m.browse, post('buyer', {})))._body.items.some((x) => x.sellerId === seller);
    assert.strictEqual(await has('s3'), true);
    db._store.set('users/s3', { banned: true });            // what setBan writes...
    await m.marketStandingChanged([{ kind: 'sellers', id: 's3', restricted: true }]);   // ...then this
    assert.strictEqual(await has('s3'), false);
    assert.strictEqual(db._store.get('market_state/standing').v, 1);
    db._store.set('users/s3', { banned: false, sellingDisabled: true });   // the ban lifted, selling still off
    await m.marketStandingChanged([{ kind: 'sellers', id: 's3', restricted: false }]);
    await new Promise((done) => setImmediate(done));
    assert.strictEqual(await has('s3'), false, 'the record is read again: selling is still off');
    db._store.set('users/s3', { banned: false, sellingDisabled: false });
    await m.marketStandingChanged([{ kind: 'sellers', id: 's3', restricted: false }]);
    await new Promise((done) => setImmediate(done));
    assert.strictEqual(await has('s3'), true);
    assert.strictEqual(db._store.get('market_state/standing').v, 3);
  });
  it('ADMINCHANGE-2: a listing that arrives later through the live query is shown once its seller has been looked up - and never if they may not sell', async () => {
    const db = world(3, () => ({ sellerId: 'a' }), { 'users/crook': { banned: true } }), m = buildMarketModule(db);
    await call(m.browse, post('buyer', {}));
    db.liveQueries[0].changes([['added', 'pnew', item(50, { sellerId: 'newcomer' })], ['added', 'pbad', item(51, { sellerId: 'crook' })], ['removed', pid(0), {}]]);
    await new Promise((done) => setImmediate(done)); await new Promise((done) => setImmediate(done));
    assert.deepStrictEqual(ids(await call(m.browse, post('buyer', {}))).sort(), ['pnew', pid(1), pid(2)].sort());
  });
});
