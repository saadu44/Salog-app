'use strict';
// Builds a real instance of the MARKETPLACE CATALOG part of functions/index.js: the index of listings
// kept filled from Firestore, who-may-sell kept current, the routes under /api/market/, the admin's
// GET /api/admin/market, and marketStandingChanged() (called by the admin's ban / unban / selling
// switch). Extracted byte-for-byte from the CURRENT index.js, with the real functions/catalog.js and
// the real per-record look-ups (sellersNotSelling / pagesNotSelling, via ./catalogModule) and block
// checks (blockedAuthorsAgainst).
//
// MOCKED: Firestore is the stand-in in ./mockFirestore.js (realOrder on); its live queries send the
// first snapshot themselves and let a test send the rest (db.liveQueries). One thing is changed in
// the extracted text: how long a request waits for the index (MARKET_WAIT_MS) - 8 seconds in the
// server, 300 ms here, so that the tests of "it never became usable" do not take 8 seconds each.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');
const { buildCatalogModule } = require('./catalogModule');
const { makeCatalog, keepFilled, SAME_WORDS, ALSO_FINDS } = require('../../catalog');
const { extractInterestSource, interestGlobals } = require('./interestModule');

const WAIT_IN_SERVER = 'const MARKET_WAIT_MS = 8000;';
function extractMarketSource() {
  const s = readIndexSource();
  const block = extractBetween(s, '// MARKETPLACE CATALOG: one index of listings', '\n// ---------------------------------------------------------------\n// LISTING WRITES', INDEX_JS_PATH);
  if (!block.includes(WAIT_IN_SERVER)) throw new Error('marketModule: ' + WAIT_IN_SERVER + ' is no longer in index.js - update this module');
  return [
    extractLine(s, 'const nowMs = () => Date.now();', INDEX_JS_PATH),
    extractLine(s, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH),
    extractLine(s, 'const okId = (s) =>', INDEX_JS_PATH),
    extractLine(s, 'const clip = (v, n) =>', INDEX_JS_PATH),
    extractLine(s, 'const dayKey = (t = nowMs()) =>', INDEX_JS_PATH),
    extractLine(s, 'const loadProfile = async (uid) =>', INDEX_JS_PATH),
    extractLine(s, 'const pageRole = (pg, team, uid) =>', INDEX_JS_PATH),
    extractLine(s, 'const pageTeamRef = (pageId) =>', INDEX_JS_PATH),
    extractBetween(s, 'async function blockedAuthorsAgainst(uid, authorIds) {', '\n\n// ---------------------------------------------------------------\n// Negotiated prices', INDEX_JS_PATH),
    // the REAL interest profile: what the order is built from, "bought together", productFacts
    ...extractInterestSource(),
    block.replace(WAIT_IN_SERVER, 'const MARKET_WAIT_MS = 300;'),
    extractBetween(s, '// How the marketplace index is doing (see MARKETPLACE CATALOG)', "\n// The admin's list of listings: the NEWEST first", INDEX_JS_PATH),
    // checkout's own reading of a listing's delivery fees - the index is given it (deliveryZones)
    extractBetween(s, 'function parseDeliveryZones(raw) {', '\n\n// ---- GIG Logistics delivery pricing', INDEX_JS_PATH),
    // a listing's "similar" (the index's answer; its older fallback, feedCandidates, is not reached here)
    extractBetween(s, "app.get('/api/products/:id/similar'", '\n\n// ---------------------------------------------------------------\n// MARKETPLACE CATALOG', INDEX_JS_PATH),
  ];
}

const FieldValue = { increment: (n) => ({ __increment: n }), delete: () => ({ __delete: true }) };
const pass = (req, res, next) => next();

// A fresh server each call (a restart: nothing in memory survives, the database does).
function buildMarketModule(db) {
  const real = buildCatalogModule(db);   // the real per-record look-ups, on the same database
  const metrics = [];
  const mod = loadFreshModule(extractMarketSource(), {
    ...interestGlobals, db, FieldValue, makeCatalog, keepFilled, SAME_WORDS, ALSO_FINDS,
    productThumb: (p) => (p && p.photo) || '',
    sellersNotSelling: real.sellersNotSelling, pagesNotSelling: real.pagesNotSelling,
    countMetric: (m) => metrics.push(m),
    feedLimit: pass, auth: pass, adminReadLimit: pass, adminAuth: pass, adminLimit: pass, adminAudit: pass,
  }, ['marketFeed', 'marketIndex', 'marketStandingChanged', 'CATALOG_MOST', 'CATALOG_FILLS_PER_DAY', 'applySignals', 'noteBoughtTogether', 'searchLinesOf']);
  return Object.assign(mod, {
    metrics,
    browse: mod.routeFor('/api/market/browse'),
    search: mod.routeFor('/api/market/search'),
    searchWords: mod.routeFor('/api/admin/search-words', 'GET'), saveSearchWords: mod.routeFor('/api/admin/search-words', 'POST'),
    categories: mod.routeFor('/api/market/categories'),
    seller: mod.routeFor('/api/market/seller/:id'),
    listing: mod.routeFor('/api/market/listing/:id'),
    similar: mod.routeFor('/api/products/:id/similar'),
    page: mod.routeFor('/api/market/page/:id'),
    mine: mod.routeFor('/api/market/mine'),
    adminMarket: mod.routeFor('/api/admin/market'),
  });
}

module.exports = { buildMarketModule, extractMarketSource };
