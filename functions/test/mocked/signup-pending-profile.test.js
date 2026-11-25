'use strict';
// REAL executed regression tests for POST /api/auth/signup in functions/index.js - written with the
// 2026-11-25 security audit fixes.
//
// What was wrong: the name and @username chosen at sign-up are meant to wait in
// pending_profiles/{uid} until the person's first VERIFIED login, which may be on a different phone.
// The app wrote that document itself straight after signing up - but firestore.rules only lets a
// verified account write there, and nobody is verified at that moment, so the write was refused
// every time, silently. The only copy was inside the phone that signed up; verifying on another
// phone (or after a reinstall) lost the chosen @username for good.
// The server, which has just validated both values, now writes that document itself.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('../support/extractSource');
const { loadFreshModule, makeReq, makeRes } = require('../support/httpHarness');
const { makeMockFirestore } = require('../support/mockFirestore');

function buildSignup(seed, overrides) {
  const s = readIndexSource();
  const blocks = [
    extractLine(s, "const clip = (v, n) => String(v == null ? '' : v).trim().slice(0, n);", INDEX_JS_PATH),
    extractBetween(s, "const RESERVED_WORDS = ['admin',", '\nconst usernameCheckLimit = rateLimit(', INDEX_JS_PATH),
    extractBetween(s, 'const EMAIL_RE = ', '\n// ---------------------------------------------------------------\n// PERSONAL FEED:', INDEX_JS_PATH),
  ];
  const db = makeMockFirestore(seed || {});
  const created = [];
  const pass = (req, res, next) => next();
  const globals = Object.assign({
    db, nowMs: () => Date.now(),
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    isNewSignupsPaused: async () => false,
    getAuth: () => ({ createUser: async (u) => { created.push(u); return { uid: 'new_uid_1' }; } }),
    rateLimit: () => pass, dynLimit: (n) => n, userKey: () => 'k',
  }, overrides || {});
  const mod = loadFreshModule(blocks, globals, []);
  return { db, created, signup: mod.routeFor('/api/auth/signup') };
}

const good = (extra) => Object.assign({ fullName: 'Amina Yusuf', username: 'Amina_Y', email: 'Amina@Example.com', password: 'longenough1' }, extra || {});

describe('POST /api/auth/signup - the chosen name and @username are kept on the server', () => {
  it('SU-1 (THE BUG this closes): a successful sign-up leaves pending_profiles/{uid} holding the validated name and @username', async () => {
    const m = buildSignup();
    const res = makeRes();
    await m.signup(makeReq(undefined, good()), res);
    assert.deepStrictEqual(res._body, { ok: true, uid: 'new_uid_1' });
    const p = m.db._store.get('pending_profiles/new_uid_1');
    assert.ok(p, 'expected pending_profiles/new_uid_1 to exist');
    assert.strictEqual(p.fullName, 'Amina Yusuf');
    assert.strictEqual(p.username, 'amina_y', 'the cleaned, lower-case @username - exactly what was checked');
    assert.ok(Math.abs(p.createdAt - Date.now()) < 5000);
    assert.deepStrictEqual(Object.keys(p).sort(), ['createdAt', 'fullName', 'username'], 'only the three fields firestore.rules allows on this document');
  });

  it('SU-2: nothing else about the person is stored there - no e-mail, no password', async () => {
    const m = buildSignup();
    await m.signup(makeReq(undefined, good()), makeRes());
    const everything = JSON.stringify([...m.db._store.entries()]);
    assert.ok(!everything.includes('longenough1'));
    assert.ok(!/example\.com/i.test(everything));
  });

  it('SU-3: a very long name is cut to the 80 characters that document may hold', async () => {
    const m = buildSignup();
    await m.signup(makeReq(undefined, good({ fullName: 'A'.repeat(100) })), makeRes());
    assert.strictEqual(m.db._store.get('pending_profiles/new_uid_1').fullName.length, 80);
  });

  it('SU-4: if that one write fails, the sign-up still succeeds (the account already exists; the phone has its own copy)', async () => {
    const m = buildSignup();
    m.db.onWrite = async (path) => { if (path.startsWith('pending_profiles/')) throw new Error('simulated outage'); };
    const res = makeRes();
    await m.signup(makeReq(undefined, good()), res);
    assert.deepStrictEqual(res._body, { ok: true, uid: 'new_uid_1' });
    assert.strictEqual(m.db._store.has('pending_profiles/new_uid_1'), false);
  });

  for (const [why, body, status] of [
    ['a reserved name', { fullName: 'Salog Support' }, 400],
    ['a reserved name spelt with a look-alike letter', { fullName: 'S\u0430log Support' }, 400],
    ['a reserved @username', { username: 'salog_help' }, 400],
    ['an @username that is not a valid one', { username: 'a b' }, 400],
    ['a bad e-mail address', { email: 'not-an-email' }, 400],
    ['a short password', { password: 'short' }, 400],
    ['no name at all', { fullName: '   ' }, 400],
  ]) {
    it(`SU-5: ${why} is refused - no account is made and nothing is stored`, async () => {
      const m = buildSignup();
      const res = makeRes();
      await m.signup(makeReq(undefined, good(body)), res);
      assert.strictEqual(res._status, status, JSON.stringify(res._body));
      assert.strictEqual(m.created.length, 0);
      assert.strictEqual(m.db._store.size, 0);
    });
  }

  it('SU-6: an @username somebody already owns is refused before any account is made', async () => {
    const m = buildSignup({ 'usernames/amina_y': { uid: 'someone' } });
    const res = makeRes();
    await m.signup(makeReq(undefined, good()), res);
    assert.strictEqual(res._status, 409, JSON.stringify(res._body));
    assert.strictEqual(m.created.length, 0);
    assert.strictEqual(m.db._store.has('pending_profiles/new_uid_1'), false);
  });

  it('SU-7: when the account itself cannot be made (e-mail already used) nothing is stored, and the answer still gives nothing away', async () => {
    const m = buildSignup({}, { getAuth: () => ({ createUser: async () => { const e = new Error('exists'); e.code = 'auth/email-already-exists'; throw e; } }) });
    const res = makeRes();
    await m.signup(makeReq(undefined, good()), res);
    assert.strictEqual(res._status, 409, JSON.stringify(res._body));
    assert.strictEqual(m.db._store.size, 0);
    assert.ok(!/already has an account|already registered|in use/i.test(res._body.message));
  });

  it('SU-8: while new sign-ups are paused, nothing is made and nothing is stored', async () => {
    const m = buildSignup({}, { isNewSignupsPaused: async () => true });
    const res = makeRes();
    await m.signup(makeReq(undefined, good()), res);
    assert.strictEqual(res._status, 503, JSON.stringify(res._body));
    assert.strictEqual(m.created.length, 0);
    assert.strictEqual(m.db._store.size, 0);
  });
});
