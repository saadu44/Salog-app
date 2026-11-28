'use strict';
// BEFORE and AFTER, on a real emulator: each case below is run twice - once against firestore.rules
// exactly as it was before the 2026-11-25 security audit fixes (the file that was live), and once
// against the file as it is now. A case states what happened before and what happens now; if either
// half does not hold, the test fails. So this file is both the proof that each problem was real (not
// a reading of the rules, an actual write accepted or refused by Firestore's own rules engine) and
// the proof that it is closed.
//
// The old file is not kept in the repository as a second copy - the CI job writes it out of git
// history and passes its path in OLD_RULES_FILE. The commit it is read from is 07eda1f: main as it
// stood when these fixes were written, which is the rules file that was live at the time. (A commit
// on main itself, so it stays reachable however later pull requests are merged.)
// Without it the "before" half is skipped, loudly, and only the "after" half runs.
const { describe, it, before, after, beforeEach } = require('node:test');
const { assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { doc, setDoc, updateDoc, deleteDoc, writeBatch, arrayUnion, getDocs, query, collectionGroup, where, limit } = require('firebase/firestore');
const fs = require('node:fs');
const h = require('./helpers');

const ALLOWED = 'allowed', REFUSED = 'refused';

const profile = (uid, extra) => Object.assign({ userId: uid, fullName: 'John Okafor', displayName: 'John Okafor', createdAt: Date.now() }, extra || {});
const roster1 = (uid) => ({ memberIds: [uid], adminIds: [uid], bannedIds: [] });

// kind: 'hole'  = something that should never have been accepted, and was.
//       'bug'   = something the app legitimately does, that was being refused.
const CASES = [
  {
    id: 'BA-1', kind: 'bug', was: REFUSED, now: ALLOWED,
    what: 'blocking a person for the first time, an hour after signing in',
    attempt: (env) => setDoc(doc(h.stale(env, 'amina'), 'users/amina/private/blocks'), { ids: arrayUnion('mallory') }, { merge: true }),
  },
  {
    id: 'BA-2', kind: 'bug', was: REFUSED, now: ALLOWED,
    what: 'saving a delivery address for the first time, an hour after signing in',
    attempt: (env) => setDoc(doc(h.stale(env, 'amina'), 'users/amina/private/address_a1'), { id: 'a1', recipientName: 'Amina', street: '1 Zoo Rd', city: 'Kano' }),
  },
  {
    id: 'BA-3', kind: 'bug', was: REFUSED, now: ALLOWED,
    what: 'deleting a saved delivery address, an hour after signing in',
    seed: { 'users/amina/private/address_a1': { id: 'a1', street: '1 Zoo Rd' } },
    attempt: (env) => deleteDoc(doc(h.stale(env, 'amina'), 'users/amina/private/address_a1')),
  },
  {
    id: 'BA-4', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'a profile whose fullName is "Salog Support"',
    attempt: (env) => setDoc(doc(h.stale(env, 'faker'), 'users/faker'), profile('faker', { fullName: 'Salog Support' })),
  },
  {
    id: 'BA-5', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'a displayName of "Salog", a line break, then "Support"',
    attempt: (env) => setDoc(doc(h.stale(env, 'faker'), 'users/faker'), profile('faker', { displayName: 'Salog\nSupport' })),
  },
  {
    id: 'BA-6', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'anybody signed in setting any group\'s member count to 999,999 (the Discover list is sorted by it)',
    seed: h.seededGroup('g1', 'creator', ['bello']),
    attempt: (env) => updateDoc(doc(h.stale(env, 'mallory'), 'groups/g1'), { membersCount: 999999 }),
  },
  {
    id: 'BA-7', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'the admin of any group writing that group into a stranger\'s own "groups I am in" list',
    seed: h.seededGroup('g_evil', 'mallory', []),
    attempt: (env) => setDoc(doc(h.stale(env, 'mallory'), 'users/victim/groupMemberships/g_evil'), { joinedAt: Date.now() }),
  },
  {
    id: 'BA-8', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'a group\'s creator adding people who never asked to join to its roster',
    seed: h.seededGroup('g_evil', 'mallory', []),
    attempt: (env) => {
      const db = h.stale(env, 'mallory');
      const b = writeBatch(db);
      b.update(doc(db, 'groups/g_evil/private/roster'), { memberIds: ['mallory', 'victim1', 'victim2'] });
      b.update(doc(db, 'groups/g_evil'), { membersCount: 3 });
      return b.commit();
    },
  },
  {
    id: 'BA-9', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'a group\'s creator typing other people\'s uids into memberIds on the PUBLIC group document',
    seed: h.seededGroup('g_evil', 'mallory', []),
    attempt: (env) => updateDoc(doc(h.stale(env, 'mallory'), 'groups/g_evil'), { memberIds: ['mallory', 'victim1', 'victim2'] }),
  },
  {
    id: 'BA-10', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'a group made with no roster at all',
    attempt: (env) => setDoc(doc(h.stale(env, 'mallory'), 'groups/g_bare'), h.groupData('mallory')),
  },
  {
    id: 'BA-11', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'a new group made under the id of a deleted one, whose former members still have that id in their lists',
    seed: { 'groups/g_old/private/roster': { memberIds: ['creator', 'amina', 'bello'], adminIds: ['creator'], bannedIds: [] }, 'users/amina/groupMemberships/g_old': { joinedAt: 1 } },
    attempt: (env) => setDoc(doc(h.stale(env, 'mallory'), 'groups/g_old'), h.groupData('mallory')),
  },
  {
    id: 'BA-12', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'taking over somebody else\'s group that has no roster, by creating its roster with yourself as the only member and admin',
    seed: { 'groups/g_bare': h.groupData('creator') },
    attempt: (env) => setDoc(doc(h.stale(env, 'mallory'), 'groups/g_bare/private/roster'), roster1('mallory')),
  },
  {
    id: 'BA-13', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'a seller writing "orders in progress" back to 0 on a listing buyers have paid for (which then lets them delete it)',
    seed: { 'products/prod_1': { sellerId: 'seller', title: 'Phone', priceNgn: 50000, activeOrderCount: 2 } },
    attempt: (env) => updateDoc(doc(h.stale(env, 'seller'), 'products/prod_1'), { activeOrderCount: 0 }),
  },
  {
    id: 'BA-14', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'someone a person has blocked putting themselves into that person\'s followers',
    seed: { 'users/owner/private/blocks': { ids: ['mallory'] } },
    attempt: (env) => setDoc(doc(h.stale(env, 'mallory'), 'users/owner/followers/mallory'), { at: Date.now() }),
  },
  {
    id: 'BA-15', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'a report with a 200,000-character text in it (stored, then loaded by the admin\'s Reports screen)',
    seed: { 'posts/post_1': { authorId: 'owner', content: 'x' } },
    attempt: (env) => setDoc(doc(h.stale(env, 'mallory'), 'reports/post_1_mallory'), { postId: 'post_1', postAuthorId: 'owner', reporterId: 'mallory', reason: 'x', contentPreview: 'x'.repeat(200000), createdAt: Date.now() }),
  },
  {
    id: 'BA-16', kind: 'hole', was: ALLOWED, now: REFUSED,
    what: 'a group whose cover image is an address on somebody else\'s server',
    attempt: (env) => h.appCreateGroup(h.stale(env, 'mallory'), 'mallory', 'g_cover', { coverUrl: 'https://tracker.example/pixel.png' }),
  },
  // And the other direction: things the app does every day, which must come out the same on both.
  {
    id: 'BA-17', kind: 'same', was: ALLOWED, now: ALLOWED,
    what: 'creating a group the way the app does (group + roster + own list entry, one batch)',
    attempt: (env) => h.appCreateGroup(h.stale(env, 'creator'), 'creator', 'g_new'),
  },
  {
    id: 'BA-18', kind: 'same', was: ALLOWED, now: ALLOWED,
    what: 'joining a public group the way the app does',
    seed: h.seededGroup('g1', 'creator', ['bello']),
    attempt: (env) => h.appJoin(h.stale(env, 'amina'), 'g1', 'amina'),
  },
  {
    id: 'BA-19', kind: 'same', was: ALLOWED, now: ALLOWED,
    what: 'a creator approving a waiting join request the way the app does',
    seed: Object.assign(h.seededGroup('g1', 'creator', [], { group: { isPrivate: true } }), { 'groups/g1/requests/amina': { userId: 'amina', name: 'Amina', avatarUrl: '', createdAt: 1 } }),
    attempt: (env) => h.appApprove(h.stale(env, 'creator'), 'g1', 'amina'),
  },
  {
    id: 'BA-20', kind: 'same', was: ALLOWED, now: ALLOWED,
    what: 'a creator removing and banning a member the way the app does',
    seed: h.seededGroup('g1', 'creator', ['bello']),
    attempt: (env) => h.appRemoveMember(h.stale(env, 'creator'), 'g1', 'bello', true),
  },
  {
    id: 'BA-21', kind: 'same', was: ALLOWED, now: ALLOWED,
    what: 'saving an ordinary new profile',
    attempt: (env) => setDoc(doc(h.stale(env, 'amina'), 'users/amina'), profile('amina')),
  },
  {
    id: 'BA-22', kind: 'same', was: REFUSED, now: REFUSED,
    what: 'changing bank details without a recent sign-in',
    seed: { 'users/amina/private/profile': { bankName: 'GTBank', accountNumber: '0123456789', accountName: 'Amina' } },
    attempt: (env) => setDoc(doc(h.stale(env, 'amina'), 'users/amina/private/profile'), { accountNumber: '9999999999' }, { merge: true }),
  },
  // 29 November 2026. The query the app makes to learn which pages a person helps run
  // (PageService.adminPageIds / teamPageIds), copied from it. Found while the indexes were being set out.
  {
    id: 'BA-23', kind: 'bug', was: REFUSED, now: ALLOWED,
    what: 'a Page\'s admin asking which pages they are an admin of',
    seed: { 'pages/pg1': { ownerId: 'owner', name: 'Shop' }, 'pages/pg1/team/roster': { adminIds: ['amina'], editorIds: ['bello'] } },
    attempt: (env) => getDocs(query(collectionGroup(h.stale(env, 'amina'), 'team'), where('adminIds', 'array-contains', 'amina'), limit(200))),
  },
  {
    id: 'BA-24', kind: 'bug', was: REFUSED, now: ALLOWED,
    what: 'a Page\'s editor asking which pages they are an editor of',
    seed: { 'pages/pg1': { ownerId: 'owner', name: 'Shop' }, 'pages/pg1/team/roster': { adminIds: ['amina'], editorIds: ['bello'] } },
    attempt: (env) => getDocs(query(collectionGroup(h.stale(env, 'bello'), 'team'), where('editorIds', 'array-contains', 'bello'), limit(200))),
  },
  {
    id: 'BA-25', kind: 'same', was: REFUSED, now: REFUSED,
    what: 'anybody asking which pages SOMEONE ELSE is an admin of',
    seed: { 'pages/pg1': { ownerId: 'owner', name: 'Shop' }, 'pages/pg1/team/roster': { adminIds: ['amina'], editorIds: ['bello'] } },
    attempt: (env) => getDocs(query(collectionGroup(h.stale(env, 'mallory'), 'team'), where('adminIds', 'array-contains', 'amina'), limit(200))),
  },
];

function runHalf(label, projectId, rulesPath, pick) {
  describe(label, () => {
    let env;
    before(async () => { env = await h.makeEnv(projectId, rulesPath); });
    after(async () => { if (env) await env.cleanup(); });
    beforeEach(async () => { await env.clearFirestore(); });
    for (const c of CASES) {
      const expected = pick(c);
      it(`${c.id} [${c.kind}] ${expected.toUpperCase()}: ${c.what}`, async () => {
        if (c.seed) await h.seed(env, c.seed);
        if (expected === ALLOWED) await assertSucceeds(c.attempt(env));
        else await assertFails(c.attempt(env));
      });
    }
  });
}

if (h.OLD_RULES_PATH && fs.existsSync(h.OLD_RULES_PATH)) {
  runHalf('BEFORE - the rules as they were (main at commit 07eda1f)', 'demo-salog-before', h.OLD_RULES_PATH, (c) => c.was);
} else {
  describe('BEFORE - the rules as they were', () => {
    it('SKIPPED: OLD_RULES_FILE is not set, so the old rules file is not available here', { skip: 'set OLD_RULES_FILE to a copy of firestore.rules from commit 07eda1f to run this half' }, () => {});
  });
}
runHalf('AFTER - the rules as they are now', 'demo-salog-after', h.CURRENT_RULES_PATH, (c) => c.now);
