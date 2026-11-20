'use strict';
// Extracts uidFromToken() and userKey() byte-for-byte from the CURRENT functions/index.js - never a
// hand-copied reimplementation - so this test keeps testing the real fix even as the file around it
// changes. Neither function talks to Firestore or Firebase Auth (uidFromToken deliberately never
// verifies a signature - see its own comment in index.js), so nothing needs mocking here beyond a
// minimal fake Express `req`.
const { readIndexSource, extractBetween, INDEX_JS_PATH } = require('./extractSource');
const { loadFreshModule } = require('./httpHarness');

function extractRateLimitKeySource() {
  const source = readIndexSource();
  return [extractBetween(source, 'function uidFromToken(token) {', "\napp.use('/api', rateLimit({ windowMs: 60_000, limit: dynLimit(300)", INDEX_JS_PATH)];
}

function buildRateLimitKeyModule() {
  const mod = loadFreshModule(extractRateLimitKeySource(), {}, ['uidFromToken', 'userKey']);
  return { uidFromToken: mod.uidFromToken, userKey: mod.userKey };
}

// A fake Express req carrying just the one header userKey() reads, plus whatever IP it would fall
// back to - real req objects have far more on them, but this is all either function ever touches.
function fakeReq(authorizationHeader, ip = '203.0.113.5') {
  return { get: (name) => (String(name).toLowerCase() === 'authorization' ? authorizationHeader : undefined), ip };
}

// Builds a string that LOOKS like a Firebase ID token (header.payload.signature, each segment
// base64url) without needing a real signing key - uidFromToken never checks the signature, by design
// (see its own comment), so this is exactly what it is meant to parse. `extra` lets a test vary the
// claims that WOULD change on every real token refresh (iat/exp/auth_time) while keeping the UID fixed,
// the same way two genuinely-refreshed tokens for one real signed-in person would.
function fakeIdToken(uid, extra) {
  const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const header = b64url({ alg: 'RS256', kid: 'fake-kid' });
  const payload = b64url(Object.assign({ user_id: uid, sub: uid, aud: 'salog-app', iss: 'https://securetoken.google.com/salog-app' }, extra));
  return `${header}.${payload}.fake-signature-not-verified-here`;
}

module.exports = { buildRateLimitKeyModule, fakeReq, fakeIdToken };
