'use strict';
// The catalog index: one copy, kept by the server, of what every listing needs in order to be
// browsed, ranked and searched - instead of each phone holding its own copy of the newest few hundred
// listings and doing all of that itself. See design/marketplace-catalog.md.
//
// This file knows nothing about Firestore, Express or the clock: it is given listings (upsert /
// remove), the time and the person's interests, and answers with ordered pages. Firestore stays the
// source of truth; whatever is held here can be thrown away and built again from it.
//
// Pages are cut with a CURSOR, never an offset: the cursor names the last listing the person was
// shown (its place in the order, and its id), and the next page is what comes after it - so a listing
// added or removed in between cannot shift everything after it by one, showing one listing twice and
// another not at all. (One thing can still move while a person scrolls: when a shop adds or removes a
// listing, that same shop's other listings are spaced out afresh - see browse() - so one of them may
// turn up a second time, or wait for the next visit. The phone keeps one copy of a listing per id.)

// ---- words -----------------------------------------------------------------------------------
// "Samsung Galaxy-A14 (8GB)" -> samsung, galaxy, a14, 8gb. Letter case and accents do not matter.
const fold = (s) => String(s == null ? '' : s).normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase();
const words = (s, most = 60) => (fold(s).match(/[\p{L}\p{N}]+/gu) || []).slice(0, most).map((w) => w.slice(0, 40));
const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d; };
// the same key the rest of the server files a person's interests under (interestKey in index.js)
const key = (k) => String(k || '').toLowerCase().replace(/^#/, '').replace(/[./\\*[\]~`]/g, '').trim().slice(0, 40);
// A number from 0 (included) to 1 (not included) that depends only on the text: the same listing gets
// the same small nudge for as long as a person keeps the same `seed`, so the order holds still while
// they scroll - and is a different order the next time they open the marketplace.
function hash01(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0) / 4294967296;
}

// ---- cursors ---------------------------------------------------------------------------------
const PAGE_MOST = 30;
function encodeCursor(o) { return Buffer.from(JSON.stringify(o)).toString('base64url'); }
// null: there is none (the first page). false: one was sent and it is not a cursor of ours.
function decodeCursor(text, kind) {
  if (text == null || text === '') return null;
  try {
    const o = JSON.parse(Buffer.from(String(text), 'base64url').toString('utf8'));
    if (!o || typeof o !== 'object' || o.k !== kind || typeof o.id !== 'string' || !Number.isFinite(o.s)) return false;
    if (o.t !== undefined && !Number.isFinite(o.t)) return false;
    if (o.seed !== undefined && typeof o.seed !== 'string') return false;
    return o;
  } catch (_) { return false; }
}
// The order every list here is in: best first, and for equal scores by id - so that it is one fixed
// order, which a cursor needs.
const inOrder = (a, b) => (b.s - a.s) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const after = (c) => (x) => x.s < c.s || (x.s === c.s && x.id > c.id);
// One page out of an ordered list: the items, and the cursor for the page after it ('' = that was the last).
function cutPage(ordered, cursor, limit, extra) {
  const from = cursor ? ordered.filter(after(cursor)) : ordered;
  const n = Math.max(1, Math.min(PAGE_MOST, Math.floor(num(limit, PAGE_MOST)) || PAGE_MOST));
  const page = from.slice(0, n), last = page[page.length - 1];
  return { items: page.map((x) => x.item), next: from.length > n && last ? encodeCursor(Object.assign({ s: last.s, id: last.id }, extra)) : '' };
}

// ---- the index -------------------------------------------------------------------------------
// thumbOf(listing document) -> the address of its first photo ('' if none). Given from outside,
// because how photos are stored on a listing is index.js's business.
function makeCatalog({ thumbOf = () => '' } = {}) {
  const byId = new Map();

  // What is kept of one listing, and what a phone is sent for its grid.
  function summaryOf(id, p) {
    const title = clip(p.title, 140), sellerName = clip(p.sellerName, 80), category = clip(p.category, 60);
    return {
      id, title, category, priceNgn: num(p.priceNgn), stock: p.stock == null ? 1 : Math.max(0, Math.floor(num(p.stock))),
      isActive: p.isActive !== false, sellerId: String(p.sellerId || ''), sellerName,
      isPageShop: p.isPageShop === true, pageId: p.pageId ? String(p.pageId) : '',
      rating: Math.min(5, Math.max(0, num(p.rating))), reviewsCount: Math.max(0, Math.floor(num(p.reviewsCount))), soldCount: Math.max(0, Math.floor(num(p.soldCount))),
      createdAt: num(p.createdAt), thumb: String(thumbOf(p) || ''), shipViaGigLogistics: p.shipViaGigLogistics === true,
      deliveryFeeNgn: num(p.deliveryFeeNgn), hasVideo: typeof p.videoUrl === 'string' && p.videoUrl !== '',
    };
  }
  function upsert(id, p) {
    if (typeof id !== 'string' || !id || !p || typeof p !== 'object') return;
    const item = summaryOf(id, p);
    byId.set(id, { item, cat: key(item.category), titleWords: words(item.title), moreWords: words(item.sellerName + ' ' + item.category + ' ' + clip(p.description, 400)) });
  }
  const remove = (id) => byId.delete(id);
  const clear = () => byId.clear();

  // Who is shown at all. hidden: sellers nobody is shown (banned, selling switched off) together
  // with the ones this person has blocked or is blocked by.
  const shown = (e, hidden) => e.item.isActive && e.item.sellerId !== '' && !(hidden && hidden.has(e.item.sellerId));
  const wanted = (e, f) => (!f.category || e.cat === key(f.category))
    && (f.shop !== 'personal' || !e.item.isPageShop) && (f.shop !== 'pages' || e.item.isPageShop);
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
  function browse({ now, seed = '', interests = {}, filter = {}, hidden, viewer = '', cursor = null, limit } = {}) {
    const c = decodeCursor(cursor, 'b');
    if (c === false) return { error: 'bad cursor' };
    const at = c ? c.t : now, sd = c ? (c.seed || '') : String(seed), cats = interests.cats || {}, sellers = interests.sellers || {};
    const perSeller = new Map(), scored = [];
    for (const e of byId.values()) {
      if (!shown(e, hidden) || !wanted(e, filter)) continue;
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
    return cutPage(scored.sort(inOrder), c, limit, { k: 'b', t: at, seed: sd });
  }

  // SEARCH: every word asked for must be found - in the title, or in the seller's name, the
  // category or the description - as a whole word or as the beginning of one ("sams" finds
  // "Samsung"). A word found in the title counts for more than one found elsewhere, a whole word
  // for more than a beginning. No spelling correction.
  function search({ q, now, filter = {}, hidden, cursor = null, limit } = {}) {
    const c = decodeCursor(cursor, 's');
    if (c === false) return { error: 'bad cursor' };
    const asked = [...new Set(words(q, 8))];
    if (!asked.length) return { items: [], next: '', words: [] };
    const at = c ? c.t : now, scored = [];
    const best = (list, w, whole, start) => { let s = 0; for (const x of list) { if (x === w) return whole; if (x.startsWith(w)) s = start; } return s; };
    for (const e of byId.values()) {
      if (!shown(e, hidden) || !wanted(e, filter)) continue;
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
    return Object.assign(cutPage(scored.sort(inOrder), c, limit, { k: 's', t: at }), { words: asked });
  }

  // ONE SHOP: a person's own listings (sellerId, not a Page's) or a Page's (pageId), newest first.
  // everything: paused and sold-out ones too - for the people who run the shop.
  function shop({ sellerId = '', pageId = '', everything = false, hidden, cursor = null, limit } = {}) {
    const c = decodeCursor(cursor, 'p');
    if (c === false) return { error: 'bad cursor' };
    const rows = [];
    for (const e of byId.values()) {
      const it = e.item;
      if (pageId ? it.pageId !== pageId : (it.sellerId !== sellerId || it.isPageShop)) continue;
      if (!everything && !shown(e, hidden)) continue;
      rows.push({ id: it.id, s: it.createdAt, item: it });
    }
    return Object.assign(cutPage(rows.sort(inOrder), c, limit, { k: 'p' }), { total: rows.length });
  }

  // The categories that have something to show, the fullest first, each under the spelling most
  // of its listings use.
  function categories({ hidden } = {}) {
    const by = new Map();
    for (const e of byId.values()) {
      if (!shown(e, hidden) || !e.cat) continue;
      if (!by.has(e.cat)) by.set(e.cat, { count: 0, names: new Map() });
      const g = by.get(e.cat); g.count++; g.names.set(e.item.category, (g.names.get(e.item.category) || 0) + 1);
    }
    return [...by.values()].map((g) => ({ name: [...g.names].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0][0], count: g.count }))
      .sort((a, b) => b.count - a.count || (a.name < b.name ? -1 : 1));
  }

  // SIMILAR to one listing: the same category, the nearer in price the better, then how well it
  // is rated and sells; the same shop's count for a little more. In stock only.
  function similar(id, { hidden, limit = 12 } = {}) {
    const me = byId.get(id);
    if (!me) return [];
    const out = [];
    for (const e of byId.values()) {
      const it = e.item;
      if (it.id === id || e.cat !== me.cat || it.stock <= 0 || !shown(e, hidden)) continue;
      const ratio = me.item.priceNgn > 0 && it.priceNgn > 0 ? Math.max(it.priceNgn, me.item.priceNgn) / Math.min(it.priceNgn, me.item.priceNgn) : 3;
      out.push({ id: it.id, s: round(30 - Math.min(ratio, 6) * 5 + Math.min(it.rating, 5) * 3 + Math.min(Math.log2(1 + it.soldCount) * 3, 12) + (it.sellerId === me.item.sellerId ? 6 : 0)), item: it });
    }
    return out.sort(inOrder).slice(0, Math.max(1, Math.min(PAGE_MOST, limit))).map((x) => x.item);
  }

  return { upsert, remove, clear, browse, search, shop, categories, similar, get: (id) => (byId.has(id) ? byId.get(id).item : null), get size() { return byId.size; } };
}

// ---- keeping the index filled ------------------------------------------------------------------
// One live query, held by the server, in place of one per phone. `listen(onSnapshot, onError)` starts
// it (in index.js: products, newest first, onSnapshot) - it is handed in so that this can be tested
// with no Firestore.
//   - The first snapshot after (re)attaching holds every listing: the index is emptied and filled from
//     it in one go, so a listing deleted while nobody was listening does not linger.
//   - Every later snapshot holds only what changed.
//   - When the query fails it is closed for good by Firestore; it is attached again after a wait that
//     grows (5 s, 15 s, then every minute). Meanwhile the index keeps answering with what it has.
// `ready` settles (true) on the first snapshot ever; `state` is for the admin and the logs.
function keepFilled(catalog, listen, { retryMs = [5000, 15000, 60000], wait = setTimeout, log = console, now = Date.now } = {}) {
  const state = { ready: false, attaches: 0, failures: 0, lastError: '', filledAt: 0, changedAt: 0 };
  let settle; const ready = new Promise((resolve) => { settle = resolve; });
  const attach = () => {
    let first = true;
    state.attaches++;
    try {
      listen((snap) => {
        if (first) {
          first = false;
          catalog.clear();
          for (const d of snap.docs) catalog.upsert(d.id, d.data());
          state.ready = true; state.failures = 0; state.filledAt = state.changedAt = now();
          settle(true);
          return;
        }
        for (const ch of snap.docChanges()) { if (ch.type === 'removed') catalog.remove(ch.doc.id); else catalog.upsert(ch.doc.id, ch.doc.data()); }
        state.changedAt = now();
      }, failed);
    } catch (e) { failed(e); }
  };
  let waiting = false;
  function failed(err) {
    if (waiting) return;   // one way or another this attachment is over; only one new one is started
    state.lastError = String((err && err.message) || err);
    log.error('catalog: the live query stopped -', state.lastError);
    waiting = true;
    wait(() => { waiting = false; attach(); }, retryMs[Math.min(state.failures++, retryMs.length - 1)]);
  }
  attach();
  return { ready, state };
}

module.exports = { makeCatalog, keepFilled, words, fold, hash01, encodeCursor, decodeCursor, PAGE_MOST };
