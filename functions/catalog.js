'use strict';
// The catalog index: one copy, kept by the server, of what every listing needs in order to be
// browsed, ranked and searched - instead of each phone holding its own copy of the newest few hundred
// listings and doing all of that itself. See design/marketplace-catalog.md.
//
// This file knows nothing about Firestore, Express or the clock: it is given listings (upsert /
// remove), who may not sell (standing), the time and the person's interests, and answers with
// ordered pages. Firestore stays the source of truth; whatever is held here can be thrown away and
// built again from it.
//
// Two things are decided HERE, so that no route over this index can forget them:
//   - Who may sell. A listing is shown to buyers only if its seller's record - and, for a Page's
//     listing, the Page's - has been checked and says "in good standing". Not checked yet, or the
//     check could not be made: not shown. There is no way to ask for a list without this.
//   - What a shop's own people see (everything of theirs, paused and sold out too) is a different
//     question from what visitors see - mine() and shop() - not a switch on one of them. Whoever
//     calls mine() must first have established that the person asking runs that shop.
//
// Pages are cut with a CURSOR, never an offset: the cursor names the last listing the person was
// shown (its place in the order, and its id), and the next page is what comes after it - so a listing
// added or removed in between cannot shift everything after it by one, showing one listing twice and
// another not at all. A cursor belongs to the request it came from (the same category, the same
// words, the same shop, the same person) and is refused anywhere else; and it carries what the order
// was built from - the moment, the seed, and what of the person's interests counted - so every page
// of one scroll is ordered alike, whatever the person has opened in between. (What can still move
// while a person scrolls is the listings themselves: one that sells out or gets a new rating takes
// its new place, and when a shop adds or removes a listing its other listings are spaced out afresh -
// see browse() - so a listing may turn up a second time, or wait for the next visit. The phone keeps
// one copy of a listing per id.)
//
// What it costs to answer: every list is one pass over the listings it concerns (all of them for
// the marketplace's order and for a search; one shop's for that shop's page), and never holds more
// than the page being filled - plus, for the marketplace's order, the best ten listings of the shop
// being worked on. That holds whatever the number of listings, and however many one shop has.

// ---- ids, words --------------------------------------------------------------------------------
// The test index.js applies to every id it is handed (okId there). A listing, a seller or a Page
// whose id does not pass it cannot be asked about through the API at all, so it is not shown either.
const OK_ID = /^[A-Za-z0-9_\-:.]{1,200}$/;
const okId = (s) => typeof s === 'string' && OK_ID.test(s);
// "Samsung Galaxy-A14 (8GB)" -> samsung, galaxy, a14, 8gb. Letter case and accents do not matter, nor
// Hausa's hooked letters: ɓ ɗ ƙ ƴ are read as b d k y, as many people type them ("ɗan kunne" and
// "dan kunne", "ƙwai" and "kwai" are one search). (Hooked letters since 27 November 2026.)
const HOOKED = { 'ɓ': 'b', 'ɗ': 'd', 'ƙ': 'k', 'ƴ': 'y' };
const fold = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[ɓɗƙƴ]/g, (c) => HOOKED[c]);
const words = (s, most = 60) => (fold(s).match(/[\p{L}\p{N}]+/gu) || []).slice(0, most).map((w) => w.slice(0, 40));
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
// Whether two words are one typing slip apart: one letter changed, added or left out, or two letters
// side by side swapped ("samsong"/"samsung", "iphnoe"/"iphone", "samsng"/"samsung"). Linear time.
function withinOneEdit(a, b) {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) return a.slice(i + 1) === b.slice(i + 1)                                          // changed
    || (i + 1 < la && a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2)); // swapped
  return la < lb ? a.slice(i) === b.slice(i + 1) : a.slice(i + 1) === b.slice(i);                  // added / left out
}
// A word asked for in the plural finds the singular too ("phones" finds "Phone case", "shoes"
// finds "shoe"), a little below an exact match: singularOf("phones") = "phone", ("dresses") =
// "dress", ("glasses") = "glass". (Until 26 November 2026 "phones" found no listing titled "phone".)
const singularOf = (w) => (w.length > 4 && /(ss|sh|ch|x|z)es$/.test(w) ? w.slice(0, -2) : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : '');
// A Hausa word with its linker (-n, -r: "takalmin maza", "rigar mata", "wayar hannu") is, for the
// words that mean the same (below), the word itself.
const hausaBase = (w) => (w.length >= 4 && /[nr]$/.test(w) ? w.slice(0, -1) : '');
// the same key the rest of the server files a person's interests under (interestKey in index.js)
const key = (k) => String(k || '').toLowerCase().replace(/^#/, '').replace(/[./\\*[\]~`]/g, '').trim().slice(0, 40);
// A number that depends only on the text (FNV-1a, 32 bits).
function fnv(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return h >>> 0;
}
// From 0 (included) to 1 (not included): the same listing gets the same small nudge for as long as a
// person keeps the same `seed`, so the order holds still while they scroll - and is a different order
// the next time they open the marketplace.
const hash01 = (text) => fnv(text) / 4294967296;
// Which request a cursor belongs to. Not a secret and not a signature: a cursor changed by hand can
// only spoil the list of whoever changed it - what nobody is shown is left out of every page anyway.
const mark = (text) => fnv(text).toString(16).padStart(8, '0');

// ---- cursors -----------------------------------------------------------------------------------
const PAGE_MOST = 30;
function encodeCursor(o) { return Buffer.from(JSON.stringify(o)).toString('base64url'); }
// null: there is none (the first page). false: one was sent and it is not a cursor of ours - or not
// one for this request (`belongs`, when given, must be the mark it was made with).
function decodeCursor(text, kind, belongs) {
  if (text == null || text === '') return null;
  // (4000: the longest one browse can make, with every part of a person's interests at its fullest -
  // CURSOR-6 - is about 3,500; it travels in a POST body, never in an address)
  if (typeof text !== 'string' || text.length > 4000) return false;
  try {
    const o = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    if (!o || typeof o !== 'object' || o.k !== kind || typeof o.id !== 'string' || !Number.isFinite(o.s)) return false;
    // a ranked list also needs the moment it was ranked at; the marketplace's own, its seed and what
    // of the person's interests it was ranked by (see snapshotOf below)
    if ((kind === 'b' || kind === 's') && !Number.isFinite(o.t)) return false;
    if (kind === 'b' && (typeof o.seed !== 'string' || o.seed.length > 40 || !snapshotOk(o.i))) return false;
    // a search's later pages: z is 1 when its first page found only what was one slip from the words (see search)
    if (kind === 's' && o.z !== undefined && o.z !== 1) return false;
    // ...and what of the person counted in its order: their usual prices and their state only
    if (kind === 's' && o.i !== undefined && (!snapshotOk(o.i) || o.i.w !== undefined || o.i.co !== undefined || o.i.c.length || o.i.s.length)) return false;
    if (belongs !== undefined && o.f !== belongs) return false;
    return o;
  } catch (_) { return false; }
}
// The order every list here is in: best first, and for equal scores by id - so that it is one fixed
// order, which a cursor needs.
const inOrder = (a, b) => (b.s - a.s) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const after = (c) => (x) => x.s < c.s || (x.s === c.s && x.id > c.id);
// Takes the rows of a list one at a time, in no particular order, and keeps only what one page
// needs: the best `limit` of those that come after the cursor, and one more - to know whether there
// is a page after this one. However long the list, it is passed over once and never more than
// limit + 1 of its rows are held. (Review, 26 November 2026: the first version did the keeping this
// way but was still handed the whole list, built in memory first.)
function pager(cursor, limit) {
  const n = Math.max(1, Math.min(PAGE_MOST, Math.floor(num(limit, PAGE_MOST)) || PAGE_MOST));
  const isAfter = cursor ? after(cursor) : null;
  const best = [];   // in order; never more than n + 1
  let offered = 0;
  return {
    offer(row) {
      offered++;
      if (isAfter && !isAfter(row)) return;
      if (best.length === n + 1 && inOrder(row, best[n]) >= 0) return;
      let lo = 0, hi = best.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (inOrder(best[mid], row) <= 0) lo = mid + 1; else hi = mid; }
      best.splice(lo, 0, row);
      if (best.length > n + 1) best.pop();
    },
    get held() { return best.length; },
    get offered() { return offered; },   // how long the whole list is, wherever the cursor stands
    // the page, and the cursor for the one after it ('' = this was the last)
    // show(item): what is handed out for each listing on the page (default: the item itself)
    page(extra, show) {
      const rows = best.slice(0, n), last = rows[rows.length - 1];
      return { items: rows.map((x) => (show ? show(x.item) : x.item)), next: best.length > n && last ? encodeCursor(Object.assign({ s: last.s, id: last.id }, extra)) : '' };
    },
  };
}

// ---- what of a person's interests the order is built from ------------------------------------------
// The few categories and shops that weigh most with them, as whole numbers. It is worked out once,
// for the first page, and from then on travels IN the cursor: every later page is ordered by exactly
// what the first one was, whatever the person has opened since. (Review, 26 November 2026: the
// order took the person's interests afresh on every page - and they change each time a listing is
// opened, so the list could shift under someone who looked at one item and went on scrolling.
// Refusing the cursor when the interests have changed would be worse: that same person would be
// sent back to the top every time.)
const CATS_MOST = 10, SHOPS_MOST = 10, CAT_CAP = 80, SHOP_CAP = 100;
function heaviest(weights, cap, most) {
  const by = new Map();
  for (const k of Object.keys(weights && typeof weights === 'object' && !Array.isArray(weights) ? weights : {})) {
    const name = key(k), w = Math.min(cap, Math.round(num(weights[k])));
    if (name && w > 0 && !(by.get(name) >= w)) by.set(name, w);
  }
  return [...by].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, most);
}
// Beyond categories and shops (26 November 2026), what makes the order feel like it knows the person:
//   w   the words of what they look at, save, buy and search for ("samsung", "sneakers", "ankara")
//   p   the price they look at in a category: log10(naira) x 100 of their usual price there
//   st  the state they have things delivered to (their last purchase), '' if not known
//   co  listings bought together with what they looked at or bought lately (other buyers' purchases)
// Each is optional in a cursor, so a cursor made before these existed still works.
const WORDS_MOST = 12, WORD_CAP = 60, PRICES_MOST = 6, CO_MOST = 8, CO_CAP = 50;
function pricesOf(prices) {
  const out = [];
  for (const k of Object.keys(prices && typeof prices === 'object' && !Array.isArray(prices) ? prices : {})) {
    const r = prices[k], m = r && num(r.m, NaN), w = r && num(r.w, 0);
    if (key(k) && Number.isFinite(m) && m >= 0 && m <= 9 && w > 0) out.push([key(k), Math.round(m * 100), w]);
  }
  return out.sort((a, b) => b[2] - a[2] || (a[0] < b[0] ? -1 : 1)).slice(0, PRICES_MOST).map((x) => [x[0], x[1]]);
}
function coOf(co) {
  const out = [];
  for (const k of Object.keys(co && typeof co === 'object' && !Array.isArray(co) ? co : {})) {
    const w = Math.min(CO_CAP, Math.round(num(co[k])));
    if (okId(k) && k.length <= 80 && w >= 1) out.push([k, w]);
  }
  return out.sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, CO_MOST);
}
const snapshotOf = (interests) => {
  const i = interests || {};
  const o = { c: heaviest(i.cats, CAT_CAP, CATS_MOST), s: heaviest(i.sellers, SHOP_CAP, SHOPS_MOST) };
  const w = heaviest(i.words, WORD_CAP, WORDS_MOST), p = pricesOf(i.prices), co = coOf(i.co), st = key(i.state);
  if (w.length) o.w = w;
  if (p.length) o.p = p;
  if (st) o.st = st;
  if (co.length) o.co = co;
  return o;
};
// ...as it comes back in a cursor: exactly that shape, or it is not a cursor of ours
const weightsOk = (list, cap, most) => Array.isArray(list) && list.length <= most
  && list.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && x[0] !== '' && x[0].length <= 40 && Number.isInteger(x[1]) && x[1] >= 1 && x[1] <= cap);
const pricesOk = (list) => Array.isArray(list) && list.length <= PRICES_MOST
  && list.every((x) => Array.isArray(x) && x.length === 2 && typeof x[0] === 'string' && x[0] !== '' && x[0].length <= 40 && Number.isInteger(x[1]) && x[1] >= 0 && x[1] <= 900);
const coOk = (list) => Array.isArray(list) && list.length <= CO_MOST
  && list.every((x) => Array.isArray(x) && x.length === 2 && okId(x[0]) && x[0].length <= 80 && Number.isInteger(x[1]) && x[1] >= 1 && x[1] <= CO_CAP);
const snapshotOk = (i) => !!i && typeof i === 'object' && weightsOk(i.c, CAT_CAP, CATS_MOST) && weightsOk(i.s, SHOP_CAP, SHOPS_MOST)
  && (i.w === undefined || weightsOk(i.w, WORD_CAP, WORDS_MOST)) && (i.p === undefined || pricesOk(i.p))
  && (i.st === undefined || (typeof i.st === 'string' && i.st !== '' && i.st.length <= 40)) && (i.co === undefined || coOk(i.co));

// The words of a listing's title that say what a person is after - for their interests: no short
// words, no bare numbers, none of the words every second listing has.
const PLAIN_WORDS = new Set(['and', 'the', 'for', 'with', 'new', 'brand', 'original', 'quality', 'best', 'set', 'pcs', 'piece', 'pieces', 'pack', 'size', 'sizes',
  'color', 'colour', 'colors', 'available', 'sale', 'free', 'delivery', 'good', 'nice', 'very', 'all', 'from', 'men', 'women', 'unisex', 'high', 'top', 'cheap']);
// How much a listing matches what a person is after, beyond its category and shop (see `like` above):
//   words   +0.4 for each point of weight its title's words carry with them, at most +24 - a few words
//           they keep looking at count about as much as the category they look at most
//   price   up to +8 when it costs about what they usually look at in its category (within ~1.6x
//           gets most of it; 3x and more, almost nothing) - someone who looks at N15,000 phones is not
//           shown N900,000 ones first, nor N3,000 cases
//   state   +4 when its seller delivers to their state by name, -15 when it is not delivered there at all
//   co      + what other buyers bought together with what they looked at or bought, at most +20
// Returns 0 for a person nothing is known of, so their order is the plain one.
function tasteOf(like) {
  const ws = new Map(like.w || []), ps = new Map(like.p || []), st = like.st || '', co = new Map(like.co || []);
  if (!ws.size && !ps.size && !st && !co.size) return () => 0;
  return (e) => {
    const it = e.item;
    let t = 0;
    if (ws.size) { let x = 0; for (const w of new Set(e.titleWords)) x += ws.get(w) || 0; t += Math.min(x * 0.4, 24); }
    const pc = ps.get(e.cat);
    if (pc !== undefined && it.priceNgn > 0) { const d = Math.log10(it.priceNgn) - pc / 100; t += 8 * Math.exp(-(d * d) / 0.08); }
    if (st) { if (it.deliversTo.includes(st)) t += 4; else if (!it.deliversEverywhere) t -= 15; }
    if (co.size) t += Math.min(co.get(it.id) || 0, 20);
    return t;
  };
}
const interestWords = (text, most = 6) => [...new Set(words(text, 30).filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !PLAIN_WORDS.has(w)))].slice(0, most);

// ---- words that mean the same ------------------------------------------------------------------
// A search for one finds listings that use another: "tv" finds "Smart Television", "takalmi" finds
// "Leather shoes", "ac" finds "Hisense air conditioner". SAME_WORDS: on each line, words and phrases
// that all mean the same - any of them finds all the others, in English and in Hausa. ALSO_FINDS: a
// word that finds more particular things as well, which do not find it back ("shoes" finds "Sneakers";
// "sneakers" does not bring every shoe). Only words whose meaning in a market is clear: "mai" (oil -
// and owner), "pants" (underwear in Nigeria), "kofi" (cup - and coffee), "bike" (a bicycle - or a
// motorcycle) are left out on purpose. A word of the same meaning is looked for in a listing's
// title only: in a description, where words are many and loose, it would find too much ("perfume"
// would bring "fragrance-free soap"). The admin adds lines of their own (admin page: Content ->
// Search words), read in with setSynonyms. (27 November 2026)
const SAME_WORDS = [
  // electronics
  ['tv', 'television', 'telly', 'talabijin', 'talbijin', 'telebijin'],
  ['fridge', 'refrigerator', 'firiji'],
  ['deep freezer', 'freezer'],
  ['generator', 'janareta', 'janareto', 'jenereta'],
  ['phone', 'cellphone', 'cell phone', 'mobile phone', 'smartphone', 'handset', 'waya', 'wayoyi', 'wayar hannu'],
  ['computer', 'kwamfuta'],
  ['charger', 'caja', 'chaja'],
  ['battery', 'batir', 'batiri'],
  ['fan', 'fanka'],
  ['speaker', 'lasifika'],
  ['radio', 'rediyo'],
  ['earphones', 'earphone', 'earpiece', 'ear piece', 'earbuds'],
  ['power bank', 'powerbank'],
  ['ac', 'aircon', 'air conditioner', 'airconditioner'],
  ['cooker', 'stove'],
  ['torch', 'flashlight', 'tocila'],
  ['lamp', 'fitila'],
  ['bulb', 'kwan fitila'],
  ['watch', 'wristwatch', 'agogo'],
  // clothes, shoes, bags, jewellery
  ['shoe', 'shoes', 'takalmi', 'takalma'],
  ['sneakers', 'trainers'],
  ['bag', 'bags', 'jaka', 'jakunkuna'],
  ['trouser', 'trousers', 'wando', 'wanduna'],
  ['cap', 'hula', 'huluna'],
  ['ankara', 'atamfa'],
  ['lace', 'leshi'],
  ['brocade', 'shadda'],
  ['wrapper', 'zani'],
  ['shawl', 'gyale'],
  ['veil', 'mayafi'],
  ['hijab', 'hijabi'],
  ['kaftan', 'kaftani'],
  ['jalabiya', 'jallabiya'],
  ['agbada', 'babbar riga'],
  ['ring', 'zobe'],
  ['necklace', 'sarka'],
  ['earring', 'earrings', 'dan kunne'],
  ['spectacles', 'eyeglasses'],
  ['jewelry', 'jewellery'],
  ['perfume', 'fragrance', 'turare'],
  ['soap', 'sabulu'],
  // who it is for
  ['men', 'mens', 'maza'],
  ['women', 'womens', 'ladies', 'mata'],
  ['children', 'kids', 'yara'],
  ['baby', 'babies', 'jariri', 'jarirai'],
  // getting around
  ['car', 'cars', 'mota', 'motoci'],
  ['motorcycle', 'motorbike', 'okada', 'babur', 'baburi'],
  ['tricycle', 'keke napep'],
  // the home
  ['bed', 'gado', 'gadaje'],
  ['chair', 'kujera', 'kujeru'],
  ['table', 'tebur'],
  ['mattress', 'katifa'],
  ['pillow', 'matashi'],
  ['curtain', 'curtains', 'labule'],
  ['carpet', 'rug', 'kafet'],
  ['pot', 'tukunya', 'tukwane'],
  ['spoon', 'cokali', 'cokula'],
  ['plate', 'faranti'],
  ['bucket', 'bokiti'],
  ['broom', 'tsintsiya'],
  ['umbrella', 'laima'],
  ['pen', 'biro', 'alkalami'],
  ['book', 'books', 'littafi', 'littattafai'],
  // food
  ['rice', 'shinkafa'],
  ['sugar', 'sukari'],
  ['flour', 'fulawa'],
  ['spaghetti', 'pasta', 'taliya'],
  ['milk', 'madara'],
  ['meat', 'nama'],
  ['fish', 'kifi'],
  ['chicken', 'kaza', 'kaji'],
  ['egg', 'eggs', 'kwai'],
  ['yam', 'doya'],
  ['groundnut', 'peanut', 'gyada'],
  ['salt', 'gishiri'],
  ['pepper', 'barkono'],
  ['onion', 'albasa'],
  ['tomato', 'tomatoes', 'tumatir', 'tumatur'],
];
const ALSO_FINDS = [
  [['shoe', 'shoes', 'takalmi', 'takalma'], ['sneakers', 'sandals', 'slippers', 'boots', 'heels', 'loafers']],
  [['bag', 'bags', 'jaka', 'jakunkuna'], ['handbag', 'backpack', 'schoolbag']],
  [['riga', 'riguna'], ['shirt', 'gown', 'blouse', 'kaftan', 'jalabiya', 'agbada']],
  [['keke'], ['bicycle', 'tricycle']],
  [['fabric', 'fabrics'], ['ankara', 'lace', 'brocade', 'atamfa', 'leshi', 'shadda']],
  [['jewelry', 'jewellery'], ['ring', 'necklace', 'earring', 'earrings', 'bracelet']],
  // a Hausa word that is an English word too finds what it means in Hausa, not the other way: a
  // search for beans must not bring "Wake-up light", nor one for spectacles "Wine glasses"
  [['wake'], ['beans']],
  [['tabarau'], ['spectacles', 'eyeglasses', 'sunglasses', 'glasses']],
];
const SAME = 0.9;   // a word found by another of the same meaning counts this much of one found as typed
// A line of words that mean the same, as search reads words: each word or phrase (at most 4 words).
const exprsOf = (line) => {
  const seen = new Set(), out = [];
  for (const t of (typeof line === 'string' ? line.split(',') : Array.isArray(line) ? line : []).slice(0, 16)) {
    const e = typeof t === 'string' ? words(t, 5) : [];
    if (e.length && e.length <= 4 && !seen.has(e.join(' '))) { seen.add(e.join(' ')); out.push(e); }
  }
  return out;
};
// lines (SAME_WORDS and the admin's) and ALSO_FINDS -> what each word or phrase finds besides itself
// (alts: 'air conditioner' -> [['ac'], ['aircon'], ...]), and for each first word the lengths of the
// phrases that start with it, longest first (lengths), to find a phrase among the words asked for.
function dictionaryOf(lines, alsoFinds) {
  const alts = new Map(), lengths = new Map();
  const add = (from, to) => {
    const k = from.join(' ');
    if (!alts.has(k)) {
      alts.set(k, []);
      const l = lengths.get(from[0]) || [];
      if (!l.includes(from.length)) { l.push(from.length); l.sort((a, b) => b - a); lengths.set(from[0], l); }
    }
    const t = to.join(' '), list = alts.get(k);
    if (t !== k && !list.some((x) => x.join(' ') === t)) list.push(to);
  };
  for (const line of lines.slice(0, 500)) { const es = exprsOf(line); if (es.length >= 2) for (const a of es) for (const b of es) add(a, b); }
  for (const [from, to] of alsoFinds) { const fs = exprsOf(from), ts = exprsOf(to); for (const a of fs) for (const b of ts) add(a, b); }
  return { alts, lengths };
}

// A listing's delivery zones ({"Kano":1500,"*":4000}; '' = one fee everywhere) -> where it goes.
// The fees as stored, with no list of states to check the names against (makeCatalog's default; the
// server passes checkout's own parseDeliveryZones): only names with a fee of 0 or more count.
function zonesAsWritten(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  let z; try { z = JSON.parse(raw); } catch (_) { return null; }
  if (!z || typeof z !== 'object' || Array.isArray(z)) return null;
  const out = {};
  for (const k of Object.keys(z).slice(0, 60)) if (typeof z[k] === 'number' && Number.isFinite(z[k]) && z[k] >= 0) out[k] = z[k];
  return Object.keys(out).length ? out : null;
}
// fees ({ name: fee } or null) -> where it is delivered: everywhere (no fees: one fee for all; or a
// fee for "*"), or only to the states named
function zonesFrom(fees) {
  if (!fees || typeof fees !== 'object') return { everywhere: true, states: [] };
  const names = Object.keys(fees);
  return { everywhere: names.includes('*') || !names.length, states: names.filter((k) => k !== '*').map((k) => key(k)).filter(Boolean) };
}
// A seller is shown as trusted once their listings have sold TRUSTED_SOLD_MOST times between them,
// and buyers have rated them TRUSTED_REVIEWS_LEAST times or more, at TRUSTED_RATING or better on average.
const TRUSTED_SOLD_MOST = 10, TRUSTED_REVIEWS_LEAST = 3, TRUSTED_RATING = 4.5;
// The orders a list can be put in besides the marketplace's own ('best').
const SORTS = ['best', 'newest', 'price_asc', 'price_desc', 'rating'];

// ---- the index ---------------------------------------------------------------------------------
// thumbOf(listing document) -> the address of its first photo ('' if none). Given from outside,
// because how photos are stored on a listing is index.js's business.
// deliveryZones(raw deliveryZonesJson) -> { stateName: fee, '*': fee } or null (one fee, everywhere):
// checkout's own reading of a listing's fees, given from outside so the two can never differ.
function makeCatalog({ thumbOf = () => '', deliveryZones = zonesAsWritten } = {}) {
  const byId = new Map();
  // The same listings, by whose they are: the marketplace's order is worked out one shop at a time,
  // and a shop's own page looks only at that shop's listings, not at all of them.
  const bySeller = new Map(), byPage = new Map();   // seller id / Page id -> Set of listing ids
  const link = (groups, name, id) => { if (name === '') return; let g = groups.get(name); if (!g) groups.set(name, (g = new Set())); g.add(id); };
  const unlink = (groups, name, id) => { const g = groups.get(name); if (g) { g.delete(id); if (!g.size) groups.delete(name); } };
  // What the last list cost: how many listings were looked at, and the most rows held at one moment.
  let lastWork = { scanned: 0, mostHeld: 0 };
  // The words that mean the same that search goes by: the built-in ones, and the admin's own lines
  // (each a text of words and phrases separated by commas) once setSynonyms has been given them.
  let dict = dictionaryOf(SAME_WORDS, ALSO_FINDS);
  const setSynonyms = (lines) => { dict = dictionaryOf(SAME_WORDS.concat(Array.isArray(lines) ? lines.slice(0, 400) : []), ALSO_FINDS); return dict.alts.size; };

  // What is kept of one listing, and what a phone is sent for its grid.
  function summaryOf(id, p) {
    const title = clip(p.title, 140), sellerName = clip(p.sellerName, 80), category = clip(p.category, 60);
    // a small copy of the first photo, when the listing has one (thumbUrl), before the full photo
    const small = typeof p.thumbUrl === 'string' && /^https?:\/\//i.test(p.thumbUrl) && p.thumbUrl.length <= 600 ? p.thumbUrl : '';
    const photo = small || String(thumbOf(p) || '');
    // A listing GIG Logistics carries goes to any state (checkout prices it with GIGL and never reads
    // the seller's own fees). Otherwise the fees as checkout reads them (deliveryZones, given from
    // outside: index.js passes parseDeliveryZones) - until 27 November 2026 this read every name in
    // the list, so a name checkout does not know ("Kano State") made "delivered to Kano" say no to a
    // listing that checkout delivers everywhere at its one fee.
    const zones = p.shipViaGigLogistics === true ? { everywhere: true, states: [] } : zonesFrom(deliveryZones(p.deliveryZonesJson));
    return {
      // 'approved' unless the admin has yet to look at it ('pending') or turned it down ('rejected');
      // a listing from before reviews existed is approved
      reviewState: p.reviewState === 'pending' || p.reviewState === 'rejected' ? p.reviewState : 'approved',
      // where it is delivered: everywhere (one fee, or a fee for "*"), or only to the states named
      deliversEverywhere: zones.everywhere, deliversTo: zones.states,
      id, title, category, priceNgn: num(p.priceNgn), stock: p.stock == null ? 1 : Math.max(0, Math.floor(num(p.stock))),
      isActive: p.isActive !== false, sellerId: String(p.sellerId || ''), sellerName,
      isPageShop: p.isPageShop === true, pageId: p.pageId ? String(p.pageId) : '',
      rating: Math.min(5, Math.max(0, num(p.rating))), reviewsCount: Math.max(0, Math.floor(num(p.reviewsCount))), soldCount: Math.max(0, Math.floor(num(p.soldCount))),
      // an address only, and a short one: a photo stored inside the listing itself is not copied here
      createdAt: num(p.createdAt), thumb: /^https?:\/\//i.test(photo) && photo.length <= 600 ? photo : '', shipViaGigLogistics: p.shipViaGigLogistics === true,
      deliveryFeeNgn: num(p.deliveryFeeNgn), hasVideo: typeof p.videoUrl === 'string' && p.videoUrl !== '',
    };
  }
  function upsert(id, p) {
    if (!okId(id) || !p || typeof p !== 'object') return;
    remove(id);   // it may have been someone else's until now
    const item = summaryOf(id, p);
    // page: the Page whose standing this listing depends on - by the very test checkout applies to the
    // listing's document ("isPageShop && pageId", whatever their types), '' for a listing that is not a Page's.
    // A search finds a listing by the shop name buyers see on it: a Page's own name for a Page's
    // listing (its owner's name only if it has none), the seller's for anyone else's. (Until 27
    // November 2026 a Page's listings were found by its owner's own name - which buyers are not shown -
    // and never by the Page's.)
    const shopName = (item.isPageShop && clip(p.pageName, 100)) || item.sellerName;
    byId.set(id, { item, page: p.isPageShop && p.pageId ? String(p.pageId) : '', cat: key(item.category), titleWords: words(item.title), moreWords: words(shopName + ' ' + item.category + ' ' + clip(p.description, 400)) });
    link(bySeller, item.sellerId, id); link(byPage, item.pageId, id);
    trust.delete(item.sellerId);
  }
  function remove(id) {
    const e = byId.get(id);
    if (!e) return false;
    unlink(bySeller, e.item.sellerId, id); unlink(byPage, e.item.pageId, id);
    trust.delete(e.item.sellerId);
    return byId.delete(id);
  }
  const clear = () => { byId.clear(); bySeller.clear(); byPage.clear(); trust.clear(); };
  // Is this seller trusted (see TRUSTED_SOLD_MOST)? Worked out from all of their listings, kept until
  // one of them changes.
  const trust = new Map();
  function trusted(sellerId) {
    if (trust.has(sellerId)) return trust.get(sellerId);
    let sold = 0, rated = 0, stars = 0;
    for (const id of bySeller.get(sellerId) || []) {
      const it = byId.get(id).item;
      sold += it.soldCount;
      if (it.reviewsCount > 0) { rated += it.reviewsCount; stars += it.rating * it.reviewsCount; }
    }
    // ...and at least TRUSTED_REVIEWS_LEAST reviews from buyers: a review needs an order delivered and
    // confirmed, which a sale paid for and then cancelled (or bought from oneself through a second
    // account and never sent) does not give. Until 27 November 2026 a seller nobody had ever rated
    // was trusted on sales alone.
    const yes = sold >= TRUSTED_SOLD_MOST && rated >= TRUSTED_REVIEWS_LEAST && stars / rated >= TRUSTED_RATING;
    trust.set(sellerId, yes);
    return yes;
  }
  // What a list hands out for one listing: its summary, and whether its seller is trusted.
  const shownItem = (it) => Object.assign({}, it, { sellerTrusted: trusted(it.sellerId) });

  // ---- who may sell ----
  // For every seller, and every Page, that has been looked up: true = not to be shown to anyone
  // (the seller is banned or has selling switched off by the admin; the Page's owner is banned),
  // false = looked up and in good standing. No entry = not looked up yet, which is NOT good standing.
  const off = { sellers: new Map(), pages: new Map() };
  // What an admin changed here by hand (set) while a lookup was already on its way: the lookup read
  // the record before the change, so its answer must not undo it.
  const touched = { sellers: new Map(), pages: new Map() };
  let seq = 0;
  function inUse() {
    const sellers = new Set(), pages = new Set();
    for (const e of byId.values()) { if (okId(e.item.sellerId)) sellers.add(e.item.sellerId); if (okId(e.page)) pages.add(e.page); }
    return { sellers, pages };
  }
  // found: { sellers: Map(id -> true|false), pages: Map(id -> true|false) }. Only true and false are
  // answers; anything else leaves that id as it was (whole = false) or not looked up (whole = true).
  function take(found, since, whole) {
    for (const kind of ['sellers', 'pages']) {
      const got = found && found[kind] instanceof Map ? found[kind] : new Map();
      const next = whole ? new Map() : off[kind];
      for (const [id, v] of got) { if ((v === true || v === false) && !(touched[kind].get(id) > since)) next.set(id, v); }
      for (const [id, at] of touched[kind]) {
        if (at > since) { if (whole && off[kind].has(id)) next.set(id, off[kind].get(id)); } else touched[kind].delete(id);
      }
      off[kind] = next;
    }
  }
  const standing = {
    // every seller and Page the listings held now belong to / only the ones not looked up yet
    all() { const u = inUse(); return { sellers: [...u.sellers], pages: [...u.pages] }; },
    unchecked() { const u = inUse(); return { sellers: [...u.sellers].filter((id) => !off.sellers.has(id)), pages: [...u.pages].filter((id) => !off.pages.has(id)) }; },
    // begin() before a lookup starts; hand what it returns to note() / replace() with the answer
    begin: () => seq,
    note(found, since = seq) { take(found, since, false); },       // answers about some
    replace(found, since = seq) { take(found, since, true); },     // answers about all: whoever is not in it is "not looked up" again
    // one seller or Page, now - an admin has just banned or restored them
    set(kind, id, restricted) { if (!off[kind] || !okId(id) || (restricted !== true && restricted !== false)) return; off[kind].set(id, restricted); touched[kind].set(id, ++seq); },
    // one seller or Page is "not looked up" again, now - an admin has just RESTORED them, and whether
    // they may sell depends on what else their record says (a ban lifted does not undo "selling
    // switched off"). Not shown until their record has been read; an older answer does not count.
    unset(kind, id) { if (!off[kind] || !okId(id)) return; off[kind].delete(id); touched[kind].set(id, ++seq); },
    forget() { off.sellers.clear(); off.pages.clear(); touched.sellers.clear(); touched.pages.clear(); },
    of: (kind, id) => (off[kind] ? off[kind].get(id) : undefined),
  };

  // Shown to buyers at all. blocked: the people THIS person has blocked or is blocked by.
  function open(e, blocked) {
    const it = e.item;
    // (a listing the admin has not approved yet, or turned down, is shown to nobody but its shop)
    if (!it.isActive || it.reviewState !== 'approved' || !okId(it.sellerId) || off.sellers.get(it.sellerId) !== false) return false;
    if (e.page !== '' && (!okId(e.page) || off.pages.get(e.page) !== false)) return false;
    return !(blocked && blocked.has(it.sellerId));
  }
  const shopKind = (f) => (f.shop === 'personal' || f.shop === 'pages' ? f.shop : '');
  // The filters a list can be narrowed by, read once into a plain form (and into the cursor's mark):
  //   category, shop ('personal' | 'pages'), priceMin / priceMax (naira), state (delivered there)
  function filterOf(f) {
    f = f || {};
    const price = (v) => { const n = Number(v); return v === undefined || v === null || v === '' || !Number.isFinite(n) || n < 0 ? null : n; };
    return { cat: key(f.category), kind: shopKind(f), min: price(f.priceMin), max: price(f.priceMax), state: key(f.state) };
  }
  const filterMark = (w) => [w.cat, w.kind, w.min === null ? '' : w.min, w.max === null ? '' : w.max, w.state].join('|');
  const wanted = (e, w) => (!w.cat || e.cat === w.cat) && (w.kind !== 'personal' || !e.item.isPageShop) && (w.kind !== 'pages' || e.item.isPageShop)
    && (w.min === null || e.item.priceNgn >= w.min) && (w.max === null || e.item.priceNgn <= w.max)
    && (!w.state || e.item.deliversEverywhere || e.item.deliversTo.includes(w.state));
  // The place of a listing in an order other than the marketplace's own: whatever is sold out after
  // everything that is not.
  const sortScore = (it, sort) => (it.stock > 0 ? 0 : -1e15) + (sort === 'newest' ? it.createdAt
    : sort === 'price_asc' ? -it.priceNgn : sort === 'price_desc' ? it.priceNgn
    : Math.round(it.rating * 100) * 1e6 + Math.min(it.soldCount, 999999));
  const quality = (it) => Math.min(it.rating, 5) * 4 + Math.min(Math.log2(1 + it.soldCount) * 4, 20);
  const recency = (it, now) => 20 * Math.exp(-Math.max(0, (now - it.createdAt) / 86400000) / 14);
  const SOLD_OUT = -1000;   // nothing left to sell: after everything that has
  const round = (x) => Math.round(x * 1000) / 1000;
  // One shop's listings are spaced out: its best listing stands where its own merits put it, its 2nd
  // one step lower, its 3rd two steps ... and from the 11th on, all of them the full ten steps lower.
  // (12 points a step is about what separates a well-rated, well-selling listing from a new one with
  // no sales yet; it stops after ten steps so that nothing in stock ever falls below what is sold out.)
  const SHOP_STEP = 12, SHOP_STEPS = 10;
  const CATS_SHOWN = 60;

  // BROWSE: the marketplace's own order for one person.
  //   interests { cats: {key: 0..}, sellers: {key: 0..} }  what this person looks at (may be empty)
  //   filter    { category, shop: 'personal' | 'pages' }
  //   viewer    their own listings are not hidden, they just come later
  // Score = how close to their interests + how well it sells and is rated + how new + a small
  // nudge fixed by `seed`. A seller's 2nd, 3rd ... listing is put a little lower each time, so one
  // shop with fifty listings does not fill the first screens.
  // It is worked out one shop at a time, and of the shop in hand only its best ten listings so far are
  // held (see below) - so whatever the size of the marketplace, and of any one shop in it, no more
  // than the page being filled and those ten are held at any moment.
  //   sort      'best' (the above, the default) | 'newest' | 'price_asc' | 'price_desc' | 'rating'
  //   hidden    listings this person said "not for me" about: in none of their lists
  function browse({ now, seed = '', interests = {}, filter = {}, sort = 'best', blocked, hidden, viewer = '', cursor = null, limit } = {}) {
    const w = filterOf(filter), order = SORTS.includes(sort) ? sort : 'best';
    const f = mark('b|' + filterMark(w) + '|' + order + '|' + viewer);
    const c = decodeCursor(cursor, 'b', f);
    if (c === false) return { error: 'bad cursor' };
    if (!c && !Number.isFinite(now)) return { error: 'the time is needed' };   // how new a listing is counts: no order without it
    // from the cursor once there is one: the moment, the seed and the interests the first page was ordered by
    const at = c ? c.t : now, sd = c ? c.seed : String(seed).slice(0, 40), like = c ? c.i : snapshotOf(interests);
    const cats = new Map(like.c), shops = new Map(like.s);
    const taste = tasteOf(like);
    const shut = (e) => !open(e, blocked) || (hidden && hidden.has(e.item.id));
    const pg = pager(c, limit); let scanned = 0, mostHeld = 0;
    if (order !== 'best') {
      // a plain order the person chose: no spacing of shops, no interests
      for (const e of byId.values()) { scanned++; if (!shut(e) && wanted(e, w)) pg.offer({ id: e.item.id, s: sortScore(e.item, order), item: e.item }); }
      lastWork = { scanned, mostHeld: pg.held };
      return pg.page({ k: 'b', f, t: at, seed: sd, i: like }, shownItem);
    }
    for (const [sellerId, ids] of bySeller) {
      // a whole shop that nobody - or not this person - is shown is passed over in one step
      if (off.sellers.get(sellerId) !== false || (blocked && blocked.has(sellerId))) continue;
      const forShop = (shops.get(key(sellerId)) || 0) * 0.3 - (sellerId === viewer ? 25 : 0);
      // The shop's best SHOP_STEPS listings so far, in order. Only those end up with a place of their
      // own; every other listing of the shop is set back by the same, full amount - so a listing that
      // does not make it among them, or is pushed out of them by a better one, already has its final
      // place and goes straight to the page. Nothing else of the shop is held, however many listings
      // it has. (Review, 26 November 2026: the first version of this collected and sorted all of the
      // shop's listings, so one shop with 5,000 listings meant 5,000 rows held. The places it gives
      // are exactly the ones sorting all of them gave.)
      const top = [];
      for (const id of ids) {
        const e = byId.get(id); scanned++;
        if (shut(e) || !wanted(e, w)) continue;
        const it = e.item;
        let row = { id, s: (cats.get(e.cat) || 0) + forShop + taste(e) + quality(it) + recency(it, at) + hash01(sd + '|' + id) * 6 + (it.stock > 0 ? 0 : SOLD_OUT), item: it };
        if (top.length + pg.held + 1 > mostHeld) mostHeld = top.length + pg.held + 1;   // + 1: the one in hand
        if (top.length < SHOP_STEPS || inOrder(row, top[SHOP_STEPS - 1]) < 0) {
          let lo = 0, hi = top.length;
          while (lo < hi) { const mid = (lo + hi) >> 1; if (inOrder(top[mid], row) <= 0) lo = mid + 1; else hi = mid; }
          top.splice(lo, 0, row);
          if (top.length <= SHOP_STEPS) continue;
          row = top.pop();   // the one it pushed out of the best ten
        }
        row.s = round(row.s - SHOP_STEPS * SHOP_STEP);
        pg.offer(row);
      }
      for (let i = 0; i < top.length; i++) { top[i].s = round(top[i].s - i * SHOP_STEP); pg.offer(top[i]); }
    }
    lastWork = { scanned, mostHeld };
    return pg.page({ k: 'b', f, t: at, seed: sd, i: like }, shownItem);
  }

  // SEARCH: every word asked for must be found - in the title, or in the shop's name (see upsert), the
  // category or the description - as a whole word or as the beginning of one ("sams" finds
  // "Samsung"). A word found in the title counts for more than one found elsewhere, a whole word
  // for more than a beginning. A word of one or two letters ("tv", "ac", "lg") is found as a whole
  // word only, or its plural: "ac" does not find "Accessories" (since 27 November 2026).
  // A word - or a phrase the dictionary has, "air conditioner" - is found as well by another of the
  // same meaning (SAME_WORDS, ALSO_FINDS and the admin's own lines, above): "tv" finds "Television",
  // "takalmin maza" finds "Men's leather shoes" - in the title, as a whole word (or its plural), at
  // SAME of one found as typed, so that what was typed comes first when all else is equal.
  // (27 November 2026)
  // Only when all that finds nothing at all is the search made a second time, taking a word of 5 letters
  // or more (with no digit in it) that may be mistyped - one letter changed, added or left out, or two
  // side by side swapped - to mean the word it is one slip from: "samsong" finds "Samsung", "iphnoe"
  // "iPhone"; or a word of the dictionary it is one slip from ("talabijn" is "talabijin", which finds
  // "Smart TV"). Only then, so that guesses are never mixed in with what was typed right ("shirt" never
  // brings "short"); and never for a word with a digit in it, which names a model or a size ("a15" is
  // not "a14"). Such an answer says so: near: true, and `meant` - term for term (a word, or a phrase
  // the dictionary has), what each was taken to mean, as most of the listings found had it - for the
  // phone to show it ("Showing results for samsung"). Every later page of it is that same kind of
  // search: its cursor says so (z: 1). (27 November 2026. Until then one wrong letter found nothing.)
  // `learn`: term for term, the word most of the listings found had (as typed, or of the same
  // meaning, or one slip away) - what the person's interests learn from the search, as listings word it.
  // In its own order ('best'), what the person is known by counts a little, as in browse: +4 for a
  // listing delivered to their state by name, -15 for one not delivered there at all, up to +8 for one
  // near the price they usually look at in its category (tasteOf). Not the words they like: those
  // would outweigh the words they typed. Worked out for the first page, carried in the cursor (i).
  // (27 November 2026. Until then a buyer in Kano searching "generator" was shown first, as anyone
  // was, listings that are never delivered to Kano.)
  const NEAR = 0.6;   // a word found one slip away counts this much of one found as typed
  const mistypable = (w) => w.length >= 5 && !/\d/.test(w);
  // what else a word or phrase finds (the dictionary's list for it) -> { one: Set of single words, many: phrases }
  const othersOf = (list) => ({ one: new Set(list.filter((x) => x.length === 1).map((x) => x[0])), many: list.filter((x) => x.length > 1) });
  // The words asked for, as terms: a phrase the dictionary has ("air conditioner", "wayar hannu") is
  // one term, every other word a term of its own. A word with no line of its own may have one in the
  // singular ("fridges") or, in Hausa, without its linker ("takalmin"). Each term: label (what was
  // typed), typed (its words), other (what else finds it, or null), slips (a word that may be
  // mistyped: see NEAR) and fix (for such a word not in the dictionary: the dictionary's word it is
  // one slip from, and what that finds - for the second look).
  function termsOf(asked) {
    const out = [];
    for (let i = 0; i < asked.length;) {
      let n = 1;
      for (const len of dict.lengths.get(asked[i]) || []) if (len > 1 && i + len <= asked.length && dict.alts.has(asked.slice(i, i + len).join(' '))) { n = len; break; }
      const typed = asked.slice(i, i + n), label = typed.join(' ');
      let alts = dict.alts.get(label) || null;
      if (!alts && n === 1) {
        const base = [singularOf(label), hausaBase(label)].find((b) => b && dict.alts.has(b));
        if (base) alts = [[base]].concat(dict.alts.get(base));
      }
      const slips = n === 1 && mistypable(label);
      let fix = null;
      if (slips && !alts) {
        for (const [k, list] of dict.alts) if (!k.includes(' ') && withinOneEdit(k, label)) { if (!fix || k < fix.key) fix = { key: k, other: othersOf([[k]].concat(list)) }; }
      }
      out.push({ label, typed, other: alts && alts.length ? othersOf(alts) : null, slips, fix });
      i += n;
    }
    return out;
  }
  const count = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  // the most counted (on a tie, the first in alphabetical order); `none` when nothing was counted
  const topOf = (m, none) => { let top = none, most = 0; for (const [x, n] of m) if (n > most || (n === most && x < top)) { top = x; most = n; } return top; };
  function search({ q, now, interests, filter = {}, sort = 'best', blocked, hidden, cursor = null, limit } = {}) {
    const asked = [...new Set(words(q, 8))];
    if (!asked.length) return { items: [], next: '', words: [] };
    const w = filterOf(filter), order = SORTS.includes(sort) ? sort : 'best';
    const f = mark('s|' + asked.join(' ') + '|' + filterMark(w) + '|' + order);
    const c = decodeCursor(cursor, 's', f);
    if (c === false) return { error: 'bad cursor' };
    if (!c && !Number.isFinite(now)) return { error: 'the time is needed' };
    const at = c ? c.t : now;
    // what counts of the person: their usual prices (p) and their state (st), in the search's own order only
    const like = c ? c.i || null : snapshotOf({ prices: interests && interests.prices, state: interests && interests.state });
    const known = order === 'best' && like && (like.p || like.st) ? { c: [], s: [], ...(like.p ? { p: like.p } : {}), ...(like.st ? { st: like.st } : {}) } : null;
    const taste = known ? tasteOf(known) : () => 0;
    const terms = termsOf(asked);
    const best = (list, w, whole, start) => {
      let s = 0;
      const one = singularOf(w), short = w.length < 3;
      for (const x of list) {
        if (x === w) return whole;
        if (short) { if (x === w + 's') s = Math.max(s, whole * 0.9); }   // "tv": "TVs", never "tvbox"
        else if (x.startsWith(w)) s = Math.max(s, start);
        else if (one && (x === one || x.startsWith(one))) s = Math.max(s, x === one ? whole * 0.9 : start * 0.9);
      }
      return s;
    };
    // a word or a phrase, as typed: every word of it found (as `best` says) - what they count, on average
    const typedIn = (e, ws) => { let t = 0; for (const x of ws) { const s = Math.max(best(e.titleWords, x, 3, 2), best(e.moreWords, x, 1.5, 1)); if (!s) return 0; t += s; } return t / ws.length; };
    // the word of `set` that `list` has, as a whole word or its plural ("tvs", "boxes"); '' for none
    const oneIn = (list, set) => {
      for (const x of list) {
        if (set.has(x)) return x;
        if (x.endsWith('s')) { const y = x.slice(0, -1); if (set.has(y)) return y; if (x.endsWith('es') && set.has(x.slice(0, -2))) return x.slice(0, -2); }
      }
      return '';
    };
    // what of the same meaning a listing's title has (see SAME_WORDS: the title only): [what it counts,
    // as found as typed would; which word or phrase]. A phrase: every word of it in the title.
    const otherIn = (e, o) => {
      let s = 0, w = '';
      if (o.one.size && (w = oneIn(e.titleWords, o.one))) s = 3;
      for (const ph of o.many) {
        let t = 0;
        for (const x of ph) { const b = best(e.titleWords, x, 3, 2); if (!b) { t = 0; break; } t += b / ph.length; }
        if (t > s) { s = t; w = ph.join(' '); }
      }
      return [s, w || ''];
    };
    const slipOf = (list, w) => { for (const x of list) if (withinOneEdit(x, w)) return x; return ''; };
    // near: the second kind of search. learnt[i] / meant[i]: for terms[i], how many of the listings
    // found had each word or phrase / took it to mean each (for `learn` and `meant`)
    const pass = (near) => {
      const pg = pager(c, limit), learnt = terms.map(() => new Map()), meant = near ? terms.map(() => new Map()) : null;
      for (const e of byId.values()) {
        if (!open(e, blocked) || !wanted(e, w) || (hidden && hidden.has(e.item.id))) continue;
        let text = 0, all = true;
        const got = [];   // for each term: what it was taken to mean, and the word or phrase the listing has
        for (const t of terms) {
          let s = typedIn(e, t.typed), m = t.label, l = t.label;
          if (s < 3 * SAME && t.other) { const [o, x] = otherIn(e, t.other); if (o * SAME > s) { s = o * SAME; l = x; } }
          if (!s && near && t.slips) {
            let x = slipOf(e.titleWords, t.label), o = 0;
            if (x) s = 3 * NEAR; else if ((x = slipOf(e.moreWords, t.label))) s = 1.5 * NEAR;
            if (x) { m = l = x; }
            if (t.fix) { const [f2, y] = otherIn(e, t.fix.other); o = f2 * NEAR; if (o > s) { s = o; m = t.fix.key; l = y; } }
          }
          if (!s) { all = false; break; }
          text += s; got.push(m, l);
        }
        if (!all) continue;
        for (let i = 0; i < terms.length; i++) { count(learnt[i], got[2 * i + 1]); if (meant) count(meant[i], got[2 * i]); }
        const it = e.item;
        pg.offer({ id: it.id, s: order === 'best' ? round(text * 10 + quality(it) + recency(it, at) * 0.5 + taste(e) + (it.stock > 0 ? 0 : SOLD_OUT)) : sortScore(it, order), item: it });
      }
      return { pg, learnt, meant };
    };
    // A later page is the kind of search its first page was; a first page is first made as typed.
    let near = !!(c && c.z === 1), r = pass(near), passes = 1;
    if (!c && !r.pg.offered && terms.some((t) => t.slips)) {
      const again = pass(true); passes++;
      if (again.pg.offered) { near = true; r = again; }
    }
    lastWork = { scanned: byId.size * passes, mostHeld: r.pg.held };
    const out = Object.assign(r.pg.page(Object.assign({ k: 's', f, t: at }, near ? { z: 1 } : {}, known ? { i: known } : {}), shownItem), { words: asked });
    if (near) { out.near = true; out.meant = terms.map((t, i) => topOf(r.meant[i], t.label)); }
    if (r.pg.offered) out.learn = terms.map((t, i) => topOf(r.learnt[i], t.label));
    return out;
  }

  // ONE SHOP, newest first: a person's own listings (sellerId - not those of a Page they own) or a
  // Page's (pageId).
  // Only that shop's listings are looked at.
  function oneShop(kind, everything, { sellerId = '', pageId = '', blocked, cursor = null, limit } = {}) {
    const f = mark(kind + '|' + (pageId ? 'page:' + pageId : 'seller:' + sellerId));
    const c = decodeCursor(cursor, kind, f);
    if (c === false) return { error: 'bad cursor' };
    const pg = pager(c, limit); let scanned = 0;
    for (const id of (pageId ? byPage.get(pageId) : bySeller.get(sellerId)) || []) {
      const e = byId.get(id); scanned++;
      if ((!pageId && e.item.isPageShop) || (!everything && !open(e, blocked))) continue;
      pg.offer({ id, s: e.item.createdAt, item: e.item });
    }
    lastWork = { scanned, mostHeld: pg.held };
    return Object.assign(pg.page({ k: kind, f }, shownItem), { total: pg.offered });
  }
  // ...as visitors see it: what is for sale there, from a shop that may sell.
  const shop = (o) => oneShop('p', false, o);
  // ...as the people who run it see it: everything of theirs - paused, sold out, and also when the
  // shop itself is not shown to anyone. ONLY for a caller who has already established that the person
  // asking IS that seller, or runs that Page; nothing here can check that.
  const mine = (o) => oneShop('m', true, Object.assign({}, o, { blocked: undefined }));

  // The categories that have something to show, the fullest first, each under the spelling most
  // of its listings use.
  function categories({ blocked } = {}) {
    const by = new Map();
    for (const e of byId.values()) {
      if (!open(e, blocked) || !e.cat) continue;
      if (!by.has(e.cat)) by.set(e.cat, { count: 0, names: new Map() });
      const g = by.get(e.cat); g.count++; g.names.set(e.item.category, (g.names.get(e.item.category) || 0) + 1);
    }
    lastWork = { scanned: byId.size, mostHeld: by.size };
    // A category is whatever a listing says it is, so there is no end to how many there could be:
    // only the fullest CATS_SHOWN are handed out. (Counting them does take one entry per category.)
    return [...by.values()].map((g) => ({ name: [...g.names].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0], count: g.count }))
      .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1)).slice(0, CATS_SHOWN);
  }

  // SIMILAR to one listing: first what other buyers BOUGHT TOGETHER with it (together: {id: how many
  // times}), whatever its category; then the same category - the more of its title's words it shares
  // ("samsung", "a14") and the nearer in price the better, then how well it is rated and sells; the
  // same shop's count for a little more. In stock only, and none this person said "not for me" about.
  function similar(id, { blocked, hidden, together, limit = 12 } = {}) {
    const me = byId.get(id);
    if (!me) return [];
    const pg = pager(null, Math.floor(num(limit, 12)) || 12);
    const co = new Map(coOf(together)), mine = new Set(interestWords(me.item.title, 12));
    for (const e of byId.values()) {
      const it = e.item, n = co.get(it.id) || 0;
      if (it.id === id || (e.cat !== me.cat && !n) || it.stock <= 0 || !open(e, blocked) || (hidden && hidden.has(it.id))) continue;
      const ratio = me.item.priceNgn > 0 && it.priceNgn > 0 ? Math.max(it.priceNgn, me.item.priceNgn) / Math.min(it.priceNgn, me.item.priceNgn) : 3;
      let shared = 0; for (const w of new Set(e.titleWords)) if (mine.has(w)) shared++;
      pg.offer({ id: it.id, s: round((n ? 100 + Math.min(n, CO_CAP) : 0) + 30 - Math.min(ratio, 6) * 5 + Math.min(shared, 4) * 4 + Math.min(it.rating, 5) * 3 + Math.min(Math.log2(1 + it.soldCount) * 3, 12) + (it.sellerId === me.item.sellerId ? 6 : 0)), item: it });
    }
    lastWork = { scanned: byId.size, mostHeld: pg.held };
    return pg.page({}, shownItem).items;
  }

  // get(): the summary whatever its seller's standing - for the server's own use, not for a list.
  // Whether buyers are shown one listing now (a product page opened from a link, a saved listing, an
  // old notification): 'shown'; 'hidden' - switched off, waiting for the admin or turned down, its
  // seller may not sell, or blocked; 'unknown' - not in the list at all (deleted, or not read yet).
  function status(id, blocked) {
    const e = byId.get(id);
    if (!e) return { state: 'unknown' };
    const shown = open(e, blocked);
    return { state: shown ? 'shown' : 'hidden', sellerTrusted: shown ? trusted(e.item.sellerId) : false };
  }

  // NEWEST, for the public web pages (the /browse list, the sitemap): what anyone may be shown, newest
  // first, from `offset`. From memory - those pages used to read Firestore with an offset, which bills
  // every listing skipped (page 400 of /browse was ~9,600 reads), and showed banned sellers' listings
  // and ones waiting for the admin.
  function newest({ offset = 0, limit = 24 } = {}) {
    const all = [];
    for (const e of byId.values()) if (open(e)) all.push(e.item);
    all.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : 1));
    const from = Math.max(0, Math.floor(num(offset))), n = Math.max(0, Math.floor(num(limit, 24)));
    lastWork = { scanned: byId.size, mostHeld: all.length };
    return { items: all.slice(from, from + n), total: all.length };
  }

  return { upsert, remove, clear, standing, browse, search, setSynonyms, shop, mine, categories, similar, status, newest, get: (id) => (byId.has(id) ? byId.get(id).item : null),
    get size() { return byId.size; }, get lastWork() { return lastWork; } };
}

// ---- keeping the index filled, and who-may-sell current -----------------------------------------
// One live query, held by the server, in place of one per phone - and, beside it, the standing of
// every seller and Page that has a listing in it. What Firestore is asked is handed in, so that this
// can be tested with no Firestore:
//   listen(onSnapshot, onError) -> stop     the live query over the listings (index.js: onSnapshot)
//   lookup({ sellers: [ids], pages: [ids] }) -> Promise of { sellers: Map(id -> true|false), pages: Map(...) }
//                                           each one's OWN record, read; rejects if any could not be
//   version() -> Promise of a value         optional: something that changes whenever anyone's
//                                           standing changes (asking it costs one read). Whoever
//                                           changes a record must change this AFTER the record is
//                                           written: a look-up started on seeing the new value has
//                                           to find the new record.
//   mayFill() -> Promise of true|false      optional: may every listing be read afresh now? (the
//                                           limit for a day, kept where a restart cannot lose it)
//   counted({ fills, docs, lookups, records })  optional: what has just been read, for the books
//
// Nothing is read until start() is called (the first request for the marketplace does that), so a
// server that nobody asks about the marketplace spends nothing on it.
//
// LISTINGS. The first snapshot after attaching holds every listing: the index is emptied and filled
// from it in one go, so a listing deleted while nobody was listening does not linger. Every later
// snapshot holds only what changed. When the query fails for good it is attached again after a wait
// that grows (5 s, 15 s, then every minute). Each attachment reads every listing once - Firestore
// charges a listener that comes back "as if you had issued a brand-new query" - so they are counted:
// past `fillsPerDayMost` in 24 hours on this server, or when mayFill() says no, no new one is
// started. The marketplace then answers "not now" instead of running up a bill, and asks again every
// `budgetWaitMs`.
//
// WHO MAY SELL. After a fill every seller and Page in it is looked up; a listing that arrives later
// from someone not looked up yet stays out of every list until they have been. After that:
//   - with version(): it is asked every `standingEveryMs`. Unchanged = what is held is still right.
//     Changed, or `standingFullMs` since everyone was last looked up = everyone is looked up again.
//   - without it: everyone is looked up again every `standingEveryMs`.
//   - noteStanding(): an admin on THIS server has just restricted someone - out of every list at
//     once. recheck(): ...or has just restored them - their record is read again before they are shown.
// If none of that has succeeded for `standingStaleMs`, what is held is forgotten: nothing is shown
// and usable() says so. A failed lookup is retried after the same growing waits.
//
// usable() is what a route asks before answering; whenReady(ms) waits for it, but never longer than
// ms - it does not hang if Firestore never answers.
function keepFilled(catalog, { listen, lookup, version, mayFill, counted } = {}, opts = {}) {
  const { retryMs = [5000, 15000, 60000], standingEveryMs = version ? 60000 : 300000, standingFullMs = 6 * 3600000, detachedStaleMs = 5 * 60000,
    fillsPerDayMost = 60, budgetWaitMs = 10 * 60000, wait = setTimeout, log = console, now = Date.now } = opts;
  const standingStaleMs = opts.standingStaleMs || Math.max(10 * 60000, 3 * standingEveryMs);
  const state = { started: false, ready: false, live: false, paused: '', attaches: 0, failures: 0, lastError: '', filledAt: 0, changedAt: 0, detachedAt: 0,
    fills: [], docsSeen: 0, standingAt: 0, standingError: '', lookups: 0, idsLookedUp: 0 };
  let gen = 0, stopListening = null, stopped = false, waiters = [];
  let checking = false, wantAll = false, wantNew = false, checkFailures = 0, retryWaiting = false, seenVersion, allAt = 0;
  const later = (fn, ms) => { const h = wait(fn, ms); if (h && typeof h.unref === 'function') h.unref(); return h; };
  const message = (e) => String((e && e.message) || e);

  function usable(t = now()) {
    if (stopped) return { ok: false, why: 'stopped' };
    if (!state.ready) return { ok: false, why: state.paused ? 'paused: ' + state.paused : 'starting' };
    if (!state.live && t - state.detachedAt > detachedStaleMs) return { ok: false, why: state.paused ? 'paused: ' + state.paused : 'the listings are out of date' };
    if (state.standingAt && t - state.standingAt > standingStaleMs) { catalog.standing.forget(); state.standingAt = 0; }
    if (!state.standingAt) return { ok: false, why: 'who may sell is not known' };
    return { ok: true, why: '' };
  }
  function settle() { if (waiters.length && usable().ok) { const w = waiters; waiters = []; w.forEach((done) => done(true)); } }
  function whenReady(ms) {
    return new Promise((resolve) => {
      if (stopped) return resolve(false);
      if (usable().ok) return resolve(true);
      let over = false; const done = (v) => { if (!over) { over = true; resolve(v); } };
      waiters.push(done);
      // (not `later`: a request is waiting on this, so its timer must keep the process alive)
      wait(() => { waiters = waiters.filter((w) => w !== done); done(false); }, ms);
    });
  }

  // ---- the listings ----
  const count = (what) => { try { if (counted) counted(what); } catch (_) { /* counting must never stop the work */ } };
  function pause(why) {
    if (state.paused !== why) log.error('catalog: the listings are not read in full again for now -', why);
    state.paused = why;
    later(attach, budgetWaitMs);
  }
  // attachment g is over: nothing more that comes from it counts, and a new one is started after a wait
  function failed(g, err) {
    if (g !== gen || stopped) return;
    gen++;
    state.live = false; state.detachedAt = now(); state.lastError = message(err);
    log.error('catalog: reading the listings failed -', state.lastError);
    try { if (typeof stopListening === 'function') stopListening(); } catch (_) { /* it is over either way */ }
    stopListening = null;
    later(attach, retryMs[Math.min(state.failures++, retryMs.length - 1)]);
  }
  function listenNow(g) {
    let first = true;
    state.paused = ''; state.attaches++;
    try {
      stopListening = listen((snap) => {
        if (g !== gen) return;
        if (first) {
          first = false;
          catalog.clear();
          for (const d of snap.docs) catalog.upsert(d.id, d.data());
          state.fills.push(now()); state.docsSeen += snap.docs.length;
          state.ready = true; state.live = true; state.failures = 0; state.filledAt = state.changedAt = now();
          count({ fills: 1, docs: snap.docs.length });
          return check(true);
        }
        const changes = snap.docChanges();
        for (const ch of changes) { if (ch.type === 'removed') catalog.remove(ch.doc.id); else catalog.upsert(ch.doc.id, ch.doc.data()); }
        state.docsSeen += changes.length; state.changedAt = now();
        if (changes.length) count({ docs: changes.length });
        check(false);
      }, (err) => failed(g, err));
    } catch (e) { failed(g, e); }
  }
  // Two limits on reading every listing afresh. The count kept here is lost whenever the server
  // starts again - and a server that keeps starting again is exactly what would run up a bill - so
  // mayFill() is asked as well: index.js answers it from a count it keeps in the database.
  function attach() {
    if (stopped) return;
    const t = now();
    state.fills = state.fills.filter((at) => t - at < 86400000);
    if (state.fills.length >= fillsPerDayMost) return pause('too many full reads since this server started');
    const g = ++gen;
    if (!mayFill) return listenNow(g);
    Promise.resolve().then(mayFill).then((yes) => {
      if (g !== gen || stopped) return;
      if (yes === true) listenNow(g); else pause('the limit on full reads in a day is reached');
    }, (err) => failed(g, err));
  }

  // ---- who may sell ----
  // Every id asked about must come back as true or false; anything less is a failed lookup, never
  // "in good standing".
  function answered(ask, found) {
    for (const kind of ['sellers', 'pages']) {
      const got = found && found[kind] instanceof Map ? found[kind] : new Map();
      const missing = ask[kind].filter((id) => got.get(id) !== true && got.get(id) !== false).length;
      if (missing) throw new Error(`${kind}: ${missing} of the ${ask[kind].length} asked about were not answered`);
    }
  }
  function check(all) {
    if (stopped) return;
    if (all) wantAll = true; else wantNew = true;
    if (!checking && !retryWaiting) run();   // after a failure it waits its turn: the retry picks this up
  }
  async function run() {
    checking = true;
    let all = false;
    try {
      while ((wantAll || wantNew) && !stopped) {
        all = wantAll; wantAll = false; wantNew = false;
        const since = catalog.standing.begin();
        const v = all && version ? await version() : undefined;
        const ask = all ? catalog.standing.all() : catalog.standing.unchecked();
        let found = { sellers: new Map(), pages: new Map() };
        if (ask.sellers.length || ask.pages.length) {
          found = await lookup(ask);
          answered(ask, found);
          state.lookups++; state.idsLookedUp += ask.sellers.length + ask.pages.length;
          count({ lookups: 1, records: ask.sellers.length + ask.pages.length });
        }
        if (all) { catalog.standing.replace(found, since); state.standingAt = allAt = now(); if (version) seenVersion = v; }
        else catalog.standing.note(found, since);
        state.standingError = ''; checkFailures = 0;
      }
    } catch (e) {
      state.standingError = message(e);
      log.error('catalog: who may sell could not be checked -', state.standingError);
      if (all) wantAll = true; else wantNew = true;   // still to do
      if (!retryWaiting) { retryWaiting = true; later(() => { retryWaiting = false; if (!checking && !stopped) run(); }, retryMs[Math.min(checkFailures++, retryMs.length - 1)]); }
    } finally { checking = false; }
    settle();
  }
  function tick() {
    if (stopped) return;
    later(tick, standingEveryMs);
    if (!state.ready) return;
    usable();   // forgets what is held once it is too old, whether or not anyone is asking
    if (!version || !state.standingAt || now() - allAt > standingFullMs) return check(true);
    Promise.resolve().then(version).then((v) => {
      if (v !== seenVersion) return check(true);
      if (!wantAll && !checking && state.standingAt) state.standingAt = now();   // nothing has changed: what is held is still right
    }, (e) => { state.standingError = message(e); log.error('catalog: could not ask whether who-may-sell has changed -', state.standingError); });
  }

  function start() { if (state.started || stopped) return; state.started = true; attach(); later(tick, standingEveryMs); }
  function stop() {
    stopped = true; gen++;
    try { if (typeof stopListening === 'function') stopListening(); } catch (_) { /* nothing more to do */ }
    stopListening = null; state.live = false;
    const w = waiters; waiters = []; w.forEach((done) => done(false));
  }
  return { state, start, stop, usable, whenReady,
    // an admin on this server has just restricted someone (true): out of every list at once
    noteStanding: (kind, id, restricted) => catalog.standing.set(kind, id, restricted),
    // ...or has just restored them: their record is read again before they are shown
    recheck: (kind, id) => { catalog.standing.unset(kind, id); if (state.ready) check(false); } };
}

module.exports = { makeCatalog, keepFilled, words, interestWords, fold, hash01, withinOneEdit, SAME_WORDS, ALSO_FINDS, encodeCursor, decodeCursor, snapshotOf, okId, key, OK_ID, PAGE_MOST };
