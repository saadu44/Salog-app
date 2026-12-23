'use strict';
// Builds a real instance of GET /api/users/search (functions/index.js) - re-verified as part of the
// "SALOG - FIX USERNAME CLAIM AND PROFILE CREATION BUG" investigation (2026-11-25): this endpoint's
// response builder had its own, separate literal "member" fallback (`v.username || 'member'`), the
// same symptom class as the "member" placeholder found and fixed in SalogRepository.kt/ProfileScreen.kt
// on the Android side, just here in the search-results API response (never a Firestore write - this
// endpoint only ever reads and formats a JSON reply). This module extracts the route byte-for-byte
// from the CURRENT functions/index.js, so the fix is checked against the real, currently-shipping
// handler, not a hand-copied reimplementation - same convention as usernameRouteModule.js.
//
// Deliberately does NOT exercise the exact-match .where('username', '>=', q).where('username', '<', ...)
// branch: the shared mockFirestore (test/support/mockFirestore.js) only implements >, >=, <, <= for
// NUMBER values (see its own matchesOp comment), so a string range query against it always matches
// nothing, regardless of seed data - a pre-existing limitation of the shared mock, unrelated to this
// fix. Every case below passes q='', which skips straight to the second, broader name/bio-matching
// branch (plain .limit(60).get(), fully supported by the mock) - that second branch is what builds the
// final response map, which is exactly the code this fix changed.
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule, makeReq, makeRes } = require('./httpHarness');
const { makeMockFirestore } = require('./mockFirestore');

function extractSearchRouteSource() {
  const source = readIndexSource();
  return extractBetween(source, "app.get('/api/users/search'", '\n// The posts of ONE person, newest first', INDEX_JS_PATH);
}
// The route now builds each result's displayName through shownName() (security audit 2026-11-25: a
// reserved name like "Salog Support" typed into fullName must never come back out of a search as that
// person's name) - so the real shownName(), the real reserved-word list it checks against, and the
// real clip() it trims with are extracted from the CURRENT index.js too, never re-typed here.
function extractNameHelpersSource() {
  const source = readIndexSource();
  const clipSrc = extractLine(source, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH);
  const names = extractBetween(source, "const RESERVED_WORDS = ['admin',", '\nconst usernameCheckLimit = rateLimit(', INDEX_JS_PATH);
  // (28 November 2026) the route leaves out anyone on either side of a block: the real helper it asks.
  const blocks = extractBetween(source, 'async function blockedAuthorsAgainst(uid, authorIds) {', '\n\n// ---------------------------------------------------------------\n// Negotiated prices', INDEX_JS_PATH);
  return [clipSrc, names, blocks];
}

const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });

/** [seed] is the same flat path -> data shape makeMockFirestore takes, e.g. { 'users/alice': { username: 'alice' } }. */
function buildUsersSearchRouteModule(seed) {
  const db = makeMockFirestore(seed);
  const globals = {
    db, fail,
    // Real middleware arguments to app.get - never actually invoked by loadFreshModule's fake app (it
    // just keeps the last argument, the handler), but still referenced by name in the extracted
    // route-registration line, so they must exist as resolvable identifiers.
    userSearchLimit: (req, res, next) => next(),
    auth: (req, res, next) => next(),
  };
  const mod = loadFreshModule([...extractNameHelpersSource(), extractSearchRouteSource()], globals, []);
  return { search: mod.routeFor('/api/users/search'), db };
}

const searchReq = (uid, q) => makeReq(uid, {}, { query: { q } });

module.exports = { buildUsersSearchRouteModule, searchReq, makeRes };
