'use strict';
// Builds a real instance of the LISTING WRITES part of functions/index.js (POST /api/products/save
// and what it uses), extracted byte-for-byte from the CURRENT index.js. MOCKED: Firestore is the
// stand-in in ./mockFirestore.js; our file storage is a fake address (r2Config).
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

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
    extractBetween(s, '// LISTING WRITES: a listing is created or changed through the server', '\n// ---------------------------------------------------------------\n// CUSTOMER SUPPORT', INDEX_JS_PATH),
  ];
}
const pass = (req, res, next) => next();
function buildListingsModule(db, { storage = STORAGE } = {}) {
  const mod = loadFreshModule(extractListingsSource(), {
    db, r2Config: () => storage, strictLimit: pass, blockDuringMaintenance: pass, auth: pass,
  }, ['listingFromBody', 'LISTINGS_PER_DAY']);
  return Object.assign(mod, { save: mod.routeFor('/api/products/save') });
}
module.exports = { buildListingsModule, STORAGE };
