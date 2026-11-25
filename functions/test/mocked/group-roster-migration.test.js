'use strict';
// REAL executed regression test for migrateGroupRostersOnce() in functions/index.js - the one-time,
// fully automatic startup migration behind task #154's private-group-roster fix, batch-limit-hardened
// per task #162 (see the big comment right above that function in index.js, and
// ../support/groupRosterMigrationModule.js). This is the one part of #154/#162 with no OTHER safety
// net at all: there is no Firestore emulator to run it against for real, and (unlike every route in
// index.js) it is never called from a client request, so no manual curl/Postman check can exercise it
// either - these are the only real, executed checks this function gets before it runs against the
// live database on every deploy.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildMigrationModule, fakeGroupDoc, DELETE_SENTINEL, BEFORE_SPLIT_MS, AFTER_SPLIT_MS } = require('../support/groupRosterMigrationModule');

describe('migrateGroupRostersOnce', () => {
  it('MIGRATE-1: a never-migrated group gets a private/roster document holding exactly its old memberIds/adminIds/bannedIds', async () => {
    const g = fakeGroupDoc('g1', { name: 'Tomato farmers', memberIds: ['alice', 'bob'], adminIds: ['alice'], bannedIds: ['mallory'], createdAt: 111 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const rosterWrite = db._writes.find((w) => w.kind === 'set' && w.path === 'groups/g1/private/roster');
    assert.ok(rosterWrite, 'expected a set on groups/g1/private/roster');
    assert.deepEqual(rosterWrite.data, { memberIds: ['alice', 'bob'], adminIds: ['alice'], bannedIds: ['mallory'] });
  });

  it('MIGRATE-2: the SAME migration deletes memberIds/adminIds/bannedIds off the public group document (the actual fix - not just a copy)', async () => {
    const g = fakeGroupDoc('g1', { name: 'Tomato farmers', memberIds: ['alice', 'bob'], adminIds: ['alice'], bannedIds: ['mallory'], createdAt: 111 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const publicUpdate = db._writes.find((w) => w.kind === 'update' && w.path === 'groups/g1');
    assert.ok(publicUpdate, 'expected an update on groups/g1 itself');
    assert.deepEqual(publicUpdate.data, { memberIds: DELETE_SENTINEL, adminIds: DELETE_SENTINEL, bannedIds: DELETE_SENTINEL });
  });

  it('MIGRATE-3: the roster is created in its OWN commit, strictly BEFORE the public-doc field-delete commit (task #162 - no longer one combined batch)', async () => {
    const g = fakeGroupDoc('g1', { memberIds: ['alice'], adminIds: [], bannedIds: [], createdAt: 111 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const rosterCommitIdx = db._commits.findIndex((writes) => writes.some((w) => w.path === 'groups/g1/private/roster'));
    const deleteCommitIdx = db._commits.findIndex((writes) => writes.some((w) => w.kind === 'update' && w.path === 'groups/g1'));
    assert.notStrictEqual(rosterCommitIdx, -1, 'expected a commit containing the roster set');
    assert.notStrictEqual(deleteCommitIdx, -1, 'expected a commit containing the public-doc delete');
    assert.notStrictEqual(rosterCommitIdx, deleteCommitIdx, 'roster-set and field-delete must now be SEPARATE commits, so a huge group never forces them into one batch over the 500-write cap');
    assert.ok(rosterCommitIdx < deleteCommitIdx, 'the roster must be created before the public doc is stripped of its old fields');
  });

  it('MIGRATE-4: every current member gets their own users/{uid}/groupMemberships/{groupId} reverse-index entry, committed before the group is marked done', async () => {
    const g = fakeGroupDoc('g2', { memberIds: ['alice', 'bob'], adminIds: ['alice'], bannedIds: [], createdAt: 555 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const aliceEntry = db._writes.find((w) => w.path === 'users/alice/groupMemberships/g2');
    const bobEntry = db._writes.find((w) => w.path === 'users/bob/groupMemberships/g2');
    assert.ok(aliceEntry && aliceEntry.kind === 'set', 'expected a reverse-index set for alice');
    assert.ok(bobEntry && bobEntry.kind === 'set', 'expected a reverse-index set for bob');
    assert.deepEqual(aliceEntry.data, { joinedAt: 555 });
    const indexCommitIdx = db._commits.findIndex((writes) => writes.some((w) => w.path === 'users/alice/groupMemberships/g2'));
    const deleteCommitIdx = db._commits.findIndex((writes) => writes.some((w) => w.kind === 'update' && w.path === 'groups/g2'));
    assert.ok(indexCommitIdx < deleteCommitIdx, 'reverse-index entries must land before the group is marked fully migrated');
    assert.strictEqual(db._commits[indexCommitIdx].length, 2, 'both members fit in one chunk (well under the 400-per-chunk limit), so one index commit of 2 writes');
  });

  it('MIGRATE-5: a group with no members left makes no reverse-index writes or commit at all, and does not error', async () => {
    const g = fakeGroupDoc('g3', { memberIds: [], adminIds: [], bannedIds: ['mallory'], createdAt: 1 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const indexWrites = db._writes.filter((w) => w.path.startsWith('users/'));
    assert.deepEqual(indexWrites, []);
    assert.strictEqual(db._commits.length, 2, 'zero members means no index-chunk commit at all: just roster-create and field-delete');
    const roster = db._writes.find((w) => w.path === 'groups/g3/private/roster');
    assert.deepEqual(roster.data, { memberIds: [], adminIds: [], bannedIds: ['mallory'] });
  });

  it('MIGRATE-6: adminIds/bannedIds missing entirely (an older group that never had them) default to empty lists, not undefined/null, on the new roster', async () => {
    const g = fakeGroupDoc('g4', { memberIds: ['alice'], createdAt: 1 });   // no adminIds, no bannedIds at all
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const roster = db._writes.find((w) => w.path === 'groups/g4/private/roster');
    assert.deepEqual(roster.data, { memberIds: ['alice'], adminIds: [], bannedIds: [] });
  });

  it('MIGRATE-7: a non-string entry anywhere in memberIds/adminIds/bannedIds (corrupt data) is dropped rather than copied onto the new roster or crashing the scan', async () => {
    const g = fakeGroupDoc('g5', { memberIds: ['alice', 42, null], adminIds: ['alice', {}], bannedIds: [undefined, 'mallory'], createdAt: 1 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const roster = db._writes.find((w) => w.path === 'groups/g5/private/roster');
    assert.deepEqual(roster.data, { memberIds: ['alice'], adminIds: ['alice'], bannedIds: ['mallory'] });
  });

  it('MIGRATE-8: a group that already has no memberIds field (already migrated, or created after this fix) is skipped - no writes, no commits at all', async () => {
    const already = fakeGroupDoc('g6', { name: 'Already done', membersCount: 3, createdAt: 1 });   // no memberIds key
    const { migrate, db } = buildMigrationModule([already]);
    await migrate();
    assert.deepEqual(db._writes, []);
    assert.deepEqual(db._commits, []);
  });

  it('MIGRATE-9: one group whose very first commit (the roster create) fails does not stop the others from migrating, and the function itself does not throw', async () => {
    const bad = fakeGroupDoc('bad1', { memberIds: ['eve'], adminIds: [], bannedIds: [], createdAt: 1 });
    const good = fakeGroupDoc('good1', { memberIds: ['frank'], adminIds: [], bannedIds: [], createdAt: 1 });
    const { migrate, db } = buildMigrationModule([bad, good], { bad1: 1 });
    await assert.doesNotReject(() => migrate());
    assert.ok(db._writes.some((w) => w.path === 'groups/good1/private/roster'), 'the good group should still have migrated');
    assert.ok(!db._writes.some((w) => w.path === 'groups/bad1/private/roster'), 'the bad group\'s roster write must not appear as committed');
    assert.ok(!db._writes.some((w) => w.kind === 'update' && w.path === 'groups/bad1'), 'the bad group must not be marked done either');
  });

  it('MIGRATE-10: several never-migrated groups all get migrated independently in one call', async () => {
    const docs = [
      fakeGroupDoc('a', { memberIds: ['u1'], adminIds: ['u1'], bannedIds: [], createdAt: 1 }),
      fakeGroupDoc('b', { memberIds: ['u2', 'u3'], adminIds: [], bannedIds: [], createdAt: 2 }),
      fakeGroupDoc('c', { membersCount: 0, createdAt: 3 }),   // already migrated - no memberIds field
    ];
    const { migrate, db } = buildMigrationModule(docs);
    await migrate();
    assert.ok(db._writes.some((w) => w.path === 'groups/a/private/roster'));
    assert.ok(db._writes.some((w) => w.path === 'groups/b/private/roster'));
    assert.ok(!db._writes.some((w) => w.path === 'groups/c/private/roster'), 'c was already migrated and must be left alone');
    assert.ok(db._writes.some((w) => w.kind === 'update' && w.path === 'groups/a'));
    assert.ok(db._writes.some((w) => w.kind === 'update' && w.path === 'groups/b'));
    assert.ok(!db._writes.some((w) => w.kind === 'update' && w.path === 'groups/c'), 'c must not be touched at all');
  });

  it('MIGRATE-11: a failure listing groups at all (db.collection("groups").get() itself throws) is swallowed, not thrown - a startup migration must never crash the server', async () => {
    const { migrate, db } = buildMigrationModule([]);
    db.collection = () => ({ get: async () => { throw new Error('simulated Firestore outage'); } });
    await assert.doesNotReject(() => migrate());
  });

  it('MIGRATE-12 (task #162): a group with 950 members splits its reverse index into chunks of 400/400/150, and every single member still ends up indexed', async () => {
    const memberIds = Array.from({ length: 950 }, (_, i) => `u${i}`);
    const g = fakeGroupDoc('big1', { memberIds, adminIds: [], bannedIds: [], createdAt: 1 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const indexWrites = db._writes.filter((w) => w.path.startsWith('users/') && w.path.endsWith('/groupMemberships/big1'));
    assert.strictEqual(indexWrites.length, 950, 'every one of the 950 members must end up with a reverse-index entry');
    const indexCommits = db._commits.filter((writes) => writes.length > 0 && writes[0].path.startsWith('users/'));
    assert.strictEqual(indexCommits.length, 3, 'expected exactly 3 chunks: 400 + 400 + 150');
    assert.deepEqual(indexCommits.map((c) => c.length), [400, 400, 150]);
    // and the group must still be fully, correctly marked done afterwards
    assert.ok(db._writes.some((w) => w.path === 'groups/big1/private/roster'));
    assert.ok(db._writes.some((w) => w.kind === 'update' && w.path === 'groups/big1'));
  });

  it('MIGRATE-13 (task #162 - the actual bug being fixed): no single batch commit, for a group of any size, ever carries more than Firestore\'s 500-write cap', async () => {
    const memberIds = Array.from({ length: 2173 }, (_, i) => `u${i}`);   // a deliberately awkward, large size
    const g = fakeGroupDoc('huge1', { memberIds, adminIds: ['u0'], bannedIds: [], createdAt: 1 });
    const { migrate, db } = buildMigrationModule([g]);
    await assert.doesNotReject(() => migrate());
    for (const commitWrites of db._commits) {
      assert.ok(commitWrites.length <= 500, `a batch of ${commitWrites.length} writes would have been rejected by real Firestore (cap is 500)`);
    }
    // under the OLD design this group's single combined batch would have been 2173 + 2 = 2175 writes
    // and would have failed on every restart forever; confirm it fully migrates now instead.
    const indexWrites = db._writes.filter((w) => w.path.endsWith('/groupMemberships/huge1'));
    assert.strictEqual(indexWrites.length, 2173);
    assert.ok(db._writes.some((w) => w.kind === 'update' && w.path === 'groups/huge1'), 'a group this large must still reach the final delete step, not just the early chunks');
  });

  it('MIGRATE-14 (task #162): if a reverse-index chunk fails, the public doc\'s old fields are NOT deleted (so the exposure is never closed on a half-finished migration)', async () => {
    const memberIds = Array.from({ length: 450 }, (_, i) => `u${i}`);   // 2 chunks: 400 + 50
    const g = fakeGroupDoc('mid1', { memberIds, adminIds: [], bannedIds: [], createdAt: 1 });
    // commit #1 = roster create, commit #2 = first index chunk (400), commit #3 = second index chunk (50) -> fail that one
    const { migrate, db } = buildMigrationModule([g], { mid1: 3 });
    await assert.doesNotReject(() => migrate());
    assert.ok(db._writes.some((w) => w.path === 'groups/mid1/private/roster'), 'the roster itself should still have been created');
    assert.strictEqual(db._writes.filter((w) => w.path.endsWith('/groupMemberships/mid1')).length, 400, 'only the first, successful chunk of 400 should have landed');
    assert.ok(!db._writes.some((w) => w.kind === 'update' && w.path === 'groups/mid1'), 'memberIds/adminIds/bannedIds must still be on the public doc - the old exposure must stay fixable, never half-closed');
  });

  it('MIGRATE-15 (task #162): if the final field-delete itself fails, the roster and every reverse-index entry are still fully in place', async () => {
    const g = fakeGroupDoc('del1', { memberIds: ['alice', 'bob'], adminIds: ['alice'], bannedIds: [], createdAt: 1 });
    // commit #1 = roster, #2 = the one index chunk (2 members), #3 = the delete -> fail that one
    const { migrate, db } = buildMigrationModule([g], { del1: 3 });
    await assert.doesNotReject(() => migrate());
    assert.ok(db._writes.some((w) => w.path === 'groups/del1/private/roster'));
    assert.strictEqual(db._writes.filter((w) => w.path.endsWith('/groupMemberships/del1')).length, 2);
    assert.ok(!db._writes.some((w) => w.kind === 'update' && w.path === 'groups/del1'), 'a failed delete must leave memberIds in place so the next restart retries this group');
  });

  it('MIGRATE-16 (task #162 - resumability end-to-end): a group that failed partway on one restart fully, correctly completes on the next, with no lost or duplicated end state', async () => {
    const memberIds = Array.from({ length: 500 }, (_, i) => `u${i}`);   // 2 chunks: 400 + 100
    const g = fakeGroupDoc('resume1', { memberIds, adminIds: [], bannedIds: [], createdAt: 1 });
    const failSpecs = { resume1: 2 };   // first "restart": fail on the first index chunk
    const { migrate, db } = buildMigrationModule([g], failSpecs);

    await assert.doesNotReject(() => migrate());   // simulated restart #1 - fails partway
    assert.ok(db._writes.some((w) => w.path === 'groups/resume1/private/roster'), 'roster should exist after restart #1');
    assert.strictEqual(db._writes.filter((w) => w.path.endsWith('/groupMemberships/resume1')).length, 0, 'the failing first chunk means zero members are indexed yet');
    assert.ok(!db._writes.some((w) => w.kind === 'update' && w.path === 'groups/resume1'), 'must not be marked done after a failed restart');

    delete failSpecs.resume1;   // simulated restart #2 - the earlier failure was transient and is now gone

    await assert.doesNotReject(() => migrate());   // the group's public doc still has memberIds (never deleted), so it is correctly retried from the top
    const finalIndexWrites = db._writes.filter((w) => w.path.endsWith('/groupMemberships/resume1'));
    const distinctMembers = new Set(finalIndexWrites.map((w) => w.path));
    assert.strictEqual(distinctMembers.size, 500, 'after the successful retry, all 500 members must be indexed exactly once each in the final state');
    assert.ok(db._writes.some((w) => w.kind === 'update' && w.path === 'groups/resume1'), 'the group must be fully marked done once the retry succeeds');
    for (const commitWrites of db._commits) {
      assert.ok(commitWrites.length <= 500, 'every commit across both restarts must still respect the 500-write cap');
    }
  });

  // ---- Security audit 2026-11-25: a roster that already exists is never overwritten ----
  // The admin panel's old "remove member" wrote memberIds: [] (plus bannedIds) onto the PUBLIC group
  // document of an already-migrated group. This function then took that for an unmigrated group and
  // replaced the real roster with the empty list - every member gone at the next server start.

  it('MIGRATE-17: stale lists on the public document never replace a roster that already exists - the roster is kept exactly as it is', async () => {
    const realRoster = { memberIds: ['creator', 'alice', 'bob'], adminIds: ['creator'], bannedIds: [] };
    // exactly what the old admin route left behind on the public document
    const g = fakeGroupDoc('g1', { name: 'Kasuwa', creatorId: 'creator', membersCount: 0, memberIds: [], bannedIds: ['bob'], createdAt: 7 }, realRoster);
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.ok(!db._writes.some((w) => w.path === 'groups/g1/private/roster'), 'the existing roster must not be written at all');
    assert.deepEqual(db._rosters.get('groups/g1/private/roster'), realRoster);
  });

  it('MIGRATE-18: in that same case the stale fields are removed from the public document and its member count is put back in step with the real roster', async () => {
    const g = fakeGroupDoc('g1', { creatorId: 'creator', membersCount: 0, memberIds: [], bannedIds: ['bob'], createdAt: 7 },
      { memberIds: ['creator', 'alice', 'bob'], adminIds: ['creator'], bannedIds: [] });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const publicUpdate = db._writes.find((w) => w.kind === 'update' && w.path === 'groups/g1');
    assert.ok(publicUpdate, 'expected an update on groups/g1 itself');
    assert.deepEqual(publicUpdate.data, { memberIds: DELETE_SENTINEL, adminIds: DELETE_SENTINEL, bannedIds: DELETE_SENTINEL, membersCount: 3 });
    // and each real member's reverse-index entry is (re)written from the roster, not from the stale list
    const indexed = db._writes.filter((w) => w.path.endsWith('/groupMemberships/g1')).map((w) => w.path).sort();
    assert.deepEqual(indexed, ['users/alice/groupMemberships/g1', 'users/bob/groupMemberships/g1', 'users/creator/groupMemberships/g1']);
  });

  it('MIGRATE-19: a roster that was ALREADY emptied before this fix gets its creator put back (member + admin), and nobody else', async () => {
    // no memberIds on the public document any more (the old step 3 deleted it) - only the count of 0 gives it away
    const g = fakeGroupDoc('g2', { name: 'Emptied', creatorId: 'creator', membersCount: 0, createdAt: 9 },
      { memberIds: [], adminIds: [], bannedIds: ['bob'] });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.deepEqual(db._rosters.get('groups/g2/private/roster'), { memberIds: ['creator'], adminIds: ['creator'], bannedIds: ['bob'] });
    const idx = db._writes.find((w) => w.path === 'users/creator/groupMemberships/g2');
    assert.ok(idx && idx.kind === 'set', 'the creator gets their "groups I am in" entry back');
    assert.deepEqual(idx.data, { joinedAt: 9 });
    const pub = db._writes.find((w) => w.kind === 'update' && w.path === 'groups/g2');
    assert.deepEqual(pub.data, { membersCount: 1 });
    assert.strictEqual(db._commits.length, 1, 'roster, index entry and count land together or not at all');
    assert.ok(!db._writes.some((w) => w.path.startsWith('users/') && !w.path.startsWith('users/creator/')), 'no other person is ever added back from their own, self-writable index entry');
  });

  it('MIGRATE-20: a count of 0 with no roster document at all is left completely alone - there is nothing safe to rebuild from', async () => {
    const g = fakeGroupDoc('g3', { name: 'No roster', creatorId: 'creator', membersCount: 0, createdAt: 1 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.deepEqual(db._writes, []);
    assert.deepEqual(db._commits, []);
  });

  it('MIGRATE-21: a healthy, already-migrated group costs nothing on every later restart - its roster is not even read', async () => {
    const g = fakeGroupDoc('g4', { name: 'Healthy', creatorId: 'creator', membersCount: 3, createdAt: 1 },
      { memberIds: ['creator', 'alice', 'bob'], adminIds: ['creator'], bannedIds: [] });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.deepEqual(db._rosterReads, []);
    assert.deepEqual(db._writes, []);
  });

  it('MIGRATE-22: running it again after a repair changes nothing more (the repair removes its own trigger)', async () => {
    const pubData = { creatorId: 'creator', membersCount: 0, memberIds: [], bannedIds: ['bob'], createdAt: 7 };
    const g = fakeGroupDoc('g1', pubData, { memberIds: ['creator', 'alice'], adminIds: ['creator'], bannedIds: [] });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const writesAfterFirst = db._writes.length;
    // what the public document looks like once that first run's cleanup has been applied
    delete pubData.memberIds; delete pubData.bannedIds; pubData.membersCount = 2;
    await migrate();
    assert.strictEqual(db._writes.length, writesAfterFirst, 'a second start must not write anything further for this group');
  });

  // ---- Security audit 2026-11-25: lists on a public document are only believed for an OLD group ----
  // Until firestore.rules stopped it, a group's creator could add memberIds to their own public group
  // document with an ordinary update. On a group they had made WITHOUT a roster, this function then
  // turned that list into a real roster and wrote the group into every named person's own "groups I
  // am in" list - people who never joined anything, who would then see that group, its posts in their
  // Home feed, and its pushes. Firestore's own createTime for the document (never the creator's to
  // choose) says whether a group can really be from the old layout.

  it('MIGRATE-23 (THE BUG this closes): a group made AFTER the roster moved, with no roster, never has the lists on its public document believed', async () => {
    const g = fakeGroupDoc('evil', { name: 'Free airtime', creatorId: 'mallory', membersCount: 1, memberIds: ['mallory', 'victim1', 'victim2', 'victim3'], adminIds: ['mallory'], createdAt: 5 },
      null, AFTER_SPLIT_MS);
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.deepEqual(db._rosters.get('groups/evil/private/roster'), { memberIds: ['mallory'], adminIds: ['mallory'], bannedIds: [] });
    const indexed = db._writes.filter((w) => w.path.includes('/groupMemberships/')).map((w) => w.path);
    assert.deepEqual(indexed, ['users/mallory/groupMemberships/evil'], 'nobody but the creator gets this group written into their own list');
    assert.ok(!db._writes.some((w) => /victim/.test(w.path)), 'no document of any named person is touched at all');
  });

  it('MIGRATE-24: ...and the lists are taken off its public document, with the count set to the one real member', async () => {
    const g = fakeGroupDoc('evil', { creatorId: 'mallory', membersCount: 4000, memberIds: ['mallory', 'victim1'], bannedIds: [], createdAt: 5 }, null, AFTER_SPLIT_MS);
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const pub = db._writes.find((w) => w.kind === 'update' && w.path === 'groups/evil');
    assert.deepEqual(pub.data, { memberIds: DELETE_SENTINEL, adminIds: DELETE_SENTINEL, bannedIds: DELETE_SENTINEL, membersCount: 1 });
  });

  it('MIGRATE-25: backdating the createdAt FIELD (which the phone writes) changes nothing - only Firestore\'s own createTime counts', async () => {
    const g = fakeGroupDoc('evil', { creatorId: 'mallory', memberIds: ['mallory', 'victim1'], createdAt: Date.UTC(2020, 0, 1) }, null, AFTER_SPLIT_MS);
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.deepEqual(db._rosters.get('groups/evil/private/roster').memberIds, ['mallory']);
  });

  it('MIGRATE-26: a snapshot with no createTime at all is treated as NOT old - never believed by default', async () => {
    const g = fakeGroupDoc('odd', { creatorId: 'mallory', memberIds: ['mallory', 'victim1'], createdAt: 5 }, null, null);
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.deepEqual(db._rosters.get('groups/odd/private/roster').memberIds, ['mallory']);
    assert.ok(!db._writes.some((w) => /victim/.test(w.path)));
  });

  it('MIGRATE-27: such a group with no creator to fall back on is left completely alone (no roster is invented for nobody)', async () => {
    const g = fakeGroupDoc('nocreator', { memberIds: ['victim1', 'victim2'], createdAt: 5 }, null, AFTER_SPLIT_MS);
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.deepEqual(db._writes, []);
    assert.strictEqual(db._rosters.has('groups/nocreator/private/roster'), false);
  });

  it('MIGRATE-28: a genuinely OLD group in exactly the same state is still migrated in full, as before (the cut-off costs real groups nothing)', async () => {
    const g = fakeGroupDoc('old', { creatorId: 'creator', memberIds: ['creator', 'alice', 'bob'], adminIds: ['creator'], bannedIds: [], createdAt: 5 }, null, BEFORE_SPLIT_MS);
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.deepEqual(db._rosters.get('groups/old/private/roster'), { memberIds: ['creator', 'alice', 'bob'], adminIds: ['creator'], bannedIds: [] });
    const indexed = db._writes.filter((w) => w.path.includes('/groupMemberships/')).map((w) => w.path).sort();
    assert.deepEqual(indexed, ['users/alice/groupMemberships/old', 'users/bob/groupMemberships/old', 'users/creator/groupMemberships/old']);
  });

  it('MIGRATE-29: a newer group whose roster ALREADY exists keeps that roster whatever was added to its public document', async () => {
    const real = { memberIds: ['creator', 'alice'], adminIds: ['creator'], bannedIds: [] };
    const g = fakeGroupDoc('g9', { creatorId: 'creator', membersCount: 2, memberIds: ['creator', 'alice', 'victim1'], adminIds: ['victim1'], createdAt: 5 }, real, AFTER_SPLIT_MS);
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.deepEqual(db._rosters.get('groups/g9/private/roster'), real);
    assert.ok(!db._writes.some((w) => /victim/.test(w.path)), 'the added name gets nothing written anywhere');
    const pub = db._writes.find((w) => w.kind === 'update' && w.path === 'groups/g9');
    assert.deepEqual(pub.data, { memberIds: DELETE_SENTINEL, adminIds: DELETE_SENTINEL, bannedIds: DELETE_SENTINEL, membersCount: 2 });
  });

  it('MIGRATE-30: if the clean-up of such a group is interrupted, the next start finishes it from the roster it already made - still creator only', async () => {
    const pubData = { creatorId: 'mallory', memberIds: ['mallory', 'victim1'], createdAt: 5 };
    const g = fakeGroupDoc('evil', pubData, null, AFTER_SPLIT_MS);
    // its commits, in order: 1 = the creator-only roster, 2 = the creator's index entry, 3 = stripping the public document
    const first = buildMigrationModule([g], { evil: 3 });
    await first.migrate();
    assert.deepEqual(first.db._rosters.get('groups/evil/private/roster').memberIds, ['mallory']);
    assert.ok(!first.db._writes.some((w) => w.kind === 'update' && w.path === 'groups/evil'), 'the strip did not land the first time');
    // second start: the roster now exists
    const g2 = fakeGroupDoc('evil', pubData, first.db._rosters.get('groups/evil/private/roster'), AFTER_SPLIT_MS);
    const second = buildMigrationModule([g2]);
    await second.migrate();
    assert.deepEqual(second.db._rosters.get('groups/evil/private/roster').memberIds, ['mallory']);
    const pub = second.db._writes.find((w) => w.kind === 'update' && w.path === 'groups/evil');
    assert.deepEqual(pub.data, { memberIds: DELETE_SENTINEL, adminIds: DELETE_SENTINEL, bannedIds: DELETE_SENTINEL, membersCount: 1 });
    assert.ok(!second.db._writes.some((w) => /victim/.test(w.path)));
  });
});
