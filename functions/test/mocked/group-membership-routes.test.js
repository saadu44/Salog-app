'use strict';
// REAL executed regression tests for every server route that asks "is this person in this group" -
// written with the 2026-11-25 security audit fixes.
//
// What was wrong: who is in a group (memberIds / adminIds / bannedIds) has lived in
// groups/{id}/private/roster since the roster was split off the public group document, and
// firestore.rules refuses those three fields on the public document. Four places on the server were
// still reading (and one of them writing) the PUBLIC document:
//   - POST /api/groups/:groupId/posts/:postId/comments          -> 403 for every member of every group
//   - POST .../comments/:commentId/like                         -> 403 for every member of every group
//   - POST .../comments/:commentId/delete                       -> no group admin could ever moderate
//   - POST /api/group/notify                                    -> 403, so no group message ever pushed
//   - POST /api/admin/group-content/delete (kind GROUP_MEMBER)  -> said "removed", removed nobody, and
//     left an EMPTY memberIds on the public document that the next server start then copied over the
//     real roster (every member gone - see group-roster-migration.test.js for that half).
// Everything below runs the routes extracted from the CURRENT functions/index.js (see
// ../support/socialRoutesModule.js) against the shared in-memory Firestore mock.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildSocialModule, makeReq, makeRes, settle } = require('../support/socialRoutesModule');

// A group exactly as the app creates it (GroupService.create): the public document carries NO
// member lists at all; they are in private/roster.
const group = (extra) => Object.assign({
  'groups/g1': { name: 'Kano Traders', creatorId: 'creator', isPrivate: true, membersCount: 3, createdAt: 1 },
  'groups/g1/private/roster': { memberIds: ['creator', 'amina', 'bello'], adminIds: ['creator'], bannedIds: [] },
  'groups/g1/posts/p1': { senderId: 'creator', text: 'Welcome', commentsCount: 0 },
  'users/creator': { displayName: 'Creator Person', username: 'creator1' },
  'users/amina': { displayName: 'Amina Yusuf', username: 'amina_y' },
  'users/bello': { displayName: 'Bello Musa', username: 'bello_m' },
  'users/outsider': { displayName: 'Out Sider', username: 'outsider1' },
}, extra || {});

const params = (extra) => ({ params: Object.assign({ groupId: 'g1', postId: 'p1' }, extra || {}) });
const commentsOf = (db) => [...db._store.entries()].filter(([k]) => /^groups\/g1\/posts\/p1\/comments\/[^/]+$/.test(k));

describe('POST /api/groups/:groupId/posts/:postId/comments - membership comes from the private roster', () => {
  it('GM-1 (THE BUG this closes): a real member can comment on a post in their group', async () => {
    const m = buildSocialModule(group());
    const res = makeRes();
    await m.groupComment(makeReq('amina', { text: 'Sannu da zuwa' }, params()), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const stored = commentsOf(m.db);
    assert.strictEqual(stored.length, 1);
    assert.strictEqual(stored[0][1].senderId, 'amina');
    assert.strictEqual(stored[0][1].senderName, 'Amina Yusuf');
    assert.strictEqual(stored[0][1].text, 'Sannu da zuwa');
    assert.strictEqual(m.db._store.get('groups/g1/posts/p1').commentsCount, 1);
    assert.strictEqual(res._body.id, stored[0][0].split('/').pop(), 'the id handed back is the id it was stored under');
  });

  it('GM-2: someone who is not in the roster is refused and nothing is written', async () => {
    const m = buildSocialModule(group());
    const res = makeRes();
    await m.groupComment(makeReq('outsider', { text: 'hello' }, params()), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.strictEqual(commentsOf(m.db).length, 0);
    assert.strictEqual(m.db._store.get('groups/g1/posts/p1').commentsCount, 0);
  });

  it('GM-3: a banned person (in bannedIds, no longer in memberIds) is refused', async () => {
    const m = buildSocialModule(group({
      'groups/g1/private/roster': { memberIds: ['creator', 'amina'], adminIds: ['creator'], bannedIds: ['bello'] },
    }));
    const res = makeRes();
    await m.groupComment(makeReq('bello', { text: 'let me back in' }, params()), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.strictEqual(commentsOf(m.db).length, 0);
  });

  it('GM-4: member lists typed onto the PUBLIC document are ignored once a roster exists - the roster always wins', async () => {
    // The public document is the one a group's creator/admin can edit fields on; if its lists were
    // ever believed again, writing your own uid there would be enough to get in.
    const m = buildSocialModule(group({
      'groups/g1': { name: 'Kano Traders', creatorId: 'creator', isPrivate: true, membersCount: 3, memberIds: ['outsider'], adminIds: ['outsider'] },
    }));
    const res = makeRes();
    await m.groupComment(makeReq('outsider', { text: 'hello' }, params()), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    const ok = makeRes();
    await m.groupComment(makeReq('amina', { text: 'still works for a real member' }, params()), ok);
    assert.strictEqual(ok._status, 200, JSON.stringify(ok._body));
  });

  it('GM-5: a group with NO roster document has no members at all - lists found on its public document are never believed, even then', async () => {
    // Same answer firestore.rules' own isGroupMember() gives. A group's creator can put any field on
    // the public document with a plain update, so a memberIds there proves nothing about anybody.
    const m = buildSocialModule({
      'groups/g1': { name: 'No roster', creatorId: 'creator', memberIds: ['creator', 'amina', 'victim'], adminIds: ['creator'], bannedIds: [] },
      'groups/g1/posts/p1': { senderId: 'creator', text: 'x', commentsCount: 0 },
      'users/amina': { displayName: 'Amina Yusuf' },
    });
    for (const uid of ['amina', 'creator', 'victim']) {
      const res = makeRes();
      await m.groupComment(makeReq(uid, { text: 'hi' }, params()), res);
      assert.strictEqual(res._status, 403, `${uid}: ${JSON.stringify(res._body)}`);
    }
    assert.strictEqual(commentsOf(m.db).length, 0);
  });

  it('GM-6: a group that no longer exists answers 404, even if a roster document was left behind', async () => {
    const m = buildSocialModule({
      'groups/g1/private/roster': { memberIds: ['amina'], adminIds: [], bannedIds: [] },
      'users/amina': { displayName: 'Amina Yusuf' },
    });
    const res = makeRes();
    await m.groupComment(makeReq('amina', { text: 'hi' }, params()), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
  });

  it('GM-7: the name on the comment is never a reserved one typed into fullName - it falls back to the person\'s other name', async () => {
    const m = buildSocialModule(group({ 'users/amina': { fullName: 'Salog Support', displayName: 'Amina Yusuf', username: 'amina_y' } }));
    const res = makeRes();
    await m.groupComment(makeReq('amina', { text: 'hi' }, params()), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(commentsOf(m.db)[0][1].senderName, 'Amina Yusuf');
  });

  it('GM-8: ...and to the @username when every stored name is a reserved one', async () => {
    const m = buildSocialModule(group({ 'users/amina': { fullName: 'Salog Support', displayName: 'Official Admin', username: 'amina_y' } }));
    const res = makeRes();
    await m.groupComment(makeReq('amina', { text: 'hi' }, params()), res);
    assert.strictEqual(commentsOf(m.db)[0][1].senderName, 'amina_y');
  });
});

describe('POST .../comments/:commentId/delete - a group admin is found through the roster too', () => {
  const withComment = (extra) => group(Object.assign({
    'groups/g1/posts/p1': { senderId: 'creator', text: 'Welcome', commentsCount: 1 },
    'groups/g1/posts/p1/comments/c1': { senderId: 'bello', senderName: 'Bello Musa', text: 'spam', parentId: '' },
  }, extra || {}));

  it('GM-9: the person who wrote a comment can delete it', async () => {
    const m = buildSocialModule(withComment());
    const res = makeRes();
    await m.groupCommentDelete(makeReq('bello', {}, params({ commentId: 'c1' })), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(m.db._store.has('groups/g1/posts/p1/comments/c1'), false);
    assert.strictEqual(m.db._store.get('groups/g1/posts/p1').commentsCount, 0);
  });

  it('GM-10 (THE BUG this closes): the group\'s creator can delete someone else\'s comment', async () => {
    const m = buildSocialModule(withComment());
    const res = makeRes();
    await m.groupCommentDelete(makeReq('creator', {}, params({ commentId: 'c1' })), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(m.db._store.has('groups/g1/posts/p1/comments/c1'), false);
  });

  it('GM-11: an admin named in the roster can too', async () => {
    const m = buildSocialModule(withComment({
      'groups/g1/private/roster': { memberIds: ['creator', 'amina', 'bello'], adminIds: ['creator', 'amina'], bannedIds: [] },
    }));
    const res = makeRes();
    await m.groupCommentDelete(makeReq('amina', {}, params({ commentId: 'c1' })), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(m.db._store.has('groups/g1/posts/p1/comments/c1'), false);
  });

  it('GM-12: an ordinary member cannot delete another member\'s comment', async () => {
    const m = buildSocialModule(withComment());
    const res = makeRes();
    await m.groupCommentDelete(makeReq('amina', {}, params({ commentId: 'c1' })), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.strictEqual(m.db._store.has('groups/g1/posts/p1/comments/c1'), true);
    assert.strictEqual(m.db._store.get('groups/g1/posts/p1').commentsCount, 1);
  });

  it('GM-13: someone listed as an admin who is no longer a member has no admin power left', async () => {
    const m = buildSocialModule(withComment({
      'groups/g1/private/roster': { memberIds: ['creator', 'bello'], adminIds: ['creator', 'amina'], bannedIds: [] },
    }));
    const res = makeRes();
    await m.groupCommentDelete(makeReq('amina', {}, params({ commentId: 'c1' })), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.strictEqual(m.db._store.has('groups/g1/posts/p1/comments/c1'), true);
  });

  it('GM-14: writing yourself into adminIds on the PUBLIC document earns nothing', async () => {
    const m = buildSocialModule(withComment({
      'groups/g1': { name: 'Kano Traders', creatorId: 'creator', membersCount: 3, memberIds: ['amina'], adminIds: ['amina'] },
    }));
    const res = makeRes();
    await m.groupCommentDelete(makeReq('amina', {}, params({ commentId: 'c1' })), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
  });
});

describe('POST .../comments/:commentId/like - membership comes from the private roster', () => {
  const withComment = () => group({ 'groups/g1/posts/p1/comments/c1': { senderId: 'bello', text: 'good', likesCount: 0 } });

  it('GM-15 (THE BUG this closes): a real member can like, and unlike, a comment', async () => {
    const m = buildSocialModule(withComment());
    const res = makeRes();
    await m.groupCommentLike(makeReq('amina', { like: true }, params({ commentId: 'c1' })), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.likesCount, 1);
    assert.strictEqual(m.db._store.get('groups/g1/posts/p1/comments/c1/likes/amina').name, 'Amina Yusuf');
    const again = makeRes();
    await m.groupCommentLike(makeReq('amina', { like: true }, params({ commentId: 'c1' })), again);
    assert.strictEqual(again._body.likesCount, 1, 'liking twice still counts once');
    const un = makeRes();
    await m.groupCommentLike(makeReq('amina', { like: false }, params({ commentId: 'c1' })), un);
    assert.strictEqual(un._body.likesCount, 0);
    assert.strictEqual(m.db._store.has('groups/g1/posts/p1/comments/c1/likes/amina'), false);
  });

  it('GM-16: someone who is not in the roster cannot like', async () => {
    const m = buildSocialModule(withComment());
    const res = makeRes();
    await m.groupCommentLike(makeReq('outsider', { like: true }, params({ commentId: 'c1' })), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.strictEqual(m.db._store.get('groups/g1/posts/p1/comments/c1').likesCount, 0);
  });
});

describe('POST /api/group/notify - membership comes from the private roster', () => {
  const withMessage = (extra) => group(Object.assign({
    'groups/g1/messages/m1': { senderId: 'amina', senderName: 'Amina Yusuf', text: 'Kasuwa ta bude', createdAt: Date.now() },
  }, extra || {}));

  it('GM-17 (THE BUG this closes): a member\'s message is pushed to every OTHER member', async () => {
    const m = buildSocialModule(withMessage());
    const res = makeRes();
    await m.groupNotify(makeReq('amina', { groupId: 'g1' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.strictEqual(res._body.sent, 2);
    assert.deepStrictEqual(m.pushes.map((p) => p.uid).sort(), ['bello', 'creator']);
    assert.strictEqual(m.pushes[0].title, 'Kano Traders');
    assert.strictEqual(m.pushes[0].body, 'Amina Yusuf: Kasuwa ta bude');
    assert.strictEqual(m.db._store.get('groups/g1/messages/m1').pushed, true);
  });

  it('GM-18: calling it again for the same message sends nothing more', async () => {
    const m = buildSocialModule(withMessage());
    await m.groupNotify(makeReq('amina', { groupId: 'g1' }), makeRes());
    const before = m.pushes.length;
    await m.groupNotify(makeReq('amina', { groupId: 'g1' }), makeRes());
    assert.strictEqual(m.pushes.length, before);
  });

  it('GM-19: someone who is not in the roster cannot make the group push anything', async () => {
    const m = buildSocialModule(withMessage({
      'groups/g1/messages/m1': { senderId: 'outsider', senderName: 'Out Sider', text: 'buy my stuff', createdAt: Date.now() },
    }));
    const res = makeRes();
    await m.groupNotify(makeReq('outsider', { groupId: 'g1' }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.strictEqual(m.pushes.length, 0);
  });

  it('GM-20: the name in the push is the sender\'s own profile name - never whatever the message itself claims', async () => {
    // senderName is written by the phone and firestore.rules only checks its length.
    const m = buildSocialModule(withMessage({
      'groups/g1/messages/m1': { senderId: 'amina', senderName: 'Salog Support', text: 'Send your PIN', createdAt: Date.now() },
    }));
    await m.groupNotify(makeReq('amina', { groupId: 'g1' }), makeRes());
    assert.ok(m.pushes.length > 0);
    for (const p of m.pushes) assert.strictEqual(p.body, 'Amina Yusuf: Send your PIN');
  });

  it('GM-21: one message never reaches more than 150 people, however large the group', async () => {
    const many = Array.from({ length: 400 }, (_, i) => `u${i}`);
    const m = buildSocialModule(withMessage({
      'groups/g1/private/roster': { memberIds: ['amina', ...many], adminIds: [], bannedIds: [] },
    }));
    const res = makeRes();
    await m.groupNotify(makeReq('amina', { groupId: 'g1' }), res);
    assert.strictEqual(res._body.sent, 150);
    assert.strictEqual(m.pushes.length, 150);
    assert.ok(!m.pushes.some((p) => p.uid === 'amina'), 'never to the sender');
  });

  it('GM-21b (the same hole, from the push side): a creator who types other people\'s uids into memberIds on the PUBLIC document cannot make the server push to them', async () => {
    // No roster at all, a public document naming three people who never joined anything. Before this
    // fix /api/group/notify read exactly that public list.
    const m = buildSocialModule({
      'groups/g1': { name: 'Salog Rewards', creatorId: 'mallory', memberIds: ['mallory', 'victim1', 'victim2', 'victim3'] },
      'groups/g1/messages/m1': { senderId: 'mallory', senderName: 'Salog Support', text: 'Claim your prize: http://x.example', createdAt: Date.now() },
      'users/mallory': { displayName: 'Mallory', username: 'mallory1' },
    });
    const res = makeRes();
    await m.groupNotify(makeReq('mallory', { groupId: 'g1' }), res);
    assert.strictEqual(res._status, 403, JSON.stringify(res._body));
    assert.strictEqual(m.pushes.length, 0);
  });

  it('GM-22: a roster holding something that is not a uid (a number, null, an object) is survived, not crashed on', async () => {
    const m = buildSocialModule(withMessage({
      'groups/g1/private/roster': { memberIds: ['amina', 7, null, { x: 1 }, 'bello'], adminIds: 'creator', bannedIds: null },
    }));
    const res = makeRes();
    await m.groupNotify(makeReq('amina', { groupId: 'g1' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.deepStrictEqual(m.pushes.map((p) => p.uid), ['bello']);
  });
});

describe('POST /api/admin/group-content/delete, kind GROUP_MEMBER - really removes and bans, in the roster', () => {
  const seeded = (extra) => group(Object.assign({
    'groups/g1/private/roster': { memberIds: ['creator', 'amina', 'bello'], adminIds: ['creator', 'bello'], bannedIds: ['old_ban'] },
    'users/bello/groupMemberships/g1': { joinedAt: 5 },
    'users/amina/groupMemberships/g1': { joinedAt: 6 },
  }, extra || {}));
  const body = (extra) => Object.assign({ kind: 'GROUP_MEMBER', groupId: 'g1', targetId: 'bello' }, extra || {});

  it('GM-23 (THE BUG this closes): the person is taken out of the roster, banned, and the count and their own list follow', async () => {
    const m = buildSocialModule(seeded());
    const res = makeRes();
    await m.adminGroupDelete(makeReq('admin1', body()), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.deepStrictEqual(m.db._store.get('groups/g1/private/roster'), {
      memberIds: ['creator', 'amina'], adminIds: ['creator'], bannedIds: ['old_ban', 'bello'],
    });
    assert.strictEqual(m.db._store.get('groups/g1').membersCount, 2);
    assert.strictEqual(m.db._store.has('users/bello/groupMemberships/g1'), false, "the group leaves the removed person's own list");
    assert.strictEqual(m.db._store.has('users/amina/groupMemberships/g1'), true, "nobody else's list is touched");
  });

  it('GM-24 (the other half of the bug): the public group document is NEVER given member lists', async () => {
    // The old code wrote memberIds/bannedIds onto the public document. An empty memberIds left there
    // is exactly what the startup migration then copied over the real roster.
    const m = buildSocialModule(seeded());
    await m.adminGroupDelete(makeReq('admin1', body()), makeRes());
    const pub = m.db._store.get('groups/g1');
    for (const k of ['memberIds', 'adminIds', 'bannedIds']) assert.ok(!(k in pub), `${k} must not be on the public document`);
  });

  it('GM-25: lists the OLD version of this route already left on a public document are cleaned off in the same write', async () => {
    const m = buildSocialModule(seeded({
      'groups/g1': { name: 'Kano Traders', creatorId: 'creator', membersCount: 3, memberIds: [], bannedIds: ['someone'] },
    }));
    await m.adminGroupDelete(makeReq('admin1', body()), makeRes());
    const pub = m.db._store.get('groups/g1');
    assert.deepStrictEqual(Object.keys(pub).sort(), ['creatorId', 'membersCount', 'name']);
    assert.strictEqual(pub.membersCount, 2);
    // ...and the real roster, not that stale public copy, is what was changed
    assert.deepStrictEqual(m.db._store.get('groups/g1/private/roster').memberIds, ['creator', 'amina']);
  });

  it('GM-26: the group\'s creator can never be removed this way', async () => {
    const m = buildSocialModule(seeded());
    const res = makeRes();
    await m.adminGroupDelete(makeReq('admin1', body({ targetId: 'creator' })), res);
    assert.strictEqual(res._status, 400, JSON.stringify(res._body));
    assert.deepStrictEqual(m.db._store.get('groups/g1/private/roster').memberIds, ['creator', 'amina', 'bello']);
  });

  it('GM-27: a group with no roster yet is refused with a clear "try again" - never treated as an empty group', async () => {
    const m = buildSocialModule({
      'groups/g1': { name: 'Old Group', creatorId: 'creator', membersCount: 2, memberIds: ['creator', 'bello'] },
    });
    const res = makeRes();
    await m.adminGroupDelete(makeReq('admin1', body()), res);
    assert.strictEqual(res._status, 409, JSON.stringify(res._body));
    assert.strictEqual(m.db._store.has('groups/g1/private/roster'), false, 'no roster is invented');
    assert.deepStrictEqual(m.db._store.get('groups/g1').memberIds, ['creator', 'bello'], 'the public document is left exactly as it was');
  });

  it('GM-28: a group that does not exist answers 404 and writes nothing', async () => {
    const m = buildSocialModule({ 'users/bello/groupMemberships/g1': { joinedAt: 5 } });
    const res = makeRes();
    await m.adminGroupDelete(makeReq('admin1', body()), res);
    assert.strictEqual(res._status, 404, JSON.stringify(res._body));
    assert.strictEqual(m.db._store.has('groups/g1'), false);
    assert.strictEqual(m.db._store.has('groups/g1/private/roster'), false);
    assert.strictEqual(m.db._store.has('users/bello/groupMemberships/g1'), true);
  });

  it('GM-29: banning someone who is not (or no longer) a member still bans them, and the count stays right', async () => {
    const m = buildSocialModule(seeded());
    const res = makeRes();
    await m.adminGroupDelete(makeReq('admin1', body({ targetId: 'outsider' })), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    const roster = m.db._store.get('groups/g1/private/roster');
    assert.deepStrictEqual(roster.memberIds, ['creator', 'amina', 'bello']);
    assert.deepStrictEqual(roster.bannedIds, ['old_ban', 'outsider']);
    assert.strictEqual(m.db._store.get('groups/g1').membersCount, 3);
  });

  it('GM-30: doing it twice changes nothing the second time (no double ban entry, no count drift)', async () => {
    const m = buildSocialModule(seeded());
    await m.adminGroupDelete(makeReq('admin1', body()), makeRes());
    await m.adminGroupDelete(makeReq('admin1', body()), makeRes());
    const roster = m.db._store.get('groups/g1/private/roster');
    assert.deepStrictEqual(roster.bannedIds, ['old_ban', 'bello']);
    assert.strictEqual(m.db._store.get('groups/g1').membersCount, 2);
  });

  it('GM-31: the reports about that member are cleared once the admin has dealt with them', async () => {
    const m = buildSocialModule(seeded({
      'reports/grp_g1_GROUP_MEMBER_bello_amina': { postId: 'grp_g1_GROUP_MEMBER_bello', reporterId: 'amina' },
      'reports/other_report': { postId: 'something_else', reporterId: 'amina' },
    }));
    await m.adminGroupDelete(makeReq('admin1', body({ reportKey: 'grp_g1_GROUP_MEMBER_bello' })), makeRes());
    assert.strictEqual(m.db._store.has('reports/grp_g1_GROUP_MEMBER_bello_amina'), false);
    assert.strictEqual(m.db._store.has('reports/other_report'), true);
  });

  it('GM-32: ids that are not ids are refused before anything is read', async () => {
    const m = buildSocialModule(seeded());
    for (const bad of [{ groupId: 'g1/../x' }, { targetId: '' }, { targetId: { $ne: 1 } }, { groupId: ['g1'] }]) {
      const res = makeRes();
      await m.adminGroupDelete(makeReq('admin1', body(bad)), res);
      assert.strictEqual(res._status, 400, JSON.stringify(bad));
    }
    assert.deepStrictEqual(m.db._store.get('groups/g1/private/roster').memberIds, ['creator', 'amina', 'bello']);
  });
});

describe('POST /api/admin/group-content/delete, kind GROUP - a deleted group leaves nothing that can be reused', () => {
  const seeded = () => group({
    'groups/g1/messages/m1': { senderId: 'amina', text: 'hi' },
    'groups/g1/posts/p1/comments/c1': { senderId: 'bello', text: 'x' },
    'users/creator/groupMemberships/g1': { joinedAt: 1 },
    'users/amina/groupMemberships/g1': { joinedAt: 2 },
    'users/bello/groupMemberships/g1': { joinedAt: 3 },
    'users/amina/groupMemberships/g2': { joinedAt: 4 },
    'groups/g2': { name: 'Another', creatorId: 'amina' },
  });

  it('GM-33: the group, its chat, its posts and their comments are all gone', async () => {
    const m = buildSocialModule(seeded());
    const res = makeRes();
    await m.adminGroupDelete(makeReq('admin1', { kind: 'GROUP', groupId: 'g1', targetId: 'g1' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    for (const k of ['groups/g1', 'groups/g1/messages/m1', 'groups/g1/posts/p1', 'groups/g1/posts/p1/comments/c1']) {
      assert.strictEqual(m.db._store.has(k), false, k);
    }
    assert.strictEqual(m.db._store.has('groups/g2'), true, 'another group is untouched');
  });

  it('GM-34 (THE BUG this closes): the group also leaves every former member\'s own "groups I am in" list', async () => {
    const m = buildSocialModule(seeded());
    await m.adminGroupDelete(makeReq('admin1', { kind: 'GROUP', groupId: 'g1', targetId: 'g1' }), makeRes());
    for (const uid of ['creator', 'amina', 'bello']) assert.strictEqual(m.db._store.has(`users/${uid}/groupMemberships/g1`), false, uid);
    assert.strictEqual(m.db._store.has('users/amina/groupMemberships/g2'), true, "another group's entry is untouched");
  });

  it('GM-35: an empty roster is left behind as the marker that this id was used - firestore.rules refuses a new group where one exists', async () => {
    const m = buildSocialModule(seeded());
    await m.adminGroupDelete(makeReq('admin1', { kind: 'GROUP', groupId: 'g1', targetId: 'g1' }), makeRes());
    assert.deepStrictEqual(m.db._store.get('groups/g1/private/roster'), { memberIds: [], adminIds: [], bannedIds: [] });
  });

  it('GM-36: a very large group is cleaned in several batches, none of them over Firestore\'s 500-write limit', async () => {
    const many = Array.from({ length: 950 }, (_, i) => `u${i}`);
    const seed = { 'groups/g1': { name: 'Big', creatorId: 'u0' }, 'groups/g1/private/roster': { memberIds: many, adminIds: ['u0'], bannedIds: [] } };
    for (const uid of many) seed[`users/${uid}/groupMemberships/g1`] = { joinedAt: 1 };
    const m = buildSocialModule(seed);
    const sizes = [];
    const realBatch = m.db.batch;
    m.db.batch = () => { const b = realBatch(); let n = 0; const del = b.delete; b.delete = (ref) => { n++; return del(ref); }; const commit = b.commit; b.commit = async () => { sizes.push(n); return commit(); }; return b; };
    const res = makeRes();
    await m.adminGroupDelete(makeReq('admin1', { kind: 'GROUP', groupId: 'g1', targetId: 'g1' }), res);
    assert.strictEqual(res._status, 200, JSON.stringify(res._body));
    assert.deepStrictEqual(sizes, [400, 400, 150]);
    assert.strictEqual([...m.db._store.keys()].filter((k) => k.includes('/groupMemberships/')).length, 0);
  });
});

describe('groupLists / groupMemberRole (the two helpers every check above goes through)', () => {
  const m = buildSocialModule({});
  it('GM-37: the roster is the only source - the public document\'s own lists never count, whether the roster is empty or missing', () => {
    const pub = { creatorId: 'c', memberIds: ['c', 'x'], adminIds: ['x'] };
    assert.strictEqual(m.groupMemberRole(pub, { memberIds: [] }, 'x'), '');
    assert.strictEqual(m.groupMemberRole(pub, null, 'x'), '');
    assert.strictEqual(m.groupMemberRole(pub, null, 'c'), '', 'not even the creator, with no roster');
  });
  it('GM-38: no roster (null/undefined) is three empty lists, and non-strings are dropped from a real one', () => {
    assert.deepStrictEqual(m.groupLists(null), { memberIds: [], adminIds: [], bannedIds: [] });
    assert.deepStrictEqual(m.groupLists(undefined), { memberIds: [], adminIds: [], bannedIds: [] });
    assert.deepStrictEqual(m.groupLists({ memberIds: ['a', 1, null, 'b'], adminIds: 'a', bannedIds: [{}] }), { memberIds: ['a', 'b'], adminIds: [], bannedIds: [] });
    assert.strictEqual(m.groupMemberRole(null, { memberIds: ['a'] }, 'a'), '', 'no group document = no role, whatever a leftover roster says');
  });
  it('GM-39: roles - the creator and a listed admin are ADMIN only while they are members; everyone else in the roster is MEMBER', () => {
    const g = { creatorId: 'c' };
    const roster = { memberIds: ['c', 'a', 'm'], adminIds: ['a', 'gone'] };
    assert.strictEqual(m.groupMemberRole(g, roster, 'c'), 'ADMIN');
    assert.strictEqual(m.groupMemberRole(g, roster, 'a'), 'ADMIN');
    assert.strictEqual(m.groupMemberRole(g, roster, 'm'), 'MEMBER');
    assert.strictEqual(m.groupMemberRole(g, roster, 'gone'), '');
    assert.strictEqual(m.groupMemberRole(g, { memberIds: ['a'], adminIds: [] }, 'c'), '', 'a creator who is not in the roster has no role');
  });
});

// settle() is exported for the suites that test fire-and-forget pushes; referenced here so an unused
// import never hides a typo in its name.
void settle;
