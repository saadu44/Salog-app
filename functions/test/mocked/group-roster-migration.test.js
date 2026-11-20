'use strict';
// REAL executed regression test for migrateGroupRostersOnce() in functions/index.js - the one-time,
// fully automatic startup migration behind task #154's private-group-roster fix (see the big comment
// right above that function in index.js, and ../support/groupRosterMigrationModule.js). This is the
// one part of #154 with no OTHER safety net at all: there is no Firestore emulator to run it against
// for real, and (unlike every route in index.js) it is never called from a client request, so no
// manual curl/Postman check can exercise it either - these are the only real, executed checks this
// function gets before it runs against the live database on every deploy.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { buildMigrationModule, fakeGroupDoc, DELETE_SENTINEL } = require('../support/groupRosterMigrationModule');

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

  it('MIGRATE-3: the roster set and the public-doc field delete land in ONE commit (so a crash mid-migration can never leave the old exposure sitting next to a copy)', async () => {
    const g = fakeGroupDoc('g1', { memberIds: ['alice'], adminIds: [], bannedIds: [], createdAt: 111 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    assert.strictEqual(db._commits.length, 1, 'expected exactly one batch commit for this one group');
    const kinds = db._commits[0].map((w) => `${w.kind}:${w.path}`).sort();
    assert.ok(kinds.includes('set:groups/g1/private/roster'));
    assert.ok(kinds.includes('update:groups/g1'));
  });

  it('MIGRATE-4: every current member gets their own users/{uid}/groupMemberships/{groupId} reverse-index entry, in the SAME commit', async () => {
    const g = fakeGroupDoc('g2', { memberIds: ['alice', 'bob'], adminIds: ['alice'], bannedIds: [], createdAt: 555 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const aliceEntry = db._writes.find((w) => w.path === 'users/alice/groupMemberships/g2');
    const bobEntry = db._writes.find((w) => w.path === 'users/bob/groupMemberships/g2');
    assert.ok(aliceEntry && aliceEntry.kind === 'set', 'expected a reverse-index set for alice');
    assert.ok(bobEntry && bobEntry.kind === 'set', 'expected a reverse-index set for bob');
    assert.deepEqual(aliceEntry.data, { joinedAt: 555 });
    assert.strictEqual(db._commits[0].length, 4, 'roster set + public-doc update + 2 members = 4 writes, one commit');
  });

  it('MIGRATE-5: a group with no members left makes no reverse-index writes at all, and does not error', async () => {
    const g = fakeGroupDoc('g3', { memberIds: [], adminIds: [], bannedIds: ['mallory'], createdAt: 1 });
    const { migrate, db } = buildMigrationModule([g]);
    await migrate();
    const indexWrites = db._writes.filter((w) => w.path.startsWith('users/'));
    assert.deepEqual(indexWrites, []);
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

  it('MIGRATE-8: a group that already has no memberIds field (already migrated, or created after this fix) is skipped - no roster write, no public-doc update, no commit at all', async () => {
    const already = fakeGroupDoc('g6', { name: 'Already done', membersCount: 3, createdAt: 1 });   // no memberIds key
    const { migrate, db } = buildMigrationModule([already]);
    await migrate();
    assert.deepEqual(db._writes, []);
    assert.deepEqual(db._commits, []);
  });

  it('MIGRATE-9: one group whose commit fails does not stop the others from migrating, and the function itself does not throw (a startup migration must never crash the server)', async () => {
    const bad = fakeGroupDoc('bad1', { memberIds: ['eve'], adminIds: [], bannedIds: [], createdAt: 1 });
    const good = fakeGroupDoc('good1', { memberIds: ['frank'], adminIds: [], bannedIds: [], createdAt: 1 });
    const { migrate, db } = buildMigrationModule([bad, good], ['bad1']);
    await assert.doesNotReject(() => migrate());
    assert.ok(db._writes.some((w) => w.path === 'groups/good1/private/roster'), 'the good group should still have migrated');
    assert.ok(!db._writes.some((w) => w.path === 'groups/bad1/private/roster'), 'the bad group\'s writes must not appear as committed');
    assert.strictEqual(db._commits.length, 2, 'both groups attempted a commit (one failed, one succeeded)');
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
    assert.strictEqual(db._commits.length, 2, 'only a and b needed a commit');
  });

  it('MIGRATE-11: a failure listing groups at all (db.collection("groups").get() itself throws) is swallowed, not thrown - a startup migration must never crash the server', async () => {
    const { migrate, db } = buildMigrationModule([]);
    db.collection = () => ({ get: async () => { throw new Error('simulated Firestore outage'); } });
    await assert.doesNotReject(() => migrate());
  });
});
