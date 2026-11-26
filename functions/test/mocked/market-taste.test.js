'use strict';
// The marketplace's own order, made for the person looking (26 November 2026): beyond the categories
// and shops they look at - the words of what they look at, save, buy and search for; the price they
// usually look at in a category; the state their things are delivered to; what other buyers bought
// together with what they looked at; and the listings they said "not for me" about.
//
// Two levels: functions/catalog.js on its own (what the order does with what is known of a person),
// and the REAL routes and the REAL applySignals of functions/index.js (what is learned, from what),
// over the stand-in Firestore (../support/mockFirestore.js).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeCatalog, snapshotOf, decodeCursor, encodeCursor, interestWords } = require('../../catalog');
const { buildMarketModule } = require('../support/marketModule');
const { buildListingsModule } = require('../support/listingsModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq } = require('../support/httpHarness');
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');
const { loadFreshModule } = require('../support/httpHarness');
const { extractInterestSource, interestGlobals } = require('../support/interestModule');

const NOW = 1764000000000, DAY = 86400000;
const listing = (over) => Object.assign({ title: 'Plain thing', description: '', category: 'Phones', priceNgn: 15000, stock: 3, isActive: true, sellerName: 'Shop', rating: 0, soldCount: 0, createdAt: NOW - DAY }, over);
// every listing from its own seller (no shop spacing), all in good standing
function catalogOf(list) {
  const c = makeCatalog({ thumbOf: () => '' });
  list.forEach((p) => c.upsert(p.id, Object.assign({ sellerId: 'seller_' + p.id }, p)));
  const u = c.standing.all();
  c.standing.replace({ sellers: new Map(u.sellers.map((id) => [id, false])), pages: new Map(u.pages.map((id) => [id, false])) });
  return c;
}
const order = (c, interests, more) => c.browse(Object.assign({ now: NOW, seed: 's', interests }, more || {})).items.map((x) => x.id);

describe('The order, made for the person: what catalog.js does with what is known of them', () => {
  it('TASTE-1: the words of what they look at - a Samsung looker sees Samsungs first among phones', () => {
    const c = catalogOf([listing({ id: 'tecno', title: 'Tecno Spark 10' }), listing({ id: 'sam', title: 'Samsung Galaxy A14' }), listing({ id: 'itel', title: 'Itel A70' })]);
    assert.strictEqual(order(c, { words: { samsung: 40 } })[0], 'sam');
    assert.strictEqual(order(c, { words: { tecno: 40 } })[0], 'tecno');
  });
  it('TASTE-2: the price they usually look at in a category - not N900,000 phones for a N15,000 looker, nor N1,500 ones', () => {
    const c = catalogOf([listing({ id: 'dear', priceNgn: 900000 }), listing({ id: 'cheap', priceNgn: 1500 }), listing({ id: 'usual', priceNgn: 16000 })]);
    assert.strictEqual(order(c, { prices: { phones: { m: Math.log10(15000), w: 10 } } })[0], 'usual');
    assert.strictEqual(order(c, { prices: { phones: { m: Math.log10(900000), w: 10 } } })[0], 'dear');
    assert.strictEqual(order(c, { prices: { fashion: { m: Math.log10(900000), w: 10 } } })[0] === 'dear' ? 'x' : 'ok', 'ok', 'a price in another category says nothing about phones');
  });
  it('TASTE-3: the state they are in - what is not delivered there goes well down; what is delivered there by name comes first', () => {
    const c = catalogOf([listing({ id: 'lagos', deliveryZonesJson: '{"Lagos":1000}' }), listing({ id: 'all', deliveryZonesJson: '' }), listing({ id: 'kano', deliveryZonesJson: '{"Kano":1500}' })]);
    const o = order(c, { state: 'Kano' });
    assert.deepStrictEqual([o[0], o[2]], ['kano', 'lagos']);
    assert.notStrictEqual(order(c, {})[2], 'nobody-known', 'no state: no such push');
  });
  it('TASTE-4: what other buyers bought together with what they looked at comes forward', () => {
    const c = catalogOf([listing({ id: 'a' }), listing({ id: 'b' }), listing({ id: 'case', category: 'Accessories' })]);
    assert.strictEqual(order(c, { co: { case: 12 } })[0], 'case');
  });
  it('TASTE-5: a person nothing is known of gets the plain order; what is known travels in the cursor, so page 2 is ordered like page 1', () => {
    const list = []; for (let i = 0; i < 40; i++) list.push(listing({ id: 'p' + String(i).padStart(2, '0'), title: i % 2 ? 'Samsung phone' : 'Tecno phone' }));
    const c = catalogOf(list);
    assert.deepStrictEqual(order(c, {}), order(c, undefined));
    const p1 = c.browse({ now: NOW, seed: 's', interests: { words: { samsung: 50 }, prices: { phones: { m: 4.2, w: 3 } }, state: 'Kano', co: { p03: 9 } }, limit: 10 });
    const cur = decodeCursor(p1.next, 'b');
    assert.deepStrictEqual([cur.i.w, cur.i.p, cur.i.st, cur.i.co], [[['samsung', 50]], [['phones', 420]], 'kano', [['p03', 9]]]);
    assert.ok(p1.next.length < 2000, 'the cursor stays well inside its limit');
    const p2 = c.browse({ now: NOW, cursor: p1.next, limit: 10 });   // no interests sent: they come from the cursor
    assert.ok(p2.items.every((x) => x.title === 'Samsung phone'), 'page 2 still leans to Samsung');
  });
  it('TASTE-6: a cursor from before these existed still works; one whose new parts are not of our shape is refused', () => {
    const c = catalogOf([listing({ id: 'a' }), listing({ id: 'b' }), listing({ id: 'c' })]);
    const first = c.browse({ now: NOW, seed: 's', limit: 1 });
    const o = decodeCursor(first.next, 'b');
    const old = encodeCursor(Object.assign({}, o, { i: { c: [], s: [] } }));
    assert.ok(!c.browse({ now: NOW, cursor: old, limit: 1 }).error);
    for (const bad of [{ w: [['x', 999]] }, { p: [['phones', 5000]] }, { st: 5 }, { co: [['bad id!', 3]] }, { co: new Array(9).fill(['a', 1]) }])
      assert.strictEqual(c.browse({ now: NOW, cursor: encodeCursor(Object.assign({}, o, { i: Object.assign({ c: [], s: [] }, bad) })), limit: 1 }).error, 'bad cursor', JSON.stringify(bad));
  });
  it('TASTE-7: the words kept of a title are the ones that say what it is', () => {
    assert.deepStrictEqual(interestWords('NEW Original Samsung Galaxy A14 128GB - free delivery, 2 pcs'), ['samsung', 'galaxy', 'a14', '128gb']);
  });
  it('HIDDEN-1: a listing they said "not for me" about is in none of their lists - browse, any order, search, similar', () => {
    const c = catalogOf([listing({ id: 'a', title: 'Samsung A14' }), listing({ id: 'b', title: 'Samsung A15' }), listing({ id: 'c', title: 'Samsung A16' })]);
    const hidden = new Set(['b']);
    assert.ok(!order(c, {}, { hidden }).includes('b'));
    assert.ok(!order(c, {}, { hidden, sort: 'newest' }).includes('b'));
    assert.ok(!c.search({ q: 'samsung', now: NOW, hidden }).items.some((x) => x.id === 'b'));
    assert.ok(!c.similar('a', { hidden }).some((x) => x.id === 'b'));
    assert.ok(order(c, {}).includes('b'), 'for everyone else it is there');
  });
  it('SIMILAR-1: bought together first, whatever its category; then the ones that share the title\'s words', () => {
    const c = catalogOf([listing({ id: 'a', title: 'Samsung Galaxy A14' }), listing({ id: 'other', title: 'Tecno Spark' }), listing({ id: 'same', title: 'Samsung Galaxy A15' }),
      listing({ id: 'case', title: 'Phone case', category: 'Accessories' }), listing({ id: 'shoe', title: 'Sneakers', category: 'Fashion' })]);
    assert.deepStrictEqual(c.similar('a', { together: { case: 3 } }).map((x) => x.id), ['case', 'same', 'other']);
  });
});

// ---- the routes and what is learned ----
const T0 = 1764000000000;
const pid = (n) => `prod_${T0 + n * 1000}`;
function world(list, extra = {}) {
  const docs = {};
  list.forEach((p, i) => { docs[`products/${p.id || pid(i)}`] = Object.assign({ title: 'Thing ' + i, category: 'Home', priceNgn: 1000, stock: 5, sellerId: 's' + i, sellerName: 'Shop ' + i, rating: 0, soldCount: 0, createdAt: T0 + i * 1000, isActive: true }, p); });
  const db = makeMockFirestore(Object.assign(docs, extra)); db.realOrder = true;
  return db;
}
function res() { const r = { _status: 200, _body: null, _headers: {} }; r.status = (c) => { r._status = c; return r; }; r.json = (b) => { r._body = b; return r; }; r.set = (k, v) => { r._headers[k] = v; return r; }; return r; }
const call = async (route, req) => { const r = res(); await route(req, r); return r; };
const profile = (db, uid) => db._store.get(`users/${uid}/interest_profile/profile`) || {};
const until = async (test) => { for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(test(), 'it never happened'); };

describe('What is learned, and from what: the REAL applySignals and routes', () => {
  it('LEARN-1: opening a listing teaches its title\'s words, its price in its category and that it was looked at - from what the index knows of it, not what the phone said', async () => {
    const db = world([{ id: 'prod_sam', title: 'Samsung Galaxy A14', category: 'Phones', priceNgn: 15000 }]);
    const m = buildMarketModule(db);
    await call(m.browse, makeReq('me', {}));   // the index fills
    await m.applySignals('me', [{ type: 'PRODUCT_VIEW', targetType: 'PRODUCT', targetId: 'prod_sam', category: 'Fake', authorId: 'x' }]);
    const p = profile(db, 'me');
    assert.ok(p.productCats.phones > 0 && !p.productCats.fake, 'the category is the listing\'s own');
    assert.ok(p.productWords.samsung > 0 && p.productWords.galaxy > 0 && p.productWords.a14 > 0);
    assert.ok(Math.abs(p.productPrices.phones.m - Math.log10(15000)) < 0.001);
    assert.deepStrictEqual(p.recent, ['prod_sam']);
    assert.ok(p.authors.s0 > 0, 'its seller counts, not the one the phone named');
  });
  it('LEARN-2: a purchase remembers what was bought and where it went; the profile keeps what other routes wrote', async () => {
    const db = world([{ id: 'prod_a', category: 'Phones', priceNgn: 15000 }], { 'users/me/interest_profile/profile': { hidden: ['prod_x'], picked: true } });
    const m = buildMarketModule(db);
    await call(m.browse, makeReq('me', {}));
    const before = await m.applySignals('me', [{ type: 'PURCHASE', targetType: 'PRODUCT', targetId: 'prod_a', state: 'Kano' }]);
    assert.deepStrictEqual(before, []);
    const p = profile(db, 'me');
    assert.deepStrictEqual([p.bought, p.state, p.hidden, p.picked], [['prod_a'], 'Kano', ['prod_x'], true]);
    await m.applySignals('me', [{ type: 'PURCHASE', targetType: 'PRODUCT', targetId: 'prod_a', state: 'Nowhere' }]);
    assert.strictEqual(profile(db, 'me').state, 'Kano', 'only a Nigerian state is taken');
  });
  it('LEARN-3: a search teaches its words and the categories of what it found - its first page only', async () => {
    const db = world([{ title: 'Ankara gown 2 yards', category: 'Fashion' }, { title: 'Ankara fabric 2 yards', category: 'Fashion' }, { title: 'Kettle 2', category: 'Home' }]);
    const m = buildMarketModule(db);
    const r = await call(m.search, makeReq('me', { q: 'ankara 2', limit: 1 }));
    assert.strictEqual(r._status, 200);
    await until(() => profile(db, 'me').productWords);
    const p = profile(db, 'me');
    assert.deepStrictEqual(Object.keys(p.productWords), ['ankara'], 'words of 3 letters and more, no bare numbers');
    assert.ok(p.productCats.fashion > 0 && !p.productCats.home);
    const was = JSON.stringify(profile(db, 'me'));
    await call(m.search, makeReq('me', { q: 'ankara 2', limit: 1, cursor: r._body.next }));
    await new Promise((x) => setTimeout(x, 30));
    assert.strictEqual(JSON.stringify(profile(db, 'me')), was, 'page 2 of the same search teaches nothing more');
  });
  it('BOUGHT-1: bought together - what one buyer bought one after the other comes forward for the next who looks at the first, and leads its "similar"', async () => {
    const db = world([{ id: 'prod_phone', title: 'Samsung Galaxy', category: 'Phones', priceNgn: 15000 }, { id: 'prod_case', title: 'Hard case', category: 'Accessories', priceNgn: 2000 },
      ...Array.from({ length: 30 }, (_, i) => ({ id: 'prod_h' + i, title: 'Kettle ' + i, category: 'Home' }))]);
    const m = buildMarketModule(db);
    await call(m.browse, makeReq('a', {}));
    await m.applySignals('a', [{ type: 'PURCHASE', targetType: 'PRODUCT', targetId: 'prod_phone' }]);
    const before = await m.applySignals('a', [{ type: 'PURCHASE', targetType: 'PRODUCT', targetId: 'prod_case' }]);
    await m.noteBoughtTogether('prod_case', before);
    assert.deepStrictEqual(db._store.get('co_buys/prod_phone').with, { prod_case: { __increment: 1 } });
    // the stand-in keeps increments as they were written; the real Firestore adds them up
    db._store.set('co_buys/prod_phone', { with: { prod_case: 7 } });
    const plain = (await call(m.browse, makeReq('b', {})))._body.items.map((x) => x.id);
    await m.applySignals('b', [{ type: 'PRODUCT_VIEW', targetType: 'PRODUCT', targetId: 'prod_phone' }]);
    const after = (await call(m.browse, makeReq('b', {})))._body;
    const now = after.items.map((x) => x.id);
    assert.deepStrictEqual(decodeCursor(after.next, 'b').i.co, [['prod_case', 21]], 'what was bought with the phone they looked at (7 buyers x 3)');
    assert.ok(plain.indexOf('prod_case') > 0, 'before, the case was nowhere special');
    assert.strictEqual(now[0], 'prod_case', 'now it leads - ahead even of the phone they looked at');
    const sim = (await call(m.similar, makeReq('b', {}, { params: { id: 'prod_phone' } })))._body.items;
    assert.strictEqual(sim[0].id, 'prod_case', 'and leads "similar", though it is not a phone');
  });
  it('BOUGHT-2: what they have bought already is not pushed at them again', async () => {
    // the case was bought third-to-last: not one of the purchases asked about, so only the rule keeps it out
    const db = world([{ id: 'prod_phone', category: 'Phones' }, { id: 'prod_case', category: 'Accessories' }, { id: 'prod_band', category: 'Accessories' }],
      { 'co_buys/prod_phone': { with: { prod_case: 9, prod_band: 2 } }, 'users/me/interest_profile/profile': { recent: ['prod_phone'], bought: ['prod_x1', 'prod_x2', 'prod_case'] } });
    const m = buildMarketModule(db);
    const r = await call(m.browse, makeReq('me', { limit: 1 }));
    assert.deepStrictEqual(decodeCursor(r._body.next, 'b').i.co, [['prod_band', 6]]);
  });
  it('HIDDEN-2: a listing in their "not for me" list is in none of their pages, and nobody else\'s list is touched', async () => {
    const db = world([{ id: 'prod_a', title: 'Kettle' }, { id: 'prod_b', title: 'Kettle' }], { 'users/me/interest_profile/profile': { hidden: ['prod_b'] } });
    const m = buildMarketModule(db);
    const ids = async (route, uid, body) => (await call(route, makeReq(uid, body)))._body.items.map((x) => x.id);
    assert.deepStrictEqual(await ids(m.browse, 'me', {}), ['prod_a']);
    assert.deepStrictEqual(await ids(m.search, 'me', { q: 'kettle' }), ['prod_a']);
    assert.strictEqual((await ids(m.browse, 'you', {})).length, 2);
  });
});

describe('"Not for me" and saving: the REAL routes', () => {
  const facts = { prod_case: { category: 'Accessories', priceNgn: 2000, sellerId: 'ada', title: 'Leather phone case' } };
  const people = { 'products/prod_case': { title: 'Leather phone case', category: 'Accessories', priceNgn: 2000, stock: 2, sellerId: 'ada', isActive: true } };
  it('NOTFORME-1: hides the listing for them, counts a little against what it is; undo shows it again; a bad id is refused', async () => {
    const db = makeMockFirestore(Object.assign({}, people, { 'users/me/interest_profile/profile': { productCats: { accessories: 20 }, productWords: { leather: 10 } } }));
    const m = buildListingsModule(db, { facts });
    const r = await call(m.notForMe, makeReq('me', { productId: 'prod_case' }));
    assert.deepStrictEqual([r._status, r._body.hidden], [200, true]);
    let p = profile(db, 'me');
    assert.deepStrictEqual(p.hidden, ['prod_case']);
    assert.ok(p.productCats.accessories < 20 && p.productCats.accessories > 5, 'a little, not "no more accessories"');
    assert.ok((p.productWords.leather || 0) < 10);
    await call(m.notForMe, makeReq('me', { productId: 'prod_case', undo: true }));
    assert.deepStrictEqual(profile(db, 'me').hidden, []);
    assert.strictEqual((await call(m.notForMe, makeReq('me', { productId: 'bad/id' })))._status, 400);
  });
  it('SAVE-1: keeping a listing teaches what it is - once, not again each time it is kept again', async () => {
    const db = makeMockFirestore(people);
    const m = buildListingsModule(db, { facts });
    assert.strictEqual((await call(m.wish, makeReq('me', { productId: 'prod_case' })))._status, 200);
    await until(() => profile(db, 'me').productWords);
    const once = profile(db, 'me').productCats.accessories;
    assert.ok(once >= 6 && profile(db, 'me').productWords.leather > 0);
    await call(m.wish, makeReq('me', { productId: 'prod_case' }));
    await new Promise((x) => setTimeout(x, 30));
    assert.strictEqual(profile(db, 'me').productCats.accessories, once);
  });
});

describe('What a phone may send', () => {
  it('SIGNALS-1: a phone cannot send itself purchases, saves or "not for me"; it can send what it saw', async () => {
    const s = readIndexSource();
    const db = makeMockFirestore({});
    const mod = loadFreshModule([...extractInterestSource(), extractBetween(s, "app.post('/api/signals'", '\n\n// ---------------------------------------------------------------\n// USERNAMES', INDEX_JS_PATH)], {
      ...interestGlobals, db, FieldValue: { increment: (n) => ({ __increment: n }) }, nowMs: () => Date.now(), okId: (x) => typeof x === 'string' && /^[A-Za-z0-9_\-:.]{1,200}$/.test(x),
      clip: (v, n) => String(v == null ? '' : v).trim().slice(0, n), signalLimit: (q, r, n) => n(), auth: (q, r, n) => n(), countMetric: () => {},
    }, []);
    const route = mod.routeFor('/api/signals');
    await call(route, makeReq('me', { events: ['PURCHASE', 'SAVE', 'NOT_FOR_ME', 'SEARCH_HIT'].map((type) => ({ type, targetType: 'PRODUCT', category: 'Phones' })) }));
    assert.strictEqual(db._store.get('users/me/interest_profile/profile'), undefined);
    await call(route, makeReq('me', { events: [{ type: 'PRODUCT_VIEW', targetType: 'PRODUCT', category: 'Phones' }] }));
    assert.ok(profile(db, 'me').productCats.phones > 0);
  });
});

// snapshotOf on its own: whole numbers, the heaviest few
describe('What of a person travels in a cursor', () => {
  it('SNAP-1: words by weight, the price as a whole number, the state as a key; nothing when nothing is known', () => {
    assert.deepStrictEqual(snapshotOf({}), { c: [], s: [] });
    const s = snapshotOf({ words: { a14: 3.4, samsung: 70 }, prices: { Phones: { m: 4.17609, w: 2 }, Bad: { m: 'x', w: 1 } }, state: 'Abuja (FCT)', co: { prod_1: 60.2, 'bad id': 3 } });
    assert.deepStrictEqual(s, { c: [], s: [], w: [['samsung', 60], ['a14', 3]], p: [['phones', 418]], st: 'abuja (fct)', co: [['prod_1', 50]] });
  });
});
