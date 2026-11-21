'use strict';
// Builds a real instance of GET /api/audio/playback-url - the membership-gated endpoint that
// replaces handing out a bare public R2 address for voice messages (see the big comment on
// /api/audio/upload-url in index.js) - extracted byte-for-byte from the CURRENT functions/index.js,
// never a hand-copied reimplementation, split into two pieces so the real rateLimit({...}) call that
// sits between them (building audioPlaybackLimit) can be swapped for a fake pass-through middleware,
// the same way accountDeleteModule.js skips the real rate limiter's own construction.
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractAudioPlaybackSource() {
  const source = readIndexSource();
  const helpers = extractBetween(source, 'async function isDmMember(chatId, uid) {', '\nconst audioPlaybackLimit = rateLimit(', INDEX_JS_PATH);
  const route = extractBetween(source, "app.get('/api/audio/playback-url'", '\n// ---------------------------------------------------------------\n// 6. BANK RESOLVE', INDEX_JS_PATH);
  return [helpers, route];
}

const okId = (s) => typeof s === 'string' && /^[A-Za-z0-9_\-:.]{1,200}$/.test(s);

// A tiny Firestore-like fake: just enough doc()/get() for conversations, pageConversations, pages
// and their messages subcollections - seeded directly as plain objects keyed by full path.
function makeDb(docs) {
  const data = new Map(Object.entries(docs));
  function doc(path) {
    return {
      get: async () => {
        const d = data.get(path);
        return { exists: d !== undefined, data: () => d };
      },
      // Subcollection access, e.g. db.doc('pages/page1').collection('team').doc('roster') -
      // needed since isPageChatMember() reads the Page's private team roster via pageTeamRef().
      collection: (name) => ({ doc: (id) => doc(`${path}/${name}/${id}`) }),
    };
  }
  return { doc };
}

function buildAudioPlaybackModule(docs, overrides) {
  const db = makeDb(docs);
  const defaults = {
    db,
    okId,
    // isPageChatMember() reads a Page's private team roster through this - same shape as the real
    // pageTeamRef in index.js (task #164: adminIds/editorIds moved off the public pages/{id} doc).
    pageTeamRef: (pageId) => db.doc(`pages/${pageId}`).collection('team').doc('roster'),
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    r2PrivateConfig: () => ({ accountId: 'acct', accessKeyId: 'ak', secretAccessKey: 'sk', bucket: 'salog-private', publicUrl: null }),
    presign: (cfg, { method, key, expires }) => `https://${cfg.accountId}.r2.cloudflarestorage.com/${cfg.bucket}/${key}?X-Amz-Method=${method}&X-Amz-Expires=${expires}`,
    audioPlaybackLimit: (req, res, next) => next(),
    auth: (req, res, next) => next(),
  };
  const globals = Object.assign({}, defaults, overrides || {});
  const mod = loadFreshModule(extractAudioPlaybackSource(), globals, []);
  return { handler: mod.routeFor('/api/audio/playback-url'), db };
}

module.exports = { buildAudioPlaybackModule, makeDb, extractAudioPlaybackSource };
