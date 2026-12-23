'use strict';
// Builds real instances of the two routes that open a payment - POST /api/orders/initialize (one
// item) and POST /api/orders/cart-initialize (a cart) - together with the REAL settings code they
// price by: cleanSettings(), getSettings() and the one-time fee carry-over, reading and writing
// app_settings/fees in the in-memory Firestore stand-in. Also the admin's own settings routes
// (GET/POST /api/admin/settings) and the public GET /api/config the app reads its fees from.
// Extracted byte-for-byte from the CURRENT functions/index.js - never a hand-copied reimplementation.
//
// This is what lets a test say "the admin saved 2.5% + 50 naira, so this checkout must be charged
// exactly that" - or "nothing is saved, so no payment may be opened at all" - against the code that
// really decides it.
//
// MOCKED: Firestore is the stand-in in ./mockFirestore.js; Paystack and GIG Logistics are recorders
// that never contact anything - see test/integration/README.md for what that means.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');
const { extractSettingsBlock } = require('./settingsSource');

function extractCheckoutSource() {
  const s = readIndexSource();
  return [
    extractLine(s, 'const nowMs = () => Date.now();', INDEX_JS_PATH),
    extractLine(s, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH),
    extractLine(s, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH),
    extractLine(s, "const okId = (s) => typeof s === 'string' &&", INDEX_JS_PATH),
    extractLine(s, 'const pageRole = ', INDEX_JS_PATH),
    extractLine(s, 'const pageTeamRef = ', INDEX_JS_PATH),
    // DEFAULT_SETTINGS ... getSettings(): the real thing, carry-over included.
    extractSettingsBlock(s),
    // isBlockedPair()
    extractBetween(s, 'async function isBlockedPair', '\n// Batch version of isBlockedPair', INDEX_JS_PATH),
    // findAcceptedOffer() - a price agreed in chat
    extractBetween(s, 'async function findAcceptedOffer', '\n// ---------------------------------------------------------------\n// 2. INITIALIZE CHECKOUT', INDEX_JS_PATH),
    // NG_STATES, parseDeliveryZones(), quoteGiglDelivery(), the variant/stock helpers, and both
    // checkout routes, up to (not including) checkout-status.
    extractBetween(s, 'const NG_STATES = [', "\napp.get('/api/orders/checkout-status'", INDEX_JS_PATH),
    // GET + POST /api/admin/settings
    extractBetween(s, "app.get('/api/admin/settings'", '\n// Paystack PUBLIC key only', INDEX_JS_PATH),
    // GET /api/config
    extractBetween(s, "app.get('/api/config'", '\n// VIDEO UPLOAD (Cloudflare R2)', INDEX_JS_PATH),
  ];
}

// Every call to the Paystack stand-in is kept in `paystackCalls`. A payment "initialises" fine unless
// the test passes its own paystackImpl.
function buildCheckoutModule(db, { paystackImpl, giglQuote } = {}) {
  const paystackCalls = [];
  const paystack = async (method, urlPath, body) => {
    paystackCalls.push({ method, urlPath, body });
    if (paystackImpl) return paystackImpl(method, urlPath, body);
    return { ok: true, json: { data: { access_code: 'ACCESS_test', authorization_url: 'https://checkout.example/x' } } };
  };
  const pass = (req, res, next) => next();
  const globals = {
    db, paystack,
    FieldValue: { increment: (n) => ({ __increment: n }), delete: () => ({ __delete: true }) },
    // GIG Logistics: only its price quote is ever reached from these routes.
    gigl: { giglQuoteDeliveryPrice: async (q) => (giglQuote ? giglQuote(q) : { ok: true, priceNgn: 1500, vehicleType: 1, pickUpOptions: 0 }) },
    firstMediaUrl: () => '',
    getPaystackKeys: async () => ({ publicKey: 'pk_test_x', secretKey: 'sk_test_x' }),
    r2Config: () => null,
    strictLimit: pass, blockDuringMaintenance: pass, auth: pass, adminReadLimit: pass, adminLimit: pass, adminAuth: pass, adminAudit: pass,
  };
  const mod = loadFreshModule(extractCheckoutSource(), globals, ['getSettings', 'cleanSettings', 'carryOverFeesOnce', 'ADMIN_ONLY_SETTINGS', 'DEFAULT_SETTINGS', 'settingsNotSet']);
  return Object.assign({
    paystackCalls,
    initialize: mod.routeFor('/api/orders/initialize'),
    cartInitialize: mod.routeFor('/api/orders/cart-initialize'),
    adminGetSettings: mod.routeFor('/api/admin/settings', 'GET'),
    adminSaveSettings: mod.routeFor('/api/admin/settings', 'POST'),
    config: mod.routeFor('/api/config'),
  }, mod);
}

module.exports = { buildCheckoutModule, extractCheckoutSource };
