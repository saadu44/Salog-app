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
});
