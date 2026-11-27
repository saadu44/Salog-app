'use strict';
// The third full review of the marketplace (27 November 2026). What it found, fixed and held here:
//   NEAR   one wrong letter ("samsong", "iphnoe") found nothing at all. Now, when nothing is found as
//          typed, the search is made a second time, taking each word of 5 letters or more (with no
//          digit in it) to mean the word one typing slip from it - never mixed in with what was typed
//          right - and the answer says so (near, meant) for the phone to show "Showing results for
//          ...". What a person's interests learn from such a search is the word meant, not the typo.
//   SAME   "tv" did not find "Television", nor "takalmi" "Shoes": a search knew no word of the same
//          meaning, in English or in Hausa. Now a built-in list, and the admin's own lines (admin page:
//          Content -> Search words), each word finding the others.
//   SHOPNAME  a Page's listings were found by its owner's own name - which buyers are not shown - and
//          never by the Page's name, which they are.
//   RENAME a renamed Page's listings kept its old name, which orders, their notifications and the
//          search take from them.
//   RESTAMP the same for a seller who changed their own name or picture (the app writes the profile
//          itself, then asks the server to put the new name onto their listings).
//   TASTE  a search was in the same order for everyone: a buyer whose things go to Kano was shown
//          first listings never delivered to Kano. Now their state and usual prices count, as in browse.
// The phone's side of this review is in the app: a product page that showed only the phone's own
// copy of a listing (none at all for one opened from a notification or a link, and an old price for
// one held from before), and the phone's own search, which looked for the whole text in one piece.
// The REAL functions/catalog.js and the REAL search route of functions/index.js.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { makeCatalog, withinOneEdit, encodeCursor, words, SAME_WORDS, ALSO_FINDS } = require('../../catalog');
const { buildMarketModule } = require('../support/marketModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes, loadFreshModule } = require('../support/httpHarness');
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('../support/extractSource');

const NOW = 1764000000000, DAY = 86400000;
const listing = (over) => Object.assign({ title: 'Blue kettle', description: '', category: 'Home', priceNgn: 5000, stock: 3, isActive: true, sellerName: 'Shop', rating: 0, soldCount: 0, createdAt: NOW - DAY }, over);
// every seller and Page in good standing, as the server has it once it has read their records
function catalogOf(list) {
  const c = makeCatalog({ thumbOf: () => '' });
  list.forEach((p, i) => c.upsert(p.id || 'p' + i, Object.assign({ sellerId: 's' + i }, p)));
  const u = c.standing.all();
  c.standing.replace({ sellers: new Map(u.sellers.map((id) => [id, false])), pages: new Map(u.pages.map((id) => [id, false])) });
  return c;
}
const idsOf = (r) => r.items.map((x) => x.id);
const ids = (c, q, more) => idsOf(c.search(Object.assign({ q, now: NOW }, more)));
const cursorOf = (next) => JSON.parse(Buffer.from(next, 'base64url').toString('utf8'));

describe('NEAR: a word mistyped by one letter', () => {
  it('NEAR-1: one slip is one letter changed, added or left out, or two side by side swapped - and no more', () => {
    for (const [a, b] of [['samsung', 'samsong'], ['iphone', 'iphnoe'], ['samsung', 'samsng'], ['laptop', 'laptops'], ['kettle', 'ketle'], ['samsung', 'asmsung'], ['samsung', 'samsugn'], ['shoe', 'shoe']])
      assert.ok(withinOneEdit(a, b) && withinOneEdit(b, a), a + ' / ' + b);
    for (const [a, b] of [['samsung', 'msung'], ['samsung', 'sumsong'], ['iphone', 'ihpnoe'], ['kettle', 'kettles2'], ['abc', 'cba'], ['samsung', 'gamsuns'], ['shirt', 'shorts']])
      assert.ok(!withinOneEdit(a, b) && !withinOneEdit(b, a), a + ' / ' + b);
  });

  it('NEAR-2: "samsong" finds Samsung, "iphnoe" an iPhone - and the answer says it is not what was typed (near, meant)', () => {
    const c = catalogOf([listing({ id: 'sam', title: 'Samsung Galaxy A14', category: 'Phones' }), listing({ id: 'iph', title: 'iPhone 12 Pro', category: 'Phones' }), listing({ id: 'ket' })]);
    const r = c.search({ q: 'Samsong', now: NOW });
    assert.deepStrictEqual([idsOf(r), r.near, r.meant, r.words], [['sam'], true, ['samsung'], ['samsong']]);
    assert.deepStrictEqual(ids(c, 'iphnoe'), ['iph']);
    assert.deepStrictEqual(c.search({ q: 'galaxy samsng', now: NOW }).meant, ['galaxy', 'samsung'], 'a word typed right stays as typed');
    const typed = c.search({ q: 'samsung', now: NOW });
    assert.deepStrictEqual([idsOf(typed), 'near' in typed, 'meant' in typed], [['sam'], false, false], 'found as typed: nothing more is said');
  });

  it('NEAR-3: a guess is never mixed in with what was typed right - "shirt" does not bring the best-selling "short", in any order', () => {
    const c = catalogOf([listing({ id: 'shirt', title: 'Cotton shirt' }), listing({ id: 'short', title: 'Denim short', rating: 5, soldCount: 5000, createdAt: NOW })]);
    for (const sort of ['best', 'newest', 'price_asc', 'price_desc', 'rating']) assert.deepStrictEqual(ids(c, 'shirt', { sort }), ['shirt'], sort);
    assert.deepStrictEqual(ids(c, 'shrit'), ['shirt'], 'mistyped, it finds the one word it is one slip from');
  });

  it('NEAR-4: never for a word with a digit in it (a model, a size), nor for one of under 5 letters', () => {
    const c = catalogOf([listing({ id: 'a14', title: 'Samsung Galaxy A14 8GB' }), listing({ id: 'cam', title: 'Canon EOS 2000D camera' }), listing({ id: 'shoe', title: 'Leather shoe' })]);
    assert.deepStrictEqual(ids(c, 'a15'), []);
    assert.deepStrictEqual(ids(c, 'samsung a15'), [], 'the other word right does not make the model one slip away');
    assert.deepStrictEqual(ids(c, '2000e'), [], 'five letters, but a digit among them');
    assert.deepStrictEqual(ids(c, 'shoo'), []);
    assert.deepStrictEqual(ids(c, 'samsong a14'), ['a14'], 'the word with a digit as typed, the other one slip away');
  });

  it('NEAR-5: a word found one slip away counts less than one found as typed, and in the title more than in the description', () => {
    const c = catalogOf([listing({ id: 'desc', title: 'Phone case', description: 'Fits every Samsung' }), listing({ id: 'title', title: 'Samsung charger' })]);
    assert.deepStrictEqual(ids(c, 'samsong'), ['title', 'desc']);
    // both found by the second look: one with both words a slip away, one with "samsong" as typed
    const d = catalogOf([listing({ id: 'a', title: 'Samsung charger' }), listing({ id: 'b', title: 'Samsong charger' })]);
    assert.deepStrictEqual(ids(d, 'samsong cahrger'), ['b', 'a']);
  });

  it('NEAR-6: every page of such a search is the same kind of search, each listing once - and a cursor cannot be made to say otherwise', () => {
    const list = []; for (let i = 0; i < 70; i++) list.push(listing({ id: 'k' + String(i).padStart(2, '0'), title: 'Electric kettle ' + i }));
    const c = catalogOf(list);
    const got = [], seen = new Set(); let cursor = null, pages = 0;
    for (;;) {
      const r = c.search({ q: 'ketle', now: NOW, cursor }); pages++;
      assert.ok(!r.error, r.error); assert.strictEqual(r.near, true, 'page ' + pages);
      if (cursor) assert.strictEqual(c.lastWork.scanned, 70, 'a later page looks once, the way its first page found them');
      for (const x of r.items) { assert.ok(!seen.has(x.id), 'shown twice: ' + x.id); seen.add(x.id); got.push(x.id); }
      if (!r.next) break;
      cursor = r.next; assert.ok(pages < 10, 'the list never ended');
    }
    assert.deepStrictEqual([got.length, pages], [70, 3]);
    const raw = cursorOf(c.search({ q: 'ketle', now: NOW }).next);
    assert.strictEqual(raw.z, 1);
    assert.deepStrictEqual(c.search({ q: 'ketle', now: NOW, cursor: encodeCursor(Object.assign({}, raw, { z: 2 })) }), { error: 'bad cursor' });
    assert.strictEqual(cursorOf(c.search({ q: 'kettle', now: NOW }).next).z, undefined, 'a search found as typed: its cursor says nothing of the kind');
  });

  it('NEAR-7: `meant` is the word most of what was found had', () => {
    const c = catalogOf([listing({ id: 'a', title: 'Samsung A14' }), listing({ id: 'b', title: 'Samsung A05' }), listing({ id: 'c', title: 'Samsing speaker' })]);
    const r = c.search({ q: 'samsong', now: NOW });
    assert.deepStrictEqual([idsOf(r).sort(), r.meant], [['a', 'b', 'c'], ['samsung']]);
  });

  it('NEAR-8: nothing even one slip away is a plain "nothing"; the second look is made only when it could find something', () => {
    const c = catalogOf([listing({ id: 'k' }), listing({ id: 'p', title: 'Samsung phone' })]);
    assert.deepStrictEqual(c.search({ q: 'zzzzzz', now: NOW }), { items: [], next: '', words: ['zzzzzz'] });
    assert.strictEqual(c.lastWork.scanned, 4, 'looked twice: as typed, then one slip away');
    c.search({ q: 'a15 zz', now: NOW });
    assert.strictEqual(c.lastWork.scanned, 2, 'no word that could be mistyped: looked once');
    c.search({ q: 'kettle', now: NOW });
    assert.strictEqual(c.lastWork.scanned, 2, 'found as typed: looked once');
  });

  it('NEAR-9: what the search as typed leaves out, the second look leaves out too - paused, banned, blocked, "not for me", another category', () => {
    const tv = (over) => listing(Object.assign({ title: 'Samsung TV', category: 'Electronics' }, over));
    const c = catalogOf([tv({ id: 'paused', isActive: false }), tv({ id: 'banned', sellerId: 'bad' }), tv({ id: 'blocked', sellerId: 'blk' }), tv({ id: 'hid' }), tv({ id: 'home', category: 'Home' }), tv({ id: 'ok' })]);
    c.standing.set('sellers', 'bad', true);
    assert.deepStrictEqual(ids(c, 'samsong', { hidden: new Set(['hid']), blocked: new Set(['blk']), filter: { category: 'Electronics' } }), ['ok']);
  });
});

describe('SAME: words that mean the same', () => {
  it('SAME-0: the built-in lines are words as search reads them, and leave out on purpose those whose meaning in a market is not clear', () => {
    for (const line of SAME_WORDS) { assert.ok(line.length >= 2, line.join()); for (const e of line) assert.strictEqual(words(e).join(' '), e, e); }
    for (const [a, b] of ALSO_FINDS) for (const e of a.concat(b)) assert.strictEqual(words(e).join(' '), e, e);
    const all = new Set(SAME_WORDS.flat().concat(ALSO_FINDS.flatMap(([a, b]) => a.concat(b))));
    for (const unclear of ['mai', 'pants', 'kofi', 'bike', 'mobile']) assert.ok(!all.has(unclear), unclear);
  });

  it('SAME-1: "tv" finds "Smart Television", "television" finds "LG TV", Hausa finds both - what was typed comes first, all else equal', () => {
    const c = catalogOf([listing({ id: 'a_tele', title: 'Samsung Smart Television 43 inch' }), listing({ id: 'b_tv', title: 'LG 32 inch TV' }), listing({ id: 'kettle' })]);
    assert.deepStrictEqual(ids(c, 'tv'), ['b_tv', 'a_tele']);
    assert.deepStrictEqual(ids(c, 'television'), ['a_tele', 'b_tv']);
    assert.deepStrictEqual(ids(c, 'talabijin').sort(), ['a_tele', 'b_tv']);
    assert.ok(!('near' in c.search({ q: 'talabijin', now: NOW })), 'a search, not a guess: the phone says nothing of it');
  });

  it('SAME-2: Hausa finds English and English finds Hausa - with the linker too: "takalmin maza" finds "Men\'s leather shoes" only', () => {
    const c = catalogOf([listing({ id: 'men', title: "Men's leather shoes" }), listing({ id: 'women', title: "Women's leather shoes" }), listing({ id: 'hausa', title: 'Takalmi na fata' })]);
    assert.deepStrictEqual(ids(c, 'takalmin maza'), ['men']);
    // with its linker the word is the word itself, found as such - not taken for a slip (near)
    const linked = c.search({ q: 'takalmin', now: NOW });
    assert.deepStrictEqual([idsOf(linked).sort(), 'near' in linked], [['hausa', 'men', 'women'], false]);
    assert.ok(!('near' in c.search({ q: 'takalmin maza', now: NOW })));
    assert.deepStrictEqual(ids(c, 'takalmi').sort(), ['hausa', 'men', 'women']);
    assert.deepStrictEqual(ids(c, 'shoes').sort(), ['hausa', 'men', 'women']);
    assert.deepStrictEqual(ids(c, 'rigar mata'), [], 'no women\'s dress here');
  });

  it('SAME-3: a word finds more particular things too, which do not find it back - "shoes" finds sneakers, "sneakers" does not bring every shoe', () => {
    const c = catalogOf([listing({ id: 'nike', title: 'Nike Air Force sneakers' }), listing({ id: 'oxford', title: 'Leather shoes' })]);
    assert.deepStrictEqual(ids(c, 'shoes').sort(), ['nike', 'oxford']);
    assert.deepStrictEqual(ids(c, 'sneakers'), ['nike']);
    assert.deepStrictEqual(ids(c, 'trainers'), ['nike'], 'another word for sneakers does find them');
  });

  it('SAME-4: a phrase is one term - "air conditioner" finds "LG AC", "ac" finds "Hisense air conditioner" and "ACs" - and "ac" is not the start of "Accessories"', () => {
    const c = catalogOf([listing({ id: 'lg', title: 'LG AC 1.5HP inverter' }), listing({ id: 'hisense', title: 'Hisense air conditioner' }), listing({ id: 'acs', title: 'Two split ACs' }),
      listing({ id: 'acc', title: 'Phone accessories' })]);
    assert.deepStrictEqual(ids(c, 'air conditioner').sort(), ['acs', 'hisense', 'lg']);
    assert.deepStrictEqual(ids(c, 'ac').sort(), ['acs', 'hisense', 'lg']);
    assert.deepStrictEqual(ids(c, 'acc'), ['acc'], 'three letters are the start of a word, as before');
  });

  it('SAME-5: Hausa\'s hooked letters are the plain ones - "ɗan kunne" and "dan kunne" find earrings, "ƙwai" and "kwai" find eggs', () => {
    const c = catalogOf([listing({ id: 'ear', title: 'Gold earrings' }), listing({ id: 'egg', title: 'Crate of eggs' }), listing({ id: 'hausa', title: 'Ƙwai na gida' })]);
    assert.deepStrictEqual(ids(c, 'ɗan kunne'), ['ear']);
    assert.deepStrictEqual(ids(c, 'dan kunne'), ['ear']);
    assert.deepStrictEqual(ids(c, 'ƙwai').sort(), ['egg', 'hausa']);
    assert.deepStrictEqual(ids(c, 'kwai').sort(), ['egg', 'hausa']);
  });

  it('SAME-6: the admin\'s own lines count on top of the built-in ones - and only while they are there', () => {
    const c = catalogOf([listing({ id: 'drink', title: 'Zobo drink, 1 litre' }), listing({ id: 'tv', title: 'LG TV' })]);
    assert.deepStrictEqual(ids(c, 'sobo'), []);
    c.setSynonyms(['sobo, zobo', 'alone', 42]);
    assert.deepStrictEqual(ids(c, 'sobo'), ['drink']);
    assert.deepStrictEqual(ids(c, 'television'), ['tv'], 'the built-in ones still count');
    c.setSynonyms([]);
    assert.deepStrictEqual(ids(c, 'sobo'), []);
  });

  it('SAME-7: a word one slip from one of the dictionary\'s finds what that one finds - "talabijn" is talabijin, which finds "LG TV"', () => {
    const c = catalogOf([listing({ id: 'tv', title: 'LG 32 inch TV' })]);
    const r = c.search({ q: 'talabijn', now: NOW });
    assert.deepStrictEqual([idsOf(r), r.near, r.meant, r.learn], [['tv'], true, ['talabijin'], ['tv']]);
  });

  it('SAME-12: a word of the same meaning counts in the title only; a Hausa word that is an English word too works one way', () => {
    const c = catalogOf([listing({ id: 'soap', title: 'Black soap', description: 'Gentle, fragrance-free' }), listing({ id: 'oud', title: 'Oud fragrance 50ml' }),
      listing({ id: 'lamp', title: 'Wake-up light alarm clock' }), listing({ id: 'beans', title: 'Honey beans, 5kg' }),
      listing({ id: 'cups', title: 'Wine glasses, set of 6' }), listing({ id: 'specs', title: 'Reading spectacles' })]);
    assert.deepStrictEqual(ids(c, 'perfume'), ['oud'], 'not the soap whose description says "fragrance-free"');
    assert.deepStrictEqual(ids(c, 'fragrance'), ['oud', 'soap'], 'a word as typed counts in the description, as it always did');
    assert.deepStrictEqual(ids(c, 'beans'), ['beans'], 'not "Wake-up light"');
    assert.deepStrictEqual(ids(c, 'wake').sort(), ['beans', 'lamp'], '"wake" (beans, in Hausa) finds the beans');
    assert.deepStrictEqual(ids(c, 'spectacles'), ['specs'], 'not wine glasses');
    assert.deepStrictEqual(ids(c, 'tabarau').sort(), ['cups', 'specs']);
  });

  it('SAME-8: a word in the plural has the singular\'s line - "fridges" finds "Hisense refrigerator"', () => {
    const c = catalogOf([listing({ id: 'r', title: 'Hisense refrigerator 200L' })]);
    const r = c.search({ q: 'fridges', now: NOW });
    assert.deepStrictEqual([idsOf(r), 'near' in r], [['r'], false], 'found as asked - not taken for a slip');
  });
});

describe('SHOPNAME: a listing is found by the shop name buyers see on it', () => {
  it('SHOPNAME-1: a Page\'s listing by the Page\'s name, not its owner\'s own; anyone else\'s by the seller\'s name', () => {
    const c = catalogOf([listing({ id: 'pg', title: 'Ankara dress', sellerId: 'musa', sellerName: 'Musa Ibrahim', isPageShop: true, pageId: 'pg1', pageName: 'Kano Fabrics' }),
      listing({ id: 'own', title: 'Lace dress', sellerId: 'ada', sellerName: 'Ada Stores' }),
      listing({ id: 'old', title: 'Silk dress', sellerId: 'bola', sellerName: 'Bola Okafor', isPageShop: true, pageId: 'pg2' })]);
    assert.deepStrictEqual(ids(c, 'kano fabrics'), ['pg']);
    assert.deepStrictEqual(ids(c, 'musa'), [], 'the owner\'s own name is not what buyers see on it');
    assert.deepStrictEqual(ids(c, 'ibrahim'), []);
    assert.deepStrictEqual(ids(c, 'ada stores'), ['own']);
    assert.deepStrictEqual(ids(c, 'bola'), ['old'], 'a Page listing saved with no Page name: its seller\'s, as the app shows it then');
  });
});

describe('TASTE: what of the person counts in a search', () => {
  // three listings alike but for where they are delivered
  const generators = () => catalogOf([listing({ id: 'all', title: 'Generator' }), listing({ id: 'kano', title: 'Generator', deliveryZonesJson: '{"Kano":2000}' }),
    listing({ id: 'lagos', title: 'Generator', deliveryZonesJson: '{"Lagos":1000}' })]);

  it('TASTE-1: a buyer whose things go to Kano sees first what is delivered to Kano by name, then what goes everywhere, and last what never goes there', () => {
    const c = generators();
    assert.deepStrictEqual(ids(c, 'generator'), ['all', 'kano', 'lagos'], 'nothing known of the person: the plain order');
    assert.deepStrictEqual(ids(c, 'generator', { interests: { state: 'Kano' } }), ['kano', 'all', 'lagos']);
    assert.deepStrictEqual(ids(c, 'generetor', { interests: { state: 'Kano' } }), ['kano', 'all', 'lagos'], 'one slip away too');
  });

  it('TASTE-2: ...and among the same, first what costs about what they usually look at there', () => {
    const c = catalogOf([listing({ id: 'a_dear', title: 'Rice cooker', priceNgn: 900000 }), listing({ id: 'b_near', title: 'Rice cooker', priceNgn: 15000 })]);
    assert.deepStrictEqual(ids(c, 'rice cooker'), ['a_dear', 'b_near']);
    assert.deepStrictEqual(ids(c, 'rice cooker', { interests: { prices: { Home: { m: Math.log10(15000), w: 5 } } } }), ['b_near', 'a_dear']);
  });

  it('TASTE-3: an order the person chose (newest, price, rating) is that order, whoever asks - and its cursor carries nothing of them', () => {
    const c = generators(), them = { state: 'Kano', prices: { Home: { m: 4, w: 5 } } };
    for (const sort of ['newest', 'price_asc', 'price_desc', 'rating']) assert.deepStrictEqual(ids(c, 'generator', { sort, interests: them }), ids(c, 'generator', { sort }), sort);
    const list = []; for (let i = 0; i < 40; i++) list.push(listing({ id: 'g' + String(i).padStart(2, '0'), title: 'Generator' }));
    const d = catalogOf(list);
    assert.strictEqual(cursorOf(d.search({ q: 'generator', now: NOW, sort: 'newest', interests: them }).next).i, undefined);
    assert.strictEqual(cursorOf(d.search({ q: 'generator', now: NOW }).next).i, undefined, 'nothing known: nothing carried');
  });

  it('TASTE-4: later pages are ordered by what the first one was, though the person is no longer asked about - each listing once', () => {
    const list = [];
    for (let i = 0; i < 40; i++) list.push(listing({ id: 'g' + String(i).padStart(2, '0'), title: 'Generator', deliveryZonesJson: i % 2 ? '{"Kano":2000}' : '{"Lagos":1000}' }));
    const c = catalogOf(list);
    const got = []; let cursor = null;
    for (let page = 0; page < 5; page++) {
      const r = c.search({ q: 'generator', now: NOW, cursor, interests: cursor ? undefined : { state: 'Kano' } });
      got.push(...idsOf(r));
      if (!r.next) break;
      cursor = r.next;
    }
    assert.strictEqual(new Set(got).size, 40);
    assert.ok(got.slice(0, 20).every((id) => Number(id.slice(1)) % 2 === 1), 'the 20 delivered to Kano come first');
    assert.deepStrictEqual(cursorOf(c.search({ q: 'generator', now: NOW, interests: { state: 'Kano' } }).next).i, { c: [], s: [], st: 'kano' });
  });

  it('TASTE-5: a search cursor carries their prices and state, and nothing else of them', () => {
    const list = []; for (let i = 0; i < 40; i++) list.push(listing({ id: 'g' + String(i).padStart(2, '0'), title: 'Generator' }));
    const c = catalogOf(list);
    const raw = cursorOf(c.search({ q: 'generator', now: NOW, interests: { state: 'Kano' } }).next);   // a real one: this request's own mark (f)
    const at = (i) => c.search({ q: 'generator', now: NOW, cursor: encodeCursor(Object.assign({}, raw, { i })) });
    assert.ok(!at({ c: [], s: [], st: 'kano', p: [['home', 400]] }).error, 'prices and state: a cursor of ours');
    for (const i of [{ c: [['phones', 3]], s: [] }, { c: [], s: [['ada', 3]] }, { c: [], s: [], w: [['samsung', 3]] }, { c: [], s: [], co: [['p1', 3]] }, { c: [], s: [], st: 5 }, 'kano', null])
      assert.deepStrictEqual(at(i), { error: 'bad cursor' }, JSON.stringify(i));
  });
});

describe('RENAME: a Page renamed', () => {
  const s = readIndexSource();
  const pass = (req, res, next) => next();
  function pageRoute(db, role) {
    const mod = loadFreshModule([
      extractLine(s, 'const clip = (v, n) =>', INDEX_JS_PATH),
      extractBetween(s, 'async function allDocs(q, max = 1000) {', '\n\n// POST /api/orders/:id/ship', INDEX_JS_PATH),
      extractBetween(s, "// A Page's new name, onto every listing of it.", '\n\n// Owner: delete the page for good.', INDEX_JS_PATH),
    ], {
      db, pageLimit: pass, auth: pass, okId: () => true, nowMs: () => NOW, verKey: () => 'v', nameOkForPage: () => true, ownPageImageOrEmpty: (v) => v,
      pageAudit: async () => {},
      loadPage: async (req) => { const ref = db.doc(`pages/${req.params.id}`); return { role, ref, pg: (await ref.get()).data() }; },
    });
    return mod.routeFor('/api/pages/:id/update');
  }
  const call = async (route, req) => { const r = makeRes(); await route(req, r); return r; };

  it('RENAME-1: every listing of it carries the new name (orders, notifications and search take it from there); nobody else\'s, and nothing else of them, changes', async () => {
    const docs = { 'pages/pg1': { name: 'Old Name', ownerId: 'owner' }, 'products/other': { pageId: 'pg2', isPageShop: true, pageName: 'Another', title: 'B' } };
    for (let i = 0; i < 130; i++) docs[`products/p${String(i).padStart(3, '0')}`] = { pageId: 'pg1', isPageShop: true, pageName: 'Old Name', title: 'Item ' + i, priceNgn: 1000 + i };
    const db = makeMockFirestore(docs);
    const r = await call(pageRoute(db, 'OWNER'), makeReq('owner', { name: 'New Name' }, { params: { id: 'pg1' } }));
    assert.deepStrictEqual([r._status, r._body.ok], [200, true], JSON.stringify(r._body));
    const ours = [...db._store.entries()].filter(([k, v]) => k.startsWith('products/p') && v.pageId === 'pg1');
    assert.strictEqual(ours.length, 130);
    assert.ok(ours.every(([, v]) => v.pageName === 'New Name'), 'all 130 - more than one page of reading');
    assert.deepStrictEqual(db._store.get('products/p007'), { pageId: 'pg1', isPageShop: true, pageName: 'New Name', title: 'Item 7', priceNgn: 1007 });
    assert.strictEqual(db._store.get('products/other').pageName, 'Another');
    assert.strictEqual(db._store.get('pages/pg1').name, 'New Name');
  });

  it('RENAME-2: a change that is not the name writes no listing', async () => {
    const db = makeMockFirestore({ 'pages/pg1': { name: 'Old Name', ownerId: 'owner' }, 'products/p1': { pageId: 'pg1', isPageShop: true, pageName: 'Stale' } });
    const r = await call(pageRoute(db, 'OWNER'), makeReq('owner', { name: 'Old Name', bio: 'We sell cloth' }, { params: { id: 'pg1' } }));
    assert.strictEqual(r._status, 200);
    assert.strictEqual(db._store.get('products/p1').pageName, 'Stale');
  });
});

describe('RESTAMP: a seller who changed their name or picture', () => {
  const { buildListingsModule } = require('../support/listingsModule');
  const call = async (route, req) => { const r = makeRes(); await route(req, r); return r; };

  it('RESTAMP-1: their name and picture now go onto every listing of theirs that has others - a Page\'s too, whose seller they are - and nobody else\'s', async () => {
    const docs = { 'users/ada': { displayName: 'Ada New', profilePicUrl: 'https://x/new.jpg' }, 'users/bola': { displayName: 'Bola' },
      'products/same': { sellerId: 'ada', sellerName: 'Ada New', sellerAvatar: 'https://x/new.jpg', title: 'Kept' },
      'products/pic': { sellerId: 'ada', sellerName: 'Ada New', sellerAvatar: 'https://x/old.jpg', title: 'Only the picture is old' },
      'products/pg': { sellerId: 'ada', sellerName: 'Ada Old', sellerAvatar: '', isPageShop: true, pageId: 'pg1', pageName: 'Ada Fabrics', title: 'Page item' },
      'products/bola1': { sellerId: 'bola', sellerName: 'Bola Old', title: 'Not hers' } };
    for (let i = 0; i < 120; i++) docs[`products/a${String(i).padStart(3, '0')}`] = { sellerId: 'ada', sellerName: 'Ada Old', sellerAvatar: 'https://x/old.jpg', title: 'Item ' + i, priceNgn: 500 };
    const db = makeMockFirestore(docs);
    const r = await call(buildListingsModule(db).restamp, makeReq('ada', {}));
    assert.deepStrictEqual(r._body, { ok: true, changed: 122 }, 'the 120, the Page\'s one and the one with an old picture; not the one already right');
    assert.strictEqual(db._store.get('products/pic').sellerAvatar, 'https://x/new.jpg');
    assert.deepStrictEqual(db._store.get('products/a042'), { sellerId: 'ada', sellerName: 'Ada New', sellerAvatar: 'https://x/new.jpg', title: 'Item 42', priceNgn: 500 });
    assert.deepStrictEqual([db._store.get('products/pg').sellerName, db._store.get('products/pg').pageName], ['Ada New', 'Ada Fabrics']);
    assert.strictEqual(db._store.get('products/bola1').sellerName, 'Bola Old');
    assert.deepStrictEqual((await call(buildListingsModule(db).restamp, makeReq('ada', {})))._body, { ok: true, changed: 0 }, 'asked again: nothing left to write');
  });

  it('RESTAMP-2: someone who may not sell writes nothing', async () => {
    const db = makeMockFirestore({ 'users/ada': { displayName: 'Ada New', sellingDisabled: true }, 'products/a1': { sellerId: 'ada', sellerName: 'Ada Old' } });
    const r = await call(buildListingsModule(db).restamp, makeReq('ada', {}));
    assert.deepStrictEqual([r._body, db._store.get('products/a1').sellerName], [{ ok: true, changed: 0 }, 'Ada Old']);
  });
});

describe('The search route', () => {
  const T0 = 1764000000000;
  function world(list, extra = {}) {
    const docs = {};
    list.forEach((p, i) => { docs[`products/prod_${T0 + i * 1000}`] = Object.assign({ title: 'Thing ' + i, category: 'Home', priceNgn: 1000, stock: 5, sellerId: 's' + i, sellerName: 'Shop ' + i, rating: 0, soldCount: 0, createdAt: T0 + i * 1000, isActive: true }, p); });
    const db = makeMockFirestore(Object.assign(docs, extra)); db.realOrder = true;
    return db;
  }
  const call = async (route, req) => { const r = makeRes(); await route(req, r); return r; };
  const profile = (db, uid) => db._store.get(`users/${uid}/interest_profile/profile`) || {};
  const until = async (test) => { for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(test(), 'it never happened'); };

  it('NEAR-10: the answer carries near and meant; what the person\'s interests learn is the word meant, never the typo', async () => {
    const db = world([{ title: 'Samsung Galaxy A14', category: 'Phones' }, { title: 'Blue kettle', category: 'Home' }]);
    const m = buildMarketModule(db);
    const r = await call(m.search, makeReq('me', { q: 'samsong galaxy' }));
    assert.strictEqual(r._status, 200, JSON.stringify(r._body));
    assert.deepStrictEqual([r._body.items.length, r._body.near, r._body.meant, r._body.words], [1, true, ['samsung', 'galaxy'], ['samsong', 'galaxy']]);
    await until(() => profile(db, 'me').productWords);
    const p = profile(db, 'me');
    assert.deepStrictEqual(Object.keys(p.productWords).sort(), ['galaxy', 'samsung']);
    assert.ok(p.productCats.phones > 0);
    const plain = await call(m.search, makeReq('me', { q: 'kettle' }));
    assert.deepStrictEqual([plain._body.items.length, 'near' in plain._body, 'meant' in plain._body], [1, false, false]);
  });

  it('SAME-9: what a search teaches is the words the listings it found have - "takalmi" teaches "shoes" - and that is not sent to the phone', async () => {
    const db = world([{ title: 'Leather shoes', category: 'Fashion' }, { title: 'Canvas shoes', category: 'Fashion' }]);
    const m = buildMarketModule(db);
    const r = await call(m.search, makeReq('me', { q: 'takalmi' }));
    assert.deepStrictEqual([r._body.items.length, 'near' in r._body, 'learn' in r._body], [2, false, false]);
    await until(() => profile(db, 'me').productWords);
    assert.deepStrictEqual(Object.keys(profile(db, 'me').productWords), ['shoes']);
  });

  it('SAME-10: the admin saves lines of their own - checked line by line, nothing saved from a wrong text - and searches use them at once', async () => {
    const db = world([{ title: 'Zobo drink, 1 litre' }]);
    const m = buildMarketModule(db);
    const found = async (q) => (await call(m.search, makeReq('me', { q })))._body.items.length;
    assert.strictEqual(await found('sobo'), 0);
    for (const [text, why] of [['sobo', /at least two/], ['a, ' + 'b'.repeat(41), /longer than 40/], ['one two three four five, x', /at most 4 words/],
      [Array.from({ length: 13 }, (_, i) => 'w' + i).join(', '), /at most 12/], [null, /Write the words/], ['ok, fine\n!!!, ???', /Line 2/],
      [Array.from({ length: 301 }, (_, i) => 'a' + i + ', b' + i).join('\n'), /At most 300 lines/]]) {
      const r = await call(m.saveSearchWords, makeReq('admin', { text }));
      assert.strictEqual(r._status, 400, JSON.stringify(text).slice(0, 60));
      assert.match(r._body.error, why);
    }
    assert.strictEqual(db._store.get('admin_private/search_words'), undefined, 'nothing saved from a wrong text');
    const ok = await call(m.saveSearchWords, makeReq('admin', { text: '  Sobo ,  ZOBO \n\n zobo drink, hibiscus  ' }));
    assert.deepStrictEqual(ok._body, { ok: true, lines: ['sobo, zobo', 'zobo drink, hibiscus'] });
    assert.deepStrictEqual(db._store.get('admin_private/search_words').lines, ['sobo, zobo', 'zobo drink, hibiscus']);
    assert.strictEqual(await found('sobo'), 1, 'at once, not in 5 minutes');
    assert.strictEqual(await found('hibiscus'), 1, 'a phrase too');
    const g = await call(m.searchWords, makeReq('admin', {}));
    assert.deepStrictEqual([g._body.lines, g._body.most, g._body.perLine], [['sobo, zobo', 'zobo drink, hibiscus'], 300, 12]);
    assert.ok(g._body.builtIn.same.includes('tv, television, telly, talabijin, talbijin, telebijin'));
    assert.ok(g._body.builtIn.alsoFinds.some((l) => l.startsWith('shoe, shoes, takalmi, takalma -> sneakers')));
    assert.ok([...db._store.entries()].some(([k, v]) => k.startsWith('admin_logs/') && v.method === 'SEARCH_WORDS' && v.note === 'lines: 0 -> 2'));
  });

  it('SAME-11: lines that were being read when the admin saved do not put the old ones back', async () => {
    const db = world([{ title: 'Zobo drink, 1 litre' }], { 'admin_private/search_words': { lines: ['sobo, zobo'] } });
    const m = buildMarketModule(db);
    // the first read of the lines answers with what was there when it was made - but only once let go
    let reading = false, release;
    const held = new Promise((r) => { release = r; });
    const realDoc = db.doc;
    db.doc = (p) => {
      const ref = realDoc.call(db, p);
      if (p === 'admin_private/search_words' && !reading) {
        reading = true;
        const get = ref.get;
        ref.get = async () => { const s = await get(); const d = s.data(); await held; return { id: s.id, exists: s.exists, data: () => d }; };
      }
      return ref;
    };
    const searching = call(m.search, makeReq('me', { q: 'kunu' }));
    await until(() => reading);
    assert.strictEqual((await call(m.saveSearchWords, makeReq('admin', { text: 'kunu, zobo' })))._status, 200);
    release();
    await searching;
    const found = async (q) => (await call(m.search, makeReq('me', { q })))._body.items.length;
    assert.strictEqual(await found('kunu'), 1, 'the saved line');
    assert.strictEqual(await found('sobo'), 0, 'the old line did not come back');
  });

  it('TASTE-6: the route orders a search by the state the person\'s things go to, as their interest profile has it', async () => {
    const two = [{ title: 'Generator', deliveryZonesJson: '{"Lagos":1000}' }, { title: 'Generator', deliveryZonesJson: '{"Kano":2000}' }];
    const order = async (db) => (await call(buildMarketModule(db).search, makeReq('me', { q: 'generator' })))._body.items.map((x) => x.id);
    assert.deepStrictEqual(await order(world(two)), [`prod_${T0}`, `prod_${T0 + 1000}`], 'nothing known: the plain order');
    assert.deepStrictEqual(await order(world(two, { 'users/me/interest_profile/profile': { state: 'Kano' } })), [`prod_${T0 + 1000}`, `prod_${T0}`]);
  });
});
