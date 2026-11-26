'use strict';
// functions/catalog.js: the server's one index of listings - what is browsed, ranked and searched,
// and how a long list is handed out a page at a time. See design/marketplace-catalog.md.
//
// Nothing is mocked here because nothing needs to be: the index is given listings and the time, and
// answers. (How it is filled from Firestore, and the routes over it, are tested where they live.)
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeCatalog, keepFilled, words, hash01, decodeCursor, PAGE_MOST } = require('../../catalog');

const NOW = 1764000000000, DAY = 86400000;
const listing = (over) => Object.assign({ title: 'Blue kettle', description: '', category: 'Home', priceNgn: 5000, stock: 3, isActive: true, sellerId: 'ada', sellerName: 'Ada Stores', rating: 0, soldCount: 0, createdAt: NOW - DAY }, over);
function catalogOf(list) { const c = makeCatalog({ thumbOf: (p) => p.photo || '' }); list.forEach((p, i) => c.upsert(p.id || 'p' + i, p)); return c; }
// every page of a list, one after another
function walk(ask) {
  const ids = []; let cursor = null, pages = 0;
  for (;;) { const r = ask(cursor); assert.ok(!r.error, r.error); pages++; ids.push(...r.items.map((x) => x.id)); if (!r.next) break; cursor = r.next; assert.ok(pages < 500, 'the list never ended'); }
  return { ids, pages };
}

describe('Catalog index: words', () => {
  it('WORDS-1: letter case, accents and punctuation do not matter; digits are kept', () => {
    assert.deepStrictEqual(words('Samsung Galaxy-A14 (8GB), Café!'), ['samsung', 'galaxy', 'a14', '8gb', 'cafe']);
    assert.deepStrictEqual(words('  '), []);
    assert.deepStrictEqual(words(null), []);
  });
  it('WORDS-2: Hausa letters are letters', () => {
    assert.deepStrictEqual(words('Ɗan Kwali da Ƙaramar riga'), ['ɗan', 'kwali', 'da', 'ƙaramar', 'riga']);
  });
  it('WORDS-3: the nudge that mixes the order depends only on the text it is given, and stays between 0 and 1', () => {
    assert.strictEqual(hash01('seed|p1'), hash01('seed|p1'));
    assert.notStrictEqual(hash01('seed|p1'), hash01('other|p1'));
    for (let i = 0; i < 200; i++) { const h = hash01('s' + i); assert.ok(h >= 0 && h < 1); }
  });
});

describe('Catalog index: what is kept of a listing', () => {
  it('KEEP-1: a listing is kept as its summary - the grid\'s fields, tidied; the description is not sent to phones', () => {
    const c = catalogOf([listing({ id: 'p1', title: '  Blue kettle  ', description: 'Boils fast', stock: '4', priceNgn: '5000', rating: 9, soldCount: -2, photo: 'https://x/1.jpg', videoUrl: 'https://x/v.mp4', pageId: 'pg1', isPageShop: true })]);
    assert.deepStrictEqual(c.get('p1'), { id: 'p1', title: 'Blue kettle', category: 'Home', priceNgn: 5000, stock: 4, isActive: true, sellerId: 'ada', sellerName: 'Ada Stores',
      isPageShop: true, pageId: 'pg1', rating: 5, reviewsCount: 0, soldCount: 0, createdAt: NOW - DAY, thumb: 'https://x/1.jpg', shipViaGigLogistics: false, deliveryFeeNgn: 0, hasVideo: true });
    assert.strictEqual(c.size, 1);
  });
  it('KEEP-2: writing a listing again replaces it; removing it takes it out of everything', () => {
    const c = catalogOf([listing({ id: 'p1' })]);
    c.upsert('p1', listing({ title: 'Red kettle' }));
    assert.strictEqual(c.size, 1);
    assert.strictEqual(c.get('p1').title, 'Red kettle');
    c.remove('p1');
    assert.strictEqual(c.get('p1'), null);
    assert.deepStrictEqual(c.browse({ now: NOW }).items, []);
  });
  it('KEEP-3: a listing with no stock recorded is taken to have one (as the rest of the server does); odd input is ignored', () => {
    const c = makeCatalog();
    c.upsert('p1', listing({ stock: undefined }));
    c.upsert('', listing({})); c.upsert('p2', null); c.upsert(5, listing({}));
    assert.strictEqual(c.get('p1').stock, 1);
    assert.strictEqual(c.size, 1);
  });
});

describe('Catalog index: browsing', () => {
  it('BROWSE-1: what nobody is shown: paused by its seller, a seller on the hidden list, a listing with no seller', () => {
    const c = catalogOf([listing({ id: 'ok' }), listing({ id: 'paused', isActive: false }), listing({ id: 'banned', sellerId: 'bad' }), listing({ id: 'nobody', sellerId: '' })]);
    assert.deepStrictEqual(c.browse({ now: NOW, hidden: new Set(['bad']) }).items.map((x) => x.id), ['ok']);
  });
  it('BROWSE-2: everything in stock comes before anything sold out', () => {
    const c = catalogOf([listing({ id: 'gone', stock: 0, rating: 5, soldCount: 900, createdAt: NOW }), listing({ id: 'old', sellerId: 'b', createdAt: NOW - 300 * DAY })]);
    assert.deepStrictEqual(c.browse({ now: NOW }).items.map((x) => x.id), ['old', 'gone']);
  });
  it('BROWSE-3: what a person looks at comes first for them: their categories, and the shops they return to', () => {
    const c = catalogOf([listing({ id: 'home', sellerId: 'a' }), listing({ id: 'phone', category: 'Phones & Tablets', sellerId: 'b' }), listing({ id: 'dress', category: 'Fashion', sellerId: 'c' })]);
    assert.strictEqual(c.browse({ now: NOW, interests: { cats: { 'phones & tablets': 60 } } }).items[0].id, 'phone');
    assert.strictEqual(c.browse({ now: NOW, interests: { cats: { fashion: 60 } } }).items[0].id, 'dress');
    assert.strictEqual(c.browse({ now: NOW, interests: { sellers: { a: 100 } } }).items[0].id, 'home');
  });
  it('BROWSE-4: better rated, better selling and newer listings come earlier', () => {
    const c = catalogOf([listing({ id: 'plain', sellerId: 'a', createdAt: NOW - 200 * DAY }), listing({ id: 'loved', sellerId: 'b', rating: 5, soldCount: 100, createdAt: NOW - 200 * DAY }), listing({ id: 'new', sellerId: 'c', createdAt: NOW })]);
    assert.deepStrictEqual(c.browse({ now: NOW }).items.map((x) => x.id), ['loved', 'new', 'plain']);
  });
  it('BROWSE-5: the person\'s own listings are not hidden from them - they come later', () => {
    const c = catalogOf([listing({ id: 'mine', sellerId: 'me', rating: 5 }), listing({ id: 'theirs', sellerId: 'x' })]);
    assert.deepStrictEqual(c.browse({ now: NOW, viewer: 'me' }).items.map((x) => x.id), ['theirs', 'mine']);
    assert.deepStrictEqual(c.browse({ now: NOW, viewer: 'someone' }).items.map((x) => x.id), ['mine', 'theirs']);
  });
  it('BROWSE-6: one shop with fifty listings does not fill the first screen', () => {
    const list = [];
    for (let i = 0; i < 50; i++) list.push(listing({ id: 'big' + i, sellerId: 'bigshop', rating: 5, soldCount: 50 }));
    for (let i = 0; i < 12; i++) list.push(listing({ id: 'small' + i, sellerId: 's' + i }));
    const first = catalogOf(list).browse({ now: NOW, limit: 20 }).items;
    const fromBig = first.filter((x) => x.sellerId === 'bigshop').length;
    // its best few lead (it is the best rated and best selling shop here); then the others get their turn
    assert.ok(fromBig >= 3 && fromBig <= 8, 'the big shop is there, but so are the others: ' + fromBig + ' of 20');
    assert.strictEqual(first.filter((x) => x.sellerId !== 'bigshop').length, 20 - fromBig);
    assert.strictEqual(first[0].sellerId, 'bigshop');
  });
  it('BROWSE-6b: however many listings a shop has, none of them in stock falls below a listing that is sold out', () => {
    const list = [listing({ id: 'gone', sellerId: 'x', stock: 0, rating: 5, soldCount: 999, createdAt: NOW })];
    for (let i = 0; i < 300; i++) list.push(listing({ id: 'big' + String(i).padStart(3, '0'), sellerId: 'bigshop', createdAt: NOW - 400 * DAY }));
    const c = catalogOf(list); const ids = walk((cursor) => c.browse({ now: NOW, cursor })).ids;
    assert.strictEqual(ids.length, 301);
    assert.strictEqual(ids[300], 'gone');
  });
  it('BROWSE-7: by category (whatever the letter case), and by kind of shop', () => {
    const c = catalogOf([listing({ id: 'a', category: 'Phones & Tablets' }), listing({ id: 'b', category: 'phones & tablets', isPageShop: true, pageId: 'pg' }), listing({ id: 'c', category: 'Fashion' })]);
    const ids = (filter) => c.browse({ now: NOW, filter }).items.map((x) => x.id).sort();
    assert.deepStrictEqual(ids({ category: 'PHONES & TABLETS' }), ['a', 'b']);
    assert.deepStrictEqual(ids({ shop: 'personal' }), ['a', 'c']);
    assert.deepStrictEqual(ids({ shop: 'pages' }), ['b']);
    assert.deepStrictEqual(ids({ category: 'Fashion', shop: 'pages' }), []);
  });
  it('BROWSE-8: the same seed gives the same order; another seed mixes it differently', () => {
    const list = []; for (let i = 0; i < 40; i++) list.push(listing({ id: 'p' + i, sellerId: 's' + i }));
    const c = catalogOf(list), order = (seed) => c.browse({ now: NOW, seed }).items.map((x) => x.id).join(',');
    assert.strictEqual(order('monday'), order('monday'));
    assert.notStrictEqual(order('monday'), order('tuesday'));
  });
});

describe('Catalog index: a long list, a page at a time', () => {
  const many = (n) => { const list = []; for (let i = 0; i < n; i++) list.push(listing({ id: 'p' + String(i).padStart(4, '0'), sellerId: 's' + (i % 23), createdAt: NOW - i * 3600000, rating: i % 6, soldCount: i % 40 })); return list; };

  it('PAGES-1: walking every page shows every listing exactly once, 30 at most a page', () => {
    const c = catalogOf(many(205));
    const { ids, pages } = walk((cursor) => c.browse({ now: NOW, seed: 'x', cursor }));
    assert.strictEqual(ids.length, 205);
    assert.strictEqual(new Set(ids).size, 205);
    assert.strictEqual(pages, 7);
    assert.strictEqual(c.browse({ now: NOW, limit: 1000 }).items.length, PAGE_MOST);
    assert.strictEqual(c.browse({ now: NOW, limit: 5 }).items.length, 5);
  });
  it('PAGES-2: the last page says it is the last; exactly one page has nothing after it', () => {
    assert.strictEqual(catalogOf(many(30)).browse({ now: NOW }).next, '');
    assert.notStrictEqual(catalogOf(many(31)).browse({ now: NOW }).next, '');
    assert.deepStrictEqual(catalogOf([]).browse({ now: NOW }), { items: [], next: '' });
  });
  it('PAGES-3: the order holds still while a person scrolls, even as time passes: page 2 asked for an hour later carries on from page 1', () => {
    const c = catalogOf(many(90));
    const whole = walk((cursor) => c.browse({ now: NOW, seed: 'x', cursor })).ids;
    const p1 = c.browse({ now: NOW, seed: 'x' });
    const p2 = c.browse({ now: NOW + 3600000, seed: 'a different one, ignored once there is a cursor', cursor: p1.next });
    assert.deepStrictEqual(p2.items.map((x) => x.id), whole.slice(30, 60));
  });
  it('PAGES-4: a listing added, and one removed, between two pages does not shift the list: every other shop\'s listings come exactly as they were going to', () => {
    const c = catalogOf(many(90));
    const before = walk((cursor) => c.browse({ now: NOW, seed: 'x', cursor })).ids;
    const p1 = c.browse({ now: NOW, seed: 'x' });
    const removed = before[10], itsShop = c.get(removed).sellerId;                                            // was on page 1
    c.upsert('brand-new', listing({ sellerId: 'newcomer', rating: 5, soldCount: 5000, createdAt: NOW }));   // would be first of all
    c.remove(removed);
    const rest = walk((cursor) => c.browse({ now: NOW, seed: 'x', cursor: cursor || p1.next })).ids;
    assert.strictEqual(new Set(rest).size, rest.length, 'nothing is shown twice');
    assert.ok(!rest.includes('brand-new') && !rest.includes(removed));
    // With an offset ("skip 30"), the new listing in front would have pushed the 30th down to be shown again.
    const others = (ids) => ids.filter((id) => c.get(id) && c.get(id).sellerId !== itsShop);
    assert.deepStrictEqual(others(rest), others(before.slice(30)), 'every other shop\'s listings: the same ones, in the same order');
    // The shop that removed a listing: its remaining listings are spaced out afresh, so they may move - but each is still there to be reached.
    const sameShop = (ids) => ids.filter((id) => c.get(id) && c.get(id).sellerId === itsShop).sort();
    const stillComing = sameShop(rest), wasComing = sameShop(before.slice(30));
    assert.ok(stillComing.every((id) => wasComing.includes(id)), 'nothing of that shop appears that was not already on its way');
  });
  it('PAGES-5: something that is not one of this list\'s cursors is refused, not guessed at', () => {
    const c = catalogOf(many(40));
    assert.deepStrictEqual(c.browse({ now: NOW, cursor: 'not-a-cursor' }), { error: 'bad cursor' });
    assert.deepStrictEqual(c.browse({ now: NOW, cursor: Buffer.from('{"k":"b","id":5,"s":1}').toString('base64url') }), { error: 'bad cursor' });
    const searchCursor = c.search({ q: 'kettle', now: NOW }).next;
    assert.notStrictEqual(searchCursor, '');
    assert.deepStrictEqual(c.browse({ now: NOW, cursor: searchCursor }), { error: 'bad cursor' }, 'a search\'s cursor is not a browse cursor');
    assert.strictEqual(decodeCursor('', 'b'), null);
    assert.strictEqual(decodeCursor(null, 'b'), null);
  });
});

describe('Catalog index: search', () => {
  const shopful = () => catalogOf([
    listing({ id: 'kettle', title: 'Blue electric kettle', sellerId: 'a' }),
    listing({ id: 'phone', title: 'Samsung Galaxy A14', description: 'Blue, 64GB, with charger', category: 'Phones & Tablets', sellerId: 'b' }),
    listing({ id: 'case', title: 'Phone case', description: 'Fits Samsung Galaxy phones', category: 'Phones & Tablets', sellerId: 'c' }),
    listing({ id: 'dress', title: 'Ankara dress', sellerName: 'Kano Fabrics', category: 'Fashion', sellerId: 'd' }),
  ]);
  const ids = (c, q, more) => c.search(Object.assign({ q, now: NOW }, more)).items.map((x) => x.id);

  it('SEARCH-1: a word of the title, of the description, of the seller\'s name or of the category finds a listing', () => {
    const c = shopful();
    assert.deepStrictEqual(ids(c, 'kettle'), ['kettle']);
    assert.deepStrictEqual(ids(c, 'charger'), ['phone']);
    assert.deepStrictEqual(ids(c, 'kano'), ['dress']);
    assert.deepStrictEqual(ids(c, 'fashion'), ['dress']);
  });
  it('SEARCH-2: every word asked for must be found; letter case and accents do not matter', () => {
    const c = shopful();
    assert.deepStrictEqual(ids(c, 'BLUE Kettle'), ['kettle']);
    assert.deepStrictEqual(ids(c, 'blue samsung'), ['phone']);
    assert.deepStrictEqual(ids(c, 'blue dress'), []);
    assert.deepStrictEqual(ids(c, 'kéttle'), ['kettle']);
  });
  it('SEARCH-3: the beginning of a word is enough ("sams" finds Samsung); the middle of one is not', () => {
    const c = shopful();
    assert.deepStrictEqual(ids(c, 'sams').sort(), ['case', 'phone']);
    assert.deepStrictEqual(ids(c, 'msung'), []);
  });
  it('SEARCH-4: found in the title comes before found only in the description', () => {
    assert.deepStrictEqual(ids(shopful(), 'samsung'), ['phone', 'case']);
    assert.deepStrictEqual(ids(shopful(), 'blue'), ['kettle', 'phone']);
  });
  it('SEARCH-5: a whole word comes before the beginning of a longer one', () => {
    const c = catalogOf([listing({ id: 'longer', title: 'Bagpipe', sellerId: 'a' }), listing({ id: 'exact', title: 'Bag', sellerId: 'b' })]);
    assert.deepStrictEqual(ids(c, 'bag'), ['exact', 'longer']);
  });
  it('SEARCH-6: what browsing hides, search hides too; sold-out matches come after the ones in stock', () => {
    const c = catalogOf([listing({ id: 'gone', stock: 0, rating: 5 }), listing({ id: 'here', sellerId: 'b' }), listing({ id: 'paused', isActive: false }), listing({ id: 'banned', sellerId: 'bad' })]);
    assert.deepStrictEqual(ids(c, 'kettle', { hidden: new Set(['bad']) }), ['here', 'gone']);
  });
  it('SEARCH-7: nothing to search for is nothing found - never "everything"', () => {
    assert.deepStrictEqual(shopful().search({ q: '  ...  ', now: NOW }), { items: [], next: '', words: [] });
    assert.deepStrictEqual(shopful().search({ q: '', now: NOW }).items, []);
  });
  it('SEARCH-8: a search can be narrowed to a category, and is handed out in pages like any list', () => {
    const list = []; for (let i = 0; i < 75; i++) list.push(listing({ id: 'k' + String(i).padStart(3, '0'), sellerId: 's' + i, category: i % 2 ? 'Home' : 'Garden' }));
    const c = catalogOf(list);
    const all = walk((cursor) => c.search({ q: 'kettle', now: NOW, cursor }));
    assert.deepStrictEqual([all.ids.length, new Set(all.ids).size, all.pages], [75, 75, 3]);
    assert.strictEqual(walk((cursor) => c.search({ q: 'kettle', now: NOW, filter: { category: 'garden' }, cursor })).ids.length, 38);
    assert.deepStrictEqual(c.search({ q: 'Blue KETTLE blue', now: NOW }).words, ['blue', 'kettle']);
  });
});

describe('Catalog index: one shop, categories, similar listings', () => {
  it('SHOP-1: a person\'s shop is their own listings, newest first - not the listings of a Page they own', () => {
    const c = catalogOf([listing({ id: 'old', createdAt: NOW - 5 * DAY }), listing({ id: 'new', createdAt: NOW }), listing({ id: 'pagey', isPageShop: true, pageId: 'pg1' }), listing({ id: 'other', sellerId: 'bola' })]);
    const r = c.shop({ sellerId: 'ada' });
    assert.deepStrictEqual([r.items.map((x) => x.id), r.total, r.next], [['new', 'old'], 2, '']);
    assert.deepStrictEqual(c.shop({ pageId: 'pg1' }).items.map((x) => x.id), ['pagey']);
  });
  it('SHOP-2: visitors do not see paused listings; the people who run the shop see everything, sold out and paused included', () => {
    const c = catalogOf([listing({ id: 'live' }), listing({ id: 'paused', isActive: false }), listing({ id: 'gone', stock: 0 })]);
    assert.deepStrictEqual(c.shop({ sellerId: 'ada' }).items.map((x) => x.id).sort(), ['gone', 'live']);
    assert.deepStrictEqual(c.shop({ sellerId: 'ada', everything: true }).items.map((x) => x.id).sort(), ['gone', 'live', 'paused']);
    assert.deepStrictEqual(c.shop({ sellerId: 'ada', hidden: new Set(['ada']) }).items, [], 'a shop nobody is shown is empty to visitors');
    assert.strictEqual(c.shop({ sellerId: 'ada', everything: true, hidden: new Set(['ada']) }).total, 3, 'but its owner still sees it');
  });
  it('SHOP-3: a seller with 70 listings: every one is reachable, in pages', () => {
    const list = []; for (let i = 0; i < 70; i++) list.push(listing({ id: 'p' + i, createdAt: NOW - i * 1000 }));
    const c = catalogOf(list), all = walk((cursor) => c.shop({ sellerId: 'ada', everything: true, cursor }));
    assert.deepStrictEqual([all.ids.length, new Set(all.ids).size, all.pages, all.ids[0], all.ids[69]], [70, 70, 3, 'p0', 'p69']);
  });
  it('CATS-1: the categories that have something to show, the fullest first, under the spelling most listings use', () => {
    const c = catalogOf([listing({ id: 'a', category: 'Fashion' }), listing({ id: 'b', category: 'fashion' }), listing({ id: 'c', category: 'Fashion' }), listing({ id: 'd', category: 'Home' }),
      listing({ id: 'e', category: 'Toys', isActive: false }), listing({ id: 'f', category: 'Cars', sellerId: 'bad' }), listing({ id: 'g', category: '' })]);
    assert.deepStrictEqual(c.categories({ hidden: new Set(['bad']) }), [{ name: 'Fashion', count: 3 }, { name: 'Home', count: 1 }]);
  });
  it('SIMILAR-1: the same category, the nearest in price first, in stock only, never the listing itself', () => {
    const c = catalogOf([listing({ id: 'me', priceNgn: 10000 }), listing({ id: 'near', priceNgn: 11000, sellerId: 'b' }), listing({ id: 'far', priceNgn: 90000, sellerId: 'c' }),
      listing({ id: 'gone', priceNgn: 10000, stock: 0, sellerId: 'd' }), listing({ id: 'other', category: 'Fashion', priceNgn: 10000, sellerId: 'e' })]);
    assert.deepStrictEqual(c.similar('me').map((x) => x.id), ['near', 'far']);
    assert.deepStrictEqual(c.similar('no-such-listing'), []);
  });
});

describe('Catalog index: kept filled from one live query', () => {
  // A stand-in for the live query: the test plays Firestore's part - it sends snapshots and failures.
  function liveQuery() {
    const q = { attached: 0, next: null, fail: null, waits: [] };
    q.listen = (onNext, onError) => { q.attached++; q.next = onNext; q.fail = onError; };
    q.wait = (fn, ms) => { q.waits.push(ms); q.resume = fn; };
    q.all = (docs) => q.next({ docs: Object.entries(docs).map(([id, d]) => ({ id, data: () => d })), docChanges: () => [] });
    q.changes = (list) => q.next({ docs: [], docChanges: () => list.map(([type, id, d]) => ({ type, doc: { id, data: () => d } })) });
    return q;
  }
  const quiet = { error: () => {} };

  it('FILL-1: nothing is ready until the first snapshot; that snapshot fills the index', async () => {
    const c = makeCatalog(), q = liveQuery(), feed = keepFilled(c, q.listen, { wait: q.wait, log: quiet });
    assert.strictEqual(feed.state.ready, false);
    assert.strictEqual(await Promise.race([feed.ready, Promise.resolve('not yet')]), 'not yet');
    q.all({ p1: listing({}), p2: listing({ sellerId: 'b' }) });
    assert.strictEqual(await feed.ready, true);
    assert.deepStrictEqual([c.size, feed.state.ready, feed.state.attaches], [2, true, 1]);
  });
  it('FILL-2: after that, only what changed is sent: added, changed and removed listings each land', () => {
    const c = makeCatalog(), q = liveQuery(); keepFilled(c, q.listen, { wait: q.wait, log: quiet });
    q.all({ p1: listing({}), p2: listing({}) });
    q.changes([['added', 'p3', listing({ title: 'New lamp' })], ['modified', 'p1', listing({ title: 'Red kettle', stock: 0 })], ['removed', 'p2', listing({})]]);
    assert.strictEqual(c.size, 2);
    assert.deepStrictEqual([c.get('p1').title, c.get('p1').stock, c.get('p2'), c.get('p3').title], ['Red kettle', 0, null, 'New lamp']);
  });
  it('FILL-3: the query fails -> it is attached again after 5 s, then 15 s, then every minute; meanwhile the index keeps what it has', () => {
    const c = makeCatalog(), q = liveQuery(), feed = keepFilled(c, q.listen, { wait: q.wait, log: quiet });
    q.all({ p1: listing({}) });
    q.fail(new Error('UNAVAILABLE'));
    assert.deepStrictEqual([q.waits, q.attached, c.size, feed.state.lastError], [[5000], 1, 1, 'UNAVAILABLE']);
    q.resume(); q.fail(new Error('again')); q.resume(); q.fail(new Error('again')); q.resume(); q.fail(new Error('again'));
    assert.deepStrictEqual(q.waits, [5000, 15000, 60000, 60000]);
    assert.strictEqual(c.size, 1, 'still answering with what it had');
  });
  it('FILL-4: on attaching again the whole list comes afresh: a listing deleted while nobody was listening is gone, and the waits start over', () => {
    const c = makeCatalog(), q = liveQuery(), feed = keepFilled(c, q.listen, { wait: q.wait, log: quiet });
    q.all({ p1: listing({}), p2: listing({}) });
    q.fail(new Error('UNAVAILABLE')); q.resume();
    q.all({ p2: listing({}), p9: listing({}) });   // p1 was deleted in the meantime
    assert.deepStrictEqual([c.get('p1'), c.size, feed.state.failures], [null, 2, 0]);
    q.fail(new Error('later')); assert.strictEqual(q.waits[q.waits.length - 1], 5000);
  });
  it('FILL-5: a failure reported twice for one attachment starts one new attachment, not two; a listen() that throws is a failure like any other', () => {
    const c = makeCatalog(), q = liveQuery(); keepFilled(c, q.listen, { wait: q.wait, log: quiet });
    q.fail(new Error('a')); q.fail(new Error('b'));
    assert.strictEqual(q.waits.length, 1);
    const waits = []; let tries = 0;
    keepFilled(makeCatalog(), () => { tries++; throw new Error('no connection'); }, { wait: (fn, ms) => { waits.push(ms); }, log: quiet });
    assert.deepStrictEqual([tries, waits], [1, [5000]]);
  });
});
