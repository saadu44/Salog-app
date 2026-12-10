'use strict';
// Builds a real instance of POST /api/account/delete plus the deleteWhere() helper it shares with
// several of its own cleanup steps, extracted byte-for-byte from the CURRENT functions/index.js (see
// extractAccountDeleteSource below) - never a hand-copied reimplementation. Things this route touches
// that are NOT part of the fix under test here (real R2 video deletion, the real rate limiter, Firebase
// Auth user deletion) are faked rather than extracted - see buildAccountDeleteModule's defaults.
const { readIndexSource, extractLine, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractAccountDeleteSource() {
  const source = readIndexSource();
  const failSrc = extractLine(source, "const fail = (res, code, msg) => res.status(code).json({ error: msg, message: msg });", INDEX_JS_PATH);
  const nowMsSrc = extractLine(source, 'const nowMs = () => Date.now();', INDEX_JS_PATH);
  const minSrc = extractLine(source, 'const MIN = 60 * 1000;', INDEX_JS_PATH);
  // deleteWhere() and the whole /api/account/delete route are contiguous in the real file (only the
  // real rate-limiter's own construction, deliberately skipped here in favour of a fake, sits between
  // them and the next unrelated code).
  const routeSrc = extractBetween(source, 'async function deleteWhere(query) {', '\n\n// Host is explicit (not left to Node', INDEX_JS_PATH);
  return [failSrc, nowMsSrc, minSrc, routeSrc];
}

// A tiny purpose-built Firestore-like fake, NOT the shared mockFirestore (which models real
// transactions but not collection queries) - this route needs collection().where().limit().get() to
// return real matching documents, which is all this fake does. `seedPosts` is an array of
// {id, authorId}; every OTHER precondition this route checks (open orders, wallet balance, a pending
// payout, an owned Page, an existing username) is made to pass trivially (empty collections, documents
// that don't exist), since none of that is what this fix changed.
function makeAccountDeleteDb(seedPosts) {
  const posts = new Map(seedPosts.map((p) => [p.id, { ...p }]));
  function query(name, authorFilterValue) {
    return {
      where: (field, op, value) => query(name, field === 'authorId' ? value : authorFilterValue),
      select: () => query(name, authorFilterValue),
      limit: (n) => ({
        get: async () => {
          if (name !== 'posts') return { empty: true, size: 0, docs: [] };
          const matching = [...posts.values()].filter((p) => authorFilterValue === undefined || p.authorId === authorFilterValue).slice(0, n);
          return {
            empty: matching.length === 0,
            size: matching.length,
            docs: matching.map((p) => ({ data: () => p, ref: { __path: `posts/${p.id}` } })),
          };
        },
      }),
      get: async () => ({ empty: true, docs: [] }),
    };
  }
  return {
    collection: (name) => query(name, undefined),
    doc: (path) => ({
      __path: path,
      get: async () => ({ exists: false, data: () => undefined }),
      delete: async () => {},
    }),
    recursiveDelete: async (ref) => {
      if (ref.__path.startsWith('posts/')) posts.delete(ref.__path.slice('posts/'.length));
    },
    _posts: posts,   // for assertions
  };
}

function buildAccountDeleteModule(db, overrides) {
  const defaults = {
    auth: (req, res, next) => next(),
    deleteAccountLimit: (req, res, next) => next(),
    deleteVideoOfPost: async () => {},
    usernameOk: () => true,
    getAuth: () => ({ deleteUser: async () => {} }),
    // the company's own shop (functions/store.js) has nothing against it and nothing to erase, unless a test says so
    storeHooks: { accountBlock: async () => '', accountErase: async () => {} },
  };
  const globals = Object.assign({ db }, defaults, overrides || {});
  const mod = loadFreshModule(extractAccountDeleteSource(), globals, []);
  return { handler: mod.routeFor('/api/account/delete') };
}

module.exports = { buildAccountDeleteModule, makeAccountDeleteDb, extractAccountDeleteSource };
