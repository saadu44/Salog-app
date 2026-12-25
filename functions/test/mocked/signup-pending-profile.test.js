'use strict';
// REAL executed regression tests for POST /api/auth/signup in functions/index.js - written with the
// 2026-11-25 security audit fixes.
//
// What was wrong, first: the name and @username chosen at sign-up are meant to wait in
// pending_profiles/{uid} until the person's first VERIFIED login, which may be on a different phone.
// The app wrote that document itself straight after signing up - but firestore.rules only lets a
// verified account write there, and nobody is verified at that moment, so the write was refused
// every time, silently. The only copy was inside the phone that signed up; verifying on another
// phone (or after a reinstall) lost the chosen @username for good.
// The server, which has just validated both values, now writes that document itself.
//
// What was still wrong with that fix: the server wrote the document AFTER creating the account, and
// when that one write failed it logged the failure, ignored it, and answered "ok" - an account with
// no record of the chosen @username, the same loss as before, only rarer. (SU-4 in this file used
// to assert exactly that behaviour, as if it were fine.) The document is now written FIRST, under a
// uid the server makes up itself, and the account is only made once it is safely stored:
// SU-4 to SU-12 below.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('../support/extractSource');
const { loadFreshModule, makeReq, makeRes } = require('../support/httpHarness');
const { makeMockFirestore } = require('../support/mockFirestore');

const authError = (code) => Object.assign(new Error(code), { code });
const UID_RE = /^[A-Za-z0-9]{28}$/;

// opts (all optional):
//   createUser(u)  - stands in for Firebase Auth making the account; may throw. Default: makes it.
//   getUser(uid)   - stands in for Firebase Auth looking an account up. Default: "auth/user-not-found".
//   failWrite(path, kind) - return true to make that one Firestore write fail.
//   crypto         - replaces node's crypto inside the loaded code (to make the uid predictable).
//   paused         - new sign-ups are paused.
function buildSignup(seed, opts) {
  const o = opts || {};
  const s = readIndexSource();
  const blocks = [
    extractLine(s, "const clip = (v, n) => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '').trim().slice(0, n);", INDEX_JS_PATH),
    extractBetween(s, "const RESERVED_WORDS = ['admin',", '\nconst usernameCheckLimit = rateLimit(', INDEX_JS_PATH),
    extractBetween(s, 'const EMAIL_RE = ', '\n// ---------------------------------------------------------------\n// PERSONAL FEED:', INDEX_JS_PATH),
  ];
  const db = makeMockFirestore(seed || {});
  const asked = [];      // every account createUser() was asked to make, made or not
  const made = [];       // the ones it did make
  const lookedUp = [];   // every uid getUser() was asked about
  const events = [];     // what happened, in order
  db.onWrite = async (path, kind) => {
    events.push(`${kind} ${path}`);
    if (o.failWrite && o.failWrite(path, kind)) throw new Error('simulated Firestore outage');
  };
  const auth = {
    createUser: async (u) => {
      asked.push(u); events.push('createUser');
      const r = o.createUser ? await o.createUser(u) : { uid: u.uid, email: u.email };
      made.push(u);
      return r;
    },
    getUser: async (uid) => {
      lookedUp.push(uid); events.push('getUser');
      if (o.getUser) return o.getUser(uid);
      throw authError('auth/user-not-found');
    },
  };
  const pass = (req, res, next) => next();
  const globals = {
    db, nowMs: () => Date.now(),
    fail: (res, code, msg) => res.status(code).json({ error: msg, message: msg }),
    isNewSignupsPaused: async () => o.paused === true,
    getAuth: () => auth,
    rateLimit: () => pass, dynLimit: (n) => n, userKey: () => 'k', auth: pass,
    countries: require('../../countries'),
    phoneCheck: require('../../phoneCheck'),   // a new number is not proven yet (25 December 2026)
  };
  if (o.crypto) globals.crypto = o.crypto;
  const mod = loadFreshModule(blocks, globals, ['newAccountUid', 'signupAccountExists']);
  const pending = () => [...db._store.entries()].filter(([k]) => k.startsWith('pending_profiles/'));
  return { db, asked, made, lookedUp, events, pending, phoneRoute: mod.routeFor('/api/account/phone', 'POST'),   // (the same address also answers GET since 25 December 2026)
     signup: mod.routeFor('/api/auth/signup'), newAccountUid: mod.newAccountUid, signupAccountExists: mod.signupAccountExists };
}

const good = (extra) => Object.assign({ fullName: 'Amina Yusuf', username: 'Amina_Y', email: 'Amina@Example.com', password: 'longenough1', phone: '0803 123 4567' }, extra || {});
const post = async (m, body) => { const res = makeRes(); await m.signup(makeReq(undefined, body), res); return res; };

describe('POST /api/auth/signup - the chosen name and @username are kept on the server', () => {
  it('SU-1: a successful sign-up leaves pending_profiles/{uid} holding the validated name and @username, under the uid of the account that was made', async () => {
    const m = buildSignup();
    const res = await post(m, good());
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(m.made.length, 1);
    const uid = m.made[0].uid;
    assert.match(uid, UID_RE);
    assert.deepStrictEqual(res._body, { ok: true, uid });
    const p = m.db._store.get(`pending_profiles/${uid}`);
    assert.ok(p, `expected pending_profiles/${uid} to exist`);
    assert.strictEqual(p.fullName, 'Amina Yusuf');
    assert.strictEqual(p.username, 'amina_y', 'the cleaned, lower-case @username - exactly what was checked');
    assert.ok(Math.abs(p.createdAt - Date.now()) < 5000);
    assert.deepStrictEqual(Object.keys(p).sort(), ['createdAt', 'fullName', 'username'], 'only the three fields firestore.rules allows on this document');
    assert.strictEqual(m.pending().length, 1, 'one sign-up, one pending profile');
    assert.deepStrictEqual({ email: m.made[0].email, displayName: m.made[0].displayName }, { email: 'amina@example.com', displayName: 'Amina Yusuf' });
  });

  it('SU-2: nothing else about the person is stored there - no e-mail, no password', async () => {
    const m = buildSignup();
    await post(m, good());
    const everything = JSON.stringify([...m.db._store.entries()]);
    assert.ok(!everything.includes('longenough1'));
    assert.ok(!/example\.com/i.test(everything));
  });

  it('SU-3: a very long name is cut to the 80 characters that document may hold', async () => {
    const m = buildSignup();
    await post(m, good({ fullName: 'A'.repeat(100) }));
    assert.strictEqual(m.pending()[0][1].fullName.length, 80);
  });
});

describe('POST /api/auth/signup - the pending profile is stored FIRST, and a failure is never ignored', () => {
  it('SU-4 (THE BUG this closes): when the pending profile cannot be stored, NO account is made - the person is asked to try again', async () => {
    // It used to be: account made, this one write fails, failure logged and ignored, "ok" sent back -
    // an account whose chosen @username exists nowhere but on the phone that signed up.
    const m = buildSignup({}, { failWrite: (path) => path.startsWith('pending_profiles/') });
    const res = await post(m, good());
    assert.strictEqual(res._status, 503, JSON.stringify(res._body));
    assert.match(res._body.message, /try again/i);
    assert.strictEqual(m.asked.length, 0, 'Firebase Auth must not even have been asked to make an account');
    assert.strictEqual(m.db._store.size, 0);
  });

  it('SU-4b: after that, simply trying again works - and this time the account has its pending profile', async () => {
    let failing = true;
    const m = buildSignup({}, { failWrite: (path) => failing && path.startsWith('pending_profiles/') });
    assert.strictEqual((await post(m, good()))._status, 503);
    failing = false;
    const res = await post(m, good());
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(m.made.length, 1);
    assert.deepStrictEqual(m.pending().map(([k]) => k), [`pending_profiles/${m.made[0].uid}`]);
  });

  it('SU-4c: the order - the pending profile is created before Firebase Auth is asked for the account, under the same uid', async () => {
    const m = buildSignup();
    await post(m, good());
    assert.strictEqual(m.events.length, 3, JSON.stringify(m.events));
    assert.match(m.events[0], /^create pending_profiles\/[A-Za-z0-9]{28}$/);
    assert.strictEqual(m.events[1], `set users/${m.asked[0].uid}/private/profile`, 'the phone number, also before the account');
    assert.strictEqual(m.events[2], 'createUser');
    assert.strictEqual(m.events[0], `create pending_profiles/${m.asked[0].uid}`);
  });

  it('SU-4d: every sign-up gets its own uid', async () => {
    const m = buildSignup();
    await post(m, good());
    await post(m, good({ username: 'bello_m', email: 'bello@example.com' }));
    assert.strictEqual(m.made.length, 2);
    assert.notStrictEqual(m.made[0].uid, m.made[1].uid);
    assert.strictEqual(m.pending().length, 2);
  });

  it('SU-4e: a pending profile that is already there is never written over - sign-up stops and no account is made', async () => {
    // Made to happen here by fixing the random bytes (every byte 0 gives the uid "AAAA..."); in real
    // life two uids meeting is a 1-in-62^28 event. What matters is what the code does if they do.
    const fixed = { randomBytes: (n) => Buffer.alloc(n, 0) };
    const uid = 'A'.repeat(28);
    const theirs = { fullName: 'Somebody Else', username: 'somebody', createdAt: 1 };
    const m = buildSignup({ [`pending_profiles/${uid}`]: theirs }, { crypto: fixed });
    const res = await post(m, good());
    assert.strictEqual(res._status, 503, JSON.stringify(res._body));
    assert.strictEqual(m.asked.length, 0);
    assert.deepStrictEqual(m.db._store.get(`pending_profiles/${uid}`), theirs);
  });
});

describe('POST /api/auth/signup - when the account itself cannot be made', () => {
  it('SU-7: an e-mail address that already has an account - nothing is left behind, and the answer still gives nothing away', async () => {
    const m = buildSignup({}, { createUser: async () => { throw authError('auth/email-already-exists'); } });
    const res = await post(m, good());
    assert.strictEqual(res._status, 409, JSON.stringify(res._body));
    assert.ok(!/already has an account|already registered|in use/i.test(res._body.message));
    assert.strictEqual(m.db._store.size, 0, 'the pending profile written a moment earlier must be removed again');
    assert.strictEqual(m.made.length, 0);
    assert.strictEqual(m.lookedUp.length, 0, 'Firebase said no outright - there is nothing to look up');
    assert.deepStrictEqual(m.events.map((e) => e.split(' ')[0]), ['create', 'set', 'createUser', 'delete', 'delete']);
  });

  it('SU-PH1: a phone number is required, kept in one form (Nigeria\'s as 0 and ten digits, another country\'s as +code) in the private details only; from the Store app no @username is asked', async () => {
    for (const bad of [undefined, '', '12345', '0603 123 4567', '44 7700 900123', '+44 77', '080312345678']) {   // (another country's needs its +: PH-1)
      const m = buildSignup();
      const res = await post(m, good({ phone: bad }));
      assert.deepStrictEqual([res._status, m.asked.length, m.db._store.size], [400, 0, 0], String(bad));
      assert.match(res._body.message, /phone number/);
    }
    for (const [typed, kept] of [['0803 123 4567', '08031234567'], ['+234 803 123 4567', '08031234567'], ['2349061234567', '09061234567'], ['7011234567', '07011234567'], ['+44 7700 900123', '+447700900123'], ['00227 90 12 34 56', '+22790123456']]) {
      const m = buildSignup();
      const res = await post(m, good({ phone: typed }));
      assert.strictEqual(res._status, 200, typed);
      const uid = m.asked[0].uid;
      assert.strictEqual(m.db._store.get(`users/${uid}/private/profile`).phone, kept, typed);
      assert.ok(!('phone' in m.db._store.get(`pending_profiles/${uid}`)), 'not in the pending profile');
      assert.ok(!m.db._store.has(`users/${uid}`), 'never on the public profile');
    }
    // from the Store app: no @username needed - none is kept or claimed
    const st = buildSignup();
    const r = await post(st, good({ username: undefined, app: 'store' }));
    assert.strictEqual(r._status, 200, JSON.stringify(r._body));
    assert.strictEqual(st.db._store.get(`pending_profiles/${st.asked[0].uid}`).username, '');
    // ...while from Salog it still is
    assert.strictEqual((await post(buildSignup(), good({ username: undefined })))._status, 400);
  });

  it('SU-CO1: the country the person lives in, chosen from a list - kept beside the number; one not on the list refused; an app that sends none: the number\'s', async () => {
    const kept = async (extra) => { const m = buildSignup(); const res = await post(m, good(extra)); return [res._status, res._status === 200 ? m.db._store.get(`users/${m.asked[0].uid}/private/profile`).country : res._body.message]; };
    assert.deepStrictEqual(await kept({ country: 'GB', phone: '+44 7700 900123' }), [200, 'GB']);
    assert.deepStrictEqual(await kept({ country: 'gh', phone: '0803 123 4567' }), [200, 'GH'], 'one living in Ghana with a Nigerian number');
    assert.deepStrictEqual(await kept({ phone: '+33 6 12 34 56 78' }), [200, 'FR'], 'none sent (an app from before): the number\'s');
    assert.deepStrictEqual(await kept({}), [200, 'NG']);
    for (const bad of ['XX', 'Nigeria', 'AQ', '12']) {
      const m = buildSignup();
      const res = await post(m, good({ country: bad }));
      assert.deepStrictEqual([res._status, res._body.message, m.asked.length, m.db._store.size], [400, 'Please choose your country.', 0, 0], bad);
    }
    // later, with the number: changed when sent, left as it is when not
    const m = buildSignup({ 'users/u1/private/profile': { phone: '08031234567', country: 'NG' } });
    const call = async (body) => { const res = makeRes(); const req = makeReq(undefined, body); req.uid = 'u1'; await m.phoneRoute(req, res); return res; };
    const moved = await call({ phone: '+447700900123', country: 'GB' });
    assert.deepStrictEqual([moved._status, moved._body.country, m.db._store.get('users/u1/private/profile').country], [200, 'GB', 'GB']);
    await call({ phone: '08031234567' });
    assert.strictEqual(m.db._store.get('users/u1/private/profile').country, 'GB', 'an app from before leaves it');
    assert.strictEqual((await call({ phone: '08031234567', country: 'ZZ' }))._status, 400);
  });

  it('SU-PH2: one\'s own number, added or changed later', async () => {
    const m = buildSignup({ 'users/u1/private/profile': { bankName: 'GTB' } });
    const call = async (phone) => { const res = makeRes(); const req = makeReq(undefined, { phone }); req.uid = 'u1'; await m.phoneRoute(req, res); return res; };
    assert.strictEqual((await call('0803'))._status, 400);
    const ok = await call('+2348051234567');
    assert.deepStrictEqual([ok._status, ok._body.phone], [200, '08051234567']);
    assert.deepStrictEqual([m.db._store.get('users/u1/private/profile').phone, m.db._store.get('users/u1/private/profile').bankName], ['08051234567', 'GTB'], 'the rest kept');
  });

  it('SU-PH3: a new number is not proven yet - the proof of the one before goes, and so does its place among the proven numbers (25 December 2026)', async () => {
    const m = buildSignup({ 'users/u1/private/profile': { phone: '08031234567', phoneVerified: true, phoneVerifiedAt: 5 },
      'phone_owners/+2348031234567': { uid: 'u1' }, 'phone_owners/+2348051234567': { uid: 'u2' } });
    const call = async (phone) => { const res = makeRes(); const req = makeReq(undefined, { phone }); req.uid = 'u1'; await m.phoneRoute(req, res); return res; };
    assert.strictEqual((await call('0803 123 4567'))._status, 200);
    assert.strictEqual(m.db._store.get('users/u1/private/profile').phoneVerified, true, 'the same number written another way: still proven');
    assert.strictEqual((await call('+2348051234567'))._status, 200);
    const p = m.db._store.get('users/u1/private/profile');
    assert.deepStrictEqual([p.phone, p.phoneVerified], ['08051234567', false]);
    assert.strictEqual(m.db._store.get('phone_owners/+2348031234567'), undefined, 'the old number is no longer this account\'s');
    assert.deepStrictEqual(m.db._store.get('phone_owners/+2348051234567'), { uid: 'u2' }, 'the new one stays whoever proved it, until this account proves it');
  });

  for (const [code, status] of [['auth/invalid-password', 400], ['auth/invalid-email', 400], ['auth/uid-already-exists', 500]]) {
    it(`SU-7b: ${code} - also an outright "no": the pending profile is removed, nothing is looked up, the answer is ${status}`, async () => {
      const m = buildSignup({}, { createUser: async () => { throw authError(code); } });
      const res = await post(m, good());
      assert.strictEqual(res._status, status, JSON.stringify(res._body));
      assert.strictEqual(m.db._store.size, 0);
      assert.strictEqual(m.lookedUp.length, 0);
    });
  }

  it('SU-7c: if removing the pending profile fails as well, the person still gets the right answer', async () => {
    const m = buildSignup({}, {
      createUser: async () => { throw authError('auth/email-already-exists'); },
      failWrite: (path, kind) => kind === 'delete',
    });
    const res = await post(m, good());
    assert.strictEqual(res._status, 409, JSON.stringify(res._body));
    assert.strictEqual(m.pending().length, 1, 'left behind - readable by nobody, since no account has that uid');
  });

  it('SU-9: createUser fails without saying whether the account was made (a timeout), and it WAS made - sign-up succeeds and the pending profile stays', async () => {
    const m = buildSignup({}, {
      createUser: async () => { throw Object.assign(new Error('socket hang up'), { code: 'app/network-error' }); },
      getUser: async (uid) => ({ uid, email: 'amina@example.com' }),
    });
    const res = await post(m, good());
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const uid = m.asked[0].uid;
    assert.deepStrictEqual(res._body, { ok: true, uid });
    assert.deepStrictEqual(m.lookedUp, [uid]);
    assert.ok(m.db._store.has(`pending_profiles/${uid}`), 'the account exists, so its pending profile must too');
  });

  it('SU-10: createUser fails the same way and the account was NOT made - the pending profile is removed and the person is asked to try again', async () => {
    const m = buildSignup({}, { createUser: async () => { throw new Error('socket hang up'); } });
    const res = await post(m, good());
    assert.strictEqual(res._status, 500, JSON.stringify(res._body));
    assert.match(res._body.message, /try again/i);
    assert.strictEqual(m.lookedUp.length, 1);
    assert.strictEqual(m.db._store.size, 0);
  });

  it('SU-11: createUser fails and it cannot be found out whether the account exists - the pending profile is LEFT, in case it does', async () => {
    const m = buildSignup({}, {
      createUser: async () => { throw new Error('socket hang up'); },
      getUser: async () => { throw new Error('socket hang up'); },
    });
    const res = await post(m, good());
    assert.strictEqual(res._status, 500, JSON.stringify(res._body));
    const uid = m.asked[0].uid;
    assert.deepStrictEqual(m.db._store.get(`pending_profiles/${uid}`).username, 'amina_y');
    assert.ok(!m.events.some((e) => e.startsWith('delete ')), 'nothing may be deleted while the account might exist');
  });

  it('SU-12: an account found under that uid with a DIFFERENT e-mail address is somebody else\'s - not taken for the new one', async () => {
    const m = buildSignup({}, {
      createUser: async () => { throw new Error('socket hang up'); },
      getUser: async (uid) => ({ uid, email: 'someone.else@example.com' }),
    });
    const res = await post(m, good());
    assert.strictEqual(res._status, 500, JSON.stringify(res._body));
    assert.strictEqual(m.db._store.size, 0);
  });
});

describe('POST /api/auth/signup - a request that is turned down makes nothing and stores nothing', () => {
  for (const [why, body, status] of [
    ['a reserved name', { fullName: 'Salog Support' }, 400],
    ['a reserved name spelt with a look-alike letter', { fullName: 'S' + String.fromCodePoint(0x0430) + 'log Support' }, 400],
    ['a reserved name typed as separate words', { fullName: 'Sa Log Help' }, 400],
    ['a reserved @username', { username: 'salog_help' }, 400],
    ['an @username that is not a valid one', { username: 'a b' }, 400],
    ['a bad e-mail address', { email: 'not-an-email' }, 400],
    ['a short password', { password: 'short' }, 400],
    ['no name at all', { fullName: '   ' }, 400],
  ]) {
    it(`SU-5: ${why} is refused - no account is made and nothing is stored`, async () => {
      const m = buildSignup();
      const res = await post(m, good(body));
      assert.strictEqual(res._status, status, JSON.stringify(res._body));
      assert.strictEqual(m.asked.length, 0);
      assert.strictEqual(m.db._store.size, 0);
      assert.strictEqual(m.events.length, 0, 'not even an attempt to write');
    });
  }

  it('SU-6: an @username somebody already owns is refused before anything is made or stored', async () => {
    const m = buildSignup({ 'usernames/amina_y': { uid: 'someone' } });
    const res = await post(m, good());
    assert.strictEqual(res._status, 409, JSON.stringify(res._body));
    assert.strictEqual(m.asked.length, 0);
    assert.strictEqual(m.pending().length, 0);
    assert.strictEqual(m.events.length, 0);
  });

  it('SU-8: while new sign-ups are paused, nothing is made and nothing is stored', async () => {
    const m = buildSignup({}, { paused: true });
    const res = await post(m, good());
    assert.strictEqual(res._status, 503, JSON.stringify(res._body));
    assert.strictEqual(m.asked.length, 0);
    assert.strictEqual(m.db._store.size, 0);
    assert.strictEqual(m.events.length, 0);
  });
});

describe('newAccountUid() / signupAccountExists() - the two helpers the sign-up route leans on', () => {
  it('SU-13: a uid is 28 characters of A-Z a-z 0-9 - the same shape as the ones Firebase Auth makes up - and no two are alike', () => {
    const { newAccountUid } = buildSignup();
    const seen = new Set();
    for (let i = 0; i < 2000; i++) {
      const uid = newAccountUid();
      assert.match(uid, UID_RE);
      seen.add(uid);
    }
    assert.strictEqual(seen.size, 2000);
  });

  it('SU-14: a random byte of 248 or more is skipped, not folded in (which would make some characters likelier than others)', () => {
    // 62 characters: bytes 0-247 are four full rounds of them. 248-255 would start a fifth, partial one.
    const bytes = [255, 0, 248, 25, 26, 250, 51, 52, 61, 62, 247, 254];
    const kept = bytes.filter((b) => b < 248);                      // 0 25 26 51 52 61 62 247
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    assert.strictEqual(kept.map((b) => alphabet[b % 62]).join(''), 'AZaz09A9');
    const { newAccountUid } = buildSignup({}, { crypto: { randomBytes: (n) => Buffer.from(Array.from({ length: n }, (_, i) => bytes[i % bytes.length])) } });
    const uid = newAccountUid();
    assert.match(uid, UID_RE);
    assert.strictEqual(uid, 'AZaz09A9'.repeat(4).slice(0, 28));
  });

  it('SU-15: signupAccountExists() - yes only for this uid with this e-mail; a clear "no such user" is no; anything else is "could not find out"', async () => {
    const a = buildSignup({}, { getUser: async (uid) => ({ uid, email: 'Amina@Example.com' }) });
    assert.strictEqual(await a.signupAccountExists('u1', 'amina@example.com'), true, 'the stored address is compared without regard to case');
    const b = buildSignup({}, { getUser: async (uid) => ({ uid, email: 'other@example.com' }) });
    assert.strictEqual(await b.signupAccountExists('u1', 'amina@example.com'), false);
    const c = buildSignup();
    assert.strictEqual(await c.signupAccountExists('u1', 'amina@example.com'), false);
    const d = buildSignup({}, { getUser: async () => { throw new Error('socket hang up'); } });
    assert.strictEqual(await d.signupAccountExists('u1', 'amina@example.com'), null);
  });
});
