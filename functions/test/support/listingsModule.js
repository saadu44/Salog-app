'use strict';
// Builds a real instance of the LISTING WRITES part of functions/index.js (POST /api/products/save
// and what it uses - delete, wish-lists), extracted byte-for-byte from the CURRENT index.js. MOCKED: Firestore is the
// stand-in in ./mockFirestore.js; our file storage is a fake address (r2Config).
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');
const { extractInterestSource, interestGlobals } = require('./interestModule');

const STORAGE = { publicUrl: 'https://media.salog.test' };
function extractListingsSource() {
  const s = readIndexSource();
  return [
    extractLine(s, 'const nowMs = () => Date.now();', INDEX_JS_PATH),
    extractLine(s, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH),
    extractLine(s, 'const okId = (s) =>', INDEX_JS_PATH),
    extractLine(s, 'const clip = (v, n) =>', INDEX_JS_PATH),
    extractLine(s, 'const dayKey = (t = nowMs()) =>', INDEX_JS_PATH),
    extractLine(s, 'const pageRole = (pg, team, uid) =>', INDEX_JS_PATH),
    extractLine(s, 'const pageTeamRef = (pageId) =>', INDEX_JS_PATH),
    extractBetween(s, 'function parseVariants(raw) {', '\n// How many are available for ONE chosen variant line', INDEX_JS_PATH),
    extractLine(s, 'function unescapeJsonSlashes(raw) {', INDEX_JS_PATH),
    extractLine(s, 'const MEDIA_URL_RE = ', INDEX_JS_PATH),
    extractLine(s, 'function allMediaUrls(raw) {', INDEX_JS_PATH),
    extractLine(s, 'const listingOffSale = (p) =>', INDEX_JS_PATH),
    extractLine(s, 'let listingBackInStock = ', INDEX_JS_PATH),
    extractBetween(s, '// LISTING WRITES: a listing is created or changed through the server', '\n// ---------------------------------------------------------------\n// CUSTOMER SUPPORT', INDEX_JS_PATH),
    extractBetween(s, '// Listings waiting for the admin (a new seller', '\n// How the marketplace index is doing', INDEX_JS_PATH),
    // "the 100 waiting longest": the listings waiting for the admin are asked for in order
    extractBetween(s, 'async function listInOrder(col, field, value, by, dir, limit, unordered) {', '\n// The same for a Page: its newest posts', INDEX_JS_PATH),
    // reads a whole query a page at a time (a seller's listings, for /api/products/restamp-seller)
    extractBetween(s, 'async function allDocs(q, max = 1000) {', '\n\n// POST /api/orders/:id/ship', INDEX_JS_PATH),
  ].concat(extractInterestSource(),   // the REAL applySignals: saving a listing and "not for me" teach the profile
    // (the one line of glue: what the marketplace index would know of a listing - here, the test's `facts`)
    ['productFacts = (id) => (TEST_FACTS[id] || null);']);
}
const pass = (req, res, next) => next();
const FieldValue = { increment: (n) => ({ __increment: n }), delete: () => ({ __delete: true }) };
function buildListingsModule(db, { storage = STORAGE, facts = {} } = {}) {
  const told = [], removed = [];
  const mod = loadFreshModule(extractListingsSource(), {
    ...interestGlobals, FieldValue, countMetric: () => {}, TEST_FACTS: facts,
    db, r2Config: () => storage, strictLimit: pass, blockDuringMaintenance: pass, auth: pass, feedLimit: pass,
    adminReadLimit: pass, adminLimit: pass, adminAuth: pass, adminAudit: pass, productThumb: () => '',
    notifyUser: async (uid, msg) => { told.push([uid, msg]); },
    presign: (cfg, o) => `presigned:${o.method}:${o.key}`,
    fetch: async (url, o) => { removed.push(url); return { ok: true, status: 204 }; },
  }, ['listingFromBody', 'LISTINGS_PER_DAY', 'LISTINGS_REVIEWED_FIRST', 'MARKET_CATEGORIES', 'applySignals', 'noteBoughtTogether', 'boughtTogetherWith']);
  return Object.assign(mod, { told, removed, save: mod.routeFor('/api/products/save'), del: mod.routeFor('/api/products/:id/delete'),
    restamp: mod.routeFor('/api/products/restamp-seller'),
    notForMe: mod.routeFor('/api/market/not-interested'),
    wish: mod.routeFor('/api/wishlist', 'POST'), wishes: mod.routeFor('/api/wishlist', 'GET'),
    pending: mod.routeFor('/api/admin/products/pending'), review: mod.routeFor('/api/admin/products/:id/review') });
}
module.exports = { buildListingsModule, STORAGE };
