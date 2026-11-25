'use strict';
// REAL executed regression test for GET /api/users/search in functions/index.js - written as part of
// the "SALOG - FIX USERNAME CLAIM AND PROFILE CREATION BUG" investigation (2026-11-25). This endpoint
// had its own literal "member" fallback for a person with no username yet (`v.username || 'member'`),
// separate from the Room/SharedPreferences "member" placeholder found and fixed in
// SalogRepository.kt/ProfileScreen.kt on the Android side. Fixed to `v.username || ''`, matching the
// two other response builders already in this same file (lines near 2956 and 6305) that already used
// '' for exactly this case.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildUsersSearchRouteModule, searchReq, makeRes } = require('../support/usersSearchRouteModule');

describe('GET /api/users/search', () => {
  it('SEARCH-1: a person with no username yet comes back with an empty username, never the word "member"', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/blankuser': { displayName: 'Blank User', bio: 'hello there' },
    });
    const res = makeRes();
    await search(searchReq('me', ''), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const found = res._body.users.find((u) => u.id === 'blankuser');
    assert.ok(found, 'expected blankuser to be in the results');
    assert.strictEqual(found.username, '');
  });

  it('SEARCH-2: an explicitly blank username field (not just a missing one) also comes back empty, never "member"', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/blankuser2': { username: '', displayName: 'Also Blank', bio: '' },
    });
    const res = makeRes();
    await search(searchReq('me', ''), res);
    const found = res._body.users.find((u) => u.id === 'blankuser2');
    assert.ok(found, 'expected blankuser2 to be in the results');
    assert.strictEqual(found.username, '');
  });

  it('SEARCH-3: a person with a real username keeps it exactly', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/realuser': { username: 'saadu123', displayName: 'Saadu', bio: '' },
    });
    const res = makeRes();
    await search(searchReq('me', ''), res);
    const found = res._body.users.find((u) => u.id === 'realuser');
    assert.ok(found, 'expected realuser to be in the results');
    assert.strictEqual(found.username, 'saadu123');
  });

  it('SEARCH-4: the searching person themselves is excluded from their own results', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/me': { username: 'me123', displayName: 'Me' },
    });
    const res = makeRes();
    await search(searchReq('me', ''), res);
    assert.strictEqual(res._body.users.find((u) => u.id === 'me'), undefined);
  });

  // Security audit 2026-11-25: firestore.rules checked displayName and username against the reserved
  // words but never fullName, and this route fell back to fullName - so an account with
  // fullName "Salog Support" showed up in search under exactly that name.
  it('SEARCH-5 (THE BUG this closes): a reserved name written into fullName never comes back as that person\'s name', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/faker': { username: 'john_22', fullName: 'Salog Support', bio: '' },
    });
    const res = makeRes();
    await search(searchReq('me', ''), res);
    const found = res._body.users.find((u) => u.id === 'faker');
    assert.ok(found, 'expected faker to be in the results');
    assert.strictEqual(found.displayName, 'Salog Member');
    assert.strictEqual(found.username, 'john_22');
  });

  it('SEARCH-6: a reserved displayName is skipped and the person\'s other, ordinary name is shown instead', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/mixed': { username: 'mixed1', displayName: 'Official Admin', fullName: 'Amina Yusuf' },
    });
    const res = makeRes();
    await search(searchReq('me', ''), res);
    assert.strictEqual(res._body.users.find((u) => u.id === 'mixed').displayName, 'Amina Yusuf');
  });

  it('SEARCH-7: an account Salog itself verified keeps its own name, even one containing such a word', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/biz': { username: 'kanosec', displayName: 'Kano Security Services', isVerified: true },
    });
    const res = makeRes();
    await search(searchReq('me', ''), res);
    const found = res._body.users.find((u) => u.id === 'biz');
    assert.strictEqual(found.displayName, 'Kano Security Services');
    assert.strictEqual(found.isVerified, true);
  });

  it('SEARCH-8: isVerified must be the real boolean the server sets - a look-alike value earns no trust', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/fake1': { username: 'fake1', displayName: 'Salog Official', isVerified: 'true' },
      'users/fake2': { username: 'fake2', displayName: 'Salog Official', isVerified: 1 },
    });
    const res = makeRes();
    await search(searchReq('me', ''), res);
    for (const id of ['fake1', 'fake2']) {
      const found = res._body.users.find((u) => u.id === id);
      assert.strictEqual(found.displayName, 'Salog Member', id);
      assert.strictEqual(found.isVerified, false, id);
    }
  });

  it('SEARCH-9: an ordinary name is shown exactly as before', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/plain': { username: 'plain1', displayName: 'Musa Ibrahim', fullName: 'Musa I.' },
    });
    const res = makeRes();
    await search(searchReq('me', ''), res);
    assert.strictEqual(res._body.users.find((u) => u.id === 'plain').displayName, 'Musa Ibrahim');
  });
});
