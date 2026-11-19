'use strict';
// Builds a fresh, real instance of getBanksList()/the /api/admin/banks route, extracted byte-for-byte
// from the CURRENT functions/index.js. Used by test/mocked/admin-banks-list.test.js. Unlike the other
// modules here, getBanksList and the route that calls it are declared far apart in the real file (the
// cache lives with the other small shared helpers near the top; the route lives with the other admin
// routes) -- so this extracts and concatenates them from two separate locations, exactly as the
// original hand-split scratchpad extraction already found necessary.
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractBanksSource() {
  const source = readIndexSource();
  const banksList = extractBetween(source, 'let banksCache = { at: 0, list: [] };', '\n// Order timeline entry', INDEX_JS_PATH);
  const banksRoute = extractBetween(source, "app.get('/api/admin/banks'", "\n\n// A seller blocked from withdrawing", INDEX_JS_PATH);
  return [banksList, banksRoute];
}

function buildBanksModule(paystackImpl) {
  const globals = {
    paystack: paystackImpl,
    adminReadLimit: (req, res, next) => next(),
    adminAuth: (req, res, next) => next(),
  };
  const mod = loadFreshModule(extractBanksSource(), globals, ['getBanksList']);
  return { handler: mod.routeFor('/api/admin/banks'), getBanksList: mod.getBanksList };
}

module.exports = { buildBanksModule, extractBanksSource };
