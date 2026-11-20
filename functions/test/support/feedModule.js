'use strict';
// Builds a real instance of the three Feed routes a security audit found had no blocking filter at all
// (/api/feed/for-you, /api/feed/tab, /api/feed/videos - only /api/posts/search filtered blocked authors
// before this fix), plus the real blockedAuthorsAgainst/pickDiverse helpers they now use. Extracted
// byte-for-byte from the CURRENT functions/index.js - never a hand-copied reimplementation - so this
// test keeps testing the real fix even as the file around it changes.
//
// The ranking machinery these routes call (feedCandidates, loadProfile, followedSet, recentPosts,
// getSettings, parseExclude, interestKey, okId, countMetric) is pre-existing, unrelated to this fix, and
// NOT extracted here - these tests inject small fakes for it instead (see buildFeedModule's `overrides`)
// so each scenario can hand the route a controlled, deterministic candidate list and assert on exactly
// who comes back. What IS extracted and really executed is the part this fix changed: the three route
// bodies themselves, and the real blockedAuthorsAgainst/pickDiverse functions they now call.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractFeedSource() {
  const source = readIndexSource();
  const failSrc = extractLine(source, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH);
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  const blockedAuthorsSrc = extractBetween(source, 'async function blockedAuthorsAgainst(uid, authorIds) {', '\n\n// ---------------------------------------------------------------\n// Negotiated prices', INDEX_JS_PATH);
  const pickDiverseSrc = extractBetween(source, 'function pickDiverse(scored, n, per, keyOf) {', '\n// The price the seller agreed to in chat', INDEX_JS_PATH);
  const forYouAndTabSrc = extractBetween(source, "app.get('/api/feed/for-you', feedLimit, auth, async (req, res) => {", "\n// Trending now: hashtags and topics", INDEX_JS_PATH);
  const videosSrc = extractBetween(source, "app.get('/api/feed/videos', feedLimit, auth, async (req, res) => {", "\napp.get('/api/feed/products', feedLimit, auth, async (req, res) => {", INDEX_JS_PATH);
  return [failSrc, nowMsSrc, blockedAuthorsSrc, pickDiverseSrc, forYouAndTabSrc, videosSrc];
}

// `db` should be a makeMockFirestore() instance seeded with whatever users/{uid}/private/blocks docs
// the scenario needs - that is the one piece of real Firestore-backed behaviour under test here.
// `overrides` lets a test replace any of the faked ranking-machinery functions below; sensible no-op
// defaults are provided so a test only needs to specify the ones it actually cares about.
function buildFeedModule(db, overrides) {
  const noop = { scores: {}, tags: {}, authors: {}, productCats: {} };
  const defaults = {
    feedCandidates: async () => [],
    loadProfile: async () => noop,
    followedSet: async () => new Set(),
    recentPosts: async () => [],
    getSettings: async () => ({ videoRecencyWeight: 10, videoRandomness: 0 }),
    parseExclude: () => new Set(),
    interestKey: (s) => String(s || ''),
    okId: (s) => typeof s === 'string' && s.length > 0,
    countMetric: () => {},
    feedLimit: (req, res, next) => next(),
    auth: (req, res, next) => next(),
  };
  const globals = Object.assign({ db }, defaults, overrides || {});
  const mod = loadFreshModule(extractFeedSource(), globals, []);
  return {
    forYou: mod.routeFor('/api/feed/for-you'),
    tab: mod.routeFor('/api/feed/tab'),
    videos: mod.routeFor('/api/feed/videos'),
  };
}

module.exports = { buildFeedModule, extractFeedSource };
