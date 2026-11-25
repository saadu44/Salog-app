'use strict';
// REAL executed regression test for GET /api/username/available and POST /api/username/claim in
// functions/index.js - the server-side transaction that is, and must remain, the ONLY place a
// username is ever assigned to a user. Written in response to ChatGPT's "SALOG SECURITY FIX -
// USERNAME OWNERSHIP & DUPLICATE USERNAME VULNERABILITY" report (2026-11-25): the real vulnerability
// was that the Android app and firestore.rules let a client write users/{uid}.username directly,
// bypassing this transaction entirely (see firestore.rules' new ownsUsername() check and the
// AuthViewModel.kt/SalogRepository.kt fixes). This suite does not change anything here - it exists to
// prove the backend half ChatGPT asked to have "preserved, not weakened" was already correct, and to
// guard it against ever regressing.
// Extracted byte-for-byte from the CURRENT functions/index.js (see ../support/usernameRouteModule.js).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildUsernameRouteModule, claimReq, availableReq, makeRes } = require('../support/usernameRouteModule');

describe('POST /api/username/claim', () => {
  it('CLAIM-1: a brand-new username is claimed, written to usernames/{name} and users/{uid}.username', async () => {
    const { claim, db } = buildUsernameRouteModule({ 'users/newguy': {} });
    const res = makeRes();
    await claim(claimReq('newguy', 'newguy123', false), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.username, 'newguy123');
    const c = await db.doc('usernames/newguy123').get();
    assert.strictEqual(c.exists, true);
    assert.strictEqual(c.data().uid, 'newguy');
    const u = await db.doc('users/newguy').get();
    assert.strictEqual(u.data().username, 'newguy123');
  });

  it('CLAIM-2: auto=false fails with "taken" and changes nothing when another uid already owns the name', async () => {
    const seed = { 'usernames/saadu': { uid: 'userA' }, 'users/userA': { username: 'saadu' }, 'users/userB': { username: 'oldname' } };
    const { claim, db } = buildUsernameRouteModule(seed);
    const res = makeRes();
    await claim(claimReq('userB', 'saadu', false), res);
    assert.strictEqual(res._status, 409, JSON.stringify(res._body));
    assert.match((res._body.message || res._body.error || '').toLowerCase(), /taken/);
    // Nothing changed: userA still owns it, userB's profile is untouched.
    const c = await db.doc('usernames/saadu').get();
    assert.strictEqual(c.data().uid, 'userA');
    const uB = await db.doc('users/userB').get();
    assert.strictEqual(uB.data().username, 'oldname');
  });

  it('CLAIM-3: auto=true adds digits and succeeds when the wanted name is taken by someone else', async () => {
    const seed = { 'usernames/saadu': { uid: 'userA' }, 'users/userB': {} };
    const { claim, db } = buildUsernameRouteModule(seed);
    const res = makeRes();
    await claim(claimReq('userB', 'saadu', true), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.notStrictEqual(res._body.username, 'saadu');
    assert.match(res._body.username, /^saadu\d+$/);
    // The original owner (userA) is completely undisturbed.
    const c = await db.doc('usernames/saadu').get();
    assert.strictEqual(c.data().uid, 'userA');
    const uB = await db.doc('users/userB').get();
    assert.strictEqual(uB.data().username, res._body.username);
  });

  it('CLAIM-4: auto=true claims the exact wanted name, with no suffix, when it is free', async () => {
    const { claim } = buildUsernameRouteModule({ 'users/newguy': {} });
    const res = makeRes();
    await claim(claimReq('newguy', 'cleanname', true), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.username, 'cleanname');
  });

  it('CLAIM-5: claiming a new name deletes the caller\'s OWN old usernames/{oldName} reservation', async () => {
    const seed = { 'usernames/oldname': { uid: 'userA' }, 'users/userA': { username: 'oldname' } };
    const { claim, db } = buildUsernameRouteModule(seed);
    const res = makeRes();
    await claim(claimReq('userA', 'newname', false), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const old = await db.doc('usernames/oldname').get();
    assert.strictEqual(old.exists, false, 'old reservation must be deleted once the same user moves to a new name');
    const fresh = await db.doc('usernames/newname').get();
    assert.strictEqual(fresh.data().uid, 'userA');
  });

  it('CLAIM-6: an old reservation owned by a DIFFERENT uid is never deleted (corrupted users/{uid}.username is left alone)', async () => {
    // Simulates exactly the historical bug: userB's profile document was once written with
    // "oldname" directly (bypassing the claim transaction), but usernames/oldname was never
    // actually reassigned to userB - it still belongs to userA. Claiming a fresh name for userB
    // must not delete userA's real, legitimate reservation.
    const seed = {
      'usernames/oldname': { uid: 'userA' },
      'users/userA': { username: 'oldname' },
      'users/userB': { username: 'oldname' },
    };
    const { claim, db } = buildUsernameRouteModule(seed);
    const res = makeRes();
    await claim(claimReq('userB', 'brandnew', false), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const old = await db.doc('usernames/oldname').get();
    assert.strictEqual(old.exists, true, 'must not delete a reservation that belongs to someone else');
    assert.strictEqual(old.data().uid, 'userA');
  });

  it('CLAIM-7: a missing/inconsistent old reservation document does not crash the claim', async () => {
    // users/{uid}.username says "ghostname" but usernames/ghostname was never created (or was
    // already removed by some other path) - the transaction must tolerate this, not throw.
    const { claim, db } = buildUsernameRouteModule({ 'users/userA': { username: 'ghostname' } });
    const res = makeRes();
    await claim(claimReq('userA', 'realname', false), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const fresh = await db.doc('usernames/realname').get();
    assert.strictEqual(fresh.data().uid, 'userA');
  });

  it('CLAIM-8: re-claiming your own current username is a safe no-op, not a self-deletion', async () => {
    const seed = { 'usernames/saadu': { uid: 'userA' }, 'users/userA': { username: 'saadu' } };
    const { claim, db } = buildUsernameRouteModule(seed);
    const res = makeRes();
    await claim(claimReq('userA', 'saadu', false), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.username, 'saadu');
    const c = await db.doc('usernames/saadu').get();
    assert.strictEqual(c.exists, true);
    assert.strictEqual(c.data().uid, 'userA');
  });

  it('CLAIM-9: an invalid username (too short, bad characters) is rejected before any write', async () => {
    const { claim, db } = buildUsernameRouteModule({ 'users/userA': {} });
    const res = makeRes();
    await claim(claimReq('userA', 'a!', false), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
    assert.strictEqual((await db.doc('usernames/a!').get()).exists, false);
  });

  it('CLAIM-10: a reserved word embedded in the name is rejected (e.g. an admin impersonation attempt)', async () => {
    const { claim } = buildUsernameRouteModule({ 'users/userA': {} });
    const res = makeRes();
    await claim(claimReq('userA', 'salog_official_1', false), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
  });

  it('CLAIM-11: the submitted username is normalized (leading @, uppercase) the same way available-check does', async () => {
    const { claim, db } = buildUsernameRouteModule({ 'users/userA': {} });
    const res = makeRes();
    await claim(claimReq('userA', '@SaaduTheGreat', false), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.username, 'saaduthegreat');
    assert.strictEqual((await db.doc('usernames/saaduthegreat').get()).exists, true);
  });
});

describe('GET /api/username/available', () => {
  it('AVAIL-1: an unclaimed, valid name is reported available', async () => {
    const { available } = buildUsernameRouteModule({});
    const res = makeRes();
    await available(availableReq('anyone', 'freshname'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.valid, true);
    assert.strictEqual(res._body.available, true);
  });

  it('AVAIL-2: a claimed name is reported unavailable, even to the person asking', async () => {
    const { available } = buildUsernameRouteModule({ 'usernames/saadu': { uid: 'userA' } });
    const res = makeRes();
    await available(availableReq('userB', 'saadu'), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.available, false);
  });

  it('AVAIL-3: an invalid name is reported as neither valid nor available, without touching Firestore', async () => {
    const { available, db } = buildUsernameRouteModule({});
    const res = makeRes();
    await available(availableReq('anyone', 'ab'), res);
    assert.strictEqual(res._body.valid, false);
    assert.strictEqual(res._body.available, false);
    assert.strictEqual(db._store.size, 0, 'an invalid name must short-circuit before any doc read');
  });
});
