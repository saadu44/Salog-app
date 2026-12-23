'use strict';
// Builds real instances of three small pieces of functions/index.js that had no test of their own:
//   - the Paystack webhook route itself (signature check and which handler each event goes to);
//   - onPaystackDispute(), which writes down a chargeback Paystack tells us about;
//   - recoverAbandonedShipping(), which un-sticks an order left in the status SHIPPING.
// Extracted byte-for-byte from the CURRENT file - never a hand-copied reimplementation. The handlers
// the route hands events to (onChargeSuccess, onTransferDone, onRefund) are recorders here: they have
// suites of their own, and what is tested in this one is which of them is reached, and when none is.
//
// MOCKED: Firestore is the stand-in in ./mockFirestore.js - see test/integration/README.md.
const realCrypto = require('crypto');
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractWebhookRouteSource() {
  const s = readIndexSource();
  return [
    extractLine(s, 'const nowMs = () => Date.now();', INDEX_JS_PATH),
    extractLine(s, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH),
    // timelineEntry() (and walletLedgerEntry(), right after it - unused here, harmless).
    extractBetween(s, 'function timelineEntry', '\n// PUSH NOTIFICATIONS', INDEX_JS_PATH),
    // The webhook route and onPaystackDispute(), up to the refund wording that follows them.
    extractBetween(s, "app.post('/api/paystack/webhook'", '\n// Human-readable reason a checkout was refunded', INDEX_JS_PATH),
    // SHIPPING_ABANDONED_MS and recoverAbandonedShipping().
    extractBetween(s, 'const SHIPPING_ABANDONED_MS', '\nlet sweeping = false', INDEX_JS_PATH),
  ];
}

// secretKey: what getPaystackKeys() says the server's Paystack secret key is ('' = not set).
function buildWebhookRouteModule(db, { secretKey = 'sk_test_secret', storeTakes = () => false } = {}) {
  const handled = [], notifications = [];
  const globals = {
    db,
    express: { raw: () => (req, res, next) => next() },
    getPaystackKeys: async () => ({ secretKey, publicKey: 'pk_test_x' }),
    // the company's own shop (functions/store.js) is offered each payment and refund first, and takes
    // only its own ("STO-..."); here it takes whatever `storeTakes` says, and nothing by default
    storeHooks: { paid: async (data) => { if (storeTakes(data)) { handled.push({ handler: 'store.paid', data }); return true; } return false; },
      refund: async (data) => { if (storeTakes(data)) { handled.push({ handler: 'store.refund', data }); return true; } return false; },
      dispute: async (eventName, data) => { if (storeTakes(data)) { handled.push({ handler: 'store.dispute', eventName, data }); return true; } return false; } },
    onChargeSuccess: async (data) => { handled.push({ handler: 'onChargeSuccess', data }); },
    onTransferDone: async (data, success, eventName) => { handled.push({ handler: 'onTransferDone', data, success, eventName }); },
    onRefund: async (data, success) => { handled.push({ handler: 'onRefund', data, success }); },
    FieldValue: { delete: () => ({ __delete: true }) },
    notifyUser: (uid, payload) => { notifications.push({ uid, payload }); },
  };
  const mod = loadFreshModule(extractWebhookRouteSource(), globals, ['onPaystackDispute', 'recoverAbandonedShipping', 'SHIPPING_ABANDONED_MS']);
  // Delivers one event the way Paystack does: the raw JSON body plus an HMAC-SHA512 of it. signWith is
  // the key the SENDER signs with - Paystack uses the real secret key; a forger has to guess.
  const deliver = async (event, signWith) => {
    const body = Buffer.from(JSON.stringify(event), 'utf8');
    const signature = realCrypto.createHmac('sha512', signWith).update(body).digest('hex');
    const res = { _status: 0, sendStatus(c) { this._status = c; return this; } };
    await mod.routeFor('/api/paystack/webhook')({ body, get: (h) => (h === 'x-paystack-signature' ? signature : '') }, res);
    return res._status;
  };
  return Object.assign({ handled, notifications, deliver }, mod);
}

module.exports = { buildWebhookRouteModule, extractWebhookRouteSource };
