'use strict';
// Minimal Express req/res stand-ins, and a loader that turns a blob of extracted source text into a
// real, callable module: it wraps the text in a factory function whose PARAMETERS are the free
// variable names the extracted code needs (db, paystack, getSettings, app, crypto, middleware, ...),
// writes that factory to a brand-new temp file, requires it, and calls it immediately with this call's
// own values.
//
// Using real function parameters rather than `global.X = ...` matters here: node:test can run sibling
// `describe`/`it` blocks concurrently within one process, so a harness that set values on `global`
// would let two tests' setups interleave and clobber each other's `db`/`paystack` mid-flight if they
// ever happened to overlap. (Two tests were separately found failing under this suite - see
// payout-idempotency.test.js's IDEM-4/IDEM-6a comments - but those turned out to have a different,
// deterministic cause: an intermediate state snapshotted at the wrong point in a shared before() hook,
// not this global-mutation hazard. Both are still worth fixing independently.) Each call below now gets
// its own closure over its own arguments, so concurrent test runs can never share mutable state.
//
// A fresh temp file on every call means a fresh module scope every time -- no shared in-process state
// survives between calls except whatever the test explicitly passes back in (typically the same mock
// `db`), which is exactly what a real server restart would also do: lose every in-memory variable, keep
// only what was already durably written to Firestore. That is what makes this harness able to stand in
// for "the server restarted" in test/mocked/payout-idempotency.test.js without anything special --
// just calling buildPayoutModule() again.
const fs = require('fs');
const os = require('os');
const path = require('path');
const realCrypto = require('crypto');

function makeRes() {
  // set(): response headers (e.g. Cache-Control) are accepted and not looked at.
  return { _status: 200, _body: null, status(c) { this._status = c; return this; }, json(b) { this._body = b; return this; }, set() { return this; } };
}
function makeReq(uid, body, extra) {
  return Object.assign({ uid, claims: { auth_time: Math.floor(Date.now() / 1000) }, body, ip: '127.0.0.1', query: {} }, extra);
}

// `sourceBlocks` is an array of extracted-source strings, concatenated in order. `globals` is an object
// of names to bind as real parameters when the extracted code is invoked (db, paystack, getSettings,
// FieldValue, notifyUser, ... -- whatever free variables that code actually references). `extraExports`
// is a list of free-variable NAMES (functions/consts already defined inside `sourceBlocks`) to return
// from the loaded module in addition to whatever app.get/app.post registered -- used when a test needs
// to call an internal function directly (e.g. onTransferDone, to simulate a webhook delivery separately
// from a client request).
function loadFreshModule(sourceBlocks, globals, extraExports) {
  // Each route is kept under its path (the last one registered wins, as before) and also under
  // "GET <path>" / "POST <path>", for the few paths that have both - routeFor(path, 'GET').
  const routes = {};
  const app = {
    get: (p, ...rest) => { routes[p] = routes['GET ' + p] = rest[rest.length - 1]; },
    post: (p, ...rest) => { routes[p] = routes['POST ' + p] = rest[rest.length - 1]; },
  };
  const allParams = Object.assign({ app, crypto: realCrypto }, globals || {});
  const paramNames = Object.keys(allParams);
  const exportLine = `\nreturn { ${(extraExports || []).join(', ')} };\n`;
  const body = `module.exports = function (${paramNames.join(', ')}) {\n${sourceBlocks.join('\n')}\n${exportLine}};\n`;

  const tmpFile = path.join(os.tmpdir(), `salog-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.js`);
  fs.writeFileSync(tmpFile, body);
  const factory = require(tmpFile);
  const mod = factory(...paramNames.map((k) => allParams[k])) || {};
  return { routeFor: (p, method) => routes[method ? method + ' ' + p : p], routes, ...mod };
}

module.exports = { makeRes, makeReq, loadFreshModule };
