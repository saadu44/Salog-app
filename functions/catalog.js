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
// words, the same shop, the same person) and is refused anywhere else. (One thing can still move
// while a person scrolls: when a shop adds or removes a listing, that same shop's other listings are
// spaced out afresh - see browse() - so one of them may turn up a second time, or wait for the next
// visit. The phone keeps one copy of a listing per id.)

// ---- ids, words --------------------------------------------------------------------------------
// The test index.js applies to every id it is handed (okId there). A listing, a seller or a Page
// whose id does not pass it cannot be asked about through the API at all, so it is not shown either.
const OK_ID = /^[A-Za-z0-9_\-:.]{1,200}$/;
const okId = (s) => typeof s === 'string' && OK_ID.test(s);
// "Samsung Galaxy-A14 (8GB)" -> samsung, galaxy, a14, 8gb. Letter case and accents do not matter.
const fold = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
const words = (s, most = 60) => (fold(s).match(/[\p{L}\p{N}]+/gu) || []).slice(0, most).map((w) => w.slice(0, 40));
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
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
  if (typeof text !== 'string' || text.length > 600) return false;
  try {
    const o = JSON.parse(Buffer.from(text, 'base64url').toString('utf8'));
    if (!o || typeof o !== 'object' || o.k !== kind || typeof o.id !== 'string' || !Number.isFinite(o.s)) return false;
    if (o.t !== undefined && !Number.isFinite(o.t)) return false;
    if (o.seed !== undefined && typeof o.seed !== 'string') return false;
    if (belongs !== undefined && o.f !== belongs) return false;
    return o;
  } catch (_) { return false; }
}
// The order every list here is in: best first, and for equal scores by id - so that it is one fixed
// order, which a cursor needs.
const inOrder = (a, b) => (b.s - a.s) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const after = (c) => (x) => x.s < c.s || (x.s === c.s && x.id > c.id);
// One page out of rows in no particular order: the best `limit` of those that come after the cursor,
// and the cursor for the page after it ('' = that was the last). Only as many rows as one page needs
// are ever kept in order, so a long list costs one pass over it, not a sort of all of it.
function cutPage(rows, cursor, limit, extra) {
  const n = Math.max(1, Math.min(PAGE_MOST, Math.floor(num(limit, PAGE_MOST)) || PAGE_MOST));
  const isAfter = cursor ? after(cursor) : null;
  const best = [];   // never more than n + 1 rows, in order
  for (const row of rows) {
    if (isAfter && !isAfter(row)) continue;
    if (best.length === n + 1 && inOrder(row, best[n]) >= 0) continue;
    let lo = 0, hi = best.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (inOrder(best[mid], row) <= 0) lo = mid + 1; else hi = mid; }
    best.splice(lo, 0, row);
    if (best.length > n + 1) best.pop();
  }
  const page = best.slice(0, n), last = page[page.length - 1];
  return { items: page.map((x) => x.item), next: best.length > n && last ? encodeCursor(Object.assign({ s: last.s, id: last.id }, extra)) : '' };
}

// ---- the index ---------------------------------------------------------------------------------
// thumbOf(listing document) -> the address of its first photo ('' if none). Given from outside,
// because how photos are stored on a listing is index.js's business.
function makeCatalog({ thumbOf = () => '' } = {}) {
  const byId = new Map();

  // What is kept of one listing, and what a phone is sent for its grid.
  function summaryOf(id, p) {
    const title = clip(p.title, 140), sellerName = clip(p.sellerName, 80), category = clip(p.category, 60);
    const photo = String(thumbOf(p) || '');
    return {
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
    const item = summaryOf(id, p);
    // page: the Page whose standing this listing depends on - by the very test checkout applies to the
    // listing's document ("isPageShop && pageId", whatever their types), '' for a listing that is not a Page's.
    byId.set(id, { item, page: p.isPageShop && p.pageId ? String(p.pageId) : '', cat: key(item.category), titleWords: words(item.title), moreWords: words(item.sellerName + ' ' + item.category + ' ' + clip(p.description, 400)) });
  }
  const remove = (id) => byId.delete(id);
  const clear = () => byId.clear();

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
    forget() { off.sellers.clear(); off.pages.clear(); touched.sellers.clear(); touched.pages.clear(); },
    of: (kind, id) => (off[kind] ? off[kind].get(id) : undefined),
  };

  // Shown to buyers at all. blocked: the people THIS person has blocked or is blocked by.
  function open(e, blocked) {
    const it = e.item;
    if (!it.isActive || !okId(it.sellerId) || off.sellers.get(it.sellerId) !== false) return false;
    if (e.page !== '' && (!okId(e.page) || off.pages.get(e.page) !== false)) return false;
    return !(blocked && blocked.has(it.sellerId));
  }
  const shopKind = (f) => (f.shop === 'personal' || f.shop === 'pages' ? f.shop : '');
  const wanted = (e, cat, kind) => (!cat || e.cat === cat) && (kind !== 'personal' || !e.item.isPageShop) && (kind !== 'pages' || e.item.isPageShop);
  const quality = (it) => Math.min(it.rating, 5) * 4 + Math.min(Math.log2(1 + it.soldCount) * 4, 20);
  const recency = (it, now) => 20 * Math.exp(-Math.max(0, (now - it.createdAt) / 86400000) / 14);
  const SOLD_OUT = -1000;   // nothing left to sell: after everything that has
  const round = (x) => Math.round(x * 1000) / 1000;

  // BROWSE: the marketplace's own order for one person.
  //   interests { cats: {key: 0..}, sellers: {key: 0..} }  what this person looks at (may be empty)
  //   filter    { category, shop: 'personal' | 'pages' }
  //   viewer    their own listings are not hidden, they just come later
  // Score = how close to their interests + how well it sells and is rated + how new + a small
  // nudge fixed by `seed`. A seller's 2nd, 3rd ... listing is put a little lower each time, so one
  // shop with fifty listings does not fill the first screens.
  function browse({ now, seed = '', interests = {}, filter = {}, blocked, viewer = '', cursor = null, limit } = {}) {
    const cat = key(filter.category), kind = shopKind(filter), f = mark('b|' + cat + '|' + kind + '|' + viewer);
    const c = decodeCursor(cursor, 'b', f);
    if (c === false) return { error: 'bad cursor' };
    const at = c ? c.t : now, sd = c ? (c.seed || '') : String(seed), cats = interests.cats || {}, sellers = interests.sellers || {};
    const perSeller = new Map(), scored = [];
    for (const e of byId.values()) {
      if (!open(e, blocked) || !wanted(e, cat, kind)) continue;
      const it = e.item;
      const base = Math.min(num(cats[e.cat]), 80) + Math.min(num(sellers[key(it.sellerId)]), 100) * 0.3 + quality(it) + recency(it, at)
        + hash01(sd + '|' + it.id) * 6 - (it.sellerId === viewer ? 25 : 0) + (it.stock > 0 ? 0 : SOLD_OUT);
      const row = { id: it.id, s: base, item: it };
      scored.push(row);
      if (!perSeller.has(it.sellerId)) perSeller.set(it.sellerId, []);
      perSeller.get(it.sellerId).push(row);
    }
    // (12 points a step is about what separates a well-rated, well-selling listing from a new one with
    // no sales yet; it stops after ten steps so that nothing in stock ever falls below what is sold out.)
    for (const rows of perSeller.values()) rows.sort(inOrder).forEach((row, i) => { row.s = round(row.s - Math.min(i, 10) * 12); });
    return cutPage(scored, c, limit, { k: 'b', f, t: at, seed: sd });
  }

  // SEARCH: every word asked for must be found - in the title, or in the seller's name, the
  // category or the description - as a whole word or as the beginning of one ("sams" finds
  // "Samsung"). A word found in the title counts for more than one found elsewhere, a whole word
  // for more than a beginning. No spelling correction.
  function search({ q, now, filter = {}, blocked, cursor = null, limit } = {}) {
    const asked = [...new Set(words(q, 8))];
    if (!asked.length) return { items: [], next: '', words: [] };
    const cat = key(filter.category), kind = shopKind(filter), f = mark('s|' + asked.join(' ') + '|' + cat + '|' + kind);
    const c = decodeCursor(cursor, 's', f);
    if (c === false) return { error: 'bad cursor' };
    const at = c ? c.t : now, scored = [];
    const best = (list, w, whole, start) => { let s = 0; for (const x of list) { if (x === w) return whole; if (x.startsWith(w)) s = start; } return s; };
    for (const e of byId.values()) {
      if (!open(e, blocked) || !wanted(e, cat, kind)) continue;
      let text = 0, all = true;
      for (const w of asked) {
        const s = Math.max(best(e.titleWords, w, 3, 2), best(e.moreWords, w, 1.5, 1));
        if (!s) { all = false; break; }
        text += s;
      }
      if (!all) continue;
      const it = e.item;
      scored.push({ id: it.id, s: round(text * 10 + quality(it) + recency(it, at) * 0.5 + (it.stock > 0 ? 0 : SOLD_OUT)), item: it });
    }
    return Object.assign(cutPage(scored, c, limit, { k: 's', f, t: at }), { words: asked });
  }

  // ONE SHOP, newest first: a person's own listings (sellerId - not those of a Page they own) or a
  // Page's (pageId).
  const ofShop = (it, sellerId, pageId) => (pageId ? it.pageId === pageId : (it.sellerId === sellerId && !it.isPageShop));
  function oneShop(kind, everything, { sellerId = '', pageId = '', blocked, cursor = null, limit } = {}) {
    const f = mark(kind + '|' + (pageId ? 'page:' + pageId : 'seller:' + sellerId));
    const c = decodeCursor(cursor, kind, f);
    if (c === false) return { error: 'bad cursor' };
    const rows = [];
    for (const e of byId.values()) {
      if (!ofShop(e.item, sellerId, pageId) || (!everything && !open(e, blocked))) continue;
      rows.push({ id: e.item.id, s: e.item.createdAt, item: e.item });
    }
    return Object.assign(cutPage(rows, c, limit, { k: kind, f }), { total: rows.length });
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
    return [...by.values()].map((g) => ({ name: [...g.names].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0], count: g.count }))
      .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
  }

  // SIMILAR to one listing: the same category, the nearer in price the better, then how well it
  // is rated and sells; the same shop's count for a little more. In stock only.
  function similar(id, { blocked, limit = 12 } = {}) {
    const me = byId.get(id);
    if (!me) return [];
    const out = [];
    for (const e of byId.values()) {
      const it = e.item;
      if (it.id === id || e.cat !== me.cat || it.stock <= 0 || !open(e, blocked)) continue;
      const ratio = me.item.priceNgn > 0 && it.priceNgn > 0 ? Math.max(it.priceNgn, me.item.priceNgn) / Math.min(it.priceNgn, me.item.priceNgn) : 3;
      out.push({ id: it.id, s: round(30 - Math.min(ratio, 6) * 5 + Math.min(it.rating, 5) * 3 + Math.min(Math.log2(1 + it.soldCount) * 3, 12) + (it.sellerId === me.item.sellerId ? 6 : 0)), item: it });
    }
    return out.sort(inOrder).slice(0, Math.max(1, Math.min(PAGE_MOST, Math.floor(num(limit, 12)) || 12))).map((x) => x.item);
  }

  // get(): the summary whatever its seller's standing - for the server's own use, not for a list.
  return { upsert, remove, clear, standing, browse, search, shop, mine, categories, similar, get: (id) => (byId.has(id) ? byId.get(id).item : null), get size() { return byId.size; } };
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
//   - noteStanding(): an admin on THIS server has just banned or restored someone - at once.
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
      later(() => { waiters = waiters.filter((w) => w !== done); done(false); }, ms);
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
  return { state, start, stop, usable, whenReady, noteStanding: (kind, id, restricted) => catalog.standing.set(kind, id, restricted) };
}

module.exports = { makeCatalog, keepFilled, words, fold, hash01, encodeCursor, decodeCursor, okId, key, OK_ID, PAGE_MOST };
