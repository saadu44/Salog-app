'use strict';
// Builds a fresh, real instance of the admin "release a blocked bank account" tool's two routes
// (lookup + release), extracted byte-for-byte from the CURRENT functions/index.js. Used by
// test/mocked/admin-payout-release.test.js.
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractAdminPayoutRoutesSource() {
  const source = readIndexSource();
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  const clipSrc = extractLine(source, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH);
  const failSrc = extractLine(source, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH);
  const routes = extractBetween(source, "app.get('/api/admin/payout-destination-owners/lookup'", "\n\napp.get('/api/admin/reports'", INDEX_JS_PATH);
  return [nowMsSrc, clipSrc, failSrc, routes];
}

function buildAdminPayoutRoutesModule(db) {
  const globals = {
    db,
    adminReadLimit: (req, res, next) => next(),
    adminLimit: (req, res, next) => next(),
    adminAuth: (req, res, next) => next(),
    adminAudit: (req, res, next) => next(),
  };
  const mod = loadFreshModule(extractAdminPayoutRoutesSource(), globals);
  return {
    lookupHandler: mod.routeFor('/api/admin/payout-destination-owners/lookup'),
    releaseHandler: mod.routeFor('/api/admin/payout-destination-owners/release'),
  };
}

module.exports = { buildAdminPayoutRoutesModule, extractAdminPayoutRoutesSource };
