'use strict';
// Builds real instances of POST /api/audio/upload-url and POST /api/media/confirm-upload - both now
// dual-mode (see the big comment on /api/audio/upload-url in index.js): with no R2_PRIVATE_BUCKET
// configured they must behave EXACTLY as before this fix (a regression guard - voice messages keep
// working unchanged until that one manual infra step is done); once r2PrivateConfig() returns a
// config, they must switch to handing out/consuming a bare 'r2key:' key on the private bucket
// instead. Extracted byte-for-byte from the CURRENT functions/index.js, never a hand-copied
// reimplementation.
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractUploadUrlSource() {
  const source = readIndexSource();
  return [extractBetween(source, "app.post('/api/audio/upload-url'", '\n\n// Remove a video you uploaded', INDEX_JS_PATH)];
}

function extractConfirmUploadSource() {
  const source = readIndexSource();
  const helpers = extractBetween(source, 'const mp4Family = (b) =>', '\nconst confirmUploadLimit = rateLimit(', INDEX_JS_PATH);
  const route = extractBetween(source, "app.post('/api/media/confirm-upload'", "\n\n// Is uid really in this DM?", INDEX_JS_PATH);
  return [helpers, route];
}

const PUBLIC_CFG = { accountId: 'acct', accessKeyId: 'ak', secretAccessKey: 'sk', bucket: 'salog-public', publicUrl: 'https://pub.example.com' };
const PRIVATE_CFG = { accountId: 'acct', accessKeyId: 'ak', secretAccessKey: 'sk', bucket: 'salog-private', publicUrl: null };

function fakePresign(cfg, { method, key, expires, headers }) {
  return `https://${cfg.accountId}.r2.cloudflarestorage.com/${cfg.bucket}/${key}?X-Amz-Method=${method}&X-Amz-Expires=${expires}`;
}

// `r2PrivateConfig` returning null is the important default: it is what makes the no-infra-done-yet
// case a true no-op. Pass `{ r2PrivateConfig: () => PRIVATE_CFG }` to simulate the bucket existing.
function buildUploadUrlModule(overrides) {
  const defaults = {
    db: { doc: () => ({}) },
    nowMs: () => 1234567890,
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    r2Config: () => PUBLIC_CFG,
    r2PrivateConfig: () => null,
    presign: fakePresign,
    audioLimit: (req, res, next) => next(),
    blockDuringUploadsPaused: (req, res, next) => next(),
    auth: (req, res, next) => next(),
  };
  // db.runTransaction is used for the daily-count cap; a trivial always-allow fake is enough here -
  // that cap is unrelated to this fix and already has no dedicated test of its own.
  defaults.db = {
    doc: () => ({ get: async () => ({ exists: false, data: () => undefined }) }),
    runTransaction: async (fn) => fn({ get: async () => ({ exists: false, data: () => ({}) }), set: () => {} }),
  };
  const globals = Object.assign({}, defaults, overrides || {});
  const mod = loadFreshModule(extractUploadUrlSource(), globals, []);
  return { handler: mod.routeFor('/api/audio/upload-url') };
}

function buildConfirmUploadModule(overrides) {
  const defaults = {
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    r2Config: () => PUBLIC_CFG,
    r2PrivateConfig: () => null,
    presign: fakePresign,
    // A 32-byte m4a-shaped (mp4Family) response body, matching what a real upload's first bytes
    // would look like - ftyp at offset 4..8, same magic check MEDIA_MAGIC.m4a uses.
    fetch: async () => ({ ok: true, status: 206, arrayBuffer: async () => {
      const b = Buffer.alloc(32); b.write('ftyp', 4, 'latin1'); return b;
    } }),
    confirmUploadLimit: (req, res, next) => next(),
    auth: (req, res, next) => next(),
  };
  const globals = Object.assign({}, defaults, overrides || {});
  const mod = loadFreshModule(extractConfirmUploadSource(), globals, []);
  return { handler: mod.routeFor('/api/media/confirm-upload') };
}

module.exports = { buildUploadUrlModule, buildConfirmUploadModule, PUBLIC_CFG, PRIVATE_CFG };
