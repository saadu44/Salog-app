'use strict';
// REAL executed regression tests for what POST /api/account/delete used to leave behind (2026-11-25
// security audit): any extra @username reservation naming the account, the name/@username held
// since sign-up (pending_profiles/{uid}), and the person's uid in the member list, admin list and
// member count of every group they had joined. The route is extracted byte-for-byte from the CURRENT
// functions/index.js (../support/accountDeleteModule.js); unlike account-delete-pagination.test.js,
// these run it against the shared in-memory Firestore mock, because they need real transactions and
// real collection queries. R2, Firebase Auth and the rate limiter are stand-ins.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildAccountDeleteModule } = require('../support/accountDeleteModule');
const { makeMockFirestore } = require('../support/mockFirestore');
const { makeReq, makeRes } = require('../support/httpHarness');
const { readIndexSource, extractBetween, extractLine, INDEX_JS_PATH } = require('../support/extractSource');

// The real okId / groupRosterRef / groupLists, from the current index.js (the route calls them).
function realHelpers(db) {
  const s = readIndexSource();
  const src = [
    extractLine(s, "const okId = (s) => typeof s === 'string' &&", INDEX_JS_PATH),
    extractBetween(s, 'function groupRosterRef(groupId) {', '\n// [g] is the public group document', INDEX_JS_PATH),
    'return { okId, groupRosterRef, groupLists };',
  ].join('\n');
  return new Function('db', src)(db);
}

function build(seed) {
  const db = makeMockFirestore(seed);
  const deletedAuth = [];
  const { handler } = buildAccountDeleteModule(db, Object.assign(realHelpers(db), {
    usernameOk: (u) => /^[a-z0-9_.]{3,20}$/.test(u),
    getAuth: () => ({ deleteUser: async (uid) => { deletedAuth.push(uid); } }),
  }));
  return { db, handler, deletedAuth };
}

const base = (extra) => Object.assign({
  'users/amina': { displayName: 'Amina Yusuf', username: 'amina_y' },
  'users/amina/private/profile': { email: 'a@example.com' },
  'usernames/amina_y': { uid: 'amina' },
}, extra || {});

describe('POST /api/account/delete - nothing naming the account is left behind', () => {
  it('AD-1: the account is deleted as before - profile, private data, the @name on it, and the sign-in itself', async () => {
    const { db, handler, deletedAuth } = build(base());
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    assert.deepStrictEqual(res._body, { ok: true });
    assert.strictEqual(db._store.has('users/amina'), false);
    assert.strictEqual(db._store.has('users/amina/private/profile'), false);
    assert.strictEqual(db._store.has('usernames/amina_y'), false);
    assert.deepStrictEqual(deletedAuth, ['amina']);
  });

  it('AD-2 (THE BUG this closes): a second @name still reserved for the account is freed too - not only the one on the profile', async () => {
    const { db, handler } = build(base({
      'usernames/amina_old': { uid: 'amina' },          // e.g. left by an interrupted rename
      'usernames/someone_else': { uid: 'bello' },
    }));
    await handler(makeReq('amina', {}), makeRes());
    assert.strictEqual(db._store.has('usernames/amina_old'), false);
    assert.strictEqual(db._store.has('usernames/amina_y'), false);
    assert.strictEqual(db._store.has('usernames/someone_else'), true, "another person's name is never touched");
  });

  it('AD-3: a reservation is freed even when the profile carries no username at all', async () => {
    const { db, handler } = build({ 'users/amina': { displayName: 'Amina' }, 'usernames/amina_y': { uid: 'amina' } });
    await handler(makeReq('amina', {}), makeRes());
    assert.strictEqual(db._store.has('usernames/amina_y'), false);
  });

  it('AD-4 (THE BUG this closes): the name/@username held since sign-up is deleted', async () => {
    const { db, handler } = build(base({
      'pending_profiles/amina': { fullName: 'Amina Yusuf', username: 'amina_y', createdAt: 1 },
      'pending_profiles/bello': { fullName: 'Bello', username: 'bello_m', createdAt: 1 },
    }));
    await handler(makeReq('amina', {}), makeRes());
    assert.strictEqual(db._store.has('pending_profiles/amina'), false);
    assert.strictEqual(db._store.has('pending_profiles/bello'), true);
  });

  it('AD-5 (THE BUG this closes): the person is taken out of every group they had joined - member list, admin list and count', async () => {
    const { db, handler } = build(base({
      'users/amina/groupMemberships/g1': { joinedAt: 1 },
      'users/amina/groupMemberships/g2': { joinedAt: 2 },
      'groups/g1': { name: 'One', creatorId: 'creator', membersCount: 3 },
      'groups/g1/private/roster': { memberIds: ['creator', 'amina', 'bello'], adminIds: ['creator', 'amina'], bannedIds: ['x'] },
      'groups/g2': { name: 'Two', creatorId: 'bello', membersCount: 2 },
      'groups/g2/private/roster': { memberIds: ['bello', 'amina'], adminIds: ['bello'], bannedIds: [] },
    }));
    await handler(makeReq('amina', {}), makeRes());
    assert.deepStrictEqual(db._store.get('groups/g1/private/roster'), { memberIds: ['creator', 'bello'], adminIds: ['creator'], bannedIds: ['x'] });
    assert.strictEqual(db._store.get('groups/g1').membersCount, 2);
    assert.deepStrictEqual(db._store.get('groups/g2/private/roster').memberIds, ['bello']);
    assert.strictEqual(db._store.get('groups/g2').membersCount, 1);
    assert.strictEqual(db._store.has('users/amina/groupMemberships/g1'), false, 'their own list goes with the rest of users/{uid}');
  });

  it('AD-6: a group they CREATED is left exactly as it is (its creator cannot be taken out of it)', async () => {
    const roster = { memberIds: ['amina', 'bello'], adminIds: ['amina'], bannedIds: [] };
    const { db, handler } = build(base({
      'users/amina/groupMemberships/mine': { joinedAt: 1 },
      'groups/mine': { name: 'Mine', creatorId: 'amina', membersCount: 2 },
      'groups/mine/private/roster': roster,
    }));
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    assert.deepStrictEqual(res._body, { ok: true });
    assert.deepStrictEqual(db._store.get('groups/mine/private/roster'), roster);
    assert.strictEqual(db._store.get('groups/mine').membersCount, 2);
  });

  it('AD-7: the "groups I am in" list is the person\'s own to write - an entry for a group they are NOT really in changes nothing there', async () => {
    const roster = { memberIds: ['creator', 'bello'], adminIds: ['creator'], bannedIds: [] };
    const { db, handler } = build(base({
      'users/amina/groupMemberships/notmine': { joinedAt: 1 },
      'users/amina/groupMemberships/gone': { joinedAt: 1 },       // a group that no longer exists
      'groups/notmine': { name: 'Not mine', creatorId: 'creator', membersCount: 2 },
      'groups/notmine/private/roster': roster,
    }));
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    assert.deepStrictEqual(res._body, { ok: true });
    assert.deepStrictEqual(db._store.get('groups/notmine/private/roster'), roster);
    assert.strictEqual(db._store.get('groups/notmine').membersCount, 2);
    assert.strictEqual(db._store.has('groups/gone'), false, 'nothing is created for a group that is gone');
  });

  it('AD-8: a problem with one group never stops the account itself from being deleted', async () => {
    const { db, handler, deletedAuth } = build(base({
      'users/amina/groupMemberships/g1': { joinedAt: 1 },
      'groups/g1': { name: 'One', creatorId: 'creator', membersCount: 2 },
      'groups/g1/private/roster': { memberIds: ['creator', 'amina'], adminIds: ['creator'], bannedIds: [] },
    }));
    const realTx = db.runTransaction;
    db.runTransaction = async () => { throw new Error('simulated contention'); };
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    db.runTransaction = realTx;
    assert.deepStrictEqual(res._body, { ok: true });
    assert.strictEqual(db._store.has('users/amina'), false);
    assert.deepStrictEqual(deletedAuth, ['amina']);
  });

  it('AD-9: the money-safety stops are untouched - an open order still refuses the deletion, and then nothing at all is removed', async () => {
    const { db, handler, deletedAuth } = build(base({
      'orders/o1': { buyerId: 'amina', sellerId: 'bello', status: 'SHIPPED' },
      'pending_profiles/amina': { fullName: 'Amina', username: 'amina_y', createdAt: 1 },
      'users/amina/groupMemberships/g1': { joinedAt: 1 },
      'groups/g1': { name: 'One', creatorId: 'creator', membersCount: 2 },
      'groups/g1/private/roster': { memberIds: ['creator', 'amina'], adminIds: ['creator'], bannedIds: [] },
    }));
    const res = makeRes();
    await handler(makeReq('amina', {}), res);
    assert.strictEqual(res._status, 409, JSON.stringify(res._body));
    assert.strictEqual(db._store.has('users/amina'), true);
    assert.strictEqual(db._store.has('usernames/amina_y'), true);
    assert.strictEqual(db._store.has('pending_profiles/amina'), true);
    assert.deepStrictEqual(db._store.get('groups/g1/private/roster').memberIds, ['creator', 'amina']);
    assert.deepStrictEqual(deletedAuth, []);
  });

  it('AD-10: a sign-in that is not recent is still refused before anything is looked at', async () => {
    const { db, handler } = build(base());
    const res = makeRes();
    await handler(makeReq('amina', {}, { claims: { auth_time: Math.floor(Date.now() / 1000) - 3600 } }), res);
    assert.strictEqual(res._status, 401, JSON.stringify(res._body));
    assert.strictEqual(db._store.has('users/amina'), true);
  });
});
