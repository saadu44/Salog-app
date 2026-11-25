'use strict';
// Builds real instances of GET /api/username/available and POST /api/username/claim
// (functions/index.js) - the server-side half of the username-ownership security fix (ChatGPT's
// "SALOG SECURITY FIX - USERNAME OWNERSHIP & DUPLICATE USERNAME VULNERABILITY" report, 2026-11-25).
// This transaction is what the Android app is REQUIRED to go through before a username can ever
// become the authoritative value in users/{uid}.username - the matching firestore.rules change
// enforces that no OTHER write path can set that field without this transaction having already run.
//
// Extracted byte-for-byte from the CURRENT functions/index.js, never a hand-copied reimplementation
// - split into three pieces so the real rateLimit({...}) calls that build usernameCheckLimit and
// strictLimit can be swapped for fake pass-through middleware, the same way audioPlaybackModule.js
// skips the real rate limiter's own construction.
//
// Reuses the shared, generic Firestore mock (mockFirestore.js) for its REAL transaction/concurrency
// semantics - the claim route's own correctness (read usernames/{name} and users/{uid} together,
// then write both atomically) depends on that, not just on structural parsing.
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule, makeReq, makeRes } = require('./httpHarness');
const { makeMockFirestore } = require('./mockFirestore');

function extractHelpersSource() {
  const source = readIndexSource();
  return extractBetween(source, "const RESERVED_WORDS = ['admin',", '\nconst usernameCheckLimit = rateLimit(', INDEX_JS_PATH);
}
function extractAvailableRouteSource() {
  const source = readIndexSource();
  return extractBetween(source, "app.get('/api/username/available'", '\n// auto=true (new account): if the name was taken in the meantime, add digits instead of failing.', INDEX_JS_PATH);
}
function extractClaimRouteSource() {
  const source = readIndexSource();
  return extractBetween(source, "app.post('/api/username/claim'", '\n\n// The only place a Firebase Auth account can be created from the app.', INDEX_JS_PATH);
}

const nowMs = () => Date.now();
const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });

/** [seed] is the same flat path -> data shape makeMockFirestore takes, e.g.:
 *  { 'usernames/alice': { uid: 'alice' }, 'users/alice': { username: 'alice' } }
 */
function buildUsernameRouteModule(seed, overrides) {
  const db = makeMockFirestore(seed);
  const defaults = {
    db, nowMs, fail,
    // Real middleware arguments to app.get/app.post - never actually invoked by loadFreshModule's
    // fake app (it just keeps the last argument, the handler), but still referenced by name in the
    // extracted route-registration lines, so they must exist as resolvable identifiers.
    usernameCheckLimit: (req, res, next) => next(),
    strictLimit: (req, res, next) => next(),
    auth: (req, res, next) => next(),
  };
  const globals = Object.assign({}, defaults, overrides || {});
  const availableMod = loadFreshModule([extractHelpersSource(), extractAvailableRouteSource()], globals, []);
  const claimMod = loadFreshModule([extractHelpersSource(), extractClaimRouteSource()], globals, []);
  return {
    available: availableMod.routeFor('/api/username/available'),
    claim: claimMod.routeFor('/api/username/claim'),
    db,
  };
}

const claimReq = (uid, username, auto) => makeReq(uid, { username, auto });
const availableReq = (uid, u) => makeReq(uid, {}, { query: { u } });

module.exports = { buildUsernameRouteModule, claimReq, availableReq, makeRes };
