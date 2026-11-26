'use strict';
// Which listings the server works with, once there are more of them than one request reads.
//
// A listing's document id is prod_<the time it was made, in ms>. A Firestore query with no orderBy()
// returns documents "in ascending order by document ID" (Firebase, "Order and limit data") - so the
// two places below that read listings with a bare limit() were reading the OLDEST ones:
//   - feedCandidates('products'), the pool the ranked feed and "similar items" pick from: past 300
//     listings nothing newer was ever picked for anyone, while every phone holds the NEWEST ones;
//   - GET /api/admin/products: past 100 listings the admin could not see, or remove, anything newer.
//
// These tests run the REAL functions and routes (../support/catalogModule.js). MOCKED: Firestore is a
// stand-in with db.realOrder on, so it orders the way real Firestore does - which is the point here.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildCatalogModule } = require('../support/catalogModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');

const T0 = 1764000000000;
const pid = (n) => `prod_${T0 + n * 1000}`;   // listing n was made n seconds after listing 0
// n listings, oldest first; `over(i)` gives listing i's own fields
function listings(n, over = () => ({})) {
  const docs = {};
  for (let i = 0; i < n; i++) docs[`products/${pid(i)}`] = Object.assign({ title: `Item ${i}`, category: 'Electronics', priceNgn: 1000 + i, stock: 5, sellerId: `seller${i % 7}`, sellerName: `Shop ${i % 7}`, rating: 0, soldCount: 0, createdAt: T0 + i * 1000, isActive: true }, over(i));
  return docs;
}
const world = (docs) => { const db = makeMockFirestore(docs); db.realOrder = true; return db; };
const feedIds = async (mod, uid = 'buyer') => { const res = makeRes(); await mod.productFeed(makeReq(uid, {}), res); assert.strictEqual(res._status, 200); return res._body.items.map((i) => i.id); };

describe('The listings the server picks from are the newest ones', () => {
  it('ORDER-1: the Firestore stand-in really orders the way Firestore does: no orderBy() is by document id - the OLDEST listings here', async () => {
    const db = world(listings(520));
    const bare = (await db.collection('products').limit(300).get()).docs.map((d) => d.id);
    assert.strictEqual(bare[0], pid(0));
    assert.strictEqual(bare[299], pid(299));
    const newest = (await db.collection('products').orderBy('createdAt', 'desc').limit(300).get()).docs.map((d) => d.id);
    assert.strictEqual(newest[0], pid(519));
    assert.strictEqual(newest[299], pid(220));
  });

  it('ORDER-2: with 520 listings the pool is the newest 500 - the 20 oldest are the ones left out', async () => {
    const mod = buildCatalogModule(world(listings(520)));
    const pool = (await mod.feedCandidates('products')).map((p) => p.id);
    assert.strictEqual(mod.PRODUCT_FEED_WINDOW, 500);
    assert.strictEqual(pool.length, 500);
    assert.strictEqual(pool[0], pid(519), 'the newest listing comes first');
    assert.ok(pool.includes(pid(20)) && !pool.includes(pid(19)), 'listings 20..519 are in, 0..19 are not');
  });

  it('ORDER-3: a listing made after 300 others exist is offered to people (it never was before)', async () => {
    // 400 listings; only the newest one has anything left to sell
    const mod = buildCatalogModule(world(listings(400, (i) => ({ stock: i === 399 ? 3 : 0 }))));
    assert.deepStrictEqual(await feedIds(mod), [pid(399)]);
  });

  it('ORDER-4: "similar items" for a new listing are found among the new listings', async () => {
    const docs = listings(400, (i) => ({ category: i >= 395 ? 'Fashion' : 'Electronics' }));
    const mod = buildCatalogModule(world(docs));
    const res = makeRes(); await mod.similar(makeReq('buyer', {}, { params: { id: pid(399) } }), res);
    assert.deepStrictEqual(res._body.items.map((i) => i.id).sort(), [pid(395), pid(396), pid(397), pid(398)]);
  });

  it('ORDER-5: the feed still leaves out what it always left out: nothing in stock, paused by the seller, the person\'s own', async () => {
    const docs = listings(6, (i) => ({ sellerId: 's' + i }));
    docs[`products/${pid(1)}`].stock = 0;
    docs[`products/${pid(2)}`].isActive = false;
    docs[`products/${pid(3)}`].sellerId = 'buyer';
    assert.deepStrictEqual((await feedIds(buildCatalogModule(world(docs)))).sort(), [pid(0), pid(4), pid(5)]);
  });

  it('ORDER-6: listings of a banned seller, and of one whose selling the admin switched off, are not offered to anyone', async () => {
    const docs = listings(6, (i) => ({ sellerId: 's' + i }));
    docs['users/s1'] = { banned: true };
    docs['users/s2'] = { sellingDisabled: true };
    docs['users/s3'] = { banned: false, sellingDisabled: false };
    const mod = buildCatalogModule(world(docs));
    assert.deepStrictEqual([...(await mod.sellersNotSelling())].sort(), ['s1', 's2']);
    assert.deepStrictEqual((await feedIds(mod)).sort(), [pid(0), pid(3), pid(4), pid(5)]);
  });

  it('ORDER-6b: if the list of such sellers cannot be read, the feed still works', async () => {
    const db = world(listings(4, (i) => ({ sellerId: 's' + i })));
    const realCollection = db.collection.bind(db);
    const failing = new Proxy({}, { get: (_, name) => (name === 'get' ? async () => { throw new Error('UNAVAILABLE'); } : () => failing) });
    db.collection = (name) => (name === 'users' ? failing : realCollection(name));
    assert.strictEqual((await feedIds(buildCatalogModule(db))).length, 4);
  });

  it('ORDER-7: at most three listings of one seller in an answer, however many that seller has', async () => {
    const mod = buildCatalogModule(world(listings(60, (i) => ({ sellerId: i < 50 ? 'bigshop' : 's' + i }))));
    const res = makeRes(); await mod.productFeed(makeReq('buyer', {}), res);
    const pool = await mod.feedCandidates('products');
    const bySeller = {}; for (const it of res._body.items) { const s = pool.find((p) => p.id === it.id).sellerId; bySeller[s] = (bySeller[s] || 0) + 1; }
    assert.strictEqual(bySeller.bigshop, 3);
    assert.strictEqual(res._body.items.length, 13);
  });
});

describe('The admin\'s list of listings: newest first, a page at a time', () => {
  const page = async (mod, query) => { const res = makeRes(); await mod.adminProducts(makeReq('admin1', {}, { query: query || {} }), res); return res; };

  it('ADMINLIST-1: the first page is the 50 newest; "next" carries on from the last one; the pages meet with no gap and no repeat', async () => {
    const mod = buildCatalogModule(world(listings(120)));
    const p1 = (await page(mod))._body;
    assert.strictEqual(p1.products.length, 50);
    assert.strictEqual(p1.products[0].id, pid(119));
    assert.strictEqual(p1.next, pid(70));
    const p2 = (await page(mod, { after: p1.next }))._body;
    assert.deepStrictEqual([p2.products[0].id, p2.products[49].id, p2.next], [pid(69), pid(20), pid(20)]);
    const p3 = (await page(mod, { after: p2.next }))._body;
    assert.strictEqual(p3.products.length, 20);
    assert.strictEqual(p3.products[19].id, pid(0));
    assert.strictEqual(p3.next, '', 'the oldest listing has been shown: nothing more');
    const all = [...p1.products, ...p2.products, ...p3.products].map((p) => p.id);
    assert.strictEqual(new Set(all).size, 120);
  });

  it('ADMINLIST-1b: exactly one page of listings -> no "next"', async () => {
    const b = (await page(buildCatalogModule(world(listings(50)))))._body;
    assert.deepStrictEqual([b.products.length, b.next], [50, '']);
  });

  it('ADMINLIST-2: each listing says whether its seller paused it and when it was listed', async () => {
    const docs = listings(2); docs[`products/${pid(0)}`].isActive = false;
    const b = (await page(buildCatalogModule(world(docs))))._body;
    assert.deepStrictEqual(b.products.map((p) => [p.id, p.isActive, p.createdAt]), [[pid(1), true, T0 + 1000], [pid(0), false, T0]]);
  });

  it('ADMINLIST-3: a search finds a listing by a word of its title, by its seller\'s name, by the seller\'s id or by its own id - in any letter case, every word needed', async () => {
    const docs = listings(30);
    docs[`products/${pid(4)}`].title = 'Blue Samsung phone';
    docs[`products/${pid(9)}`].title = 'Blue kettle';
    for (const i of [2, 11, 20]) docs[`products/${pid(i)}`].sellerName = 'Kano Fabrics';
    const mod = buildCatalogModule(world(docs));
    const ids = async (q) => (await page(mod, { q }))._body.products.map((p) => p.id);
    assert.deepStrictEqual(await ids('BLUE'), [pid(9), pid(4)]);
    assert.deepStrictEqual(await ids('blue phone'), [pid(4)]);
    assert.deepStrictEqual(await ids(pid(17)), [pid(17)]);
    assert.deepStrictEqual(await ids('kano  fabrics'), [pid(20), pid(11), pid(2)]);
    assert.deepStrictEqual(await ids('seller5'), [pid(26), pid(19), pid(12), pid(5)]);
    assert.deepStrictEqual(await ids('nothing-like-this'), []);
  });

  it('ADMINLIST-4: a search says when it has read everything - and when it has not', async () => {
    const docs = listings(2100); docs[`products/${pid(0)}`].title = 'The one and only walrus';   // the OLDEST listing
    const mod = buildCatalogModule(world(docs));
    const first = (await page(mod, { q: 'walrus' }))._body;
    assert.deepStrictEqual([first.products.length, first.searchedAll, first.read], [0, false, 2000]);
    assert.strictEqual(first.next, pid(100), 'it stopped 2,000 listings back, and can carry on from there');
    const second = (await page(mod, { q: 'walrus', after: first.next }))._body;
    assert.deepStrictEqual([second.products.map((p) => p.id), second.searchedAll, second.next], [[pid(0)], true, '']);
    const none = (await page(buildCatalogModule(world(listings(30))), { q: 'walrus' }))._body;
    assert.deepStrictEqual([none.products.length, none.searchedAll, none.next], [0, true, '']);
  });

  it('ADMINLIST-5: a cursor that is not an id, or names a listing that is gone, is refused with words for it', async () => {
    const mod = buildCatalogModule(world(listings(3)));
    assert.strictEqual((await page(mod, { after: 'a/b' }))._status, 400);
    const gone = await page(mod, { after: 'prod_1' });
    assert.strictEqual(gone._status, 400);
    assert.match(gone._body.message, /no longer there/);
  });

  it('ADMINLIST-6: nothing is written by looking', async () => {
    const db = world(listings(60)); const before = JSON.stringify([...db._store]);
    const mod = buildCatalogModule(db);
    await page(mod); await page(mod, { q: 'item 5' }); await mod.productFeed(makeReq('buyer', {}), makeRes());
    assert.strictEqual(JSON.stringify([...db._store]), before);
  });
});
