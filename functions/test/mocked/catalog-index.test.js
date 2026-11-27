'use strict';
// functions/catalog.js: the server's one index of listings - what is browsed, ranked and searched,
// who is left out because they may not sell, and how a long list is handed out a page at a time.
// See design/marketplace-catalog.md.
//
// Nothing of the index itself is mocked here because nothing needs to be: it is given listings, who
// may sell and the time, and answers. For the part that keeps it filled (keepFilled) the test plays
// Firestore: it sends the snapshots, the failures and the answers to look-ups, and it turns the clock.
// The routes over the index are tested where they live.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeCatalog, keepFilled, words, hash01, decodeCursor, encodeCursor, snapshotOf, okId, key, OK_ID, PAGE_MOST } = require('../../catalog');
const { readIndexSource, extractLine, INDEX_JS_PATH } = require('../support/extractSource');

const NOW = 1764000000000, DAY = 86400000;
const listing = (over) => Object.assign({ title: 'Blue kettle', description: '', category: 'Home', priceNgn: 5000, stock: 3, isActive: true, sellerId: 'ada', sellerName: 'Ada Stores', rating: 0, soldCount: 0, createdAt: NOW - DAY }, over);
// Every seller and Page that has a listing in `c` has been looked up and is in good standing - what
// the server arrives at once it has read their records.
const allGood = (c) => { const u = c.standing.all(); c.standing.replace({ sellers: new Map(u.sellers.map((id) => [id, false])), pages: new Map(u.pages.map((id) => [id, false])) }); return c; };
const bare = (list) => { const c = makeCatalog({ thumbOf: (p) => p.photo || '' }); list.forEach((p, i) => c.upsert(p.id || 'p' + i, p)); return c; };   // nobody looked up yet
const catalogOf = (list) => allGood(bare(list));
const idsOf = (r) => r.items.map((x) => x.id);
// every page of a list, one after another; a listing that comes a second time stops it at once
function walk(ask) {
  const ids = [], seen = new Set(); let cursor = null, pages = 0;
  for (;;) {
    const r = ask(cursor); assert.ok(!r.error, r.error); pages++;
    for (const x of r.items) { assert.ok(!seen.has(x.id), 'shown a second time: ' + x.id + ' (on page ' + pages + ')'); seen.add(x.id); ids.push(x.id); }
    if (!r.next) break;
    cursor = r.next; assert.ok(pages < 6000, 'the list never ended');
  }
  return { ids, pages };
}

describe('Catalog index: words and ids', () => {
  it('WORDS-1: letter case, accents and punctuation do not matter; digits are kept', () => {
    assert.deepStrictEqual(words('Samsung Galaxy-A14 (8GB), Café!'), ['samsung', 'galaxy', 'a14', '8gb', 'cafe']);
    assert.deepStrictEqual(words('  '), []);
    assert.deepStrictEqual(words(null), []);
  });
  // (Since 27 November 2026 the hooked letters are read as the plain ones: many people type "dan
  // kunne" for "ɗan kunne", "kwai" for "ƙwai" - one search either way.)
  it('WORDS-2: Hausa letters are letters - the hooked ones read as the plain ones, as many people type them', () => {
    assert.deepStrictEqual(words('Ɗan Kwali da Ƙaramar riga'), ['dan', 'kwali', 'da', 'karamar', 'riga']);
    assert.deepStrictEqual(words('ɓera ƴaƴa ƘWAI'), ['bera', 'yaya', 'kwai']);
  });
  it('WORDS-3: the nudge that mixes the order depends only on the text it is given, and stays between 0 and 1', () => {
    assert.strictEqual(hash01('seed|p1'), hash01('seed|p1'));
    assert.notStrictEqual(hash01('seed|p1'), hash01('other|p1'));
    for (let i = 0; i < 200; i++) { const h = hash01('s' + i); assert.ok(h >= 0 && h < 1); }
  });
  it('MIRROR-1: an id is tested here exactly as index.js tests it (okId) - the two must never drift apart', () => {
    const line = extractLine(readIndexSource(), 'const okId = (s) =>', INDEX_JS_PATH);
    const inIndex = line.match(/&& \/(.+)\/\.test\(s\);$/);
    assert.ok(inIndex, 'the okId line of index.js no longer has the shape this test reads');
    assert.strictEqual(OK_ID.source, inIndex[1]);
    assert.deepStrictEqual(['prod_1764000000000_3f2504e0', 'a.b:c-d', '', 'a/b', 'a b', 5, null, 'x'.repeat(201)].map(okId), [true, true, false, false, false, false, false, false]);
  });
  it('MIRROR-2: a category is filed under the same key index.js files a person\'s interests under (interestKey)', () => {
    const line = extractLine(readIndexSource(), 'const interestKey = (k) =>', INDEX_JS_PATH);
    const interestKey = new Function(line + '\nreturn interestKey;')();
    for (const s of ['Phones & Tablets', '#Fashion', ' Home ', 'a.b/c\\d*e[f]g~h`i', '', null, undefined, 'x'.repeat(60), 'ÉLECTRONIQUE', 5]) assert.strictEqual(key(s), interestKey(s), JSON.stringify(s));
  });
});

describe('Catalog index: what is kept of a listing', () => {
  it('KEEP-1: a listing is kept as its summary - the grid\'s fields, tidied; the description is not sent to phones', () => {
    const c = catalogOf([listing({ id: 'p1', title: '  Blue kettle  ', description: 'Boils fast', stock: '4', priceNgn: '5000', rating: 9, soldCount: -2, photo: 'https://x/1.jpg', videoUrl: 'https://x/v.mp4', pageId: 'pg1', isPageShop: true })]);
    assert.deepStrictEqual(c.get('p1'), { reviewState: 'approved', deliversEverywhere: true, deliversTo: [], id: 'p1', title: 'Blue kettle', category: 'Home', priceNgn: 5000, stock: 4, isActive: true, sellerId: 'ada', sellerName: 'Ada Stores',
      isPageShop: true, pageId: 'pg1', rating: 5, reviewsCount: 0, soldCount: 0, createdAt: NOW - DAY, thumb: 'https://x/1.jpg', shipViaGigLogistics: false, deliveryFeeNgn: 0, hasVideo: true });
    assert.strictEqual(c.size, 1);
  });
  it('KEEP-2: writing a listing again replaces it; removing it takes it out of everything', () => {
    const c = catalogOf([listing({ id: 'p1' })]);
    c.upsert('p1', listing({ title: 'Red kettle' }));
    assert.strictEqual(c.size, 1);
    assert.strictEqual(c.get('p1').title, 'Red kettle');
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['p1']);
    c.remove('p1');
    assert.strictEqual(c.get('p1'), null);
    assert.deepStrictEqual(c.browse({ now: NOW }).items, []);
  });
  it('KEEP-3: a listing with no stock recorded is taken to have one (as the rest of the server does); odd input is ignored - also an id the API could never be asked about', () => {
    const c = makeCatalog();
    c.upsert('p1', listing({ stock: undefined }));
    c.upsert('', listing({})); c.upsert('p2', null); c.upsert(5, listing({})); c.upsert('a/b', listing({})); c.upsert('x'.repeat(201), listing({}));
    assert.strictEqual(c.get('p1').stock, 1);
    assert.strictEqual(c.size, 1);
  });
  it('KEEP-4: the photo kept is a web address, and a short one - a photo stored inside the listing itself is not copied into the index', () => {
    const c = catalogOf([listing({ id: 'web', photo: 'HTTPS://cdn.example/a.jpg' }), listing({ id: 'inline', photo: 'data:image/jpeg;base64,' + 'A'.repeat(5000) }), listing({ id: 'long', photo: 'https://x/' + 'a'.repeat(600) }), listing({ id: 'none' })]);
    assert.deepStrictEqual(['web', 'inline', 'long', 'none'].map((id) => c.get(id).thumb), ['HTTPS://cdn.example/a.jpg', '', '', '']);
  });
});

// Who may sell is decided inside the index, so that no route over it can forget to ask. An independent
// review (26 November 2026) pointed out that the first version only left out whoever a caller put on
// a "hidden" list - and showed everyone if the caller passed none.
describe('Catalog index: who may sell', () => {
  const everyList = (c) => ({ browse: idsOf(c.browse({ now: NOW })), search: idsOf(c.search({ q: 'kettle', now: NOW })), shop: idsOf(c.shop({ sellerId: 'ada' })), categories: c.categories(), similar: c.similar('p0').map((x) => x.id) });

  it('STANDING-1: listings whose seller nobody has looked up are in no list at all - "not looked up" is not "in good standing"', () => {
    const c = bare([listing({}), listing({ priceNgn: 5200 })]);
    assert.deepStrictEqual(everyList(c), { browse: [], search: [], shop: [], categories: [], similar: [] });
    assert.deepStrictEqual(c.standing.unchecked(), { sellers: ['ada'], pages: [] });
    allGood(c);
    assert.deepStrictEqual(everyList(c), { browse: ['p0', 'p1'], search: ['p0', 'p1'], shop: ['p0', 'p1'], categories: [{ name: 'Home', count: 2 }], similar: ['p1'] });
    assert.deepStrictEqual(c.standing.unchecked(), { sellers: [], pages: [] });
  });
  it('STANDING-2: a seller who may not sell is in no list; the same seller\'s own view still has everything', () => {
    const c = catalogOf([listing({}), listing({ priceNgn: 5200 }), listing({ id: 'other', sellerId: 'bola', priceNgn: 5100 })]);
    c.standing.set('sellers', 'ada', true);
    assert.deepStrictEqual(everyList(c), { browse: ['other'], search: ['other'], shop: [], categories: [{ name: 'Home', count: 1 }], similar: ['other'] });
    assert.deepStrictEqual(idsOf(c.mine({ sellerId: 'ada' })).sort(), ['p0', 'p1']);
    c.standing.set('sellers', 'ada', false);
    assert.strictEqual(c.browse({ now: NOW }).items.length, 3, 'restored: back at once');
  });
  it('STANDING-3: a Page whose owner is banned: its listings are in no list - also the one that carries an earlier owner who is in good standing', () => {
    const c = catalogOf([
      listing({ id: 'page-now', sellerId: 'owner_now', isPageShop: true, pageId: 'pg_a' }),
      listing({ id: 'page-before', sellerId: 'owner_before', isPageShop: true, pageId: 'pg_a' }),
      listing({ id: 'own', sellerId: 'owner_before' }),
      listing({ id: 'other-page', sellerId: 's4', isPageShop: true, pageId: 'pg_b' }),
    ]);
    c.standing.set('pages', 'pg_a', true);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })).sort(), ['other-page', 'own']);
    assert.deepStrictEqual(idsOf(c.shop({ pageId: 'pg_a' })), []);
    assert.deepStrictEqual(idsOf(c.mine({ pageId: 'pg_a' })).sort(), ['page-before', 'page-now']);
  });
  it('STANDING-4: a Page\'s listing needs the Page looked up as well as the seller; a listing not marked as a Page\'s is judged by its seller alone - the line checkout draws', () => {
    const c = bare([listing({ id: 'pagey', isPageShop: true, pageId: 'pg1' }), listing({ id: 'tagged', isPageShop: false, pageId: 'pg1' }), listing({ id: 'badpage', isPageShop: true, pageId: 'a/b' }), listing({ id: 'nobody', sellerId: '' }), listing({ id: 'badseller', sellerId: 'x y' }),
      listing({ id: 'loose', isPageShop: 1, pageId: 'pg2' })]);   // not a clean true/false: checkout would still treat it as a Page's
    assert.deepStrictEqual(c.standing.all(), { sellers: ['ada'], pages: ['pg1', 'pg2'] }, 'only ids that can be looked up are asked about');
    c.standing.note({ sellers: new Map([['ada', false]]), pages: new Map() });
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['tagged'], 'the Pages have not been looked up yet');
    c.standing.note({ sellers: new Map(), pages: new Map([['pg1', false]]) });
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })).sort(), ['pagey', 'tagged']);
    c.standing.note({ sellers: new Map(), pages: new Map([['pg2', false]]) });
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })).sort(), ['loose', 'pagey', 'tagged'], 'no usable Page id, no seller, no usable seller id: never');
  });
  it('STANDING-5: only a plain yes or no is an answer about someone - anything else leaves them not looked up', () => {
    const c = bare([listing({ id: 'a', sellerId: 'a' }), listing({ id: 'b', sellerId: 'b' }), listing({ id: 'c', sellerId: 'c' }), listing({ id: 'd', sellerId: 'd' }), listing({ id: 'e', sellerId: 'e' })]);
    c.standing.note({ sellers: new Map([['a', false], ['b', undefined], ['c', null], ['d', 'false'], ['e', 0]]), pages: new Map() });
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['a']);
    c.standing.set('sellers', 'b', 'no'); c.standing.set('sellers', 'a/b', false); c.standing.set('people', 'c', false);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['a']);
    c.standing.note({ sellers: { b: false }, pages: [] });   // not Maps: nothing is taken from it
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['a']);
  });
  it('STANDING-6: an answer about everyone replaces what was held: whoever is not in it is "not looked up" again', () => {
    const c = catalogOf([listing({ id: 'a', sellerId: 'a' }), listing({ id: 'b', sellerId: 'b' })]);
    c.standing.replace({ sellers: new Map([['a', false]]), pages: new Map() });
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['a']);
    assert.deepStrictEqual(c.standing.unchecked().sellers, ['b']);
    c.standing.replace(null);
    assert.deepStrictEqual(c.browse({ now: NOW }).items, [], 'an answer that is no answer leaves nobody looked up');
  });
  it('STANDING-7: what an admin changes while a look-up is on its way is not undone by that look-up\'s older answer; the next look-up is believed again', () => {
    const c = catalogOf([listing({ id: 'a', sellerId: 'a' }), listing({ id: 'b', sellerId: 'b' })]);
    const since = c.standing.begin();                                   // a look-up of everyone starts: it reads a and b as in good standing
    c.standing.set('sellers', 'a', true);                               // ...an admin bans a
    c.standing.replace({ sellers: new Map([['a', false], ['b', false]]), pages: new Map() }, since);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['b'], 'a stays out');
    assert.strictEqual(c.standing.of('sellers', 'a'), true, 'and is still known to be banned - not dropped back to "not looked up"');
    // the other way round: restored by the admin while a look-up that still read "banned" is on its way
    const s1 = c.standing.begin(); c.standing.set('sellers', 'a', false);
    c.standing.replace({ sellers: new Map([['a', true], ['b', false]]), pages: new Map() }, s1);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })).sort(), ['a', 'b'], 'the restoring is not undone either');
    c.standing.set('sellers', 'a', true);
    const later = c.standing.begin();                                   // a look-up that starts AFTER the ban reads the record as it is now
    c.standing.replace({ sellers: new Map([['a', true], ['b', false]]), pages: new Map() }, later);
    assert.strictEqual(c.standing.of('sellers', 'a'), true);
    const afterRestore = c.standing.begin();                            // ...and, once the admin has restored a, one that says so is believed
    c.standing.replace({ sellers: new Map([['a', false], ['b', false]]), pages: new Map() }, afterRestore);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })).sort(), ['a', 'b']);
    // the same holds for an answer about a few (note)
    const s2 = c.standing.begin(); c.standing.set('sellers', 'b', true);
    c.standing.note({ sellers: new Map([['b', false]]), pages: new Map() }, s2);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['a']);
  });
  it('STANDING-9: someone an admin has just restored is "not looked up" again until their record has been read (a ban lifted does not undo "selling switched off") - and an answer older than the restoring does not count', () => {
    const c = catalogOf([listing({ id: 'a', sellerId: 'a' }), listing({ id: 'b', sellerId: 'b' })]);
    c.standing.set('sellers', 'a', true);
    const since = c.standing.begin();                       // a look-up starts: it reads a as banned...
    c.standing.unset('sellers', 'a');                       // ...and the admin lifts the ban
    assert.deepStrictEqual([c.standing.of('sellers', 'a'), c.standing.unchecked().sellers, idsOf(c.browse({ now: NOW }))], [undefined, ['a'], ['b']]);
    c.standing.replace({ sellers: new Map([['a', true], ['b', false]]), pages: new Map() }, since);
    assert.strictEqual(c.standing.of('sellers', 'a'), undefined, 'the older answer about everyone is not taken for a');
    c.standing.note({ sellers: new Map([['a', false]]), pages: new Map() }, since);
    assert.strictEqual(c.standing.of('sellers', 'a'), undefined, 'nor an older answer about a alone');
    c.standing.note({ sellers: new Map([['a', false]]), pages: new Map() }, c.standing.begin());
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })).sort(), ['a', 'b'], 'a look-up made after the restoring is');
    c.standing.unset('sellers', 'x y'); c.standing.unset('people', 'a');   // not an id, not a kind: nothing happens
    assert.strictEqual(c.standing.of('sellers', 'a'), false);
  });
  it('STANDING-8: forgetting what is held hides everything; the people one person has blocked are left out for that person only', () => {
    const c = catalogOf([listing({ id: 'a', sellerId: 'a' }), listing({ id: 'b', sellerId: 'b' })]);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW, blocked: new Set(['a']) })), ['b']);
    assert.deepStrictEqual(idsOf(c.search({ q: 'kettle', now: NOW, blocked: new Set(['a']) })), ['b']);
    assert.deepStrictEqual(idsOf(c.shop({ sellerId: 'a', blocked: new Set(['a']) })), []);
    assert.deepStrictEqual(c.categories({ blocked: new Set(['a', 'b']) }), []);
    assert.deepStrictEqual(c.similar('a', { blocked: new Set(['b']) }), []);
    assert.strictEqual(c.browse({ now: NOW }).items.length, 2, 'nobody else is affected');
    assert.strictEqual(c.mine({ sellerId: 'a', blocked: new Set(['a']) }).total, 1, 'a shop\'s own view has no such list');
    c.standing.forget();
    assert.deepStrictEqual(c.browse({ now: NOW }).items, []);
    assert.deepStrictEqual(c.standing.unchecked().sellers.sort(), ['a', 'b']);
  });
});

describe('Catalog index: browsing', () => {
  it('BROWSE-1: what nobody is shown: paused by its seller, a seller who may not sell, a listing with no seller', () => {
    const c = catalogOf([listing({ id: 'ok' }), listing({ id: 'paused', isActive: false }), listing({ id: 'banned', sellerId: 'bad' }), listing({ id: 'nobody', sellerId: '' })]);
    c.standing.set('sellers', 'bad', true);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['ok']);
  });
  it('BROWSE-2: everything in stock comes before anything sold out', () => {
    const c = catalogOf([listing({ id: 'gone', stock: 0, rating: 5, soldCount: 900, createdAt: NOW }), listing({ id: 'old', sellerId: 'b', createdAt: NOW - 300 * DAY })]);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['old', 'gone']);
  });
  it('BROWSE-3: what a person looks at comes first for them: their categories, and the shops they return to', () => {
    const c = catalogOf([listing({ id: 'home', sellerId: 'a' }), listing({ id: 'phone', category: 'Phones & Tablets', sellerId: 'b' }), listing({ id: 'dress', category: 'Fashion', sellerId: 'c' })]);
    assert.strictEqual(c.browse({ now: NOW, interests: { cats: { 'phones & tablets': 60 } } }).items[0].id, 'phone');
    assert.strictEqual(c.browse({ now: NOW, interests: { cats: { fashion: 60 } } }).items[0].id, 'dress');
    assert.strictEqual(c.browse({ now: NOW, interests: { sellers: { a: 100 } } }).items[0].id, 'home');
  });
  it('BROWSE-4: better rated, better selling and newer listings come earlier', () => {
    const c = catalogOf([listing({ id: 'plain', sellerId: 'a', createdAt: NOW - 200 * DAY }), listing({ id: 'loved', sellerId: 'b', rating: 5, soldCount: 100, createdAt: NOW - 200 * DAY }), listing({ id: 'new', sellerId: 'c', createdAt: NOW })]);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })), ['loved', 'new', 'plain']);
  });
  it('BROWSE-5: the person\'s own listings are not hidden from them - they come later', () => {
    const c = catalogOf([listing({ id: 'mine', sellerId: 'me', rating: 5 }), listing({ id: 'theirs', sellerId: 'x' })]);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW, viewer: 'me' })), ['theirs', 'mine']);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW, viewer: 'someone' })), ['mine', 'theirs']);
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
    const ids = (filter) => idsOf(c.browse({ now: NOW, filter })).sort();
    assert.deepStrictEqual(ids({ category: 'PHONES & TABLETS' }), ['a', 'b']);
    assert.deepStrictEqual(ids({ shop: 'personal' }), ['a', 'c']);
    assert.deepStrictEqual(ids({ shop: 'pages' }), ['b']);
    assert.deepStrictEqual(ids({ category: 'Fashion', shop: 'pages' }), []);
    assert.deepStrictEqual(ids({ shop: 'anything else' }), ['a', 'b', 'c'], 'a kind of shop that is not one of the two is no filter');
  });
  it('BROWSE-8: the same seed gives the same order; another seed mixes it differently', () => {
    const list = []; for (let i = 0; i < 40; i++) list.push(listing({ id: 'p' + i, sellerId: 's' + i }));
    const c = catalogOf(list), order = (seed) => idsOf(c.browse({ now: NOW, seed })).join(',');
    assert.strictEqual(order('monday'), order('monday'));
    assert.notStrictEqual(order('monday'), order('tuesday'));
    // a seed is whatever the phone sends: only its first 40 characters count, and every page of the list can still be reached
    assert.strictEqual(order('m'.repeat(40) + 'one'), order('m'.repeat(40) + 'two'));
    assert.strictEqual(walk((cursor) => c.browse({ now: NOW, seed: 'm'.repeat(500), cursor, limit: 15 })).ids.length, 40);
  });
  it('BROWSE-9: how new a listing is counts towards its place, so a list asked for without the time is refused - not ordered by nonsense; a later page takes the time from its cursor', () => {
    const list = []; for (let i = 0; i < 40; i++) list.push(listing({ id: 'p' + i, sellerId: 's' + i }));
    const c = catalogOf(list);
    for (const now of [undefined, null, NaN, 'now', Infinity]) {
      assert.deepStrictEqual(c.browse({ now }), { error: 'the time is needed' }, String(now));
      assert.deepStrictEqual(c.search({ q: 'kettle', now }), { error: 'the time is needed' }, String(now));
    }
    assert.strictEqual(c.browse({ cursor: c.browse({ now: NOW }).next }).items.length, 10);
    assert.strictEqual(c.search({ q: 'kettle', cursor: c.search({ q: 'kettle', now: NOW }).next }).items.length, 10);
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
    assert.strictEqual(c.browse({ now: NOW, limit: -3 }).items.length, 1);
    assert.strictEqual(c.browse({ now: NOW, limit: 'many' }).items.length, PAGE_MOST);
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
    assert.deepStrictEqual(idsOf(p2), whole.slice(30, 60));
  });
  it('PAGES-4: a listing added, and one removed, between two pages does not shift the list: every other shop\'s listings come exactly as they were going to', () => {
    const c = catalogOf(many(90));
    const before = walk((cursor) => c.browse({ now: NOW, seed: 'x', cursor })).ids;
    const p1 = c.browse({ now: NOW, seed: 'x' });
    const removed = before[10], itsShop = c.get(removed).sellerId;                                            // was on page 1
    c.upsert('brand-new', listing({ sellerId: 'newcomer', rating: 5, soldCount: 5000, createdAt: NOW }));   // would be first of all
    c.standing.set('sellers', 'newcomer', false);
    assert.strictEqual(c.browse({ now: NOW, seed: 'x' }).items[0].id, 'brand-new');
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
    assert.deepStrictEqual(c.browse({ now: NOW, cursor: { k: 'b' } }), { error: 'bad cursor' }, 'not text at all');
    const searchCursor = c.search({ q: 'kettle', now: NOW }).next;
    assert.notStrictEqual(searchCursor, '');
    assert.deepStrictEqual(c.browse({ now: NOW, cursor: searchCursor }), { error: 'bad cursor' }, 'a search\'s cursor is not a browse cursor');
    assert.strictEqual(decodeCursor('', 'b'), null);
    assert.strictEqual(decodeCursor(null, 'b'), null);
  });
  it('PAGES-6: cutting a page out of a long list gives exactly what sorting all of it would - ties, every page size, to the very end', () => {
    // 613 listings of one shop, made at only 40 different moments, so that most of them tie and the id decides
    let x = 12345; const rnd = () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x / 4294967296; };
    const list = []; for (let i = 0; i < 613; i++) list.push(listing({ id: 'p' + String(Math.floor(rnd() * 1e6)).padStart(6, '0') + i, createdAt: NOW - Math.floor(rnd() * 40) * 3600000, isActive: rnd() > 0.2, stock: Math.floor(rnd() * 3) }));
    const c = catalogOf(list);
    const expected = list.slice().sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : 1)).map((p) => p.id);
    for (const limit of [1, 7, 29, 30]) {
      const got = walk((cursor) => c.mine({ sellerId: 'ada', cursor, limit }));
      assert.deepStrictEqual(got.ids, expected, 'page size ' + limit);
      assert.strictEqual(got.pages, Math.ceil(613 / limit));
    }
    const open = list.filter((p) => p.isActive).sort((a, b) => (b.createdAt - a.createdAt) || (a.id < b.id ? -1 : 1)).map((p) => p.id);
    assert.deepStrictEqual(walk((cursor) => c.shop({ sellerId: 'ada', cursor, limit: 13 })).ids, open);
  });
});

// A cursor says where one list had got to. Carried into another list it would cut that one at a
// place that means nothing there (review, 26 November 2026) - so each cursor carries a mark of the
// request it was made for, and is refused anywhere else.
describe('Catalog index: a cursor belongs to the request it came from', () => {
  const stock = () => { const list = []; for (let i = 0; i < 80; i++) list.push(listing({ id: 'k' + String(i).padStart(3, '0'), title: i % 2 ? 'Blue kettle' : 'Blue lamp', sellerId: i < 40 ? 'ada' : 'bola', category: i % 4 < 2 ? 'Home' : 'Garden', isPageShop: i >= 70, pageId: i >= 70 ? 'pg1' : null })); return catalogOf(list); };
  const bad = { error: 'bad cursor' };

  it('CURSOR-1: browsing: another category, another kind of shop or another person -> refused; the same request -> the next page', () => {
    const c = stock(), ask = (more) => c.browse(Object.assign({ now: NOW, seed: 's', viewer: 'u1', filter: { category: 'Home' }, limit: 10 }, more));
    const next = ask().next;
    assert.strictEqual(ask({ cursor: next }).items.length, 10);
    assert.strictEqual(ask({ cursor: next, filter: { category: 'HOME' } }).items.length, 10, 'the same category, spelt differently');
    assert.deepStrictEqual(ask({ cursor: next, filter: { category: 'Garden' } }), bad);
    assert.deepStrictEqual(ask({ cursor: next, filter: {} }), bad);
    assert.deepStrictEqual(ask({ cursor: next, filter: { category: 'Home', shop: 'pages' } }), bad);
    assert.deepStrictEqual(ask({ cursor: next, viewer: 'u2' }), bad);
  });
  it('CURSOR-2: searching: other words or another category -> refused; the same words in another order or letter case are the same search', () => {
    const c = stock(), first = c.search({ q: 'blue kettle', now: NOW, limit: 10 });
    assert.strictEqual(c.search({ q: 'blue kettle', now: NOW, limit: 10, cursor: first.next }).items.length, 10);
    assert.strictEqual(c.search({ q: 'BLUE  Kettle', now: NOW, limit: 10, cursor: first.next }).items.length, 10);
    assert.deepStrictEqual(c.search({ q: 'blue lamp', now: NOW, cursor: first.next }), bad);
    assert.deepStrictEqual(c.search({ q: 'blue', now: NOW, cursor: first.next }), bad);
    assert.deepStrictEqual(c.search({ q: 'blue kettle', now: NOW, filter: { category: 'Garden' }, cursor: first.next }), bad);
  });
  it('CURSOR-3: a shop: another seller, a Page instead of a person, or the owners\' view instead of the visitors\' -> refused', () => {
    const c = stock(), next = c.shop({ sellerId: 'ada', limit: 10 }).next;
    assert.strictEqual(c.shop({ sellerId: 'ada', limit: 10, cursor: next }).items.length, 10);
    assert.deepStrictEqual(c.shop({ sellerId: 'bola', cursor: next }), bad);
    assert.deepStrictEqual(c.shop({ pageId: 'pg1', cursor: next }), bad);
    assert.deepStrictEqual(c.mine({ sellerId: 'ada', cursor: next }), bad);
    assert.deepStrictEqual(c.shop({ sellerId: 'ada', cursor: c.mine({ sellerId: 'ada', limit: 10 }).next }), bad);
  });
  it('CURSOR-4: a cursor with its mark taken off, or made longer than any of ours, is refused', () => {
    const c = stock(), next = c.browse({ now: NOW, limit: 10 }).next;
    const o = JSON.parse(Buffer.from(next, 'base64url').toString('utf8'));
    assert.match(o.f, /^[0-9a-f]{8}$/);
    const without = Object.assign({}, o); delete without.f;
    assert.deepStrictEqual(c.browse({ now: NOW, cursor: encodeCursor(without) }), bad);
    assert.ok(!c.browse({ now: NOW, cursor: encodeCursor(Object.assign({}, o, { pad: 'x'.repeat(600) })) }).error, 'a little longer is still read');
    assert.deepStrictEqual(c.browse({ now: NOW, cursor: encodeCursor(Object.assign({}, o, { pad: 'x'.repeat(3000) })) }), bad);
    assert.ok(next.length < 250, 'ours are short: ' + next.length);
  });
  it('CURSOR-5: changing a cursor by hand shows nobody anything they would not be shown: who may not sell is left out of every page', () => {
    const c = stock(); c.standing.set('sellers', 'bola', true);
    const o = JSON.parse(Buffer.from(c.browse({ now: NOW, limit: 10 }).next, 'base64url').toString('utf8'));
    // "before everything", and with interests of the forger's own choosing - in favour of the shop that may not sell
    const forged = encodeCursor(Object.assign({}, o, { s: 1e9, id: '', i: { c: [['home', 80]], s: [['bola', 100]] } }));
    const all = walk((cursor) => c.browse({ now: NOW, limit: 30, cursor: cursor || forged })).ids;
    assert.strictEqual(all.length, 40);
    assert.ok(all.every((id) => c.get(id).sellerId === 'ada'));
  });
  it('CURSOR-6: the longest cursor this index can make - ten long category names, ten long shop ids, twelve long words, six prices, a long state, eight long "bought together" ids, a long seed, a listing id as long as an id may be - is still one it accepts', () => {
    const longId = (n) => 'L'.repeat(196) + String(n).padStart(4, '0'), list = [];
    for (let i = 0; i < 40; i++) list.push(listing({ id: longId(i), sellerId: 's' + i }));
    const c = catalogOf(list), cats = {}, sellers = {}, words = {}, prices = {}, co = {};
    for (let i = 0; i < 12; i++) {
      const n = String(i).padStart(2, '0');
      cats['c'.repeat(38) + n] = 80; sellers['s'.repeat(38) + n] = 100; words['w'.repeat(38) + n] = 60; prices['p'.repeat(38) + n] = { m: 8.999, w: 5 }; co['k'.repeat(78) + n] = 50;
    }
    const first = c.browse({ now: NOW, seed: 'z'.repeat(40), interests: { cats, sellers, words, prices, co, state: 'x'.repeat(40) }, limit: 10 });
    assert.ok(first.next.length > 3000 && first.next.length <= 4000, 'its length: ' + first.next.length);
    assert.strictEqual(walk((cursor) => c.browse({ now: NOW, cursor: cursor || first.next, limit: 10 })).ids.length, 30);
  });
});

// The marketplace's order leans towards what a person looks at - and that changes every time they
// open a listing. An independent review (26 November 2026) pointed out that the order took those
// interests afresh on each page, so the list could shift under someone who looked at one item and
// went on scrolling. What the order is built from is now fixed on the first page and travels in the
// cursor.
describe('Catalog index: every page of one scroll is ordered by what the first page was ordered by', () => {
  // 120 listings in 6 categories from 30 shops
  const stock = () => { const cats = ['Home', 'Garden', 'Fashion', 'Phones', 'Toys', 'Books'], list = []; for (let i = 0; i < 120; i++) list.push(listing({ id: 'k' + String(i).padStart(3, '0'), sellerId: 's' + (i % 30), category: cats[i % 6], createdAt: NOW - (i % 17) * DAY })); return catalogOf(list); };
  const A = { cats: { fashion: 70, toys: 30 }, sellers: { s3: 90 } }, B = { cats: { books: 80, phones: 60 }, sellers: { s11: 100, s12: 100 } };

  it('INTEREST-1: the person opens a listing between two pages and their interests change: the next page carries on exactly as it was going to; a NEW visit is ordered by the new interests', () => {
    const c = stock();
    const whole = walk((cursor) => c.browse({ now: NOW, seed: 'x', interests: A, cursor })).ids;
    const p1 = c.browse({ now: NOW, seed: 'x', interests: A });
    const p2 = c.browse({ now: NOW, seed: 'x', interests: B, cursor: p1.next });
    assert.deepStrictEqual(idsOf(p2), whole.slice(30, 60));
    const p3 = c.browse({ now: NOW, seed: 'x', cursor: p2.next });
    assert.deepStrictEqual(idsOf(p3), whole.slice(60, 90), 'and the page after it, with no interests handed in at all');
    assert.notDeepStrictEqual(idsOf(c.browse({ now: NOW, seed: 'x', interests: B })), idsOf(p1));
    assert.strictEqual(c.browse({ now: NOW, seed: 'x', interests: B }).items[0].category, 'Books');
  });
  it('INTEREST-2: what counts is the ten categories and the ten shops that weigh most, as whole numbers no higher than their cap - and the first page is already ordered by exactly that', () => {
    const cats = {}, sellers = {};
    for (let i = 0; i < 25; i++) { cats['cat' + String(i).padStart(2, '0')] = i + 0.4; sellers['s' + i] = 200 - i; }
    Object.assign(cats, { '#Fashion': 500, fashion: 3, nothing: 0, minus: -5, notANumber: 'x' });
    const snap = snapshotOf({ cats, sellers });
    assert.deepStrictEqual(snap.c, [['fashion', 80], ['cat24', 24], ['cat23', 23], ['cat22', 22], ['cat21', 21], ['cat20', 20], ['cat19', 19], ['cat18', 18], ['cat17', 17], ['cat16', 16]]);
    assert.deepStrictEqual(snap.s, ['s0', 's1', 's10', 's11', 's12', 's13', 's14', 's15', 's16', 's17'].map((id) => [id, 100]), 'equal weights: by name, so that it is always the same ten');
    assert.deepStrictEqual([snapshotOf(null), snapshotOf({ cats: 'x', sellers: [5, 6] })], [{ c: [], s: [] }, { c: [], s: [] }]);
    const c = stock(), first = c.browse({ now: NOW, seed: 'x', interests: { cats, sellers } });
    assert.deepStrictEqual(JSON.parse(Buffer.from(first.next, 'base64url').toString('utf8')).i, snap, 'the cursor carries it');
    assert.deepStrictEqual(idsOf(first), idsOf(c.browse({ now: NOW, seed: 'x', interests: { cats: Object.fromEntries(snap.c), sellers: Object.fromEntries(snap.s) } })));
  });
  it('INTEREST-3: a browse cursor without what it was ordered by - the interests, the moment, the seed - or with something else in their place, is refused', () => {
    const c = stock(), o = JSON.parse(Buffer.from(c.browse({ now: NOW, seed: 'x', interests: A }).next, 'base64url').toString('utf8'));
    assert.deepStrictEqual(o.i, { c: [['fashion', 70], ['toys', 30]], s: [['s3', 90]] });
    const withI = (i) => c.browse({ now: NOW, cursor: encodeCursor(Object.assign({}, o, { i })) });
    assert.ok(!withI(o.i).error);
    for (const i of [undefined, null, 'x', {}, { c: [], s: 'x' }, { c: [['fashion', 81]], s: [] }, { c: [['fashion', 0]], s: [] }, { c: [['fashion', 1.5]], s: [] }, { c: [['fashion', '5']], s: [] }, { c: [['', 5]], s: [] },
      { c: [['x'.repeat(41), 5]], s: [] }, { c: [['fashion', 5, 1]], s: [] }, { c: ['fashion'], s: [] }, { c: [], s: [['s1', 101]] }, { c: Array.from({ length: 11 }, (x, k) => ['c' + k, 5]), s: [] }, { c: [], s: Array.from({ length: 11 }, (x, k) => ['s' + k, 5]) }])
      assert.deepStrictEqual(withI(i), { error: 'bad cursor' }, JSON.stringify(i));
    for (const gone of ['t', 'seed']) { const x = Object.assign({}, o); delete x[gone]; assert.deepStrictEqual(c.browse({ now: NOW, cursor: encodeCursor(x) }), { error: 'bad cursor' }, 'without ' + gone); }
    assert.deepStrictEqual(c.browse({ now: NOW, cursor: encodeCursor(Object.assign({}, o, { seed: 'y'.repeat(41) })) }), { error: 'bad cursor' });
    const s = JSON.parse(Buffer.from(c.search({ q: 'kettle', now: NOW }).next, 'base64url').toString('utf8')); delete s.t;
    assert.deepStrictEqual(c.search({ q: 'kettle', now: NOW, cursor: encodeCursor(s) }), { error: 'bad cursor' }, 'a search cursor without its moment');
  });
});

// "One pass keeps only the rows a page needs" was true of the cutting, but the list being cut was
// still built whole in memory first (review, 26 November 2026). Now each list hands its rows over one
// at a time, and what was looked at and held can be read back - so that it can be tested.
describe('Catalog index: what a list costs to answer', () => {
  // 200 shops with 25 listings each = 5,000 listings; 40 of the shops may not sell
  const big = () => {
    const list = [];
    for (let s = 0; s < 200; s++) for (let i = 0; i < 25; i++) list.push(listing({ id: 'p' + String(s).padStart(3, '0') + '_' + String(i).padStart(2, '0'), sellerId: 's' + s, createdAt: NOW - i * 3600000, rating: (s + i) % 6 }));
    const c = catalogOf(list);
    for (let s = 0; s < 40; s++) c.standing.set('sellers', 's' + s, true);
    return c;
  };

  // The rule for the marketplace's order, written the plain way: everything in memory, each shop's
  // listings sorted and stepped down, then all of it sorted. What the index hands out a page at a time
  // must be exactly this, in exactly this order - however it goes about it.
  function plainRows(list, { now, seed = '', interests = {}, viewer = '', category = '', notShown = [] }) {
    const like = snapshotOf(interests), cats = new Map(like.c), shops = new Map(like.s), byShop = new Map(), all = [];
    const order = (a, b) => (b.s - a.s) || (a.id < b.id ? -1 : 1);
    for (const p of list) {
      if (p.isActive === false || notShown.includes(p.sellerId) || (category && key(p.category) !== key(category))) continue;
      const quality = Math.min(p.rating, 5) * 4 + Math.min(Math.log2(1 + p.soldCount) * 4, 20), recency = 20 * Math.exp(-Math.max(0, (now - p.createdAt) / 86400000) / 14);
      const forShop = (shops.get(key(p.sellerId)) || 0) * 0.3 - (p.sellerId === viewer ? 25 : 0);
      if (!byShop.has(p.sellerId)) byShop.set(p.sellerId, []);
      byShop.get(p.sellerId).push({ id: p.id, s: (cats.get(key(p.category)) || 0) + forShop + quality + recency + hash01(seed + '|' + p.id) * 6 + (p.stock > 0 ? 0 : -1000) });
    }
    for (const rows of byShop.values()) rows.sort(order).forEach((r, i) => all.push({ id: r.id, s: Math.round((r.s - Math.min(i, 10) * 12) * 1000) / 1000 }));
    return all.sort(order);
  }
  const plainOrder = (list, ask) => plainRows(list, ask).map((r) => r.id);
  // shops[k] listings for shop k, with everything that decides a place chosen at random - but the same every run
  function uneven(shops, seedNumber) {
    let x = seedNumber; const rnd = () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
    const cats = ['Home', 'Garden', 'Fashion', 'Phones & Tablets', 'Toys', 'Books', 'Cars', 'Food'], list = [];
    shops.forEach((n, s) => { for (let i = 0; i < n; i++) list.push(listing({ id: 'p' + String(s).padStart(2, '0') + '_' + String(i).padStart(4, '0'), sellerId: 's' + s, category: cats[Math.floor(rnd() * 8)],
      stock: rnd() < 0.15 ? 0 : 1 + Math.floor(rnd() * 9), isActive: rnd() > 0.1, rating: [0, 0, 3, 4, 4.5, 5][Math.floor(rnd() * 6)], soldCount: Math.floor(rnd() * rnd() * 400), createdAt: NOW - Math.floor(rnd() * 12) * DAY })); });
    for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }   // they do not arrive in the order they are ranked in
    return list;
  }
  // every page of one request, and the most rows held while answering any one of them
  function walkWatching(c, ask) { let most = 0; const all = walk((cursor) => { const r = c.browse(Object.assign({}, ask, { cursor })); most = Math.max(most, c.lastWork.mostHeld); return r; }); return Object.assign(all, { most }); }

  it('WORK-1: the marketplace\'s order over 5,000 listings: never more is held than the page being filled and the ten best of the shop in hand; a shop that may not sell is passed over whole, its listings not looked at', () => {
    const c = big(), first = c.browse({ now: NOW, seed: 'x' });
    assert.strictEqual(first.items.length, 30);
    assert.deepStrictEqual(c.lastWork, { scanned: 160 * 25, mostHeld: 30 + 1 + 10 + 1 }, 'the page and one more, the shop\'s ten, the listing in hand');
    const all = walkWatching(c, { now: NOW, seed: 'x' });
    assert.deepStrictEqual([all.ids.length, new Set(all.ids).size, all.pages, all.most], [4000, 4000, 134, 42]);
  });
  // The second version worked through one shop at a time but still collected and sorted ALL of that
  // shop's listings - fine with 25 a shop, which is all its test tried (review, 26 November 2026).
  it('WORK-4: ONE shop with 5,000 listings among small ones: every listing that may be shown is reached exactly once, in exactly the order the rule gives - and never more than 42 rows are held, on any of the pages', () => {
    const list = uneven([5000, 3, 1, 40, 12], 11), c = catalogOf(list);
    const ask = { now: NOW, seed: 'monday', interests: { cats: { fashion: 70, toys: 30 }, sellers: { s0: 90, s3: 100 } } };
    const expected = plainOrder(list, ask), got = walkWatching(c, ask);
    assert.ok(expected.length > 4400 && expected.filter((id) => id.startsWith('p00_')).length > 4400, 'the big shop has thousands that may be shown: ' + expected.length);
    assert.strictEqual(new Set(got.ids).size, got.ids.length, 'none twice');
    assert.deepStrictEqual(got.ids.slice().sort(), expected.slice().sort(), 'none missing, none that should not be there');
    assert.deepStrictEqual(got.ids, expected, 'in the order the rule gives');
    assert.deepStrictEqual([got.pages, got.most], [Math.ceil(expected.length / 30), 42]);
    assert.strictEqual(c.lastWork.scanned, list.length, 'each page looks at every listing once - that part does grow with the marketplace');
  });
  it('WORK-5: shops of 1, 2, 3, 9, 10, 11, 12, 40, 300 and 1,500 listings; interests, the person\'s own shop, a shop that may not sell, a blocked one, a category, two page sizes: always the order the rule gives, never more held than the page and twelve rows', () => {
    const list = uneven([1, 2, 3, 9, 10, 11, 12, 40, 300, 1500], 22), c = catalogOf(list);
    c.standing.set('sellers', 's7', true);
    const requests = [
      [{ seed: 'tuesday', interests: { cats: { 'phones & tablets': 55, books: 80 }, sellers: { s9: 100, s8: 40, s3: 7 } } }, ['s7']],
      [{ seed: 'own', viewer: 's9' }, ['s7']],
      [{ seed: 'blocked', blocked: new Set(['s9', 's4']) }, ['s7', 's9', 's4']],
      [{ seed: 'cat', filter: { category: 'home' }, interests: { cats: { home: 80 }, sellers: { s8: 100 } } }, ['s7']],
    ];
    for (const limit of [30, 7]) for (const [ask, notShown] of requests) {
      const expected = plainOrder(list, { now: NOW, seed: ask.seed, interests: ask.interests, viewer: ask.viewer, category: ask.filter && ask.filter.category, notShown });
      const got = walkWatching(c, Object.assign({ now: NOW, limit }, ask));
      assert.deepStrictEqual(got.ids, expected, ask.seed + ', ' + limit + ' a page');
      assert.strictEqual(new Set(got.ids).size, got.ids.length);
      assert.ok(got.most <= limit + 12, ask.seed + ', ' + limit + ' a page: ' + got.most + ' rows held');
    }
  });
  it('WORK-6: the places themselves, one shop of 1, 2, 9, 10, 11, 12 or 25 listings: each of the first ten one step below the one before, all the others on the tenth step - to the thousandth of a point', () => {
    for (const n of [1, 2, 9, 10, 11, 12, 25]) {
      const list = []; for (let i = 0; i < n; i++) list.push(listing({ id: 'p' + String(i).padStart(2, '0'), createdAt: NOW - i * DAY, rating: i % 6, soldCount: i * 3 }));
      const c = catalogOf(list), expected = plainRows(list, { now: NOW }), got = [];
      // a page of ONE listing hands out a cursor that says that listing's place: read every one of them
      for (let cursor = null; ;) {
        const r = c.browse({ now: NOW, limit: 1, cursor }); if (!r.next) break;
        const o = JSON.parse(Buffer.from(r.next, 'base64url').toString('utf8')); got.push({ id: o.id, s: o.s }); cursor = r.next;
        assert.ok(got.length <= n, n + ' listings: the list never ended');
      }
      assert.deepStrictEqual(got, expected.slice(0, n - 1), n + ' listings');   // (the last listing hands out no cursor)
      // and, readable without the rule's arithmetic: with the steps put back, the shop's listings stand in their own order of merit
      expected.map((r, i) => r.s + Math.min(i, 10) * 12).forEach((merit, i, all) => { if (i) assert.ok(merit <= all[i - 1] + 0.002, n + ' listings, place ' + (i + 1)); });
    }
  });
  it('WORK-2: a search over the same 5,000: each listing is looked at once and never more than the page (and one row more) is held', () => {
    const c = big(), r = c.search({ q: 'kettle', now: NOW });
    assert.strictEqual(r.items.length, 30);
    assert.deepStrictEqual(c.lastWork, { scanned: 5000, mostHeld: 31 });
    c.search({ q: 'kettle', now: NOW, limit: 5 });
    assert.strictEqual(c.lastWork.mostHeld, 6);
  });
  it('WORK-3: one shop\'s page looks only at that shop\'s listings - a person\'s or a Page\'s - however many others there are; "similar" holds only the few it returns', () => {
    const c = big();
    c.upsert('pg_item_1', listing({ sellerId: 's50', isPageShop: true, pageId: 'pg9' })); c.upsert('pg_item_2', listing({ sellerId: 's51', isPageShop: true, pageId: 'pg9' }));
    c.standing.set('pages', 'pg9', false);
    assert.strictEqual(c.shop({ sellerId: 's50' }).total, 25);
    assert.deepStrictEqual(c.lastWork, { scanned: 26, mostHeld: 25 }, 'its own 25, and the one it listed for a Page - which is passed over');
    assert.deepStrictEqual([idsOf(c.shop({ pageId: 'pg9' })).sort(), c.lastWork.scanned], [['pg_item_1', 'pg_item_2'], 2]);
    assert.deepStrictEqual([c.mine({ sellerId: 's3' }).total, c.lastWork.scanned], [25, 25]);
    assert.deepStrictEqual([c.shop({ sellerId: 'nobody' }).total, c.lastWork.scanned], [0, 0]);
    assert.strictEqual(c.similar('p050_00').length, 12);
    assert.deepStrictEqual(c.lastWork, { scanned: 5002, mostHeld: 13 });
  });
  it('GROUP-1: a listing rewritten under another seller or another Page, removed, or cleared away is found where it now is - and nowhere it was', () => {
    const c = catalogOf([listing({ id: 'x', sellerId: 'a' }), listing({ id: 'y', sellerId: 'a' })]);
    c.upsert('x', listing({ sellerId: 'b' })); c.standing.set('sellers', 'b', false);
    assert.deepStrictEqual([idsOf(c.shop({ sellerId: 'a' })), idsOf(c.shop({ sellerId: 'b' }))], [['y'], ['x']]);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })).sort(), ['x', 'y']);
    c.upsert('x', listing({ sellerId: 'b', isPageShop: true, pageId: 'pg1' })); c.standing.set('pages', 'pg1', false);
    assert.deepStrictEqual([idsOf(c.shop({ sellerId: 'b' })), idsOf(c.shop({ pageId: 'pg1' }))], [[], ['x']]);
    c.upsert('x', listing({ sellerId: 'b', isPageShop: true, pageId: 'pg2' })); c.standing.set('pages', 'pg2', false);
    assert.deepStrictEqual([idsOf(c.shop({ pageId: 'pg1' })), idsOf(c.shop({ pageId: 'pg2' }))], [[], ['x']]);
    assert.deepStrictEqual([c.remove('x'), c.remove('x')], [true, false]);
    assert.deepStrictEqual([idsOf(c.shop({ pageId: 'pg2' })), idsOf(c.mine({ sellerId: 'b' })), idsOf(c.browse({ now: NOW }))], [[], [], ['y']]);
    c.clear();
    assert.deepStrictEqual([c.size, idsOf(c.browse({ now: NOW })), idsOf(c.mine({ sellerId: 'a' })), c.standing.all()], [0, [], [], { sellers: [], pages: [] }]);
  });
});

describe('Catalog index: search', () => {
  const shopful = () => catalogOf([
    listing({ id: 'kettle', title: 'Blue electric kettle', sellerId: 'a' }),
    listing({ id: 'phone', title: 'Samsung Galaxy A14', description: 'Blue, 64GB, with charger', category: 'Phones & Tablets', sellerId: 'b' }),
    listing({ id: 'case', title: 'Phone case', description: 'Fits Samsung Galaxy phones', category: 'Phones & Tablets', sellerId: 'c' }),
    listing({ id: 'dress', title: 'Ankara dress', sellerName: 'Kano Fabrics', category: 'Fashion', sellerId: 'd' }),
  ]);
  const ids = (c, q, more) => idsOf(c.search(Object.assign({ q, now: NOW }, more)));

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
    c.standing.set('sellers', 'bad', true);
    assert.deepStrictEqual(ids(c, 'kettle'), ['here', 'gone']);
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
    assert.deepStrictEqual([idsOf(r), r.total, r.next], [['new', 'old'], 2, '']);
    assert.deepStrictEqual(idsOf(c.shop({ pageId: 'pg1' })), ['pagey']);
  });
  // The first version had ONE function with an "everything" switch; a route that passed the switch on
  // from the request would have shown any visitor a shop's paused listings (review, 26 November 2026).
  it('SHOP-2: visitors and the shop\'s own people are asked about with two different functions - there is no switch a request could flip', () => {
    const c = catalogOf([listing({ id: 'live' }), listing({ id: 'paused', isActive: false }), listing({ id: 'gone', stock: 0 })]);
    assert.deepStrictEqual(idsOf(c.shop({ sellerId: 'ada' })).sort(), ['gone', 'live']);
    assert.deepStrictEqual(idsOf(c.shop({ sellerId: 'ada', everything: true, mine: true, all: true })).sort(), ['gone', 'live'], 'whatever else a caller passes');
    assert.deepStrictEqual(idsOf(c.mine({ sellerId: 'ada' })).sort(), ['gone', 'live', 'paused']);
    c.standing.set('sellers', 'ada', true);
    assert.deepStrictEqual(c.shop({ sellerId: 'ada' }).items, [], 'a shop nobody is shown is empty to visitors');
    assert.strictEqual(c.mine({ sellerId: 'ada' }).total, 3, 'but its owner still sees it');
  });
  it('SHOP-3: a seller with 70 listings: every one is reachable, in pages', () => {
    const list = []; for (let i = 0; i < 70; i++) list.push(listing({ id: 'p' + i, createdAt: NOW - i * 1000 }));
    const c = catalogOf(list), all = walk((cursor) => c.mine({ sellerId: 'ada', cursor }));
    assert.deepStrictEqual([all.ids.length, new Set(all.ids).size, all.pages, all.ids[0], all.ids[69]], [70, 70, 3, 'p0', 'p69']);
    const p1 = c.mine({ sellerId: 'ada' }), p3 = c.mine({ sellerId: 'ada', cursor: c.mine({ sellerId: 'ada', cursor: p1.next }).next });
    assert.deepStrictEqual([p1.total, p3.total, p3.items.length], [70, 70, 10], 'every page says how many there are in all');
  });
  it('CATS-1: the categories that have something to show, the fullest first, under the spelling most listings use', () => {
    const c = catalogOf([listing({ id: 'a', category: 'Fashion' }), listing({ id: 'b', category: 'fashion' }), listing({ id: 'c', category: 'Fashion' }), listing({ id: 'd', category: 'Home' }),
      listing({ id: 'e', category: 'Toys', isActive: false }), listing({ id: 'f', category: 'Cars', sellerId: 'bad' }), listing({ id: 'g', category: '' })]);
    c.standing.set('sellers', 'bad', true);
    assert.deepStrictEqual(c.categories(), [{ name: 'Fashion', count: 3 }, { name: 'Home', count: 1 }]);
  });
  it('CATS-2: a category is whatever a listing says it is, so there could be any number of them: only the sixty fullest are handed out', () => {
    const list = []; for (let k = 0; k < 150; k++) for (let i = 0; i <= k % 5; i++) list.push(listing({ id: 'c' + k + '_' + i, sellerId: 's' + k, category: 'Category ' + String(k).padStart(3, '0') }));
    const c = catalogOf(list), cats = c.categories();
    assert.deepStrictEqual([cats.length, cats[0].count, cats[29].count, cats[30].count, cats[59].count], [60, 5, 5, 4, 4], 'the thirty with five listings, then the thirty with four');
    assert.strictEqual(c.lastWork.mostHeld, 150, 'counting them does take one entry for each');
  });
  it('SIMILAR-1: the same category, the nearest in price first, in stock only, never the listing itself', () => {
    const c = catalogOf([listing({ id: 'me', priceNgn: 10000 }), listing({ id: 'near', priceNgn: 11000, sellerId: 'b' }), listing({ id: 'far', priceNgn: 90000, sellerId: 'c' }),
      listing({ id: 'gone', priceNgn: 10000, stock: 0, sellerId: 'd' }), listing({ id: 'other', category: 'Fashion', priceNgn: 10000, sellerId: 'e' })]);
    assert.deepStrictEqual(c.similar('me').map((x) => x.id), ['near', 'far']);
    assert.deepStrictEqual(c.similar('me', { limit: 1 }).map((x) => x.id), ['near']);
    assert.deepStrictEqual(c.similar('no-such-listing'), []);
  });
});

describe('Catalog index: kept filled, with who-may-sell kept current', () => {
  // A stand-in for Firestore: the test plays its part.
  function firestore({ restricted = {}, version } = {}) {
    const fs = { attached: 0, stops: 0, next: null, fail: null, timers: [], lookups: [], failLookups: 0, clock: NOW, version, versionReads: 0, failVersion: false, answer: null,
      restricted: { sellers: new Set(restricted.sellers || []), pages: new Set(restricted.pages || []) } };
    fs.listen = (onNext, onError) => { fs.attached++; fs.next = onNext; fs.fail = onError; return () => { fs.stops++; }; };
    fs.wait = (fn, ms) => { fs.timers.push({ fn, ms }); };
    fs.now = () => fs.clock;
    // each one's own record, as it stands at the moment the look-up is made
    fs.records = (ask) => ({ sellers: new Map(ask.sellers.map((id) => [id, fs.restricted.sellers.has(id)])), pages: new Map(ask.pages.map((id) => [id, fs.restricted.pages.has(id)])) });
    fs.lookup = async (ask) => {
      fs.lookups.push({ sellers: [...ask.sellers].sort(), pages: [...ask.pages].sort() });
      if (fs.failLookups > 0) { fs.failLookups--; throw new Error('UNAVAILABLE'); }
      return fs.answer ? fs.answer(ask) : fs.records(ask);
    };
    fs.readVersion = async () => { fs.versionReads++; if (fs.failVersion) throw new Error('UNAVAILABLE'); return fs.version; };
    fs.all = (docs) => fs.next({ docs: Object.entries(docs).map(([id, d]) => ({ id, data: () => d })), docChanges: () => [] });
    fs.changes = (list) => fs.next({ docs: [], docChanges: () => list.map(([type, id, d]) => ({ type, doc: { id, data: () => d } })) });
    // the oldest timer that was set for `ms` goes off (the clock is the test's to move)
    fs.fire = (ms) => { const i = fs.timers.findIndex((t) => t.ms === ms); assert.ok(i >= 0, 'no timer of ' + ms + ' ms is waiting - waiting: ' + fs.timers.map((t) => t.ms).join(', ')); fs.timers.splice(i, 1)[0].fn(); };
    fs.waiting = (ms) => fs.timers.filter((t) => t.ms === ms).length;
    return fs;
  }
  const quiet = { error: () => {} };
  const idle = () => new Promise((r) => setImmediate(r));   // lets the look-ups that have been started finish
  const feedOf = (c, fs, { withVersion = false, opts } = {}) => keepFilled(c, { listen: fs.listen, lookup: fs.lookup, version: withVersion ? fs.readVersion : undefined }, Object.assign({ wait: fs.wait, now: fs.now, log: quiet }, opts));
  const shownIn = (c) => idsOf(c.browse({ now: NOW })).sort();
  const MIN = 60000;

  it('FILL-1: nothing is read until start(); then nothing is usable until the listings AND everyone\'s standing are in', async () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs);
    assert.deepStrictEqual([fs.attached, fs.timers.length, feed.state.started, feed.usable()], [0, 0, false, { ok: false, why: 'starting' }]);
    feed.start(); feed.start();
    assert.strictEqual(fs.attached, 1, 'started once, however often it is asked');
    fs.all({ p1: listing({}), p2: listing({ sellerId: 'b' }) });
    assert.deepStrictEqual([c.size, feed.state.ready, feed.usable()], [2, true, { ok: false, why: 'who may sell is not known' }]);
    assert.deepStrictEqual(shownIn(c), [], 'held, but nobody has been looked up yet: not shown');
    await idle();
    assert.deepStrictEqual(fs.lookups, [{ sellers: ['ada', 'b'], pages: [] }]);
    assert.deepStrictEqual(feed.usable(), { ok: true, why: '' });
    assert.deepStrictEqual(shownIn(c), ['p1', 'p2']);
    assert.deepStrictEqual([feed.state.docsSeen, feed.state.fills.length, feed.state.idsLookedUp], [2, 1, 2]);
  });
  it('FILL-2: after that only what changed is sent: added, changed and removed listings land; a listing from someone not looked up yet waits until they have been', async () => {
    const c = makeCatalog(), fs = firestore({ restricted: { sellers: ['crook'] } }), feed = feedOf(c, fs); feed.start();
    fs.all({ p1: listing({}), p2: listing({}) }); await idle();
    fs.changes([['added', 'p3', listing({ title: 'New lamp', sellerId: 'newcomer' })], ['added', 'p4', listing({ sellerId: 'crook' })], ['modified', 'p1', listing({ title: 'Red kettle', stock: 0 })], ['removed', 'p2', listing({})]]);
    assert.deepStrictEqual([c.size, c.get('p1').title, c.get('p1').stock, c.get('p2'), c.get('p3').title], [3, 'Red kettle', 0, null, 'New lamp']);
    assert.deepStrictEqual(shownIn(c), ['p1'], 'the two newcomers are not shown yet');
    await idle();
    assert.deepStrictEqual(fs.lookups[1], { sellers: ['crook', 'newcomer'], pages: [] }, 'only the ones not looked up before');
    assert.deepStrictEqual(shownIn(c), ['p1', 'p3'], 'the one in good standing is in; the banned one never was');
    assert.strictEqual(feed.state.docsSeen, 6);
  });
  it('FILL-3: a Page\'s listing: the Page is looked up as well as the seller', async () => {
    const c = makeCatalog(), fs = firestore({ restricted: { pages: ['pg_bad'] } }), feed = feedOf(c, fs); feed.start();
    fs.all({ a: listing({ sellerId: 'owner1', isPageShop: true, pageId: 'pg_ok' }), b: listing({ sellerId: 'owner2', isPageShop: true, pageId: 'pg_bad' }), c: listing({ sellerId: 'solo' }) }); await idle();
    assert.deepStrictEqual(fs.lookups, [{ sellers: ['owner1', 'owner2', 'solo'], pages: ['pg_bad', 'pg_ok'] }]);
    assert.deepStrictEqual(shownIn(c), ['a', 'c']);
  });
  it('FILL-4: the live query fails -> the old one is stopped and it is attached again after 5 s, then 15 s, then every minute; for five minutes the index goes on answering with what it has, then it says it is out of date', async () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs); feed.start();
    fs.all({ p1: listing({}) }); await idle();
    fs.fail(new Error('UNAVAILABLE'));
    assert.deepStrictEqual([fs.stops, fs.attached, c.size, feed.state.live, feed.state.lastError, fs.waiting(5000)], [1, 1, 1, false, 'UNAVAILABLE', 1]);
    fs.clock += 5 * MIN;
    assert.deepStrictEqual(feed.usable(), { ok: true, why: '' });
    fs.clock += 1;
    assert.deepStrictEqual(feed.usable(), { ok: false, why: 'the listings are out of date' });
    fs.fire(5000); fs.fail(new Error('again'));
    assert.deepStrictEqual([fs.attached, fs.waiting(15000)], [2, 1]);
    fs.fire(15000); fs.fail(new Error('again')); fs.fire(60000); fs.fail(new Error('again'));
    assert.deepStrictEqual([fs.attached, fs.waiting(60000)], [4, 1]);
    assert.strictEqual(c.size, 1);
  });
  it('FILL-5: on attaching again the whole list comes afresh: a listing deleted while nobody was listening is gone, everyone is looked up again, and the waits start over', async () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs); feed.start();
    fs.all({ p1: listing({}), p2: listing({}) }); await idle();
    fs.fail(new Error('UNAVAILABLE')); fs.fire(5000);
    fs.all({ p2: listing({}), p9: listing({ sellerId: 'z' }) }); await idle();   // p1 was deleted in the meantime
    assert.deepStrictEqual([c.get('p1'), c.size, feed.state.failures, feed.state.live, feed.state.fills.length], [null, 2, 0, true, 2]);
    assert.deepStrictEqual(fs.lookups[fs.lookups.length - 1], { sellers: ['ada', 'z'], pages: [] });
    assert.deepStrictEqual(feed.usable(), { ok: true, why: '' });
    fs.fail(new Error('later'));
    assert.strictEqual(fs.waiting(5000), 1);
  });
  it('FILL-6: a failure reported twice for one attachment starts one new attachment, not two; nothing that comes from an attachment that is over counts; a listen() that throws is a failure like any other', () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs); feed.start();
    const deadNext = fs.next, deadFail = fs.fail;
    deadFail(new Error('a')); deadFail(new Error('b'));
    assert.strictEqual(fs.waiting(5000), 1);
    fs.fire(5000);
    deadNext({ docs: [{ id: 'ghost', data: () => listing({}) }], docChanges: () => [] });
    assert.deepStrictEqual([c.size, feed.state.ready], [0, false], 'the dead attachment\'s snapshot is not taken');
    deadFail(new Error('c'));
    assert.deepStrictEqual([fs.attached, fs.waiting(15000)], [2, 0], 'and its failure starts nothing');
    const waits = []; let tries = 0;
    keepFilled(makeCatalog(), { listen: () => { tries++; throw new Error('no connection'); }, lookup: async () => null }, { wait: (fn, ms) => { waits.push(ms); }, log: quiet }).start();
    assert.deepStrictEqual([tries, waits.includes(5000)], [1, true]);
  });
  // The first version handed out a promise that settled on the first snapshot - and never, if the
  // query failed before one came: a route waiting on it would have hung (review, 26 November 2026).
  it('FILL-7: waiting to be usable never lasts longer than it was told to: no snapshot ever comes -> "no" after that time, not a wait for ever', async () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs); feed.start();
    const asked = feed.whenReady(8000);
    assert.strictEqual(await Promise.race([asked, idle().then(() => 'still waiting')]), 'still waiting');
    fs.fail(new Error('PERMISSION_DENIED'));                 // it fails before any snapshot at all
    assert.strictEqual(await Promise.race([asked, idle().then(() => 'still waiting')]), 'still waiting');
    fs.fire(8000);
    assert.strictEqual(await asked, false);
    assert.deepStrictEqual(feed.usable(), { ok: false, why: 'starting' });
    // ...and "yes" as soon as it is, when that comes in time
    fs.fire(5000);
    const again = feed.whenReady(8000);
    fs.all({ p1: listing({}) });
    assert.strictEqual(await again, true);
    assert.strictEqual(await feed.whenReady(8000), true, 'at once when it already is');
    fs.fire(8000);                                           // the timer of a wait that ended well goes off: nothing happens
    assert.deepStrictEqual(feed.usable(), { ok: true, why: '' });
  });
  it('FILL-8: who-may-sell cannot be read -> the listings are held but nothing is usable or shown; it is tried again after 5 s, then 15 s - and a change that arrives meanwhile waits its turn', async () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs); feed.start();
    fs.failLookups = 2;
    fs.all({ p1: listing({}) }); await idle();
    assert.deepStrictEqual([fs.lookups.length, feed.usable(), feed.state.standingError], [1, { ok: false, why: 'who may sell is not known' }, 'UNAVAILABLE']);
    assert.deepStrictEqual(shownIn(c), []);
    fs.changes([['added', 'p2', listing({ sellerId: 'b' })]]); await idle();
    assert.deepStrictEqual([fs.lookups.length, fs.waiting(5000)], [1, 1], 'not asked again before its time');
    fs.fire(5000); await idle();
    assert.deepStrictEqual([fs.lookups.length, fs.waiting(15000), feed.usable().ok], [2, 1, false]);
    fs.fire(15000); await idle();
    assert.deepStrictEqual([fs.lookups.length, fs.lookups[2], feed.usable(), feed.state.standingError], [3, { sellers: ['ada', 'b'], pages: [] }, { ok: true, why: '' }, '']);
    assert.deepStrictEqual(shownIn(c), ['p1', 'p2']);
  });
  it('FILL-9: an answer that leaves out anyone asked about, or says something other than yes or no, is a failed look-up - nobody is taken to be in good standing', async () => {
    const answers = {
      'one left out': (ask) => ({ sellers: new Map(ask.sellers.slice(1).map((id) => [id, false])), pages: new Map() }),
      'not a yes or a no': (ask) => ({ sellers: new Map(ask.sellers.map((id) => [id, undefined])), pages: new Map() }),
      'no lists in it': () => ({}),
      'nothing at all': () => null,
    };
    for (const [what, answer] of Object.entries(answers)) {
      const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs); feed.start();
      fs.answer = answer;
      fs.all({ p1: listing({}), p2: listing({ sellerId: 'b' }) }); await idle();
      assert.strictEqual(feed.usable().ok, false, what);
      assert.match(feed.state.standingError, /^sellers: [12] of the 2 asked about were not answered$/, what);
      assert.deepStrictEqual(shownIn(c), [], what);
    }
  });
  it('FILL-10: with a version to ask: unchanged -> one read, nobody looked up again, what is held stays current; changed -> everyone is looked up again; and everyone again anyway after six hours', async () => {
    const c = makeCatalog(), fs = firestore({ version: 7 }), feed = feedOf(c, fs, { withVersion: true }); feed.start();
    fs.all({ p1: listing({}), p2: listing({ sellerId: 'b' }) }); await idle();
    assert.deepStrictEqual([fs.lookups.length, fs.versionReads, fs.waiting(MIN)], [1, 1, 1]);
    const firstAt = feed.state.standingAt;
    fs.clock += MIN; fs.fire(MIN); await idle();
    assert.deepStrictEqual([fs.lookups.length, fs.versionReads, feed.state.standingAt], [1, 2, firstAt + MIN]);
    fs.restricted.sellers.add('b'); fs.version = 8;          // someone was banned through another server
    fs.clock += MIN; fs.fire(MIN); await idle();
    assert.deepStrictEqual([fs.lookups.length, fs.lookups[1]], [2, { sellers: ['ada', 'b'], pages: [] }]);
    assert.deepStrictEqual(shownIn(c), ['p1']);
    fs.clock += MIN; fs.fire(MIN); await idle();
    assert.strictEqual(fs.lookups.length, 2, 'the new version is the one held now');
    // minute after minute the version is the same: nobody is looked up - until six hours have gone by since everyone was
    for (let i = 0; i < 359; i++) { fs.clock += MIN; fs.fire(MIN); await idle(); }
    assert.deepStrictEqual([fs.lookups.length, feed.usable().ok], [2, true], 'six hours to the minute: not yet');
    fs.clock += MIN; fs.fire(MIN); await idle();
    assert.strictEqual(fs.lookups.length, 3, 'past six hours: everyone again, although the version has not moved');
  });
  it('FILL-11: the version cannot be read: what is held is used for ten more minutes, then forgotten - nothing is shown and it says so; once it can be read everyone is looked up and it is usable again', async () => {
    const c = makeCatalog(), fs = firestore({ version: 1 }), feed = feedOf(c, fs, { withVersion: true }); feed.start();
    fs.all({ p1: listing({}) }); await idle();
    fs.failVersion = true;
    for (let i = 0; i < 10; i++) { fs.clock += MIN; fs.fire(MIN); await idle(); }
    assert.deepStrictEqual([feed.usable(), feed.state.standingError, shownIn(c)], [{ ok: true, why: '' }, 'UNAVAILABLE', ['p1']]);
    fs.clock += 1;
    assert.deepStrictEqual(feed.usable(), { ok: false, why: 'who may sell is not known' });
    assert.deepStrictEqual(shownIn(c), [], 'forgotten: nothing is shown, even to a caller that did not ask whether it is usable');
    fs.clock += MIN; fs.fire(MIN); await idle();             // the next tick wants everyone looked up; the version still cannot be read
    assert.deepStrictEqual([fs.lookups.length, fs.waiting(5000)], [1, 1]);
    fs.failVersion = false; fs.fire(5000); await idle();
    assert.deepStrictEqual([fs.lookups.length, feed.usable(), shownIn(c)], [2, { ok: true, why: '' }, ['p1']]);
  });
  it('FILL-12: with no version to ask, everyone is looked up again every five minutes - and forgotten after fifteen without a look-up that worked', async () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs); feed.start();
    fs.all({ p1: listing({}), p2: listing({ sellerId: 'b' }) }); await idle();
    fs.restricted.sellers.add('ada');
    fs.clock += 5 * MIN; fs.fire(5 * MIN); await idle();
    assert.deepStrictEqual([fs.lookups.length, shownIn(c)], [2, ['p2']]);
    fs.failLookups = 99;
    fs.clock += 5 * MIN; fs.fire(5 * MIN); await idle();
    fs.clock += 5 * MIN; fs.fire(5 * MIN); await idle();
    fs.clock += 5 * MIN;
    assert.deepStrictEqual([feed.usable().ok, shownIn(c)], [true, ['p2']], 'fifteen minutes: still what the last look-up that worked said');
    fs.clock += 1;
    assert.deepStrictEqual([feed.usable(), shownIn(c)], [{ ok: false, why: 'who may sell is not known' }, []]);
  });
  it('FILL-13: an admin on this server bans someone: at once - and a look-up that had read the records before the ban does not undo it', async () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs); feed.start();
    fs.all({ p1: listing({}), p2: listing({ sellerId: 'b' }) }); await idle();
    fs.restricted.sellers.add('b'); feed.noteStanding('sellers', 'b', true);   // the record is written, then the index is told
    assert.deepStrictEqual(shownIn(c), ['p1'], 'at once');
    // the five-minute look-up of everyone goes out: it reads the records as they are at this moment...
    let arrive; fs.answer = (ask) => { const asRead = fs.records(ask); return new Promise((resolve) => { arrive = () => resolve(asRead); }); };
    fs.clock += 5 * MIN; fs.fire(5 * MIN); await idle();
    fs.restricted.sellers.add('ada'); feed.noteStanding('sellers', 'ada', true);   // ...and before its answer is back, ada is banned too
    assert.deepStrictEqual(shownIn(c), []);
    arrive(); await idle();
    assert.deepStrictEqual(shownIn(c), [], 'the answer still says ada is fine - it is older than the ban, and does not undo it');
    // restored through another server: the next look-up, which starts after everything above, is believed
    fs.answer = null; fs.restricted.sellers.delete('ada');
    fs.clock += 5 * MIN; fs.fire(5 * MIN); await idle();
    assert.deepStrictEqual(shownIn(c), ['p1']);
  });
  it('FILL-18: an admin on this server restores someone: their record is read again at once, and they are shown only if it says so - a ban lifted with selling still switched off is not shown', async () => {
    const c = makeCatalog(), fs = firestore({ restricted: { sellers: ['b', 'c'] } }), feed = feedOf(c, fs); feed.start();
    fs.all({ p1: listing({}), p2: listing({ sellerId: 'b' }), p3: listing({ sellerId: 'c' }) }); await idle();
    assert.deepStrictEqual(shownIn(c), ['p1']);
    fs.restricted.sellers.delete('b');                      // b: the ban is lifted and nothing else stands against them
    feed.recheck('sellers', 'b');
    feed.recheck('sellers', 'c');                           // c: the ban is lifted too - but the record still says they may not sell
    assert.deepStrictEqual(shownIn(c), ['p1'], 'neither is shown before their record has been read');
    await idle();
    assert.deepStrictEqual(fs.lookups.slice(1), [{ sellers: ['b'], pages: [] }, { sellers: ['c'], pages: [] }], 'only the two of them are looked up');
    assert.deepStrictEqual(shownIn(c), ['p1', 'p2']);
    // before anything has been read at all there is nobody to look up
    const c2 = makeCatalog(), fs2 = firestore(), feed2 = feedOf(c2, fs2);
    feed2.recheck('sellers', 'b'); await idle();
    assert.deepStrictEqual([fs2.lookups.length, fs2.attached], [0, 0]);
  });
  it('FILL-14: every full read of the listings is counted: past the most allowed in 24 hours no new one is started - it says "paused" instead of running up a bill - and it starts again when the count has dropped', async () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs, { opts: { fillsPerDayMost: 3 } }); feed.start();
    const t0 = fs.clock;
    for (let i = 0; i < 3; i++) {
      fs.all({ p1: listing({}), p2: listing({}) }); await idle();
      fs.fail(new Error('gone')); fs.clock += 60 * MIN;
      if (i < 2) fs.fire(5000);
    }
    assert.deepStrictEqual([fs.attached, feed.state.fills.length, feed.state.docsSeen], [3, 3, 6]);
    fs.fire(5000);                                           // time to attach again: it would be the fourth full read in three hours
    assert.deepStrictEqual([fs.attached, feed.state.paused, fs.waiting(10 * MIN)], [3, 'too many full reads since this server started', 1]);
    assert.deepStrictEqual(feed.usable(), { ok: false, why: 'paused: too many full reads since this server started' });
    fs.clock += 10 * MIN; fs.fire(10 * MIN);
    assert.deepStrictEqual([fs.attached, feed.state.paused], [3, 'too many full reads since this server started'], 'asked again ten minutes later: still too many');
    fs.clock = t0 + 24 * 60 * MIN + 1; fs.fire(10 * MIN);    // the first of the three is now more than a day old
    assert.deepStrictEqual([fs.attached, feed.state.paused], [4, '']);
    fs.all({ p1: listing({}) }); await idle();
    assert.deepStrictEqual(feed.usable(), { ok: true, why: '' });
  });
  // The count above lives in memory: a server that keeps starting again - which is what would run up
  // a bill - starts it from nothing each time. So the limit for a day is ALSO asked from outside
  // (index.js keeps it in the database), before every full read.
  it('FILL-16: the day\'s limit is asked before every full read: "no" -> paused, and asked again every ten minutes; it cannot be read -> tried again after the growing waits; what is read is reported for the books', async () => {
    const c = makeCatalog(), fs = firestore(), books = []; let allowed = false, limitDown = false, asks = 0;
    const mayFill = async () => { asks++; if (limitDown) throw new Error('UNAVAILABLE'); return allowed; };
    const feed = keepFilled(c, { listen: fs.listen, lookup: fs.lookup, mayFill, counted: (what) => books.push(what) }, { wait: fs.wait, now: fs.now, log: quiet });
    feed.start(); await idle();
    assert.deepStrictEqual([asks, fs.attached, feed.state.paused, fs.waiting(10 * MIN)], [1, 0, 'the limit on full reads in a day is reached', 1]);
    assert.deepStrictEqual(feed.usable(), { ok: false, why: 'paused: the limit on full reads in a day is reached' });
    limitDown = true; fs.fire(10 * MIN); await idle();
    assert.deepStrictEqual([asks, fs.attached, fs.waiting(5000), feed.state.lastError], [2, 0, 1, 'UNAVAILABLE'], 'not knowing the limit is not a yes');
    limitDown = false; allowed = true; fs.fire(5000); await idle();
    assert.deepStrictEqual([asks, fs.attached, feed.state.paused], [3, 1, '']);
    fs.all({ p1: listing({}), p2: listing({ sellerId: 'b' }) }); await idle();
    fs.changes([['modified', 'p1', listing({ stock: 1 })]]); await idle();
    assert.deepStrictEqual(books, [{ fills: 1, docs: 2 }, { lookups: 1, records: 2 }, { docs: 1 }]);
    assert.deepStrictEqual(feed.usable(), { ok: true, why: '' });
    // counting that fails stops nothing
    const c2 = makeCatalog(), fs2 = firestore(), feed2 = keepFilled(c2, { listen: fs2.listen, lookup: fs2.lookup, counted: () => { throw new Error('the books are down'); } }, { wait: fs2.wait, now: fs2.now, log: quiet });
    feed2.start(); fs2.all({ p1: listing({}) }); await idle();
    assert.deepStrictEqual(feed2.usable(), { ok: true, why: '' });
  });
  it('FILL-15: stop(): the live query is stopped, anyone waiting is told no, it is not usable any more, and no timer that goes off afterwards starts anything', async () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs); feed.start();
    fs.all({ p0: listing({}) }); await idle();
    assert.deepStrictEqual(feed.usable(), { ok: true, why: '' });
    fs.fail(new Error('UNAVAILABLE'));                       // so that somebody is waiting for it to come back...
    fs.clock += 6 * MIN;
    const asked = feed.whenReady(8000);
    feed.stop();
    assert.strictEqual(await asked, false);
    assert.deepStrictEqual(feed.usable(), { ok: false, why: 'stopped' });
    assert.strictEqual(await feed.whenReady(8000), false);
    fs.timers.splice(0).forEach((t) => t.fn());
    assert.strictEqual(fs.attached, 1, 'the attachment that was waiting to be made is not made');
  });
  it('FILL-17: stop() before anything has arrived: the live query is stopped and nothing that comes afterwards is taken', async () => {
    const c = makeCatalog(), fs = firestore(), feed = feedOf(c, fs); feed.start();
    const asked = feed.whenReady(8000);
    feed.stop();
    assert.strictEqual(await asked, false);
    assert.strictEqual(fs.stops, 1);
    const before = fs.attached;
    fs.timers.splice(0).forEach((t) => t.fn());
    fs.next({ docs: [{ id: 'late', data: () => listing({}) }], docChanges: () => [] });
    await idle();
    assert.deepStrictEqual([fs.attached, c.size, fs.lookups.length, fs.timers.length], [before, 0, 0, 0]);
    feed.start();
    assert.strictEqual(fs.attached, before, 'and it does not start again');
  });
});

// Added with the marketplace's sorting, filters, reviews of new sellers' listings and the trusted-seller mark.
describe('Catalog index: sorting, filters, reviews, trusted sellers', () => {
  const shop = () => catalogOf([
    listing({ id: 'cheap', priceNgn: 1000, createdAt: NOW - 5 * DAY, sellerId: 'a', rating: 3, reviewsCount: 2 }),
    listing({ id: 'mid', priceNgn: 5000, createdAt: NOW - 1 * DAY, sellerId: 'b', rating: 5, reviewsCount: 9 }),
    listing({ id: 'dear', priceNgn: 90000, createdAt: NOW - 3 * DAY, sellerId: 'c', rating: 4, reviewsCount: 1 }),
    listing({ id: 'gone', priceNgn: 10, createdAt: NOW, sellerId: 'd', stock: 0 }),
  ]);
  const order = (c, sort, more) => idsOf(c.browse(Object.assign({ now: NOW, sort }, more)));

  it('SORT-1: newest, price low to high, high to low, best rated - and whatever is sold out comes last in each', () => {
    const c = shop();
    assert.deepStrictEqual(order(c, 'newest'), ['mid', 'dear', 'cheap', 'gone']);
    assert.deepStrictEqual(order(c, 'price_asc'), ['cheap', 'mid', 'dear', 'gone']);
    assert.deepStrictEqual(order(c, 'price_desc'), ['dear', 'mid', 'cheap', 'gone']);
    assert.deepStrictEqual(order(c, 'rating'), ['mid', 'dear', 'cheap', 'gone']);
    assert.deepStrictEqual(idsOf(c.search({ q: 'kettle', now: NOW, sort: 'price_asc' })), ['cheap', 'mid', 'dear', 'gone']);
    assert.strictEqual(order(c, 'nonsense').length, 4, 'an order that is not one of these is the marketplace\'s own');
  });
  it('SORT-2: every page of a sorted list, in pages; a cursor of one order is refused in another', () => {
    const list = []; for (let i = 0; i < 75; i++) list.push(listing({ id: 'p' + String(i).padStart(3, '0'), priceNgn: 100 + (i * 37) % 75, sellerId: 's' + i }));
    const c = catalogOf(list);
    const all = walk((cursor) => c.browse({ now: NOW, sort: 'price_asc', cursor }));
    const prices = all.ids.map((id) => c.get(id).priceNgn);
    assert.deepStrictEqual(prices, prices.slice().sort((x, y) => x - y));
    assert.strictEqual(all.ids.length, 75);
    const next = c.browse({ now: NOW, sort: 'price_asc' }).next;
    assert.deepStrictEqual(c.browse({ now: NOW, sort: 'newest', cursor: next }), { error: 'bad cursor' });
  });
  it('FILTER-PRICE-1: a price range, either end alone or both; nonsense in it is no filter; a cursor of one range is refused in another', () => {
    const c = shop();
    assert.deepStrictEqual(order(c, 'price_asc', { filter: { priceMin: 1000, priceMax: 5000 } }), ['cheap', 'mid']);
    assert.deepStrictEqual(order(c, 'price_asc', { filter: { priceMin: 5000 } }), ['mid', 'dear']);
    assert.deepStrictEqual(order(c, 'price_asc', { filter: { priceMax: 1000 } }), ['cheap', 'gone']);
    assert.strictEqual(order(c, 'price_asc', { filter: { priceMin: 'x', priceMax: -5 } }).length, 4);
    const list = []; for (let i = 0; i < 40; i++) list.push(listing({ id: 'q' + i, sellerId: 's' + i, priceNgn: 1000 + i }));
    const c2 = catalogOf(list), next = c2.browse({ now: NOW, filter: { priceMax: 2000 }, limit: 10 }).next;
    assert.deepStrictEqual(c2.browse({ now: NOW, filter: { priceMax: 3000 }, cursor: next }), { error: 'bad cursor' });
  });
  it('FILTER-STATE-1: "delivered to my state": a listing with one fee for everywhere, or a fee for "*", or a fee for that state', () => {
    const c = catalogOf([
      listing({ id: 'everywhere', sellerId: 'a' }),
      listing({ id: 'star', sellerId: 'b', deliveryZonesJson: '{"Lagos":2000,"*":5000}' }),
      listing({ id: 'kano-only', sellerId: 'c', deliveryZonesJson: '{"Kano":1500}' }),
      listing({ id: 'lagos-only', sellerId: 'd', deliveryZonesJson: '{"Lagos":1500,"Ogun":2000}' }),
      listing({ id: 'broken', sellerId: 'e', deliveryZonesJson: '{not json' }),
    ]);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW, filter: { state: 'KANO' } })).sort(), ['broken', 'everywhere', 'kano-only', 'star']);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW, filter: { state: 'lagos' } })).sort(), ['broken', 'everywhere', 'lagos-only', 'star']);
    assert.strictEqual(idsOf(c.browse({ now: NOW })).length, 5);
  });
  it('REVIEW-1: a listing waiting for the admin, or turned down, is in no list - only in its own shop\'s view', () => {
    const c = catalogOf([listing({ id: 'ok' }), listing({ id: 'waiting', reviewState: 'pending' }), listing({ id: 'no', reviewState: 'rejected' }), listing({ id: 'odd', reviewState: 'whatever' })]);
    assert.deepStrictEqual(idsOf(c.browse({ now: NOW })).sort(), ['odd', 'ok'], 'an unknown state is taken as approved (listings from before reviews)');
    assert.deepStrictEqual(idsOf(c.search({ q: 'kettle', now: NOW })).sort(), ['odd', 'ok']);
    assert.deepStrictEqual(idsOf(c.shop({ sellerId: 'ada' })).sort(), ['odd', 'ok']);
    assert.deepStrictEqual(idsOf(c.mine({ sellerId: 'ada' })).sort(), ['no', 'odd', 'ok', 'waiting']);
    assert.deepStrictEqual(c.mine({ sellerId: 'ada' }).items.find((x) => x.id === 'waiting').reviewState, 'pending');
  });
  it('TRUST-1: a seller is marked trusted once their listings have sold 10 times between them, and at least 3 buyers\' reviews rate them 4.5 or better; it follows every change', () => {
    const c = catalogOf([listing({ id: 'a1', sellerId: 'a', soldCount: 6, rating: 5, reviewsCount: 4 }), listing({ id: 'a2', sellerId: 'a', soldCount: 3 }),
      listing({ id: 'b1', sellerId: 'b', soldCount: 30, rating: 3, reviewsCount: 10 }), listing({ id: 'c1', sellerId: 'c', soldCount: 12, rating: 4.6, reviewsCount: 3 }),
      listing({ id: 'd1', sellerId: 'd', soldCount: 40 }), listing({ id: 'e1', sellerId: 'e', soldCount: 40, rating: 5, reviewsCount: 2 })]);
    const marks = () => Object.fromEntries(c.browse({ now: NOW }).items.map((x) => [x.id, x.sellerTrusted]));
    assert.deepStrictEqual(marks(), { a1: false, a2: false, b1: false, c1: true, d1: false, e1: false }, 'd: sales but nobody ever rated them; e: two reviews only');
    c.upsert('a3', listing({ sellerId: 'a', soldCount: 1 }));
    assert.deepStrictEqual([marks().a1, marks().a3], [true, true], '10 sold now');
    c.remove('a3');
    assert.strictEqual(marks().a1, false);
    c.upsert('e2', listing({ sellerId: 'e', soldCount: 1, rating: 4, reviewsCount: 1 }));
    assert.strictEqual(marks().e1, true, 'a third review: (5x2 + 4) / 3 = 4.67');
    assert.strictEqual(c.get('a1').sellerTrusted, undefined, 'the stored summary is not changed by it');
    assert.strictEqual(c.shop({ sellerId: 'c' }).items[0].sellerTrusted, true);
    assert.strictEqual(c.similar('a1')[0].sellerTrusted !== undefined, true);
  });
  it('THUMB-1: a listing\'s small photo (thumbUrl) is used before its full one - if it is a short web address', () => {
    const c = catalogOf([listing({ id: 'p1', photo: 'https://x/big.jpg', thumbUrl: 'https://x/small.jpg' }), listing({ id: 'p2', photo: 'https://x/big.jpg', thumbUrl: 'data:x' }), listing({ id: 'p3', photo: 'https://x/big.jpg' })]);
    assert.deepStrictEqual(['p1', 'p2', 'p3'].map((id) => c.get(id).thumb), ['https://x/small.jpg', 'https://x/big.jpg', 'https://x/big.jpg']);
  });
});
