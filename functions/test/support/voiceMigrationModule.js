'use strict';
// Builds a real instance of migrateLegacyVoiceMessagesOnce() (functions/index.js - the one-time,
// automatic startup migration behind task #163's legacy-voice-privacy fix: see the big comment right
// above that function in index.js for the full why) against a fake Firestore (collectionGroup query +
// one marker doc) and a fake R2 with two independent byte-stores (public/private bucket), so these
// tests can check exactly what gets moved, repointed and cleaned up - without ever touching real
// Firestore or Cloudflare. Extracted byte-for-byte from the CURRENT functions/index.js, never a
// hand-copied reimplementation.
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractMigrationSource() {
  const source = readIndexSource();
  return [extractBetween(source, 'async function migrateLegacyVoiceMessagesOnce', '\n\n// Host is explicit', INDEX_JS_PATH)];
}

const PUBLIC_CFG = { accountId: 'acct', accessKeyId: 'ak', secretAccessKey: 'sk', bucket: 'salog-public', publicUrl: 'https://pub.example.com' };
const PRIVATE_CFG = { accountId: 'acct', accessKeyId: 'ak', secretAccessKey: 'sk', bucket: 'salog-private', publicUrl: null };

// Encodes bucket/key/method into the URL itself, like audioUploadModule.js's own fakePresign, so the
// fake fetch below can tell exactly which bucket/method/key a call is for without real SigV4.
function fakePresign(cfg, { method, key }) {
  return `https://fake-r2/${cfg.bucket}/${encodeURIComponent(key)}?method=${method}`;
}

/** A tiny fake R2: two independent byte-stores (public/private), addressed exactly the way
 *  fakePresign's URLs encode them. GET of a missing key -> 404 (not a throw); DELETE of an
 *  already-gone key -> 404 too, mirroring real S3-compatible semantics closely enough for these
 *  tests. Also enforces that the HTTP method actually used matches the one that was signed for,
 *  the same way a real SigV4 signature check would reject a mismatch. [overrides.putStatus] /
 *  [overrides.deleteStatus] / [overrides.getStatus] force a specific response for that verb, for
 *  testing failure handling. */
function makeFakeR2(seedPublic, overrides) {
  const buckets = { 'salog-public': new Map(Object.entries(seedPublic || {})), 'salog-private': new Map() };
  const ov = overrides || {};
  async function fetchImpl(url, opts) {
    const m = /^https:\/\/fake-r2\/([^/]+)\/([^?]+)\?method=([A-Z]+)$/.exec(url);
    if (!m) throw new Error(`fake fetch: unrecognised url ${url}`);
    const [, bucket, encodedKey, signedMethod] = m;
    const key = decodeURIComponent(encodedKey);
    const actualMethod = (opts && opts.method) || 'GET';
    if (actualMethod !== signedMethod) throw new Error(`fake fetch: method mismatch (signed ${signedMethod}, sent ${actualMethod}) - a real R2 would reject this as a bad signature`);
    const store = buckets[bucket];
    if (!store) throw new Error(`fake fetch: unknown bucket ${bucket}`);
    if (actualMethod === 'GET') {
      if (ov.getStatus) return { ok: false, status: ov.getStatus, arrayBuffer: async () => Buffer.alloc(0) };
      const bytes = store.get(key);
      if (bytes === undefined) return { ok: false, status: 404, arrayBuffer: async () => Buffer.alloc(0) };
      return { ok: true, status: 200, arrayBuffer: async () => bytes };
    }
    if (actualMethod === 'PUT') {
      if (ov.putStatus) return { ok: false, status: ov.putStatus };
      const body = Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body);
      store.set(key, body);
      return { ok: true, status: 200 };
    }
    if (actualMethod === 'DELETE') {
      if (ov.deleteStatus) return { ok: false, status: ov.deleteStatus };
      const had = store.delete(key);
      return had ? { ok: true, status: 204 } : { ok: false, status: 404 };
    }
    throw new Error(`fake fetch: unsupported method ${actualMethod}`);
  }
  return { buckets, fetch: fetchImpl };
}

/** A tiny Firestore-like fake for db.collectionGroup('messages').where('messageType','==','VOICE').get()
 *  plus the single app_settings/voice_migration marker doc. [messageDocs] is an array of
 *  { path, data } - each becomes its own fake doc snapshot with a real, trackable .ref.update() that
 *  mutates `data` in place, so a test can inspect messageDocs[i].data afterwards. */
function makeDb(messageDocs, markerData) {
  const updates = [];
  let marker = markerData ? Object.assign({}, markerData) : null;
  let collectionGroupCalls = 0;
  const docSnaps = messageDocs.map((m) => ({
    data: () => m.data,
    ref: { path: m.path, update: async (patch) => { updates.push({ path: m.path, data: patch }); Object.assign(m.data, patch); } },
  }));
  return {
    doc(path) {
      if (path !== 'app_settings/voice_migration') throw new Error(`makeDb: unexpected doc path ${path}`);
      return {
        get: async () => ({ exists: marker !== null, data: () => marker }),
        set: async (data, opts) => { marker = (opts && opts.merge && marker) ? Object.assign({}, marker, data) : Object.assign({}, data); },
      };
    },
    collectionGroup(name) {
      collectionGroupCalls++;
      if (name !== 'messages') throw new Error(`makeDb: unexpected collectionGroup ${name}`);
      return { where: (field, op, value) => ({
        get: async () => {
          if (field !== 'messageType' || op !== '==') throw new Error('makeDb: unexpected where() clause');
          return { docs: docSnaps.filter((d) => d.data().messageType === value) };
        },
      }) };
    },
    _updates: updates,
    _marker: () => marker,
    _collectionGroupCalls: () => collectionGroupCalls,
  };
}

function buildVoiceMigrationModule(messageDocs, opts) {
  const o = opts || {};
  const db = makeDb(messageDocs, o.markerData);
  const r2 = makeFakeR2(o.seedPublicBucket, o.r2Overrides);
  const globals = {
    db,
    r2Config: () => PUBLIC_CFG,
    r2PrivateConfig: () => (o.privateConfigured === false ? null : PRIVATE_CFG),
    presign: fakePresign,
    fetch: r2.fetch,
  };
  const mod = loadFreshModule(extractMigrationSource(), globals, ['migrateLegacyVoiceMessagesOnce']);
  return { migrate: mod.migrateLegacyVoiceMessagesOnce, db, r2 };
}

module.exports = { buildVoiceMigrationModule, PUBLIC_CFG, PRIVATE_CFG };
