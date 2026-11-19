'use strict';
// Minimal Express req/res stand-ins, and a loader that turns a blob of extracted source text into a
// real, requireable Node module: it sets the given names on `global` (so the extracted code's free
// variables -- db, paystack, getSettings, middleware, ...) resolve exactly as they do inside the real
// functions/index.js, writes the text to a brand-new temp file, and requires THAT. A fresh filename on
// every call means a fresh module scope every time -- no shared in-process state survives between
// calls except whatever the test explicitly passes back in (typically the same mock `db`), which is
// exactly what a real server restart would also do: lose every in-memory variable, keep only what was
// already durably written to Firestore. That is what makes this harness able to stand in for "the
// server restarted" in test/mocked/payout-idempotency.test.js without anything special -- just calling
// buildPayoutModule() again.
const fs = require('fs');
const os = require('os');
const path = require('path');
const realCrypto = require('crypto');

function makeRes() {
  return { _status: 200, _body: null, status(c) { this._status = c; return this; }, json(b) { this._body = b; return this; } };
}
function makeReq(uid, body, extra) {
  return Object.assign({ uid, claims: { auth_time: Math.floor(Date.now() / 1000) }, body, ip: '127.0.0.1', query: {} }, extra);
}

// `sourceBlocks` is an array of extracted-source strings, concatenated in order. `globals` is an object
// of names to set on `global` before the module is loaded (db, paystack, getSettings, FieldValue, ...).
// `extraExports` is a list of free-variable NAMES (functions/consts already defined inside
// `sourceBlocks`) to re-export from the loaded module, in addition to whatever app.get/app.post
// registered -- used when a test needs to call an internal function directly (e.g. onTransferDone, to
// simulate a webhook delivery separately from a client request).
//
// Routes register themselves into `routes` below via plain closure over this call's `app` mock, the
// same way the real Express `app` object would -- so nothing needs to flow back out through
// module.exports except the extra internal functions a test explicitly asked for.
function loadFreshModule(sourceBlocks, globals, extraExports) {
  const routes = {};
  const app = {
    get: (p, ...rest) => { routes[p] = rest[rest.length - 1]; },
    post: (p, ...rest) => { routes[p] = rest[rest.length - 1]; },
  };
  global.app = app;
  // globalThis.crypto is a non-writable Web Crypto getter in modern Node -- a plain assignment throws
  // (strict mode) or silently no-ops, so this has to go through defineProperty instead.
  Object.defineProperty(global, 'crypto', { value: realCrypto, configurable: true, writable: true });
  for (const [k, v] of Object.entries(globals || {})) global[k] = v;

  const exportLine = extraExports && extraExports.length ? `\nmodule.exports = { ${extraExports.join(', ')} };\n` : '';
  const harness = sourceBlocks.join('\n') + exportLine;
  const tmpFile = path.join(os.tmpdir(), `salog-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(tmpFile, harness);
  const mod = require(tmpFile);   // executes every app.get/app.post call now, populating `routes` above
  return { routeFor: (p) => routes[p], routes, ...(mod || {}) };
}

module.exports = { makeRes, makeReq, loadFreshModule };
