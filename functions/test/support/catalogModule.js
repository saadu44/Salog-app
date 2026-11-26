'use strict';
// Builds real instances of the parts of functions/index.js that decide which listings people are
// shown: feedCandidates('products') (the pool the ranked feed and "similar items" pick from),
// sellersNotSelling() and pagesNotSelling(), the two routes that use them, and the admin's list of
// listings. Extracted byte-for-byte from the CURRENT index.js.
//
// MOCKED: Firestore is the stand-in in ./mockFirestore.js, with db.realOrder switched on by the
// tests - so that a query with no orderBy() comes back by document id and one with orderBy() by that
// field, as real Firestore returns them. The person's interests (loadProfile) and the settings are
// small fakes; thumbnails are left out.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractCatalogSource() {
  const s = readIndexSource();
  return [
    extractLine(s, 'const nowMs = () => Date.now();', INDEX_JS_PATH),
    extractLine(s, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH),
    extractLine(s, 'const okId = (s) =>', INDEX_JS_PATH),
    extractLine(s, 'const clip = (v, n) =>', INDEX_JS_PATH),
    extractLine(s, 'const interestKey = (k) =>', INDEX_JS_PATH),
    extractLine(s, 'const feedMeta = {', INDEX_JS_PATH),
    extractBetween(s, 'const videoPoolCache = { at: 0, list: [] };', '\nconst feedCache = {', INDEX_JS_PATH),   // videoPool()
    extractLine(s, 'const feedCache = {', INDEX_JS_PATH),
    extractBetween(s, 'async function feedCandidates(kind) {', '\n// Simple daily counters', INDEX_JS_PATH),   // + PRODUCT_FEED_WINDOW, sellersNotSelling(), pagesNotSelling()
    extractLine(s, 'const parseExclude = (q) =>', INDEX_JS_PATH),
    extractBetween(s, 'function pickDiverse(scored, n, per, keyOf) {', '\n// The price the seller agreed to in chat', INDEX_JS_PATH),
    extractBetween(s, "app.get('/api/feed/products', feedLimit, auth, async (req, res) => {", '\n// ---------------------------------------------------------------\n// MARKETPLACE CATALOG', INDEX_JS_PATH),
    extractBetween(s, "// The admin's list of listings: the NEWEST first", "\napp.post('/api/admin/products/:id/delete'", INDEX_JS_PATH),
  ];
}

// `profile`: what loadProfile() answers for the person asking ({ productCats, authors }).
function buildCatalogModule(db, { profile, settings } = {}) {
  const pass = (req, res, next) => next();
  const mod = loadFreshModule(extractCatalogSource(), {
    db,
    getSettings: async () => Object.assign({ feedCacheSeconds: 0, feedWindowPosts: 300, videoPoolSeconds: 0 }, settings || {}),
    // the posts feed's own scoring is not what these tests look at: nothing is dropped, nothing marked
    feedQuality: () => ({ drop: false, penalty: 0 }), feedCategory: () => '',
    loadProfile: async () => Object.assign({ productCats: {}, authors: {} }, profile || {}),
    countMetric: () => {}, productThumb: () => '',
    feedLimit: pass, auth: pass, adminReadLimit: pass, adminAuth: pass,
  }, ['feedCandidates', 'videoPool', 'authorsBanned', 'sellersNotSelling', 'pagesNotSelling', 'PRODUCT_FEED_WINDOW', 'PRODUCT_CHECK_RETRY_MS', 'ADMIN_PRODUCT_PAGE', 'ADMIN_PRODUCT_SEARCH_DEPTH']);
  return Object.assign(mod, {
    productFeed: mod.routeFor('/api/feed/products'),
    similar: mod.routeFor('/api/products/:id/similar'),
    adminProducts: mod.routeFor('/api/admin/products'),
  });
}

module.exports = { buildCatalogModule, extractCatalogSource };
