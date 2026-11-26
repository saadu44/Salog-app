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
// stand-in with db.realOrder on, so it orders the way real Firestore does - which is the point here -
// and hands back only the fields a query or a lookup asked for, as real Firestore does.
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
    assert.deepStrictEqual([...(await mod.sellersNotSelling(['s0', 's1', 's2', 's3', 's4', 's5']))].sort(), ['s1', 's2']);
    assert.deepStrictEqual((await feedIds(mod)).sort(), [pid(0), pid(3), pid(4), pid(5)]);
  });
});

// The first version of this filter read "everyone who is banned" and "everyone whose selling is off"
// as two lists of at most 300, and took a list it could not read to be empty. An independent review
// (26 November 2026) pointed out both: past 300 restricted people the rest were offered like anyone
// else, and a failed read switched the filter off altogether. Now every seller (and every Page)
// among the candidates is looked up by its own record, and a failed read is a failure: the request
// fails - no unchecked listing is offered, and no older list is brought back in its place.
describe('Sellers who may not sell are filtered out completely, and never by guessing', () => {
  // `restricted` people, each with one listing, then `clean` ones (theirs are the newest listings).
  // `how` says what the restricted ones are: 'banned', 'sellingDisabled', or (left out) one of each in turn.
  const crowd = (restricted, clean, how) => {
    const docs = listings(restricted + clean, (i) => ({ sellerId: 'u' + String(i).padStart(4, '0') }));
    for (let i = 0; i < restricted; i++) docs['users/u' + String(i).padStart(4, '0')] = { [how || (i % 2 ? 'banned' : 'sellingDisabled')]: true };
    for (let i = restricted; i < restricted + clean; i++) docs['users/u' + String(i).padStart(4, '0')] = { fullName: 'Seller ' + i };
    return docs;
  };
  // A database that counts what is read (every query on the listings, every lookup of records) and
  // in which the records of people and of Pages can be made unreadable, the way they are when
  // Firestore cannot be reached - by EVERY way of reading them (a lookup of several records, a query
  // on the collection, one record by itself), so that these tests do not depend on which way the
  // server happens to use. seen.failing = true: people and Pages both; = 'pages': the Pages only.
  const watched = (docs) => {
    const db = world(docs); const seen = { listingQueries: 0, lookups: 0, failing: false };
    const realCollection = db.collection, realGetAll = db.getAll;
    const isDown = (name) => (name === 'users' || name === 'pages') && (seen.failing === true || seen.failing === name);
    const down = () => { throw new Error('UNAVAILABLE'); };
    const unreadable = () => new Proxy({}, { get: (t, prop) => (prop === 'then' ? undefined : prop === 'get' ? async () => down() : () => unreadable()) });
    db.collection = (name) => { if (name === 'products') seen.listingQueries++; return isDown(name) ? unreadable() : realCollection(name); };
    db.getAll = async (...args) => { seen.lookups++; if (args.some((a) => a && a.__path && isDown(a.__path.split('/')[0]))) down(); return realGetAll(...args); };
    db.onGet = async (p) => { if (isDown(p.split('/')[0])) down(); };
    return { db, seen };
  };
  // Date.now() under the test's control while `body` runs
  const withClock = async (body) => { const real = Date.now; const clock = { now: 1764100000000 }; Date.now = () => clock.now; try { return await body(clock); } finally { Date.now = real; } };
  // console.error kept quiet, and kept, while `body` runs
  const quietly = async (body) => { const real = console.error; const said = []; console.error = (...a) => said.push(a.join(' ')); try { await body(); } finally { console.error = real; } return said; };
  const newListing = (db, n, sellerId) => db._store.set('products/' + pid(n), { title: 'Listing ' + n, category: 'Electronics', priceNgn: 1, stock: 9, sellerId, createdAt: T0 + n * 1000, isActive: true });

  // The old lists stopped at 300 EACH - so each kind is taken past 300 by itself, and then both at once.
  for (const how of ['banned', 'sellingDisabled']) {
    it(`FILTER-1 (${how}): 350 sellers with "${how}" - more than the 300 the old list stopped at - and not one of their listings is in the pool`, async () => {
      const docs = crowd(350, 60, how);
      const mod = buildCatalogModule(world(docs));
      const pool = await mod.feedCandidates('products');
      assert.strictEqual(pool.length, 60);
      assert.ok(pool.every((p) => Number(p.sellerId.slice(1)) >= 350), 'only the 60 sellers in good standing');
      assert.strictEqual((await mod.sellersNotSelling(Object.keys(docs).filter((k) => k.startsWith('users/')).map((k) => k.slice(6)))).size, 350);
    });
  }

  it('FILTER-1 (both): 320 banned and 320 with selling switched off, at the same time - the pool is only the sellers in good standing', async () => {
    const mod = buildCatalogModule(world(crowd(640, 60)));   // 700 listings: the newest 500 are 440 restricted sellers' and the 60 others'
    const pool = await mod.feedCandidates('products');
    assert.deepStrictEqual(pool.map((p) => p.sellerId).sort(), Array.from({ length: 60 }, (x, i) => 'u' + String(640 + i).padStart(4, '0')));
  });

  it('FILTER-2: it does not matter how many restricted people there are who are NOT among the candidates: only the candidates\' sellers are looked up', async () => {
    const docs = listings(5, (i) => ({ sellerId: 's' + i }));
    docs['users/s2'] = { banned: true };
    for (let i = 0; i < 1000; i++) docs['users/elsewhere' + i] = { banned: true };   // a thousand banned people with nothing listed
    const db = world(docs); const asked = [];
    const realGetAll = db.getAll.bind(db);
    db.getAll = async (...args) => { asked.push(...args.filter((a) => a && a.__path).map((a) => a.__path)); return realGetAll(...args); };
    const pool = await buildCatalogModule(db).feedCandidates('products');
    assert.deepStrictEqual(pool.map((p) => p.sellerId).sort(), ['s0', 's1', 's3', 's4']);
    assert.deepStrictEqual(asked.sort(), ['users/s0', 'users/s1', 'users/s2', 'users/s3', 'users/s4']);
  });

  it('FILTER-3: sellers are looked up 100 at a time, each once however many listings they have', async () => {
    const docs = listings(480, (i) => ({ sellerId: 'u' + (i % 240) }));
    const db = world(docs); const calls = [];
    const realGetAll = db.getAll.bind(db);
    db.getAll = async (...args) => { calls.push(args.filter((a) => a && a.__path).length); return realGetAll(...args); };
    await buildCatalogModule(db).feedCandidates('products');
    assert.deepStrictEqual(calls, [100, 100, 40]);
  });

  it('FILTER-4: a seller with no record at all is not restricted (as the rules and checkout read it); a listing with no seller on it is offered to nobody', async () => {
    const docs = listings(3, (i) => ({ sellerId: ['ghost', '', 'a/b'][i] }));
    const pool = await buildCatalogModule(world(docs)).feedCandidates('products');
    assert.deepStrictEqual(pool.map((p) => p.sellerId), ['ghost']);
  });

  it('FILTER-5: who may sell cannot be read -> the request fails; no listing that was not checked is offered', async () => {
    const { db, seen } = watched(crowd(2, 4)); seen.failing = true;
    // a fresh server for each of the three, so each one meets the failed lookup itself
    await assert.rejects(buildCatalogModule(db).feedCandidates('products'), /^Error: who may sell could not be checked - UNAVAILABLE$/);
    const said = await quietly(async () => {
      const res = makeRes(); await buildCatalogModule(db).productFeed(makeReq('buyer', {}), res);
      assert.strictEqual(res._status, 500);
      assert.strictEqual(res._body.items, undefined, 'no list of listings in the answer');
      const sim = makeRes(); await buildCatalogModule(db).similar(makeReq('buyer', {}, { params: { id: pid(5) } }), sim);
      assert.strictEqual(sim._status, 500);
      assert.strictEqual(sim._body.items, undefined);
    });
    assert.deepStrictEqual(said, ['feed products who may sell could not be checked - UNAVAILABLE', 'similar who may sell could not be checked - UNAVAILABLE'], 'each failed request says why in the log');
    assert.deepStrictEqual([seen.listingQueries, seen.lookups], [3, 3]);
  });

  it('FILTER-6: a list that was checked is used for as long as the admin set, and no longer: once its time is up and who-may-sell cannot be read, the request fails - the old list is not brought back', async () => withClock(async (clock) => {
    const { db, seen } = watched(crowd(2, 4));
    const mod = buildCatalogModule(db, { settings: { feedCacheSeconds: 60 } });
    const checked = (await mod.feedCandidates('products')).map((p) => p.id);
    assert.strictEqual(checked.length, 4);
    // Inside its 60 seconds the checked list is simply reused: nothing is read, so nothing can fail.
    seen.failing = true; const before = [seen.listingQueries, seen.lookups];
    clock.now += 59999;
    assert.deepStrictEqual((await mod.feedCandidates('products')).map((p) => p.id), checked);
    assert.deepStrictEqual([seen.listingQueries, seen.lookups], before, 'no read at all');
    // Its time is up, and who may sell cannot be read. Not the old list, not an unchecked one: a failure.
    clock.now += 1;
    await assert.rejects(mod.feedCandidates('products'), /who may sell could not be checked - UNAVAILABLE/);
    const said = await quietly(async () => {
      const res = makeRes(); await mod.productFeed(makeReq('buyer', {}), res);
      assert.strictEqual(res._status, 500);
      assert.strictEqual(res._body.items, undefined);
    });
    assert.strictEqual(said.length, 1);
  }));

  it('FILTER-7: after a failed check nothing is read for 15 seconds - every request in that time fails at once - then it is tried again; once it can be read the pool is built afresh, filtered', async () => withClock(async (clock) => {
    const { db, seen } = watched(crowd(2, 4)); seen.failing = true;
    const mod = buildCatalogModule(db);
    assert.strictEqual(mod.PRODUCT_CHECK_RETRY_MS, 15000);
    await assert.rejects(mod.feedCandidates('products'), /UNAVAILABLE/);
    assert.deepStrictEqual([seen.listingQueries, seen.lookups], [1, 1]);
    for (const later of [1, 7000, 7998]) {   // 1 ms, 7.001 s and 14.999 s after the failure
      clock.now += later;
      await assert.rejects(mod.feedCandidates('products'), /could not be checked a moment ago/);
    }
    assert.deepStrictEqual([seen.listingQueries, seen.lookups], [1, 1], 'nothing was read in those 15 seconds');
    clock.now += 1;   // 15 seconds exactly: tried again - and it fails again
    await assert.rejects(mod.feedCandidates('products'), /UNAVAILABLE/);
    assert.deepStrictEqual([seen.listingQueries, seen.lookups], [2, 2]);
    // Firestore answers again. Meanwhile two listings were made: one by a seller in good standing, one by a banned one.
    seen.failing = false;
    newListing(db, 901, 'u0005'); newListing(db, 902, 'u0001');
    clock.now += 14999;   // still inside the second 15 seconds
    await assert.rejects(mod.feedCandidates('products'), /could not be checked a moment ago/);
    clock.now += 1;
    const ids = (await mod.feedCandidates('products')).map((p) => p.id);
    assert.ok(ids.includes(pid(901)) && !ids.includes(pid(902)));
    assert.strictEqual(ids.length, 5);
    assert.strictEqual((await mod.feedCandidates('products')).length, 5, 'and nothing is held against the next request');
  }));

  it('FILTER-8: a seller banned AFTER the last check is out as soon as the pool is next built', async () => {
    const docs = crowd(0, 3);
    const db = world(docs), mod = buildCatalogModule(db);
    assert.strictEqual((await mod.feedCandidates('products')).length, 3);
    db._store.set('users/u0001', { banned: true });
    assert.deepStrictEqual((await mod.feedCandidates('products')).map((p) => p.sellerId).sort(), ['u0000', 'u0002']);
  });

  it('FILTER-9: a Page whose owner is banned: none of its listings is offered - not even an older one that still carries an earlier owner who is in good standing', async () => {
    const docs = listings(6, (i) => ({ sellerId: 's' + i }));
    const set = (n, fields) => Object.assign(docs[`products/${pid(n)}`], fields);
    set(1, { sellerId: 'owner_now', isPageShop: true, pageId: 'pg_a' });       // Page A, listed by its present owner - who is now banned
    set(2, { sellerId: 'owner_before', isPageShop: true, pageId: 'pg_a' });    // Page A, listed when someone else owned it
    set(3, { sellerId: 'owner_before', isPageShop: false, pageId: null });     // that earlier owner's own listing - nothing to do with the Page
    set(4, { sellerId: 's4', isPageShop: true, pageId: 'pg_b' });              // another Page, in good standing
    set(5, { sellerId: 's5', isPageShop: true, pageId: 'pg_gone' });           // a Page with no record: not restricted, as checkout reads it
    docs['users/owner_now'] = { banned: true };
    docs['users/owner_before'] = { fullName: 'Earlier owner' };
    docs['pages/pg_a'] = { ownerId: 'owner_now', ownerBanned: true };
    docs['pages/pg_b'] = { ownerId: 's4', ownerBanned: false };
    const mod = buildCatalogModule(world(docs));
    assert.deepStrictEqual([...(await mod.pagesNotSelling(['pg_a', 'pg_b', 'pg_gone']))], ['pg_a']);
    assert.deepStrictEqual((await mod.feedCandidates('products')).map((p) => p.id).sort(), [pid(0), pid(3), pid(4), pid(5)]);
    assert.deepStrictEqual((await feedIds(mod)).sort(), [pid(0), pid(3), pid(4), pid(5)]);
  });

  it('FILTER-10: a listing marked as a Page\'s with no usable Page on it is offered to nobody; one NOT marked as a Page\'s is judged by its seller alone - the same line checkout draws', async () => {
    const docs = listings(3, (i) => ({ sellerId: 's' + i }));
    Object.assign(docs[`products/${pid(0)}`], { isPageShop: true, pageId: 'a/b' });
    Object.assign(docs[`products/${pid(1)}`], { isPageShop: false, pageId: 'pg_a' });
    docs['pages/pg_a'] = { ownerBanned: true };
    const db = world(docs); const asked = [];
    const realGetAll = db.getAll;
    db.getAll = async (...args) => { asked.push(...args.filter((a) => a && a.__path).map((a) => a.__path)); return realGetAll(...args); };
    assert.deepStrictEqual((await buildCatalogModule(db).feedCandidates('products')).map((p) => p.id).sort(), [pid(1), pid(2)]);
    assert.deepStrictEqual(asked.sort(), ['users/s0', 'users/s1', 'users/s2'], 'no Page was looked up');
  });

  it('FILTER-11: the Pages cannot be read although the sellers can -> the request fails just the same', async () => {
    const docs = listings(3, (i) => ({ sellerId: 's' + i }));
    Object.assign(docs[`products/${pid(1)}`], { isPageShop: true, pageId: 'pg_a' });
    docs['pages/pg_a'] = { ownerId: 's1', ownerBanned: true };
    const { db, seen } = watched(docs);
    assert.deepStrictEqual((await buildCatalogModule(db).feedCandidates('products')).map((p) => p.id).sort(), [pid(0), pid(2)], 'while the Pages can be read, the banned owner\'s Page is left out');
    seen.failing = 'pages';
    await assert.rejects(buildCatalogModule(db).feedCandidates('products'), /who may sell could not be checked - UNAVAILABLE/);
  });

  it('FILTER-12: an answer that leaves out someone who was asked about is a failure - nobody is taken to be in good standing without their own record having been read', async () => {
    const docs = listings(4, (i) => ({ sellerId: 's' + i }));
    docs['users/s3'] = { banned: true };
    const answers = {
      'one short': (snaps) => snaps.slice(0, -1),
      'the right number, but one is somebody else\'s record': (snaps) => snaps.map((s) => (s.id === 's3' ? Object.assign({}, s, { id: 'someone_else' }) : s)),
      'nothing at all': () => [],
    };
    for (const [what, answer] of Object.entries(answers)) {
      const db = world(docs); const realGetAll = db.getAll;
      db.getAll = async (...args) => answer(await realGetAll(...args));
      const mod = buildCatalogModule(db);
      await assert.rejects(mod.sellersNotSelling(['s0', 's1', 's2', 's3']), /^Error: users: 4 asked about, [03] of them answered$/, what);
      await assert.rejects(mod.feedCandidates('products'), /who may sell could not be checked - users: 4 asked about/, what);
    }
  });

  it('FILTER-13: each answer is read by whose record it is, not by where it stands in the answer', async () => {
    const docs = listings(4, (i) => ({ sellerId: 's' + i }));
    docs['users/s1'] = { banned: true };
    const db = world(docs); const realGetAll = db.getAll;
    db.getAll = async (...args) => (await realGetAll(...args)).reverse();
    const mod = buildCatalogModule(db);
    assert.deepStrictEqual([...(await mod.sellersNotSelling(['s0', 's1', 's2', 's3']))], ['s1']);
    assert.deepStrictEqual((await mod.feedCandidates('products')).map((p) => p.sellerId).sort(), ['s0', 's2', 's3']);
  });
});

describe('The listings the server picks from: the rest', () => {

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
