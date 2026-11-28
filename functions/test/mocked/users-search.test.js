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

  // 28 November 2026. A name was looked for only among the 60 accounts the second read happens to
  // return; with more people than that, most could not be found by name at all.
  it('SEARCH-10: a person is found by the start of their name among everybody, however it was typed - also when 60 other accounts come first', async () => {
    const seed = {};
    for (let i = 0; i < 70; i++) seed[`users/a${String(i).padStart(3, '0')}`] = { username: `filler${i}`, displayName: `Filler ${i}` };
    seed['users/zmusa'] = { username: 'mi_2001', displayName: 'Musa Ibrahim' };
    seed['users/zlow'] = { username: 'low_1', displayName: 'musa lowercase' };
    const { search } = buildUsersSearchRouteModule(seed);
    const ids = async (q) => { const res = makeRes(); await search(searchReq('me', q), res); return res._body.users.map((u) => u.id); };
    assert.ok((await ids('musa ib')).includes('zmusa'), 'typed small, the name is written with capitals');
    assert.ok((await ids('MUSA IB')).includes('zmusa'));
    assert.ok((await ids('musa')).includes('zlow'), 'a name written small is found as typed');
    assert.ok(!(await ids('zainab')).includes('zmusa'));
  });

  it('SEARCH-11: a banned account is not found, nor anyone on either side of a block with the person searching', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/ok': { username: 'ok1', displayName: 'Good Person' },
      'users/ban': { username: 'ban1', displayName: 'Banned Person', banned: true },
      'users/iblocked': { username: 'ib1', displayName: 'I Blocked' },
      'users/blockedme': { username: 'bm1', displayName: 'Blocked Me' },
      'users/me/private/blocks': { ids: ['iblocked'] },
      'users/blockedme/private/blocks': { ids: ['me'] },
    });
    for (const q of ['', 'person', 'ban1', 'ib1', 'bm1', 'Blocked']) {
      const res = makeRes();
      await search(searchReq('me', q), res);
      const ids = res._body.users.map((u) => u.id);
      for (const hidden of ['ban', 'iblocked', 'blockedme']) assert.ok(!ids.includes(hidden), `${hidden} for "${q}"`);
      if (q === '' || q === 'person') assert.ok(ids.includes('ok'), q);
    }
    // a look-alike of the mark does not hide anybody
    const odd = buildUsersSearchRouteModule({ 'users/x': { username: 'x1', displayName: 'X', banned: 'true' } });
    const res = makeRes(); await odd.search(searchReq('me', ''), res);
    assert.ok(res._body.users.some((u) => u.id === 'x'));
  });

  it('SEARCH-12: a cover saved inside the profile is not sent with the list; one that is an address is', async () => {
    const { search } = buildUsersSearchRouteModule({
      'users/big': { username: 'big1', displayName: 'Big', coverUrl: 'data:image/jpeg;base64,' + 'A'.repeat(5000) },
      'users/web': { username: 'web1', displayName: 'Web', coverUrl: 'https://pub-x.r2.dev/images/web/202611/aa.jpg' },
    });
    const res = makeRes(); await search(searchReq('me', ''), res);
    assert.strictEqual(res._body.users.find((u) => u.id === 'big').coverUrl, '');
    // nor a whole bio, however long the profile's own is: a line of it
    const long = buildUsersSearchRouteModule({ 'users/wordy': { username: 'wordy1', displayName: 'Wordy', bio: 'b'.repeat(5000) }, 'users/short': { username: 'short1', displayName: 'Short', bio: 'Tailor in Aba' } });
    const r2 = makeRes(); await long.search(searchReq('me', ''), r2);
    assert.strictEqual(r2._body.users.find((u) => u.id === 'wordy').bio.length, 300);
    assert.strictEqual(r2._body.users.find((u) => u.id === 'short').bio, 'Tailor in Aba');
    assert.strictEqual(res._body.users.find((u) => u.id === 'web').coverUrl, 'https://pub-x.r2.dev/images/web/202611/aa.jpg');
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
